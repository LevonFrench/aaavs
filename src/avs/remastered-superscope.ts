import { drawAvsSuperScopeLine, registerAvsSuperScope, type AvsSuperScopeDrawSink } from './effects/superscope.ts';
import { AvsEffectRegistry, type AvsEffectContext, type AvsLineRenderState } from './executor.ts';
import { AvsEelGlobalState } from './eel/vm.ts';
import { AvsFramebuffer, AvsBufferBank } from './framebuffer.ts';
import type { AvsAudioFrame, AvsComponent } from './types.ts';
import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import { blendLine } from './effects/core.ts';
import { RemasteredScopeLines, buildRemasteredScopeLineRasterWgsl, REMASTERED_SCOPE_LINE_COMPOSITE_WGSL, REMASTERED_SCOPE_LINE_COUNT_COMPOSITE_WGSL } from './remastered-scope-lines.ts';

/** The classic line blends: 0 replace, 1 additive, 2 maximum, 3 50/50, 4 and 5 subtractive, 6 multiply, 7 adjustable, 8 XOR, 9 minimum. */
export const REMASTERED_SCOPE_MAX_BLEND = 9;
function assertSupportedBlend(mode: number): void {
  if (!Number.isInteger(mode) || mode < 0 || mode > REMASTERED_SCOPE_MAX_BLEND) throw new RangeError('REMASTERED SuperScope supports line blends 0 to 9 only');
}
const END = 0xffffffff;

/**
 * The pixels one scope touches in a frame, without a framebuffer scan.
 * Replace keeps the last colour of each pixel and additive keeps the
 * saturated sum; both are one value per pixel. Every other blend depends on
 * the destination and on the order of the writes, so each touched pixel keeps
 * the chain of its writes in raster order (colour, next) and the GPU walks it.
 */
export class RemasteredSuperScopeWrites implements AvsSuperScopeDrawSink {
  private readonly stamps: Uint32Array;
  /** Replace/additive: the pixel's value. Ordered blends: the pixel's first event. */
  private readonly colors: Uint32Array;
  private readonly touched: Uint32Array;
  private readonly packed: Uint32Array;
  /** Ordered blends only, allocated on first use: the pixel's last event. */
  private tails: Uint32Array | null = null;
  /** Ordered blends only: (colour, next event or END) per write, in raster order. */
  private eventWords = new Uint32Array(0);
  private generation = 0;
  count = 0;
  /** Writes recorded this frame for an ordered blend. */
  eventCount = 0;
  constructor(readonly pixelCount: number) {
    this.stamps = new Uint32Array(pixelCount);
    this.colors = new Uint32Array(pixelCount);
    this.touched = new Uint32Array(pixelCount);
    this.packed = new Uint32Array(pixelCount * 2);
  }
  begin(): void {
    this.count = 0; this.eventCount = 0;
    this.generation = (this.generation + 1) >>> 0;
    // Once per 2^32 updates only; normal updates touch no dense array.
    if (this.generation === 0) { this.stamps.fill(0); this.generation = 1; }
  }
  /** The frame's ordered events: (colour, next) pairs. */
  events(): Uint32Array { return this.eventWords.subarray(0, this.eventCount * 2); }
  private ordered(start: number, end: number, step: number, color: number): void {
    const tails = this.tails ??= new Uint32Array(this.pixelCount);
    const needed = (this.eventCount + Math.ceil((end - start) / step)) * 2;
    if (needed > this.eventWords.length) {
      const next = new Uint32Array(Math.max(needed, this.eventWords.length * 2, 1 << 16));
      next.set(this.eventWords.subarray(0, this.eventCount * 2)); this.eventWords = next;
    }
    const stamps = this.stamps, heads = this.colors, touched = this.touched, events = this.eventWords, generation = this.generation;
    let count = this.count, event = this.eventCount;
    for (let i = start; i < end; i += step, event++) {
      events[event * 2] = color; events[event * 2 + 1] = END;
      if (stamps[i] !== generation) { stamps[i] = generation; touched[count++] = i; heads[i] = event; }
      else events[tails[i]! * 2 + 1] = event;
      tails[i] = event;
    }
    this.count = count; this.eventCount = event;
  }
  point(index: number, color: number, mode: number, _amount: number): void {
    assertSupportedBlend(mode);
    if (mode > 1) { this.ordered(index, index + 1, 1, color); return; }
    if (this.stamps[index] !== this.generation) {
      this.stamps[index] = this.generation;
      this.touched[this.count++] = index;
      this.colors[index] = 0;
    }
    this.colors[index] = mode === 1 ? blendLine(color, this.colors[index]!, 1, 0) : color;
  }
  run(start: number, end: number, step: number, color: number, mode: number, amount: number): void {
    assertSupportedBlend(mode);
    if (mode > 1) { this.ordered(start, end, step, color); return; }
    const stamps = this.stamps, colors = this.colors, touched = this.touched;
    const generation = this.generation;
    let count = this.count;
    if (mode === 0) {
      for (let i = start; i < end; i += step) {
        if (stamps[i] !== generation) {
          stamps[i] = generation;
          touched[count++] = i;
        }
        colors[i] = color;
      }
    } else {
      const sourceRB = color & 0x00ff00ff, sourceG = color & 0x0000ff00;
      for (let i = start; i < end; i += step) {
        let d = colors[i]!;
        if (stamps[i] !== generation) {
          stamps[i] = generation;
          touched[count++] = i;
          d = 0;
        }
        const rb = sourceRB + (d & 0x00ff00ff);
        const g = sourceG + (d & 0x0000ff00);
        const rbCarry = rb & 0x01000100, gCarry = g & 0x00010000;
        colors[i] = (rb & 0x00ff00ff) | (rbCarry - (rbCarry >>> 8))
          | (g & 0x0000ff00) | (gCarry - (gCarry >>> 8));
      }
    }
    this.count = count;
  }
  /** Unique index/color pairs (index/first-event pairs for an ordered blend). Black is an ordinary write, never a sentinel. */
  pairs(): Uint32Array {
    for (let i = 0; i < this.count; i++) {
      const index = this.touched[i]!;
      this.packed[i * 2] = index;
      this.packed[i * 2 + 1] = this.colors[index]!;
    }
    return this.packed.subarray(0, this.count * 2);
  }
}

/** Script/raster state survives GPU surface replacement, just as classic registry state does. */
export class RemasteredSuperScopeState {
  writes: RemasteredSuperScopeWrites;
  readonly lines: RemasteredScopeLines;
  blendMode = 0;
  /** The adjustable blend's alpha for this frame. */
  blendAmount = 0;
  /**
   * Order-dependent blends: true once this frame's lines can no longer be
   * counted on the GPU (a second colour, a dot, a line outside the raster's
   * range) and every write goes to the CPU chains instead.
   */
  private chained = false;
  private context: AvsEffectContext;
  private readonly render: NonNullable<ReturnType<AvsEffectRegistry['handler']>>;
  constructor(component: AvsComponent, width: number, height: number, global = new AvsEelGlobalState()) {
    if (component.effectId !== 36 || component.apeId) throw new RangeError('Expected built-in SuperScope component');
    this.writes = new RemasteredSuperScopeWrites(width * height);
    this.lines = new RemasteredScopeLines(width, height);
    // The forwarding sink always targets the current dimensions; the registry/VM is retained.
    const sink: AvsSuperScopeDrawSink = {
      point: (index, color, mode, amount) => { if (mode > 1) this.chain(); this.writes.point(index, color, mode, amount); },
      run: (start, end, step, color, mode, amount) => this.writes.run(start, end, step, color, mode, amount),
      line: (x1, y1, x2, y2, color, requestedWidth, mode) => {
        if (mode <= 1) return this.lines.capture(x1, y1, x2, y2, color, requestedWidth, mode);
        if (!this.chained && this.lines.captureUniform(x1, y1, x2, y2, color, requestedWidth)) return true;
        this.chain();
        return false;
      },
    };
    const registry = registerAvsSuperScope(new AvsEffectRegistry(global), global, sink);
    this.render = registry.handler(component)!;
    const framebuffer = new AvsFramebuffer(width, height);
    this.context = { component, input: framebuffer, output: framebuffer,
      audio: { waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum: [new Uint8Array(576), new Uint8Array(576)], beat: false, beatLevel: 0 },
      line: { blendMode: 0, adjustableAlpha: 128, lineWidth: 1 },
      buffers: new AvsBufferBank(), beat: false, preinit: false };
  }
  resize(width: number, height: number): void {
    if (this.context.input.width === width && this.context.input.height === height) return;
    const framebuffer = new AvsFramebuffer(width, height);
    this.context = { ...this.context, input: framebuffer, output: framebuffer };
    this.writes = new RemasteredSuperScopeWrites(width * height);
    this.lines.resize(width, height);
  }
  update(audio: AvsAudioFrame, line: AvsLineRenderState): void {
    assertSupportedBlend(line.blendMode);
    this.blendMode = line.blendMode;
    this.blendAmount = line.adjustableAlpha & 255;
    this.writes.begin();
    this.lines.begin();
    this.chained = false;
    this.context = { ...this.context, audio, line, beat: audio.beat };
    this.render(this.context);
  }
  /**
   * Leave counting for this frame: the lines captured so far are rastered on
   * the CPU into the write chains, in their original order, and every later
   * write follows them there.
   */
  private chain(): void {
    if (this.chained) return;
    this.chained = true;
    const captured = this.lines.descriptors().slice();
    this.lines.begin();
    const writes = this.writes;
    const sink: AvsSuperScopeDrawSink = {
      point: (index, color, mode, amount) => writes.point(index, color, mode, amount),
      run: (start, end, step, color, mode, amount) => writes.run(start, end, step, color, mode, amount),
    };
    for (let i = 0; i < captured.length; i += 6) drawAvsSuperScopeLine(this.context, captured[i]!, captured[i + 1]!, captured[i + 2]!, captured[i + 3]!, captured[i + 4]!, captured[i + 5]!, sink);
  }
}

/**
 * Walks each touched pixel's chain of writes in raster order and applies the
 * classic line blend to the destination. One invocation owns one pixel, so
 * order-dependent blends never race.
 */
export const REMASTERED_SCOPE_ORDERED_WGSL = /* wgsl */ `
struct Params { mode: u32, amount: u32, _p0: u32, _p1: u32 }
@group(0) @binding(0) var<storage,read> pairs:array<vec2u>;
@group(0) @binding(1) var<storage,read_write> destination_pixels:array<u32>;
@group(0) @binding(2) var<storage,read> events:array<vec2u>;
@group(0) @binding(3) var<uniform> p:Params;
fn avs_table(a:u32,b:u32)->u32 { var r=(a*b)/255u; let c=(a==147u&&(b==85u||b==170u))||(a==155u&&(b==51u||b==102u||b==153u||b==204u))||(a==171u&&(b==85u||b==170u))||(a==187u&&(b==75u||b==150u||b==165u))||(a==195u&&b==153u); if(c){r-=1u;} return r; }
fn channel(s:u32,d:u32)->u32 {
  switch p.mode {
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
}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=arrayLength(&pairs)){return;}
  let pair=pairs[id.x]; var d=destination_pixels[pair.x]; var cursor=pair.y;
  loop {
    if(cursor==0xffffffffu){break;}
    let event=events[cursor];
    d=blend_line(event.x,d);
    cursor=event.y;
  }
  destination_pixels[pair.x]=d;
}`;

/** f64 EEL and exact classic raster on CPU; only unique writes/sums, or ordered write chains, go to GPU. */
export class RemasteredSuperScopeGpuPass implements PackedAvsGpuPass {
  readonly capability = {
    id: 'remastered-superscope-sparse-exact', backend: 'webgpu' as const,
    lane: 'exact' as const, byteExact: true,
    reason: 'Original seeded f64 EEL and clipped AVS raster; unique replace writes or saturated additive sums scatter without races, and every other line blend walks each pixel\'s writes in raster order.',
  };
  get writes(): RemasteredSuperScopeWrites { return this.state.writes; }
  readonly state: RemasteredSuperScopeState;
  private readonly bindingLayout: GPUBindGroupLayout;
  private readonly pipelines: readonly GPUComputePipeline[];
  private pixels: GPUBuffer;
  private capacity = 8;
  /** Created on the first frame drawn with an ordered blend. */
  private orderedLayout: GPUBindGroupLayout | null = null;
  private orderedPipeline: GPUComputePipeline | null = null;
  private orderedParams: GPUBuffer | null = null;
  private orderedEvents: GPUBuffer | null = null;
  private orderedCapacity = 0;
  private orderedKey = -1;
  private lineDescriptors: GPUBuffer | null = null;
  private lineCapacity = 24;
  private lineContributions: GPUBuffer | null = null;
  private lineRasterLayout: GPUBindGroupLayout | null = null;
  private lineCompositeLayout: GPUBindGroupLayout | null = null;
  private lineRasterPipeline: GPUComputePipeline | null = null;
  private lineCompositePipeline: GPUComputePipeline | null = null;
  /** Created on the first frame whose order-dependent lines are counted. */
  private countRasterPipeline: GPUComputePipeline | null = null;
  private countCompositeLayout: GPUBindGroupLayout | null = null;
  private countCompositePipeline: GPUComputePipeline | null = null;
  private countParams: GPUBuffer | null = null;
  private countKey = '';
  private destroyed = false;
  constructor(private readonly device: GPUDevice, component: AvsComponent,
    readonly width: number, readonly height: number, global = new AvsEelGlobalState(), state?: RemasteredSuperScopeState,
    captureLines = true) {
    this.state = state ?? new RemasteredSuperScopeState(component, width, height, global);
    this.state.resize(width, height);
    const contributionBytes = width * height * 4;
    this.state.lines.enabled = captureLines && contributionBytes <= (device.limits?.maxStorageBufferBindingSize ?? 128 * 1024 * 1024);
    this.bindingLayout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
    ] });
    this.pipelines = [0, 1].map(mode => device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.bindingLayout] }), compute: {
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
    if (this.state.lines.enabled) {
      this.lineRasterLayout = device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ] });
      this.lineCompositeLayout = device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ] });
      this.lineRasterPipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.lineRasterLayout] }), compute: {
        module: device.createShaderModule({ code: buildRemasteredScopeLineRasterWgsl(width, height, false) }), entryPoint: 'main',
      } });
      this.lineCompositePipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.lineCompositeLayout] }), compute: {
        module: device.createShaderModule({ code: REMASTERED_SCOPE_LINE_COMPOSITE_WGSL }), entryPoint: 'main',
      } });
      this.lineDescriptors = device.createBuffer({ size: this.lineCapacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.lineContributions = device.createBuffer({ size: contributionBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    }
  }
  update(audio: AvsAudioFrame, line: AvsLineRenderState): void {
    if (this.destroyed) throw new Error('SuperScope pass is destroyed');
    // Check before begin, EEL initialization, RNG or globals can advance.
    assertSupportedBlend(line.blendMode);
    this.state.update(audio, line);
    const pairs = this.writes.pairs();
    if (pairs.byteLength > this.capacity) {
      this.pixels.destroy();
      this.capacity = Math.max(pairs.byteLength, this.capacity * 2);
      this.pixels = this.device.createBuffer({ size: this.capacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    }
    if (pairs.byteLength) this.device.queue.writeBuffer(this.pixels, 0, pairs.buffer, pairs.byteOffset, pairs.byteLength);
    if (this.state.blendMode > 1 && this.writes.eventCount) this.uploadOrdered();
    const lines = this.state.lines.descriptors();
    if (lines.byteLength) {
      if (lines.byteLength > this.lineCapacity) {
        this.lineDescriptors!.destroy();
        this.lineCapacity = Math.max(lines.byteLength, this.lineCapacity * 2);
        this.lineDescriptors = this.device.createBuffer({ size: this.lineCapacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      }
      this.device.queue.writeBuffer(this.lineDescriptors!, 0, lines.buffer, lines.byteOffset, lines.byteLength);
      if (this.state.blendMode > 1) this.prepareCount();
    }
  }
  /** Pipelines and the blend parameters for a frame whose order-dependent lines are counted. */
  private prepareCount(): void {
    if (!this.countRasterPipeline) {
      this.countRasterPipeline = this.device.createComputePipeline({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.lineRasterLayout!] }), compute: {
        module: this.device.createShaderModule({ code: buildRemasteredScopeLineRasterWgsl(this.width, this.height, true) }), entryPoint: 'main' } });
      this.countCompositeLayout = this.device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ] });
      this.countCompositePipeline = this.device.createComputePipeline({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.countCompositeLayout] }), compute: {
        module: this.device.createShaderModule({ code: REMASTERED_SCOPE_LINE_COUNT_COMPOSITE_WGSL }), entryPoint: 'main' } });
      this.countParams = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    }
    const key = `${this.state.blendMode}:${this.state.blendAmount}:${this.state.lines.uniformColor}`;
    if (key !== this.countKey) {
      this.device.queue.writeBuffer(this.countParams!, 0, new Uint32Array([this.state.blendMode, this.state.blendAmount, this.state.lines.uniformColor >>> 0, 0]));
      this.countKey = key;
    }
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('SuperScope pass is destroyed');
    const bytes = this.width * this.height * 4;
    if (context.device !== this.device || context.width !== this.width || context.height !== this.height ||
      context.source === context.target || context.source.size !== bytes || context.target.size !== bytes) {
      throw new RangeError('SuperScope requires matching device/dimensions and distinct exact-size framebuffers');
    }
    context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, bytes);
    if (this.state.lines.count) {
      context.encoder.clearBuffer(this.lineContributions!);
      const rasterGroup = this.device.createBindGroup({ layout: this.lineRasterLayout!, entries: [
        { binding: 0, resource: { buffer: this.lineDescriptors!, size: this.state.lines.count * 24 } },
        { binding: 1, resource: { buffer: this.lineContributions! } },
      ] });
      const counted = this.state.blendMode > 1;
      const raster = context.encoder.beginComputePass({ label: counted ? 'REMASTERED counted SuperScope lines' : 'REMASTERED exact additive SuperScope lines' });
      raster.setPipeline(counted ? this.countRasterPipeline! : this.lineRasterPipeline!); raster.setBindGroup(0, rasterGroup);
      raster.dispatchWorkgroups(Math.ceil(this.state.lines.count / 64)); raster.end();
      const compositeGroup = counted ? this.device.createBindGroup({ layout: this.countCompositeLayout!, entries: [
        { binding: 0, resource: { buffer: this.lineContributions! } },
        { binding: 1, resource: { buffer: context.target } },
        { binding: 2, resource: { buffer: this.countParams! } },
      ] }) : this.device.createBindGroup({ layout: this.lineCompositeLayout!, entries: [
        { binding: 0, resource: { buffer: this.lineContributions! } },
        { binding: 1, resource: { buffer: context.target } },
      ] });
      const composite = context.encoder.beginComputePass({ label: counted ? 'REMASTERED counted SuperScope line blend' : 'REMASTERED additive SuperScope line composite' });
      composite.setPipeline(counted ? this.countCompositePipeline! : this.lineCompositePipeline!); composite.setBindGroup(0, compositeGroup);
      composite.dispatchWorkgroups(Math.ceil(this.width * this.height / 256)); composite.end();
    }
    if (!this.writes.count) return;
    if (this.state.blendMode > 1) {
      const group = this.device.createBindGroup({ layout: this.orderedLayout!, entries: [
        { binding: 0, resource: { buffer: this.pixels, size: this.writes.count * 8 } },
        { binding: 1, resource: { buffer: context.target } },
        { binding: 2, resource: { buffer: this.orderedEvents!, size: this.writes.eventCount * 8 } },
        { binding: 3, resource: { buffer: this.orderedParams! } },
      ] });
      const pass = context.encoder.beginComputePass({ label: 'REMASTERED ordered SuperScope line blend' });
      pass.setPipeline(this.orderedPipeline!); pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(this.writes.count / 256)); pass.end();
      return;
    }
    const group = this.device.createBindGroup({ layout: this.bindingLayout, entries: [
      { binding: 0, resource: { buffer: this.pixels, size: this.writes.count * 8 } },
      { binding: 1, resource: { buffer: context.target } },
    ] });
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED sparse exact SuperScope' });
    pass.setPipeline(this.pipelines[this.state.blendMode]!); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.writes.count / 256)); pass.end();
  }
  private uploadOrdered(): void {
    if (!this.orderedPipeline) {
      this.orderedLayout = this.device.createBindGroupLayout({ entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ] });
      this.orderedPipeline = this.device.createComputePipeline({ layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.orderedLayout] }),
        compute: { module: this.device.createShaderModule({ code: REMASTERED_SCOPE_ORDERED_WGSL }), entryPoint: 'main' } });
      this.orderedParams = this.device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    }
    const events = this.writes.events();
    if (events.byteLength > this.orderedCapacity) {
      this.orderedEvents?.destroy();
      this.orderedCapacity = Math.max(events.byteLength, this.orderedCapacity * 2, 1 << 16);
      this.orderedEvents = this.device.createBuffer({ size: this.orderedCapacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    }
    this.device.queue.writeBuffer(this.orderedEvents!, 0, events.buffer, events.byteOffset, events.byteLength);
    const key = this.state.blendMode * 256 + this.state.blendAmount;
    if (key !== this.orderedKey) {
      this.device.queue.writeBuffer(this.orderedParams!, 0, new Uint32Array([this.state.blendMode, this.state.blendAmount, 0, 0]));
      this.orderedKey = key;
    }
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pixels.destroy(); this.lineDescriptors?.destroy(); this.lineContributions?.destroy();
    this.orderedParams?.destroy(); this.orderedEvents?.destroy(); this.countParams?.destroy();
  }
}
