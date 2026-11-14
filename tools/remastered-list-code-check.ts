// CPU parity for Effect List beat gates and list scripts on the resident
// path. Oracle: the classic runtime. Every list holds SuperScopes that count
// their visits and the beat they see in shared registers, and the list
// scripts write registers too, so a list that runs on the wrong frame, with
// the wrong beat, or whose script state drifts shows as a register
// difference. The resident runtime runs on a recording device (no shader);
// pixels are compared by the assembled browser comparison.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AVS_AUDIO_SAMPLES, AvsCompatibilityRuntime, createAvsCompatibilityRegistry, parseAvsPreset, type AvsAudioFrame, type AvsComponent, type AvsPresetAst } from '../src/avs/index.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { assessRemasteredPreset, compileRemasteredPreset } from '../src/avs/remastered-runtime.ts';

function leaf(effectId: number, path: string, payload = new Uint8Array(0)): AvsComponent { return { effectId, apeId: null, payload, fileOffset: 0, path, children: [], list: null, listCode: null }; }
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
interface ListOptions { enabled?: boolean; input?: number; output?: number; clear?: boolean; beatFrames?: number; init?: string; frame?: string; code?: boolean; alphaIn?: number; alphaOut?: number }
function list(path: string, children: AvsComponent[], options: ListOptions = {}): AvsComponent {
  return { ...leaf(0xfffffffe, path), children,
    list: { mode: 0, byteLength: 0, enabled: options.enabled ?? true, clearEveryFrame: options.clear ?? false, inputBlendMode: options.input ?? 1, outputBlendMode: options.output ?? 1,
      inputBlendValue: options.alphaIn ?? 128, outputBlendValue: options.alphaOut ?? 128, inputBuffer: 0, outputBuffer: 0, inputInvert: false, outputInvert: false,
      beatRender: options.beatFrames !== undefined, beatRenderFrames: options.beatFrames ?? 1 },
    listCode: options.code || options.init !== undefined || options.frame !== undefined ? { enabled: true, init: options.init ?? '', frame: options.frame ?? '', raw: new Uint8Array() } : null } as AvsComponent;
}
function preset(...components: AvsComponent[]): AvsPresetAst { return { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components, byteLength: 0 }; }
function audioFrame(frame: number, beats: (frame: number) => boolean): AvsAudioFrame {
  const wave = new Uint8Array(AVS_AUDIO_SAMPLES), spectrum = new Uint8Array(AVS_AUDIO_SAMPLES);
  for (let i = 0; i < AVS_AUDIO_SAMPLES; i++) { wave[i] = Math.trunc(Math.sin(i * 0.079 + frame * 0.11) * 110) & 255; spectrum[i] = Math.trunc((0.5 + 0.5 * Math.sin(i * 0.04 + frame * 0.09)) * 180); }
  const beat = beats(frame);
  return { waveform: [wave, wave], spectrum: [spectrum, spectrum], beat, beatLevel: beat ? 1 : 0 };
}
const recording = recordingDevice();
let frames = 0, cases = 0, visitsSeen = 0;

/** Classic and resident side by side: registers must agree after every frame, across two resizes. */
function run(label: string, ast: AvsPresetAst, beats: (frame: number) => boolean, lanes: object = {}, frameCount = 90, seeded = false): void {
  const assessment = assessRemasteredPreset(ast, lanes);
  assert.equal(assessment.eligible, true, `${label}: eligible (${assessment.reasons.join('; ')})`);
  let ticks = 0;
  const makeRandom = () => { let state = 0x12345678; return (maximum: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state % Math.max(1, maximum); }; };
  let [width, height] = [24, 14];
  const classic = seeded ? new AvsCompatibilityRuntime(ast, width, height, registerAvsBeatParticleEffects(createAvsCompatibilityRegistry({ randomInt: makeRandom() }), { now: () => ticks }))
    : new AvsCompatibilityRuntime(ast, width, height);
  classic.render(undefined, true);
  let resident = compileRemasteredPreset(recording.graph, ast, width, height, seeded ? { ...lanes, randomInt: makeRandom(), now: () => ticks } : lanes);
  for (let frame = 0; frame < frameCount; frame++) {
    if (frame === 31 || frame === 58) {
      [width, height] = frame === 31 ? [32, 18] : [24, 14];
      const state = resident.detachStateForResize(); resident.destroy();
      resident = compileRemasteredPreset(recording.graph, ast, width, height, { state, ...lanes });
      classic.resize(width, height);
    }
    ticks = frame * 1000 / 60;
    const audio = audioFrame(frame, beats);
    classic.render(audio); resident.update(audio);
    assert.deepEqual(resident.global.registers, classic.registry.eelGlobal.registers, `${label}: registers after frame ${frame}`);
    recording.encode(resident, width, height);
    frames++;
  }
  visitsSeen += classic.registry.eelGlobal.registers.reduce((sum, value) => sum + (value > 0 ? 1 : 0), 0);
  resident.destroy(); cases++;
}

const patterns: ReadonlyArray<readonly [string, (frame: number) => boolean]> = [
  ['no beats', () => false], ['every 7th frame', frame => frame % 7 === 3], ['every frame', () => true],
  ['sparse', frame => frame === 5 || frame === 40 || frame === 41 || frame === 70], ['first frame', frame => frame === 0],
];
for (const [name, beats] of patterns) {
  // Beat gates: a list that is switched off renders for N frames after a beat (and after the preinit frame).
  for (const n of [1, 2, 12, 24]) for (const direct of [true, false]) {
    const blend = direct ? {} : { input: 10, output: 10, alphaIn: 69, alphaOut: 179 };
    run(`gate ${n} ${direct ? 'direct' : 'adjustable'} / ${name}`, preset(counter('1', 0), list('2', [counter('2.1', 2)], { enabled: false, beatFrames: n, ...blend }), counter('3', 4)), beats);
    run(`gate ${n} on a switched-on list / ${name}`, preset(list('1', [counter('1.1', 0)], { enabled: true, beatFrames: n, ...blend }), counter('2', 2)), beats);
  }
  // A gated list inside a gated list, and inside a plain one.
  run(`nested gates / ${name}`, preset(list('1', [counter('1.1', 0), list('1.2', [counter('1.2.1', 2)], { enabled: false, beatFrames: 3, input: 10, output: 2 }), counter('1.3', 4)],
    { enabled: false, beatFrames: 12, input: 10, output: 10 }), list('2', [list('2.1', [counter('2.1.1', 6)], { enabled: false, beatFrames: 2 })]), counter('3', 8)), beats);
  // Scripts. An empty script still runs the host round trip; real ones gate, override the beat, and keep state.
  run(`empty script / ${name}`, preset(list('1', [counter('1.1', 0)], { code: true, input: 10, output: 10, alphaIn: 69, alphaOut: 179 }), list('2', [counter('2.1', 2)], { code: true, enabled: false, beatFrames: 24 })), beats);
  run(`enabled on a size change only / ${name}`, preset(list('1', [counter('1.1', 0)], { enabled: false, input: 0, output: 1, init: 'e=1', frame: 'e=bnot(band(equal(lw,w),equal(lh,h))); lw=w;lh=h;enabled=e;e=0;reg20=reg20+enabled;' }), counter('2', 2)), beats);
  run(`random fade / ${name}`, preset(list('1', [counter('1.1', 0)], { enabled: false, input: 1, output: 10, clear: true, init: 'amc=above(rand(100),50);',
    frame: 'amc=if(beat,if(above(rand(100),50),bnot(amc),amc),amc); am=am*0.7+amc*0.4; alphaout=am; enabled=above(am,0.02);reg21=am;reg22=reg22+beat;' }), counter('2', 2)), beats);
  run(`beat override / ${name}`, preset(list('1', [counter('1.1', 0), list('1.2', [counter('1.2.1', 2)], { frame: 'beat=1;' })], { frame: 'beat=bnot(beat);clear=1;reg23=reg23+w+h;' }), counter('2', 4)), beats);
  run(`script disables a gated list / ${name}`, preset(list('1', [counter('1.1', 0)], { enabled: false, beatFrames: 6, frame: 't=t+1;enabled=enabled*below(t%5,3);reg24=t;' }), counter('2', 2)), beats);
  run(`getosc and uncompilable init / ${name}`, preset(list('1', [counter('1.1', 0)], { init: 'q=(,1);', frame: 'enabled=above(getosc(0.2,0.1,0),-0.2);reg25=reg25+enabled;' })), beats);
  // Custom BPM in front changes the beat the list is gated by.
  run(`custom BPM before a gate / ${name}`, preset(leaf(33, '1', words([1, 0, 1, 0, 500, 4])), list('2', [counter('2.1', 0)], { enabled: false, beatFrames: 3 }), counter('3', 2)), beats, {}, 90, true);
}
// A list that can never render is not judged; one that can is, with its children.
{
  // Scatter (16): drawn by the classic engine, not by this path.
  const unsupported = leaf(16, '1.1');
  assert.equal(assessRemasteredPreset(preset(list('1', [unsupported], { enabled: false }))).eligible, true, 'a list that never renders is skipped');
  assert.equal(assessRemasteredPreset(preset(list('1', [unsupported], { enabled: false, beatFrames: 4 }))).eligible, false, 'a beat-gated list is judged with its children');
  assert.equal(assessRemasteredPreset(preset(list('1', [unsupported], { enabled: false, code: true }))).eligible, false, 'a scripted list is judged with its children');
}

// The actual presets, when a local preset collection is present: every pending or installed original that the
// assessor accepts with all Dynamic Movement on the grid lane and all custom Movement on the exact table.
let actualPresets = 0, actualGated = 0;
for (const manifestPath of ['.local/remastered/manifest.json', '.local/remastered-four-star/manifest.json', '.local/remastered-five-star/manifest.json']) {
  if (!existsSync(resolve(manifestPath))) continue;
  for (const entry of JSON.parse(readFileSync(resolve(manifestPath), 'utf8')).inventory as Array<{ sourcePath: string; sourceSha256: string; name: string }>) {
    if (!entry.sourcePath.toLowerCase().endsWith('.avs') || !existsSync(entry.sourcePath)) continue;
    const ast = parseAvsPreset(readFileSync(entry.sourcePath));
    const grid: string[] = [], movement: string[] = []; let gated = 0;
    const walk = (nodes: readonly AvsComponent[]): void => { for (const node of nodes) {
      if (node.list) { if (node.list.beatRender || node.listCode?.enabled) gated++; walk(node.children); continue; }
      if (node.apeId) continue;
      if (node.effectId === 43) grid.push(node.path);
      if (node.effectId === 15 && node.payload.length >= 4 && new DataView(node.payload.buffer, node.payload.byteOffset).getInt32(0, true) === 32767) movement.push(node.path);
    } };
    walk(ast.components);
    if (!gated) continue;
    const lanes = { gridDynamicMovementPaths: grid, exactMovementPaths: movement };
    if (!assessRemasteredPreset(ast, lanes).eligible) continue;
    run(`${entry.sourceSha256.slice(0, 8)} ${entry.name}`, ast, frame => frame % 11 === 4, lanes, 80, true);
    actualPresets++; actualGated += gated;
  }
}
console.log(`remastered-list-code-check: PASS (${cases} presets, ${frames} frames of register parity with the classic runtime, two resizes each; ` +
  `${actualPresets} actual presets with ${actualGated} gated or scripted lists${actualPresets ? '' : ' (none eligible yet or collection absent)'}; no GPU execution)`);
void visitsSeen;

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
    // A preset with a Texer or Texer II renders the classic preinit frame when it is compiled.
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
