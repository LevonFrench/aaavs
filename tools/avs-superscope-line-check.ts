// The SuperScope line raster, which walks only the steps that can touch the
// frame, against the plain step-by-step walk it replaced (kept here verbatim
// as the reference). Every run must be the same, in the same order.
import assert from 'node:assert/strict';
import { drawAvsSuperScopeLine, type AvsSuperScopeDrawSink } from '../src/avs/effects/superscope.ts';
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';

type Run = readonly [number, number, number];
/** The raster before the jump was added: one Bresenham step per pixel of the major axis. */
function referenceLine(width: number, height: number, x1: number, y1: number, x2: number, y2: number, requestedWidth: number, run: (start: number, end: number, step: number) => void): void {
  const dx = Math.abs(x2 - x1), dy = Math.abs(y2 - y1);
  const lineWidth = Math.min(255, Math.max(1, requestedWidth)), half = Math.trunc(lineWidth / 2);
  if (dx === 0) {
    let left = x1 - half, right = x1 - half + lineWidth;
    if (left < 0) left = 0;
    if (right > width) right = width;
    if (!(left < right)) return;
    for (let y = Math.max(Math.min(y1, y2), 0); y < Math.min(Math.max(y1, y2), height - 1); y++) run(y * width + left, y * width + right, 1);
    return;
  }
  if (y1 === y2) {
    const left = Math.max(Math.min(x1, x2), 0), right = Math.min(Math.max(x1, x2), width - 1);
    if (!(left < right)) return;
    for (let y = y1 - half; y < y1 - half + lineWidth; y++) { if (y < 0 || y >= height) continue; run(y * width + left, y * width + right, 1); }
    return;
  }
  if (dy <= dx) {
    if (x2 < x1) { let t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; }
    const yIncrement = y2 > y1 ? 1 : -1;
    let y = y1 - half, decision = 2 * dy - dx;
    const east = 2 * dy, northEast = decision - dx;
    while (x1 < x2) {
      if (x1 >= 0 && x1 < width) {
        let top = y, bottom = y + lineWidth;
        if (top < 0) top = 0;
        if (bottom > height) bottom = height;
        if (top < bottom) run(x1 + top * width, x1 + bottom * width, width);
      }
      if (decision < 0) decision += east; else { decision += northEast; y += yIncrement; }
      x1++;
    }
  } else {
    if (y2 < y1) { let t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; }
    const xIncrement = x2 > x1 ? 1 : -1;
    let x = x1 - half, decision = 2 * dx - dy;
    const east = 2 * dx, northEast = decision - dy;
    while (y1 < y2) {
      if (y1 >= 0 && y1 < height) {
        let left = x, right = x + lineWidth;
        if (left < 0) left = 0;
        if (right > width) right = width;
        if (left < right) run(y1 * width + left, y1 * width + right, 1);
      }
      if (decision < 0) decision += east; else { decision += northEast; x += xIncrement; }
      y1++;
    }
  }
}

let state = 0x6c1e5eed;
const next = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0; };
const between = (low: number, high: number) => low + next() % (high - low + 1);
const blank = new Uint8Array(576);
let lines = 0, runs = 0, longest = 0;
const sizes: ReadonlyArray<readonly [number, number]> = [[7, 5], [64, 36], [320, 180], [1920, 1080], [1023, 4096]];
function check(width: number, height: number, x1: number, y1: number, x2: number, y2: number, lineWidth: number): void {
  const expected: Run[] = [], actual: Run[] = [];
  referenceLine(width, height, x1, y1, x2, y2, lineWidth, (start, end, step) => expected.push([start, end, step]));
  const sink: AvsSuperScopeDrawSink = { run: (start, end, step) => { actual.push([start, end, step]); }, point: () => assert.fail('a line plots runs only') };
  const framebuffer = new AvsFramebuffer(width, height);
  const context: AvsEffectContext = { component: { effectId: 36, apeId: null, payload: new Uint8Array(0), path: 'line', fileOffset: 0, children: [], list: null, listCode: null },
    input: framebuffer, output: framebuffer, audio: { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 },
    line: { blendMode: 3, adjustableAlpha: 0, lineWidth: 1 }, buffers: new AvsBufferBank(), beat: false, preinit: false };
  drawAvsSuperScopeLine(context, x1, y1, x2, y2, 0x123456, lineWidth, sink);
  if (actual.length !== expected.length) assert.fail(`${width}x${height} line (${x1},${y1})-(${x2},${y2}) width ${lineWidth}: ${actual.length} runs, expected ${expected.length}`);
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i]!, e = expected[i]!;
    if (a[0] !== e[0] || a[1] !== e[1] || a[2] !== e[2]) assert.fail(`${width}x${height} line (${x1},${y1})-(${x2},${y2}) width ${lineWidth}: run ${i} is ${a}, expected ${e}`);
  }
  lines++; runs += expected.length; longest = Math.max(longest, Math.abs(x2 - x1), Math.abs(y2 - y1));
}
// Lines inside and around the frame, at every slope, with every kind of clipping.
for (let i = 0; i < 400_000; i++) {
  const [width, height] = sizes[i % sizes.length]!;
  const reach = [1, 2, 8][next() % 3]!;
  const x = () => between(-width * reach, width * (reach + 1)), y = () => between(-height * reach, height * (reach + 1));
  const lineWidth = next() % 5 === 0 ? between(0, 300) : between(1, 12);
  check(width, height, x(), y(), x(), y(), lineWidth);
}
// Edge cases: endpoints on the frame edges, one-pixel moves, exact diagonals.
for (const [width, height] of sizes) for (const x1 of [-1, 0, 1, width - 1, width, width + 1]) for (const y1 of [-1, 0, 1, height - 1, height, height + 1])
  for (const [mx, my] of [[1, 1], [1, -1], [-1, 1], [-1, -1], [5, 1], [1, 5], [-5, 2], [2, -5], [width, height], [-width, height], [width * 3, 1], [1, height * 3]] as const)
    for (const lineWidth of [1, 2, 3, 50, 255]) check(width, height, x1, y1, x1 + mx, y1 + my, lineWidth);
// Very long lines, as a perspective divide produces: most of the walk is outside the frame.
for (let i = 0; i < 1500; i++) {
  const [width, height] = sizes[i % sizes.length]!;
  const far = () => (next() & 1 ? 1 : -1) * between(0, [20_000, 400_000, 3_000_000][next() % 3]!);
  const near = (limit: number) => between(-limit, limit * 2);
  const mode = next() % 4;
  const x1 = mode === 0 ? near(width) : far(), y1 = mode === 1 ? near(height) : far();
  const x2 = mode === 2 ? near(width) : far(), y2 = mode === 3 ? near(height) : far();
  check(width, height, x1, y1, x2, y2, between(1, 60));
}
console.log(`avs-superscope-line-check: PASS (${lines} lines, ${runs} runs identical to the step-by-step walk; longest line ${longest} px)`);
