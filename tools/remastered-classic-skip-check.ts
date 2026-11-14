// CPU parity for components the classic engine does not draw (family N).
// The classic executor counts a component with no handler as unsupported and
// moves on, so the original already plays without it. The resident path must
// skip exactly those components, derived from the classic registry itself:
//   1. the skip set equals the registry's missing handlers, in both directions;
//   2. an assembled classic run and the resident CPU state stay in step around
//      skipped leaves (registers, beat, line state, the unsupported count),
//      across lists, beat gates, list scripts and two resizes;
//   3. a handler added to the classic registry ends the skip: the gate refuses
//      the effect until the resident path draws it.
// It also covers the two Movement cases the last 15 presets carry: a script
// the shared compiler cannot compile (`sigmoid`), which the classic handler
// draws as the identity table, and built-in Movement 1, whose random table
// continues the component's stream across rebuilds.
// The resident runtime runs on a recording device (no shader); pixels are
// compared by the assembled browser comparison.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AVS_AUDIO_SAMPLES, AvsCompatibilityRuntime, createAvsCompatibilityRegistry, parseAvsPreset, type AvsAudioFrame, type AvsComponent, type AvsPresetAst } from '../src/avs/index.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { registerAvsSuperScope } from '../src/avs/effects/superscope.ts';
import {
  assessExactAvsMovementTable, buildExactAvsMovementGpuMap, buildRandomAvsMovementGpuMap, createAvsRandomMovementState,
  decodeAvsMovement, registerAvsMovement, type AvsStaticMovementGpuMap,
} from '../src/avs/effects/movement.ts';
import { assessRemasteredPreset, compileRemasteredPreset, remasteredClassicRegistry, type RemasteredClassicRegistry } from '../src/avs/remastered-runtime.ts';

function leaf(effectId: number, path: string, payload = new Uint8Array(0), apeId: string | null = null): AvsComponent { return { effectId, apeId, payload, fileOffset: 0, path, children: [], list: null, listCode: null }; }
const ape = (apeId: string, path: string): AvsComponent => leaf(16384, path, new Uint8Array(8), apeId);
function words(values: readonly number[]): Uint8Array { const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer); values.forEach((value, index) => view.setInt32(index * 4, value, true)); return bytes; }
/** A SuperScope that counts its frames in one register and the beats it sees in the next. */
function counter(path: string, register: number): AvsComponent {
  const a = String(register).padStart(2, '0'), b = String(register + 1).padStart(2, '0');
  const texts = ['x=0;y=0;', `reg${a}=reg${a}+1;reg${b}=reg${b}+b;`, '', 'n=1;'].map(s => new TextEncoder().encode(s + '\0'));
  const payload = new Uint8Array(1 + texts.reduce((n, s) => n + s.length + 4, 0) + 20);
  const view = new DataView(payload.buffer); let pos = 1; payload[0] = 1;
  for (const text of texts) { view.setUint32(pos, text.length, true); pos += 4; payload.set(text, pos); pos += text.length; }
  for (const value of [2, 1, 0xffffff, 0, 0]) { view.setInt32(pos, value, true); pos += 4; }
  return leaf(36, path, payload);
}
interface ListOptions { enabled?: boolean; input?: number; output?: number; clear?: boolean; beatFrames?: number; frame?: string }
function list(path: string, children: AvsComponent[], options: ListOptions = {}): AvsComponent {
  return { ...leaf(0xfffffffe, path), children,
    list: { mode: 0, byteLength: 0, enabled: options.enabled ?? true, clearEveryFrame: options.clear ?? false, inputBlendMode: options.input ?? 1, outputBlendMode: options.output ?? 1,
      inputBlendValue: 128, outputBlendValue: 128, inputBuffer: 0, outputBuffer: 0, inputInvert: false, outputInvert: false,
      beatRender: options.beatFrames !== undefined, beatRenderFrames: options.beatFrames ?? 1 },
    listCode: options.frame !== undefined ? { enabled: true, init: '', frame: options.frame, raw: new Uint8Array() } : null } as AvsComponent;
}
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }
function audioFrame(frame: number, beats: (frame: number) => boolean): AvsAudioFrame {
  const wave = new Uint8Array(AVS_AUDIO_SAMPLES), spectrum = new Uint8Array(AVS_AUDIO_SAMPLES);
  for (let i = 0; i < AVS_AUDIO_SAMPLES; i++) { wave[i] = Math.trunc(Math.sin(i * 0.079 + frame * 0.11) * 110) & 255; spectrum[i] = Math.trunc((0.5 + 0.5 * Math.sin(i * 0.04 + frame * 0.09)) * 180); }
  const beat = beats(frame);
  return { waveform: [wave, wave], spectrum: [spectrum, spectrum], beat, beatLevel: beat ? 1 : 0 };
}
const recording = recordingDevice();
const compat = createAvsCompatibilityRegistry();
const hasHandler = (registry: RemasteredClassicRegistry, component: AvsComponent): boolean => Boolean(registry.handler(component));
/** Leaves in lists that can render which the registry has no handler for, in component order: what the gate must report. */
function missing(components: readonly AvsComponent[], registry: RemasteredClassicRegistry): string[] {
  const result: string[] = [];
  const walk = (nodes: readonly AvsComponent[]): void => { for (const node of nodes) {
    if (node.list) { if (node.list.enabled || node.list.beatRender || node.listCode?.enabled) walk(node.children); continue; }
    if (!hasHandler(registry, node)) result.push(node.path);
  } };
  walk(components);
  return result;
}

// 1. The skip set is the registry's missing handlers.
const APE_IDS = ['Holden04: Video Delay', 'FunkyFX FyrewurX v1', 'Trans: Normalise', 'Nullsoft Tut0: BOX', 'Holden03: Convolution Filter', 'Color Map', 'Texer', 'Acko.net: Texer II',
  'Channel Shift', 'Multiplier', 'Multi Filter', 'Jheriko: Global', 'Winamp AddBorders APE', 'Nobody Wrote This APE'];
const missingBuiltins: number[] = [], missingApes: string[] = [];
let gateCases = 0;
for (let effectId = -1; effectId <= 64; effectId++) {
  const subject = leaf(effectId, '2');
  const assessment = assessRemasteredPreset(preset(counter('1', 0), subject, counter('3', 2)));
  const skipped = assessment.skipped.some(entry => entry.path === '2');
  assert.equal(skipped, !hasHandler(compat, subject), `built-in ${effectId}: skipped exactly when the classic registry has no handler`);
  assert.equal(assessment.skipped.length, skipped ? 1 : 0, `built-in ${effectId}: nothing else is skipped`);
  if (skipped) {
    assert.equal(assessment.eligible, true, `built-in ${effectId}: a skipped leaf does not block`);
    assert.deepEqual(assessment.skipped[0], { path: '2', effectId, apeId: null }, `built-in ${effectId}: reported with its identity`);
    if (effectId >= 0 && effectId <= 45) missingBuiltins.push(effectId);
  }
  gateCases++;
}
for (const apeId of APE_IDS) {
  const subject = ape(apeId, '2');
  const assessment = assessRemasteredPreset(preset(counter('1', 0), subject));
  const skipped = assessment.skipped.some(entry => entry.path === '2' && entry.apeId === apeId);
  assert.equal(skipped, !hasHandler(compat, subject), `${apeId}: skipped exactly when the classic registry has no handler`);
  if (skipped) { assert.equal(assessment.eligible, true, `${apeId}: a skipped APE does not block`); missingApes.push(apeId); }
  gateCases++;
}
assert.equal(remasteredClassicRegistry(), remasteredClassicRegistry(), 'one default registry');
// A list that never renders is not judged, so nothing in it is reported; gated and scripted lists are.
assert.deepEqual(assessRemasteredPreset(preset(list('1', [leaf(999, '1.1')], { enabled: false }))).skipped, [], 'a list that never renders reports no skip');
assert.deepEqual(assessRemasteredPreset(preset(list('1', [leaf(999, '1.1')], { enabled: false, beatFrames: 4 }))).skipped.map(entry => entry.path), ['1.1'], 'a beat-gated list reports its skip');

// 3. A handler added to the classic registry ends the skip, in the gate and in the runtime.
{
  const subjects: ReadonlyArray<readonly [string, AvsComponent, (registry: AvsEffectRegistry) => void, RegExp]> = [
    ['Timescope', leaf(39, '2', words([1, 64, 0, 0, 0, 128])), registry => registry.registerBuiltin(39, () => undefined), /^2: unsupported renderer 39$/],
    ['Dot Plane', leaf(1, '2', words([16, 255, 0, 0, 0, 0])), registry => registry.registerBuiltin(1, () => undefined), /^2: unsupported renderer 1$/],
    ['Video Delay', ape('Holden04: Video Delay', '2'), registry => registry.registerApe('Holden04: Video Delay', () => undefined), /^2: unsupported APE Holden04: Video Delay$/],
    ['FyrewurX', ape('FunkyFX FyrewurX v1', '2'), registry => registry.registerApe('FunkyFX FyrewurX v1', () => undefined), /^2: unsupported APE FunkyFX FyrewurX v1$/],
  ];
  for (const [name, subject, add, reason] of subjects) {
    const ast = preset(counter('1', 0), subject, counter('3', 2));
    assert.equal(assessRemasteredPreset(ast).eligible, true, `${name}: skipped today`);
    const extended = createAvsCompatibilityRegistry(); add(extended);
    const refused = assessRemasteredPreset(ast, { classicRegistry: extended });
    assert.equal(refused.eligible, false, `${name}: refused once the classic registry draws it`);
    assert.deepEqual(refused.skipped, [], `${name}: no longer reported as skipped`);
    assert.match(refused.reasons.join('; '), reason, `${name}: named in the refusal`);
    assert.throws(() => compileRemasteredPreset(recording.graph, ast, 24, 14, { classicRegistry: extended }), /REMASTERED rejected/, `${name}: the runtime refuses it too`);
    gateCases++;
  }
}

// 2. Assembled runs: the classic runtime and the resident CPU state, frame by frame.
let frames = 0, cases = 0, skippedVisits = 0;
function run(label: string, ast: AvsPresetAst, beats: (frame: number) => boolean, options: { lanes?: object; frameCount?: number; registry?: () => AvsEffectRegistry } = {}): void {
  const lanes = options.lanes ?? {}, frameCount = options.frameCount ?? 90;
  let ticks = 0;
  const makeRandom = () => { let state = 0x12345678; return (maximum: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % Math.max(1, maximum); }; };
  const registry = options.registry ? options.registry() : registerAvsBeatParticleEffects(createAvsCompatibilityRegistry({ randomInt: makeRandom() }), { now: () => ticks });
  const assessment = assessRemasteredPreset(ast, { ...lanes, classicRegistry: registry });
  assert.equal(assessment.eligible, true, `${label}: eligible (${assessment.reasons.join('; ')})`);
  assert.deepEqual(assessment.skipped.map(entry => entry.path), missing(ast.components, registry), `${label}: the gate reports the registry's missing handlers`);
  let [width, height] = [24, 14];
  const classic = new AvsCompatibilityRuntime(ast, width, height, registry);
  const warmup = classic.render(undefined, true).stats.unsupported;
  let resident = compileRemasteredPreset(recording.graph, ast, width, height, { ...lanes, randomInt: makeRandom(), now: () => ticks, classicRegistry: registry });
  assert.equal(resident.unsupported, warmup, `${label}: unsupported count of the preinit frame`);
  for (let frame = 0; frame < frameCount; frame++) {
    if (frame === 31 || frame === 58) {
      [width, height] = frame === 31 ? [32, 18] : [24, 14];
      const state = resident.detachStateForResize(); resident.destroy();
      resident = compileRemasteredPreset(recording.graph, ast, width, height, { state, ...lanes });
      classic.resize(width, height);
    }
    ticks = frame * 1000 / 60;
    const audio = audioFrame(frame, beats);
    const unsupported = classic.render(audio).stats.unsupported; resident.update(audio);
    assert.deepEqual(resident.global.registers, registry.eelGlobal.registers, `${label}: registers after frame ${frame}`);
    assert.equal(resident.unsupported, unsupported, `${label}: unsupported count in frame ${frame}`);
    skippedVisits += unsupported;
    recording.encode(resident, width, height);
    frames++;
  }
  resident.destroy(); cases++;
}
const SKIPPED = (): AvsComponent[] => [leaf(1, 'x', words([16, 255, 0, 0, 0, 0])), leaf(2, 'x'), leaf(13, 'x'), leaf(39, 'x', words([1, 64, 0, 0, 0, 128])),
  ape('Holden04: Video Delay', 'x'), ape('FunkyFX FyrewurX v1', 'x'), ape('Trans: Normalise', 'x'), ape('Nullsoft Tut0: BOX', 'x')];
const at = (component: AvsComponent, path: string): AvsComponent => ({ ...component, path });
const patterns: ReadonlyArray<readonly [string, (frame: number) => boolean]> = [
  ['no beats', () => false], ['every 7th frame', frame => frame % 7 === 3], ['every frame', () => true], ['sparse', frame => frame === 5 || frame === 40 || frame === 41 || frame === 70],
];
for (const [name, beats] of patterns) {
  for (const [index, subject] of SKIPPED().entries()) {
    const id = subject.apeId ?? `built-in ${subject.effectId}`;
    run(`${id} at the root / ${name}`, preset(counter('1', 0), at(subject, '2'), counter('3', 2)), beats);
    run(`${id} first and last / ${name}`, preset(at(subject, '1'), counter('2', 0), at(subject, '3')), beats);
    run(`${id} in a direct list / ${name}`, preset(list('1', [counter('1.1', 0), at(subject, '1.2'), counter('1.3', 2)]), counter('2', 4)), beats);
    run(`${id} in a blended list / ${name}`, preset(list('1', [at(subject, '1.1'), counter('1.2', 0)], { input: 0, output: 2, clear: index % 2 === 0 }), counter('2', 2)), beats);
    run(`${id} in a beat-gated list / ${name}`, preset(counter('1', 0), list('2', [at(subject, '2.1'), counter('2.2', 2), at(subject, '2.3')], { enabled: false, beatFrames: 3, input: 10, output: 10 }), counter('3', 4)), beats);
    run(`${id} in a scripted list / ${name}`, preset(list('1', [at(subject, '1.1'), counter('1.2', 0)], { frame: 't=t+1;enabled=below(t%5,3);beat=bnot(beat);reg20=t;' }), counter('2', 2)), beats);
    run(`${id} alone in a list / ${name}`, preset(list('1', [at(subject, '1.1')], { input: 0, output: 1 }), counter('2', 0)), beats);
  }
  // Neighbours that carry state past a skipped leaf: line mode, a beat override, and every skipped kind in one list.
  run(`line mode and Custom BPM around skips / ${name}`, preset(leaf(40, '1', words([0x80010002 | 0])), at(SKIPPED()[0]!, '2'), leaf(33, '3', words([1, 0, 1, 0, 500, 4])),
    at(SKIPPED()[4]!, '4'), counter('5', 0), list('6', [at(SKIPPED()[3]!, '6.1'), counter('6.2', 2)], { enabled: false, beatFrames: 2 }), counter('7', 4)), beats);
  run(`every skipped kind together / ${name}`, preset(list('1', [...SKIPPED().map((subject, index) => at(subject, `1.${index + 1}`)), counter('1.9', 0)], { input: 0, output: 1 }),
    ...SKIPPED().map((subject, index) => at(subject, String(index + 2))), counter('10', 2)), beats);
  // The skip follows whatever registry plays the original, not a list: a registry that only knows SuperScope skips
  // the Clear Screen and the Fade Out the full one draws, and the two engines still agree.
  run(`sparse registry / ${name}`, preset(counter('1', 0), leaf(25, '2', words([1, 0, 0, 0, 0])), leaf(3, '3', words([16, 0])), list('4', [counter('4.1', 2), leaf(6, '4.2', words([1]))]), counter('5', 4)), beats,
    { registry: () => registerAvsSuperScope(new AvsEffectRegistry()) });
}

// The actual 15 presets, when a local preset collection is present.
const FAMILY = ['e0465e99', '1da7fc2a', '5941c08b', '43051fa5', '7003f471', 'edcc1d9b', '19f8f4ea', 'ab4bec1b', '92c4b905', '2a4a4900', '2e25d8f7', '8574f905', '10d2f3e7', 'c56da75b', '95d63d9f'];
let actualPresets = 0, actualSkipped = 0;
const actualNames = new Set<string>();
for (const manifestPath of ['.local/remastered/manifest.json', '.local/remastered-four-star/manifest.json', '.local/remastered-five-star/manifest.json']) {
  if (!existsSync(resolve(manifestPath))) continue;
  for (const entry of JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory as Array<{ sourcePath: string; sourceSha256: string; name: string }>) {
    if (!FAMILY.some(prefix => entry.sourceSha256.startsWith(prefix)) || !existsSync(entry.sourcePath)) continue;
    const ast = parseAvsPreset(readFileSync(entry.sourcePath));
    const grid: string[] = [], movement: string[] = [];
    const walk = (nodes: readonly AvsComponent[]): void => { for (const node of nodes) {
      if (node.list) { if (node.list.enabled || node.list.beatRender || node.listCode?.enabled) walk(node.children); continue; }
      if (node.apeId) continue;
      if (node.effectId === 43) grid.push(node.path);
      if (node.effectId === 15 && decodeAvsMovement(node.payload).effect === 32767) movement.push(node.path);
    } };
    walk(ast.components);
    const lanes = { ...(grid.length ? { gridDynamicMovementPaths: grid } : {}), ...(movement.length ? { exactMovementPaths: movement } : {}) };
    const assessment = assessRemasteredPreset(ast, lanes);
    assert.equal(assessment.eligible, true, `${entry.name}: eligible (${assessment.reasons.join('; ')})`);
    assert.ok(assessment.skipped.length > 0, `${entry.name}: has a component the classic engine does not draw`);
    for (const skipped of assessment.skipped) actualNames.add(skipped.apeId ?? `built-in ${skipped.effectId}`);
    run(`${entry.sourceSha256.slice(0, 8)} ${entry.name}`, ast, frame => frame % 11 === 4, { lanes, frameCount: 80 });
    actualPresets++; actualSkipped += assessment.skipped.length;
  }
}

// Movement. The exact GPU Movement pass's sampler, as tools/remastered-exact-movement-check.ts emulates it.
const blank = new Uint8Array(576);
const silence: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
const lineState = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
let seed = 0x0badc0de;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
const pixels = (count: number) => Uint32Array.from({ length: count }, () => random() & 0xffffff);
function inverse(source: Uint32Array, width: number, map: AvsStaticMovementGpuMap): Uint32Array {
  const destination = new Uint32Array(source.length);
  const table = (first: number, second: number): number => Math.trunc((first / 255) * second);
  for (let index = 0; index < source.length; index++) {
    const packed = map.packedCoordinates[index]!, offset = packed & 0x003fffff;
    let sampled = source[offset]!;
    if (map.bilinear) {
      const key = packed >>> 22, xPart = (key >>> 5) << 3, yPart = (key & 31) << 3;
      const weights = [table(255 - xPart, 255 - yPart), table(xPart, 255 - yPart), table(255 - xPart, yPart), table(xPart, yPart)];
      const samples = [source[offset]!, source[offset + 1]!, source[offset + width]!, source[offset + width + 1]!];
      const channel = (shift: number): number => samples.reduce((sum, pixel, sample) => sum + table((pixel >>> shift) & 255, weights[sample]!), 0) & 255;
      sampled = channel(0) | (channel(8) << 8) | (channel(16) << 16);
    }
    destination[index] = map.blend ? ((source[index]! >>> 1) & 0x007f7f7f) + ((sampled >>> 1) & 0x007f7f7f) : sampled;
  }
  return destination;
}
/** The forward scatter of family D's pass: a per-channel maximum into the mapped pixel, over a copy of the source when blending. */
function forward(source: Uint32Array, map: AvsStaticMovementGpuMap): Uint32Array {
  const output = map.blend ? source.slice() : new Uint32Array(source.length);
  const maximum = (a: number, b: number): number => Math.max(a & 255, b & 255) | (Math.max((a >>> 8) & 255, (b >>> 8) & 255) << 8) | (Math.max((a >>> 16) & 255, (b >>> 16) & 255) << 16);
  for (let index = 0; index < source.length; index++) { const destination = map.packedCoordinates[index]! & 0x003fffff; output[destination] = maximum(source[index]!, output[destination]!); }
  if (map.blend) for (let index = 0; index < output.length; index++) output[index] = (((output[index]! >>> 1) & 0x007f7f7f) + ((source[index]! >>> 1) & 0x007f7f7f)) & 0x00ffffff;
  return output;
}
function customMovement(path: string, script: string, flags: { blend?: boolean; subpixel?: boolean; wrap?: boolean; rectangular?: boolean } = {}): AvsComponent {
  const text = new TextEncoder().encode(script + '\0');
  const payload = new Uint8Array(4 + 1 + 4 + text.length + 20), view = new DataView(payload.buffer);
  view.setInt32(0, 32767, true); payload[4] = 1; view.setInt32(5, text.length, true); payload.set(text, 9);
  const tail = 9 + text.length;
  view.setInt32(tail, flags.blend ? 1 : 0, true); view.setInt32(tail + 8, flags.rectangular ? 1 : 0, true);
  view.setInt32(tail + 12, flags.subpixel === false ? 0 : 1, true); view.setInt32(tail + 16, flags.wrap ? 1 : 0, true);
  return leaf(15, path, payload);
}
let movementFrames = 0;
// A script the shared compiler does not know: no program, so the classic handler draws the identity table.
const SIGMOID = ['r=r*1.075-sigmoid(d-atan(x/x),r*4.75)', 'rt=rt+rt*r+sin(x); r=r+1.25/sigmoid(15,uy)+cos(sqrt(d))/sin(r)-15; asx=asx+ghr; jk=cj+12; qut=nl+f; w=g*po; ci'];
for (const [index, script] of SIGMOID.entries()) for (const subpixel of [true, false]) for (const wrap of [true, false]) for (const blend of [false, true]) {
  const subject = customMovement(`s.${index}`, script, { subpixel, wrap, blend }), config = decodeAvsMovement(subject.payload);
  const label = `sigmoid script ${index} subpixel ${subpixel} wrap ${wrap} blend ${blend}`;
  assert.equal(assessExactAvsMovementTable(config).eligible, true, `${label}: the exact table admits it`);
  assert.equal(assessRemasteredPreset(preset(subject), { exactMovementPaths: [subject.path] }).eligible, true, `${label}: eligible on the exact table`);
  const handler = registerAvsMovement(new AvsEffectRegistry(), new AvsEelGlobalState()).handler(subject)!;
  const residentGlobal = new AvsEelGlobalState();
  for (const [width, height] of [[37, 23], [64, 36], [37, 23]] as const) {
    const map = buildExactAvsMovementGpuMap(config, width, height, residentGlobal, subject.path);
    assert.ok(map, `${label}: map`);
    assert.ok(map.packedCoordinates.every((packed, pixel) => packed === pixel), `${label}: the identity table at ${width}x${height}`);
    for (let frame = 0; frame < 2; frame++) {
      const source = pixels(width * height), input = new AvsFramebuffer(width, height, source.slice()), output = new AvsFramebuffer(width, height);
      const result = handler({ component: subject, input, output, audio: silence, beat: frame === 1, preinit: false, line: lineState, buffers: new AvsBufferBank() });
      assert.deepEqual(inverse(source, width, map), result?.swap ? output.pixels : input.pixels, `${label}: ${width}x${height} frame ${frame}`);
      movementFrames++;
    }
  }
}
// Built-in Movement 1: random one-pixel offsets from the component's own stream, which carries on across rebuilds.
for (const path of ['5', '2.7', '11']) for (const sourceMapped of [0, 1, 2, 3]) for (const blend of [false, true]) {
  const subject = leaf(15, path, words([1, blend ? 1 : 0, sourceMapped, 0, 0, 0])), config = decodeAvsMovement(subject.payload);
  const label = `Movement 1 at ${path} sourceMapped ${sourceMapped} blend ${blend}`;
  assert.equal(config.effect, 1, `${label}: decoded`);
  const handler = registerAvsMovement(new AvsEffectRegistry(), new AvsEelGlobalState()).handler(subject)!;
  const state = createAvsRandomMovementState(path);
  let mode = sourceMapped, previous: AvsStaticMovementGpuMap | null = null, previousSize = '';
  // Preinit builds the first table without drawing; later sizes build when the handler first runs at them.
  handler({ component: subject, input: new AvsFramebuffer(37, 23), output: new AvsFramebuffer(37, 23), audio: silence, beat: false, preinit: true, line: lineState, buffers: new AvsBufferBank() });
  for (const [width, height] of [[37, 23], [64, 36], [37, 23], [37, 23], [20, 51], [64, 36]] as const) {
    // The table is the same whichever way it is drawn, so the resident path builds it from the inverse form.
    const map = buildRandomAvsMovementGpuMap({ ...config, sourceMapped: 0 }, width, height, state);
    assert.ok(map, `${label}: map`);
    if (previousSize === `${width}x${height}`) assert.equal(map, previous, `${label}: the same size keeps its table`);
    else if (previous && previous.packedCoordinates.length === map.packedCoordinates.length) assert.notDeepEqual(map.packedCoordinates, previous.packedCoordinates, `${label}: a rebuild continues the stream`);
    previous = map; previousSize = `${width}x${height}`;
    assert.equal(map.bilinear, false, `${label}: never bilinear`);
    for (let frame = 0; frame < 4; frame++) {
      const beat = frame % 2 === 1;
      const source = pixels(width * height), input = new AvsFramebuffer(width, height, source.slice()), output = new AvsFramebuffer(width, height);
      const result = handler({ component: subject, input, output, audio: silence, beat, preinit: false, line: lineState, buffers: new AvsBufferBank() });
      if ((mode & 2) !== 0 && beat) mode ^= 1;
      assert.deepEqual((mode & 1) !== 0 ? forward(source, map) : inverse(source, width, map), result?.swap ? output.pixels : input.pixels, `${label}: ${width}x${height} frame ${frame}`);
      movementFrames++;
    }
  }
  const twin = createAvsRandomMovementState(path);
  assert.deepEqual(buildRandomAvsMovementGpuMap(config, 37, 23, twin)!.packedCoordinates, buildRandomAvsMovementGpuMap(config, 37, 23, createAvsRandomMovementState(path))!.packedCoordinates, `${label}: a fresh load repeats the first table`);
}
{
  const fuzz = (path: string, sourceMapped = 0): AvsComponent => leaf(15, path, words([1, 0, sourceMapped, 0, 0, 0]));
  assert.equal(buildRandomAvsMovementGpuMap(decodeAvsMovement(words([5, 0, 0, 0, 1, 0])), 8, 8, createAvsRandomMovementState('1')), null, 'the random table is for Movement 1 only');
  for (const sourceMapped of [0, 1, 2, 3]) assert.equal(assessRemasteredPreset(preset(fuzz('1', sourceMapped))).eligible, true, `Movement 1 at the root, source mapping ${sourceMapped}`);
  assert.equal(assessRemasteredPreset(preset(list('1', [list('1.1', [fuzz('1.1.1')], { input: 0, output: 2 })]))).eligible, true, 'Movement 1 in lists that always render');
  assert.equal(assessRemasteredPreset(preset(list('1', [fuzz('1.1')], { enabled: true, beatFrames: 4 }))).eligible, true, 'Movement 1 in a switched-on list with a beat gate, which always renders');
  for (const [name, options] of [['beat-gated', { enabled: false, beatFrames: 4 }], ['scripted', { frame: 'enabled=beat;' }]] as const) {
    const refused = assessRemasteredPreset(preset(list('1', [list('1.1', [fuzz('1.1.1')])], options)));
    assert.equal(refused.eligible, false, `Movement 1 under a ${name} list is refused`);
    assert.match(refused.reasons.join('; '), /^1\.1\.1: random Movement inside a list that can be skipped/, `Movement 1 under a ${name} list: reason`);
  }
  assert.equal(assessRemasteredPreset(preset(fuzz('1')), { exactMovementPaths: ['1'] }).eligible, false, 'the exact table lane is not for Movement 1');
  // Through the runtime: the table for a size is drawn once and survives a resize away and back.
  const ast = preset(fuzz('1'), counter('2', 0));
  let resident = compileRemasteredPreset(recording.graph, ast, 24, 14);
  const tables: AvsStaticMovementGpuMap[] = [];
  for (const [width, height] of [[32, 18], [24, 14], [32, 18]] as const) {
    resident.update(silence); recording.encode(resident, resident.width, resident.height);
    const state = resident.detachStateForResize(); resident.destroy();
    tables.push(state.randomMovements.get('1')!.map!);
    resident = compileRemasteredPreset(recording.graph, ast, width, height, { state });
  }
  const expected = createAvsRandomMovementState('1'), config = decodeAvsMovement(fuzz('1').payload);
  assert.deepEqual(tables[0]!.packedCoordinates, buildRandomAvsMovementGpuMap(config, 24, 14, expected)!.packedCoordinates, 'runtime: first table');
  assert.deepEqual(tables[1]!.packedCoordinates, buildRandomAvsMovementGpuMap(config, 32, 18, expected)!.packedCoordinates, 'runtime: table after the first resize');
  assert.deepEqual(tables[2]!.packedCoordinates, buildRandomAvsMovementGpuMap(config, 24, 14, expected)!.packedCoordinates, 'runtime: table after the second resize');
  resident.destroy();
}

console.log(`remastered-classic-skip-check: PASS (${gateCases} gate cases; built-ins 0 to 45 the classic registry has no handler for: ${missingBuiltins.join(', ')}; ` +
  `APEs of the test list without one: ${missingApes.join(', ')}; ${cases} assembled presets, ${frames} frames of register and unsupported-count parity with the classic runtime, ` +
  `${skippedVisits} skipped visits, two resizes each; ${actualPresets} actual presets with ${actualSkipped} skipped components` +
  `${actualPresets ? ` (${[...actualNames].sort().join(', ')})` : ' (collection absent)'}; ${movementFrames} Movement frames against the classic handler; no GPU execution)`);

/** Records nothing but accepts every GPU call the resident passes make; CPU phase state is what is under test. */
function recordingDevice() {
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
    createCommandEncoder: () => ({ copyBufferToBuffer() {}, clearBuffer() {}, beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} }), finish: () => ({}) }),
  };
  const pass = () => ({ capability: {}, encode() {}, update() {}, updateFrame() {}, prepare() {}, destroy() {} });
  const graph: any = new Proxy({ compileExternalPass: (factory: (device: GPUDevice) => unknown) => factory(device) }, {
    get: (target: any, key) => key in target ? target[key] : key === 'device' ? device : () => pass(),
  });
  const encoder: any = { copyBufferToBuffer() {}, clearBuffer() {}, beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, dispatchWorkgroupsIndirect() {}, end() {} }) };
  return { graph, encode(resident: { encode(context: any): void }, width: number, height: number) {
    const source = buffer({ size: width * height * 4 }), target = buffer({ size: width * height * 4 });
    resident.encode({ device, encoder, width, height, source, target });
  } };
}
