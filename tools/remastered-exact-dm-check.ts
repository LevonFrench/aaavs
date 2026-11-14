// CPU parity for the REMASTERED Dynamic Movement lanes selected by marker:
// exact-dm (f64 CPU map) and grid-dm (f64 CPU grid; GPU integer interpolation
// with the classic f64 expression recomputed at boundary pixels).
// Oracle: the classic compatibility runtime. No shader runs here; the sampler
// is emulated on the CPU, the WGSL table formula is checked against the
// classic blend table for every input pair, and the grid shader's arithmetic
// is checked through its operation-for-operation CPU mirror.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AVS_AUDIO_SAMPLES, AVS_BLEND_TABLE, AvsCompatibilityRuntime, AvsEelGlobalState, createAvsCompatibilityRegistry, parseAvsPreset,
  type AvsAudioFrame, type AvsComponent, type AvsPresetAst,
} from '../src/avs/index.ts';
import { decodeAvsDynamicMovement } from '../src/avs/effects/dynamic-movement.ts';
import { assessExactDynamicMovementMap, AvsDynamicMovementGpuMapGenerator, type AvsDynamicMovementGpuMap } from '../src/avs/effects/dynamic-movement-gpu.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { assessRemasteredPreset, compileRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import {
  AVS_DM_GRID_COORDINATE_LIMIT, AVS_DM_GRID_MINIMUM_MAGNITUDE, AVS_DM_GRID_NODE_WORDS, assessGridDynamicMovement, avsDynamicMovementGridK,
  buildAvsDynamicMovementGridAxes, buildAvsDynamicMovementGridMapCpu, packAvsDynamicMovementGridNodes,
} from '../src/avs/effects/dynamic-movement-grid-gpu.ts';
import { f64Bits } from '../src/avs/effects/f64-gpu.ts';

let comparisons = 0, gridChecks = 0;

// 1. The shader's integer table equals classic g_blendtable for all 65,536 pairs.
for (let a = 0; a < 256; a++) for (let b = 0; b < 256; b++) {
  let r = Math.trunc((a * b) / 255);
  if ((a === 147 && (b === 85 || b === 170)) || (a === 155 && (b === 51 || b === 102 || b === 153 || b === 204)) ||
    (a === 171 && (b === 85 || b === 170)) || (a === 187 && (b === 75 || b === 150 || b === 165)) || (a === 195 && b === 153)) r -= 1;
  assert.equal(r, AVS_BLEND_TABLE[(a << 8) | b], `WGSL avs_table(${a},${b})`);
}

// 2. Scripts the f32 point lane refuses, against classic, with feedback,
// changing audio, beats and a completed-frame resize.
interface Case { readonly name: string; readonly scripts: readonly [string, string, string, string]; readonly words: readonly number[] }
// words: bilinear, rectangular, gridWidth, gridHeight, blend, wrap, buffer, noMove
const cases: readonly Case[] = [
  { name: 'rand in point and frame code', words: [1, 1, 7, 7, 0, 0, 0, 0],
    scripts: ['x=x+(rand(100)-50)*0.0004;y=y+(rand(100)-50)*0.0004;alpha=0.3+rand(50)*0.01;', 't=t+rand(10)*0.01;reg20=t;', '', ''] },
  { name: 'getosc and getspec in point code', words: [1, 0, 32, 32, 1, 1, 0, 0],
    scripts: ['d=d*(0.9+0.2*getosc(d*0.5,0.1,0))+getspec(0.1,0.1,0)*0.05;r=r+0.02*b;alpha=0.5+0.4*getosc(0.3,0,0);', '', '', ''] },
  { name: 'variable read before per-point initialization', words: [1, 0, 20, 20, 0, 0, 0, 0],
    scripts: ['dd3=dd3*0.5+d;d=dd3*0.6;q=q+1;', 'seen=q;q=0;reg21=seen;', '', ''] },
  { name: 'frame code observes point outputs r and d', words: [0, 0, 16, 16, 1, 0, 0, 0],
    scripts: ['d=d*0.95+sin(r)*0.01;alpha=0.7;', 'r=r+0.01;reg22=d;reg23=r;', 'r=r+0.3;', ''] },
  { name: 'init once, beat code, rectangular nearest wrap', words: [0, 1, 16, 16, 0, 1, 0, 0],
    scripts: ['x=x*(1-0.01*k)+0.002*k;', '', 'k=k+1;reg24=k;', 'k=3;reg25=reg25+1;'] },
  { name: 'uncompilable frame stage is an empty stage', words: [1, 0, 1, 1, 0, 0, 0, 0],
    scripts: ['d=d*0.97;', 'a=(,1);', '', ''] },
  { name: 'megabuf carried between points and frames', words: [1, 1, 0, 15, 1, 0, 0, 0],
    scripts: ['megabuf(i)=megabuf(i)*0.5+x;i=i+1;x=x+megabuf(i-1)*0.01;alpha=0.6;', 'i=0;', '', ''] },
];
for (const [caseIndex, fixture] of cases.entries()) {
  const component = dynamicComponent(fixture.scripts, fixture.words, String(caseIndex + 1));
  const config = decodeAvsDynamicMovement(component.payload);
  assert.equal(assessExactDynamicMovementMap(config).eligible, true, `${fixture.name}: exact gate`);
  assert.equal(assessRemasteredPreset(preset(component), { exactDynamicMovementPaths: [component.path] }).eligible, true, `${fixture.name}: selected path assessed by the exact gate`);
  let width = 37, height = 23;
  const classic = new AvsCompatibilityRuntime(preset(component), width, height);
  classic.render(undefined, true);
  const global = new AvsEelGlobalState();
  const generator = new AvsDynamicMovementGpuMapGenerator(config, global, hashPath(component.path));
  let current = deterministicPixels(width * height, 0x45584443 + caseIndex);
  classic.framebuffer.pixels.set(current);
  for (let frame = 0; frame < 48; frame++) {
    if (frame === 20 || frame === 34) {
      width = frame === 20 ? 29 : 37; height = frame === 20 ? 31 : 23;
      classic.resize(width, height);
      current = deterministicPixels(width * height, 0x52535a45 + caseIndex + frame);
      classic.framebuffer.pixels.set(current);
    }
    const audio = audioFrame(frame);
    const expected = classic.render(audio).framebuffer.pixels;
    current = emulate(current, width, generator.generate(audio, width, height));
    assert.deepEqual(current, expected, `${fixture.name}: pixels frame ${frame}`);
    assert.deepEqual(global.registers, classic.registry.eelGlobal.registers, `${fixture.name}: registers frame ${frame}`);
    comparisons++;
  }
}

// 3. Assessment: selection is per path and never relaxes the f32 lane.
const refused = dynamicComponent(cases[0]!.scripts, cases[0]!.words, '1');
const independent = dynamicComponent(['d=d*0.9;', '', '', ''], [1, 0, 8, 8, 0, 0, 0, 0], '2');
assert.equal(assessRemasteredPreset(preset(refused)).eligible, false, 'unselected rand point code stays refused');
assert.equal(assessRemasteredPreset(preset(refused, independent), { exactDynamicMovementPaths: ['2'] }).eligible, false, 'selecting another leaf does not relax this one');
assert.equal(assessRemasteredPreset(preset(refused, independent), { exactDynamicMovementPaths: ['1'] }).eligible, true, 'only the selected leaf uses the exact gate');
assert.equal(assessRemasteredPreset(preset(refused, independent), { exactDynamicMovementPaths: ['1', '2'] }).eligible, true, 'an independent leaf may also be selected');
// Saved-buffer sources and no-move mode are covered by both lanes since family B
// (tools/remastered-dm-saved-buffer-check.ts); only a buffer outside 0..8 is refused.
for (const [label, words] of [['saved-buffer source', [1, 0, 8, 8, 0, 0, 1, 0]], ['no-move mode', [1, 0, 8, 8, 1, 0, 0, 1]]] as const) {
  const accepted = dynamicComponent(['d=d*0.9;', '', '', ''], words, '1');
  assert.equal(assessRemasteredPreset(preset(accepted), { exactDynamicMovementPaths: ['1'] }).eligible, true, `exact lane accepts ${label}`);
}
{
  const assessment = assessRemasteredPreset(preset(dynamicComponent(['d=d*0.9;', '', '', ''], [1, 0, 8, 8, 0, 0, 9, 0], '1')), { exactDynamicMovementPaths: ['1'] });
  assert.equal(assessment.eligible, false, 'exact lane refuses buffer 9');
  assert.match(assessment.reasons.join(';'), /^1: exact Dynamic Movement map/, 'exact refusal names its own gate');
}

// 4. Assembled resident runtime on a recording device: the selected leaf is
// routed to the classic generator and every script phase, RNG draw and shared
// register stays in step with classic, across a resize. No shader runs.
const recording = recordingDevice();
{
  const scope = { ...leaf(36, 'a.scope'), payload: scriptPayload(['', 't=t+1;reg00=t;reg03=rand(1000);', '', 'n=0;t=10;'], [2, 1, 0xffffff, 0]) };
  const exact = dynamicComponent(['x=x+(rand(100)-50)*0.0004+reg00*0.00001;q=q+1;', 'reg01=q;reg02=rand(77);', 'reg04=reg04+1;', 'reg05=5;'], [1, 1, 5, 5, 0, 0, 0, 0], 'a.exact');
  const plain = dynamicComponent(['d=d*0.98;', 'reg06=reg06+2;', '', ''], [1, 0, 4, 4, 0, 0, 0, 0], 'a.plain');
  const ast = preset(scope, exact, plain);
  assert.throws(() => compileRemasteredPreset(recording.graph, ast, 8, 6), /REMASTERED rejected/, 'runtime refuses the preset without the selection');
  let resident = compileRemasteredPreset(recording.graph, ast, 8, 6, { exactDynamicMovementPaths: ['a.exact'] });
  const classic = new AvsCompatibilityRuntime(ast, 8, 6);
  classic.render(undefined, true);
  for (let frame = 0; frame < 40; frame++) {
    const width = frame < 17 ? 8 : 12;
    if (frame === 17) {
      const state = resident.detachStateForResize(); resident.destroy();
      assert.throws(() => compileRemasteredPreset(recording.graph, ast, width, 6, { state, exactDynamicMovementPaths: [] }), /selection changed/, 'resize cannot change the selection');
      resident = compileRemasteredPreset(recording.graph, ast, width, 6, { state, exactDynamicMovementPaths: ['a.exact'] });
      classic.resize(width, 6);
    }
    const audio = audioFrame(frame);
    classic.render(audio); resident.update(audio);
    assert.deepEqual(resident.global.registers, classic.registry.eelGlobal.registers, `assembled exact-lane register parity frame ${frame}`);
    recording.encode(resident, width, 6);
    comparisons++;
  }
  resident.destroy();
}

// 5. The actual blocked components, when a local preset collection is present.
// Each leaf runs alone against classic with feedback; the whole preset is
// then assessed with and without its selection. Skipped on other machines.
const actual: ReadonlyArray<readonly [string, string, readonly string[], boolean]> = [
  ['.local/remastered/manifest.json', 'bd4fee11', ['3.4'], true],
  ['.local/remastered-four-star/manifest.json', '9758a280', ['2.2'], true],
  ['.local/remastered-five-star/manifest.json', 'dcaf6dec', ['2.1'], true],
  ['.local/remastered-five-star/manifest.json', '8952b853', ['6'], true],
  ['.local/remastered-five-star/manifest.json', '9d3abece', ['2'], true],
  ['.local/remastered-five-star/manifest.json', '55f5e298', ['1.1.5', '6'], true],
  ['.local/remastered-five-star/manifest.json', '40afd256', ['14'], true],
  ['.local/remastered-five-star/manifest.json', '749477ec', ['2.2'], false],
];
let actualLeaves = 0, actualPresets = 0;
for (const [manifestPath, prefix, paths, soleBlocker] of actual) {
  if (!existsSync(resolve(manifestPath))) continue;
  const entry = JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory.find((item: { sourceSha256: string }) => item.sourceSha256.startsWith(prefix));
  if (!entry || !existsSync(entry.sourcePath)) continue;
  const ast = parseAvsPreset(readFileSync(entry.sourcePath));
  actualPresets++;
  const before = assessRemasteredPreset(ast), after = assessRemasteredPreset(ast, { exactDynamicMovementPaths: paths });
  assert.equal(before.eligible, false, `${prefix}: refused without a selection`);
  for (const path of paths) {
    assert.ok(before.reasons.some(reason => reason.startsWith(path + ':')), `${prefix}: ${path} is a blocker without a selection`);
    assert.ok(!after.reasons.some(reason => reason.startsWith(path + ':')), `${prefix}: ${path} is cleared by its selection`);
  }
  // A preset marked false had other blockers when this lane landed; later families lift those, so only "true" is asserted.
  if (soleBlocker) assert.equal(after.eligible, true, `${prefix}: eligibility with selection`);
  for (const path of paths) {
    const component = find(ast.components, path);
    assert.ok(component && component.effectId === 43, `${prefix}: ${path} is a Dynamic Movement leaf`);
    const config = decodeAvsDynamicMovement(component.payload);
    const width = 64, height = 36;
    const single = preset(component);
    const classic = new AvsCompatibilityRuntime(single, width, height);
    classic.render(undefined, true);
    const global = new AvsEelGlobalState();
    const generator = new AvsDynamicMovementGpuMapGenerator(config, global, hashPath(component.path));
    let current = deterministicPixels(width * height, 0x41435455);
    classic.framebuffer.pixels.set(current);
    for (let frame = 0; frame < 90; frame++) {
      const audio = audioFrame(frame);
      const expected = classic.render(audio).framebuffer.pixels;
      current = emulate(current, width, generator.generate(audio, width, height));
      assert.deepEqual(current, expected, `${prefix} ${path}: pixels frame ${frame}`);
      assert.deepEqual(global.registers, classic.registry.eelGlobal.registers, `${prefix} ${path}: registers frame ${frame}`);
      comparisons++;
    }
    actualLeaves++;
  }
  // Whole preset on the recording device: shared registers stay in step with classic.
  if (soleBlocker) {
    let ticks = 0;
    const seeded = () => { let seed = 0x12345678; return (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % Math.max(1, max); }; };
    const classic = new AvsCompatibilityRuntime(ast, 32, 18, registerAvsBeatParticleEffects(createAvsCompatibilityRegistry({ randomInt: seeded() }), { now: () => ticks }));
    classic.render(undefined, true);
    const resident = compileRemasteredPreset(recording.graph, ast, 32, 18, { randomInt: seeded(), now: () => ticks, exactDynamicMovementPaths: paths });
    for (let frame = 0; frame < 90; frame++) {
      ticks = frame * 1000 / 60;
      const audio = audioFrame(frame);
      classic.render(audio); resident.update(audio);
      assert.deepEqual(resident.global.registers, classic.registry.eelGlobal.registers, `${prefix}: assembled register parity frame ${frame}`);
      recording.encode(resident, 32, 18);
      comparisons++;
    }
    resident.destroy();
  }
}

// 6. Grid lane, node packing: the fixed-point words equal floor((v + 2^23) * 2^37)
// derived independently from the double's own bits.
{
  let state = 0x9e3779b9;
  const next = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 2 ** 32; };
  const edge = AVS_DM_GRID_COORDINATE_LIMIT;
  const values = [0, -0, 1, -1, 0.5, 1919, 1919.99609375, edge, -edge, 2 ** -37, -(2 ** -37), 2 ** -60, -(2 ** -60), 1 / 3, -1 / 3, 959.9999999999999, 960.0000000000001];
  for (let i = 0; i < 20000; i++) values.push((next() - 0.5) * 2 ** (1 + Math.floor(next() * 23)) + (next() < 0.3 ? Math.round(next() * 4000) : 0));
  const usable = values.filter(value => Math.abs(value) <= edge);
  const x = Float64Array.from(usable), words = new Uint32Array(usable.length * AVS_DM_GRID_NODE_WORDS);
  const W = AVS_DM_GRID_NODE_WORDS;
  assert.equal(packAvsDynamicMovementGridNodes(x, x, new Float64Array(usable.length), words), true, 'representable grid packs');
  for (let i = 0; i < usable.length; i++) {
    const packed = (BigInt(words[i * W + 1]!) << 32n) | BigInt(words[i * W]!);
    assert.equal(packed, fixedReference(usable[i]!), `fixed-point node ${usable[i]}`);
    assert.equal(words[i * W + 2], words[i * W], 'y packs like x');
    // The same node also carries the double itself, for the f64 step.
    const bits = f64Bits(usable[i]!);
    assert.ok(words[i * W + 6] === bits.x && words[i * W + 7] === bits.y && words[i * W + 8] === bits.x && words[i * W + 9] === bits.y, `f64 bits of node ${usable[i]}`);
  }
  const tiny = AVS_DM_GRID_MINIMUM_MAGNITUDE;
  for (const bad of [NaN, Infinity, -Infinity, edge + 0.5, -edge - 1, 8388607, 1e300, tiny / 2, -tiny / 2, 5e-324]) {
    assert.equal(packAvsDynamicMovementGridNodes(Float64Array.of(bad), Float64Array.of(0), Float64Array.of(0), new Uint32Array(W)), false, `unrepresentable x ${bad}`);
    assert.equal(packAvsDynamicMovementGridNodes(Float64Array.of(0), Float64Array.of(bad), Float64Array.of(0), new Uint32Array(W)), false, `unrepresentable y ${bad}`);
    // No-move mode ignores the coordinates.
    assert.equal(packAvsDynamicMovementGridNodes(Float64Array.of(bad), Float64Array.of(bad), Float64Array.of(0.5), new Uint32Array(W), true), true, `alpha-only packing ignores coordinate ${bad}`);
  }
  assert.equal(packAvsDynamicMovementGridNodes(Float64Array.of(tiny), Float64Array.of(-tiny), Float64Array.of(tiny), new Uint32Array(W)), true, 'smallest representable magnitude packs');
  // Alpha packs trunc(a * 255) semantics. NaN and values outside [0, 1] cannot come from the classic grid and are refused.
  const alphaWords = new Uint32Array(3 * W);
  assert.equal(packAvsDynamicMovementGridNodes(new Float64Array(3), new Float64Array(3), Float64Array.of(1, 0.5, 0), alphaWords), true, 'alpha range packs');
  assert.equal((BigInt(alphaWords[5]!) << 32n) | BigInt(alphaWords[4]!), fixedReference(255 / 256), 'alpha 1');
  assert.equal((BigInt(alphaWords[W + 5]!) << 32n) | BigInt(alphaWords[W + 4]!), fixedReference(0.5 * 255 / 256), 'alpha 0.5');
  assert.equal((BigInt(alphaWords[2 * W + 5]!) << 32n) | BigInt(alphaWords[2 * W + 4]!), fixedReference(0), 'alpha 0');
  assert.ok(alphaWords[W + 10] === f64Bits(0.5).x && alphaWords[W + 11] === f64Bits(0.5).y, 'alpha f64 bits');
  for (const bad of [NaN, -0.1, 1.5, tiny / 2]) assert.equal(packAvsDynamicMovementGridNodes(new Float64Array(3), new Float64Array(3), Float64Array.of(1, bad, 0), alphaWords), false, `alpha ${bad} is unrepresentable`);
  gridChecks += usable.length * 2 + 40;
}

// 7. Grid lane, interpolation: the 16-bit limb arithmetic equals the exact
// rational floor(256 * bilinear) computed with unbounded integers, for random
// and extreme nodes, weights and frame sizes. The mirror throws if any
// intermediate leaves the u32 range the shader works in.
{
  let state = 0x1234abcd;
  const next = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0; };
  const sizes: [number, number][] = [[2, 2], [3, 5], [320, 180], [1920, 1080], [4096, 1023], [1023, 4096], [2047, 2047], [640, 480]];
  const top = (1n << 61n) - 1n;
  for (let trial = 0; trial < 60000; trial++) {
    const [width, height] = sizes[trial % sizes.length]!;
    const nodes = new Uint32Array(4 * AVS_DM_GRID_NODE_WORDS), reference: bigint[] = [];
    for (let node = 0; node < 4; node++) {
      const mode = next() % 8;
      const value = mode === 0 ? top : mode === 1 ? 0n : mode === 2 ? (BigInt(next() % 4096) + (1n << 23n)) << 37n
        : ((BigInt(next()) << 29n) | BigInt(next() >>> 3)) & top;
      reference.push(value);
      nodes[node * AVS_DM_GRID_NODE_WORDS] = Number(value & 0xffffffffn); nodes[node * AVS_DM_GRID_NODE_WORDS + 1] = Number(value >> 32n);
    }
    const pick = (limit: number) => { const mode = next() % 6; return mode === 0 ? 0 : mode === 1 ? limit - 1 : next() % limit; };
    const wx1 = pick(width), wy1 = pick(height);
    const numerator = (reference[0]! * BigInt(width - wx1) + reference[1]! * BigInt(wx1)) * BigInt(height - wy1)
      + (reference[2]! * BigInt(width - wx1) + reference[3]! * BigInt(wx1)) * BigInt(wy1);
    const expected = numerator / (BigInt(width) * BigInt(height) << 29n);
    assert.equal(BigInt(avsDynamicMovementGridK(nodes, 2, width, height, 0, 0, wx1, wy1)), expected, `grid_k trial ${trial}`);
    gridChecks++;
  }
}

// 8. Grid lane against the exact f64 map on the same grids: the CPU mirror of
// the shader (integer interpolation, with the classic f64 expression in
// software floats at boundary pixels) must equal the exact map entry for
// entry. It is built twice: as the shader runs, and with the f64 step forced
// at every pixel, which checks the software floats over whole frames and the
// claim that the integer step is right wherever it is used. Then the grid
// lane runs with feedback against classic pixels, which must be identical.
const gridStats: string[] = [];
function compareGridLane(label: string, config: ReturnType<typeof decodeAvsDynamicMovement>, component: AvsComponent, width: number, height: number, frames: number): void {
  assert.equal(assessGridDynamicMovement(config).eligible, true, `${label}: grid gate`);
  const mapGenerator = new AvsDynamicMovementGpuMapGenerator(config, new AvsEelGlobalState(), hashPath(component.path));
  const nodes = new Uint32Array(mapGenerator.columns * mapGenerator.rows * AVS_DM_GRID_NODE_WORDS);
  const axes = buildAvsDynamicMovementGridAxes(mapGenerator.columns, mapGenerator.rows, width, height);
  const classic = new AvsCompatibilityRuntime(preset(component), width, height);
  classic.render(undefined, true);
  let current = deterministicPixels(width * height, 0x47524944);
  classic.framebuffer.pixels.set(current);
  const counters = { exact: 0 };
  let entries = 0;
  for (let frame = 0; frame < frames; frame++) {
    const audio = audioFrame(frame);
    mapGenerator.evaluateGrid(audio, width, height);
    const exact = mapGenerator.packEvaluatedGrid(width, height).packed;
    assert.equal(packAvsDynamicMovementGridNodes(mapGenerator.nodeX, mapGenerator.nodeY, mapGenerator.nodeAlpha, nodes), true, `${label}: frame ${frame} grid is representable`);
    const grid = buildAvsDynamicMovementGridMapCpu(nodes, axes, config, mapGenerator.columns, mapGenerator.rows, width, height, undefined, false, counters);
    const forced = buildAvsDynamicMovementGridMapCpu(nodes, axes, config, mapGenerator.columns, mapGenerator.rows, width, height, undefined, true);
    for (let i = 0; i < width * height * 2; i++) {
      if (grid[i] !== exact[i]) assert.fail(`${label}: frame ${frame} pixel ${i >> 1} word ${i & 1}: grid 0x${grid[i]!.toString(16)} != exact map 0x${exact[i]!.toString(16)}`);
      if (forced[i] !== exact[i]) assert.fail(`${label}: frame ${frame} pixel ${i >> 1} word ${i & 1}: f64 step 0x${forced[i]!.toString(16)} != exact map 0x${exact[i]!.toString(16)}`);
    }
    entries += width * height;
    const expected = classic.render(audio).framebuffer.pixels;
    current = emulate(current, width, { packed: grid, bilinear: config.bilinear, blend: config.blend, slot: 0, revision: 0 });
    assert.deepEqual(current, expected, `${label}: pixels frame ${frame}`);
    comparisons++;
  }
  gridStats.push(`${label}: ${entries} map entries equal to the exact map; ${counters.exact} channel values (${(100 * counters.exact / (entries * (config.blend ? 3 : 2))).toFixed(2)}%) took the f64 step; ${frames} feedback frames identical to classic`);
}
for (const [caseIndex, fixture] of cases.entries()) {
  const component = dynamicComponent(fixture.scripts, fixture.words, String(caseIndex + 1));
  compareGridLane(`synthetic ${fixture.name}`, decodeAvsDynamicMovement(component.payload), component, 37, 23, 40);
}
// Maps that put whole rows and columns exactly on a boundary (the identity,
// whole-pixel and quarter-pixel scrolls, a doubling, a constant) and maps that
// cross the wrap span, with bilinear and with nearest sampling.
for (const [name, scripts, words] of [
  ['identity with wrap', ['', '', '', ''], [1, 1, 8, 8, 0, 1, 0, 0]],
  ['identity with wrap, polar', ['', '', '', ''], [1, 0, 8, 8, 1, 1, 0, 0]],
  ['identity, nearest', ['', '', '', ''], [0, 1, 8, 8, 0, 0, 0, 0]],
  ['identity with wrap, nearest polar', ['', '', '', ''], [0, 0, 8, 8, 1, 1, 0, 0]],
  ['whole-pixel scroll with wrap', ['x=x+t*2/w;y=y-t*4/h;', 't=t+1;', '', ''], [1, 1, 16, 16, 0, 1, 0, 0]],
  ['whole-pixel scroll with wrap, nearest', ['x=x+t*2/w;y=y-t*4/h;', 't=t+1;', '', ''], [0, 1, 16, 16, 0, 1, 0, 0]],
  ['quarter-pixel scroll', ['x=x+t*0.5/w;y=y+t*0.5/h;alpha=0.2;', 't=t+1;', '', ''], [1, 1, 16, 16, 1, 0, 0, 0]],
  ['fractional scroll with wrap and blend', ['x=x+t;y=y+t*0.5;alpha=0.6;', 't=t+0.025;', 't=-t;', ''], [1, 1, 16, 16, 1, 1, 0, 0]],
  ['fractional scroll with wrap and blend, nearest', ['x=x+t;y=y+t*0.5;alpha=0.6;', 't=t+0.025;', 't=-t;', ''], [0, 1, 16, 16, 1, 1, 0, 0]],
  ['doubling with wrap', ['d=d*2;', '', '', ''], [1, 0, 16, 16, 0, 1, 0, 0]],
  ['doubling with wrap, nearest', ['d=d*2;', '', '', ''], [0, 0, 16, 16, 0, 1, 0, 0]],
  ['tripling, nearest clamp', ['x=x*3-t;y=y*3+t;alpha=-.1+cos(t)*.4;', 't=t+0.03;', '', ''], [0, 1, 1, 1, 1, 0, 0, 0]],
  ['tripling, nearest wrap', ['x=x+(x*2-t*.5);y=y+(y*2+t*.5);alpha=-.1+cos(t)*.4;', 't=t+0.2*b;', '', ''], [0, 1, 1, 1, 1, 1, 0, 0]],
  ['constant coordinate on the seam', ['x=-1;y=y;', '', '', ''], [1, 1, 4, 4, 0, 1, 0, 0]],
  ['constant coordinate on the seam, whole frame', ['x=-1;y=-1;', '', '', ''], [1, 1, 4, 4, 0, 1, 0, 0]],
  ['constant alpha levels', ['alpha=0.2+0.2*t;d=d*0.9;', 't=(t+1)%4;', '', ''], [1, 0, 8, 8, 1, 0, 0, 0]],
  ['far outside the frame with wrap', ['x=x*2600+t;y=y*900-300;alpha=0.6;', 't=t+1;', '', ''], [1, 1, 7, 5, 1, 1, 0, 0]],
  ['far outside the frame, nearest clamp', ['x=x*2600+t;y=y*900-300;', 't=t+1;', '', ''], [0, 1, 7, 5, 0, 0, 0, 0]],
] as const) {
  const component = dynamicComponent(scripts, words, 'seam.' + name.length);
  compareGridLane(`boundary ${name}`, decodeAvsDynamicMovement(component.payload), component, 37, 23, 40);
  compareGridLane(`boundary ${name} 64x36`, decodeAvsDynamicMovement(component.payload), component, 64, 36, 12);
}
// Selection rules for the grid lane.
{
  const refusedLeaf = dynamicComponent(cases[0]!.scripts, cases[0]!.words, '1');
  assert.equal(assessRemasteredPreset(preset(refusedLeaf), { gridDynamicMovementPaths: ['1'] }).eligible, true, 'grid selection clears the f32 refusal');
  assert.equal(assessRemasteredPreset(preset(refusedLeaf), { exactDynamicMovementPaths: ['1'], gridDynamicMovementPaths: ['1'] }).eligible, false, 'one leaf cannot use two lanes');
  for (const [label, words] of [['saved-buffer source', [1, 0, 8, 8, 0, 0, 1, 0]], ['no-move mode', [1, 0, 8, 8, 1, 0, 0, 1]], ['no-move mode with the nearest flag', [0, 0, 8, 8, 0, 0, 2, 1]],
    ['nearest sampling', [0, 0, 8, 8, 0, 0, 0, 0]], ['nearest sampling of a saved buffer', [0, 0, 8, 8, 0, 0, 1, 0]]] as const) {
    assert.equal(assessRemasteredPreset(preset(dynamicComponent(['d=d*0.9;', '', '', ''], words, '1')), { gridDynamicMovementPaths: ['1'] }).eligible, true, `grid lane accepts ${label}`);
  }
  for (const [label, words] of [['buffer 9', [1, 0, 8, 8, 0, 0, 9, 0]], ['buffer -1', [1, 0, 8, 8, 0, 0, -1, 0]]] as const) {
    const assessment = assessRemasteredPreset(preset(dynamicComponent(['d=d*0.9;', '', '', ''], words, '1')), { gridDynamicMovementPaths: ['1'] });
    assert.equal(assessment.eligible, false, `grid lane refuses ${label}`);
    assert.match(assessment.reasons.join(';'), /^1: grid Dynamic Movement/, `grid refusal names its own gate for ${label}`);
  }
  // Assembled runtime on the recording device: the grid lane shares the exact
  // lane's generator, so script phases, RNG draws and registers match classic.
  const scope = { ...leaf(36, 'g.scope'), payload: scriptPayload(['', 't=t+1;reg00=t;reg03=rand(1000);', '', 'n=0;t=10;'], [2, 1, 0xffffff, 0]) };
  const gridLeaf = dynamicComponent(['x=x+(rand(100)-50)*0.0004+reg00*0.00001;q=q+1;', 'reg01=q;reg02=rand(77);', 'reg04=reg04+1;', 'reg05=5;'], [1, 1, 5, 5, 0, 0, 0, 0], 'g.grid');
  const exactLeaf = dynamicComponent(['d=d*(0.9+0.1*getosc(0.2,0,0));', 'reg06=reg06+2;', '', ''], [1, 0, 4, 4, 0, 0, 0, 0], 'g.exact');
  const ast = preset(scope, gridLeaf, exactLeaf);
  const lanes = { exactDynamicMovementPaths: ['g.exact'], gridDynamicMovementPaths: ['g.grid'] };
  let resident = compileRemasteredPreset(recording.graph, ast, 8, 6, lanes);
  const classic = new AvsCompatibilityRuntime(ast, 8, 6);
  classic.render(undefined, true);
  for (let frame = 0; frame < 40; frame++) {
    const width = frame < 17 ? 8 : 12;
    if (frame === 17) {
      const state = resident.detachStateForResize(); resident.destroy();
      assert.throws(() => compileRemasteredPreset(recording.graph, ast, width, 6, { state, gridDynamicMovementPaths: [] }), /selection changed/, 'resize cannot change the grid selection');
      resident = compileRemasteredPreset(recording.graph, ast, width, 6, { state, ...lanes });
      classic.resize(width, 6);
    }
    const audio = audioFrame(frame);
    classic.render(audio); resident.update(audio);
    assert.deepEqual(resident.global.registers, classic.registry.eelGlobal.registers, `assembled grid-lane register parity frame ${frame}`);
    recording.encode(resident, width, 6);
    comparisons++;
  }
  resident.destroy();
}
// Actual leaves through the grid lane, when the collection is present.
const actualGrid: ReadonlyArray<readonly [string, string, readonly string[]]> = [
  ['.local/remastered/manifest.json', 'bd4fee11', ['3.4', '4']],
  ['.local/remastered-five-star/manifest.json', 'dcaf6dec', ['2.1', '5']],
  ['.local/remastered-five-star/manifest.json', '9d3abece', ['2']],
  ['.local/remastered-five-star/manifest.json', '55f5e298', ['1.1.4', '1.1.5', '6']],
  ['.local/remastered-five-star/manifest.json', '40afd256', ['14']],
  ['.local/remastered-five-star/manifest.json', '749477ec', ['2.2']],
  // Nearest-sampled leaves, which the lane accepts since family B.
  ['.local/remastered-five-star/manifest.json', '53c32512', ['2.1.3', '4']],
  ['.local/remastered-five-star/manifest.json', 'd88eec27', ['4']],
  ['.local/remastered-five-star/manifest.json', 'cb6ff13c', ['3.1.2', '3.2', '5']],
];
let actualGridLeaves = 0;
for (const [manifestPath, prefix, paths] of actualGrid) {
  if (!existsSync(resolve(manifestPath))) continue;
  const entry = JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory.find((item: { sourceSha256: string }) => item.sourceSha256.startsWith(prefix));
  if (!entry || !existsSync(entry.sourcePath)) continue;
  const ast = parseAvsPreset(readFileSync(entry.sourcePath));
  const assessment = assessRemasteredPreset(ast, { gridDynamicMovementPaths: paths });
  for (const path of paths) {
    assert.ok(!assessment.reasons.some(reason => reason.startsWith(path + ':')), `${prefix}: ${path} is accepted by the grid lane`);
    const component = find(ast.components, path)!;
    compareGridLane(`${prefix} ${path}`, decodeAvsDynamicMovement(component.payload), component, 96, 54, 60);
    if (path === '1.1.4') compareGridLane(`${prefix} ${path} 320x180`, decodeAvsDynamicMovement(component.payload), component, 320, 180, 30);
    actualGridLeaves++;
  }
}

console.log(`remastered-exact-dm-check: PASS (65536 table pairs; ${cases.length} refused-script cases; ${comparisons} frame comparisons; ` +
  `${actualLeaves} actual exact-lane leaves in ${actualPresets} local presets${actualPresets ? '' : ' (collection absent, skipped)'}; ` +
  `${gridChecks} grid-lane arithmetic checks; ${actualGridLeaves} actual grid-lane leaves; no GPU execution)`);
for (const line of gridStats) console.log('  grid lane ' + line);

function emulate(source: Uint32Array, width: number, map: AvsDynamicMovementGpuMap): Uint32Array {
  const output = new Uint32Array(source.length);
  const table = (a: number, b: number) => AVS_BLEND_TABLE[(a << 8) | b]!;
  for (let index = 0; index < source.length; index++) {
    const offset = map.packed[index * 2]!, extra = map.packed[index * 2 + 1]!;
    let sampled = source[offset]!;
    if (map.bilinear) {
      const fx = extra & 255, fy = (extra >>> 8) & 255;
      const weights = [table(255 - fx, 255 - fy), table(fx, 255 - fy), table(255 - fx, fy), table(fx, fy)];
      const pixels = [source[offset]!, source[offset + 1]!, source[offset + width]!, source[offset + width + 1]!];
      const channel = (shift: number) => pixels.reduce((sum, pixel, sample) => sum + table((pixel >>> shift) & 255, weights[sample]!), 0) & 255;
      sampled = channel(0) | (channel(8) << 8) | (channel(16) << 16);
    }
    if (!map.blend) { output[index] = sampled; continue; }
    const alpha = (extra >>> 16) & 255, inverse = 255 - alpha, current = source[index]!;
    const channel = (shift: number) => table((sampled >>> shift) & 255, alpha) + table((current >>> shift) & 255, inverse);
    output[index] = channel(0) | (channel(8) << 8) | (channel(16) << 16);
  }
  return output;
}
function audioFrame(frame: number): AvsAudioFrame {
  const wave = new Uint8Array(AVS_AUDIO_SAMPLES), spectrum = new Uint8Array(AVS_AUDIO_SAMPLES);
  for (let i = 0; i < AVS_AUDIO_SAMPLES; i++) {
    wave[i] = Math.trunc(Math.sin(i * 0.079 + frame * 0.11) * 110) & 255;
    spectrum[i] = Math.trunc((0.5 + 0.5 * Math.sin(i * 0.04 + frame * 0.09)) * 180);
  }
  const beat = frame % 7 === 3;
  return { waveform: [wave, wave], spectrum: [spectrum, spectrum], beat, beatLevel: beat ? 1 : 0 };
}
function scriptPayload(scripts: readonly string[], words: readonly number[]): Uint8Array {
  const texts = scripts.map(text => new TextEncoder().encode(text + '\0'));
  const bytes = new Uint8Array(1 + texts.reduce((n, text) => n + 4 + text.length, 0) + words.length * 4);
  bytes[0] = 1; let offset = 1;
  const view = new DataView(bytes.buffer);
  for (const text of texts) { view.setInt32(offset, text.length, true); offset += 4; bytes.set(text, offset); offset += text.length; }
  for (const word of words) { view.setInt32(offset, word, true); offset += 4; }
  return bytes;
}
/** floor((value + 2^23) * 2^37) from the IEEE-754 bits, independent of the packer's arithmetic. */
function fixedReference(value: number): bigint {
  const view = new DataView(new ArrayBuffer(8)); view.setFloat64(0, value);
  const bits = view.getBigUint64(0), exponent = Number((bits >> 52n) & 0x7ffn), fraction = bits & ((1n << 52n) - 1n);
  const mantissa = exponent === 0 ? fraction : fraction | (1n << 52n);
  const scale = (exponent === 0 ? 1 : exponent) - 1075 + 37;
  const magnitude = bits >> 63n ? -mantissa : mantissa;
  // BigInt >> floors toward negative infinity, as the packer's Math.floor does.
  return (scale >= 0 ? magnitude << BigInt(scale) : magnitude >> BigInt(-scale)) + (1n << 60n);
}
function leaf(effectId: number, path: string): AvsComponent { return { effectId, apeId: null, payload: new Uint8Array(0), fileOffset: 0, path, children: [], list: null, listCode: null }; }
function dynamicComponent(scripts: readonly string[], words: readonly number[], path: string): AvsComponent { return { ...leaf(43, path), payload: scriptPayload(scripts, words) }; }
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }
function find(components: readonly AvsComponent[], path: string): AvsComponent | null {
  for (const component of components) { if (component.path === path) return component; const nested = find(component.children, path); if (nested) return nested; }
  return null;
}
function deterministicPixels(length: number, seed: number): Uint32Array { const output = new Uint32Array(length); let state = seed; for (let i = 0; i < length; i++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; output[i] = state & 0xffffff; } return output; }
function hashPath(path: string): number { let hash = 0x811c9dc5; for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193); return hash >>> 0; }

/** Records nothing but accepts every GPU call the resident passes make; CPU phase state is what is under test. */
function recordingDevice() {
  const sink = (): any => new Proxy(function () {}, { get: (_target, key) => key === 'then' ? undefined : sink(), apply: () => sink() });
  (globalThis as any).GPUBufferUsage = new Proxy({}, { get: () => 1 });
  (globalThis as any).GPUShaderStage = new Proxy({}, { get: () => 1 });
  (globalThis as any).GPUMapMode = new Proxy({}, { get: () => 1 });
  (globalThis as any).GPUTextureUsage = new Proxy({}, { get: () => 1 });
  const buffer = (descriptor: { size: number }) => ({ size: descriptor.size, destroy() {}, getMappedRange: () => new ArrayBuffer(descriptor.size), unmap() {} });
  const pipeline = () => ({ getBindGroupLayout: () => ({}) });
  const device: any = {
    limits: { maxStorageBufferBindingSize: 1 << 30, maxBufferSize: 1 << 30, maxComputeWorkgroupsPerDimension: 65535 },
    createBuffer: buffer, createShaderModule: () => ({}), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
    createBindGroup: () => ({}), createComputePipeline: pipeline, createRenderPipeline: pipeline, createSampler: () => ({}),
    createTexture: () => ({ createView: () => ({}), destroy() {} }),
    queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
  };
  const pass = () => ({ capability: {}, encode() {}, update() {}, updateFrame() {}, prepare() {}, destroy() {} });
  const graph: any = new Proxy({ compileExternalPass: (factory: (device: GPUDevice) => unknown) => factory(device) }, {
    get: (target: any, key) => key in target ? target[key] : key === 'device' ? device : () => pass(),
  });
  const encoder: any = { copyBufferToBuffer() {}, clearBuffer() {}, beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
  void sink;
  return { graph, encode(resident: { encode(context: any): void }, width: number, height: number) {
    const target = buffer({ size: width * height * 4 });
    resident.encode({ device, encoder, width, height, source: target, target });
  } };
}
