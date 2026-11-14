import { AvsEffectRegistry, type AvsEffectContext, type AvsLineRenderState } from './executor.ts';
import { AvsFramebuffer, AvsBufferBank } from './framebuffer.ts';
import { decodeAvsStarfield, registerAvsBeatParticleEffects, type AvsStarfieldSink } from './effects/beat-particle.ts';
import type { AvsAudioFrame, AvsComponent } from './types.ts';
import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';

const END = 0xffffffff;
const MAX_STARS = 4095;
/** Classic state/scheduler/raster, grouped by pixel while retaining overlap order. */
export class RemasteredStarfieldState implements AvsStarfieldSink {
  readonly config;
  readonly pairs = new Uint32Array(MAX_STARS * 2);
  readonly events = new Uint32Array(MAX_STARS * 2);
  count = 0;
  eventCount = 0;
  private heads: Int32Array;
  private tails: Int32Array;
  private context: AvsEffectContext;
  private readonly render: NonNullable<ReturnType<AvsEffectRegistry['handler']>>;
  constructor(readonly component: AvsComponent, width: number, height: number, random?: () => number) {
    if (component.effectId !== 27 || component.apeId || component.list) throw new RangeError('Expected built-in Starfield leaf (27)');
    this.config = decodeAvsStarfield(component.payload);
    this.heads = new Int32Array(width * height).fill(-1);
    this.tails = new Int32Array(width * height);
    const registry = registerAvsBeatParticleEffects(new AvsEffectRegistry(), { random, starfieldSink: this });
    this.render = registry.handler(component)!;
    const framebuffer = new AvsFramebuffer(width, height), blank = new Uint8Array(576);
    this.context = { component, input: framebuffer, output: framebuffer,
      audio: { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 },
      line: { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 },
      buffers: new AvsBufferBank(), beat: false, preinit: false };
    // Classic executor preinitializes every fresh component. Starfield consumes
    // RNG and enters its beat-speed gate even when the initial beat is false.
    // Do this only here: resize retains the registry and must not replay preinit.
    this.render({ ...this.context, preinit: true });
  }
  resize(width: number, height: number): void {
    if (this.context.input.width === width && this.context.input.height === height) return;
    const framebuffer = new AvsFramebuffer(width, height);
    this.context = { ...this.context, input: framebuffer, output: framebuffer };
    this.heads = new Int32Array(width * height).fill(-1);
    this.tails = new Int32Array(width * height);
    this.count = this.eventCount = 0;
  }
  update(audio: AvsAudioFrame, line: AvsLineRenderState, preinit = false): void {
    // Clear only previously touched slots, never scan the framebuffer per frame.
    for (let i = 0; i < this.count; i++) this.heads[this.pairs[i * 2]!] = -1;
    this.count = this.eventCount = 0;
    this.render({ ...this.context, audio, line, beat: audio.beat, preinit });
  }
  point(index: number, color: number): void {
    if (this.eventCount >= MAX_STARS) throw new RangeError('Starfield sparse bound exceeded');
    const event = this.eventCount++;
    this.events[event * 2] = color;
    this.events[event * 2 + 1] = END;
    if (this.heads[index] === -1) {
      this.heads[index] = event;
      this.pairs[this.count * 2] = index;
      this.pairs[this.count * 2 + 1] = event;
      this.count++;
    } else this.events[this.tails[index]! * 2 + 1] = event;
    this.tails[index] = event;
  }
}

const SHADER = /* wgsl */ `
@group(0) @binding(0) var<storage,read> pairs:array<vec2u>;
@group(0) @binding(1) var<storage,read> events:array<vec2u>;
@group(0) @binding(2) var<storage,read_write> pixels:array<u32>;
struct Params { mode:u32, count:u32, unused0:u32, unused1:u32 }
@group(0) @binding(3) var<uniform> p:Params;
fn channel(s:u32,d:u32)->u32 {
 if(p.mode==1u){return min(255u,s+d);}
 return (s>>1u)+(d>>1u);
}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u){
 if(id.x>=p.count){return;}
 let pair=pairs[id.x]; var d=pixels[pair.x]; var cursor=pair.y;
 loop {
  if(cursor==0xffffffffu){break;}
  let event=events[cursor]; let s=event.x;
  if(p.mode==0u){d=s;}else{
   d=channel(s&255u,d&255u)|(channel((s>>8u)&255u,(d>>8u)&255u)<<8u)|
     (channel((s>>16u)&255u,(d>>16u)&255u)<<16u);
  }
  cursor=event.y;
 }
 pixels[pair.x]=d;
}`;

/** Unique pixel dispatches walk bounded ordered chains, so averages never race. */
export class RemasteredStarfieldGpuPass implements PackedAvsGpuPass {
  readonly capability = { id: 'remastered-starfield-sparse-exact', backend: 'webgpu' as const,
    lane: 'exact' as const, byteExact: true,
    reason: 'Classic seeded f32 scheduler/projection on CPU; ordered sparse exact blends on GPU. Hardware parity requires verification.' };
  readonly state: RemasteredStarfieldState;
  private readonly layout: GPUBindGroupLayout;
  private readonly pipeline: GPUComputePipeline;
  private readonly pairs: GPUBuffer;
  private readonly events: GPUBuffer;
  private readonly params: GPUBuffer;
  private destroyed = false;
  constructor(private readonly device: GPUDevice, component: AvsComponent,
    readonly width: number, readonly height: number, state?: RemasteredStarfieldState) {
    this.state = state ?? new RemasteredStarfieldState(component, width, height);
    if (this.state.component !== component) throw new Error('Starfield state belongs to a different component');
    this.state.resize(width, height);
    this.layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    ] });
    this.pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      compute: { module: device.createShaderModule({ code: SHADER }), entryPoint: 'main' } });
    this.pairs = device.createBuffer({ size: this.state.pairs.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.events = device.createBuffer({ size: this.state.events.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }
  update(audio: AvsAudioFrame, line: AvsLineRenderState, preinit = false): void {
    if (this.destroyed) throw new Error('Starfield pass is destroyed');
    this.state.update(audio, line, preinit);
    if (this.state.count) {
      this.device.queue.writeBuffer(this.pairs, 0, this.state.pairs.buffer, 0, this.state.count * 8);
      this.device.queue.writeBuffer(this.events, 0, this.state.events.buffer, 0, this.state.eventCount * 8);
    }
    this.device.queue.writeBuffer(this.params, 0, new Uint32Array([
      this.state.config.additive ? 1 : this.state.config.average ? 2 : 0, this.state.count, 0, 0,
    ]));
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('Starfield pass is destroyed');
    const bytes = this.width * this.height * 4;
    if (context.device !== this.device || context.width !== this.width || context.height !== this.height ||
      context.source === context.target || context.source.size !== bytes || context.target.size !== bytes) {
      throw new RangeError('Starfield requires matching device/dimensions and distinct exact-size framebuffers');
    }
    context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, bytes);
    if (!this.state.count) return;
    const group = this.device.createBindGroup({ layout: this.layout, entries: [
      { binding: 0, resource: { buffer: this.pairs, size: this.state.count * 8 } },
      { binding: 1, resource: { buffer: this.events, size: this.state.eventCount * 8 } },
      { binding: 2, resource: { buffer: context.target } },
      { binding: 3, resource: { buffer: this.params } },
    ] });
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED sparse ordered Starfield' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.state.count / 256)); pass.end();
  }
  destroy(): void { if (!this.destroyed) { this.destroyed = true; this.pairs.destroy(); this.events.destroy(); this.params.destroy(); } }
}
