import type { AvsFrameGraphCapability, AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import type { AvsComponent } from './types.ts';

export interface RemasteredColorFadeConfig {
  readonly enabled: number;
  readonly normal: readonly [number, number, number];
  readonly beat: readonly [number, number, number];
}

export const REMASTERED_COLOR_FADE_CAPABILITY: AvsFrameGraphCapability = {
  id: 'remastered-color-fade-packed-u32', backend: 'webgpu', lane: '120', byteExact: true,
  reason: 'Classic path-seeded beat scheduler with a packed integer RGB pixel kernel.',
};

export function decodeRemasteredColorFade(payload: Uint8Array): RemasteredColorFadeConfig {
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const int = (offset: number, fallback: number): number => offset + 4 <= payload.length ? view.getInt32(offset, true) : fallback;
  const normal: [number, number, number] = [int(4, 8), int(8, -8), int(12, -8)];
  return { enabled: int(0, 1), normal, beat: [int(16, normal[0]), int(20, normal[1]), int(24, normal[2])] };
}

export function assessRemasteredColorFade(component: AvsComponent | RemasteredColorFadeConfig): { readonly eligible: boolean; readonly reason: string } {
  const config = 'payload' in component ? decodeRemasteredColorFade(component.payload) : component;
  return { eligible: true, reason: config.enabled === 0 ? 'disabled identity pass' : 'independent packed RGB pixels with CPU beat scheduling' };
}

/** Retain across completed-frame resize. One update corresponds to one classic render call. */
export class RemasteredColorFadeState {
  readonly config: RemasteredColorFadeConfig;
  private position: [number, number, number];
  private random: number;

  constructor(component: AvsComponent) {
    this.config = decodeRemasteredColorFade(component.payload);
    this.position = [...this.config.normal];
    this.random = hashPath(component.path);
  }

  update(beat: boolean, config = this.config): readonly [number, number, number] {
    const { enabled, normal } = config;
    if (enabled === 0) return this.position;
    this.position[0] += Math.sign(normal[0] - this.position[0]);
    this.position[1] += Math.sign(normal[2] - this.position[1]);
    this.position[2] += Math.sign(normal[1] - this.position[2]);
    if ((enabled & 4) === 0) this.position = [...normal];
    else if (beat && (enabled & 2) !== 0) {
      this.position[0] = this.nextRandom(32) - 6;
      this.position[1] = this.nextRandom(64) - 32;
      if (this.position[1] < 0 && this.position[1] > -16) this.position[1] = -32;
      if (this.position[1] >= 0 && this.position[1] < 16) this.position[1] = 32;
      this.position[2] = this.nextRandom(32) - 6;
    } else if (beat) this.position = [...config.beat];
    return this.position;
  }

  private nextRandom(bound: number): number {
    let value = this.random || 0x6d2b79f5;
    value ^= value << 13; value ^= value >>> 17; value ^= value << 5;
    this.random = value >>> 0;
    return this.random % bound;
  }
}

/** CPU reference for the GPU pixel kernel, fed by the independently tested state. */
export function renderRemasteredColorFadeCpu(source: Uint32Array, enabled: number, position: readonly [number, number, number]): Uint32Array {
  if (enabled === 0) return source.slice();
  const [first, second, third] = position;
  const table = [[third, second, first], [second, first, third], [first, third, second], [third, third, third]];
  const result = new Uint32Array(source.length);
  for (let i = 0; i < source.length; i++) {
    const pixel = source[i]!;
    const low = pixel & 255, middle = (pixel >>> 8) & 255, high = (pixel >>> 16) & 255;
    const x = middle - high, y = high - low;
    const category = x > 0 && x > -y ? 0 : y < 0 && x < -y ? 1 : x < 0 && y > 0 ? 2 : 3;
    const offsets = table[category]!;
    result[i] = clampByte(low + offsets[0]!) | (clampByte(middle + offsets[1]!) << 8) | (clampByte(high + offsets[2]!) << 16);
  }
  return result;
}

export class RemasteredColorFadeGpuPass implements PackedAvsGpuPass {
  readonly capability = REMASTERED_COLOR_FADE_CAPABILITY;
  private readonly pipeline: GPUComputePipeline;
  private readonly parameters: GPUBuffer;
  private readonly groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();

  constructor(private readonly device: GPUDevice, readonly state: RemasteredColorFadeState) {
    this.parameters = device.createBuffer({ label: 'AVS Color Fade offsets', size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const module = device.createShaderModule({ label: 'AVS exact Color Fade', code: buildRemasteredColorFadeWgsl(state.config.enabled === 0) });
    this.pipeline = device.createComputePipeline({ label: 'AVS exact Color Fade', layout: 'auto', compute: { module, entryPoint: 'main' } });
  }

  /** Submit the prior frame before updating this pass. */
  update(beat: boolean): void {
    const position = this.state.update(beat);
    // Saturating here is pixel-equivalent for every 8-bit input and prevents WGSL i32 overflow.
    const packed = new Int32Array([clampOffset(position[0]), clampOffset(position[1]), clampOffset(position[2]), 0]);
    this.device.queue.writeBuffer(this.parameters, 0, packed);
  }

  encode(context: AvsGpuPassContext): void {
    let targets = this.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); this.groups.set(context.source, targets); }
    let group = targets.get(context.target);
    if (!group) {
      group = context.device.createBindGroup({ label: 'AVS Color Fade buffers', layout: this.pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } },
        { binding: 2, resource: { buffer: this.parameters } },
      ] });
      targets.set(context.target, group);
    }
    const pass = context.encoder.beginComputePass({ label: 'AVS exact Color Fade' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(context.width * context.height / 256)); pass.end();
  }

  destroy(): void { this.parameters.destroy(); }
}

export function createRemasteredColorFadePass(device: GPUDevice, state: RemasteredColorFadeState): RemasteredColorFadeGpuPass {
  return new RemasteredColorFadeGpuPass(device, state);
}

export function buildRemasteredColorFadeWgsl(disabled: boolean): string {
  return /* wgsl */ `
@group(0) @binding(0) var<storage, read> source_pixels: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination_pixels: array<u32>;
@group(0) @binding(2) var<storage, read> offsets: array<i32, 4>;
fn channel(value: i32, offset: i32) -> u32 { return u32(clamp(value + offset, 0, 255)); }
@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let index = id.x; if (index >= arrayLength(&source_pixels)) { return; }
  let pixel = source_pixels[index];
  ${disabled ? 'destination_pixels[index] = pixel; return;' : ''}
  let low = i32(pixel & 255u); let middle = i32((pixel >> 8u) & 255u); let high = i32((pixel >> 16u) & 255u);
  let x = middle - high; let y = high - low;
  let category = select(select(select(3, 2, x < 0 && y > 0), 1, y < 0 && x < -y), 0, x > 0 && x > -y);
  let first = offsets[0]; let second = offsets[1]; let third = offsets[2];
  var a = third; var b = second; var c = first;
  if (category == 1) { a = second; b = first; c = third; }
  if (category == 2) { a = first; b = third; c = second; }
  if (category == 3) { a = third; b = third; c = third; }
  destination_pixels[index] = channel(low, a) | (channel(middle, b) << 8u) | (channel(high, c) << 16u);
}`;
}

function clampOffset(value: number): number { return value < -255 ? -255 : value > 255 ? 255 : value; }
function clampByte(value: number): number { return value < 0 ? 0 : value > 255 ? 255 : Math.trunc(value); }
function hashPath(path: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}
