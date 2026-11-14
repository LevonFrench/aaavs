// CPU parity for resident Roto Blitter (9) and Blitter Feedback (4) whose
// zoom or direction follows the beat. Oracle: the classic handlers. The
// resident state produces each frame's kernel parameters; the kernels are
// replayed here from their WGSL, statement for statement. The hardware check
// compares the real kernels with the classic handlers end to end.
// No shader runs here.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AVS_BLEND_TABLE, AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { createAvsCompatibilityRegistry } from '../src/avs/effects/registry.ts';
import {
  buildAvsBlitterFeedbackGpuParams, buildAvsRotoBlitterGpuParams,
  type AvsStaticBlitterFeedbackGpuParams, type AvsStaticRotoBlitterGpuParams,
} from '../src/avs/effects/blitter-gpu.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import {
  RemasteredBlitterFeedbackState, RemasteredRotoBlitterState, remasteredBlitterFeedbackIsStateful, remasteredRotoBlitterIsStateful,
} from '../src/avs/remastered-blitters.ts';
import { assessRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

const table = (a: number, b: number) => AVS_BLEND_TABLE[(a << 8) | b]!;
const average = (a: number, b: number) => ((a >>> 1) & 0x7f7f7f) + ((b >>> 1) & 0x7f7f7f);
const positive = (value: number, divisor: number) => { const r = value % divisor; return r < 0 ? r + divisor : r; };

/** AVS_EXACT_ROTO_BLITTER_WGSL on the CPU. */
function rotoKernel(p: AvsStaticRotoBlitterGpuParams, source: Uint32Array): Uint32Array {
  const out = new Uint32Array(source.length);
  for (let index = 0; index < p.pixels; index++) {
    const x = index % p.width, y = Math.trunc(index / p.width);
    const s = positive(p.sStart + y * p.dsDy + x * p.dsDx, p.ds), t = positive(p.tStart + y * p.dtDy + x * p.dtDx, p.dt);
    const offset = (s >> 16) + (t >> 16) * p.width;
    let sampled = source[offset]!;
    if (p.subpixel) {
      const fx = (s >> 8) & 255, fy = (t >> 8) & 255;
      const weights = [table(255 - fx, 255 - fy), table(fx, 255 - fy), table(255 - fx, fy), table(fx, fy)];
      const samples = [source[offset]!, source[offset + 1]!, source[offset + p.width]!, source[offset + p.width + 1]!];
      const channel = (shift: number) => samples.reduce((sum, pixel, i) => sum + table((pixel >>> shift) & 255, weights[i]!), 0) & 255;
      sampled = channel(0) | (channel(8) << 8) | (channel(16) << 16);
    }
    out[index] = p.blend ? average(source[index]!, sampled) : sampled;
  }
  return out;
}
/** AVS_EXACT_BLITTER_FEEDBACK_WGSL on the CPU. */
function feedbackKernel(p: AvsStaticBlitterFeedbackGpuParams, source: Uint32Array): Uint32Array {
  const out = new Uint32Array(source.length);
  const nearest = (linear: number) => linear < 0 || linear >= p.pixels ? 0 : source[linear]!;
  for (let index = 0; index < p.pixels; index++) {
    const x = index % p.width, y = Math.trunc(index / p.width);
    if (p.mode === 1) {
      const extra = p.blend && !p.subpixel ? Math.trunc(x / 4) * p.step : 0;
      const fixedX = p.startX + x * p.step + extra, fixedY = p.startY + y * p.step;
      const sx = fixedX >> 16, sy = fixedY >> 16;
      let sampled = nearest(sy * p.width + sx);
      if (p.subpixel) {
        const fx = (fixedX >> 8) & 255, fy = (fixedY >> 8) & 255;
        const x1 = Math.min(p.width - 1, sx + 1), y1 = Math.min(p.height - 1, sy + 1);
        const a = source[sy * p.width + sx]!, b = source[sy * p.width + x1]!, c = source[y1 * p.width + sx]!, d = source[y1 * p.width + x1]!;
        const channel = (shift: number) => {
          const top = (((a >>> shift) & 255) * (255 - fx) + ((b >>> shift) & 255) * fx) >> 8;
          const bottom = (((c >>> shift) & 255) * (255 - fx) + ((d >>> shift) & 255) * fx) >> 8;
          return (top * (255 - fy) + bottom * fy) >> 8;
        };
        sampled = channel(0) | (channel(8) << 8) | (channel(16) << 16);
      }
      out[index] = p.blend ? average(source[index]!, sampled) : sampled;
      continue;
    }
    const lx = x - p.startX, ly = y - p.startY;
    if (lx < 0 || ly < 0 || lx >= p.regionWidth || ly >= p.regionHeight) { out[index] = source[index]!; continue; }
    const extra = p.blend ? Math.trunc(lx / 4) * p.step : 0;
    const sampled = nearest(((32768 + ly * p.step) >> 16) * p.width + ((32768 + lx * p.step + extra) >> 16));
    out[index] = p.blend ? average(source[index]!, sampled) : sampled;
  }
  return out;
}

const blank = new Uint8Array(576);
const audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
function words(values: readonly number[]): Uint8Array { const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer); values.forEach((value, index) => view.setInt32(index * 4, value, true)); return bytes; }
function leaf(effectId: number, payload: Uint8Array, path: string): AvsComponent { return { effectId, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null }; }
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }
let seed = 0x0b117e45;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };

let frames = 0, cases = 0, unchangedFrames = 0;
const classicRegistry = () => createAvsCompatibilityRegistry();
/** Run the classic handler and the resident state side by side on the same noise, with feedback, across a resize. */
function run(component: AvsComponent, label: string, frameCount = 90): void {
  const handler = classicRegistry().handler(component)!;
  const roto = component.effectId === 9 ? new RemasteredRotoBlitterState(component) : null;
  const feedback = component.effectId === 4 ? new RemasteredBlitterFeedbackState(component) : null;
  let [width, height] = [31, 19];
  let current = Uint32Array.from({ length: width * height }, () => random() & 0xffffff);
  for (let frame = 0; frame < frameCount; frame++) {
    if (frame === 40) { [width, height] = [64, 36]; current = Uint32Array.from({ length: width * height }, () => random() & 0xffffff); }
    const beat = random() % 6 === 0;
    let input = new AvsFramebuffer(width, height, current.slice()), output = new AvsFramebuffer(width, height);
    const result = handler({ component, input, output, audio, beat, preinit: false, line, buffers: new AvsBufferBank() } as AvsEffectContext);
    const expected = result && (result as { swap?: boolean }).swap ? output.pixels : input.pixels;
    let actual: Uint32Array;
    if (roto) {
      const { zoom, degrees } = roto.next(beat);
      const params = buildAvsRotoBlitterGpuParams(zoom, degrees, roto.config.blend, roto.config.subpixel, width, height);
      assert.ok(params, `${label}: frame ${frame} transform fits the kernel`);
      actual = rotoKernel(params, current);
    } else {
      const params = buildAvsBlitterFeedbackGpuParams(feedback!.next(beat), feedback!.config.blend, feedback!.config.subpixel, width, height);
      assert.ok(params, `${label}: frame ${frame} scale fits the kernel`);
      if (params === 'unchanged') { actual = current.slice(); unchangedFrames++; } else actual = feedbackKernel(params, current);
    }
    assert.deepEqual(actual, expected, `${label}: frame ${frame} (beat ${beat}, ${width}x${height})`);
    current = actual;
    // Keep the feedback loop from settling on one colour.
    if (frame % 9 === 8) current = Uint32Array.from(current, pixel => pixel ^ (random() & 0x0f0f0f));
    frames++;
  }
  cases++;
}

// Roto Blitter: zoom, direction, blend, beat reverse, beat speed, beat zoom, beat scale, subpixel.
for (const [zoom, direction, beatZoom] of [[31, 32, 31], [33, 35, 89], [16, 45, 60], [48, 7, 20], [24, 61, 24], [40, 18, 10], [0, 0, 62], [62, 64, 0], [31, 33, 120]] as const)
  for (const beatReverse of [0, 1]) for (const beatScale of [0, 1]) for (const beatSpeed of [0, 1, 5]) for (const [blend, subpixel] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    if (!beatReverse && !beatScale) continue;
    const component = leaf(9, words([zoom, direction, blend, beatReverse, beatSpeed, beatZoom, beatScale, subpixel]), `roto.${zoom}.${direction}`);
    assert.equal(remasteredRotoBlitterIsStateful(component), true);
    run(component, `Roto Blitter zoom ${zoom}->${beatZoom} direction ${direction} reverse ${beatReverse} scale ${beatScale} speed ${beatSpeed} blend ${blend} subpixel ${subpixel}`);
  }
// Blitter Feedback: scale, beat scale, blend, change on beat, subpixel.
for (const [scale, beatScale] of [[21, 100], [100, 21], [30, 18], [18, 30], [32, 32], [32, 60], [0, 64], [64, 0], [40, 33], [16, 15], [200, 31], [31, 200]] as const)
  for (const changeOnBeat of [0, 1]) for (const [blend, subpixel] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    const component = leaf(4, words([scale, beatScale, blend, changeOnBeat, subpixel]), `feedback.${scale}.${beatScale}`);
    if (!remasteredBlitterFeedbackIsStateful(component)) { assert.ok(!changeOnBeat && scale !== 32); continue; }
    run(component, `Blitter Feedback scale ${scale} beat ${beatScale} on beat ${changeOnBeat} blend ${blend} subpixel ${subpixel}`);
  }
assert.ok(unchangedFrames > 0, 'some frames sit at the neutral scale and are copied through');

// Assessment: fixed and beat-driven blitters are both resident.
for (const component of [leaf(9, words([33, 35, 0, 1, 1, 89, 1, 1]), '1'), leaf(9, words([33, 35, 0, 0, 0, 31, 0, 1]), '1'),
  leaf(4, words([21, 100, 1, 1, 1]), '1'), leaf(4, words([21, 100, 1, 0, 1]), '1'), leaf(4, words([32, 32, 0, 0, 0]), '1')]) {
  assert.equal(assessRemasteredPreset(preset(component)).eligible, true, `renderer ${component.effectId} [${[...new Int32Array(component.payload.buffer)]}] is eligible`);
}

// The actual components, when a local preset collection is present.
let actualLeaves = 0, actualPresets = 0;
for (const manifestPath of ['.local/remastered/manifest.json', '.local/remastered-four-star/manifest.json', '.local/remastered-five-star/manifest.json']) {
  if (!existsSync(resolve(manifestPath))) continue;
  for (const entry of JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory as Array<{ sourcePath: string; sourceSha256: string }>) {
    if (!entry.sourcePath.toLowerCase().endsWith('.avs') || !existsSync(entry.sourcePath)) continue;
    const ast = parseAvsPreset(readFileSync(entry.sourcePath));
    const found: AvsComponent[] = [];
    const walk = (nodes: readonly AvsComponent[]): void => { for (const node of nodes) { if (remasteredRotoBlitterIsStateful(node) || remasteredBlitterFeedbackIsStateful(node)) found.push(node); walk(node.children); } };
    walk(ast.components);
    if (!found.length) continue;
    actualPresets++;
    const reasons = assessRemasteredPreset(ast).reasons;
    for (const component of found) {
      assert.ok(!reasons.some(reason => reason.startsWith(component.path + ':')), `${entry.sourceSha256.slice(0, 8)}: ${component.path} is no longer a blocker`);
      run(component, `${entry.sourceSha256.slice(0, 8)} ${component.path}`, 200);
      actualLeaves++;
    }
  }
}
console.log(`remastered-blitters-check: PASS (${cases} cases, ${frames} frames against the classic handlers, ${unchangedFrames} of them at the neutral scale; ` +
  `${actualLeaves} actual components in ${actualPresets} local presets${actualPresets ? '' : ' (collection absent, skipped)'}; no GPU execution)`);

