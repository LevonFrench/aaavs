// The u32-pair binary64 arithmetic in src/avs/effects/f64-gpu.ts against
// native doubles. The TypeScript functions are the step-for-step mirror of
// the WGSL; the hardware checks compare the WGSL with them. No shader runs.
import assert from 'node:assert/strict';
import { f64Add, f64Bits, f64Floor, f64Fmod, f64FromU32, f64Lt, f64Mul, f64Neg, f64Value } from '../src/avs/effects/f64-gpu.ts';

let state = 0x2545f491;
const next = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0; };
const unit = () => (next() * 2 ** 21 + (next() >>> 11)) / 2 ** 53;
const normal = (value: number) => value === 0 || (Number.isFinite(value) && Math.abs(value) >= 2.2250738585072014e-308);
const same = (actual: number, expected: number, label: string) => { if (!Object.is(actual, expected)) assert.fail(`${label}: got ${actual}, expected ${expected}`); };

/** Random doubles with wide and narrow exponent spreads, short and full significands, and signed zeros. */
function sample(): number {
  const mode = next() % 12;
  const sign = next() & 1 ? -1 : 1;
  if (mode === 0) return sign * 0;
  if (mode === 1) return sign * (next() % 4097);                              // small integers
  if (mode === 2) return sign * (next() % 4097 + (next() % 257) / 256);       // 1/256 steps
  if (mode === 3) return sign * (1 + unit()) * 2 ** ((next() % 61) - 30);     // moderate exponents
  if (mode === 4) return sign * (1 + unit()) * 2 ** ((next() % 801) - 400);   // wide exponents
  if (mode === 5) return sign * (1 + (next() % 8) / 8) * 2 ** ((next() % 41) - 20); // few significant bits
  if (mode === 6) return sign * (2 - 2 ** -52 * (next() % 4)) * 2 ** ((next() % 21) - 10); // all-ones significands
  if (mode === 7) return sign * (1 + 2 ** -52 * (next() % 4)) * 2 ** ((next() % 21) - 10); // just above a power of two
  if (mode === 8) return sign * unit();                                       // fractions
  if (mode === 9) return sign * unit() * 2 ** 23;                             // pixel coordinates
  if (mode === 10) return sign * Math.fround(unit() * 4096);                  // 24 significant bits
  return sign * (next() % 2 ** 20) / (1 + next() % 4096);                     // rationals
}

let checks = 0;
for (let i = 0; i < 1_500_000; i++) {
  const a = sample();
  let b = sample();
  // Near-cancellation and halfway cases: b close to -a or one ulp-scale step away.
  const twist = next() % 16;
  if (twist === 0) b = -a;
  else if (twist === 1) b = -a * (1 + 2 ** -52 * (next() % 8));
  else if (twist === 2) b = a * 2 ** -53;
  else if (twist === 3) b = -a * (1 - 2 ** -(1 + next() % 60));
  else if (twist === 4) b = a * 2 ** -(next() % 64);
  if (!normal(a) || !normal(b)) continue;
  const sum = a + b, product = a * b, ab = f64Bits(a), bb = f64Bits(b);
  if (normal(sum)) { same(f64Value(f64Add(ab, bb)), sum, `${a} + ${b}`); checks++; }
  if (normal(a - b)) { same(f64Value(f64Add(ab, f64Neg(bb))), a - b, `${a} - ${b}`); checks++; }
  if (normal(product)) { same(f64Value(f64Mul(ab, bb)), product, `${a} * ${b}`); checks++; }
  assert.equal(f64Lt(ab, bb), a < b, `${a} < ${b}`); checks++;
}
// Rounding ties and carries, built from integers so the expected result is known exactly.
for (let i = 0; i < 300_000; i++) {
  const scale = 2 ** ((next() % 41) - 20);
  const a = (2 ** 52 + next() * 2 ** 20 + (next() >>> 12)) * scale;
  const b = (next() % 5) * 0.5 * scale * (next() & 1 ? 1 : -1);  // half-ulp multiples
  same(f64Value(f64Add(f64Bits(a), f64Bits(b))), a + b, `tie ${a} + ${b}`);
  const c = (2 ** 26 + (next() >>> 6)) * scale, d = 2 ** 26 + (next() >>> 6);
  same(f64Value(f64Mul(f64Bits(c), f64Bits(d))), c * d, `product ${c} * ${d}`);
  const e = (2 ** 53 - 1 - (next() % 4)) * scale, f = (2 ** 53 - 1 - (next() % 4));
  same(f64Value(f64Mul(f64Bits(e), f64Bits(f))), e * f, `carry ${e} * ${f}`);
  checks += 3;
}
// Conversions and the exact remainder, over the range the grid lane uses.
for (let i = 0; i < 400_000; i++) {
  const n = i < 70_000 ? i : next() >>> (next() % 32);
  same(f64Value(f64FromU32(n)), n, `from u32 ${n}`);
  const magnitude = i % 3 === 0 ? next() % 2 ** 24 + (next() % 257) / 256 : unit() * 2 ** (next() % 25);
  const value = (next() & 1 ? -1 : 1) * magnitude;
  if (Math.abs(value) >= 2 ** 24 || !normal(value)) continue;
  const bits = f64Bits(value);
  assert.equal(f64Floor(bits, 0), Math.floor(Math.abs(value)), `floor |${value}|`);
  if (Math.abs(value) < 2 ** 23) assert.equal(f64Floor(bits, 8), Math.floor(Math.abs(value) * 256), `floor 256 * |${value}|`);
  const span = 1 + next() % (i % 2 ? 4096 : 64);
  same(f64Value(f64Fmod(bits, span)), value % span, `${value} % ${span}`);
  checks += 4;
}
for (const [a, b] of [[0, 0], [0, -0], [-0, 0], [-0, -0], [1, -1], [-1, 1], [5, -0], [-0, 5]] as const) {
  same(f64Value(f64Add(f64Bits(a), f64Bits(b))), a + b, `${a} + ${b}`);
  same(f64Value(f64Mul(f64Bits(a), f64Bits(b))), a * b, `${a} * ${b}`);
  assert.equal(f64Lt(f64Bits(a), f64Bits(b)), a < b, `${a} < ${b}`);
  checks += 3;
}
console.log(`remastered-f64-check: PASS (${checks} operations against native doubles; no GPU execution)`);
