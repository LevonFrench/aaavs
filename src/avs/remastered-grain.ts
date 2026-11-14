import type { AvsFrameGraphCapability, AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import type { AvsComponent } from './types.ts';

/**
 * Trans / Grain (ID 24, r_grain.cpp), static mode. The classic handler
 * fills a per-pixel (scale, gate) table once per frame size from a generator
 * seeded by the component path, and static Grain reads that table every
 * frame. The table is rebuilt identically here and lives on the GPU.
 * Per-frame random Grain draws two numbers per non-black pixel in pixel
 * order; remastered-grain-random.ts draws it.
 */
export const REMASTERED_GRAIN_CAPABILITY: AvsFrameGraphCapability = {
  id: 'remastered-static-grain', backend: 'webgpu', lane: '120', byteExact: true,
  reason: 'Classic seeded static grain table uploaded once per size; WebGPU applies the integer scale, gate and blend.',
};

export interface RemasteredGrainConfig {
  readonly enabled: boolean;
  readonly additive: boolean;
  readonly average: boolean;
  readonly amount: number;
  readonly staticGrain: boolean;
}

export function decodeRemasteredGrain(component: AvsComponent): RemasteredGrainConfig {
  if (component.effectId !== 24 || component.apeId || component.list) throw new RangeError('Expected built-in Grain leaf (24)');
  const bytes = component.payload, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (offset: number, fallback: number) => offset + 4 <= bytes.length ? view.getInt32(offset, true) : fallback;
  return { enabled: word(0, 1) !== 0, additive: word(4, 0) !== 0, average: word(8, 0) !== 0, amount: word(12, 100), staticGrain: word(16, 0) !== 0 };
}

export function assessRemasteredGrain(component: AvsComponent): { eligible: boolean; reason: string } {
  const config = decodeRemasteredGrain(component);
  if (!config.enabled) return { eligible: true, reason: 'disabled Grain is a no-op' };
  if (!config.staticGrain) return { eligible: true, reason: 'classic generator state on the GPU, rows entered by jump-ahead' };
  return { eligible: true, reason: 'classic static grain table with resident integer blend' };
}

/** scale | gate << 8 per pixel, exactly the classic handler's `depth` table for this path and size. */
export function buildRemasteredGrainTable(path: string, width: number, height: number): Uint32Array<ArrayBuffer> {
  const table = new Uint32Array(width * height);
  let random = hashPath(path);
  for (let index = 0; index < table.length; index++) {
    random = xorshift32(random); const scale = random % 255;
    random = xorshift32(random); table[index] = scale | ((random % 100) << 8);
  }
  return table;
}

/** Classic compares the 0..99 gate with amount scaled to 0..255; kept as is. */
export function remasteredGrainThreshold(config: RemasteredGrainConfig): number { return Math.trunc(config.amount * 255 / 100); }

/** CPU mirror of the shader, for differential checks against the classic handler. */
export function renderRemasteredGrainCpu(source: Uint32Array, table: Uint32Array, config: RemasteredGrainConfig): Uint32Array {
  const output = new Uint32Array(source.length), threshold = remasteredGrainThreshold(config);
  for (let i = 0; i < source.length; i++) {
    const pixel = source[i]!;
    if (pixel === 0) continue;
    const scale = table[i]! & 255, gate = (table[i]! >>> 8) & 255;
    const grain = gate < threshold
      ? (((pixel & 255) * scale) >>> 8) | (((((pixel >>> 8) & 255) * scale) >>> 8) << 8) | (((((pixel >>> 16) & 255) * scale) >>> 8) << 16) : 0;
    output[i] = config.additive
      ? Math.min(255, (grain & 255) + (pixel & 255)) | (Math.min(255, ((grain >>> 8) & 255) + ((pixel >>> 8) & 255)) << 8) | (Math.min(255, ((grain >>> 16) & 255) + ((pixel >>> 16) & 255)) << 16)
      : config.average ? ((grain >>> 1) & 0x007f7f7f) + ((pixel >>> 1) & 0x007f7f7f) : grain;
  }
  return output;
}

export const REMASTERED_GRAIN_WGSL = /* wgsl */ `
struct Params { pixels: u32, threshold: i32, mode: u32, _pad: u32 };
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<storage, read> grain_table: array<u32>;
@group(0) @binding(3) var<uniform> params: Params;
@compute @workgroup_size(256) fn grain_main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= params.pixels) { return; }
  let pixel = source[i];
  if (pixel == 0u) { destination[i] = 0u; return; }
  let entry = grain_table[i]; let scale = entry & 255u; let gate = i32((entry >> 8u) & 255u);
  let channels = vec3u(pixel & 255u, (pixel >> 8u) & 255u, (pixel >> 16u) & 255u);
  var grain = vec3u(0u);
  if (gate < params.threshold) { grain = (channels * scale) >> vec3u(8u); }
  if (params.mode == 1u) { grain = min(vec3u(255u), grain + channels); }
  else if (params.mode == 2u) { grain = (grain >> vec3u(1u)) + (channels >> vec3u(1u)); }
  destination[i] = grain.x | (grain.y << 8u) | (grain.z << 16u);
}
`;

export class RemasteredGrainGpuPass implements PackedAvsGpuPass {
  readonly capability = REMASTERED_GRAIN_CAPABILITY;
  readonly config: RemasteredGrainConfig;
  private readonly pipeline: GPUComputePipeline;
  private readonly table: GPUBuffer;
  private readonly params: GPUBuffer;
  private readonly groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();
  private destroyed = false;
  constructor(device: GPUDevice, readonly component: AvsComponent, width: number, height: number) {
    this.config = decodeRemasteredGrain(component);
    if (!this.config.enabled || !this.config.staticGrain) throw new Error(this.config.enabled ? 'Static Grain pass needs a static Grain' : 'Disabled Grain needs no pass');
    this.pipeline = device.createComputePipeline({ label: 'REMASTERED Grain', layout: 'auto',
      compute: { module: device.createShaderModule({ label: 'REMASTERED Grain', code: REMASTERED_GRAIN_WGSL }), entryPoint: 'grain_main' } });
    const table = buildRemasteredGrainTable(component.path, width, height);
    this.table = device.createBuffer({ label: 'REMASTERED Grain table', size: table.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.table, 0, table);
    this.params = device.createBuffer({ label: 'REMASTERED Grain params', size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const threshold = Math.max(-0x80000000, Math.min(0x7fffffff, remasteredGrainThreshold(this.config)));
    const packed = new ArrayBuffer(16), view = new DataView(packed);
    view.setUint32(0, width * height, true); view.setInt32(4, threshold, true);
    view.setUint32(8, this.config.additive ? 1 : this.config.average ? 2 : 0, true);
    device.queue.writeBuffer(this.params, 0, packed);
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('REMASTERED Grain pass is destroyed');
    let targets = this.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); this.groups.set(context.source, targets); }
    let group = targets.get(context.target);
    if (!group) {
      group = context.device.createBindGroup({ label: 'REMASTERED Grain bindings', layout: this.pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } },
        { binding: 2, resource: { buffer: this.table } }, { binding: 3, resource: { buffer: this.params } },
      ] });
      targets.set(context.target, group);
    }
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED Grain' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(context.width * context.height / 256)); pass.end();
  }
  destroy(): void { if (!this.destroyed) { this.destroyed = true; this.table.destroy(); this.params.destroy(); } }
}

function hashPath(path: string): number { let hash = 0x811c9dc5; for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193); return hash >>> 0; }
function xorshift32(value: number): number { let state = value || 0x6d2b79f5; state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0; }
