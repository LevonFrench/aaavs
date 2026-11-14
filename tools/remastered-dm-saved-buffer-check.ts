// CPU parity for Dynamic Movement that reads a saved global buffer (buffer
// 1..8) and for no-move mode, on the exact-map and grid lanes.
// Oracle: the classic handler inside the classic executor. No shader runs
// here; the samplers are emulated through tools/remastered-dm-cpu-mirror.ts,
// which the hardware parity check compares with the real shaders.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AVS_AUDIO_SAMPLES, AvsCompatibilityRuntime, createAvsCompatibilityRegistry, parseAvsPreset,
  type AvsAudioFrame, type AvsComponent, type AvsPresetAst,
} from '../src/avs/index.ts';
import type { AvsEffectContext, AvsEffectRegistry } from '../src/avs/executor.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { decodeAvsDynamicMovement, type AvsDynamicMovementConfig } from '../src/avs/effects/dynamic-movement.ts';
import { assessExactDynamicMovementMap, AvsDynamicMovementGpuMapGenerator } from '../src/avs/effects/dynamic-movement-gpu.ts';
import {
  AVS_DM_GRID_NODE_WORDS, assessGridDynamicMovement, buildAvsDynamicMovementGridAxes, buildAvsDynamicMovementGridMapCpu, packAvsDynamicMovementGridNodes,
} from '../src/avs/effects/dynamic-movement-grid-gpu.ts';
import { assessRemasteredPreset, compileRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import { emulateDynamicMovementSampler } from './remastered-dm-cpu-mirror.ts';

type Lane = 'exact' | 'grid';
interface LaneCounters { frames: number; skipped: number; gridFrames: number; exactMapFrames: number; nanAlphaFrames: number }

/**
 * Classic registry whose Dynamic Movement leaves named in `lanes` are drawn
 * the way the resident passes draw them: the shared f64 generator, then the
 * lane's map and the shared sampler. Every other component stays classic.
 */
/** Frame clock both runs share; set by compare() before each frame. */
let ticks = 0;
/** Classic registry with the effects' random source and clock fixed, so two runs of one preset agree. */
function seededRegistry(): AvsEffectRegistry {
  let seed = 0x12345678;
  const randomInt = (maximum: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % Math.max(1, maximum); };
  return registerAvsBeatParticleEffects(createAvsCompatibilityRegistry({ randomInt }), { now: () => ticks });
}
function laneRegistry(lanes: ReadonlyMap<string, Lane>, total: LaneCounters, counted: (path: string) => boolean): AvsEffectRegistry {
  const ignored: LaneCounters = { frames: 0, skipped: 0, gridFrames: 0, exactMapFrames: 0, nanAlphaFrames: 0 };
  const registry = seededRegistry();
  const classic = registry.handler(leaf(43, 'probe'))!;
  const states = new Map<string, { config: AvsDynamicMovementConfig; generator: AvsDynamicMovementGpuMapGenerator; nodes: Uint32Array }>();
  registry.registerBuiltin(43, (context: AvsEffectContext) => {
    const lane = lanes.get(context.component.path);
    if (!lane) return classic(context);
    let state = states.get(context.component.path);
    if (!state) {
      const config = decodeAvsDynamicMovement(context.component.payload);
      const generator = new AvsDynamicMovementGpuMapGenerator(config, registry.eelGlobal, hashPath(context.component.path));
      state = { config, generator, nodes: new Uint32Array(generator.columns * generator.rows * AVS_DM_GRID_NODE_WORDS) };
      states.set(context.component.path, state);
    }
    if (context.preinit) return;
    const counters = counted(context.component.path) ? total : ignored;
    const { config, generator } = state;
    const width = context.input.width, height = context.input.height;
    // The resident passes ask the buffer bank; here the classic bank answers the same question.
    const saved = config.buffer === 0 ? null : context.buffers.get(config.buffer - 1, width, height, false);
    counters.frames++;
    if (config.buffer !== 0 && !saved) { counters.skipped++; return; }
    generator.evaluateGrid({ ...context.audio, beat: context.beat }, width, height);
    let packed: Uint32Array | null = null;
    if (lane === 'grid' && packAvsDynamicMovementGridNodes(generator.nodeX, generator.nodeY, generator.nodeAlpha, state.nodes, config.noMove)) {
      const axes = buildAvsDynamicMovementGridAxes(generator.columns, generator.rows, width, height);
      packed = buildAvsDynamicMovementGridMapCpu(state.nodes, axes, config, generator.columns, generator.rows, width, height);
      counters.gridFrames++;
    }
    if (!packed) { packed = generator.packEvaluatedGrid(width, height).packed; counters.exactMapFrames++; }
    if (generator.nodeAlpha.some(value => value !== value)) counters.nanAlphaFrames++;
    const result = emulateDynamicMovementSampler(context.input.pixels, saved ? saved.pixels : null, width, packed, config);
    if (config.noMove) { context.input.pixels.set(result); return; }
    context.output.pixels.set(result);
    return { swap: true };
  });
  return registry;
}

let comparisons = 0, cases = 0;
const stats: string[] = [];

/** Run the same preset through plain classic and through the lane registry; returns pixels that differ. */
function compare(label: string, ast: AvsPresetAst, lanes: ReadonlyMap<string, Lane>, options: { frames: number; sizes: ReadonlyArray<readonly [number, number, number]>; exact: boolean; seedFrame?: boolean; counted?: (path: string) => boolean }): LaneCounters & { different: number; pixels: number; worst: number; mean: number } {
  const counters: LaneCounters = { frames: 0, skipped: 0, gridFrames: 0, exactMapFrames: 0, nanAlphaFrames: 0 };
  let [, width, height] = options.sizes[0]!;
  ticks = 0;
  const classic = new AvsCompatibilityRuntime(ast, width, height, seededRegistry());
  const lane = new AvsCompatibilityRuntime(ast, width, height, laneRegistry(lanes, counters, options.counted ?? (() => true)));
  classic.render(undefined, true); lane.render(undefined, true);
  let different = 0, pixels = 0, worst = 0, errorSum = 0;
  for (let frame = 0; frame < options.frames; frame++) {
    const resize = options.sizes.find(([at]) => at === frame && at > 0);
    if (resize) { [, width, height] = resize; classic.resize(width, height); lane.resize(width, height); }
    if (options.seedFrame !== false && (frame === 0 || resize)) {
      const seed = deterministicPixels(width * height, 0x53425546 + frame + cases);
      classic.framebuffer.pixels.set(seed); lane.framebuffer.pixels.set(seed);
    }
    const audio = audioFrame(frame);
    ticks = frame * 1000 / 60;
    const expected = classic.render(audio).framebuffer.pixels.slice();
    const actual = lane.render(audio).framebuffer.pixels;
    if (options.exact) assert.deepEqual(actual, expected, `${label}: pixels frame ${frame}`);
    else for (let i = 0; i < expected.length; i++) {
      if (actual[i] === expected[i]) continue;
      different++;
      for (const shift of [0, 8, 16]) { const delta = Math.abs(((actual[i]! >>> shift) & 255) - ((expected[i]! >>> shift) & 255)); errorSum += delta; worst = Math.max(worst, delta); }
    }
    pixels += expected.length;
    assert.deepEqual(lane.registry.eelGlobal.registers, classic.registry.eelGlobal.registers, `${label}: registers frame ${frame}`);
    comparisons++;
  }
  cases++;
  return { ...counters, different, pixels, worst, mean: errorSum / (pixels * 3) };
}

// 1. Synthetic presets. words: bilinear, rectangular, gridWidth, gridHeight, blend, wrap, buffer, noMove.
interface Reader { readonly name: string; readonly words: readonly number[]; readonly scripts: readonly [string, string, string, string]; readonly lanes: readonly Lane[] }
const counting = 'reg10=reg10+1;';
const readers: readonly Reader[] = [
  { name: 'bilinear replace', words: [1, 1, 8, 8, 0, 0, 1, 0], lanes: ['exact', 'grid'], scripts: ['x=x*0.9+t;y=y*1.1;', counting + 't=t+0.013;', '', 't=0.02;'] },
  { name: 'bilinear blend wrap, rand on beat', words: [1, 1, 30, 30, 1, 1, 1, 0], lanes: ['exact', 'grid'],
    scripts: ['x=x*2/q-fx;y=y*2/q-fy;alpha=sqr(d)*2;', counting + 'fx=fx*0.9+px*0.1;fy=fy*0.9+py*0.1;', 'px=-1+rand(200)/100;py=-1+rand(200)/100;', 'q=1.7;'] },
  { name: 'bilinear blend polar', words: [1, 0, 2, 2, 1, 0, 1, 0], lanes: ['exact', 'grid'], scripts: ['r=r+dr;d=d*0.9;alpha=0.2+d;', counting, 'dr=(rand(100)/100)*$PI;', ''] },
  { name: 'nearest replace wrap', words: [0, 1, 0, 15, 0, 1, 1, 0], lanes: ['exact', 'grid'], scripts: ['x=x+0.3+dx*2;y=y+0.5+dy*4;alpha=0.9;', counting + 'dx=cos(dr)*0.05;dy=sin(dr)*0.05;', 'dr=(rand(200)/100)*$PI;', ''] },
  { name: 'nearest blend wrap', words: [0, 1, 1, 1, 1, 1, 1, 0], lanes: ['exact', 'grid'], scripts: ['x=x+tx*0.5;y=y+ty*0.5;alpha=cos(x)*sin(y);', counting + 'tx=tx*.95+xt*0.01;ty=ty*.95+yt*0.01;', 'xt=rand(100)-50;yt=rand(100)-50;', ''] },
  { name: 'no-move, saved mask', words: [1, 0, 16, 16, 0, 1, 1, 1], lanes: ['exact', 'grid'], scripts: ['y=y*cos(t);x=x+sin(t);alpha=cos(-abs(cos(d+t)*(x+y))*3+2+d*sqrt(y-x+t)*cos(t));', counting + 't=t+c;c=c*.85;', 'c=.15;', ''] },
  { name: 'no-move, saved mask, nearest flag and blend flag', words: [0, 1, 20, 20, 1, 0, 1, 1], lanes: ['exact', 'grid'], scripts: ['alpha=sqr(x+sx)*1.9+sqr(y+sy)*1.9;', counting + 'xm=xm+0.05;sx=sin(xm)*.4;sy=cos(xm)*.4;', '', ''] },
  { name: 'no-move, black mask (buffer 0)', words: [1, 0, 16, 16, 0, 0, 0, 1], lanes: ['exact', 'grid'], scripts: ['alpha=d*1.3;', counting, '', ''] },
  { name: 'non-finite alpha expression, blend', words: [1, 1, 6, 6, 1, 0, 1, 0], lanes: ['exact', 'grid'], scripts: ['alpha=if(above(x,0.3),sqrt(-1-t),0.5);x=x*0.95;', counting + 't=t+1;', '', ''] },
  { name: 'non-finite alpha expression, no-move', words: [1, 1, 6, 6, 0, 0, 1, 1], lanes: ['exact', 'grid'], scripts: ['alpha=if(above(y,0.2),log(-1-t),0.4);', counting + 't=t+1;', '', ''] },
  // A constant alpha puts every pixel on an alpha-level boundary, which classic decides by f64 rounding.
  { name: 'no-move, constant alpha levels', words: [1, 1, 8, 8, 0, 0, 1, 1], lanes: ['exact', 'grid'], scripts: ['alpha=0.2+0.2*t;', counting + 't=(t+1)%4;', '', ''] },
  { name: 'bilinear blend, constant alpha 0.2', words: [1, 1, 8, 8, 1, 1, 1, 0], lanes: ['exact', 'grid'], scripts: ['x=x+0.3;alpha=0.2;', counting, '', ''] },
];
// Each arrangement puts a store around a reader; `bufferIndex` is the saved buffer the store writes.
const store = (index: number, path: string, blend = 0, direction = 0) => saveComponent([direction, index, blend, 128], path);
const mover = (path: string) => dynamicComponent(['d=d*0.93;r=r+0.04;', '', '', ''], [1, 0, 8, 8, 0, 0, 0, 0], path);
const arrangements: ReadonlyArray<{ name: string; build: (reader: AvsComponent) => AvsComponent[]; buffer: number }> = [
  { name: 'store, move, read', buffer: 1, build: reader => [store(0, '1'), mover('2'), reader] },
  { name: 'read before the store', buffer: 1, build: reader => [reader, mover('2'), store(0, '3')] },
  { name: 'alternating store/load on buffer 4', buffer: 4, build: reader => [store(3, '1', 0, 2), mover('2'), reader] },
  { name: 'store inside a list, additive store', buffer: 2, build: reader => [listComponent('1', [mover('1.1'), store(1, '1.2', 1)]), mover('2'), reader] },
];
for (const reader of readers) for (const arrangement of arrangements) for (const lane of reader.lanes) {
  if (reader.words[6] === 0 && arrangement !== arrangements[0]) continue;
  const words = reader.words.slice(); if (words[6] !== 0) words[6] = arrangement.buffer;
  const component = dynamicComponent(reader.scripts, words, 'r');
  const config = decodeAvsDynamicMovement(component.payload);
  const gate = lane === 'grid' ? assessGridDynamicMovement(config) : assessExactDynamicMovementMap(config);
  assert.equal(gate.eligible, true, `${reader.name}: ${lane} gate`);
  const label = `${reader.name} / ${arrangement.name} / ${lane}`;
  // Both lanes must match classic in every pixel of every frame.
  const result = compare(label, preset(...arrangement.build(component)), new Map([['r', lane], ['2', 'exact'], ['1.1', 'exact']]),
    { frames: 40, sizes: [[0, 37, 23], [17, 29, 31], [30, 37, 23]], exact: true, counted: path => path === 'r' });
  if (arrangement.name === 'read before the store' && words[6] !== 0) assert.equal(result.skipped, 3, `${label}: skipped exactly on the first frame at each size`);
  // The VM stores 0 for a non-finite result, so a script cannot put NaN into a node's alpha:
  // no-move mode never needs the exact-map fallback, and the map's NaN bit is defensive.
  assert.equal(result.nanAlphaFrames, 0, `${label}: no NaN alpha reaches the grid`);
  if (lane === 'grid') assert.equal(result.exactMapFrames, 0, `${label}: every frame is drawn from the grid`);
}
// A reader whose buffer is never created does nothing, scripts included.
for (const lane of ['exact', 'grid'] as const) {
  const reader = dynamicComponent(['d=d*0.5;', counting, '', 'reg11=7;'], [1, 0, 8, 8, 1, 0, 3, 0], 'r');
  for (const [name, components] of [['no save at all', [mover('2'), reader]], ['load-only save', [saveComponent([1, 2, 0, 128], '1'), mover('2'), reader]],
    ['a store into another buffer', [store(1, '1'), mover('2'), reader]]] as const) {
    const result = compare(`never created (${name}) / ${lane}`, preset(...components), new Map([['r', lane], ['2', 'exact']]), { frames: 12, sizes: [[0, 37, 23]], exact: true, counted: path => path === 'r' });
    assert.equal(result.skipped, 12, `never created (${name}) / ${lane}: every frame skipped`);
  }
}

// 2. Assessment.
{
  const savedBilinear = dynamicComponent(['d=d*0.9;', '', '', ''], [1, 0, 8, 8, 0, 0, 1, 0], '1');
  const savedNearest = dynamicComponent(['d=d*0.9;', '', '', ''], [0, 0, 8, 8, 0, 0, 1, 0], '1');
  const noMoveSaved = dynamicComponent(['alpha=d;', '', '', ''], [0, 0, 8, 8, 0, 0, 2, 1], '1');
  const outOfRange = dynamicComponent(['d=d*0.9;', '', '', ''], [1, 0, 8, 8, 0, 0, 9, 0], '1');
  const reasons = (component: AvsComponent, options = {}) => assessRemasteredPreset(preset(component), options);
  assert.match(reasons(savedBilinear).reasons.join(';'), /^1: Dynamic Movement needs current source/, 'the default f32 route still refuses a saved source');
  assert.equal(reasons(savedBilinear, { gridDynamicMovementPaths: ['1'] }).eligible, true, 'grid lane accepts a bilinear saved source');
  assert.equal(reasons(savedBilinear, { exactDynamicMovementPaths: ['1'] }).eligible, true, 'exact lane accepts a saved source');
  assert.equal(reasons(savedNearest, { gridDynamicMovementPaths: ['1'] }).eligible, true, 'grid lane accepts nearest sampling of a saved source');
  assert.equal(reasons(savedNearest, { exactDynamicMovementPaths: ['1'] }).eligible, true, 'exact lane accepts nearest sampling of a saved source');
  assert.equal(reasons(noMoveSaved, { gridDynamicMovementPaths: ['1'] }).eligible, true, 'grid lane accepts no-move whatever the bilinear flag');
  assert.equal(reasons(noMoveSaved, { exactDynamicMovementPaths: ['1'] }).eligible, true, 'exact lane accepts no-move');
  assert.match(reasons(outOfRange, { gridDynamicMovementPaths: ['1'] }).reasons.join(';'), /^1: grid Dynamic Movement source buffer/, 'grid lane refuses buffer 9');
  assert.match(reasons(outOfRange, { exactDynamicMovementPaths: ['1'] }).reasons.join(';'), /^1: exact Dynamic Movement map source buffer/, 'exact lane refuses buffer 9');
}

// 3. Assembled resident runtime on a recording device. The runtime's own
// buffer bank decides, in update order, whether the saved buffer exists; the
// reader's frame code counts in a register, so one frame too early or too
// late shows. Includes a completed-frame resize. No shader runs.
const recording = recordingDevice();
let assembledFrames = 0;
for (const [name, build, lanes] of [
  ['store, move, read (grid)', (reader: AvsComponent) => [store(0, '1'), mover('2'), reader], { gridDynamicMovementPaths: ['r', '2'] }],
  ['read before the store (grid)', (reader: AvsComponent) => [reader, mover('2'), store(0, '3')], { gridDynamicMovementPaths: ['r', '2'] }],
  ['read before the store (exact)', (reader: AvsComponent) => [reader, mover('2'), store(0, '3')], { exactDynamicMovementPaths: ['r'], gridDynamicMovementPaths: ['2'] }],
  ['alternating store/load', (reader: AvsComponent) => [mover('2'), reader, saveComponent([2, 0, 0, 128], '3')], { exactDynamicMovementPaths: ['r'], gridDynamicMovementPaths: ['2'] }],
  ['store inside a list, read outside', (reader: AvsComponent) => [reader, listComponent('1', [mover('1.1'), store(0, '1.2')]), mover('2')], { gridDynamicMovementPaths: ['r', '2', '1.1'] }],
  ['load-only save never creates', (reader: AvsComponent) => [saveComponent([1, 0, 0, 128], '1'), reader], { gridDynamicMovementPaths: ['r'] }],
] as const) {
  for (const noMove of [0, 1]) {
    const reader = dynamicComponent(['x=x+(rand(100)-50)*0.0004;alpha=0.5;reg12=reg12+1;', counting + 'reg13=rand(77);', 'reg14=reg14+1;', 'reg15=reg15+5;'], [1, 1, 5, 5, 1, 0, 1, noMove], 'r');
    const ast = preset(...build(reader));
    assert.throws(() => compileRemasteredPreset(recording.graph, ast, 8, 6), /REMASTERED rejected/, `${name}: refused without a lane`);
    let resident = compileRemasteredPreset(recording.graph, ast, 8, 6, lanes);
    const classic = new AvsCompatibilityRuntime(ast, 8, 6);
    classic.render(undefined, true);
    for (let frame = 0; frame < 30; frame++) {
      const width = frame < 13 ? 8 : 12;
      if (frame === 13) {
        const state = resident.detachStateForResize(); resident.destroy();
        resident = compileRemasteredPreset(recording.graph, ast, width, 6, { state, ...lanes });
        classic.resize(width, 6);
      }
      const audio = audioFrame(frame);
      classic.render(audio); resident.update(audio);
      assert.deepEqual(resident.global.registers, classic.registry.eelGlobal.registers, `${name} noMove=${noMove}: assembled register parity frame ${frame}`);
      recording.encode(resident, width, 6);
      assembledFrames++;
    }
    resident.destroy();
  }
}

// 4. The actual saved-buffer components, when a local preset collection is
// present: each whole preset runs in the classic executor with the listed
// leaves drawn by a lane. Both lanes must match classic in every pixel.
const actual: ReadonlyArray<readonly [string, string, readonly string[]]> = [
  ['.local/remastered/manifest.json', '674a0389', ['13.1', '17', '18']],
  ['.local/remastered/manifest.json', 'b7a3fbfb', ['13', '15.1']],
  ['.local/remastered/manifest.json', '5941c08b', ['3.1', '8', '10']],
  ['.local/remastered/manifest.json', 'c50f53f2', ['18']],
  ['.local/remastered/manifest.json', '7003f471', ['17', '36']],
  ['.local/remastered/manifest.json', 'f7cb0e98', ['2.3']],
  ['.local/remastered-four-star/manifest.json', '8ff42f0d', ['5']],
  ['.local/remastered-five-star/manifest.json', '53c32512', ['2.1.4']],
  ['.local/remastered-five-star/manifest.json', 'c188a76c', ['4', '6']],
  ['.local/remastered-five-star/manifest.json', 'd88eec27', ['15', '17', '29']],
  ['.local/remastered-five-star/manifest.json', '10d2f3e7', ['22']],
  ['.local/remastered-five-star/manifest.json', 'cb6ff13c', ['4']],
  ['.local/remastered-five-star/manifest.json', '0cf0150a', ['6']],
];
let actualLeaves = 0, actualPresets = 0;
for (const [manifestPath, prefix, paths] of actual) {
  if (!existsSync(resolve(manifestPath))) continue;
  const entry = JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory.find((item: { sourceSha256: string }) => item.sourceSha256.startsWith(prefix));
  if (!entry || !existsSync(entry.sourcePath)) continue;
  const ast = parseAvsPreset(readFileSync(entry.sourcePath));
  actualPresets++;
  const before = assessRemasteredPreset(ast);
  const gridPaths: string[] = [];
  for (const path of paths) {
    const component = find(ast.components, path);
    assert.ok(component && component.effectId === 43, `${prefix}: ${path} is a Dynamic Movement leaf`);
    const config = decodeAvsDynamicMovement(component.payload);
    assert.ok(config.buffer >= 1 && config.buffer <= 8, `${prefix}: ${path} reads a saved buffer`);
    assert.ok(before.reasons.some(reason => reason === `${path}: Dynamic Movement needs current source`), `${prefix}: ${path} is a blocker without a lane`);
    assert.equal(assessGridDynamicMovement(config).eligible, true, `${prefix}: ${path} is accepted by the grid lane`);
    gridPaths.push(path);
    actualLeaves++;
  }
  const after = assessRemasteredPreset(ast, { gridDynamicMovementPaths: gridPaths });
  for (const path of paths) assert.ok(!after.reasons.some(reason => reason.startsWith(path + ':')), `${prefix}: ${path} is cleared by its lane`);
  const exact = compare(`${prefix} exact lane`, ast, new Map(paths.map(path => [path, 'exact' as Lane])), { frames: 60, sizes: [[0, 64, 36], [40, 48, 30]], exact: true, seedFrame: false });
  assert.ok(exact.frames - exact.skipped > 0, `${prefix}: the saved buffer exists on some frame`);
  const grid = compare(`${prefix} grid lane`, ast, new Map(gridPaths.map(path => [path, 'grid' as Lane])), { frames: 60, sizes: [[0, 64, 36], [40, 48, 30]], exact: true, seedFrame: false });
  stats.push(`${prefix} ${entry.name} [${gridPaths.join(',')}] in the whole preset: identical to classic on both lanes; grid lane ${grid.gridFrames} grid frames, ${grid.exactMapFrames} exact-map frames, ${grid.skipped} skipped`);
}

console.log(`remastered-dm-saved-buffer-check: PASS (${cases} preset runs, ${comparisons} frame comparisons against classic; ${assembledFrames} assembled register-parity frames; ` +
  `${actualLeaves} actual saved-buffer leaves in ${actualPresets} local presets${actualPresets ? '' : ' (collection absent, skipped)'}; no GPU execution)`);
for (const line of stats) console.log('  ' + line);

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
function wordPayload(words: readonly number[]): Uint8Array { const bytes = new Uint8Array(words.length * 4), view = new DataView(bytes.buffer); words.forEach((word, index) => view.setInt32(index * 4, word, true)); return bytes; }
function leaf(effectId: number, path: string): AvsComponent { return { effectId, apeId: null, payload: new Uint8Array(0), fileOffset: 0, path, children: [], list: null, listCode: null }; }
function dynamicComponent(scripts: readonly string[], words: readonly number[], path: string): AvsComponent { return { ...leaf(43, path), payload: scriptPayload(scripts, words) }; }
function saveComponent(words: readonly number[], path: string): AvsComponent { return { ...leaf(18, path), payload: wordPayload(words) }; }
/** A non-direct list (ignore in, replace out), so it owns a retained surface like the lists in the actual presets. */
function listComponent(path: string, children: AvsComponent[]): AvsComponent {
  return { ...leaf(0xfffffffe, path), children, list: { mode: 0, byteLength: 0, enabled: true, clearEveryFrame: false, inputBlendMode: 0, outputBlendMode: 1, inputBlendValue: 128, outputBlendValue: 128,
    inputBuffer: 0, outputBuffer: 0, inputInvert: false, outputInvert: false, beatRender: false, beatRenderFrames: 0 } } as AvsComponent;
}
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }
function find(components: readonly AvsComponent[], path: string): AvsComponent | null {
  for (const component of components) { if (component.path === path) return component; const nested = find(component.children, path); if (nested) return nested; }
  return null;
}
function deterministicPixels(length: number, seed: number): Uint32Array { const output = new Uint32Array(length); let state = seed | 1; for (let i = 0; i < length; i++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; output[i] = state & 0xffffff; } return output; }
function hashPath(path: string): number { let hash = 0x811c9dc5; for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193); return hash >>> 0; }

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
  };
  const pass = () => ({ capability: {}, encode() {}, update() {}, updateFrame() {}, prepare() {}, destroy() {} });
  const graph: any = new Proxy({ compileExternalPass: (factory: (device: GPUDevice) => unknown) => factory(device) }, {
    get: (target: any, key) => key in target ? target[key] : key === 'device' ? device : () => pass(),
  });
  const encoder: any = { copyBufferToBuffer() {}, clearBuffer() {}, beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }) };
  return { graph, encode(resident: { encode(context: any): void }, width: number, height: number) {
    const target = buffer({ size: width * height * 4 });
    resident.encode({ device, encoder, width, height, source: target, target });
  } };
}
