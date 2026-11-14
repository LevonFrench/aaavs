import type { AvsFrameGraphCapability, AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';

export interface RemasteredInterleaveConfig {
  readonly enabled: boolean;
  readonly normalX: number; readonly normalY: number; readonly color: number;
  readonly additive: boolean; readonly average: boolean; readonly onBeat: boolean;
  readonly beatX: number; readonly beatY: number; readonly duration: number;
}
export interface RemasteredInterleavePhase { readonly blockX: number; readonly blockY: number; readonly active: boolean }

export function decodeRemasteredInterleave(payload: Uint8Array): RemasteredInterleaveConfig {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const int = (offset: number, fallback: number) => offset + 4 <= payload.length ? view.getInt32(offset, true) : fallback;
  const normalX = int(4, 1), normalY = int(8, 1);
  return { enabled: int(0, 1) !== 0, normalX, normalY, color: int(12, 0) & 0xffffff,
    additive: int(16, 0) !== 0, average: int(20, 0) !== 0, onBeat: int(24, 0) !== 0,
    beatX: int(28, normalX), beatY: int(32, normalY), duration: int(36, 4) };
}

export function assessRemasteredInterleave(config: RemasteredInterleaveConfig): { eligible: boolean; reason: string } {
  for (const value of [config.normalX, config.normalY, config.beatX, config.beatY, config.duration, config.color]) {
    if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647) {
      return { eligible: false, reason: 'Interleave requires signed int32 payload fields' };
    }
  }
  if (config.duration < -448 || config.duration > 64) return { eligible: false, reason: 'Interleave smoothing outside [0,1] can diverge; unsupported by the exact GPU lane' };
  return { eligible: true, reason: 'Classic double-precision phase scheduler and exact integer patterned blend' };
}

/** Keep this CPU state across resize. No scheduling occurs on construction or encode. */
export class RemasteredInterleaveState {
  readonly config: RemasteredInterleaveConfig;
  private x: number; private y: number;
  constructor(config: RemasteredInterleaveConfig) {
    const assessment = assessRemasteredInterleave(config);
    if (!assessment.eligible) throw new RangeError(assessment.reason);
    this.config = Object.freeze({ ...config }); this.x = config.normalX; this.y = config.normalY;
  }
  next(beat: boolean): RemasteredInterleavePhase {
    const c = this.config;
    if (!c.enabled) return { blockX: 0, blockY: 0, active: false };
    const smoothing = (c.duration + 448) / 512;
    this.x = this.x * smoothing + c.normalX * (1 - smoothing);
    this.y = this.y * smoothing + c.normalY * (1 - smoothing);
    if (beat && c.onBeat) { this.x = c.beatX; this.y = c.beatY; }
    const blockX = Math.trunc(this.x), blockY = Math.trunc(this.y);
    return { blockX, blockY, active: blockX >= 0 && blockY >= 0 };
  }
}

export const REMASTERED_INTERLEAVE_CAPABILITY: AvsFrameGraphCapability = {
  id: 'remastered-interleave', backend: 'webgpu', lane: '120', byteExact: true,
  reason: 'Double-precision CPU beat smoothing; exact packed integer selection and blending on GPU.',
};

export const REMASTERED_INTERLEAVE_WGSL = /* wgsl */ `
struct Params { width:u32, height:u32, block_x:u32, block_y:u32, color:u32, mode:u32, is_active:u32, pad:u32 }
@group(0) @binding(0) var<storage,read> source:array<u32>;
@group(0) @binding(1) var<storage,read_write> destination_pixels:array<u32>;
@group(0) @binding(2) var<uniform> p:Params;
fn mix_pixel(s:u32,d:u32)->u32 {
 if(p.mode==0u){return s;}
 if(p.mode==2u){return ((s>>1u)&0x007f7f7fu)+((d>>1u)&0x007f7f7fu);}
 return min(255u,(s&255u)+(d&255u)) |
  (min(255u,((s>>8u)&255u)+((d>>8u)&255u))<<8u) |
  (min(255u,((s>>16u)&255u)+((d>>16u)&255u))<<16u);
}
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
 let i=id.x; if(i>=p.width*p.height){return;}
 let d=source[i]; var selected=false;
 if(p.is_active!=0u){
  let x=i%p.width; let y=i/p.width;
  var vertical=true;
  if(p.block_y>0u){vertical=(((y+(p.height%p.block_y)/2u+1u)/p.block_y)&1u)!=0u;}
  var horizontal=false;
  if(p.block_x>0u){horizontal=(((x+(p.width%p.block_x)/2u)/p.block_x)&1u)!=0u;}
  selected=!vertical || (p.block_x>0u && !horizontal);
 }
 var result=d; if(selected){result=mix_pixel(p.color,d);} destination_pixels[i]=result;
}`;

export class RemasteredInterleaveGpuPass implements PackedAvsGpuPass {
  readonly capability = REMASTERED_INTERLEAVE_CAPABILITY;
  private readonly params: GPUBuffer;
  private readonly layout: GPUBindGroupLayout;
  private readonly pipeline: GPUComputePipeline;
  private readonly words = new Uint32Array(8);
  private phase: RemasteredInterleavePhase = { blockX: 0, blockY: 0, active: false };
  private destroyed = false;
  constructor(private readonly device: GPUDevice, readonly state: RemasteredInterleaveState) {
    this.params = device.createBuffer({ label: 'REMASTERED Interleave phase', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
    ] });
    this.pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
      compute: { module: device.createShaderModule({ code: REMASTERED_INTERLEAVE_WGSL }), entryPoint: 'main' } });
  }
  /** Exactly once per executed frame, never during preinit; submit before updating again. */
  update(beat: boolean): void { if (this.destroyed) throw new Error('Interleave pass destroyed'); this.phase = this.state.next(beat); }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('Interleave pass destroyed');
    const { width, height, source, target } = context;
    if (context.device !== this.device) throw new Error('Interleave device mismatch');
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 0x7fffffff || height > 0x7fffffff || width * height > 0xffffffff) throw new RangeError('Invalid Interleave dimensions');
    if (source === target || source.size !== width * height * 4 || target.size !== source.size) throw new RangeError('Interleave needs distinct exact-sized packed buffers');
    const c = this.state.config, phase = this.phase;
    this.words.set([width, height, Math.max(0, phase.blockX), Math.max(0, phase.blockY), c.color & 0xffffff, c.additive ? 1 : c.average ? 2 : 0, Number(phase.active), 0]);
    this.device.queue.writeBuffer(this.params, 0, this.words);
    const group = this.device.createBindGroup({ layout: this.layout, entries: [source, target, this.params].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED Interleave' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group); pass.dispatchWorkgroups(Math.ceil(width * height / 256)); pass.end();
  }
  destroy(): void { if (!this.destroyed) { this.destroyed = true; this.params.destroy(); } }
}
