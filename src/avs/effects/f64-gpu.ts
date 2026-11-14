/**
 * IEEE-754 binary64 arithmetic on u32 pairs, for shaders that must reproduce
 * a classic f64 expression bit for bit. WGSL has no f64, and f32 results are
 * not guaranteed to be the same on every driver, so the operations here are
 * integer only: round-to-nearest-even add and multiply, comparison, an exact
 * remainder by a small integer and floor to fixed point.
 *
 * A value is a vec2u: x = low word, y = high word of the double's bits.
 *
 * Preconditions, which the caller's CPU gate must guarantee:
 * - every operand and every result is zero or a normal number (no subnormal,
 *   infinity or NaN), and exponents stay inside the normal range;
 * - f64_fmod and f64_floor take magnitudes below 2^24.
 *
 * The TypeScript functions below are the same operations, step for step, on
 * JS numbers holding u32 values. tools/remastered-f64-check.ts compares them
 * with native doubles; the hardware checks compare the WGSL with them.
 */
export const AVS_F64_WGSL = /* wgsl */ `
fn u64_add(a: vec2u, b: vec2u) -> vec2u { let lo = a.x + b.x; return vec2u(lo, a.y + b.y + select(0u, 1u, lo < a.x)); }
fn u64_sub(a: vec2u, b: vec2u) -> vec2u { return vec2u(a.x - b.x, a.y - b.y - select(0u, 1u, a.x < b.x)); }
fn u64_lt(a: vec2u, b: vec2u) -> bool { return a.y < b.y || (a.y == b.y && a.x < b.x); }
// Shift amounts are kept below 32 per word: WGSL leaves larger shifts undefined.
fn u64_shl(a: vec2u, n: u32) -> vec2u {
  if (n == 0u) { return a; }
  if (n >= 64u) { return vec2u(0u, 0u); }
  if (n >= 32u) { return vec2u(0u, a.x << (n - 32u)); }
  return vec2u(a.x << n, (a.y << n) | (a.x >> (32u - n)));
}
fn u64_shr(a: vec2u, n: u32) -> vec2u {
  if (n == 0u) { return a; }
  if (n >= 64u) { return vec2u(0u, 0u); }
  if (n >= 32u) { return vec2u(a.y >> (n - 32u), 0u); }
  return vec2u((a.x >> n) | (a.y << (32u - n)), a.y >> n);
}
// Right shift that ORs every bit shifted out into bit 0 (sticky).
fn u64_shr_sticky(a: vec2u, n: u32) -> vec2u {
  if (n == 0u) { return a; }
  if (n >= 64u) { return vec2u(select(0u, 1u, a.x != 0u || a.y != 0u), 0u); }
  let kept = u64_shr(a, n);
  let back = u64_shl(kept, n);
  return vec2u(kept.x | select(0u, 1u, back.x != a.x || back.y != a.y), kept.y);
}
fn u64_clz(a: vec2u) -> u32 { if (a.y != 0u) { return countLeadingZeros(a.y); } return 32u + countLeadingZeros(a.x); }
fn f64_is_zero(a: vec2u) -> bool { return a.x == 0u && (a.y & 0x7fffffffu) == 0u; }
fn f64_neg(a: vec2u) -> vec2u { return vec2u(a.x, a.y ^ 0x80000000u); }
fn f64_add(a: vec2u, b: vec2u) -> vec2u {
  let az = f64_is_zero(a); let bz = f64_is_zero(b);
  if (az && bz) { return vec2u(0u, a.y & b.y & 0x80000000u); }
  if (az) { return b; }
  if (bz) { return a; }
  var x = a; var y = b;
  if (u64_lt(vec2u(a.x, a.y & 0x7fffffffu), vec2u(b.x, b.y & 0x7fffffffu))) { x = b; y = a; }
  let sign = x.y & 0x80000000u;
  var e = (x.y >> 20u) & 0x7ffu;
  let ey = (y.y >> 20u) & 0x7ffu;
  // 53-bit significands with three guard bits: the leading bit is bit 55.
  let mx = u64_shl(vec2u(x.x, (x.y & 0xfffffu) | 0x100000u), 3u);
  let my = u64_shr_sticky(u64_shl(vec2u(y.x, (y.y & 0xfffffu) | 0x100000u), 3u), e - ey);
  var m: vec2u;
  if (((x.y ^ y.y) & 0x80000000u) == 0u) {
    m = u64_add(mx, my);
    if ((m.y & 0x01000000u) != 0u) { m = u64_shr_sticky(m, 1u); e += 1u; }
  } else {
    m = u64_sub(mx, my);
    if (m.x == 0u && m.y == 0u) { return vec2u(0u, 0u); }
    let shift = u64_clz(m) - 8u;
    m = u64_shl(m, shift); e -= shift;
  }
  let low = m.x & 7u;
  m = u64_shr(m, 3u);
  if (low > 4u || (low == 4u && (m.x & 1u) == 1u)) {
    m = u64_add(m, vec2u(1u, 0u));
    if ((m.y & 0x00200000u) != 0u) { m = u64_shr(m, 1u); e += 1u; }
  }
  return vec2u(m.x, sign | (e << 20u) | (m.y & 0xfffffu));
}
fn f64_mul(a: vec2u, b: vec2u) -> vec2u {
  let sign = (a.y ^ b.y) & 0x80000000u;
  if (f64_is_zero(a) || f64_is_zero(b)) { return vec2u(0u, sign); }
  var e = ((a.y >> 20u) & 0x7ffu) + ((b.y >> 20u) & 0x7ffu);
  let ah = (a.y & 0xfffffu) | 0x100000u; let bh = (b.y & 0xfffffu) | 0x100000u;
  let al = array<u32, 4>(a.x & 0xffffu, a.x >> 16u, ah & 0xffffu, ah >> 16u);
  let bl = array<u32, 4>(b.x & 0xffffu, b.x >> 16u, bh & 0xffffu, bh >> 16u);
  var r: array<u32, 8>;
  for (var i = 0u; i < 4u; i++) {
    var carry = 0u;
    for (var j = 0u; j < 4u; j++) {
      let t = al[i] * bl[j] + r[i + j] + carry;
      r[i + j] = t & 0xffffu; carry = t >> 16u;
    }
    r[i + 4u] = carry;
  }
  let w0 = r[0] | (r[1] << 16u); let w1 = r[2] | (r[3] << 16u); let w2 = r[4] | (r[5] << 16u); let w3 = r[6] | (r[7] << 16u);
  // The 106-bit product has its leading bit at 104 or 105.
  var s = 52u;
  if ((w3 & 0x200u) != 0u) { s = 53u; }
  e = e + (s - 52u) - 1023u;
  let sl = s - 32u; let sr = 64u - s;
  var m = vec2u((w1 >> sl) | (w2 << sr), (w2 >> sl) | (w3 << sr));
  let round = (w1 >> (sl - 1u)) & 1u;
  let sticky = w0 != 0u || (w1 & ((1u << (sl - 1u)) - 1u)) != 0u;
  if (round == 1u && (sticky || (m.x & 1u) == 1u)) {
    m = u64_add(m, vec2u(1u, 0u));
    if ((m.y & 0x00200000u) != 0u) { m = u64_shr(m, 1u); e += 1u; }
  }
  return vec2u(m.x, sign | (e << 20u) | (m.y & 0xfffffu));
}
fn f64_lt(a: vec2u, b: vec2u) -> bool {
  let az = f64_is_zero(a); let bz = f64_is_zero(b);
  if (az && bz) { return false; }
  let an = !az && (a.y & 0x80000000u) != 0u; let bn = !bz && (b.y & 0x80000000u) != 0u;
  if (an != bn) { return an; }
  let am = vec2u(a.x, a.y & 0x7fffffffu); let bm = vec2u(b.x, b.y & 0x7fffffffu);
  if (an) { return u64_lt(bm, am); }
  return u64_lt(am, bm);
}
fn f64_from_u32(n: u32) -> vec2u {
  if (n == 0u) { return vec2u(0u, 0u); }
  let lz = countLeadingZeros(n);
  let m = u64_shl(vec2u(n, 0u), 21u + lz);
  return vec2u(m.x, ((1054u - lz) << 20u) | (m.y & 0xfffffu));
}
// floor(|a| * 2^bits) for |a| * 2^bits < 2^32.
fn f64_floor(a: vec2u, bits: u32) -> u32 {
  if (f64_is_zero(a)) { return 0u; }
  let e = (a.y >> 20u) & 0x7ffu;
  if (e + bits > 1075u) { return 0u; }
  return u64_shr(vec2u(a.x, (a.y & 0xfffffu) | 0x100000u), 1075u - bits - e).x;
}
// JS a % span for an integer span >= 1 and |a| < 2^24: exact, with the sign of a.
fn f64_fmod(a: vec2u, span: u32) -> vec2u {
  let whole = f64_floor(a, 0u);
  let multiple = whole - whole % span;
  if (multiple == 0u) { return a; }
  let rest = f64_add(vec2u(a.x, a.y & 0x7fffffffu), f64_neg(f64_from_u32(multiple)));
  return vec2u(rest.x, rest.y | (a.y & 0x80000000u));
}
`;

/** A u64 or an f64 bit pattern as two u32 values. */
export interface U64 { readonly x: number; readonly y: number }
const pair = (x: number, y: number): U64 => ({ x: x >>> 0, y: y >>> 0 });
const clz = (value: number): number => Math.clz32(value);

export function u64Add(a: U64, b: U64): U64 { const lo = (a.x + b.x) >>> 0; return pair(lo, a.y + b.y + (lo < a.x ? 1 : 0)); }
export function u64Sub(a: U64, b: U64): U64 { return pair(a.x - b.x, a.y - b.y - (a.x < b.x ? 1 : 0)); }
export function u64Lt(a: U64, b: U64): boolean { return a.y < b.y || (a.y === b.y && a.x < b.x); }
export function u64Shl(a: U64, n: number): U64 {
  if (n === 0) return a;
  if (n >= 64) return pair(0, 0);
  if (n >= 32) return pair(0, a.x << (n - 32));
  return pair(a.x << n, (a.y << n) | (a.x >>> (32 - n)));
}
export function u64Shr(a: U64, n: number): U64 {
  if (n === 0) return a;
  if (n >= 64) return pair(0, 0);
  if (n >= 32) return pair(a.y >>> (n - 32), 0);
  return pair((a.x >>> n) | (a.y << (32 - n)), a.y >>> n);
}
export function u64ShrSticky(a: U64, n: number): U64 {
  if (n === 0) return a;
  if (n >= 64) return pair(a.x !== 0 || a.y !== 0 ? 1 : 0, 0);
  const kept = u64Shr(a, n), back = u64Shl(kept, n);
  return pair(kept.x | (back.x !== a.x || back.y !== a.y ? 1 : 0), kept.y);
}
export function u64Clz(a: U64): number { return a.y !== 0 ? clz(a.y) : 32 + clz(a.x); }
export function f64IsZero(a: U64): boolean { return a.x === 0 && (a.y & 0x7fffffff) === 0; }
export function f64Neg(a: U64): U64 { return pair(a.x, a.y ^ 0x80000000); }
export function f64Add(a: U64, b: U64): U64 {
  const az = f64IsZero(a), bz = f64IsZero(b);
  if (az && bz) return pair(0, a.y & b.y & 0x80000000);
  if (az) return b;
  if (bz) return a;
  let x = a, y = b;
  if (u64Lt(pair(a.x, a.y & 0x7fffffff), pair(b.x, b.y & 0x7fffffff))) { x = b; y = a; }
  const sign = x.y & 0x80000000;
  let e = (x.y >>> 20) & 0x7ff;
  const ey = (y.y >>> 20) & 0x7ff;
  const mx = u64Shl(pair(x.x, (x.y & 0xfffff) | 0x100000), 3);
  const my = u64ShrSticky(u64Shl(pair(y.x, (y.y & 0xfffff) | 0x100000), 3), e - ey);
  let m: U64;
  if (((x.y ^ y.y) & 0x80000000) === 0) {
    m = u64Add(mx, my);
    if ((m.y & 0x01000000) !== 0) { m = u64ShrSticky(m, 1); e += 1; }
  } else {
    m = u64Sub(mx, my);
    if (m.x === 0 && m.y === 0) return pair(0, 0);
    const shift = u64Clz(m) - 8;
    m = u64Shl(m, shift); e -= shift;
  }
  const low = m.x & 7;
  m = u64Shr(m, 3);
  if (low > 4 || (low === 4 && (m.x & 1) === 1)) {
    m = u64Add(m, pair(1, 0));
    if ((m.y & 0x00200000) !== 0) { m = u64Shr(m, 1); e += 1; }
  }
  return pair(m.x, sign | (e << 20) | (m.y & 0xfffff));
}
export function f64Mul(a: U64, b: U64): U64 {
  const sign = (a.y ^ b.y) & 0x80000000;
  if (f64IsZero(a) || f64IsZero(b)) return pair(0, sign);
  let e = ((a.y >>> 20) & 0x7ff) + ((b.y >>> 20) & 0x7ff);
  const ah = (a.y & 0xfffff) | 0x100000, bh = (b.y & 0xfffff) | 0x100000;
  const al = [a.x & 0xffff, a.x >>> 16, ah & 0xffff, ah >>> 16], bl = [b.x & 0xffff, b.x >>> 16, bh & 0xffff, bh >>> 16];
  const r = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    let carry = 0;
    for (let j = 0; j < 4; j++) {
      // Below 2^32: (2^16 - 1)^2 + 2 * (2^16 - 1). A JS double holds it exactly.
      const t = al[i]! * bl[j]! + r[i + j]! + carry;
      r[i + j] = t % 65536; carry = Math.floor(t / 65536);
    }
    r[i + 4] = carry;
  }
  const w0 = (r[0]! | (r[1]! << 16)) >>> 0, w1 = (r[2]! | (r[3]! << 16)) >>> 0, w2 = (r[4]! | (r[5]! << 16)) >>> 0, w3 = (r[6]! | (r[7]! << 16)) >>> 0;
  let s = 52;
  if ((w3 & 0x200) !== 0) s = 53;
  e = e + (s - 52) - 1023;
  const sl = s - 32, sr = 64 - s;
  let m = pair((w1 >>> sl) | (w2 << sr), (w2 >>> sl) | (w3 << sr));
  const round = (w1 >>> (sl - 1)) & 1;
  const sticky = w0 !== 0 || (w1 & ((1 << (sl - 1)) - 1)) !== 0;
  if (round === 1 && (sticky || (m.x & 1) === 1)) {
    m = u64Add(m, pair(1, 0));
    if ((m.y & 0x00200000) !== 0) { m = u64Shr(m, 1); e += 1; }
  }
  return pair(m.x, sign | (e << 20) | (m.y & 0xfffff));
}
export function f64Lt(a: U64, b: U64): boolean {
  const az = f64IsZero(a), bz = f64IsZero(b);
  if (az && bz) return false;
  const an = !az && (a.y & 0x80000000) !== 0, bn = !bz && (b.y & 0x80000000) !== 0;
  if (an !== bn) return an;
  const am = pair(a.x, a.y & 0x7fffffff), bm = pair(b.x, b.y & 0x7fffffff);
  return an ? u64Lt(bm, am) : u64Lt(am, bm);
}
export function f64FromU32(n: number): U64 {
  if (n === 0) return pair(0, 0);
  const lz = clz(n);
  const m = u64Shl(pair(n, 0), 21 + lz);
  return pair(m.x, ((1054 - lz) << 20) | (m.y & 0xfffff));
}
export function f64Floor(a: U64, bits: number): number {
  if (f64IsZero(a)) return 0;
  const e = (a.y >>> 20) & 0x7ff;
  if (e + bits > 1075) return 0;
  return u64Shr(pair(a.x, (a.y & 0xfffff) | 0x100000), 1075 - bits - e).x;
}
export function f64Fmod(a: U64, span: number): U64 {
  const whole = f64Floor(a, 0);
  const multiple = whole - whole % span;
  if (multiple === 0) return a;
  const rest = f64Add(pair(a.x, a.y & 0x7fffffff), f64Neg(f64FromU32(multiple)));
  return pair(rest.x, rest.y | (a.y & 0x80000000));
}

const SCRATCH = new DataView(new ArrayBuffer(8));
/** The bits of a JS number. */
export function f64Bits(value: number): U64 { SCRATCH.setFloat64(0, value, true); return pair(SCRATCH.getUint32(0, true), SCRATCH.getUint32(4, true)); }
/** The JS number with these bits. */
export function f64Value(bits: U64): number { SCRATCH.setUint32(0, bits.x, true); SCRATCH.setUint32(4, bits.y, true); return SCRATCH.getFloat64(0, true); }
