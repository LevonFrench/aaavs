import type { AvsFrameGraphCapability, AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import { AVS_BLEND_TABLE } from './framebuffer.ts';
import type { AvsComponent } from './types.ts';

/** Trans / Interferences (ID 41, r_interf.cpp): CPU keeps the classic beat/rotation state, the GPU sums the displaced copies. */
export const REMASTERED_INTERFERENCES_CAPABILITY: AvsFrameGraphCapability = {
  id: 'remastered-interferences', backend: 'webgpu', lane: '120', byteExact: true,
  reason: 'Classic CPU scheduler resolves points and alpha; WebGPU applies the integer table sums and blend.',
};

export interface RemasteredInterferencesConfig {
  readonly enabled: boolean;
  readonly count: number;
  readonly rotation: number;
  readonly distance: number; readonly alpha: number; readonly rotationStep: number;
  readonly beatDistance: number; readonly beatAlpha: number; readonly beatRotationStep: number;
  readonly additive: boolean; readonly average: boolean;
  readonly separateRgb: boolean; readonly onBeat: boolean;
  readonly speed: number;
}
export interface RemasteredInterferencesFrame {
  /** Up to eight (dx, dy) displacements, classic point order. */
  readonly points: Int32Array;
  readonly count: number;
  readonly alpha: number;
  /** Classic per-channel mode: only with three or six points. */
  readonly split: boolean;
}

export function decodeRemasteredInterferences(component: AvsComponent): RemasteredInterferencesConfig {
  if (component.effectId !== 41 || component.apeId || component.list) throw new RangeError('Expected built-in Interferences leaf (41)');
  const bytes = component.payload, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (offset: number, fallback: number) => offset + 4 <= bytes.length ? view.getInt32(offset, true) : fallback;
  return {
    enabled: word(0, 1) !== 0, count: Math.max(0, Math.min(8, word(4, 2))), rotation: word(8, 0),
    distance: word(12, 10), alpha: word(16, 128), rotationStep: word(20, 0),
    additive: word(24, 0) !== 0, average: word(28, 0) !== 0,
    beatDistance: word(32, 32), beatAlpha: word(36, 192), beatRotationStep: word(40, 25),
    separateRgb: word(44, 1) !== 0, onBeat: word(48, 1) !== 0,
    speed: 52 + 4 <= bytes.length ? view.getFloat32(52, true) : 0.2,
  };
}

const DISTANCE_LIMIT = 1 << 20;
export function assessRemasteredInterferences(component: AvsComponent): { eligible: boolean; reason: string } {
  const config = decodeRemasteredInterferences(component);
  if (!config.enabled || config.count === 0) return { eligible: true, reason: 'disabled Interferences is a no-op' };
  // The classic table lookup is defined for 0..255. With a non-negative
  // speed the beat envelope stays in [0, 1], so alpha stays between its ends.
  if (![config.alpha, config.beatAlpha].every(value => value >= 0 && value <= 255)) return { eligible: false, reason: 'Interferences alpha outside 0..255' };
  if (!(Number.isFinite(config.speed) && config.speed >= 0)) return { eligible: false, reason: 'Interferences beat speed is negative or not finite' };
  if (![config.distance, config.beatDistance].every(value => Math.abs(value) <= DISTANCE_LIMIT)) return { eligible: false, reason: 'Interferences distance exceeds the resident limit' };
  return { eligible: true, reason: 'classic CPU scheduler with resident integer sums' };
}

/** The classic handler's per-path state, advanced once per rendered frame. */
export class RemasteredInterferencesState {
  readonly config: RemasteredInterferencesConfig;
  rotation: number;
  status = Math.PI;
  private readonly points = new Int32Array(16);
  constructor(readonly component: AvsComponent) {
    this.config = decodeRemasteredInterferences(component);
    this.rotation = this.config.rotation;
  }
  get active(): boolean { return this.config.enabled && this.config.count > 0; }
  /** Same statement order as the classic handler: resolve this frame, then advance rotation and envelope. */
  next(beat: boolean): RemasteredInterferencesFrame {
    const config = this.config, count = config.count;
    if (config.onBeat && beat && this.status >= Math.PI) this.status = 0;
    const wave = Math.sin(this.status);
    const rotationStep = config.rotationStep + Math.trunc((config.beatRotationStep - config.rotationStep) * wave);
    const alpha = config.alpha + Math.trunc((config.beatAlpha - config.alpha) * wave);
    const distance = config.distance + Math.trunc((config.beatDistance - config.distance) * wave);
    for (let index = 0; index < count; index++) {
      const angle = this.rotation / 255 * Math.PI * 2 + Math.PI * 2 * index / count;
      this.points[index * 2] = Math.trunc(Math.cos(angle) * distance);
      this.points[index * 2 + 1] = Math.trunc(Math.sin(angle) * distance);
    }
    this.rotation += rotationStep;
    this.rotation = this.rotation > 255 ? this.rotation - 255 : this.rotation < -255 ? this.rotation + 255 : this.rotation;
    this.status = Math.min(Math.PI, this.status + config.speed);
    if (this.status < -Math.PI) this.status = Math.PI;
    return { points: this.points, count, alpha, split: config.separateRgb && (count === 3 || count === 6) };
  }
}

/** CPU mirror of the shader, for differential checks against the classic handler. */
export function renderRemasteredInterferencesCpu(source: Uint32Array, width: number, height: number,
  config: Pick<RemasteredInterferencesConfig, 'additive' | 'average'>, frame: RemasteredInterferencesFrame): Uint32Array {
  const output = new Uint32Array(source.length), table = (value: number) => AVS_BLEND_TABLE[(value << 8) | frame.alpha]!;
  const block = Math.trunc(source.length / 4) * 4;
  for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
    const sums = [0, 0, 0];
    for (let index = 0; index < frame.count; index++) {
      const sx = x - frame.points[index * 2]!, sy = y - frame.points[index * 2 + 1]!;
      const pixel = sx >= 0 && sy >= 0 && sx < width && sy < height ? source[sx + sy * width]! : 0;
      if (frame.split) { const channel = index % 3; sums[channel] = Math.min(255, sums[channel]! + table((pixel >>> (channel * 8)) & 255)); }
      else for (let channel = 0; channel < 3; channel++) sums[channel]! += table((pixel >>> (channel * 8)) & 255);
    }
    const value = Math.min(255, sums[0]!) | (Math.min(255, sums[1]!) << 8) | (Math.min(255, sums[2]!) << 16);
    const current = source[i]!;
    if (!config.additive && !config.average) output[i] = value;
    else if (i >= block) output[i] = current;
    else if (config.average) output[i] = ((value >>> 1) & 0x007f7f7f) + ((current >>> 1) & 0x007f7f7f);
    else output[i] = Math.min(255, (value & 255) + (current & 255)) | (Math.min(255, ((value >>> 8) & 255) + ((current >>> 8) & 255)) << 8)
      | (Math.min(255, ((value >>> 16) & 255) + ((current >>> 16) & 255)) << 16);
  }
  return output;
}

export const REMASTERED_INTERFERENCES_WGSL = /* wgsl */ `
struct Params { width: u32, height: u32, pixels: u32, count: u32, alpha: u32, split: u32, mode: u32, block: u32, points: array<vec4i, 8> };
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<uniform> params: Params;
fn avs_table(a:u32,b:u32)->u32 { var r=(a*b)/255u; let c=(a==147u&&(b==85u||b==170u))||(a==155u&&(b==51u||b==102u||b==153u||b==204u))||(a==171u&&(b==85u||b==170u))||(a==187u&&(b==75u||b==150u||b==165u))||(a==195u&&b==153u); if(c){r-=1u;} return r; }
fn displaced(x: i32, y: i32, point: vec4i) -> u32 {
  let sx = x - point.x; let sy = y - point.y;
  if (sx < 0 || sy < 0 || sx >= i32(params.width) || sy >= i32(params.height)) { return 0u; }
  return source[u32(sx) + u32(sy) * params.width];
}
@compute @workgroup_size(256) fn interferences_main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= params.pixels) { return; }
  let x = i32(i % params.width); let y = i32(i / params.width);
  var sums = vec3u(0u);
  for (var index = 0u; index < params.count; index++) {
    let pixel = displaced(x, y, params.points[index]);
    if (params.split != 0u) {
      let channel = index % 3u;
      sums[channel] = min(255u, sums[channel] + avs_table((pixel >> (channel * 8u)) & 255u, params.alpha));
    } else {
      sums += vec3u(avs_table(pixel & 255u, params.alpha), avs_table((pixel >> 8u) & 255u, params.alpha), avs_table((pixel >> 16u) & 255u, params.alpha));
    }
  }
  let value = min(vec3u(255u), sums);
  let packed = value.x | (value.y << 8u) | (value.z << 16u);
  let current = source[i];
  if (params.mode == 0u) { destination[i] = packed; }
  else if (i >= params.block) { destination[i] = current; }
  else if (params.mode == 2u) { destination[i] = ((packed >> 1u) & 0x007f7f7fu) + ((current >> 1u) & 0x007f7f7fu); }
  else {
    let sum = min(vec3u(255u), value + vec3u(current & 255u, (current >> 8u) & 255u, (current >> 16u) & 255u));
    destination[i] = sum.x | (sum.y << 8u) | (sum.z << 16u);
  }
}
`;

export class RemasteredInterferencesGpuPass implements PackedAvsGpuPass {
  readonly capability = REMASTERED_INTERFERENCES_CAPABILITY;
  private readonly pipeline: GPUComputePipeline;
  private readonly params: GPUBuffer;
  private readonly packed = new ArrayBuffer(32 + 8 * 16);
  private readonly groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();
  private destroyed = false;
  constructor(private readonly device: GPUDevice, readonly state: RemasteredInterferencesState, private readonly width: number, private readonly height: number) {
    if (!state.active) throw new Error('Disabled Interferences needs no pass');
    this.pipeline = device.createComputePipeline({ label: 'REMASTERED Interferences', layout: 'auto',
      compute: { module: device.createShaderModule({ label: 'REMASTERED Interferences', code: REMASTERED_INTERFERENCES_WGSL }), entryPoint: 'interferences_main' } });
    this.params = device.createBuffer({ label: 'REMASTERED Interferences params', size: this.packed.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }
  /** `beat` is the beat this component sees, after any preceding Custom BPM. */
  update(beat: boolean): void {
    if (this.destroyed) throw new Error('REMASTERED Interferences pass is destroyed');
    const frame = this.state.next(beat), config = this.state.config, pixels = this.width * this.height;
    const words = new Uint32Array(this.packed, 0, 8), points = new Int32Array(this.packed, 32, 32);
    words.set([this.width, this.height, pixels, frame.count, frame.alpha, frame.split ? 1 : 0,
      config.average ? 2 : config.additive ? 1 : 0, Math.trunc(pixels / 4) * 4]);
    for (let index = 0; index < 8; index++) { points[index * 4] = frame.points[index * 2]!; points[index * 4 + 1] = frame.points[index * 2 + 1]!; }
    this.device.queue.writeBuffer(this.params, 0, this.packed);
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('REMASTERED Interferences pass is destroyed');
    let targets = this.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); this.groups.set(context.source, targets); }
    let group = targets.get(context.target);
    if (!group) {
      group = context.device.createBindGroup({ label: 'REMASTERED Interferences bindings', layout: this.pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } }, { binding: 2, resource: { buffer: this.params } },
      ] });
      targets.set(context.target, group);
    }
    const pass = context.encoder.beginComputePass({ label: 'REMASTERED Interferences' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(context.width * context.height / 256)); pass.end();
  }
  destroy(): void { if (!this.destroyed) { this.destroyed = true; this.params.destroy(); } }
}
