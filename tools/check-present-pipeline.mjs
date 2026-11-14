// Pipelined presentation (src/flash-gate.ts queue/ready/presentQueued, glProbeReader; src/mpc-host.ts queuedFrame; the Multiview
// presentReady hook). CPU only: a fake asynchronous reader, a fake WebGL2 context whose fences the check signals, and the real shared
// Player host with fake DOM, canvases and workers. No browser, GPU or application launched.
//  A. The gate: a queued frame is never drawn before its probe is read; its decision equals the synchronous gate's for the same pixels
//     and times; a failed or timed-out read falls back to the synchronous probe of the same source; a byte mismatch decides on the
//     synchronous probe and turns pipelining off; off mode, drop, supersede, held frames and globalAlpha restore.
//  B. glProbeReader: the exact WebGL2 protocol (RGBA8 texture, pixel-pack buffer, fence, zero-timeout poll, read only after the fence),
//     no per-frame getError/finish/getImageData, lost contexts (WebGL and the 2D probe canvas), null wherever it cannot exist, and the
//     sentinel (a cleared texture and a zeroed pack buffer before every read, any alpha other than 255 = a failed read, never an older
//     probe). gpuProbeSampler: the synchronous probe that downsamples exactly like the reader (an accelerated canvas never read back,
//     copied 1:1 into a willReadFrequently canvas), its lost-context and failure handling.
//  C. The real host: nothing reaches the display before the fence signals, the drawn source is the probed source, a queued bitmap is not
//     closed until drawn (a newer frame hands it over), a byte mismatch falls back to synchronous presentation, Multiview never redraws
//     its surface while a composite waits, and teardown closes every frame.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

let checks = 0;
const ok = (v, m) => { checks++; assert.ok(v, m); }, same = (a, b, m) => { checks++; assert.deepEqual(a, b, m); };
async function load(path) {
  const r = await build({ entryPoints: [path], bundle: true, format: 'esm', write: false, logLevel: 'error' });
  return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);
}
const { FlashGate, PROBE_W, PROBE_H, PROBE_VERIFY_FIRST, PROBE_VERIFY_EVERY, PROBE_MAX_WAIT_MS, PROBE_FAILED_READS_LIMIT, glProbeReader, gpuProbeSampler } = await load('src/flash-gate.ts');
const N = PROBE_W * PROBE_H * 4;

// ------------------------------------------------------------------------------------------------ A. the gate
{
  const probe = new Uint8ClampedArray(N);
  const sampler = () => probe.slice();
  /** A reader that finishes after `polls` polls with a copy of `probe` (or `override`), logging every call. */
  const fakeReader = (polls = 1) => {
    const r = { log: [], usable: true, pending: 0, data: null, override: null, failNext: false, refuse: false,
      begin(source) { this.log.push(['begin', source]); if (this.refuse) return false; this.pending = polls; this.data = (this.override ?? probe).slice(); return true; },
      poll() { this.log.push(['poll']); if (this.failNext) { this.failNext = false; return null; } if (this.pending-- > 0) return undefined; return this.data; },
      cancel() { this.log.push(['cancel']); } };
    return r;
  };
  const ctx = () => ({ globalAlpha: 1, canvas: { width: 640, height: 360 } });
  // 1. The same strobe through a synchronous gate and a pipelined gate: identical decisions at identical times, drawn only once read.
  const syncGate = new FlashGate('limit', sampler), reader = fakeReader(2), piped = new FlashGate('limit', sampler, reader);
  const a = ctx(), b = ctx(), source = { tag: 'frame' };
  let drawnA = 0, drawnB = 0, early = 0;
  for (let f = 0; f < 240; f++) {
    probe.fill(Math.floor(f / 3) % 2 ? 255 : 0);
    const t = f / 60, ms = f * 1000 / 60;
    const expected = { ...syncGate.present(a, source, t, () => { drawnA++; }) };
    ok(piped.queue(source, ms), 'a frame queues while pipelining');
    ok(!piped.queue({}, ms), 'one frame at a time');
    for (let p = 0; p < 2; p++) { ok(piped.presentQueued(b, t, ms, () => { early++; }) === null, 'nothing drawn while the probe runs'); }
    let alpha = -1;
    const got = piped.presentQueued(b, t, ms, (s) => { drawnB++; alpha = b.globalAlpha; ok(s === source, 'the queued source is drawn'); });
    same({ ...got }, expected, `decision ${f} equals the synchronous gate's`);
    ok(alpha === got.blend && b.globalAlpha === 1, 'drawn under the blend, alpha restored');
  }
  ok(early === 0 && drawnA === 240 && drawnB === 240, 'every queued frame drawn once, never early');
  ok(piped.pipeline.verified === PROBE_VERIFY_FIRST && piped.pipeline.mismatched === 0, `verified the first ${PROBE_VERIFY_FIRST} queued frames`);
  ok(piped.pipelined, 'still pipelining after matching verifications');
  // The periodic verification: frame PROBE_VERIFY_EVERY is compared again.
  let sampled = 0;
  const counting = new FlashGate('limit', () => { sampled++; return probe.slice(); }, fakeReader(0)), c = ctx();
  for (let f = 1; f <= PROBE_VERIFY_EVERY; f++) { counting.queue(source, f); counting.presentQueued(c, f / 60, f, () => {}); }
  ok(sampled === PROBE_VERIFY_FIRST + 1 && counting.pipeline.verified === PROBE_VERIFY_FIRST + 1, `re-verified at frame ${PROBE_VERIFY_EVERY} (sampled ${sampled})`);

  // A scheduled parity check with no synchronous reference cannot authorize the asynchronous bytes to reach the screen.
  let referenceReady = false, parityDraws = 0;
  const guarded = new FlashGate('limit', () => referenceReady ? probe.slice() : null, fakeReader(0)), cg = ctx();
  probe.fill(255); guarded.queue(source, 0);
  const unverified = guarded.presentQueued(cg, 0, 0, () => { parityDraws++; });
  ok(unverified.blend === 0 && parityDraws === 0 && !guarded.available, 'missing parity reference holds the previous verified frame');
  referenceReady = true; guarded.queue(source, 1);
  const verified = guarded.presentQueued(cg, 1 / 60, 1, () => { parityDraws++; });
  ok(verified.blend === 1 && parityDraws === 1 && guarded.available && guarded.pipeline.verified === 1, 'presentation resumes after a valid parity check');

  // 2. A failed read: the same source is probed synchronously; the decision is the synchronous one.
  const failing = fakeReader(0), g2 = new FlashGate('limit', sampler, failing), s2 = new FlashGate('limit', sampler), c2 = ctx(), d2 = ctx();
  probe.fill(200);
  failing.failNext = true; g2.queue(source, 0);
  const fell = g2.presentQueued(c2, 0, 0, () => {}), ref = s2.present(d2, source, 0, () => {});
  same({ ...fell }, { ...ref }, 'a failed read decides on the synchronous probe');
  ok(g2.pipeline.fallbacks === 1 && failing.log.some(([k]) => k === 'cancel'), 'counted as a fallback, read cancelled');

  // 3. A probe that never finishes: held until PROBE_MAX_WAIT_MS, then probed synchronously.
  const stuck = fakeReader(1e9), g3 = new FlashGate('limit', sampler, stuck), c3 = ctx();
  g3.queue(source, 1000);
  ok(!g3.ready(1000 + PROBE_MAX_WAIT_MS - 1) && g3.presentQueued(c3, 1, 1000 + PROBE_MAX_WAIT_MS - 1, () => { throw Error('early'); }) === null, 'held before the timeout');
  let late = 0; ok(g3.presentQueued(c3, 2, 1000 + PROBE_MAX_WAIT_MS, () => { late++; }) !== null && late === 1 && g3.pipeline.fallbacks === 1, 'drawn on the synchronous probe after the timeout');

  // 4. A byte mismatch: that frame is decided on the synchronous probe, and pipelining stops for good.
  const liar = fakeReader(0), g4 = new FlashGate('limit', sampler, liar), s4 = new FlashGate('limit', sampler), c4 = ctx(), d4 = ctx();
  for (let f = 0; f < 3; f++) { probe.fill(f % 2 ? 255 : 0); g4.queue(source, f); same({ ...g4.presentQueued(c4, f / 60, f, () => {}) }, { ...s4.present(d4, source, f / 60, () => {}) }, 'matching frames agree'); }
  liar.override = new Uint8ClampedArray(N).fill(9); probe.fill(255);
  g4.queue(source, 3);
  same({ ...g4.presentQueued(c4, 3 / 60, 3, () => {}) }, { ...s4.present(d4, source, 3 / 60, () => {}) }, 'a mismatching frame is decided on the synchronous probe');
  ok(g4.pipeline.mismatched === 1 && !g4.pipelined && !g4.queue(source, 4) && g4.pipeline.disabled === 'mismatch', 'pipelining off after a mismatch');

  // 4b. Failed reads in a row turn pipelining off (every frame would be probed twice); a good read resets the run; timeouts never count.
  {
    const flaky = fakeReader(0), g = new FlashGate('limit', sampler, flaky), c = ctx(), s4b = new FlashGate('limit', sampler), d = ctx();
    for (let f = 0; f < PROBE_FAILED_READS_LIMIT - 1; f++) { flaky.failNext = true; g.queue(source, f); same({ ...g.presentQueued(c, f / 60, f, () => {}) }, { ...s4b.present(d, source, f / 60, () => {}) }, 'a failed read is decided on the synchronous probe'); }
    ok(g.pipelined && g.pipeline.disabled === null, `still pipelining after ${PROBE_FAILED_READS_LIMIT - 1} failed reads`);
    g.queue(source, 100); g.presentQueued(c, 2, 100, () => {});
    for (let f = 0; f < PROBE_FAILED_READS_LIMIT - 1; f++) { flaky.failNext = true; g.queue(source, 200 + f); g.presentQueued(c, 3 + f / 60, 200 + f, () => {}); }
    ok(g.pipelined && g.pipeline.disabled === null, `a good read resets the run (${PROBE_FAILED_READS_LIMIT - 1} failed since)`);
    flaky.failNext = true; g.queue(source, 301); let shown = 0; g.presentQueued(c, 4.1, 301, () => { shown++; });
    ok(shown === 1 && !g.pipelined && !g.queue(source, 302) && g.pipeline.disabled === 'failed-reads', `${PROBE_FAILED_READS_LIMIT} failed reads in a row: that frame is still decided and shown, then pipelining is off`);
    const slow = fakeReader(1e9), t = new FlashGate('limit', sampler, slow), ct = ctx();
    for (let f = 0; f < PROBE_FAILED_READS_LIMIT + 2; f++) { t.queue(source, f * 2000); t.presentQueued(ct, f, f * 2000 + PROBE_MAX_WAIT_MS, () => {}); }
    ok(t.pipelined && t.pipeline.fallbacks === PROBE_FAILED_READS_LIMIT + 2 && t.pipeline.disabled === null, 'timeouts fall back but never turn pipelining off');
  }

  // 5. Off mode, supersede, drop, a reader that refuses, and an unreadable source.
  const g5 = new FlashGate('off', sampler, fakeReader(0));
  ok(!g5.pipelined && !g5.queue(source, 0), 'off mode never queues');
  const g6 = new FlashGate('limit', sampler, fakeReader(5)), c6 = ctx();
  g6.queue(source, 0); g6.setMode('off');
  let whole = -1; ok(g6.presentQueued(c6, 0, PROBE_MAX_WAIT_MS, () => { whole = c6.globalAlpha; }).blend === 1 && whole === 1, 'switched off while queued: drawn whole');
  const g7 = new FlashGate('limit', sampler, fakeReader(5)), c7 = ctx();
  g7.queue({ tag: 'old' }, 0); g7.present(c7, { tag: 'new' }, 0, () => {});
  ok(!g7.queued && g7.pipeline.dropped === 1, 'a synchronous present supersedes (drops) the queued frame');
  const r8 = fakeReader(5), g8 = new FlashGate('limit', sampler, r8);
  g8.queue(source, 0); g8.dropQueued();
  ok(!g8.queued && g8.presentQueued(ctx(), 0, 1e9, () => { throw Error('dropped frame drawn'); }) === null && r8.log.at(-1)[0] === 'cancel', 'a dropped frame is never drawn');
  const r9 = fakeReader(0); r9.refuse = true;
  ok(!new FlashGate('limit', sampler, r9).queue(source, 0), 'a refused begin presents synchronously');
  const blind = new FlashGate('limit', () => null, Object.assign(fakeReader(0), { failNext: true })), cb = ctx();
  blind.queue(source, 0);
  const held = blind.presentQueued(cb, 0, 0, () => { throw Error('unmeasured draw'); });
  ok(held.blend === 0 && !blind.available && cb.globalAlpha === 1, 'no probe at all: hold the retained frame');
  const throwing = new FlashGate('limit', sampler, fakeReader(0)), ct = ctx();
  throwing.queue(source, 0);
  let threw = false; try { throwing.presentQueued(ct, 0, 0, () => { throw Error('draw failed'); }); } catch { threw = true; }
  ok(threw && ct.globalAlpha === 1, 'globalAlpha restored when the draw throws');
}

// ------------------------------------------------------------------------------------------------ B. glProbeReader on a fake WebGL2
const GL = { TEXTURE_2D: 0x0DE1, RGBA8: 0x8058, SRGB8_ALPHA8: 0x8C43, RGBA: 0x1908, UNSIGNED_BYTE: 0x1401, READ_FRAMEBUFFER: 0x8CA8, COLOR_ATTACHMENT0: 0x8CE0,
  FRAMEBUFFER_COMPLETE: 0x8CD5, PIXEL_PACK_BUFFER: 0x88EB, STREAM_READ: 0x88E1, SYNC_GPU_COMMANDS_COMPLETE: 0x9117, TIMEOUT_EXPIRED: 0x911B,
  ALREADY_SIGNALED: 0x911A, CONDITION_SATISFIED: 0x911C, WAIT_FAILED: 0x911D, NEAREST: 0x2600, TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
  UNPACK_FLIP_Y_WEBGL: 0x9240, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241, UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243, NONE: 0, PACK_ALIGNMENT: 0x0D05 };
const glEnv = { log: [], fences: [], lost: false, probeLost: false, incomplete: false, fill: 0, alpha: 255, holes: 0 };
class FakeWebGL2 {
  constructor(canvas) { Object.assign(this, GL); this.canvas = canvas; }
  isContextLost() { return glEnv.lost; }
  createTexture() { return {}; } createFramebuffer() { return {}; } createBuffer() { return {}; }
  bindTexture() {} bindFramebuffer() {} framebufferTexture2D() {} texParameteri() {} clearColor(...c) { glEnv.log.push(['clearColor', ...c]); } clear(bits) { glEnv.log.push(['clear', bits]); }
  bindBuffer(target) { glEnv.log.push(['bindBuffer', target]); }
  texStorage2D(target, levels, format, w, h) { glEnv.log.push(['texStorage2D', format, w, h]); }
  checkFramebufferStatus() { glEnv.log.push(['checkFramebufferStatus']); return glEnv.incomplete ? 0 : GL.FRAMEBUFFER_COMPLETE; }
  bufferData(target, size, usage) { glEnv.log.push(['bufferData', target, size, usage]); }
  pixelStorei(k, v) { glEnv.log.push(['pixelStorei', k, v]); }
  texSubImage2D(...args) { glEnv.log.push(['texSubImage2D', args.length, args.at(-1)]); }
  readPixels(x, y, w, h, format, type, offset) { glEnv.log.push(['readPixels', w, h, format, type, offset]); }
  fenceSync() { const f = { signaled: false, deleted: false }; glEnv.fences.push(f); glEnv.log.push(['fenceSync']); return f; }
  flush() { glEnv.log.push(['flush']); }
  clientWaitSync(f, flags, timeout) { glEnv.log.push(['clientWaitSync', flags, timeout]); return f.signaled ? GL.ALREADY_SIGNALED : GL.TIMEOUT_EXPIRED; }
  getBufferSubData(target, offset, dst) { glEnv.log.push(['getBufferSubData', target, offset, dst.length]); dst.fill(glEnv.fill); for (let i = 3; i < dst.length; i += 4) dst[i] = glEnv.alpha; for (let i = 0; i < glEnv.holes; i++) dst[dst.length - 1 - 4 * i] = 0; }
  deleteSync(f) { f.deleted = true; glEnv.log.push(['deleteSync']); }
  getError() { glEnv.log.push(['getError']); return 0; } finish() { glEnv.log.push(['finish']); }
}
const signalAll = () => { for (const f of glEnv.fences) f.signaled = true; };
class Fake2D {
  constructor(canvas) { this.canvas = canvas; this.globalAlpha = 1; this.imageSmoothingEnabled = true; this.draws = []; }
  isContextLost() { return glEnv.probeLost; }
  drawImage(source, ...rest) { this.draws.push({ source, rest }); glEnv.log.push(['2d.drawImage', this.canvas.width, this.canvas.height]); }
  getImageData(x, y, w, h) { glEnv.log.push(['getImageData', w, h]); return { data: new Uint8ClampedArray(w * h * 4).fill(255) }; }
}
{
  const scope = globalThis;
  const saved = { OffscreenCanvas: scope.OffscreenCanvas, WebGL2RenderingContext: scope.WebGL2RenderingContext };
  try {
    delete scope.OffscreenCanvas; delete scope.WebGL2RenderingContext;
    ok(glProbeReader() === null, 'no OffscreenCanvas: no reader');
    scope.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } getContext(kind) { return kind === 'webgl2' ? {} : new Fake2D(this); } };
    ok(glProbeReader() === null, 'no WebGL2RenderingContext: no reader');
    scope.WebGL2RenderingContext = FakeWebGL2;
    ok(glProbeReader() === null, 'a context that is not WebGL2 (the host checks\' 2D fakes): no reader');
    scope.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } getContext(kind, options) { this.options = options; return kind === 'webgl2' ? new FakeWebGL2(this) : (this.ctx ??= new Fake2D(this)); } };
    glEnv.incomplete = true; ok(glProbeReader() === null, 'an incomplete framebuffer: no reader'); glEnv.incomplete = false;
    glEnv.log.length = 0;
    const reader = glProbeReader({ smoothingQuality: 'medium' });
    ok(reader && reader.usable, 'reader created');
    const setup = glEnv.log.splice(0);
    ok(setup.some(([k, f, w, h]) => k === 'texStorage2D' && f === GL.RGBA8 && w === PROBE_W && h === PROBE_H) && !setup.some(([k, f]) => k === 'texStorage2D' && f === GL.SRGB8_ALPHA8), 'RGBA8 probe texture, never sRGB');
    ok(setup.some(([k, ...c]) => k === 'clearColor' && c.join() === '0,0,0,0'), 'the sentinel colour is transparent black');
    for (const [k, v] of [[GL.UNPACK_FLIP_Y_WEBGL, false], [GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false], [GL.UNPACK_COLORSPACE_CONVERSION_WEBGL, GL.NONE]]) ok(setup.some(([n, kk, vv]) => n === 'pixelStorei' && kk === k && vv === v), `unpack flag ${k} = ${v}`);
    const src = { tag: 'bitmap' };
    ok(reader.begin(src), 'begin');
    const frameLog = glEnv.log.splice(0), frame = frameLog.map(([k]) => k);
    same(frame.filter((k) => k !== 'bindBuffer'), ['2d.drawImage', 'clear', 'texSubImage2D', 'bufferData', 'readPixels', 'fenceSync', 'flush'], `begin: probe draw, sentinel clear, GPU copy, zeroed pack buffer, read into it, fence, flush (${frame.join(',')})`);
    ok(frameLog.some(([k, t, size, u]) => k === 'bufferData' && t === GL.PIXEL_PACK_BUFFER && size === N && u === GL.STREAM_READ), 'the pack buffer is one probe, re-specified (zeroed) every frame');
    const read = glEnv.log.length;
    ok(reader.poll() === undefined, 'pending while the fence has not signalled');
    const pending = glEnv.log.slice(read);
    ok(pending.some(([k, flags, timeout]) => k === 'clientWaitSync' && flags === 0 && timeout === 0) && !pending.some(([k]) => k === 'getBufferSubData'), 'zero-timeout fence check, no read before it signals');
    signalAll(); glEnv.fill = 42;
    const px = reader.poll();
    ok(px && px.length === N && px[0] === 42 && px[3] === 255, 'the buffer is read once the fence signalled');
    ok(glEnv.fences.every((f) => f.deleted), 'the fence is deleted after the read');
    ok(!glEnv.log.some(([k]) => k === 'getError' || k === 'finish' || k === 'getImageData' || k === 'checkFramebufferStatus'), 'no getError, finish, getImageData or status check per frame');
    ok(reader.poll() === null, 'nothing in flight: null');
    // The sentinel: a read that left the cleared texture's alpha (an upload or readPixels that failed without an exception) is a failed read.
    for (const [alpha, holes, what] of [[0, 0, 'the whole probe'], [255, 1, 'one pixel'], [254, 0, 'a near-opaque alpha']]) {
      glEnv.alpha = alpha; glEnv.holes = holes; reader.begin(src); signalAll();
      ok(reader.poll() === null, `sentinel alpha left in ${what}: null, never the bytes (the gate probes synchronously)`);
    }
    glEnv.alpha = 255; glEnv.holes = 0;
    {
      const stale = new FlashGate('limit', () => new Uint8ClampedArray(N).fill(255), reader), c = { globalAlpha: 1, canvas: { width: 640, height: 360 } };
      glEnv.alpha = 0; ok(stale.queue(src, 0), 'queued'); signalAll();
      let drawn = 0; ok(stale.presentQueued(c, 0, 0, () => { drawn++; }) !== null && drawn === 1 && stale.pipeline.fallbacks === 1, 'a sentinel read through the gate: decided on the synchronous probe of the same source');
      glEnv.alpha = 255;
    }
    glEnv.probeLost = true;
    ok(!reader.begin(src) && reader.usable, 'a lost probe canvas refuses to begin (that frame is probed synchronously); the reader stays usable');
    glEnv.probeLost = false;
    ok(reader.begin(src), 'and begins again once the canvas is restored'); reader.cancel();
    reader.begin(src); reader.cancel(); ok(glEnv.fences.at(-1).deleted, 'cancel deletes the fence');
    glEnv.lost = true;
    ok(!reader.usable && !reader.begin(src), 'a lost context: unusable, begin refuses');
    glEnv.lost = false;
    const lostLater = glProbeReader(); lostLater.begin(src); glEnv.lost = true;
    ok(lostLater.poll() === null, 'context lost while reading: the read failed (the gate then probes synchronously)');
    glEnv.lost = false;
    const badSource = glProbeReader(); scope.OffscreenCanvas.prototype.getContext;
    const throwingProbe = { tag: 'detached' };
    const probeCtx = Fake2D.prototype.drawImage;
    Fake2D.prototype.drawImage = function (source, ...rest) { if (source === throwingProbe) throw Error('detached'); return probeCtx.call(this, source, ...rest); };
    ok(!badSource.begin(throwingProbe), 'a detached source: begin refuses (the host presents that frame synchronously)');
    Fake2D.prototype.drawImage = probeCtx;
    // gpuProbeSampler: two canvases, created once; the downscale canvas is accelerated (no willReadFrequently) and never read; the read
    // canvas is willReadFrequently with smoothing off and receives a 1:1 copy; only it is read.
    const canvases = [];
    scope.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; canvases.push(this); } getContext(kind, options) { this.options = options; return kind === 'webgl2' ? new FakeWebGL2(this) : (this.ctx ??= new Fake2D(this)); } };
    glEnv.log.length = 0;
    const sampler = gpuProbeSampler({ smoothingQuality: 'medium' }), frameSource = { tag: 'frame' };
    const first = sampler(frameSource), second = sampler(frameSource);
    ok(first && first.length === N && second && canvases.length === 2, 'two probe canvases, created once');
    const [scaleCanvas, readCanvas] = canvases;
    ok(scaleCanvas.width === PROBE_W && scaleCanvas.height === PROBE_H && readCanvas.width === PROBE_W && readCanvas.height === PROBE_H, 'both probe-sized');
    same(scaleCanvas.options, { alpha: false }, 'the downscale canvas is an ordinary (GPU-rastered) canvas: no willReadFrequently');
    same(readCanvas.options, { alpha: false, willReadFrequently: true }, 'the read canvas is willReadFrequently');
    ok(scaleCanvas.ctx.imageSmoothingEnabled === true && scaleCanvas.ctx.imageSmoothingQuality === 'medium' && readCanvas.ctx.imageSmoothingEnabled === false, 'the reader\'s smoothing on the downscale, none on the 1:1 copy');
    ok(scaleCanvas.ctx.draws.every((d) => d.source === frameSource && d.rest.join() === `0,0,${PROBE_W},${PROBE_H}`) && readCanvas.ctx.draws.every((d) => d.source === scaleCanvas && d.rest.join() === '0,0'), 'the source is scaled on the downscale canvas, copied 1:1 into the read canvas');
    ok(glEnv.log.filter(([k, w]) => k === 'getImageData' && w === PROBE_W).length === 2, 'one probe-sized read per call');
    const reads = []; const realRead = Fake2D.prototype.getImageData; Fake2D.prototype.getImageData = function (...a) { reads.push(this.canvas); return realRead.apply(this, a); };
    sampler(frameSource); Fake2D.prototype.getImageData = realRead;
    ok(reads.length === 1 && reads[0] === readCanvas, 'the downscale canvas is never read back (it stays GPU-rastered)');
    glEnv.probeLost = true; ok(sampler(frameSource) === null, 'a lost downscale canvas: null (the gate holds), never a stale probe'); glEnv.probeLost = false;
    ok(sampler(frameSource) !== null, 'and probes again once restored');
    Fake2D.prototype.drawImage = function (source, ...rest) { if (source === throwingProbe) throw Error('detached'); return probeCtx.call(this, source, ...rest); };
    ok(sampler(throwingProbe) === null && sampler(frameSource) !== null, 'an unreadable source: null for that frame, and it keeps trying');
    Fake2D.prototype.drawImage = probeCtx;
    delete scope.OffscreenCanvas;
    ok(gpuProbeSampler()(frameSource) === null, 'no OffscreenCanvas: null');
  } finally {
    if (saved.OffscreenCanvas === undefined) delete scope.OffscreenCanvas; else scope.OffscreenCanvas = saved.OffscreenCanvas;
    if (saved.WebGL2RenderingContext === undefined) delete scope.WebGL2RenderingContext; else scope.WebGL2RenderingContext = saved.WebGL2RenderingContext;
  }
}

// ------------------------------------------------------------------------------------------------ C. the real shared host
const catalog = Array.from({ length: 6 }, (_, i) => ({ name: `Synthetic preset ${i}`, sha256: (i + 1).toString(16).padStart(64, '0'), autoEligible: true, kind: 'nerv', scene: 'radar', folder: 'Fixture set' }));
const result = await build({ entryPoints: ['src/mpc-host.ts'], bundle: true, format: 'esm', write: false, logLevel: 'error', define: { 'import.meta.url': '"https://aaavs.invalid/dist/mpc-host.js"' }, plugins: [{ name: 'synthetic-library', setup(b) {
  b.onResolve({ filter: /(local-collection|mpc-management|mpc-bitmap-dependencies)\.ts$/ }, (args) => ({ path: args.path, namespace: 'fixture' }));
  b.onLoad({ filter: /.*/, namespace: 'fixture' }, (args) => ({ contents: args.path.includes('local-collection')
    ? 'export async function fetchLocalTitles(){return null;} export async function fetchLocalAvsCatalog(){return globalThis.catalog;} export async function fetchLocalAvsPreset(){return new Uint8Array([1,2,3,4]);} export function isSceneKind(p){return p?.kind==="nerv"||p?.kind==="hud";} export async function fetchLocalAvsSources(){return new Map();} export function parseLocalAvsSources(){return new Map();}'
    : args.path.includes('management') ? 'export class PresetManagement{open=false;constructor(a){globalThis.actions=a;return new Proxy(this,{get:(t,k)=>k in t?t[k]:typeof k==="symbol"?undefined:()=>undefined});}}' : 'export async function loadPresetBitmaps(){return [];}' }));
} }] });
globalThis.catalog = catalog; globalThis.fetch = async () => { throw Error('synthetic offline fixture'); };
let now = 0, raf, listener, pagehide, timer = 0;
const timers = new Map(), workers = [], images = [], warnings = [];
let readbacks = 0;
Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true });
globalThis.setTimeout = (fn, ms) => { timers.set(++timer, { fn, at: now + ms }); return timer; }; globalThis.clearTimeout = (id) => timers.delete(id);
const realWarn = console.warn; console.warn = (...a) => warnings.push(a.join(' '));
const proxy2d = (canvas) => { const t = { canvas, globalAlpha: 1, imageSmoothingEnabled: true, draws: [] };
  return new Proxy(t, { get(o, k) { if (k in o) return o[k]; if (k === 'drawImage') return (source, ...rest) => o.draws.push({ source, alpha: o.globalAlpha, rest }); if (k === 'getImageData') return (x, y, w, h) => { readbacks++; const data = new Uint8ClampedArray(w * h * 4); for (let i = 3; i < data.length; i += 4) data[i] = 255; return { data }; }; if (k === 'createPattern') return () => ({}); if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => ({ addColorStop() {} }); if (k === 'measureText') return (s) => ({ width: String(s).length * 6 }); return () => {}; }, set(o, k, v) { o[k] = v; return true; } }); };
class Element { constructor(tag) { this.tag = tag; this.children = []; this.style = {}; this.hidden = false; this.textContent = ''; } append(...items) { for (const i of items) { this.children.push(i); i.parentElement = this; } } prepend(...i) { this.children.unshift(...i); } replaceChildren(...i) { this.children = []; this.append(...i); } setAttribute(k, v) { this[k] = v; } focus() {} click() { this.onclick?.(); } remove() {} addEventListener(type, fn) { this[type] = fn; } all() { return [this, ...this.children.flatMap((c) => c.all?.() ?? [c])]; } }
class Canvas extends Element { constructor() { super('canvas'); this.width = 640; this.height = 360; this.clientWidth = 1280; this.clientHeight = 720; this.ctx = proxy2d(this); } getContext(kind) { return kind === 'webgl2' ? null : this.ctx; } getBoundingClientRect() { return { left: 0, top: 0, width: 1280, height: 720 }; } }
const body = new Element('body'); body.classList = { add() {}, remove() {}, contains() { return false; } };
const display = new Canvas();
const nodes = new Map([['#visualizer', display], ['#timing', new Element('div')], ['#preset', new Element('div')], ['#status', new Element('div')], ['#management', new Element('section')]]); body.append(...nodes.values());
const surfaces = [];
globalThis.document = { body, hidden: false, baseURI: 'https://aaavs.invalid/mpc.html', activeElement: null, createElement: (tag) => { if (tag !== 'canvas') return new Element(tag); const c = new Canvas(); surfaces.push(c); return c; }, querySelector: (id) => nodes.get(id) ?? null, addEventListener() {} };
globalThis.WebGL2RenderingContext = FakeWebGL2;
globalThis.OffscreenCanvas = class extends Canvas { constructor(w, h) { super(); this.width = w; this.height = h; } getContext(kind) { return kind === 'webgl2' ? new FakeWebGL2(this) : this.ctx; } };
globalThis.window = { chrome: { webview: { postMessage() {}, addEventListener(type, fn) { listener = fn; } } }, setTimeout: globalThis.setTimeout, addEventListener(type, fn) { if (type === 'pagehide') pagehide = fn; }, location: { reload() {} } };
globalThis.devicePixelRatio = 1; globalThis.requestAnimationFrame = (fn) => { raf = fn; };
globalThis.localStorage = { getItem: () => null, setItem() {} };
let hold = false; const held = [];
globalThis.Worker = class { constructor(url) { this.url = String(url); this.requests = []; this.dead = false; workers.push(this); }
  postMessage(m) { this.requests.push(m); const reply = () => { if (this.dead) return; if (m.type === 'load') this.onmessage({ data: { type: 'ready', generation: m.generation } }); if (m.type === 'render') { const bitmap = { width: m.width, height: m.height, closed: false, close() { ok(!this.closed, 'a frame is closed once'); this.closed = true; } }; images.push(bitmap); this.onmessage({ data: { type: 'frame', generation: m.generation, sequence: m.sequence, bitmap, width: m.width, height: m.height } }); } };
    if (hold && m.type === 'render') held.push(reply); else queueMicrotask(reply); }
  terminate() { this.dead = true; } };
const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
const tick = async (ms = 16) => { now += ms; raf(now); await flush(); };
const message = (data) => listener({ data });
glEnv.log.length = 0; glEnv.fences.length = 0; glEnv.fill = 0;
await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`); await flush(); await tick();
message({ type: 'audio', position: 0, epoch: 1, playing: true, pcm: Array(1152).fill(0) });
const shown = () => display.ctx.draws.filter((d) => images.includes(d.source));
const probed = () => glEnv.log.filter(([k]) => k === 'texSubImage2D').length;
// Run until frames flow, without ever signalling a fence: the display stays untouched.
for (let i = 0; i < 6; i++) { message({ type: 'audio', position: i * 0.02, epoch: 1, playing: true, pcm: Array(1152).fill(0) }); await tick(); }
ok(images.length > 0 && probed() > 0, 'frames arrive and their probes start');
same(shown().length, 0, 'nothing reaches the display before a fence signals');
ok(images.filter((b) => b.closed).length < images.length && !images.find((b) => b === images[0]).closed, 'the queued bitmap is still open while it waits');
const firstProbed = glEnv.log.find(([k]) => k === 'texSubImage2D') ? images[0] : null;
signalAll(); await tick();
ok(shown().length === 1 && shown()[0].source === firstProbed, 'once the fence signals, exactly the probed frame is drawn');
ok(!firstProbed.closed || images.indexOf(firstProbed) < images.length - 1, 'drawn before it was closed');
// Frames keep flowing with fences signalled every frame: each drawn source was open when drawn, and every older frame is closed.
for (let i = 0; i < 20; i++) { signalAll(); message({ type: 'audio', position: 0.2 + i * 0.02, epoch: 1, playing: true, pcm: Array(1152).fill(0) }); await tick(); }
const drawn = shown();
ok(drawn.length >= 10, `frames are presented while fences signal (${drawn.length})`);
ok(new Set(drawn.map((d) => d.source)).size === drawn.length, 'each frame drawn at most once');
ok(images.slice(0, -2).every((b) => b.closed), 'older frames are closed (handed over or released)');
const verified = readbacks;
ok(verified >= 8, `the first queued frames are verified against the synchronous probe (${verified} readbacks)`);
// A newer frame while one waits: the waiting bitmap is handed to the queue, not closed, then drawn and closed after.
// Replies are held so the queue drains first; then one frame arrives (and is probed on arrival) and a newer one follows before its fence.
hold = true;
for (let i = 0; i < 3; i++) { signalAll(); message({ type: 'audio', position: 1 + i * 0.02, epoch: 1, playing: true, pcm: Array(1152).fill(0) }); await tick(); }
const before = shown().length, probesBefore = probed();
ok(held.length === 1, 'one request outstanding'); for (const r of held.splice(0)) r(); await flush();
const waiting = images.at(-1);
ok(probed() === probesBefore + 1 && !waiting.closed, 'the arrived frame is probed on arrival and open');
message({ type: 'audio', position: 1.1, epoch: 1, playing: true, pcm: Array(1152).fill(0) }); await tick();
ok(shown().length === before, 'still not drawn: its fence has not signalled');
ok(held.length === 1, 'the worker was asked for the next frame meanwhile (the main thread did not wait)');
for (const r of held.splice(0)) r(); await flush();
const newer = images.at(-1);
ok(newer !== waiting && !waiting.closed, 'a newer frame does not close the queued bitmap');
signalAll(); await tick();
ok(shown().length === before + 1 && shown().at(-1).source === waiting && waiting.closed, 'the handed-over bitmap is drawn, then closed');
ok(!newer.closed, 'the newer frame is kept for the next presentation');
hold = false; for (const r of held.splice(0)) r(); await flush();
for (let i = 0; i < 3; i++) { signalAll(); message({ type: 'audio', position: 1.2 + i * 0.02, epoch: 1, playing: true, pcm: Array(1152).fill(0) }); await tick(); }
ok(shown().some((d) => d.source === newer), 'the newer frame is presented next');
// A mismatching probe (from now on the asynchronous bytes differ): the periodic verification catches it within PROBE_VERIFY_EVERY
// presented frames, that frame is decided on the synchronous probe, and the host presents synchronously for good (and says so once).
glEnv.fill = 7;
let ticks = 0;
for (; ticks < PROBE_VERIFY_EVERY + 40 && !warnings.length; ticks++) { signalAll(); message({ type: 'audio', position: 2 + ticks * 0.02, epoch: 1, playing: true, pcm: Array(1152).fill(0) }); await tick(); }
ok(warnings.length === 1 && warnings[0].includes('asynchronous flash probe') && ticks <= PROBE_VERIFY_EVERY + 2, `a verification mismatch is caught and reported once (${ticks} frames)`);
const texAfter = probed();
for (let i = 0; i < 10; i++) { message({ type: 'audio', position: 20 + i * 0.02, epoch: 1, playing: true, pcm: Array(1152).fill(0) }); await tick(); }
ok(probed() === texAfter, 'no asynchronous probe after a mismatch');
const syncShown = shown().length; await tick(); message({ type: 'audio', position: 21, epoch: 1, playing: true, pcm: Array(1152).fill(0) }); await tick(); await tick();
ok(shown().length > syncShown, 'frames are still presented (synchronously)');
pagehide(); await flush();
ok(images.every((b) => b.closed), 'teardown closes every frame, the queued one included');
console.warn = realWarn;

// Multiview: the session's side (no redraw or resize while the host is not ready) is checked in tools/check-multi-view-session.mjs;
// here, that the shared host reports a waiting composite to it.
const hostSource = (await import('node:fs')).readFileSync(resolve('src/mpc-host.ts'), 'utf8');
ok(hostSource.includes('presentReady:()=>!queuedFrame'), 'the shared host reports a waiting composite to the session');
// The A/B baseline: ?present=sync builds the shipped synchronous gate exactly (legacy sampler, no reader); pipelined pairs the reader with the
// sampler that downsamples exactly as it does.
ok(hostSource.includes("if (mode === 'sync') return new FlashGate('limit', canvasProbeSampler({ smoothingQuality: 'medium' }));")
  && hostSource.includes("return new FlashGate('limit', gpuProbeSampler({ smoothingQuality: 'medium' }), glProbeReader({ smoothingQuality: 'medium' }));"), 'sync = the shipped gate; pipelined = reader + matching synchronous probe');
console.log(`Pipelined presentation CPU checks PASS (${checks} assertions): gate decisions equal to the synchronous gate, never drawn before the probe is read, fallbacks, verification and mismatch shut-off; the WebGL2 reader protocol; the real host keeps queued sources intact and closes every frame. No browser, GPU or application launched.`);
