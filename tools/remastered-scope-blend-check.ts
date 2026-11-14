// CPU parity for SuperScope drawn with every classic line blend (0 to 9) on
// the resident path. Oracle: the classic SuperScope handler writing into the
// framebuffer. The resident write set is replayed on the CPU the way the
// shader replays it: one value per touched pixel for replace and additive,
// the pixel's chain of writes in raster order for every other blend.
// No shader runs here.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AVS_AUDIO_SAMPLES, AVS_BLEND_TABLE, AvsCompatibilityRuntime, createAvsCompatibilityRegistry, parseAvsPreset,
  type AvsAudioFrame, type AvsComponent, type AvsPresetAst,
} from '../src/avs/index.ts';
import { AvsEffectRegistry, type AvsEffectContext } from '../src/avs/executor.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { blendLine } from '../src/avs/effects/core.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { drawAvsSuperScopeLine, registerAvsSuperScope, type AvsSuperScopeDrawSink } from '../src/avs/effects/superscope.ts';
import { REMASTERED_SCOPE_MAX_BLEND, RemasteredSuperScopeState, RemasteredSuperScopeWrites } from '../src/avs/remastered-superscope.ts';
import { assessRemasteredPreset, compileRemasteredPreset } from '../src/avs/remastered-runtime.ts';

const END = 0xffffffff;
let checks = 0, frames = 0, events = 0, longest = 0;

// 1. The shader's table formula equals the classic multiply and adjustable arithmetic for every operand pair.
for (let a = 0; a < 256; a++) for (let b = 0; b < 256; b++) {
  let r = Math.trunc((a * b) / 255);
  if ((a === 147 && (b === 85 || b === 170)) || (a === 155 && (b === 51 || b === 102 || b === 153 || b === 204)) ||
    (a === 171 && (b === 85 || b === 170)) || (a === 187 && (b === 75 || b === 150 || b === 165)) || (a === 195 && b === 153)) r -= 1;
  assert.equal(blendLine(a, b, 6, 0) & 255, r, `multiply ${a} x ${b}`);
  assert.equal(AVS_BLEND_TABLE[(a << 8) | b], r, `blend table ${a} x ${b}`);
}
checks += 65536;

/** Replay a frame's write set onto pixels, as the resident passes do. */
function replay(writes: RemasteredSuperScopeWrites, pixels: Uint32Array, mode: number, amount: number): void {
  const pairs = writes.pairs(), chain = writes.events();
  const unique = new Set<number>();
  let walked = 0;
  for (let i = 0; i < pairs.length; i += 2) {
    const index = pairs[i]!;
    unique.add(index);
    if (mode <= 1) { pixels[index] = blendLine(pairs[i + 1]!, pixels[index]!, mode, amount); continue; }
    let d = pixels[index]!, length = 0;
    for (let cursor = pairs[i + 1]!; cursor !== END; cursor = chain[cursor * 2 + 1]!) {
      assert.ok(cursor < writes.eventCount, 'event index inside the frame');
      d = blendLine(chain[cursor * 2]!, d, mode, amount);
      length++; walked++;
    }
    assert.ok(length > 0, 'a touched pixel has at least one write');
    longest = Math.max(longest, length);
    pixels[index] = d;
  }
  assert.equal(unique.size, writes.count, 'each touched pixel appears once');
  if (mode > 1) { assert.equal(walked, writes.eventCount, 'every write is on exactly one chain'); events += walked; }
  else assert.equal(writes.eventCount, 0, 'replace and additive record no chains');
}

// 2. Synthetic scopes, every blend, against the classic handler on noise.
function scope(point: string, init: string, lines: boolean, path = 'scope-blend'): AvsComponent {
  const texts = [point, 't=t+0.071;reg00=reg00+1;', 't=t+0.03;', init].map(s => new TextEncoder().encode(s + '\0'));
  const payload = new Uint8Array(1 + texts.reduce((n, s) => n + s.length + 4, 0) + 20);
  const view = new DataView(payload.buffer); let pos = 1; payload[0] = 1;
  for (const text of texts) { view.setUint32(pos, text.length, true); pos += 4; payload.set(text, pos); pos += text.length; }
  for (const value of [2, 2, 0xff0000, 0x00ff80, lines ? 1 : 0]) { view.setInt32(pos, value, true); pos += 4; }
  return { effectId: 36, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null };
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
const fixtures = [
  scope('x=sin(i*30+t)*1.3;y=cos(i*17-t)*1.3;red=i;green=1-i;blue=rand(100)/100;linesize=5;', 'n=800', true),
  scope('x=i*3-1.5;y=sin(t);red=0;green=0;blue=0;linesize=5;', 'n=2', true),
  scope('x=0;y=0;red=1;green=.5;blue=.25;', 'n=40', false),
  scope('x=sin(i*30+t)*1.3;y=cos(i*17-t)*1.3;red=.009;green=.017;blue=.023;linesize=1+rand(12);', 'n=800', true),
  scope('x=sin(i*25+t);y=cos(i*23);drawmode=below(i,.5);skip=above(i,.9);', 'n=800', false),
  // Thick lines that cross themselves many times: long chains on one pixel.
  scope('x=sin(i*6.3*3+t)*.8;y=cos(i*6.3*5)*.8;red=.6;green=.3;blue=i;linesize=50;', 'n=60', true),
];
let seed = 0x5c0be;
for (const [width, height] of [[7, 5], [63, 37], [320, 180]] as const) for (const fixture of fixtures) for (let blendMode = 0; blendMode <= REMASTERED_SCOPE_MAX_BLEND; blendMode++) {
  const reference = new AvsFramebuffer(width, height), captured = new AvsFramebuffer(width, height);
  const writes = new RemasteredSuperScopeWrites(width * height);
  const classicGlobal = new AvsEelGlobalState(), sinkGlobal = new AvsEelGlobalState();
  const classic = registerAvsSuperScope(new AvsEffectRegistry(classicGlobal)).handler(fixture)!;
  const sink = registerAvsSuperScope(new AvsEffectRegistry(sinkGlobal), sinkGlobal, writes).handler(fixture)!;
  for (let frame = 0; frame < 6; frame++) {
    for (let i = 0; i < reference.pixels.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; reference.pixels[i] = seed & 0xffffff; }
    captured.pixels.set(reference.pixels);
    const line = { blendMode, lineWidth: 1 + frame * 9 % 23, adjustableAlpha: (frame * 53 + 17) & 255 };
    const context = { component: fixture, input: reference, output: reference, buffers: new AvsBufferBank(), audio: audioFrame(frame), beat: frame % 3 === 0, line, preinit: false };
    classic(context); writes.begin(); sink({ ...context, input: captured, output: captured });
    replay(writes, captured.pixels, blendMode, line.adjustableAlpha);
    assert.deepEqual(captured.pixels, reference.pixels, `blend ${blendMode} ${fixtures.indexOf(fixture)} ${width}x${height} frame ${frame}`);
    assert.deepEqual(sinkGlobal.registers, classicGlobal.registers, 'registers');
    frames++;
  }
  checks++;
}
assert.throws(() => new RemasteredSuperScopeWrites(4).point(0, 1, 10, 0), /line blends 0 to 9/, 'blend 10 is refused before anything is recorded');

// 2b. The resident scope state with line capture on, as the GPU pass uses it.
// An order-dependent frame whose lines all have one colour is not rastered on
// the CPU at all: its lines are captured and the GPU counts the writes per
// pixel, then applies the blend that many times. Replayed here with the CPU
// raster as the counter. A second colour, a dot or a line outside the
// raster's range sends the whole frame to the write chains instead, with the
// lines captured so far replayed in order.
let countedFrames = 0, chainedFrames = 0, countedWrites = 0;
const captureFixtures = [
  ['one colour, lines', scope('x=sin(i*30+t)*1.3;y=cos(i*17-t)*1.3;linesize=3;', 'n=300', true), 'counted'],
  ['one colour, dense zigzag', scope('a=bnot(a);x=-0.025+i*0.1+sin(t)*.3;y=a*0.5-0.25;', 'n=w*0.8', true), 'counted'],
  ['one colour set by the script', scope('x=i*2-1;y=sin(i*9+t)*.8;red=.5;green=.25;blue=1;', 'n=200', true), 'counted'],
  ['colour changes inside the frame', scope('x=sin(i*30+t)*1.3;y=cos(i*17-t)*1.3;red=above(i,.5);linesize=2;', 'n=300', true), 'chained'],
  ['dots and lines', scope('x=sin(i*25+t);y=cos(i*23);drawmode=below(i,.5);skip=above(i,.9);', 'n=400', false), 'chained'],
  ['a line outside the raster range', scope('x=i*4000-2000;y=sin(i*40+t);', 'n=120', true), 'chained'],
] as const;
for (const [width, height] of [[63, 37], [320, 180]] as const) for (const [name, fixture, expected] of captureFixtures) for (let blendMode = 2; blendMode <= REMASTERED_SCOPE_MAX_BLEND; blendMode++) {
  const reference = new AvsFramebuffer(width, height);
  const classicGlobal = new AvsEelGlobalState(), residentGlobal = new AvsEelGlobalState();
  const classic = registerAvsSuperScope(new AvsEffectRegistry(classicGlobal)).handler(fixture)!;
  const state = new RemasteredSuperScopeState(fixture, width, height, residentGlobal);
  state.lines.enabled = true;
  let counted = 0, chained = 0;
  for (let frame = 0; frame < 6; frame++) {
    for (let i = 0; i < reference.pixels.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; reference.pixels[i] = seed & 0xffffff; }
    const pixels = reference.pixels.slice();
    const line = { blendMode, lineWidth: 1 + frame * 9 % 23, adjustableAlpha: (frame * 53 + 17) & 255 };
    const audio = audioFrame(frame);
    classic({ component: fixture, input: reference, output: reference, buffers: new AvsBufferBank(), audio, beat: audio.beat, line, preinit: false });
    state.update(audio, line);
    if (state.lines.count > 0) {
      assert.equal(state.writes.count, 0, `${name}: a counted frame records no CPU writes`);
      const counts = new Uint32Array(pixels.length), captured = state.lines.descriptors();
      const framebuffer = new AvsFramebuffer(width, height);
      const counter: AvsSuperScopeDrawSink = { point: () => assert.fail('lines only'), run: (start, end, step) => { for (let i = start; i < end; i += step) counts[i]!++; } };
      for (let i = 0; i < captured.length; i += 6) {
        assert.equal(captured[i + 4], state.lines.uniformColor, `${name}: every captured line has the frame's colour`);
        drawAvsSuperScopeLine({ component: fixture, input: framebuffer, output: framebuffer, buffers: new AvsBufferBank(), audio, beat: audio.beat, line, preinit: false },
          captured[i]!, captured[i + 1]!, captured[i + 2]!, captured[i + 3]!, captured[i + 4]!, captured[i + 5]!, counter);
      }
      for (let i = 0; i < pixels.length; i++) for (let k = counts[i]!; k > 0; k--) { pixels[i] = blendLine(state.lines.uniformColor, pixels[i]!, blendMode, line.adjustableAlpha); countedWrites++; }
      counted++;
    } else { replay(state.writes, pixels, blendMode, line.adjustableAlpha); chained++; }
    assert.deepEqual(pixels, reference.pixels, `${name} blend ${blendMode} ${width}x${height} frame ${frame}`);
    assert.deepEqual(residentGlobal.registers, classicGlobal.registers, 'registers');
    frames++;
  }
  if (expected === 'counted') assert.equal(chained, 0, `${name} blend ${blendMode}: every frame is counted`);
  else assert.equal(counted, 0, `${name} blend ${blendMode}: every frame falls back to the write chains`);
  countedFrames += counted; chainedFrames += chained; checks++;
}

// 3. Assessment and the assembled resident runtime on a recording device:
// Set Render Mode selects the blend, and script phases stay in step with classic.
function leaf(effectId: number, path: string, payload = new Uint8Array(0)): AvsComponent { return { effectId, apeId: null, payload, fileOffset: 0, path, children: [], list: null, listCode: null }; }
function renderMode(mode: number, alpha: number, width: number, path: string): AvsComponent {
  const payload = new Uint8Array(4); new DataView(payload.buffer).setUint32(0, (0x80000000 | (width << 16) | (alpha << 8) | mode) >>> 0, true);
  return leaf(40, path, payload);
}
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }
const recording = recordingDevice();
for (let mode = 0; mode <= 12; mode++) {
  const ast = preset(renderMode(mode, 153, 3, '1'), scope('x=sin(i*30+t);y=cos(i*17-t);red=i;reg01=reg01+rand(5);', 'n=120', true, '2'));
  const assessment = assessRemasteredPreset(ast);
  assert.equal(assessment.eligible, mode <= REMASTERED_SCOPE_MAX_BLEND, `line blend ${mode} eligibility`);
  if (mode > REMASTERED_SCOPE_MAX_BLEND) { assert.match(assessment.reasons.join(';'), /^2: SuperScope line blend/, 'refusal names the blend'); continue; }
  const resident = compileRemasteredPreset(recording.graph, ast, 24, 14);
  const classic = new AvsCompatibilityRuntime(ast, 24, 14);
  classic.render(undefined, true);
  for (let frame = 0; frame < 20; frame++) {
    const audio = audioFrame(frame);
    classic.render(audio); resident.update(audio);
    assert.deepEqual(resident.global.registers, classic.registry.eelGlobal.registers, `blend ${mode}: assembled register parity frame ${frame}`);
    recording.encode(resident, 24, 14);
  }
  resident.destroy(); checks++;
}

// 4. The actual presets, when a local preset collection is present: the whole
// preset in the classic executor, with every SuperScope drawn through the
// resident write set and replayed. Must match classic in every pixel.
const actual: ReadonlyArray<readonly [string, string, readonly number[]]> = [
  ['.local/remastered-five-star/manifest.json', 'a6cbb5c9', [0, 7]],
  ['.local/remastered-five-star/manifest.json', 'eeba7da5', [3]],
  ['.local/remastered-five-star/manifest.json', '0cf0150a', [0, 3, 5, 6]],
  ['.local/remastered-five-star/manifest.json', '749477ec', [7]],
];
let actualPresets = 0, actualScopes = 0;
for (const [manifestPath, prefix, expectedModes] of actual) {
  if (!existsSync(resolve(manifestPath))) continue;
  const entry = JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory.find((item: { sourceSha256: string }) => item.sourceSha256.startsWith(prefix));
  if (!entry || !existsSync(entry.sourcePath)) continue;
  const ast = parseAvsPreset(readFileSync(entry.sourcePath));
  actualPresets++;
  let ticks = 0;
  const seeded = () => { let state = 0x12345678; return (maximum: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % Math.max(1, maximum); }; };
  const base = () => registerAvsBeatParticleEffects(createAvsCompatibilityRegistry({ randomInt: seeded() }), { now: () => ticks });
  const modes = new Set<number>(), scopes = new Set<string>();
  const residentRegistry = base();
  const writeSets = new Map<number, RemasteredSuperScopeWrites>();
  let current: RemasteredSuperScopeWrites | null = null;
  const sink: AvsSuperScopeDrawSink = {
    point: (index, color, mode, amount) => current!.point(index, color, mode, amount),
    run: (start, end, step, color, mode, amount) => current!.run(start, end, step, color, mode, amount),
  };
  registerAvsSuperScope(residentRegistry, residentRegistry.eelGlobal, sink);
  const draw = residentRegistry.handler(leaf(36, 'probe'))!;
  residentRegistry.registerBuiltin(36, (context: AvsEffectContext) => {
    if (context.preinit) return draw(context);
    const size = context.input.pixels.length;
    current = writeSets.get(size) ?? new RemasteredSuperScopeWrites(size);
    writeSets.set(size, current);
    current.begin();
    const result = draw(context);
    replay(current, context.input.pixels, context.line.blendMode, context.line.adjustableAlpha);
    modes.add(context.line.blendMode); scopes.add(context.component.path);
    return result;
  });
  let width = 64, height = 36;
  const classic = new AvsCompatibilityRuntime(ast, width, height, base()), resident = new AvsCompatibilityRuntime(ast, width, height, residentRegistry);
  classic.render(undefined, true); resident.render(undefined, true);
  for (let frame = 0; frame < 60; frame++) {
    if (frame === 40) { width = 48; height = 30; classic.resize(width, height); resident.resize(width, height); }
    ticks = frame * 1000 / 60;
    const audio = audioFrame(frame);
    const expected = classic.render(audio).framebuffer.pixels.slice();
    assert.deepEqual(resident.render(audio).framebuffer.pixels, expected, `${prefix}: pixels frame ${frame}`);
    assert.deepEqual(resident.registry.eelGlobal.registers, classic.registry.eelGlobal.registers, `${prefix}: registers frame ${frame}`);
    frames++;
  }
  assert.deepEqual([...modes].sort((a, b) => a - b), expectedModes, `${prefix}: line blends used by its scopes`);
  actualScopes += scopes.size;
}

console.log(`remastered-scope-blend-check: PASS (65536 table pairs; ${checks - 65536} scope runs, ${frames} frames against classic; ${events} ordered writes replayed, longest chain ${longest}; ` +
  `${countedFrames} single-colour frames counted (${countedWrites} writes) and ${chainedFrames} sent back to the chains; ` +
  `${actualScopes} actual scopes in ${actualPresets} local presets${actualPresets ? '' : ' (collection absent, skipped)'}; no GPU execution)`);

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
    const source = buffer({ size: width * height * 4 }), target = buffer({ size: width * height * 4 });
    resident.encode({ device, encoder, width, height, source, target });
  } };
}
