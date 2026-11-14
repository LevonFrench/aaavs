import type { AvsAudioFrame } from './types.ts';
import type { AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import {
  avsDynamicDistanceTableLength, avsIntegerSquareRoot,
  type AvsDynamicColorModifierConfig, type AvsDynamicColorModifierState,
  type AvsDynamicDistanceModifierConfig, type AvsDynamicDistanceModifierState,
  type AvsDynamicShiftConfig, type AvsDynamicShiftFrame, type AvsDynamicShiftState,
} from './effects/scripted-transforms.ts';

/**
 * Dynamic Color Modifier (45), Dynamic Shift (42) and Dynamic Distance
 * Modifier (35). The classic script state (effects/scripted-transforms.ts)
 * runs on the CPU, the same classes the classic handlers use, and survives a
 * resize as the classic registry's does. Each frame it yields a colour table,
 * a shift, or a distance table; the pixel work is integer arithmetic on the
 * GPU. The CPU functions below replay the shaders statement for statement for
 * the differential checks.
 */

const CAPABILITY = (id: string, reason: string) => ({ id, backend: 'webgpu' as const, lane: 'exact' as const, byteExact: true, reason });

/** g_blendtable[a][b] = trunc((a / 255.0) * b) in integers: the quotient, less one where the f64 product falls short. */
export function remasteredAvsTable(a: number, b: number): number {
  let r = Math.trunc(a * b / 255);
  if ((a === 147 && (b === 85 || b === 170)) || (a === 155 && (b === 51 || b === 102 || b === 153 || b === 204))
    || (a === 171 && (b === 85 || b === 170)) || (a === 187 && (b === 75 || b === 150 || b === 165)) || (a === 195 && b === 153)) r -= 1;
  return r;
}
const TABLE_WGSL = /* wgsl */ `
fn avs_table(a:u32,b:u32)->u32 { var r=(a*b)/255u; let c=(a==147u&&(b==85u||b==170u))||(a==155u&&(b==51u||b==102u||b==153u||b==204u))||(a==171u&&(b==85u||b==170u))||(a==187u&&(b==75u||b==150u||b==165u))||(a==195u&&b==153u); if(c){r-=1u;} return r; }
`;
/** The classic four-tap blend (BLEND4): two table stages, each sum cut to a byte. Needs \`source\` and \`params.width\`. */
const BILINEAR_WGSL = /* wgsl */ `
fn bilinear(o: u32, xp: u32, yp: u32) -> u32 {
  let w = array<u32, 4>(avs_table(255u - xp, 255u - yp), avs_table(xp, 255u - yp), avs_table(255u - xp, yp), avs_table(xp, yp));
  let p = array<u32, 4>(source[o], source[o + 1u], source[o + params.width], source[o + params.width + 1u]);
  var result = 0u;
  for (var shift = 0u; shift <= 16u; shift += 8u) {
    var value = 0u;
    for (var k = 0u; k < 4u; k++) { value += avs_table((p[k] >> shift) & 255u, w[k]); }
    result |= (value & 255u) << shift;
  }
  return result;
}
`;
function bilinearCpu(source: Uint32Array, offset: number, width: number, xp: number, yp: number): number {
  const w = [remasteredAvsTable(255 - xp, 255 - yp), remasteredAvsTable(xp, 255 - yp), remasteredAvsTable(255 - xp, yp), remasteredAvsTable(xp, yp)];
  const p = [source[offset]!, source[offset + 1]!, source[offset + width]!, source[offset + width + 1]!];
  let result = 0;
  for (let shift = 0; shift <= 16; shift += 8) {
    let value = 0;
    for (let k = 0; k < 4; k++) value += remasteredAvsTable((p[k]! >>> shift) & 255, w[k]!);
    result |= (value & 255) << shift;
  }
  return result >>> 0;
}

/** One compute kernel: source, destination, an i32 uniform block and an optional i32 storage table. */
class Kernel {
  private readonly pipeline: GPUComputePipeline;
  private readonly params: GPUBuffer;
  private readonly values: Int32Array<ArrayBuffer>;
  private readonly table: GPUBuffer | null;
  private readonly groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();
  private written = false;
  private destroyed = false;
  constructor(private readonly device: GPUDevice, private readonly label: string, code: string, entryPoint: string,
    paramWords: number, tableWords: number, private readonly width: number, private readonly height: number) {
    this.pipeline = device.createComputePipeline({ label, layout: 'auto', compute: { module: device.createShaderModule({ label, code }), entryPoint } });
    this.values = new Int32Array(paramWords);
    this.params = device.createBuffer({ label: label + ' parameters', size: this.values.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.table = tableWords > 0 ? device.createBuffer({ label: label + ' table', size: tableWords * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }) : null;
  }
  setParams(values: readonly number[]): void {
    let changed = !this.written;
    for (let i = 0; i < values.length; i++) if (this.values[i] !== values[i]) { this.values[i] = values[i]!; changed = true; }
    if (changed) { this.device.queue.writeBuffer(this.params, 0, this.values); this.written = true; }
  }
  setTable(wordOffset: number, values: Int32Array<ArrayBuffer> | Uint32Array<ArrayBuffer>): void {
    this.device.queue.writeBuffer(this.table!, wordOffset * 4, values);
  }
  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error(this.label + ' pass is destroyed');
    let targets = this.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); this.groups.set(context.source, targets); }
    let group = targets.get(context.target);
    if (!group) {
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } }, { binding: 2, resource: { buffer: this.params } },
      ];
      if (this.table) entries.push({ binding: 3, resource: { buffer: this.table } });
      group = context.device.createBindGroup({ label: this.label + ' buffers', layout: this.pipeline.getBindGroupLayout(0), entries });
      targets.set(context.target, group);
    }
    const pass = context.encoder.beginComputePass({ label: this.label });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(this.width * this.height / 256)); pass.end();
  }
  copy(context: AvsGpuPassContext): void {
    context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, this.width * this.height * 4);
  }
  destroy(): void { if (!this.destroyed) { this.destroyed = true; this.params.destroy(); this.table?.destroy(); } }
}

// ---------------------------------------------------------------- Dynamic Color Modifier (45)

/** The three channel tables in one word per level: blue, green << 8, red << 16. */
export function packRemasteredDynamicColorTable(state: Pick<AvsDynamicColorModifierState, 'red' | 'green' | 'blue'>, out = new Uint32Array(256)): Uint32Array<ArrayBuffer> {
  for (let value = 0; value < 256; value++) out[value] = state.blue[value]! | (state.green[value]! << 8) | (state.red[value]! << 16);
  return out as Uint32Array<ArrayBuffer>;
}
export const REMASTERED_DYNAMIC_COLOR_WGSL = /* wgsl */ `
struct Params { pixels: u32, pad0: u32, pad1: u32, pad2: u32 };
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<uniform> params: Params;
@group(0) @binding(3) var<storage, read> levels: array<u32>;
@compute @workgroup_size(256) fn dynamic_color_main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= params.pixels) { return; }
  let pixel = source[i];
  destination[i] = (levels[pixel & 255u] & 0xffu) | (levels[(pixel >> 8u) & 255u] & 0xff00u) | (levels[(pixel >> 16u) & 255u] & 0xff0000u);
}
`;
/** REMASTERED_DYNAMIC_COLOR_WGSL on the CPU. */
export function renderRemasteredDynamicColorCpu(source: Uint32Array, levels: Uint32Array): Uint32Array {
  const out = new Uint32Array(source.length);
  for (let i = 0; i < source.length; i++) {
    const pixel = source[i]!;
    out[i] = ((levels[pixel & 255]! & 0xff) | (levels[(pixel >>> 8) & 255]! & 0xff00) | (levels[(pixel >>> 16) & 255]! & 0xff0000)) >>> 0;
  }
  return out;
}

export class RemasteredDynamicColorModifierGpuPass implements PackedAvsGpuPass {
  readonly capability = CAPABILITY('remastered-dynamic-color-modifier', 'Classic scripts build the three channel tables on the CPU; one lookup per channel on the GPU.');
  private readonly kernel: Kernel;
  private readonly levels = new Uint32Array(256);
  private uploaded = false;
  constructor(device: GPUDevice, private readonly config: AvsDynamicColorModifierConfig, private readonly state: AvsDynamicColorModifierState, width: number, height: number) {
    this.kernel = new Kernel(device, 'REMASTERED Dynamic Color Modifier', REMASTERED_DYNAMIC_COLOR_WGSL, 'dynamic_color_main', 4, 256, width, height);
    this.kernel.setParams([width * height, 0, 0, 0]);
  }
  /** `audio.beat` is the beat this component sees, after any preceding Custom BPM. */
  update(audio: AvsAudioFrame): void {
    const rebuilt = this.state.next(this.config.recompute, audio, audio.beat);
    // A pass compiled after a resize starts with an empty table; the state's tables are still the current ones.
    if (rebuilt || !this.uploaded) { this.kernel.setTable(0, packRemasteredDynamicColorTable(this.state, this.levels)); this.uploaded = true; }
  }
  encode(context: AvsGpuPassContext): void { this.kernel.encode(context); }
  destroy(): void { this.kernel.destroy(); }
}

// ---------------------------------------------------------------- Dynamic Shift (42)

/**
 * The frame's sixteen kernel words: width, height, pixels, mode (0 whole
 * pixels, 1 bilinear), blend, alpha, xPartial, yPartial, shiftX, shiftY,
 * startX, startY, endX, endY, 0, 0. A whole-pixel shift is cut to one frame
 * size, where every source falls outside the frame as it does for any larger
 * shift. A value that is not a number draws nothing, as every comparison in
 * the classic loop is then false; the VM does not store one, so this is a guard.
 */
export function packRemasteredDynamicShift(frame: AvsDynamicShiftFrame, width: number, height: number): number[] {
  const alpha = frame.blend ? Math.max(0, Math.min(255, Math.trunc(frame.alpha) || 0)) : 0, blend = frame.blend ? 1 : 0;
  if (!frame.subpixel) {
    const whole = (value: number, limit: number) => Number.isNaN(value) ? limit : Math.max(-limit, Math.min(limit, value));
    return [width, height, width * height, 0, blend, alpha, 0, 0, whole(frame.shiftX, width), whole(frame.shiftY, height), 0, 0, 0, 0, 0, 0];
  }
  const values = [frame.xPartial, frame.yPartial, frame.shiftX, frame.shiftY, frame.startX, frame.startY, frame.endX, frame.endY];
  if (!values.every(Number.isFinite)) return [width, height, width * height, 1, blend, alpha, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  return [width, height, width * height, 1, blend, alpha, ...values, 0, 0];
}
export const REMASTERED_DYNAMIC_SHIFT_WGSL = /* wgsl */ `
struct Params { width: u32, height: u32, pixels: u32, mode: u32, blend: u32, alpha: u32, xp: u32, yp: u32,
  shiftX: i32, shiftY: i32, startX: i32, startY: i32, endX: i32, endY: i32, pad0: i32, pad1: i32 };
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<uniform> params: Params;
${TABLE_WGSL}${BILINEAR_WGSL}
@compute @workgroup_size(256) fn dynamic_shift_main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= params.pixels) { return; }
  let x = i32(i % params.width); let y = i32(i / params.width);
  var shifted = 0u;
  if (params.mode == 0u) {
    let sx = x - params.shiftX; let sy = y - params.shiftY;
    if (sx >= 0 && sx < i32(params.width) && sy >= 0 && sy < i32(params.height)) { shifted = source[u32(sx) + u32(sy) * params.width]; }
  } else if (x >= params.startX && x < params.endX && y >= params.startY && y < params.endY) {
    shifted = bilinear(u32(x - params.shiftX) + u32(y - params.shiftY) * params.width, params.xp, params.yp);
  }
  if (params.blend == 0u) { destination[i] = shifted; return; }
  let current = source[i]; let a = params.alpha; let b = 255u - a;
  destination[i] = (avs_table(shifted & 255u, a) + avs_table(current & 255u, b))
    | ((avs_table((shifted >> 8u) & 255u, a) + avs_table((current >> 8u) & 255u, b)) << 8u)
    | ((avs_table((shifted >> 16u) & 255u, a) + avs_table((current >> 16u) & 255u, b)) << 16u);
}
`;
/** REMASTERED_DYNAMIC_SHIFT_WGSL on the CPU, from the packed words. */
export function renderRemasteredDynamicShiftCpu(source: Uint32Array, p: readonly number[]): Uint32Array {
  const [width, height, pixels, mode, blend, alpha, xp, yp, shiftX, shiftY, startX, startY, endX, endY] = p as [number, number, number, number, number, number, number, number, number, number, number, number, number, number];
  const out = new Uint32Array(source.length);
  for (let i = 0; i < pixels; i++) {
    const x = i % width, y = Math.trunc(i / width);
    let shifted = 0;
    if (mode === 0) {
      const sx = x - shiftX, sy = y - shiftY;
      if (sx >= 0 && sx < width && sy >= 0 && sy < height) shifted = source[sx + sy * width]!;
    } else if (x >= startX && x < endX && y >= startY && y < endY) {
      shifted = bilinearCpu(source, (x - shiftX) + (y - shiftY) * width, width, xp, yp);
    }
    if (blend === 0) { out[i] = shifted; continue; }
    const current = source[i]!, b = 255 - alpha;
    out[i] = ((remasteredAvsTable(shifted & 255, alpha) + remasteredAvsTable(current & 255, b))
      | ((remasteredAvsTable((shifted >>> 8) & 255, alpha) + remasteredAvsTable((current >>> 8) & 255, b)) << 8)
      | ((remasteredAvsTable((shifted >>> 16) & 255, alpha) + remasteredAvsTable((current >>> 16) & 255, b)) << 16)) >>> 0;
  }
  return out;
}

export class RemasteredDynamicShiftGpuPass implements PackedAvsGpuPass {
  readonly capability = CAPABILITY('remastered-dynamic-shift', 'Classic scripts resolve the shift and alpha on the CPU; the whole-pixel or four-tap table blend runs on the GPU.');
  private readonly kernel: Kernel;
  private active = false;
  constructor(device: GPUDevice, private readonly config: AvsDynamicShiftConfig, private readonly state: AvsDynamicShiftState,
    private readonly width: number, private readonly height: number) {
    this.kernel = new Kernel(device, 'REMASTERED Dynamic Shift', REMASTERED_DYNAMIC_SHIFT_WGSL, 'dynamic_shift_main', 16, 0, width, height);
  }
  /** `audio.beat` is the beat this component sees, after any preceding Custom BPM. */
  update(audio: AvsAudioFrame): void {
    this.state.bind(audio, audio.beat, this.width, this.height);
    const frame = this.state.next(this.config, audio.beat, this.width, this.height);
    this.active = frame !== null;
    if (frame) this.kernel.setParams(packRemasteredDynamicShift(frame, this.width, this.height));
  }
  /** A frame the classic handler leaves alone is copied through. */
  encode(context: AvsGpuPassContext): void { if (this.active) this.kernel.encode(context); else this.kernel.copy(context); }
  destroy(): void { this.kernel.destroy(); }
}

// ---------------------------------------------------------------- Dynamic Distance Modifier (35)

const ROOT_WORDS = 512;
/** The two lookup tables of r_ddm.cpp's integer square root: trunc(sqrt(i) * 16) and trunc(sqrt(i)), i below 256. */
export function remasteredDistanceRootTables(): Int32Array<ArrayBuffer> {
  const tables = new Int32Array(ROOT_WORDS);
  for (let i = 0; i < 256; i++) { tables[i] = Math.trunc(Math.sqrt(i) * 16); tables[256 + i] = Math.trunc(Math.sqrt(i)); }
  return tables;
}
export const REMASTERED_DYNAMIC_DISTANCE_WGSL = /* wgsl */ `
struct Params { width: u32, height: u32, pixels: u32, tableLength: u32, halfWidth: i32, halfHeight: i32, bilinear: u32, blend: u32 };
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<uniform> params: Params;
// Words 0 to 255: trunc(sqrt(i) * 16). 256 to 511: trunc(sqrt(i)). From 512: this frame's scale per radius.
@group(0) @binding(3) var<storage, read> tables: array<i32>;
${TABLE_WGSL}${BILINEAR_WGSL}
fn sq(i: u32) -> u32 { return u32(tables[i]); }
fn avs_isqrt(n: u32) -> u32 {
  if (n >= 0x10000u) {
    if (n >= 0x1000000u) {
      if (n >= 0x10000000u) { if (n >= 0x40000000u) { return sq(n >> 24u) << 8u; } return sq(n >> 22u) << 7u; }
      if (n >= 0x4000000u) { return sq(n >> 20u) << 6u; } return sq(n >> 18u) << 5u;
    }
    if (n >= 0x100000u) { if (n >= 0x400000u) { return sq(n >> 16u) << 4u; } return sq(n >> 14u) << 3u; }
    if (n >= 0x40000u) { return sq(n >> 12u) << 2u; } return sq(n >> 10u) << 1u;
  }
  if (n >= 0x100u) {
    if (n >= 0x1000u) { if (n >= 0x4000u) { return sq(n >> 8u); } return sq(n >> 6u) >> 1u; }
    if (n >= 0x400u) { return sq(n >> 4u) >> 2u; } return sq(n >> 2u) >> 3u;
  }
  return u32(tables[256u + n]);
}
@compute @workgroup_size(256) fn dynamic_distance_main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x; if (i >= params.pixels) { return; }
  let rx = i32(i % params.width) - params.halfWidth; let ry = i32(i / params.width) - params.halfHeight;
  // The classic running sum: rx*rx - rx + ry*ry + 256, never below 256; taken modulo 2^32 as the classic root takes it.
  let radius = bitcast<u32>(rx) * bitcast<u32>(rx) - bitcast<u32>(rx) + bitcast<u32>(ry) * bitcast<u32>(ry) + 256u;
  let scale = tables[512u + min(params.tableLength - 1u, avs_isqrt(radius))];
  // The classic products are taken modulo 2^32 (ToInt32); unsigned arithmetic wraps the same way.
  let scaledX = bitcast<i32>(bitcast<u32>(scale) * bitcast<u32>(rx) + 128u);
  let scaledY = bitcast<i32>(bitcast<u32>(scale) * bitcast<u32>(ry) + 128u);
  var sx = params.halfWidth + (scaledX >> 8u); var sy = params.halfHeight + (scaledY >> 8u);
  var sampled = 0u;
  if (params.bilinear != 0u) {
    sx = clamp(sx, 0, i32(params.width) - 2); sy = clamp(sy, 0, i32(params.height) - 2);
    sampled = bilinear(u32(sx) + u32(sy) * params.width, u32(scaledX & 255), u32(scaledY & 255));
  } else {
    sx = clamp(sx, 0, i32(params.width) - 1); sy = clamp(sy, 0, i32(params.height) - 1);
    sampled = source[u32(sx) + u32(sy) * params.width];
  }
  if (params.blend != 0u) { sampled = (((sampled >> 1u) & 0x007f7f7fu) + ((source[i] >> 1u) & 0x007f7f7fu)) & 0x00ffffffu; }
  destination[i] = sampled;
}
`;
/** REMASTERED_DYNAMIC_DISTANCE_WGSL on the CPU. */
export function renderRemasteredDynamicDistanceCpu(source: Uint32Array, width: number, height: number, distanceTable: Int32Array, bilinear: boolean, blend: boolean): Uint32Array {
  const out = new Uint32Array(source.length), halfWidth = Math.trunc(width / 2), halfHeight = Math.trunc(height / 2);
  const clamp = (value: number, low: number, high: number) => value < low ? low : value > high ? high : value;
  for (let i = 0; i < source.length; i++) {
    const rx = (i % width) - halfWidth, ry = Math.trunc(i / width) - halfHeight;
    const radius = rx * rx - rx + ry * ry + 256;
    const scale = distanceTable[Math.min(distanceTable.length - 1, avsIntegerSquareRoot(radius))]!;
    const scaledX = (Math.imul(scale, rx) + 128) | 0, scaledY = (Math.imul(scale, ry) + 128) | 0;
    let sx = halfWidth + (scaledX >> 8), sy = halfHeight + (scaledY >> 8), sampled: number;
    if (bilinear) {
      sx = clamp(sx, 0, width - 2); sy = clamp(sy, 0, height - 2);
      sampled = bilinearCpu(source, sx + sy * width, width, scaledX & 255, scaledY & 255);
    } else {
      sx = clamp(sx, 0, width - 1); sy = clamp(sy, 0, height - 1);
      sampled = source[sx + sy * width]!;
    }
    if (blend) sampled = (((sampled >>> 1) & 0x007f7f7f) + ((source[i]! >>> 1) & 0x007f7f7f)) & 0x00ffffff;
    out[i] = sampled;
  }
  return out;
}

export class RemasteredDynamicDistanceModifierGpuPass implements PackedAvsGpuPass {
  readonly capability = CAPABILITY('remastered-dynamic-distance-modifier', 'Classic scripts build the per-radius scale table on the CPU; the integer root, scale and four-tap table blend run on the GPU.');
  private readonly kernel: Kernel;
  constructor(device: GPUDevice, config: AvsDynamicDistanceModifierConfig, private readonly state: AvsDynamicDistanceModifierState,
    private readonly width: number, private readonly height: number) {
    const tableLength = avsDynamicDistanceTableLength(width, height);
    this.kernel = new Kernel(device, 'REMASTERED Dynamic Distance Modifier', REMASTERED_DYNAMIC_DISTANCE_WGSL, 'dynamic_distance_main', 8, ROOT_WORDS + tableLength, width, height);
    this.kernel.setParams([width, height, width * height, tableLength, Math.trunc(width / 2), Math.trunc(height / 2), config.subpixel ? 1 : 0, config.blend ? 1 : 0]);
    this.kernel.setTable(0, remasteredDistanceRootTables());
  }
  /** `audio.beat` is the beat this component sees, after any preceding Custom BPM. */
  update(audio: AvsAudioFrame): void {
    this.kernel.setTable(ROOT_WORDS, this.state.next(audio, audio.beat, this.width, this.height) as Int32Array<ArrayBuffer>);
  }
  encode(context: AvsGpuPassContext): void { this.kernel.encode(context); }
  destroy(): void { this.kernel.destroy(); }
}
