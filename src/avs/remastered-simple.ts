import { registerAvsLowCountBuiltins } from './effects/low-count-builtins.ts';
import { AvsEffectRegistry, type AvsEffectContext, type AvsLineRenderState } from './executor.ts';
import { AvsFramebuffer, AvsBufferBank } from './framebuffer.ts';
import type { AvsAudioFrame, AvsComponent } from './types.ts';
import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import { RemasteredSuperScopeWrites } from './remastered-superscope.ts';

function supported(mode: number): void {
  if (mode !== 0 && mode !== 1) throw new RangeError('REMASTERED Simple supports replace (0) and additive (1) line blends only');
}

/** Classic Simple color phase and raster, retained across a completed-frame resize. */
export class RemasteredSimpleState {
  writes: RemasteredSuperScopeWrites;
  blendMode = 0;
  /** A solid scope frame: per column, the first row drawn and one past the last (low and high 16 bits; 0 when the column is empty). */
  spans: Uint32Array<ArrayBuffer>;
  /** This frame was drawn as column spans, in this colour; the write list is empty. */
  columns = false;
  spanColor = 0;
  private context: AvsEffectContext;
  private readonly render: NonNullable<ReturnType<AvsEffectRegistry['handler']>>;
  constructor(component: AvsComponent, width: number, height: number) {
    if (component.effectId !== 0 || component.apeId) throw new RangeError('Expected built-in Simple component');
    this.writes = new RemasteredSuperScopeWrites(width * height);
    this.spans = new Uint32Array(width);
    const sink = { point: (index: number, color: number, mode: number, amount: number): void =>
      this.writes.point(index, color, mode, amount),
    // drawLine walks from trunc(y0) toward trunc(y1) and stops before it; plot drops rows outside the frame.
    column: (x: number, y0: number, y1: number, color: number): void => {
      const from = Math.trunc(y0), to = Math.trunc(y1), height = this.context.input.height;
      const low = Math.max(0, from < to ? from : to + 1), high = Math.min(height - 1, from < to ? to - 1 : from);
      this.columns = true; this.spanColor = color & 0x00ffffff;
      this.spans[x] = from === to || low > high ? 0 : (low | ((high + 1) << 16)) >>> 0;
    } };
    this.render = registerAvsLowCountBuiltins(new AvsEffectRegistry(), sink).handler(component)!;
    const framebuffer = new AvsFramebuffer(width, height);
    const blank = new Uint8Array(576);
    this.context = { component, input: framebuffer, output: framebuffer,
      audio: { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 },
      line: { blendMode: 0, adjustableAlpha: 128, lineWidth: 1 },
      buffers: new AvsBufferBank(), beat: false, preinit: false };
  }
  resize(width: number, height: number): void {
    if (this.context.input.width === width && this.context.input.height === height) return;
    const framebuffer = new AvsFramebuffer(width, height);
    this.context = { ...this.context, input: framebuffer, output: framebuffer };
    this.writes = new RemasteredSuperScopeWrites(width * height);
    this.spans = new Uint32Array(width);
  }
  update(audio: AvsAudioFrame, line: AvsLineRenderState): void {
    supported(line.blendMode);
    this.blendMode = line.blendMode;
    this.writes.begin();
    this.columns = false;
    this.render({ ...this.context, audio, line, beat: audio.beat });
  }
}

/** Sparse exact scatter: only unique touched pixel pairs cross the CPU/GPU boundary. */
export class RemasteredSimpleGpuPass implements PackedAvsGpuPass {
  readonly capability = { id: 'remastered-simple-sparse-exact', backend: 'webgpu' as const,
    lane: 'exact' as const, byteExact: true,
    reason: 'Classic color cycle and raster on CPU; unique replace writes or saturated additive sums scatter on GPU.' };
  readonly state: RemasteredSimpleState;
  private readonly layout: GPUBindGroupLayout;
  private readonly pipelines: readonly GPUComputePipeline[];
  private pixels: GPUBuffer;
  private capacity = 8;
  private destroyed = false;
  private readonly spanPipeline: GPUComputePipeline;
  private readonly spanBuffer: GPUBuffer;
  private readonly spanParams: GPUBuffer;
  private readonly spanGroups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();
  constructor(private readonly device: GPUDevice, component: AvsComponent,
    readonly width: number, readonly height: number, state?: RemasteredSimpleState) {
    this.state = state ?? new RemasteredSimpleState(component, width, height);
    this.state.resize(width, height);
    this.layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ] });
    this.pipelines = [0, 1].map(mode => device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }), compute: {
      module: device.createShaderModule({ code: `
@group(0) @binding(0) var<storage,read> pairs:array<vec2u>;
@group(0) @binding(1) var<storage,read_write> destination_pixels:array<u32>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
 if(id.x>=arrayLength(&pairs)){return;} let p=pairs[id.x];
 ${mode === 0 ? 'destination_pixels[p.x]=p.y;' : `let d=destination_pixels[p.x];
 let lo=min(255u,(p.y&255u)+(d&255u));
 let mid=min(255u,((p.y>>8u)&255u)+((d>>8u)&255u));
 let hi=min(255u,((p.y>>16u)&255u)+((d>>16u)&255u));
 destination_pixels[p.x]=lo|(mid<<8u)|(hi<<16u);`}
}` }), entryPoint: 'main',
    } }));
    this.pixels = device.createBuffer({ size: this.capacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.spanPipeline = device.createComputePipeline({ label: 'REMASTERED Simple spans', layout: 'auto', compute: { module: device.createShaderModule({ label: 'REMASTERED Simple spans', code: REMASTERED_SIMPLE_SPANS_WGSL }), entryPoint: 'main' } });
    this.spanBuffer = device.createBuffer({ label: 'REMASTERED Simple spans', size: Math.max(4, width * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.spanParams = device.createBuffer({ label: 'REMASTERED Simple span parameters', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }
  update(audio: AvsAudioFrame, line: AvsLineRenderState): void {
    if (this.destroyed) throw new Error('Simple pass is destroyed');
    this.state.update(audio, line);
    if (this.state.columns) {
      this.device.queue.writeBuffer(this.spanBuffer, 0, this.state.spans);
      this.device.queue.writeBuffer(this.spanParams, 0, Uint32Array.of(this.width, this.width * this.height, this.state.spanColor, this.state.blendMode));
      return;
    }
    const pairs = this.state.writes.pairs();
    if (pairs.byteLength > this.capacity) {
      this.pixels.destroy();
      this.capacity = Math.max(pairs.byteLength, this.capacity * 2);
      this.pixels = this.device.createBuffer({ size: this.capacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    }
    if (pairs.byteLength) this.device.queue.writeBuffer(this.pixels, 0, pairs.buffer, pairs.byteOffset, pairs.byteLength);
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('Simple pass is destroyed');
    const bytes = this.width * this.height * 4;
    if (context.device !== this.device || context.width !== this.width || context.height !== this.height ||
      context.source === context.target || context.source.size !== bytes || context.target.size !== bytes) {
      throw new RangeError('Simple requires matching device/dimensions and distinct exact-size framebuffers');
    }
    if (this.state.columns) {
      let targets = this.spanGroups.get(context.source);
      if (!targets) { targets = new WeakMap(); this.spanGroups.set(context.source, targets); }
      let group = targets.get(context.target);
      if (!group) {
        group = this.device.createBindGroup({ label: 'REMASTERED Simple span buffers', layout: this.spanPipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } },
          { binding: 2, resource: { buffer: this.spanBuffer } }, { binding: 3, resource: { buffer: this.spanParams } }] });
        targets.set(context.target, group);
      }
      const pass = context.encoder.beginComputePass({ label: 'REMASTERED Simple spans' });
      pass.setPipeline(this.spanPipeline); pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(this.width * this.height / 256)); pass.end();
      return;
    }
    context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, bytes);
    if (!this.state.writes.count) return;
    const group = this.device.createBindGroup({ layout: this.layout, entries: [
      { binding: 0, resource: { buffer: this.pixels, size: this.state.writes.count * 8 } },
      { binding: 1, resource: { buffer: context.target } },
    ] });
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED sparse exact Simple' });
    pass.setPipeline(this.pipelines[this.state.blendMode]!); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.state.writes.count / 256)); pass.end();
  }
  destroy(): void { if (!this.destroyed) { this.destroyed = true; this.pixels.destroy(); this.spanBuffer.destroy(); this.spanParams.destroy(); } }
}

/** A solid scope: a pixel inside its column's span takes the colour (replace) or adds it (saturating); every other pixel is copied. */
export const REMASTERED_SIMPLE_SPANS_WGSL = /* wgsl */ `
struct Params { width: u32, pixels: u32, color: u32, mode: u32 }
@group(0) @binding(0) var<storage,read> source_pixels:array<u32>;
@group(0) @binding(1) var<storage,read_write> destination_pixels:array<u32>;
@group(0) @binding(2) var<storage,read> spans:array<u32>;
@group(0) @binding(3) var<uniform> p:Params;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x; if(i>=p.pixels){return;}
  let y=i/p.width; let span=spans[i%p.width]; var d=source_pixels[i];
  if(y>=(span&0xffffu)&&y<(span>>16u)){
    if(p.mode==0u){d=p.color;}
    else{d=min(255u,(p.color&255u)+(d&255u))|(min(255u,((p.color>>8u)&255u)+((d>>8u)&255u))<<8u)|(min(255u,((p.color>>16u)&255u)+((d>>16u)&255u))<<16u);}
  }
  destination_pixels[i]=d;
}`;
