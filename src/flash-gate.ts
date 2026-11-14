// Live flash gate: the flash limiter (src/flash-limiter.ts) at the one place
// both windows present an AVS frame — `presentLatest`'s draw callback, which
// hands over the FINAL bitmap whatever lane made it (CPU, exact GPU suffix,
// the '120' lane, the enhanced passes). Limiting there, rather than on the
// worker's packed pixels, is what keeps it honest: the GPU suffix runs after
// the upload, so the packed buffer is not what the viewer sees, and feeding a
// limited buffer into a stateful GPU pass would change what later frames
// render. Here the renderer is untouched; only `globalAlpha` changes.
//
// Each presented bitmap is downsampled to a 256x144 probe (4x4 samples per
// limiter cell), measured, and drawn with `globalAlpha = blend` over the
// retained 2D canvas. The limiter cannot read back the blended result, so it
// runs on `evaluate()`'s prediction (8-bit alpha, 8-bit channels). Not for
// `putImageData` (it ignores globalAlpha): the CPU fallback uses
// `limitRgbaFrame` on its ImageData copy instead.
//
// Pipelined presentation (`queue`, `ready`, `presentQueued`; docs/PERFORMANCE.md). `present` reads its probe back
// synchronously: `getImageData` makes the main thread wait until the GPU has finished everything queued ahead of the
// probe, including the worker frame that produced the source. That serialises worker CPU and GPU work, and with many
// Multiview panes it blocks the main thread for most of a frame. A queued frame instead starts the SAME probe (the same
// 256x144 downsample, drawn the same way) into a pixel-pack buffer behind a fence (`glProbeReader`), and is decided and
// drawn on a later animation frame once the fence has signalled: one frame of latency, no GPU wait. The decision still
// happens before the frame is shown, on the probe of exactly the pixels that are then drawn (the host keeps the source
// untouched until it is drawn), at the time it is shown. The asynchronous bytes are compared with the synchronous probe
// of the same source on the first PROBE_VERIFY_FIRST queued frames and every PROBE_VERIFY_EVERY after; any difference
// decides that frame on the synchronous probe and turns the pipeline off for good. A failed read (a lost context, the
// reader's sentinel) or a probe older than PROBE_MAX_WAIT_MS falls back to the synchronous probe of the same source, so a
// queued frame is never shown unmeasured; PROBE_FAILED_READS_LIMIT failed reads in a row turn the pipeline off too.

import {
  DEFAULT_GRID_H, DEFAULT_GRID_W, FlashLimiter, computeFrameStatsRgba, createFrameStats,
  type FlashDecision, type FlashMode,
} from './flash-limiter.ts';

export const PROBE_W = DEFAULT_GRID_W * 4;
export const PROBE_H = DEFAULT_GRID_H * 4;

/** RGBA bytes of `source` scaled to PROBE_W x PROBE_H, or null when it cannot be read. */
export type FlashProbeSampler = (source: CanvasImageSource) => Uint8ClampedArray | null;

/**
 * An asynchronous probe: the same PROBE_W x PROBE_H downsample as the synchronous sampler, read back without making the
 * calling thread wait for the GPU. One read in flight at a time.
 */
export interface FlashProbeReader {
  /** Start reading `source`. False when this reader cannot (the caller then probes synchronously). */
  begin(source: CanvasImageSource): boolean;
  /** Undefined while the GPU is still working; the probe pixels once done (valid until the next `begin`); null when the read failed. */
  poll(): Uint8Array | Uint8ClampedArray | null | undefined;
  /** Abandon the read in flight, if any. */
  cancel(): void;
  /** False once the reader cannot work any more (a lost context): `begin` refuses. */
  readonly usable: boolean;
}

/** The minimum of a 2D context the gate touches (a fake one in the Node check). */
export interface FlashGateContext {
  globalAlpha: number;
  readonly canvas: { readonly width: number; readonly height: number };
}

/** Queued frames whose asynchronous probe is compared byte for byte with the synchronous probe of the same source: the first ones... */
export const PROBE_VERIFY_FIRST = 8;
/** ...and then one in this many presented (one synchronous readback about every four seconds at 120 fps). */
export const PROBE_VERIFY_EVERY = 512;
/** A queued frame whose probe has not finished after this long is probed synchronously: a fence that never signals must not freeze the picture. */
export const PROBE_MAX_WAIT_MS = 1000;
/** This many asynchronous reads failing in a row (not timeouts) turn pipelining off: every frame would be probed twice. */
export const PROBE_FAILED_READS_LIMIT = 8;

/** Counters of the pipelined path (the benchmark and the checks read them). `disabled`: why pipelining was turned off for good, if it was. */
export interface FlashPipelineStats { queued: number; presented: number; verified: number; mismatched: number; fallbacks: number; dropped: number; disabled: 'mismatch' | 'failed-reads' | null }

function sameBytes(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export class FlashGate {
  readonly limiter: FlashLimiter;
  private readonly stats = createFrameStats();
  private readonly sample: FlashProbeSampler;
  private reader: FlashProbeReader | null;
  private readonly offDecision: FlashDecision = { mode: 'off', blend: 1, limited: false, flashRate: 0, redFlashRate: 0 };
  private readonly heldDecision: FlashDecision = { mode: 'limit', blend: 0, limited: true, flashRate: 0, redFlashRate: 0 };
  private queuedSource: CanvasImageSource | null = null;
  private queuedAt = 0;
  /** Undefined until the queued probe finished; then its pixels, or null for "probe this frame synchronously". */
  private queuedPixels: Uint8Array | Uint8ClampedArray | null | undefined = undefined;
  /** True when the queued probe was given up on (PROBE_MAX_WAIT_MS), false when it was read or its read failed. */
  private queuedTimedOut = false;
  private verifiedCount = 0;
  private failedReads = 0;
  /** False when the probe could not be read: retain the last presented frame. */
  available = true;
  /** Counters of the pipelined path. */
  readonly pipeline: FlashPipelineStats = { queued: 0, presented: 0, verified: 0, mismatched: 0, fallbacks: 0, dropped: 0, disabled: null };

  /**
   * `reader` (optional) enables pipelined presentation (`glProbeReader()` in a browser). It must probe exactly like
   * `sampler` (the same smoothing quality); the gate verifies that it does.
   */
  constructor(mode: FlashMode = 'limit', sampler: FlashProbeSampler = canvasProbeSampler(), reader: FlashProbeReader | null = null) {
    this.limiter = new FlashLimiter(mode);
    this.sample = sampler;
    this.reader = reader;
  }

  get mode(): FlashMode { return this.limiter.mode; }

  /**
   * 'off' skips the probe entirely (it costs a small readback per frame), so
   * the history is not kept while off; turning it back on starts fresh and the
   * first frame is shown whole.
   */
  setMode(mode: FlashMode): void {
    if (mode === this.limiter.mode) return;
    if (this.limiter.mode === 'off') this.limiter.reset();
    this.limiter.setMode(mode);
  }

  /** Forget the displayed state: a cleared canvas, a new preset window, a seek. */
  reset(): void { this.limiter.reset(); }

  /**
   * Run `draw` (which draws `source` into `context`) with `globalAlpha` set to
   * the limiter's blend for time `tSec` (seconds, monotonic — the rAF clock,
   * never the audio clock, which pauses and rewinds while frames keep
   * flashing). Always restores `globalAlpha` to 1. The result is reused.
   * A frame still queued is dropped: this newer one supersedes it.
   */
  present(context: FlashGateContext, source: CanvasImageSource, tSec: number, draw: () => void): FlashDecision {
    if (this.queuedSource) this.dropQueued();
    if (this.limiter.mode === 'off') {
      draw();
      return this.offDecision;
    }
    return this.decide(context, this.sampleNow(source), tSec, draw);
  }

  /** True when frames can be queued: limiting is on and the asynchronous reader works. */
  get pipelined(): boolean { return this.limiter.mode !== 'off' && !!this.reader?.usable; }

  /** True while a frame queued with `queue` waits to be drawn. */
  get queued(): boolean { return this.queuedSource !== null; }

  /**
   * Pipelined presentation, step 1: start the probe of `source` without waiting for the GPU (`nowMs`: performance.now()).
   * The caller must keep `source` exactly as it is (an ImageBitmap open; a canvas undrawn and unresized) until
   * `presentQueued` drew it or `dropQueued` dropped it. False when the frame must be presented now with `present` instead:
   * limiting off, no usable reader, the read could not start, or a frame already queued.
   */
  queue(source: CanvasImageSource, nowMs: number): boolean {
    if (this.queuedSource || !this.pipelined) return false;
    let started = false;
    try { started = this.reader!.begin(source); } catch { started = false; }
    if (!started) return false;
    this.queuedSource = source;
    this.queuedAt = nowMs;
    this.queuedPixels = undefined;
    this.queuedTimedOut = false;
    this.pipeline.queued++;
    return true;
  }

  /**
   * Step 2a: true when the queued frame can be presented now (its probe finished or failed, or it waited PROBE_MAX_WAIT_MS).
   * Never waits for the GPU. The host sizes its canvas only once this is true, so a resize never blanks the display early.
   */
  ready(nowMs: number): boolean {
    if (!this.queuedSource) return false;
    if (this.queuedPixels !== undefined) return true;
    let pixels: Uint8Array | Uint8ClampedArray | null | undefined;
    try { pixels = this.reader ? this.reader.poll() : null; } catch { pixels = null; }
    if (pixels === undefined && nowMs - this.queuedAt < PROBE_MAX_WAIT_MS) return false;
    this.queuedTimedOut = pixels === undefined;
    this.queuedPixels = pixels ?? null;
    return true;
  }

  /**
   * Step 2b: decide and draw the queued frame exactly as `present` does (`draw(source)` under `globalAlpha = blend` over
   * the retained canvas, at time `tSec`) and return the decision. Null while its probe is still running: nothing is drawn
   * and the canvas keeps the last presented frame.
   */
  presentQueued(context: FlashGateContext, tSec: number, nowMs: number, draw: (source: CanvasImageSource) => void): FlashDecision | null {
    const source = this.queuedSource;
    if (!source || !this.ready(nowMs)) return null;
    let pixels = this.queuedPixels;
    this.queuedSource = null;
    this.queuedPixels = undefined;
    this.pipeline.presented++;
    if (this.limiter.mode === 'off') {
      draw(source);
      return this.offDecision;
    }
    if (!pixels) {
      // The read failed or timed out: measure the same, still untouched, source synchronously.
      this.pipeline.fallbacks++;
      this.reader?.cancel();
      if (!this.queuedTimedOut && ++this.failedReads >= PROBE_FAILED_READS_LIMIT) this.disable('failed-reads');
      pixels = this.sampleNow(source);
    } else {
      this.failedReads = 0;
      if (this.verifiedCount < PROBE_VERIFY_FIRST || this.pipeline.presented % PROBE_VERIFY_EVERY === 0) {
        const reference = this.sampleNow(source);
        if (reference && reference.length >= PROBE_W * PROBE_H * 4) {
          this.verifiedCount++;
          this.pipeline.verified++;
          if (!sameBytes(pixels, reference)) {
            // This machine reads the asynchronous probe differently: never trust it. Decide on the synchronous probe and stop pipelining.
            this.pipeline.mismatched++;
            this.disable('mismatch');
            pixels = reference;
          }
        } else {
          // A successful asynchronous read is not enough when this frame is due for a parity check but the synchronous
          // reference is unavailable. Keep the last verified picture; the next frame can retry both paths.
          pixels = null;
        }
      }
    }
    return this.decide(context, pixels, tSec, () => draw(source));
  }

  /** Forget the queued frame: it will never be shown (a mode change, a teardown, a disposed source). */
  dropQueued(): void {
    if (!this.queuedSource) return;
    this.reader?.cancel();
    this.queuedSource = null;
    this.queuedPixels = undefined;
    this.pipeline.dropped++;
  }

  /** Turn pipelining off for good: from now on `queue` refuses and every frame is presented synchronously. */
  private disable(reason: 'mismatch' | 'failed-reads'): void {
    this.reader?.cancel();
    this.reader = null;
    this.pipeline.disabled ??= reason;
  }

  private sampleNow(source: CanvasImageSource): Uint8ClampedArray | null {
    try { return this.sample(source); } catch { return null; }
  }

  private decide(context: FlashGateContext, pixels: Uint8Array | Uint8ClampedArray | null, tSec: number, draw: () => void): FlashDecision {
    if (!pixels || pixels.length < PROBE_W * PROBE_H * 4) {
      // Hold the retained canvas. Keep history because no new frame was shown.
      this.available = false;
      context.globalAlpha = 1;
      this.heldDecision.mode = this.limiter.mode;
      return this.heldDecision;
    }
    this.available = true;
    const d = this.limiter.evaluate(computeFrameStatsRgba(pixels, PROBE_W, PROBE_H, this.stats), tSec);
    const w = context.canvas.width;
    const h = context.canvas.height;
    context.globalAlpha = d.blend;
    try {
      draw();
    } finally {
      context.globalAlpha = 1;
    }
    // A presenter that resized its canvas cleared it (and reset globalAlpha to
    // 1), so the frame went up whole over black; the prediction is void.
    if (context.canvas.width !== w || context.canvas.height !== h) this.limiter.reset();
    return d;
  }
}

/**
 * Default sampler: one reused OffscreenCanvas; null where OffscreenCanvas 2D is unavailable.
 *
 * `smoothingQuality` sets `imageSmoothingQuality` on the probe context. Unset (the default, and what the Studio uses) the context keeps
 * its own default, so the probe is exactly what it always was. The MPC host passes 'medium': a source presented at device resolution is
 * reduced 7.5x (1080p) to 15x (4K) into the 256x144 probe, and the default four-tap bilinear can alias fine strobing away, which is a
 * photosensitivity matter (docs/design/RESOLUTION-PIPELINE.md 5.8 and CONTRACT 5.3 item 1). Whether the limiter decision holds at those
 * sizes is checked on a display later; nothing here has been seen running.
 */
export function canvasProbeSampler(options: { smoothingQuality?: ImageSmoothingQuality } = {}): FlashProbeSampler {
  const quality = options?.smoothingQuality;
  const smoothingQuality = quality === 'low' || quality === 'medium' || quality === 'high' ? quality : undefined;
  let context: OffscreenCanvasRenderingContext2D | null = null;
  let failed = false;
  return (source) => {
    if (failed) return null;
    if (!context) {
      if (typeof OffscreenCanvas === 'undefined') { failed = true; return null; }
      context = new OffscreenCanvas(PROBE_W, PROBE_H).getContext('2d', { alpha: false });
      if (!context) { failed = true; return null; }
      context.imageSmoothingEnabled = true;
      if (smoothingQuality) context.imageSmoothingQuality = smoothingQuality;
    }
    try {
      context.drawImage(source, 0, 0, PROBE_W, PROBE_H);
      return context.getImageData(0, 0, PROBE_W, PROBE_H).data;
    } catch {
      // A detached bitmap or a tainted source: skip this frame, keep trying.
      return null;
    }
  };
}

/**
 * The synchronous probe of pipelined presentation (the gate's verification and fallback sampler in the shared Player host): the
 * same PROBE_W x PROBE_H downsample as `canvasProbeSampler`, but the downscale stays on an accelerated canvas that is never read
 * back, and only the 256x144 result is copied 1:1 into a small `willReadFrequently` canvas and read there. Two reasons:
 *  - Parity by construction with `glProbeReader`, which downsamples on an identical accelerated canvas. `canvasProbeSampler`'s
 *    canvas is read with getImageData, and Chromium turns a canvas read twice into a CPU raster canvas for good
 *    (kFallbackToCPUAfterReadbacks = 2), so from its third frame on it downscales on the CPU, whose rounding need not match the
 *    GPU's: the gate's byte-for-byte verification would then switch pipelining off within its first frames on such a machine.
 *  - It never needs a full-size CPU copy of a GPU frame (what drawing a texture-backed source into a CPU canvas takes); the
 *    synchronous read is the 147 KB probe only. Measured neutral on software GL (docs/PERFORMANCE.md); the GPU cost is unmeasured.
 * Null where OffscreenCanvas 2D is unavailable, while the downscale canvas has lost its context (a GPU reset: never a stale
 * probe), or when the source cannot be read.
 */
export function gpuProbeSampler(options: { smoothingQuality?: ImageSmoothingQuality } = {}): FlashProbeSampler {
  const quality = options?.smoothingQuality;
  const smoothingQuality = quality === 'low' || quality === 'medium' || quality === 'high' ? quality : undefined;
  let scale: OffscreenCanvasRenderingContext2D | null = null, read: OffscreenCanvasRenderingContext2D | null = null;
  let failed = false;
  return (source) => {
    if (failed) return null;
    if (!scale || !read) {
      if (typeof OffscreenCanvas === 'undefined') { failed = true; return null; }
      scale = new OffscreenCanvas(PROBE_W, PROBE_H).getContext('2d', { alpha: false });
      read = new OffscreenCanvas(PROBE_W, PROBE_H).getContext('2d', { alpha: false, willReadFrequently: true });
      if (!scale || !read) { failed = true; return null; }
      scale.imageSmoothingEnabled = true;
      if (smoothingQuality) scale.imageSmoothingQuality = smoothingQuality;
      read.imageSmoothingEnabled = false;
    }
    if (scale.isContextLost?.()) return null;
    try {
      scale.drawImage(source, 0, 0, PROBE_W, PROBE_H);
      read.drawImage(scale.canvas, 0, 0);
      return read.getImageData(0, 0, PROBE_W, PROBE_H).data;
    } catch {
      // A detached bitmap or a tainted source: skip this frame, keep trying.
      return null;
    }
  };
}

/**
 * The asynchronous probe for pipelined presentation, or null where it cannot exist (no OffscreenCanvas or WebGL2, a failed
 * setup). The probe is drawn exactly as `gpuProbeSampler` draws it (same size, smoothing and quality, into an accelerated 2D
 * OffscreenCanvas that is never read back), copied GPU to GPU into an RGBA8 texture (never sRGB: an sRGB destination takes ANGLE
 * D3D11's CPU copy fallback) and read with `readPixels` into a pixel-pack buffer behind a fence. `poll` checks the fence with a
 * zero timeout and reads the buffer only once it has signalled, so neither call waits for the GPU. Pass the gate sampler's
 * `smoothingQuality`.
 *
 * Stale bytes are impossible by construction: WebGL reports most failures as GL errors, not exceptions, and reading `getError`
 * would cost a GPU round trip per frame. So every `begin` first clears the probe texture to transparent black and re-specifies
 * (zeroes) the pack buffer; the probe canvas is opaque, so a real probe has alpha 255 everywhere, and `poll` returns null (the
 * gate then probes that frame synchronously) when any alpha byte is not 255: an upload or a read that silently failed can never
 * hand over an older frame's probe. A lost probe canvas (`isContextLost`) refuses to begin.
 */
export function glProbeReader(options: { smoothingQuality?: ImageSmoothingQuality } = {}): FlashProbeReader | null {
  const scope = globalThis as { OffscreenCanvas?: typeof OffscreenCanvas; WebGL2RenderingContext?: typeof WebGL2RenderingContext };
  const Canvas = scope.OffscreenCanvas, GL2 = scope.WebGL2RenderingContext;
  if (typeof Canvas !== 'function' || typeof GL2 !== 'function') return null;
  const quality = options?.smoothingQuality;
  const smoothingQuality = quality === 'low' || quality === 'medium' || quality === 'high' ? quality : undefined;
  try {
    const probeCanvas = new Canvas(PROBE_W, PROBE_H);
    const probe = probeCanvas.getContext('2d', { alpha: false });
    const gl = new Canvas(1, 1).getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    if (!probe || !(gl instanceof GL2)) return null;
    probe.imageSmoothingEnabled = true;
    if (smoothingQuality) probe.imageSmoothingQuality = smoothingQuality;
    const texture = gl.createTexture(), framebuffer = gl.createFramebuffer(), buffer = gl.createBuffer();
    if (!texture || !framebuffer || !buffer) return null;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, PROBE_W, PROBE_H);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    // Bound for both reading and drawing (the sentinel clear); this context draws nothing else.
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    // Checked once at setup, never per frame.
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
    gl.clearColor(0, 0, 0, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    // The canvas bytes as they are: no flip, no premultiplication change, no colour conversion (the probe is opaque).
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
    const pixels = new Uint8Array(PROBE_W * PROBE_H * 4);
    let fence: WebGLSync | null = null, lost = false;
    const release = (): void => {
      if (!fence) return;
      try { gl.deleteSync(fence); } catch { /* a lost context already dropped it */ }
      fence = null;
    };
    const alive = (): boolean => {
      if (!lost && gl.isContextLost()) lost = true;
      return !lost;
    };
    return {
      get usable() { return alive(); },
      begin(source) {
        release();
        if (!alive() || probe.isContextLost?.()) return false;
        try {
          probe.drawImage(source, 0, 0, PROBE_W, PROBE_H);
          gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
          // The sentinel: the texture transparent and the pack buffer zeroed before this frame's upload and read.
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, PROBE_W, PROBE_H, gl.RGBA, gl.UNSIGNED_BYTE, probeCanvas);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
          gl.bufferData(gl.PIXEL_PACK_BUFFER, PROBE_W * PROBE_H * 4, gl.STREAM_READ);
          gl.readPixels(0, 0, PROBE_W, PROBE_H, gl.RGBA, gl.UNSIGNED_BYTE, 0);
          fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
          gl.flush();
          return fence !== null;
        } catch {
          // A detached bitmap or a tainted source: the caller presents this frame synchronously.
          release();
          return false;
        }
      },
      poll() {
        if (!fence) return null;
        if (!alive()) { fence = null; return null; }
        try {
          const status = gl.clientWaitSync(fence, 0, 0);
          if (status === gl.TIMEOUT_EXPIRED) return undefined;
          if (status === gl.WAIT_FAILED) { release(); return null; }
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
          gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
          release();
          // Any sentinel alpha left: the upload or the read failed without an exception. Never an older probe.
          for (let i = 3; i < pixels.length; i += 4) if (pixels[i] !== 255) return null;
          return pixels;
        } catch {
          release();
          return null;
        }
      },
      cancel() { release(); },
    };
  } catch {
    return null;
  }
}
