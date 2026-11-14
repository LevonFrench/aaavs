import assert from 'node:assert/strict';
import { presentNativeFrame } from '../src/native-presentation.ts';
import { FlashGate, PROBE_W, PROBE_H } from '../src/flash-gate.ts';
let pixels: Uint8ClampedArray | null = new Uint8ClampedArray(PROBE_W * PROBE_H * 4);
const gate = new FlashGate('limit', () => pixels);
const source = { width: 640, height: 360 } as HTMLCanvasElement;
let draws = 0, alpha = 1;
const ctx = { globalAlpha: 1, canvas: { width: 640, height: 360 },
  drawImage() { draws++; alpha = this.globalAlpha; } };
let limited = 0;
for (let i = 0; i < 120; i++) {
  pixels!.fill(i % 6 < 3 ? 255 : 0);
  const d = presentNativeFrame(gate, ctx, source, i * 1000 / 60);
  if (d.limited) limited++;
  assert.equal(ctx.globalAlpha, 1);
  assert.equal(alpha, d.blend);
}
assert.ok(limited > 0, 'final native alternating picture is limited');
const before = draws;
pixels = null;
assert.equal(presentNativeFrame(gate, ctx, source, 2100).blend, 0);
assert.equal(draws, before, 'unreadable GPU canvas retains protected last frame');
assert.equal(gate.available, false);
gate.setMode('off');
assert.equal(presentNativeFrame(gate, ctx, source, 2200).blend, 1);
assert.equal(draws, before + 1);
gate.setMode('strict');
pixels = new Uint8ClampedArray(PROBE_W * PROBE_H * 4).fill(255);
source.width = 320;
assert.equal(presentNativeFrame(gate, ctx, source, 2300).blend, 1, 'resize clears presentation and starts history again');
assert.equal(ctx.canvas.width, 320);
assert.equal(gate.available, true);
assert.throws(() => presentNativeFrame(gate, { ...ctx, drawImage() { throw Error('draw'); } }, source, 2400));
console.log('native presentation: final-frame limiter, readback hold, mode, resize, alpha checks pass');
