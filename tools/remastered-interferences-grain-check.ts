// CPU parity for resident Interferences (41) and static Grain (24).
// Oracle: the classic handlers. The resident scheduler and the CPU mirror of
// each shader must reproduce them pixel for pixel. No shader runs here.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { registerAvsFinalLowCountBuiltins } from '../src/avs/effects/final-low-count-builtins.ts';
import { registerAvsLowCountBuiltins } from '../src/avs/effects/low-count-builtins.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';
import { assessRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import { assessRemasteredInterferences, decodeRemasteredInterferences, RemasteredInterferencesState, renderRemasteredInterferencesCpu } from '../src/avs/remastered-interferences.ts';
import { assessRemasteredGrain, buildRemasteredGrainTable, decodeRemasteredGrain, renderRemasteredGrainCpu } from '../src/avs/remastered-grain.ts';

const blank = new Uint8Array(576);
const audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
let seed = 0x1f2e3d4c;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
function pixels(count: number, rich: boolean): Uint32Array {
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) { const value = random(); out[i] = value % 5 === 0 ? 0 : rich && value % 7 === 0 ? value : value & 0xffffff; }
  return out;
}
function leaf(effectId: number, path: string, payload: Uint8Array): AvsComponent { return { effectId, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null }; }
function words(values: readonly number[], float?: number): Uint8Array {
  const bytes = new Uint8Array(values.length * 4 + (float === undefined ? 0 : 4)), view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setInt32(index * 4, value, true));
  if (float !== undefined) view.setFloat32(values.length * 4, float, true);
  return bytes;
}

// --- Interferences -------------------------------------------------------
let interferenceFrames = 0, interferenceCases = 0;
function runInterferences(component: AvsComponent, label: string, sizes: readonly (readonly [number, number])[], frames: number): void {
  assert.equal(assessRemasteredInterferences(component).eligible, true, `${label}: gate`);
  const config = decodeRemasteredInterferences(component);
  const classic = registerAvsFinalLowCountBuiltins(new AvsEffectRegistry()).handler(component)!;
  const state = new RemasteredInterferencesState(component);
  interferenceCases++;
  for (const [sizeIndex, [width, height]] of sizes.entries()) for (let frame = 0; frame < frames; frame++) {
    const beat = random() % 4 === 0, source = pixels(width * height, frame % 3 === 0);
    const input = new AvsFramebuffer(width, height, source.slice()), output = new AvsFramebuffer(width, height, pixels(width * height, false));
    const result = classic({ component, input, output, audio, beat, preinit: false, line, buffers: new AvsBufferBank() });
    const expected = result && (result as { swap?: boolean }).swap ? output.pixels : input.pixels;
    if (!state.active) { assert.deepEqual(expected, source, `${label}: disabled component leaves the frame alone`); continue; }
    const actual = renderRemasteredInterferencesCpu(source, width, height, config, state.next(beat));
    assert.deepEqual(actual, expected, `${label}: size ${sizeIndex} frame ${frame}`);
    interferenceFrames++;
  }
}
const sizes = [[7, 9], [31, 19], [64, 36]] as const; // 63 pixels exercises the classic 4-pixel block tail
// enabled, count, rotation, distance, alpha, rotationStep, additive, average, beatDistance, beatAlpha, beatRotationStep, rgb, onBeat ; speed
for (let count = 0; count <= 8; count++) for (const [additive, average] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) for (const rgb of [0, 1]) {
  const payload = words([1, count, random() % 256, random() % 24, random() % 256, (random() % 21) - 10, additive, average, random() % 40, random() % 256, (random() % 61) - 30, rgb, random() % 2], [0, 0.05, 0.2, 0.7, 3.5][random() % 5]);
  runInterferences(leaf(41, `i.${count}.${additive}${average}${rgb}`, payload), `count ${count} additive ${additive} average ${average} rgb ${rgb}`, sizes, 24);
}
runInterferences(leaf(41, 'i.disabled', words([0, 3, 0, 10, 128, 0, 0, 0, 32, 192, 25, 1, 1], 0.2)), 'disabled', sizes, 3);
runInterferences(leaf(41, 'i.defaults', new Uint8Array(0)), 'empty payload defaults', sizes, 30);
runInterferences(leaf(41, 'i.negative', words([1, 5, -700, -30, 255, -40, 0, 0, 90, 0, 60, 0, 1], 0.01)), 'negative rotation and distance', sizes, 60);
for (const [label, payload] of [
  ['alpha above 255', words([1, 3, 0, 10, 300, 0, 0, 0, 32, 192, 25, 1, 1], 0.2)],
  ['negative beat alpha', words([1, 3, 0, 10, 128, 0, 0, 0, 32, -1, 25, 1, 1], 0.2)],
  ['negative speed', words([1, 3, 0, 10, 128, 0, 0, 0, 32, 192, 25, 1, 1], -0.2)],
  ['non-finite speed', words([1, 3, 0, 10, 128, 0, 0, 0, 32, 192, 25, 1, 1], Number.NaN)],
  ['huge distance', words([1, 3, 0, 1 << 24, 128, 0, 0, 0, 32, 192, 25, 1, 1], 0.2)],
] as const) assert.equal(assessRemasteredInterferences(leaf(41, 'i.bad', payload)).eligible, false, `Interferences gate refuses ${label}`);

// --- Static Grain --------------------------------------------------------
let grainFrames = 0, grainCases = 0;
function runGrain(component: AvsComponent, label: string): void {
  const config = decodeRemasteredGrain(component);
  assert.equal(assessRemasteredGrain(component).eligible, true, `${label}: gate`);
  const classic = registerAvsLowCountBuiltins(new AvsEffectRegistry()).handler(component)!;
  grainCases++;
  // One classic handler across frames and sizes: its table must be rebuilt per size exactly as the resident pass does.
  for (const [width, height] of [[23, 17], [23, 17], [40, 12], [23, 17]] as const) for (let frame = 0; frame < 3; frame++) {
    const source = pixels(width * height, frame === 1);
    const input = new AvsFramebuffer(width, height, source.slice());
    classic({ component, input, output: new AvsFramebuffer(width, height), audio, beat: frame === 1, preinit: false, line, buffers: new AvsBufferBank() });
    if (!config.enabled) { assert.deepEqual(input.pixels, source, `${label}: disabled`); continue; }
    assert.deepEqual(renderRemasteredGrainCpu(source, buildRemasteredGrainTable(component.path, width, height), config), input.pixels, `${label}: ${width}x${height} frame ${frame}`);
    grainFrames++;
  }
}
// enabled, additive, average, amount, static
for (const [additive, average] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) for (const amount of [0, 1, 20, 39, 60, 100, 150, -5]) {
  runGrain(leaf(24, `g.${additive}${average}.${amount}`, words([1, additive, average, amount, 1])), `static additive ${additive} average ${average} amount ${amount}`);
}
runGrain(leaf(24, 'g.disabled', words([0, 1, 0, 100, 1])), 'disabled static');
runGrain(leaf(24, 'g.disabled.dynamic', words([0, 1, 0, 60, 0])), 'disabled per-frame');
for (const payload of [words([1, 1, 0, 100, 0]), words([1, 0, 0, 100]), new Uint8Array(0)]) {
  const assessment = assessRemasteredGrain(leaf(24, 'g.dynamic', payload));
  // Per-frame random Grain is drawn by remastered-grain-random.ts (tools/remastered-grain-random-check.ts).
  assert.equal(assessment.eligible, true, 'per-frame random Grain is admitted');
  assert.match(assessment.reason, /generator/);
}

// --- Whole-preset gates, and the actual components when the collection is present ---
const preset = (...components: AvsComponent[]): AvsPresetAst => ({ version: 2, header: '', clearEveryFrame: false, byteLength: 0, components });
assert.equal(assessRemasteredPreset(preset(leaf(41, '1', new Uint8Array(0)), leaf(24, '2', words([1, 1, 0, 100, 1])))).eligible, true, 'Interferences and static Grain are admitted');
assert.equal(assessRemasteredPreset(preset(leaf(24, '1', words([1, 1, 0, 100, 0])))).eligible, true, 'per-frame Grain is admitted too');
const find = (components: readonly AvsComponent[], path: string): AvsComponent | null => {
  for (const component of components) { if (component.path === path) return component; const nested = find(component.children, path); if (nested) return nested; }
  return null;
};
// [manifest, source hash prefix, Interferences paths, static Grain paths, lane selection, eligible with these lanes alone].
// Presets marked false had other blockers when this family landed; later families lift those, so only "true" is asserted.
const actual: ReadonlyArray<readonly [string, string, readonly string[], readonly string[], { gridDynamicMovementPaths?: readonly string[] }, boolean]> = [
  ['.local/remastered-four-star/manifest.json', '8e2440f3', ['2'], [], {}, true],
  ['.local/remastered-five-star/manifest.json', '40afd256', ['16'], [], { gridDynamicMovementPaths: ['14'] }, true],
  ['.local/remastered-five-star/manifest.json', '55f5e298', [], ['7'], { gridDynamicMovementPaths: ['1.1.5', '6'] }, true],
  ['.local/remastered-four-star/manifest.json', '02688b32', [], ['7'], {}, false],
  ['.local/remastered/manifest.json', '05c341de', ['7.1'], [], {}, false],
  ['.local/remastered/manifest.json', '43051fa5', ['3'], [], {}, false],
  ['.local/remastered-four-star/manifest.json', '4656f159', ['4'], [], {}, false],
  ['.local/remastered-five-star/manifest.json', '95d63d9f', ['1.1.7'], [], {}, false],
];
let actualComponents = 0, actualPresets = 0;
for (const [manifestPath, prefix, interferencePaths, grainPaths, lanes, eligible] of actual) {
  if (!existsSync(resolve(manifestPath))) continue;
  const entry = JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory.find((item: { sourceSha256: string }) => item.sourceSha256.startsWith(prefix));
  if (!entry || !existsSync(entry.sourcePath)) continue;
  const ast = parseAvsPreset(readFileSync(entry.sourcePath));
  actualPresets++;
  const assessment = assessRemasteredPreset(ast, lanes);
  for (const path of [...interferencePaths, ...grainPaths]) assert.ok(!assessment.reasons.some(reason => reason.startsWith(path + ':')), `${prefix}: ${path} is no longer a blocker`);
  if (eligible) assert.equal(assessment.eligible, true, `${prefix}: eligibility (${assessment.reasons.join('; ')})`);
  for (const path of interferencePaths) { runInterferences(find(ast.components, path)!, `${prefix} ${path}`, [[64, 36], [96, 54]], 90); actualComponents++; }
  for (const path of grainPaths) { runGrain(find(ast.components, path)!, `${prefix} ${path}`); actualComponents++; }
}

console.log(`remastered-interferences-grain-check: PASS (${interferenceCases} Interferences cases, ${interferenceFrames} frames; ${grainCases} Grain cases, ${grainFrames} frames; ` +
  `${actualComponents} actual components in ${actualPresets} local presets${actualPresets ? '' : ' (collection absent, skipped)'}; no GPU execution)`);
