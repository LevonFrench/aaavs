import type { AvsComponent } from './types.ts';
import {
  AVS_EXACT_BLITTER_FEEDBACK_WGSL, AVS_EXACT_ROTO_BLITTER_WGSL,
  type AvsGpuPassContext, type PackedAvsGpuPass,
} from './gpu-frame-graph.ts';
import {
  buildAvsBlitterFeedbackGpuParams, buildAvsRotoBlitterGpuParams, decodeAvsBlitterFeedback, decodeAvsRotoBlitter,
  type AvsBlitterFeedbackConfig, type AvsRotoBlitterConfig,
} from './effects/blitter-gpu.ts';

/**
 * Roto Blitter and Blitter Feedback whose zoom or direction follows the beat.
 * The classic per-component state runs on the CPU and survives a resize, as
 * the classic registry's does; each frame's transform is written to the
 * uniform of the same exact kernel the fixed blitters use.
 */

/** A Roto Blitter (renderer 9) that reverses or rescales on the beat. */
export function remasteredRotoBlitterIsStateful(component: AvsComponent): boolean {
  if (component.list || component.apeId || component.effectId !== 9) return false;
  const config = decodeAvsRotoBlitter(component.payload);
  return config.beatReverse || config.beatScale;
}
/** A Blitter Feedback (renderer 4) that the fixed kernel does not take: it rescales on the beat, or sits at the neutral scale 32. */
export function remasteredBlitterFeedbackIsStateful(component: AvsComponent): boolean {
  if (component.list || component.apeId || component.effectId !== 4) return false;
  const config = decodeAvsBlitterFeedback(component.payload);
  return config.changeOnBeat || config.scale === 32;
}

/** The classic Roto Blitter state (final-low-count-builtins.ts, renderer 9), step for step. */
export class RemasteredRotoBlitterState {
  readonly config: AvsRotoBlitterConfig;
  private reverse = 1;
  private reversePosition = 1;
  private scalePosition: number;
  constructor(component: AvsComponent) {
    this.config = decodeAvsRotoBlitter(component.payload);
    this.scalePosition = this.config.zoom;
  }
  /** Advance once per frame; returns the zoom factor and rotation in degrees the classic handler blits with. */
  next(beat: boolean): { zoom: number; degrees: number } {
    const { zoom, direction, beatReverse, beatSpeed, beatZoom, beatScale } = this.config;
    if (beat && beatReverse) this.reverse = -this.reverse;
    if (!beatReverse) this.reverse = 1;
    this.reversePosition += (this.reverse - this.reversePosition) / (1 + beatSpeed * 4);
    if (this.reverse > 0 && this.reversePosition > this.reverse) this.reversePosition = this.reverse;
    if (this.reverse < 0 && this.reversePosition < this.reverse) this.reversePosition = this.reverse;
    if (beat && beatScale) this.scalePosition = beatZoom;
    let scale: number;
    if (zoom < beatZoom) { scale = Math.max(this.scalePosition, zoom); if (this.scalePosition > zoom) this.scalePosition -= 3; }
    else { scale = Math.min(this.scalePosition, zoom); if (this.scalePosition < zoom) this.scalePosition += 3; }
    return { zoom: 1 + (scale - 31) / 31, degrees: (direction - 32) * this.reversePosition };
  }
}

/** The classic Blitter Feedback state (classic.ts, renderer 4), step for step. */
export class RemasteredBlitterFeedbackState {
  readonly config: AvsBlitterFeedbackConfig;
  private position: number;
  constructor(component: AvsComponent) {
    this.config = decodeAvsBlitterFeedback(component.payload);
    this.position = this.config.scale;
  }
  /** Advance once per frame; returns the blit value the classic handler draws with. */
  next(beat: boolean): number {
    const { scale, beatScale, changeOnBeat } = this.config;
    if (beat && changeOnBeat) this.position = beatScale;
    let value: number;
    if (scale < beatScale) { value = Math.max(this.position, scale); this.position -= 3; }
    else { value = Math.min(this.position, scale); this.position += 3; }
    return Math.max(0, value);
  }
}

/** One compute kernel whose i32 uniform block is rewritten each frame; a frame without values is copied through. */
class UniformKernel {
  private readonly pipeline: GPUComputePipeline;
  private readonly params: GPUBuffer;
  private readonly values: Int32Array<ArrayBuffer>;
  private readonly groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();
  private active = false;
  constructor(private readonly device: GPUDevice, private readonly label: string, code: string, entryPoint: string, words: number,
    private readonly width: number, private readonly height: number) {
    this.pipeline = device.createComputePipeline({ label, layout: 'auto', compute: { module: device.createShaderModule({ label, code }), entryPoint } });
    this.values = new Int32Array(words);
    this.params = device.createBuffer({ label: label + ' parameters', size: this.values.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }
  set(values: readonly number[] | null): void {
    this.active = values !== null;
    if (!values) return;
    let changed = false;
    for (let i = 0; i < values.length; i++) if (this.values[i] !== values[i]) { this.values[i] = values[i]!; changed = true; }
    if (changed) this.device.queue.writeBuffer(this.params, 0, this.values);
  }
  encode(context: AvsGpuPassContext): void {
    if (!this.active) { context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, this.width * this.height * 4); return; }
    let targets = this.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); this.groups.set(context.source, targets); }
    let group = targets.get(context.target);
    if (!group) {
      group = context.device.createBindGroup({ label: this.label + ' buffers', layout: this.pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } }, { binding: 2, resource: { buffer: this.params } },
      ] });
      targets.set(context.target, group);
    }
    const pass = context.encoder.beginComputePass({ label: this.label });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.width * this.height / 256)); pass.end();
  }
  destroy(): void { this.params.destroy(); }
}

const CAPABILITY = (id: string, reason: string) => ({ id, backend: 'webgpu' as const, lane: 'exact' as const, byteExact: true, reason });

export class RemasteredRotoBlitterGpuPass implements PackedAvsGpuPass {
  readonly capability = CAPABILITY('remastered-roto-blitter-beat', 'Classic beat reverse and zoom state on the CPU; the exact fixed-point Roto Blitter kernel with the frame\'s transform.');
  private readonly kernel: UniformKernel;
  constructor(device: GPUDevice, private readonly state: RemasteredRotoBlitterState, private readonly width: number, private readonly height: number) {
    // Every transform the state can reach must fit the kernel: the zoom factor is largest at one end of the scale range.
    const { zoom, beatZoom, direction, blend, subpixel } = state.config;
    const factors = [zoom, beatZoom].map(scale => Math.abs(1 + (scale - 31) / 31));
    const largest = Math.trunc(Math.max(...factors) * 65_536) + 1, ds = (width - 1) * 65_536, dt = (height - 1) * 65_536;
    if (width < 2 || height < 2 || width > 16_384 || height > 16_384 || largest >= Math.min(ds, dt)
      || largest * (width - 1 + height - 1) + Math.max(ds, dt) > 0x7fffffff
      || !buildAvsRotoBlitterGpuParams(Math.max(...factors), direction - 32, blend, subpixel, width, height)) {
      throw new RangeError('Roto Blitter zoom range does not fit the exact kernel at this frame size');
    }
    this.kernel = new UniformKernel(device, 'REMASTERED Roto Blitter', AVS_EXACT_ROTO_BLITTER_WGSL, 'roto_blitter_main', 16, width, height);
  }
  update(beat: boolean): void {
    const { zoom, degrees } = this.state.next(beat);
    const values = buildAvsRotoBlitterGpuParams(zoom, degrees, this.state.config.blend, this.state.config.subpixel, this.width, this.height);
    if (!values) throw new Error('Roto Blitter transform left the exact kernel range');
    this.kernel.set([values.width, values.height, values.pixels, values.ds, values.dt, values.dsDx, values.dsDy, values.dtDx,
      values.dtDy, values.sStart, values.tStart, values.subpixel ? 1 : 0, values.blend ? 1 : 0]);
  }
  encode(context: AvsGpuPassContext): void { this.kernel.encode(context); }
  destroy(): void { this.kernel.destroy(); }
}

export class RemasteredBlitterFeedbackGpuPass implements PackedAvsGpuPass {
  readonly capability = CAPABILITY('remastered-blitter-feedback-beat', 'Classic beat scale state on the CPU; the exact fixed-point Blitter Feedback kernel with the frame\'s scale.');
  private readonly kernel: UniformKernel;
  constructor(device: GPUDevice, private readonly state: RemasteredBlitterFeedbackState, private readonly width: number, private readonly height: number) {
    // Every blit value the state can reach lies between the two configured scales; each must fit the kernel.
    const { scale, beatScale, changeOnBeat, blend, subpixel } = state.config;
    const low = Math.max(0, Math.min(scale, changeOnBeat ? beatScale : scale)), high = Math.max(0, scale, changeOnBeat ? beatScale : scale);
    if (!Number.isInteger(low) || !Number.isInteger(high) || high > 4_095) throw new RangeError('Blitter Feedback scale range does not fit the exact kernel');
    for (let value = low; value <= high; value++) {
      if (!buildAvsBlitterFeedbackGpuParams(value, blend, subpixel, width, height)) throw new RangeError('Blitter Feedback scale range does not fit the exact kernel at this frame size');
    }
    this.kernel = new UniformKernel(device, 'REMASTERED Blitter Feedback', AVS_EXACT_BLITTER_FEEDBACK_WGSL, 'blitter_feedback_main', 12, width, height);
  }
  update(beat: boolean): void {
    const values = buildAvsBlitterFeedbackGpuParams(this.state.next(beat), this.state.config.blend, this.state.config.subpixel, this.width, this.height);
    if (!values) throw new Error('Blitter Feedback scale left the exact kernel range');
    this.kernel.set(values === 'unchanged' ? null : [values.width, values.height, values.pixels, values.mode, values.step,
      values.startX, values.startY, values.regionWidth, values.regionHeight, values.blend ? 1 : 0, values.subpixel ? 1 : 0, 0]);
  }
  encode(context: AvsGpuPassContext): void { this.kernel.encode(context); }
  destroy(): void { this.kernel.destroy(); }
}
