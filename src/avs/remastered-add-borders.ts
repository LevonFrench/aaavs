import type { AvsFrameGraphCapability, AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import type { AvsAddBordersConfig } from './effects/add-borders.ts';

/** Virtual Effect: Addborders. Stateless: the outer `size` pixels on all four sides become the border colour. */
export const REMASTERED_ADD_BORDERS_CAPABILITY: AvsFrameGraphCapability = {
  id: 'remastered-add-borders', backend: 'webgpu', lane: '120', byteExact: true,
  reason: 'Static border rectangle test and colour replace on WebGPU.',
};

/** True when the classic handler changes pixels (it returns early when disabled or when the size is zero). */
export function remasteredAddBordersActive(config: AvsAddBordersConfig): boolean { return config.enabled && config.size > 0; }

/** CPU mirror of the shader, for differential checks against the classic handler. */
export function renderRemasteredAddBordersCpu(source: Uint32Array, width: number, height: number, config: AvsAddBordersConfig): Uint32Array {
  const output = source.slice();
  if (!remasteredAddBordersActive(config)) return output;
  const sizeX = Math.min(width, config.size), sizeY = Math.min(height, config.size);
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
    if (y < sizeY || y >= height - sizeY || x < sizeX || x >= width - sizeX) output[i] = config.color;
  }
  return output;
}

export const REMASTERED_ADD_BORDERS_WGSL = /* wgsl */ `
struct Params { width: u32, height: u32, pixels: u32, size_x: u32, size_y: u32, color: u32, _p0: u32, _p1: u32 };
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<uniform> params: Params;
@compute @workgroup_size(256) fn add_borders_main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= params.pixels) { return; }
  let x = i % params.width; let y = i / params.width;
  // size_x <= width and size_y <= height, so the subtractions cannot wrap.
  let border = y < params.size_y || y >= params.height - params.size_y || x < params.size_x || x >= params.width - params.size_x;
  destination[i] = select(source[i], params.color, border);
}
`;

export class RemasteredAddBordersGpuPass implements PackedAvsGpuPass {
  readonly capability = REMASTERED_ADD_BORDERS_CAPABILITY;
  private readonly pipeline: GPUComputePipeline;
  private readonly params: GPUBuffer;
  private readonly groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();
  private destroyed = false;
  constructor(device: GPUDevice, readonly config: AvsAddBordersConfig, width: number, height: number) {
    if (!remasteredAddBordersActive(config)) throw new Error('Inactive Addborders needs no pass');
    this.pipeline = device.createComputePipeline({ label: 'REMASTERED Addborders', layout: 'auto',
      compute: { module: device.createShaderModule({ label: 'REMASTERED Addborders', code: REMASTERED_ADD_BORDERS_WGSL }), entryPoint: 'add_borders_main' } });
    this.params = device.createBuffer({ label: 'REMASTERED Addborders params', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.params, 0, new Uint32Array([width, height, width * height, Math.min(width, config.size), Math.min(height, config.size), config.color, 0, 0]));
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('REMASTERED Addborders pass is destroyed');
    let targets = this.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); this.groups.set(context.source, targets); }
    let group = targets.get(context.target);
    if (!group) {
      group = context.device.createBindGroup({ label: 'REMASTERED Addborders bindings', layout: this.pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } }, { binding: 2, resource: { buffer: this.params } },
      ] });
      targets.set(context.target, group);
    }
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED Addborders' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(context.width * context.height / 256)); pass.end();
  }
  destroy(): void { if (!this.destroyed) { this.destroyed = true; this.params.destroy(); } }
}
