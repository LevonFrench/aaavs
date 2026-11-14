import { AvsEffectRegistry, type AvsEffectContext, type AvsLineRenderState } from './executor.ts';
import { AvsFramebuffer, AvsBufferBank, AVS_BLEND_TABLE } from './framebuffer.ts';
import { decodeAvsMovingParticle, registerAvsBeatParticleEffects, type AvsMovingParticleSink } from './effects/beat-particle.ts';
import type { AvsAudioFrame, AvsComponent } from './types.ts';
import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';

/** Original CPU motion and circle raster, with only sparse pixel pairs exported. */
export class RemasteredMovingParticleState implements AvsMovingParticleSink {
  readonly config;
  readonly pairs = new Uint32Array(128 * 128 * 2);
  count = 0;
  lineMode = 0;
  lineAlpha = 0;
  private context: AvsEffectContext;
  private readonly render: NonNullable<ReturnType<AvsEffectRegistry['handler']>>;

  constructor(readonly component: AvsComponent, width: number, height: number, random?: () => number) {
    if (component.effectId !== 8 || component.apeId) throw new RangeError('Expected built-in Moving Particle (8)');
    this.config = decodeAvsMovingParticle(component.payload);
    const registry = registerAvsBeatParticleEffects(new AvsEffectRegistry(), { random, movingParticleSink: this });
    this.render = registry.handler(component)!;
    const framebuffer = new AvsFramebuffer(width, height);
    const blank = new Uint8Array(576);
    this.context = { component, input: framebuffer, output: framebuffer,
      audio: { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 },
      line: { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 },
      buffers: new AvsBufferBank(), beat: false, preinit: false };
  }

  resize(width: number, height: number): void {
    if (this.context.input.width === width && this.context.input.height === height) return;
    const framebuffer = new AvsFramebuffer(width, height);
    this.context = { ...this.context, input: framebuffer, output: framebuffer };
  }

  update(audio: AvsAudioFrame, line: AvsLineRenderState): void {
    this.count = 0;
    this.lineMode = line.blendMode;
    this.lineAlpha = line.adjustableAlpha;
    this.render({ ...this.context, audio, line, beat: audio.beat });
  }

  point(index: number, color: number): void {
    if (this.count >= this.pairs.length / 2) throw new RangeError('Moving Particle sparse bound exceeded');
    this.pairs[this.count * 2] = index;
    this.pairs[this.count * 2 + 1] = color;
    this.count++;
  }
  run(start: number, end: number, color: number): void {
    if (this.count + end - start > this.pairs.length / 2) throw new RangeError('Moving Particle sparse bound exceeded');
    for (let index = start; index < end; index++) this.point(index, color);
  }
}

const SHADER = /* wgsl */ `
@group(0) @binding(0) var<storage,read> pairs:array<vec2u>;
@group(0) @binding(1) var<storage,read_write> pixels:array<u32>;
@group(0) @binding(2) var<storage,read> table:array<u32>;
struct Params { particle:u32, line:u32, alpha:u32, count:u32 }
@group(0) @binding(3) var<uniform> p:Params;
fn b(v:u32,n:u32)->u32{return (v>>n)&255u;}
fn t(a:u32,c:u32)->u32{return table[(a<<8u)|c];}
fn ch(s:u32,d:u32,m:u32,a:u32)->u32{
 switch(m){
 case 1u:{return min(255u,s+d);}
 case 2u:{return max(s,d);}
 case 3u:{return (s>>1u)+(d>>1u);}
 case 4u:{return d-min(d,s);}
 case 5u:{return s-min(s,d);}
 case 6u:{return t(s,d);}
 case 7u:{return (t(s,a)+t(d,255u-a))&255u;}
 case 8u:{return s^d;}
 case 9u:{return min(s,d);}
 default:{return s;}
 }
}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u){
 if(id.x>=p.count){return;}
 let pair=pairs[id.x];let s=pair.y&0x00ffffffu;let d=pixels[pair.x]&0x00ffffffu;
 var m=p.particle;var a=0u;
 if(m==1u){m=1u;}else if(m==2u){m=3u;}else if(m==3u){m=p.line;a=p.alpha;}else if(m!=0u){m=1u;}
 pixels[pair.x]=ch(b(s,0u),b(d,0u),m,a)|
   (ch(b(s,8u),b(d,8u),m,a)<<8u)|
   (ch(b(s,16u),b(d,16u),m,a)<<16u);
}`;

/** One copy and one sparse exact scatter. State survives completed-frame resize. */
export class RemasteredMovingParticleGpuPass implements PackedAvsGpuPass {
  readonly capability = { id: 'remastered-moving-particle-sparse-exact', backend: 'webgpu' as const,
    lane: 'exact' as const, byteExact: true,
    reason: 'Classic f64 motion and circle rows on CPU; exact packed-color blend on GPU.' };
  readonly state: RemasteredMovingParticleState;
  private readonly layout: GPUBindGroupLayout;
  private readonly pipeline: GPUComputePipeline;
  private readonly pairs: GPUBuffer;
  private readonly table: GPUBuffer;
  private readonly params: GPUBuffer;
  private destroyed = false;

  constructor(private readonly device: GPUDevice, component: AvsComponent,
    readonly width: number, readonly height: number, state?: RemasteredMovingParticleState) {
    this.state = state ?? new RemasteredMovingParticleState(component, width, height);
    this.state.resize(width, height);
    this.layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    ] });
    this.pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      compute: { module: device.createShaderModule({ code: SHADER }), entryPoint: 'main' } });
    this.pairs = device.createBuffer({ size: this.state.pairs.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.table = device.createBuffer({ size: AVS_BLEND_TABLE.length * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.table, 0, Uint32Array.from(AVS_BLEND_TABLE));
    this.params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  update(audio: AvsAudioFrame, line: AvsLineRenderState): void {
    if (this.destroyed) throw new Error('Moving Particle pass is destroyed');
    this.state.update(audio, line);
    if (this.state.count) this.device.queue.writeBuffer(this.pairs, 0, this.state.pairs.buffer, 0, this.state.count * 8);
    this.device.queue.writeBuffer(this.params, 0, new Uint32Array([
      this.state.config.blend >>> 0, this.state.lineMode >>> 0, this.state.lineAlpha >>> 0, this.state.count,
    ]));
  }

  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('Moving Particle pass is destroyed');
    const bytes = this.width * this.height * 4;
    if (context.device !== this.device || context.width !== this.width || context.height !== this.height ||
      context.source === context.target || context.source.size !== bytes || context.target.size !== bytes) {
      throw new RangeError('Moving Particle requires matching device/dimensions and distinct exact-size framebuffers');
    }
    context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, bytes);
    if (!this.state.count) return;
    const group = this.device.createBindGroup({ layout: this.layout, entries: [
      { binding: 0, resource: { buffer: this.pairs, size: this.state.count * 8 } },
      { binding: 1, resource: { buffer: context.target } },
      { binding: 2, resource: { buffer: this.table } },
      { binding: 3, resource: { buffer: this.params } },
    ] });
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED sparse exact Moving Particle' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.state.count / 256)); pass.end();
  }
  destroy(): void { if (!this.destroyed) { this.destroyed = true; this.pairs.destroy(); this.table.destroy(); this.params.destroy(); } }
}
