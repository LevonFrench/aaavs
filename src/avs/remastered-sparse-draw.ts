import { AvsEffectRegistry, type AvsEffectContext, type AvsLineRenderState } from './executor.ts';
import { AvsBufferBank, AvsFramebuffer } from './framebuffer.ts';
import { registerAvsLowCountBuiltins, type AvsSimpleDrawSink } from './effects/low-count-builtins.ts';
import { registerAvsFinalLowCountBuiltins } from './effects/final-low-count-builtins.ts';
import type { AvsAudioFrame, AvsComponent } from './types.ts';
import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import { RemasteredSuperScopeWrites } from './remastered-superscope.ts';

/**
 * Ring (14), Dot Grid (17) and Dot Fountain (19): the classic handler runs on
 * the CPU with its colour cycle, scroll or particle state and plots into a
 * sparse write set instead of a framebuffer. Every write of a frame uses one
 * blend (the global line blend, or Dot Grid's own additive, 50/50 or
 * replace), so the set is one value per touched pixel for replace and
 * additive and an ordered chain per pixel otherwise, as for SuperScope.
 * The state survives a resize, as the classic registry's does.
 */
export class RemasteredSparseDrawState {
  writes: RemasteredSuperScopeWrites;
  /** The blend every write of the current frame used; meaningful when the frame drew anything. */
  blendMode = 0;
  blendAmount = 0;
  /** A Dot Grid frame as its lattice (start, spacing, colour): the write list stays empty and the pass tests each pixel. */
  grid: { startX: number; startY: number; spacing: number; color: number } | null = null;
  private drew = false;
  private context: AvsEffectContext;
  private readonly render: NonNullable<ReturnType<AvsEffectRegistry['handler']>>;
  constructor(readonly component: AvsComponent, width: number, height: number) {
    if (component.apeId || component.list || ![14, 17, 19].includes(component.effectId)) throw new RangeError('Expected a built-in Ring, Dot Grid or Dot Fountain component');
    this.writes = new RemasteredSuperScopeWrites(width * height);
    const sink: AvsSimpleDrawSink = { point: (index, color, mode, amount) => {
      if (!this.drew) { this.drew = true; this.blendMode = mode; this.blendAmount = amount & 255; }
      else if (mode !== this.blendMode) throw new Error('A sparse draw changed its blend inside a frame');
      this.writes.point(index, color, mode, amount);
    }, grid: (startX, startY, spacing, color, mode, amount) => {
      this.blendMode = mode; this.blendAmount = amount & 255;
      this.grid = { startX, startY, spacing, color: color & 0x00ffffff };
    } };
    const registry = registerAvsFinalLowCountBuiltins(registerAvsLowCountBuiltins(new AvsEffectRegistry(), sink), sink);
    this.render = registry.handler(component)!;
    const framebuffer = new AvsFramebuffer(width, height), blank = new Uint8Array(576);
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
  }
  update(audio: AvsAudioFrame, line: AvsLineRenderState): void {
    this.writes.begin();
    this.drew = false; this.grid = null;
    this.render({ ...this.context, audio, line, beat: audio.beat });
  }
}

/** The classic line blends, one source applied to one destination (remastered-superscope.ts has the ordered-only twin). */
const LINE_BLEND_WGSL = /* wgsl */ `
fn avs_table(a:u32,b:u32)->u32 { var r=(a*b)/255u; let c=(a==147u&&(b==85u||b==170u))||(a==155u&&(b==51u||b==102u||b==153u||b==204u))||(a==171u&&(b==85u||b==170u))||(a==187u&&(b==75u||b==150u||b==165u))||(a==195u&&b==153u); if(c){r-=1u;} return r; }
fn channel(s:u32,d:u32)->u32 {
  switch p.mode {
    case 1u { return min(255u,s+d); }
    case 2u { return max(s,d); }
    case 4u { return select(0u,d-s,d>s); }
    case 5u { return select(0u,s-d,s>d); }
    case 6u { return avs_table(s,d)&255u; }
    case 7u { return (avs_table(s,p.amount)+avs_table(d,255u-p.amount))&255u; }
    case 9u { return min(s,d); }
    default { return s; }
  }
}
fn blend_line(s:u32,d:u32)->u32 {
  if(p.mode==3u){return ((s>>1u)&0x007f7f7fu)+((d>>1u)&0x007f7f7fu);}
  if(p.mode==8u){return (s^d)&0x00ffffffu;}
  return channel(s&255u,d&255u)|(channel((s>>8u)&255u,(d>>8u)&255u)<<8u)|(channel((s>>16u)&255u,(d>>16u)&255u)<<16u);
}`;
/** One invocation per touched pixel: its single value (replace, additive) or its chain of writes in raster order. */
export const REMASTERED_SPARSE_DRAW_WGSL = /* wgsl */ `
struct Params { mode: u32, amount: u32, chained: u32, _p0: u32 }
@group(0) @binding(0) var<storage,read> pairs:array<vec2u>;
@group(0) @binding(1) var<storage,read_write> destination_pixels:array<u32>;
@group(0) @binding(2) var<storage,read> events:array<vec2u>;
@group(0) @binding(3) var<uniform> p:Params;
${LINE_BLEND_WGSL}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=arrayLength(&pairs)){return;}
  let pair=pairs[id.x]; var d=destination_pixels[pair.x];
  if(p.chained==0u){
    d=blend_line(pair.y,d);
  } else {
    var cursor=pair.y;
    loop {
      if(cursor==0xffffffffu){break;}
      let event=events[cursor];
      d=blend_line(event.x,d);
      cursor=event.y;
    }
  }
  destination_pixels[pair.x]=d;
}`;

/** A Dot Grid frame: every lattice pixel gets the colour through the line blend, every other pixel is copied. Each is written once. */
export const REMASTERED_DOT_GRID_WGSL = /* wgsl */ `
struct Params { mode: u32, amount: u32, width: u32, pixels: u32, startX: u32, startY: u32, spacing: u32, color: u32 }
@group(0) @binding(0) var<storage,read> source_pixels:array<u32>;
@group(0) @binding(1) var<storage,read_write> destination_pixels:array<u32>;
@group(0) @binding(2) var<uniform> p:Params;
${LINE_BLEND_WGSL}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
  let i=id.x; if(i>=p.pixels){return;}
  let x=i%p.width; let y=i/p.width; var d=source_pixels[i];
  if(x>=p.startX&&y>=p.startY&&(x-p.startX)%p.spacing==0u&&(y-p.startY)%p.spacing==0u){d=blend_line(p.color,d);}
  destination_pixels[i]=d;
}`;

export class RemasteredSparseDrawGpuPass implements PackedAvsGpuPass {
  readonly capability = { id: 'remastered-sparse-draw-exact', backend: 'webgpu' as const, lane: 'exact' as const, byteExact: true,
    reason: 'Classic Ring, Dot Grid and Dot Fountain state and raster on the CPU; one value or an ordered write chain per touched pixel is blended on the GPU.' };
  private readonly layout: GPUBindGroupLayout;
  private readonly pipeline: GPUComputePipeline;
  private readonly params: GPUBuffer;
  private pairs: GPUBuffer;
  private pairCapacity = 8;
  private events: GPUBuffer;
  private eventCapacity = 8;
  private key = '';
  private destroyed = false;
  private readonly gridPipeline: GPUComputePipeline;
  private readonly gridParams: GPUBuffer;
  private readonly gridValues = new Uint32Array(8);
  private gridWritten = false;
  private readonly gridGroups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();
  constructor(private readonly device: GPUDevice, readonly width: number, readonly height: number, readonly state: RemasteredSparseDrawState) {
    state.resize(width, height);
    this.gridPipeline = device.createComputePipeline({ label: 'REMASTERED Dot Grid', layout: 'auto', compute: { module: device.createShaderModule({ label: 'REMASTERED Dot Grid', code: REMASTERED_DOT_GRID_WGSL }), entryPoint: 'main' } });
    this.gridParams = device.createBuffer({ label: 'REMASTERED Dot Grid parameters', size: this.gridValues.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    ] });
    this.pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      compute: { module: device.createShaderModule({ code: REMASTERED_SPARSE_DRAW_WGSL }), entryPoint: 'main' } });
    this.params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.pairs = device.createBuffer({ size: this.pairCapacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.events = device.createBuffer({ size: this.eventCapacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  }
  update(audio: AvsAudioFrame, line: AvsLineRenderState): void {
    if (this.destroyed) throw new Error('Sparse draw pass is destroyed');
    this.state.update(audio, line);
    const grid = this.state.grid;
    if (grid) {
      const values = [this.state.blendMode, this.state.blendAmount, this.width, this.width * this.height, grid.startX, grid.startY, grid.spacing, grid.color];
      if (!this.gridWritten || values.some((value, index) => value !== this.gridValues[index])) {
        this.gridValues.set(values); this.device.queue.writeBuffer(this.gridParams, 0, this.gridValues); this.gridWritten = true;
      }
      return;
    }
    const writes = this.state.writes;
    if (!writes.count) return;
    const pairs = writes.pairs();
    if (pairs.byteLength > this.pairCapacity) {
      this.pairs.destroy(); this.pairCapacity = Math.max(pairs.byteLength, this.pairCapacity * 2);
      this.pairs = this.device.createBuffer({ size: this.pairCapacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    }
    this.device.queue.writeBuffer(this.pairs, 0, pairs.buffer, pairs.byteOffset, pairs.byteLength);
    const events = writes.events();
    if (events.byteLength > this.eventCapacity) {
      this.events.destroy(); this.eventCapacity = Math.max(events.byteLength, this.eventCapacity * 2);
      this.events = this.device.createBuffer({ size: this.eventCapacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    }
    if (events.byteLength) this.device.queue.writeBuffer(this.events, 0, events.buffer, events.byteOffset, events.byteLength);
    const key = `${this.state.blendMode}:${this.state.blendAmount}`;
    if (key !== this.key) {
      this.device.queue.writeBuffer(this.params, 0, new Uint32Array([this.state.blendMode, this.state.blendAmount, this.state.blendMode > 1 ? 1 : 0, 0]));
      this.key = key;
    }
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('Sparse draw pass is destroyed');
    const bytes = this.width * this.height * 4;
    if (context.device !== this.device || context.width !== this.width || context.height !== this.height || context.source === context.target) {
      throw new RangeError('Sparse draw requires matching device/dimensions and distinct framebuffers');
    }
    if (this.state.grid) {
      let targets = this.gridGroups.get(context.source);
      if (!targets) { targets = new WeakMap(); this.gridGroups.set(context.source, targets); }
      let group = targets.get(context.target);
      if (!group) {
        group = this.device.createBindGroup({ label: 'REMASTERED Dot Grid buffers', layout: this.gridPipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } }, { binding: 2, resource: { buffer: this.gridParams } }] });
        targets.set(context.target, group);
      }
      const pass = context.encoder.beginComputePass({ label: 'REMASTERED Dot Grid' });
      pass.setPipeline(this.gridPipeline); pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(this.width * this.height / 256)); pass.end();
      return;
    }
    context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, bytes);
    const writes = this.state.writes;
    if (!writes.count) return;
    const group = this.device.createBindGroup({ layout: this.layout, entries: [
      { binding: 0, resource: { buffer: this.pairs, size: writes.count * 8 } },
      { binding: 1, resource: { buffer: context.target } },
      { binding: 2, resource: { buffer: this.events, size: Math.max(8, writes.eventCount * 8) } },
      { binding: 3, resource: { buffer: this.params } },
    ] });
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED sparse draw' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(writes.count / 256)); pass.end();
  }
  destroy(): void { if (!this.destroyed) { this.destroyed = true; this.pairs.destroy(); this.events.destroy(); this.params.destroy(); this.gridParams.destroy(); } }
}

/** OnBeat Clear (5): the classic beat counters; survives a resize. */
export class RemasteredOnBeatClearState {
  readonly color: number;
  readonly average: boolean;
  private readonly every: number;
  private beats = 0;
  private quiet = 0;
  constructor(component: AvsComponent) {
    if (component.apeId || component.list || component.effectId !== 5) throw new RangeError('Expected a built-in OnBeat Clear component');
    const view = new DataView(component.payload.buffer, component.payload.byteOffset, component.payload.byteLength);
    const int = (offset: number, fallback: number) => offset + 4 <= component.payload.length ? view.getInt32(offset, true) : fallback;
    this.color = int(0, 0xffffff) & 0xffffff; this.average = int(4, 0) !== 0; this.every = int(8, 1);
  }
  /** Advance once per frame; true when this frame is cleared. */
  next(beat: boolean): boolean {
    if (beat) {
      if (this.every !== 0 && ++this.beats >= this.every) { this.beats = 0; this.quiet = 0; return true; }
    } else if (++this.quiet >= this.every) this.quiet = 0;
    return false;
  }
}

export class RemasteredOnBeatClearGpuPass implements PackedAvsGpuPass {
  readonly capability = { id: 'remastered-on-beat-clear-exact', backend: 'webgpu' as const, lane: 'exact' as const, byteExact: true,
    reason: 'Classic beat counters on the CPU; a cleared frame is filled with the colour or averaged with it on the GPU, any other frame is copied.' };
  private readonly pipeline: GPUComputePipeline;
  private readonly params: GPUBuffer;
  private readonly groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();
  private fire = false;
  constructor(device: GPUDevice, private readonly state: RemasteredOnBeatClearState, private readonly width: number, private readonly height: number) {
    this.pipeline = device.createComputePipeline({ label: 'REMASTERED OnBeat Clear', layout: 'auto', compute: { module: device.createShaderModule({ code: /* wgsl */ `
struct Params { color: u32, average: u32, _p0: u32, _p1: u32 }
@group(0) @binding(0) var<storage,read> source:array<u32>;
@group(0) @binding(1) var<storage,read_write> destination:array<u32>;
@group(0) @binding(2) var<uniform> p:Params;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=arrayLength(&destination)){return;}
  destination[id.x]=select(p.color,((p.color>>1u)&0x007f7f7fu)+((source[id.x]>>1u)&0x007f7f7fu),p.average!=0u);
}` }), entryPoint: 'main' } });
    this.params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.params, 0, new Uint32Array([state.color, state.average ? 1 : 0, 0, 0]));
  }
  update(beat: boolean): void { this.fire = this.state.next(beat); }
  encode(context: AvsGpuPassContext): void {
    if (!this.fire) { context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, this.width * this.height * 4); return; }
    let targets = this.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); this.groups.set(context.source, targets); }
    let group = targets.get(context.target);
    if (!group) {
      group = context.device.createBindGroup({ layout: this.pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } }, { binding: 2, resource: { buffer: this.params } },
      ] });
      targets.set(context.target, group);
    }
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED OnBeat Clear' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.width * this.height / 256)); pass.end();
  }
  destroy(): void { this.params.destroy(); }
}
