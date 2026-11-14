import type { AvsFrameGraphCapability, AvsGpuPassContext, PackedAvsGpuPass } from '../gpu-frame-graph.ts';
import type { AvsAudioFrame } from '../types.ts';
import type { AvsDynamicMovementConfig } from './dynamic-movement.ts';
import { EnhancedDynamicMovementGpuPass, type AvsDynamicMovementGpuMapGenerator, type AvsDynamicMovementSavedSource } from './dynamic-movement-gpu.ts';
import { AVS_F64_WGSL, f64Add, f64Bits, f64Floor, f64Fmod, f64FromU32, f64Lt, f64Mul, f64Neg, type U64 } from './f64-gpu.ts';

/**
 * Grid lane for Dynamic Movement.
 *
 * The CPU runs the classic VM and produces the classic f64 grid, exactly as
 * the full-map lane does. Only that grid crosses to the GPU (96 bytes per
 * node), so a grid that changes every frame costs no full-resolution CPU map
 * and no 16 MB upload at 1920x1080.
 *
 * The GPU interpolates in two steps.
 *
 * 1. Integers. Each node value is also sent as an unsigned 61-bit fixed-point
 *    number (24 integer bits biased by 2^23, 37 fraction bits). The classic
 *    fractions fx and fy are the exact rationals nx/width and ny/height, so
 *    the bilinear sum is one integer divided by width*height, and the shader
 *    computes floor(256 * value) of that exact quotient together with its
 *    remainder. The classic code computes the same expression in f64 and
 *    truncates. The two agree unless the exact value lies within f64 rounding
 *    noise (below 1e-5 of a 1/256 px step) of a step boundary.
 * 2. Doubles, only where it matters. A pixel whose remainder puts it within
 *    about 1/1000 of a step from a boundary is recomputed with the classic
 *    f64 expression itself, operation for operation, in integer software
 *    floats (f64-gpu.ts), including the classic wrap or clamp. Every decision
 *    classic makes by rounding is therefore made the same way: which side of
 *    a 1/256 px step, which pixel under nearest sampling, which edge of the
 *    frame on the wrap span, which alpha level.
 *
 * The result equals the exact full map entry for entry.
 *
 * The sampled image is the current frame or a saved global buffer
 * (config.buffer 1..8); the alpha blend is always against the current frame.
 * No-move mode interpolates the alpha only and blends the saved buffer (black
 * without one) over the current frame.
 *
 * A frame whose grid holds a value outside the representable range (beyond
 * about 2^23 px, or non-zero below 2^-500) is drawn through the exact full
 * map instead. The VM stores 0 for a non-finite result, so a script cannot
 * put NaN or infinity into a node directly.
 */
export const AVS_GRID_DYNAMIC_MOVEMENT_CAPABILITY: AvsFrameGraphCapability = {
  id: 'dynamic-movement-cpu-grid-gpu-rational', backend: 'webgpu', lane: '120', byteExact: true,
  reason: 'CPU preserves EEL/grid state in f64 and uploads the grid; WebGPU interpolates it with exact integer rationals, recomputes boundary pixels with the classic f64 expression in integer software floats, and performs packed-u32 sampling and alpha blend.',
};

/** u32 words per node: fixed-point x, y, alpha (low, high each), then the f64 bits of x, y, alpha (low, high each). */
export const AVS_DM_GRID_NODE_WORDS = 12;
const FRACTION_SCALE = 2 ** 37;
const BIAS = 2 ** 23;
/** Largest coordinate magnitude in px. */
export const AVS_DM_GRID_COORDINATE_LIMIT = BIAS - 4096;
/** Smallest non-zero magnitude: keeps every intermediate of the f64 expression a normal number. */
export const AVS_DM_GRID_MINIMUM_MAGNITUDE = 2 ** -500;
const TWO32 = 2 ** 32;
/** Interpolation weights are limited to 12 bits so every limb product stays below 2^32. */
export const AVS_DM_GRID_MAX_DIMENSION = 4096;

export function assessGridDynamicMovement(config: AvsDynamicMovementConfig): { eligible: boolean; reason?: string } {
  if (!Number.isInteger(config.buffer) || config.buffer < 0 || config.buffer > 8) return { eligible: false, reason: 'grid Dynamic Movement source buffer is outside 0..8' };
  return { eligible: true };
}

/**
 * Convert the f64 grid to the shader's nodes: fixed point for the integer
 * step and the raw doubles for the f64 step. Every fixed-point step is exact
 * in f64 except dropping fraction bits below 2^-37. Returns false, leaving
 * `out` unspecified, when a coordinate or alpha cannot be represented.
 * `alphaOnly` (no-move mode) ignores the coordinates and packs them as zero.
 */
export function packAvsDynamicMovementGridNodes(x: Float64Array, y: Float64Array, alpha: Float64Array, out: Uint32Array, alphaOnly = false): boolean {
  if (out.length < x.length * AVS_DM_GRID_NODE_WORDS) throw new RangeError('Dynamic Movement grid node storage is too small');
  const limit = AVS_DM_GRID_COORDINATE_LIMIT, tiny = AVS_DM_GRID_MINIMUM_MAGNITUDE;
  const raw = new Float64Array(3), words = new Uint32Array(raw.buffer);
  for (let node = 0, word = 0; node < x.length; node++, word += AVS_DM_GRID_NODE_WORDS) {
    const vx = alphaOnly ? 0 : x[node]!, vy = alphaOnly ? 0 : y[node]!;
    const a = alpha[node]!;
    // The classic grid clamps alpha to [0, 1]; the comparisons also refuse NaN.
    if (!(vx >= -limit && vx <= limit && vy >= -limit && vy <= limit && a >= 0 && a <= 1)) return false;
    if ((vx !== 0 && Math.abs(vx) < tiny) || (vy !== 0 && Math.abs(vy) < tiny) || (a !== 0 && a < tiny)) return false;
    fixed(vx, out, word); fixed(vy, out, word + 2);
    // floor(256 * a * 255 / 256) is the classic trunc(a * 255) up to rounding, which the f64 step settles.
    fixed(a * 255 / 256, out, word + 4);
    raw[0] = vx; raw[1] = vy; raw[2] = a;
    out.set(words, word + 6);
  }
  return true;
}
/** floor((value + 2^23) * 2^37) as (low, high) words. Works on the magnitude so each step is exact. */
function fixed(value: number, out: Uint32Array, word: number): void {
  const magnitude = Math.abs(value), integer = Math.floor(magnitude);
  const scaled = (magnitude - integer) * FRACTION_SCALE;
  let whole = BIAS + integer, fraction = Math.floor(scaled);
  if (value < 0) {
    const up = Math.ceil(scaled);
    whole = BIAS - integer; fraction = 0;
    if (up > 0) { whole--; fraction = FRACTION_SCALE - up; }
  }
  const high = Math.floor(fraction / TWO32);
  out[word] = fraction - high * TWO32;
  out[word + 1] = whole * 32 + high;
}

/**
 * The classic per-axis interpolation fractions as f64 bits: for each x the
 * fraction fx (2 words), then for each y the fraction fy and 1 - fy (4
 * words). Same expressions as the classic handler's prepareInterpolationAxis.
 */
export function buildAvsDynamicMovementGridAxes(columns: number, rows: number, width: number, height: number): Uint32Array<ArrayBuffer> {
  const values = new Float64Array(width + height * 2);
  for (let x = 0; x < width; x++) { const c = x * (columns - 1) / width; values[x] = c - Math.min(columns - 2, Math.trunc(c)); }
  for (let y = 0; y < height; y++) {
    const c = y * (rows - 1) / height, fy = c - Math.min(rows - 2, Math.trunc(c));
    values[width + y * 2] = fy; values[width + y * 2 + 1] = 1 - fy;
  }
  return new Uint32Array(values.buffer);
}

/**
 * CPU mirror of `grid_k` in the shader, operation for operation, on u32
 * values. Returns floor(256 * interpolated value) biased by 2^31, and sets
 * near[0] to 1 when the value is close enough to a 1/256 boundary for f64
 * rounding to decide. Throws if any intermediate would not fit a u32, which
 * the shader cannot detect.
 */
export function avsDynamicMovementGridK(nodes: Uint32Array, columns: number, width: number, height: number,
  topLeft: number, channel: number, wx1: number, wy1: number, near?: Uint8Array): number {
  const wx0 = width - wx1, wy0 = height - wy1;
  const a = topLeft * AVS_DM_GRID_NODE_WORDS + channel * 2, b = a + AVS_DM_GRID_NODE_WORDS;
  const c = a + columns * AVS_DM_GRID_NODE_WORDS, d = c + AVS_DM_GRID_NODE_WORDS;
  const n = LIMBS; // n[0..5] are rewritten below; n[6] stays 0
  let carryTop = 0, carryBottom = 0, carry = 0;
  for (let i = 0; i < 5; i++) {
    let top = carryTop, bottom = carryBottom;
    if (i < 4) {
      top = u32(limb(nodes[a]!, nodes[a + 1]!, i) * wx0 + limb(nodes[b]!, nodes[b + 1]!, i) * wx1 + carryTop);
      bottom = u32(limb(nodes[c]!, nodes[c + 1]!, i) * wx0 + limb(nodes[d]!, nodes[d + 1]!, i) * wx1 + carryBottom);
    }
    carryTop = top >>> 16; carryBottom = bottom >>> 16;
    const sum = u32((top & 0xffff) * wy0 + (bottom & 0xffff) * wy1 + carry);
    n[i] = sum & 0xffff; carry = sum >>> 16;
  }
  n[5] = carry;
  const divisor = width * height;
  let remainder = 0, k = 0;
  for (let j = 5; j >= 0; j--) {
    const start = 10 * j + 29, index = start >>> 4;
    const chunk = (((n[index]! | (n[index + 1]! << 16)) >>> 0) >>> (start & 15)) & 1023;
    const t = u32(remainder * 1024 + chunk);
    k = u32(k * 1024 + Math.floor(t / divisor)); remainder = t % divisor;
  }
  if (near) { const margin = (divisor >>> 10) + 2; near[0] = remainder < margin || remainder + margin >= divisor ? 1 : 0; }
  return k;
}
const LIMBS = [0, 0, 0, 0, 0, 0, 0];
function limb(low: number, high: number, index: number): number {
  return index === 0 ? low & 0xffff : index === 1 ? low >>> 16 : index === 2 ? high & 0xffff : high >>> 16;
}
function u32(value: number): number {
  if (!(value >= 0 && value < TWO32)) throw new RangeError('Dynamic Movement grid arithmetic left the u32 range');
  return value;
}

const F64_ZERO: U64 = { x: 0, y: 0 }, F64_ONE = f64Bits(1), F64_255 = f64Bits(255);
function word2(words: Uint32Array, index: number): U64 { return { x: words[index]!, y: words[index + 1]! }; }
/** CPU mirror of the shader's `classic_value`: the classic f64 interpolation of one channel at one pixel. */
function classicValue(nodes: Uint32Array, axes: Uint32Array, columns: number, width: number, topLeft: number, channel: number, x: number, y: number): U64 {
  const a = topLeft * AVS_DM_GRID_NODE_WORDS + 6 + channel * 2, c = a + columns * AVS_DM_GRID_NODE_WORDS;
  const tl = word2(nodes, a), tr = word2(nodes, a + AVS_DM_GRID_NODE_WORDS), bl = word2(nodes, c), br = word2(nodes, c + AVS_DM_GRID_NODE_WORDS);
  const fx = word2(axes, x * 2), fy = word2(axes, width * 2 + y * 4), iy = word2(axes, width * 2 + y * 4 + 2);
  const top = f64Add(tl, f64Mul(f64Add(tr, f64Neg(tl)), fx));
  const bottom = f64Add(bl, f64Mul(f64Add(br, f64Neg(bl)), fx));
  return f64Add(f64Mul(top, iy), f64Mul(bottom, fy));
}
/** CPU mirror of the shader's `classic_coordinate`: floor(256 * the classic wrapped or clamped coordinate). */
function classicCoordinate(value: U64, wrap: boolean, span: number, maximum: number): number {
  let v = value;
  if (wrap) {
    const spanValue = f64FromU32(span);
    if (f64Lt(v, F64_ZERO) || !f64Lt(v, spanValue)) v = f64Fmod(v, span);
    v = f64Add(v, spanValue);
    if (!f64Lt(v, spanValue)) {
      v = f64Add(v, f64Neg(spanValue));
      if (!f64Lt(v, spanValue)) v = f64Add(v, f64Neg(spanValue));
    }
  } else {
    const maximumValue = f64FromU32(maximum);
    if (f64Lt(v, F64_ZERO)) v = F64_ZERO;
    else if (f64Lt(maximumValue, v)) v = maximumValue;
  }
  return f64Floor(v, 8);
}
/** CPU mirror of the shader's `classic_alpha`: trunc(clamp(alpha, 0, 1) * 255). */
function classicAlpha(value: U64): number {
  let v = value;
  if (f64Lt(v, F64_ZERO)) v = F64_ZERO;
  else if (f64Lt(F64_ONE, v)) v = F64_ONE;
  return f64Floor(f64Mul(v, F64_255), 0);
}

/**
 * CPU mirror of the shader's per-pixel map entry, in the full map's packed
 * format (offset, fx | fy << 8 | alpha << 16). In no-move mode the entry is
 * the pixel itself and its alpha, as in the exact map. `forceExact` takes the
 * f64 step at every pixel (the shader's diagnostic switch); the result must
 * not depend on it.
 */
export function buildAvsDynamicMovementGridMapCpu(nodes: Uint32Array, axes: Uint32Array,
  config: Pick<AvsDynamicMovementConfig, 'bilinear' | 'wrap' | 'blend'> & { readonly noMove?: boolean },
  columns: number, rows: number, width: number, height: number, out = new Uint32Array(width * height * 2), forceExact = false,
  counters?: { exact: number }): Uint32Array {
  const inset = config.bilinear ? 2 : 1;
  const maxX = Math.max(0, width - inset), maxY = Math.max(0, height - inset);
  const spanX = Math.max(1, maxX), spanY = Math.max(1, maxY);
  const near = new Uint8Array(1);
  let index = 0;
  for (let y = 0; y < height; y++) {
    const cy = y * (rows - 1), cellY = Math.min(rows - 2, Math.floor(cy / height)), wy1 = cy - cellY * height;
    for (let x = 0; x < width; x++, index += 2) {
      const cx = x * (columns - 1), cellX = Math.min(columns - 2, Math.floor(cx / width)), wx1 = cx - cellX * width;
      const topLeft = cellX + cellY * columns;
      let alpha = 0;
      if (config.blend || config.noMove) {
        alpha = Math.min(Math.max((avsDynamicMovementGridK(nodes, columns, width, height, topLeft, 2, wx1, wy1, near) ^ 0x80000000) | 0, 0), 255);
        if (near[0] || forceExact) { alpha = classicAlpha(classicValue(nodes, axes, columns, width, topLeft, 2, x, y)); if (counters) counters.exact++; }
      }
      if (config.noMove) { out[index] = index >>> 1; out[index + 1] = alpha << 16; continue; }
      let kx = (avsDynamicMovementGridK(nodes, columns, width, height, topLeft, 0, wx1, wy1, near) ^ 0x80000000) | 0;
      if (near[0] || forceExact) { kx = classicCoordinate(classicValue(nodes, axes, columns, width, topLeft, 0, x, y), config.wrap, spanX, maxX); if (counters) counters.exact++; }
      else if (config.wrap) kx = ((kx % (spanX * 256)) + spanX * 256) % (spanX * 256);
      else kx = Math.min(Math.max(kx, 0), maxX * 256);
      let ky = (avsDynamicMovementGridK(nodes, columns, width, height, topLeft, 1, wx1, wy1, near) ^ 0x80000000) | 0;
      if (near[0] || forceExact) { ky = classicCoordinate(classicValue(nodes, axes, columns, width, topLeft, 1, x, y), config.wrap, spanY, maxY); if (counters) counters.exact++; }
      else if (config.wrap) ky = ((ky % (spanY * 256)) + spanY * 256) % (spanY * 256);
      else ky = Math.min(Math.max(ky, 0), maxY * 256);
      out[index] = (kx >> 8) + (ky >> 8) * width;
      out[index + 1] = (config.bilinear ? (kx & 255) | ((ky & 255) << 8) : 0) | (alpha << 16);
    }
  }
  return out;
}

/**
 * Grid sampler. `saved` samples a saved global buffer and blends against the
 * current frame; `noMove` interpolates the alpha only and blends the saved
 * buffer (black without one) over the current frame.
 */
export function buildAvsGridDynamicMovementWgsl(saved: boolean, noMove: boolean): string {
  const sample = saved ? 'saved_source' : 'source';
  const cell = `let i = id.x; if (i >= params.pixels) { return; }
  let x = i % params.width; let y = i / params.width;
  let cx = x * (params.columns - 1u); let cell_x = min(params.columns - 2u, cx / params.width); let wx1 = cx - cell_x * params.width;
  let cy = y * (params.rows - 1u); let cell_y = min(params.rows - 2u, cy / params.height); let wy1 = cy - cell_y * params.height;
  let top_left = cell_x + cell_y * params.columns;
  let exact = params.force_exact != 0u;`;
  const alpha = `let ga = grid_k(top_left, 2u, wx1, wy1);
    var ka = u32(clamp(bitcast<i32>(ga.x ^ 0x80000000u), 0, 255));
    if (ga.y != 0u || exact) { ka = classic_alpha(classic_value(top_left, 2u, x, y)); }`;
  const main = noMove ? `@compute @workgroup_size(256) fn dynamic_movement_grid_main(@builtin(global_invocation_id) id: vec3u) {
  ${cell}
  ${alpha}
  destination[i] = blend_avs(${saved ? 'saved_source[i]' : '0u'}, source[i], ka);
}` : `@compute @workgroup_size(256) fn dynamic_movement_grid_main(@builtin(global_invocation_id) id: vec3u) {
  ${cell}
  let inset = select(1, 2, params.bilinear != 0u);
  let max_x = max(0, i32(params.width) - inset); let max_y = max(0, i32(params.height) - inset);
  let span_x = max(1, max_x); let span_y = max(1, max_y);
  let gx = grid_k(top_left, 0u, wx1, wy1); let gy = grid_k(top_left, 1u, wx1, wy1);
  var kx = bitcast<i32>(gx.x ^ 0x80000000u); var ky = bitcast<i32>(gy.x ^ 0x80000000u);
  if (gx.y != 0u || exact) { kx = i32(classic_coordinate(classic_value(top_left, 0u, x, y), u32(span_x), u32(max_x))); }
  else if (params.wrap != 0u) { kx = ((kx % (span_x * 256)) + span_x * 256) % (span_x * 256); }
  else { kx = clamp(kx, 0, max_x * 256); }
  if (gy.y != 0u || exact) { ky = i32(classic_coordinate(classic_value(top_left, 1u, x, y), u32(span_y), u32(max_y))); }
  else if (params.wrap != 0u) { ky = ((ky % (span_y * 256)) + span_y * 256) % (span_y * 256); }
  else { ky = clamp(ky, 0, max_y * 256); }
  let offset = u32(kx >> 8u) + u32(ky >> 8u) * params.width;
  var sampled = ${sample}[offset];
  if (params.bilinear != 0u) { sampled = sample4(offset, u32(kx) & 255u, u32(ky) & 255u); }
  if (params.blend != 0u) {
    ${alpha}
    sampled = blend_avs(sampled, source[i], ka);
  }
  destination[i] = sampled;
}`;
  return /* wgsl */ `
struct Params { width: u32, height: u32, pixels: u32, columns: u32, rows: u32, bilinear: u32, blend: u32, wrap: u32, force_exact: u32, _p0: u32, _p1: u32, _p2: u32 };
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> destination: array<u32>;
@group(0) @binding(2) var<storage, read> nodes: array<u32>;
@group(0) @binding(3) var<uniform> params: Params;
@group(0) @binding(4) var<storage, read> axes: array<u32>;
${saved ? '@group(0) @binding(5) var<storage, read> saved_source: array<u32>;' : ''}
${AVS_F64_WGSL}
fn avs_table(a:u32,b:u32)->u32 { var r=(a*b)/255u; let c=(a==147u&&(b==85u||b==170u))||(a==155u&&(b==51u||b==102u||b==153u||b==204u))||(a==171u&&(b==85u||b==170u))||(a==187u&&(b==75u||b==150u||b==165u))||(a==195u&&b==153u); if(c){r-=1u;} return r; }
fn blend_avs(a:u32,b:u32,alpha:u32)->u32 { let inv=255u-alpha; let lo=avs_table(a&255u,alpha)+avs_table(b&255u,inv); let mi=avs_table((a>>8u)&255u,alpha)+avs_table((b>>8u)&255u,inv); let hi=avs_table((a>>16u)&255u,alpha)+avs_table((b>>16u)&255u,inv); return lo|(mi<<8u)|(hi<<16u); }
${noMove ? '' : `fn sample4(offset:u32,fx:u32,fy:u32)->u32 { let ix=255u-fx; let iy=255u-fy; let w=array<u32,4>(avs_table(ix,iy),avs_table(fx,iy),avs_table(ix,fy),avs_table(fx,fy)); let p=array<u32,4>(${sample}[offset],${sample}[offset+1u],${sample}[offset+params.width],${sample}[offset+params.width+1u]); var lo=0u;var mi=0u;var hi=0u;for(var i=0u;i<4u;i++){lo+=avs_table(p[i]&255u,w[i]);mi+=avs_table((p[i]>>8u)&255u,w[i]);hi+=avs_table((p[i]>>16u)&255u,w[i]);}return (lo&255u)|((mi&255u)<<8u)|((hi&255u)<<16u); }`}
// 16-bit limb of the 64-bit node value (low, high).
fn limb(low: u32, high: u32, index: u32) -> u32 {
  if (index == 0u) { return low & 0xffffu; }
  if (index == 1u) { return low >> 16u; }
  if (index == 2u) { return high & 0xffffu; }
  return high >> 16u;
}
// x: floor(256 * bilinear value) biased by 2^31. y: 1 when the value is close
// enough to a 1/256 boundary for f64 rounding to decide the classic result.
// Node values are 61-bit fixed point with 37 fraction bits; weights are below
// 2^12 and sum to width and height, so every partial sum fits a u32 and the
// numerator fits 96 bits.
fn grid_k(top_left: u32, channel: u32, wx1: u32, wy1: u32) -> vec2u {
  let wx0 = params.width - wx1; let wy0 = params.height - wy1;
  let a = top_left * 12u + channel * 2u; let b = a + 12u;
  let c = a + params.columns * 12u; let d = c + 12u;
  let al = nodes[a]; let ah = nodes[a + 1u]; let bl = nodes[b]; let bh = nodes[b + 1u];
  let cl = nodes[c]; let ch = nodes[c + 1u]; let dl = nodes[d]; let dh = nodes[d + 1u];
  var n: array<u32, 7>;
  var carry_top = 0u; var carry_bottom = 0u; var carry = 0u;
  for (var i = 0u; i < 5u; i++) {
    var top = carry_top; var bottom = carry_bottom;
    if (i < 4u) {
      top = limb(al, ah, i) * wx0 + limb(bl, bh, i) * wx1 + carry_top;
      bottom = limb(cl, ch, i) * wx0 + limb(dl, dh, i) * wx1 + carry_bottom;
    }
    carry_top = top >> 16u; carry_bottom = bottom >> 16u;
    let sum = (top & 0xffffu) * wy0 + (bottom & 0xffffu) * wy1 + carry;
    n[i] = sum & 0xffffu; carry = sum >> 16u;
  }
  n[5] = carry; n[6] = 0u;
  let divisor = params.width * params.height;
  var remainder = 0u; var k = 0u;
  for (var step = 0u; step < 6u; step++) {
    let start = 10u * (5u - step) + 29u; let index = start >> 4u;
    let chunk = ((n[index] | (n[index + 1u] << 16u)) >> (start & 15u)) & 1023u;
    let t = remainder * 1024u + chunk;
    k = k * 1024u + t / divisor; remainder = t % divisor;
  }
  let margin = (divisor >> 10u) + 2u;
  return vec2u(k, select(0u, 1u, remainder < margin || remainder + margin >= divisor));
}
// The classic f64 interpolation of one channel at one pixel, in the classic operand order.
fn classic_value(top_left: u32, channel: u32, x: u32, y: u32) -> vec2u {
  let a = top_left * 12u + 6u + channel * 2u; let c = a + params.columns * 12u;
  let tl = vec2u(nodes[a], nodes[a + 1u]); let tr = vec2u(nodes[a + 12u], nodes[a + 13u]);
  let bl = vec2u(nodes[c], nodes[c + 1u]); let br = vec2u(nodes[c + 12u], nodes[c + 13u]);
  let fx = vec2u(axes[x * 2u], axes[x * 2u + 1u]);
  let row = params.width * 2u + y * 4u;
  let fy = vec2u(axes[row], axes[row + 1u]); let iy = vec2u(axes[row + 2u], axes[row + 3u]);
  let top = f64_add(tl, f64_mul(f64_add(tr, f64_neg(tl)), fx));
  let bottom = f64_add(bl, f64_mul(f64_add(br, f64_neg(bl)), fx));
  return f64_add(f64_mul(top, iy), f64_mul(bottom, fy));
}
${noMove ? '' : `// floor(256 * the classic wrapped or clamped coordinate).
fn classic_coordinate(value: vec2u, span: u32, maximum: u32) -> u32 {
  var v = value;
  let zero = vec2u(0u, 0u);
  if (params.wrap != 0u) {
    let span_value = f64_from_u32(span);
    if (f64_lt(v, zero) || !f64_lt(v, span_value)) { v = f64_fmod(v, span); }
    v = f64_add(v, span_value);
    if (!f64_lt(v, span_value)) {
      v = f64_add(v, f64_neg(span_value));
      if (!f64_lt(v, span_value)) { v = f64_add(v, f64_neg(span_value)); }
    }
  } else {
    let maximum_value = f64_from_u32(maximum);
    if (f64_lt(v, zero)) { v = zero; }
    else if (f64_lt(maximum_value, v)) { v = maximum_value; }
  }
  return f64_floor(v, 8u);
}`}
// trunc(clamp(alpha, 0, 1) * 255).
fn classic_alpha(value: vec2u) -> u32 {
  var v = value;
  let one = vec2u(0u, 0x3ff00000u);
  if (f64_lt(v, vec2u(0u, 0u))) { v = vec2u(0u, 0u); }
  else if (f64_lt(one, v)) { v = one; }
  return f64_floor(f64_mul(v, vec2u(0u, 0x406fe000u)), 0u);
}
${main}
`;
}
export const AVS_GRID_DYNAMIC_MOVEMENT_WGSL = buildAvsGridDynamicMovementWgsl(false, false);

export class GridDynamicMovementGpuPass implements PackedAvsGpuPass {
  readonly capability = AVS_GRID_DYNAMIC_MOVEMENT_CAPABILITY;
  private readonly pipeline: GPUComputePipeline;
  private readonly nodes: GPUBuffer;
  private readonly axes: GPUBuffer;
  private readonly params: GPUBuffer;
  private readonly packedNodes: Uint32Array<ArrayBuffer>;
  private readonly packedParams: Uint32Array<ArrayBuffer>;
  private readonly groups = new WeakMap<GPUBuffer, WeakMap<GPUBuffer, GPUBindGroup>>();
  /** Created on the first frame the grid cannot be drawn by the shader; most presets never need it. */
  private exactMap: EnhancedDynamicMovementGpuPass | null = null;
  private useExactMap = false;
  private destroyed = false;
  private readonly noMove: boolean;
  /** True for a frame whose saved source did not exist at update: classic leaves the frame and the VM untouched. */
  private skipped = false;
  /** Frames drawn through the exact full map since construction (diagnostic). */
  exactMapFrames = 0;

  constructor(private readonly device: GPUDevice, readonly generator: AvsDynamicMovementGpuMapGenerator,
    private readonly width: number, private readonly height: number, private readonly saved?: AvsDynamicMovementSavedSource) {
    const gate = assessGridDynamicMovement(generator.config);
    if (!gate.eligible) throw new Error(gate.reason);
    if ((generator.config.buffer !== 0) !== (saved !== undefined)) throw new Error('Dynamic Movement saved source must be supplied exactly when the component reads a saved buffer');
    this.noMove = generator.config.noMove;
    if (width < 2 || height < 2 || width * height >= 0x00400000) throw new RangeError('Grid Dynamic Movement dimensions unsupported');
    this.pipeline = device.createComputePipeline({ label: 'AVS grid Dynamic Movement', layout: 'auto',
      compute: { module: device.createShaderModule({ label: 'AVS grid Dynamic Movement', code: buildAvsGridDynamicMovementWgsl(saved !== undefined, this.noMove) }), entryPoint: 'dynamic_movement_grid_main' } });
    this.packedNodes = new Uint32Array(generator.columns * generator.rows * AVS_DM_GRID_NODE_WORDS);
    this.nodes = device.createBuffer({ label: 'AVS grid Dynamic Movement nodes', size: this.packedNodes.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.params = device.createBuffer({ label: 'AVS grid Dynamic Movement params', size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    // The interpolation fractions depend only on the grid and frame size.
    const axes = buildAvsDynamicMovementGridAxes(generator.columns, generator.rows, width, height);
    this.axes = device.createBuffer({ label: 'AVS grid Dynamic Movement axes', size: axes.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(this.axes, 0, axes);
    const config = generator.config;
    this.packedParams = new Uint32Array([width, height, width * height, generator.columns, generator.rows,
      config.bilinear ? 1 : 0, config.blend ? 1 : 0, config.wrap ? 1 : 0, 0, 0, 0, 0]);
    device.queue.writeBuffer(this.params, 0, this.packedParams);
  }

  /** Diagnostic: take the f64 step at every pixel. The picture must not change. */
  setForceExact(force: boolean): void {
    this.packedParams[8] = force ? 1 : 0;
    this.device.queue.writeBuffer(this.params, 0, this.packedParams);
  }

  /** Advances the classic VM once, then uploads either the grid or, for a grid the shader cannot draw, the exact map. */
  update(audio: AvsAudioFrame): void {
    if (this.destroyed) throw new Error('AVS grid Dynamic Movement pass is destroyed');
    const generator = this.generator;
    this.skipped = this.saved !== undefined && !this.saved.exists();
    if (this.skipped) return;
    generator.evaluateGrid(audio, this.width, this.height);
    const drawable = this.width <= AVS_DM_GRID_MAX_DIMENSION && this.height <= AVS_DM_GRID_MAX_DIMENSION
      && packAvsDynamicMovementGridNodes(generator.nodeX, generator.nodeY, generator.nodeAlpha, this.packedNodes, this.noMove);
    this.useExactMap = !drawable;
    if (!drawable) {
      this.exactMap ??= new EnhancedDynamicMovementGpuPass(this.device, generator, this.width, this.height, this.saved);
      this.exactMap.upload(generator.packEvaluatedGrid(this.width, this.height));
      this.exactMapFrames++;
      return;
    }
    this.device.queue.writeBuffer(this.nodes, 0, this.packedNodes);
  }

  encode(context: AvsGpuPassContext): void {
    if (this.destroyed) throw new Error('AVS grid Dynamic Movement pass is destroyed');
    if (this.skipped) { context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, this.width * this.height * 4); return; }
    if (this.useExactMap) { this.exactMap!.encode(context); return; }
    let targets = this.groups.get(context.source);
    if (!targets) { targets = new WeakMap(); this.groups.set(context.source, targets); }
    let group = targets.get(context.target);
    if (!group) {
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { buffer: context.source } }, { binding: 1, resource: { buffer: context.target } },
        { binding: 2, resource: { buffer: this.nodes } }, { binding: 3, resource: { buffer: this.params } },
        { binding: 4, resource: { buffer: this.axes } },
      ];
      if (this.saved) {
        const buffer = this.saved.resource();
        if (!buffer) throw new Error('Dynamic Movement saved source is absent at encode');
        entries.push({ binding: 5, resource: { buffer } });
      }
      group = context.device.createBindGroup({ label: 'AVS grid Dynamic Movement bindings', layout: this.pipeline.getBindGroupLayout(0), entries });
      targets.set(context.target, group);
    }
    const pass = context.encoder.beginComputePass({ label: 'AVS grid Dynamic Movement' });
    pass.setPipeline(this.pipeline); pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(context.width * context.height / 256)); pass.end();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true; this.nodes.destroy(); this.axes.destroy(); this.params.destroy(); this.exactMap?.destroy();
  }
}
