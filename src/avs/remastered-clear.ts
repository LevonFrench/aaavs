import { AVS_BLEND_TABLE } from './framebuffer.ts';
import type { AvsLineRenderState } from './executor.ts';
import type { AvsAudioFrame, AvsComponent } from './types.ts';
import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';

export interface RemasteredClearConfig {
  readonly enabled: boolean;
  readonly color: number;
  readonly blend: number;
  readonly average: boolean;
  readonly once: boolean;
}
/** Reads the same five signed little-endian words and defaults as core.ts. */
export function decodeRemasteredClear(component: AvsComponent): RemasteredClearConfig {
  if (component.effectId !== 25 || component.apeId) throw new RangeError('Expected built-in Clear Screen (25)');
  const bytes = component.payload, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (offset: number, fallback: number) => offset + 4 <= bytes.length ? view.getInt32(offset, true) : fallback;
  return { enabled: word(0, 1) !== 0, color: word(4, 0) & 0x00ffffff,
    blend: word(8, 0), average: word(12, 0) !== 0, once: word(16, 0) !== 0 };
}

/** Only the classic once counter and current line blend parameters live on CPU. */
export class RemasteredClearState {
  readonly config: RemasteredClearConfig;
  seen = 0;
  apply = false;
  mode = 0;
  alpha = 0;
  constructor(readonly component: AvsComponent) { this.config = decodeRemasteredClear(component); }
  update(_audio: AvsAudioFrame, line: AvsLineRenderState, preinit = false): void {
    this.apply = false;
    if (preinit || !this.config.enabled || (this.config.once && this.seen > 0)) return;
    this.seen++;
    this.apply = true;
    this.mode = this.config.blend === 2 ? line.blendMode : this.config.blend !== 0 ? 1 : this.config.average ? 3 : 0;
    this.alpha = this.config.blend === 2 ? line.adjustableAlpha : 0;
  }
}

const SHADER = /* wgsl */ `
@group(0) @binding(0) var<storage,read_write> pixels:array<u32>;
@group(0) @binding(1) var<storage,read> table:array<u32>;
struct Params { color:u32, mode:u32, alpha:u32, count:u32 }
@group(0) @binding(2) var<uniform> p:Params;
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
 let i=id.x;if(i>=p.count){return;}
 let s=p.color;let d=pixels[i]&0x00ffffffu;let m=p.mode;let a=p.alpha;
 pixels[i]=ch(b(s,0u),b(d,0u),m,a)|
   (ch(b(s,8u),b(d,8u),m,a)<<8u)|
   (ch(b(s,16u),b(d,16u),m,a)<<16u);
}`;

/** Copies the resident input, then applies one exact packed-pixel GPU kernel when scheduled. */
export class RemasteredClearGpuPass implements PackedAvsGpuPass {
  readonly capability = { id: 'remastered-clear-exact', backend: 'webgpu' as const,
    lane: 'exact' as const, byteExact: true,
    reason: 'Classic Clear Screen scheduling on CPU; exact packed-color full-surface blend on GPU.' };
  readonly state: RemasteredClearState;
  private readonly layout: GPUBindGroupLayout;
  private readonly pipeline: GPUComputePipeline;
  private readonly table: GPUBuffer;
  private readonly params: GPUBuffer;
  private destroyed = false;
  constructor(private readonly device: GPUDevice, component: AvsComponent,
    readonly width: number, readonly height: number, state?: RemasteredClearState) {
    this.state = state ?? new RemasteredClearState(component);
    if (this.state.component !== component) throw new Error('Clear Screen state belongs to a different component');
    this.layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    ] });
    this.pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      compute: { module: device.createShaderModule({ code: SHADER }), entryPoint: 'main' } });
    this.table = device.createBuffer({ size: AVS_BLEND_TABLE.length * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.table, 0, Uint32Array.from(AVS_BLEND_TABLE));
    this.params = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }
  update(audio: AvsAudioFrame, line: AvsLineRenderState, preinit = false): void {
    if (this.destroyed) throw new Error('Clear Screen pass is destroyed');
    this.state.update(audio, line, preinit);
    if (this.state.apply) this.device.queue.writeBuffer(this.params, 0, new Uint32Array([
      this.state.config.color, this.state.mode >>> 0, this.state.alpha >>> 0, this.width * this.height,
    ]));
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('Clear Screen pass is destroyed');
    const bytes = this.width * this.height * 4;
    if (context.device !== this.device || context.width !== this.width || context.height !== this.height ||
      context.source === context.target || context.source.size !== bytes || context.target.size !== bytes) {
      throw new RangeError('Clear Screen requires matching device/dimensions and distinct exact-size framebuffers');
    }
    context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, bytes);
    if (!this.state.apply) return;
    const group = this.device.createBindGroup({ layout: this.layout, entries: [
      { binding: 0, resource: { buffer: context.target } },
      { binding: 1, resource: { buffer: this.table } },
      { binding: 2, resource: { buffer: this.params } },
    ] });
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED exact Clear Screen' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.width * this.height / 256)); pass.end();
  }
  destroy(): void { if (!this.destroyed) { this.destroyed = true; this.table.destroy(); this.params.destroy(); } }
}
