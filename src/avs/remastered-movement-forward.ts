import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';

/**
 * Movement drawn "source mapped" (forward), and Movement that flips between
 * forward and inverse on the beat.
 *
 * The classic forward render moves every source pixel to its table
 * destination and keeps, per channel, the maximum of everything that lands on
 * a destination: output starts as zeros (or as a copy of the source when the
 * component blends), then output[offset[i]] = max(source[i], output[offset[i]])
 * for every i, and with blend the result is averaged with the source. A
 * maximum does not depend on the order of its operands, so the scatter runs
 * on the GPU with one atomic compare-exchange per write and gives the same
 * frame as the classic loop.
 *
 * The state is the classic per-component mode word: bit 1 flips bit 0 on
 * every beat, bit 0 selects forward. It survives a resize, as the classic
 * registry's does.
 */
export class RemasteredMovementModeState {
  constructor(private mode: number) {}
  /** Advance once per frame; true when this frame is drawn forward. */
  next(beat: boolean): boolean {
    if ((this.mode & 2) !== 0 && beat) this.mode ^= 1;
    return (this.mode & 1) !== 0;
  }
}

const SCATTER_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage,read> source:array<u32>;
@group(0) @binding(1) var<storage,read_write> output:array<atomic<u32>>;
@group(0) @binding(2) var<storage,read> offsets:array<u32>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=arrayLength(&source)){return;}
  let s=source[id.x]; let at=offsets[id.x]&0x003fffffu;
  var old=atomicLoad(&output[at]);
  loop {
    let value=max(s&255u,old&255u)|(max((s>>8u)&255u,(old>>8u)&255u)<<8u)|(max((s>>16u)&255u,(old>>16u)&255u)<<16u);
    if(value==old){break;}
    let result=atomicCompareExchangeWeak(&output[at],old,value);
    if(result.exchanged){break;}
    old=result.old_value;
  }
}`;
const AVERAGE_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage,read> source:array<u32>;
@group(0) @binding(1) var<storage,read_write> output:array<u32>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id:vec3u) {
  if(id.x>=arrayLength(&source)){return;}
  output[id.x]=((output[id.x]>>1u)&0x007f7f7fu)+((source[id.x]>>1u)&0x007f7f7fu);
}`;

/**
 * One Movement component that can draw forward. `packedCoordinates` is the
 * classic table for the frame size (offset in the low 22 bits); `inverse` is
 * the exact inverse pass for the same table, used on frames the mode word
 * selects inverse mapping. The pass owns `inverse`.
 */
export class RemasteredMovementForwardGpuPass implements PackedAvsGpuPass {
  readonly capability = { id: 'remastered-movement-forward-exact', backend: 'webgpu' as const, lane: 'exact' as const, byteExact: true,
    reason: 'Classic Movement table and beat-toggled mode on the CPU; the forward scatter keeps a per-channel maximum with atomic compare-exchange, which is order independent.' };
  private readonly scatter: GPUComputePipeline;
  private readonly average: GPUComputePipeline;
  private readonly offsets: GPUBuffer;
  private readonly groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, readonly [GPUBindGroup, GPUBindGroup]>>();
  private forward = false;
  private destroyed = false;
  constructor(device: GPUDevice, private readonly width: number, private readonly height: number, packedCoordinates: Uint32Array,
    private readonly blend: boolean, private readonly inverse: PackedAvsGpuPass, private readonly state: RemasteredMovementModeState) {
    if (packedCoordinates.length !== width * height) throw new RangeError('Movement table does not match the frame size');
    this.scatter = device.createComputePipeline({ label: 'REMASTERED forward Movement scatter', layout: 'auto', compute: { module: device.createShaderModule({ code: SCATTER_WGSL }), entryPoint: 'main' } });
    this.average = device.createComputePipeline({ label: 'REMASTERED forward Movement blend', layout: 'auto', compute: { module: device.createShaderModule({ code: AVERAGE_WGSL }), entryPoint: 'main' } });
    this.offsets = device.createBuffer({ label: 'REMASTERED forward Movement table', size: packedCoordinates.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.offsets, 0, packedCoordinates.buffer as ArrayBuffer, packedCoordinates.byteOffset, packedCoordinates.byteLength);
  }
  update(beat: boolean): void { this.forward = this.state.next(beat); }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('Forward Movement pass is destroyed');
    if (!this.forward) { this.inverse.encode(context); return; }
    const bytes = this.width * this.height * 4, workgroups = Math.ceil(this.width * this.height / 256);
    if (this.blend) context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, bytes);
    else context.encoder.clearBuffer(context.target);
    let targets = this.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); this.groups.set(context.source, targets); }
    let pair = targets.get(context.target);
    if (!pair) {
      const buffers = [{ binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } }];
      pair = [context.device.createBindGroup({ layout: this.scatter.getBindGroupLayout(0), entries: [...buffers, { binding: 2, resource: { buffer: this.offsets } }] }),
        context.device.createBindGroup({ layout: this.average.getBindGroupLayout(0), entries: buffers })];
      targets.set(context.target, pair);
    }
    const scatter = context.encoder.beginComputePass({ label: 'REMASTERED forward Movement scatter' });
    scatter.setPipeline(this.scatter); scatter.setBindGroup(0, pair[0]); scatter.dispatchWorkgroups(workgroups); scatter.end();
    if (this.blend) {
      const average = context.encoder.beginComputePass({ label: 'REMASTERED forward Movement blend' });
      average.setPipeline(this.average); average.setBindGroup(0, pair[1]); average.dispatchWorkgroups(workgroups); average.end();
    }
  }
  destroy(): void { if (this.destroyed) return; this.destroyed = true; this.offsets.destroy(); this.inverse.destroy?.(); }
}
