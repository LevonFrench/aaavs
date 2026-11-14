import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assessRemasteredPreset, compileRemasteredPreset, RemasteredMirrorScheduler } from '../src/avs/remastered-runtime.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { AvsCompatibilityRuntime } from '../src/avs/runtime.ts';
import { prepareExactAvsMirrorGpuFrame } from '../src/avs/effects/mirror-gpu.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { registerAvsClassicEffects } from '../src/avs/effects/classic.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { createAvsCompatibilityRegistry } from '../src/avs/effects/registry.ts';
import { decodeAvsMirror, renderExactAvsMirrorCpu } from '../src/avs/effects/mirror-gpu.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

let assertions = 0;
function assert(value: unknown, message: string): asserts value { assertions++; if (!value) throw new Error(message); }
function throws(fn: () => unknown, message: string) { let failed = false; try { fn(); } catch { failed = true; } assert(failed, message); }
const audio: AvsAudioFrame = { waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum: [new Uint8Array(576), new Uint8Array(576)], beat: false, beatLevel: 0 };
const component = (effectId: number, path: string, words: number[] = []): AvsComponent => ({ effectId, path, apeId: null, payload: new Uint8Array(Int32Array.from(words).buffer), children: [], list: null, listCode: null, fileOffset: 0 });
const preset = (components: AvsComponent[], clearEveryFrame = false): AvsPresetAst => ({ version: 2, header: '', clearEveryFrame, byteLength: 0, components });
const list = (path: string, children: AvsComponent[], input: number, output: number, clearEveryFrame = false): AvsComponent => ({ ...component(-2, path), children,
  list: { mode: 0, enabled: true, clearEveryFrame, inputBlendMode: input, outputBlendMode: output, inputBlendValue: 128, outputBlendValue: 128, inputBuffer: 0, outputBuffer: 0, inputInvert: false, outputInvert: false, beatRender: false, beatRenderFrames: 1, byteLength: 0 } });
const gate = (p: AvsPresetAst, eligible: boolean, label: string) => assert(assessRemasteredPreset(p).eligible === eligible, label);

const inventory = JSON.parse(readFileSync(resolve('.local/remastered/manifest.json'), 'utf8')).inventory;
const picassos = inventory.filter((entry: any) => /59e929e350016235|0d698cd917d1ddd3/.test(entry.sourceSha256));
assert(picassos.length === 2, 'both frozen Picasso fixtures exist');
for (const entry of picassos) gate(parseAvsPreset(readFileSync(entry.sourcePath)), true, `actual Picasso ${entry.sourceSha256}`);
gate(preset([component(29, '1', [0])]), true, 'disabled Bump identity');
gate(preset([component(29, '1', [1])]), true, 'current-source Bump scheduled');
gate(preset([component(20, '1')]), true, 'shared Water kernel supported');
// Scatter (16) is the one built-in the classic engine draws and this path does not. A renderer the classic engine
// has no handler for is skipped by both (tools/remastered-classic-skip-check.ts).
gate(preset([component(16, '1')]), false, 'a renderer only the classic engine draws is rejected');
gate(preset([component(999, '1')]), true, 'a renderer the classic engine has no handler for is skipped');
assert(assessRemasteredPreset(preset([component(999, '1')])).skipped.length === 1, 'the skipped renderer is reported');
gate(preset([component(3, '1', [0,0])]), true, 'disabled Fade is a supported no-op');
gate(preset([{ ...component(21, '1'), apeId: 'unknown' }]), true, 'an APE the classic engine has no handler for is skipped');
assert(assessRemasteredPreset(preset([{ ...component(21, '1'), apeId: 'unknown' }])).skipped[0]?.apeId === 'unknown', 'the skipped APE is reported');
gate(preset([component(21, '1'), component(21, '1')]), false, 'duplicate paths rejected');
gate(preset([component(18, '1', [3, 0, 0])]), false, 'load-first alternating bank mismatch rejected');
gate(preset([component(18, '1', [2, 0, 0])]), true, 'store-first alternating bank supported');
gate(preset([component(40, '1', [0x80010001]), component(36, '2')]), true, 'scope additive line blend supported');
gate(preset([component(40, '1', [0x80010002]), component(36, '2')]), true, 'scope maximum line blend supported (ordered writes)');
gate(preset([component(40, '1', [0x80990107]), component(36, '2')]), true, 'scope adjustable line blend supported (ordered writes)');
gate(preset([component(40, '1', [0x8001000a]), component(36, '2')]), false, 'unknown scope line blend rejected');
gate(preset([component(40, '1', [0x80010001]), list('2', [component(36, '2.1')], 1, 1)]), true, 'direct list resets line blend');
const scripted = list('1', [], 1, 1);
gate(preset([{ ...scripted, listCode: { enabled: true, init: '', frame: '', raw: new Uint8Array() } }]), true, 'scripted list supported (classic list scheduler)');
gate(preset([{ ...scripted, list: { ...scripted.list!, beatRender: true } }]), true, 'beat-gated list supported (classic list scheduler)');

// Compare CPU-owned random/smooth scheduling against actual classic handlers,
// including two instances sharing transition state and hostile rand outputs.
const randomValues = [7, -1, 18, NaN, Infinity, 3.9, 0, 15];
let classicIndex = 0, residentIndex = 0;
const scheduler = new RemasteredMirrorScheduler(() => randomValues[residentIndex++ % randomValues.length]!);
const registry = registerAvsClassicEffects(new AvsEffectRegistry(), { randomInt: () => randomValues[classicIndex++ % randomValues.length]! });
const mirrors = [component(26, '1', [1, 15, 1, 1, 2]), component(26, '2', [1, 13, 0, 1, 3])];
for (let frame = 0; frame < 80; frame++) {
  const framebuffer = new AvsFramebuffer(7, 9, Uint32Array.from({ length: 63 }, (_, i) => ((i * 751 + frame * 29731) ^ 0x7f1234) & 0xffffff));
  let expected = framebuffer.pixels.slice();
  for (const mirror of mirrors) {
    const beat = frame % 3 === 0;
    expected = renderExactAvsMirrorCpu(expected, 7, 9, scheduler.next(mirror.path, decodeAvsMirror(mirror.payload), beat));
    registry.handler(mirror)!({ component: mirror, input: framebuffer, output: new AvsFramebuffer(7, 9), audio, beat, preinit: false, line: { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 }, buffers: new AvsBufferBank() });
    assert(expected.every((value, index) => value === framebuffer.pixels[index]), `classic shared mirror state frame ${frame} path ${mirror.path}`);
  }
}
assert(classicIndex === residentIndex, 'random consumption count matches classic');

// CPU command-encoder double validates resource ownership/copy scheduling only;
// it is deliberately not a GPU shader or hardware parity claim.
(globalThis as any).GPUBufferUsage = { STORAGE: 1, COPY_SRC: 2, COPY_DST: 4 };
type Buffer = { size: number; label: string; words: Uint32Array; destroyed: boolean; destroy(): void };
const buffers: Buffer[] = [];
const device: any = { limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 }, createBuffer(descriptor: any) {
  const buffer: Buffer = { size: descriptor.size, label: descriptor.label ?? '', words: new Uint32Array(descriptor.size / 4), destroyed: false, destroy() { this.destroyed = true; } }; buffers.push(buffer); return buffer;
} };
const graph: any = {
  compileExternalPass(factory: any) { return factory(device); },
  compileExactPointwise(ops: any[]) { return { capability: {}, encode(context: any) {
    for (let i = 0; i < context.source.words.length; i++) {
      const p = context.source.words[i];
      context.target.words[i] = ops[0].direction === 1 ? (p >>> 1) & 0x7f7f7f : Math.min(255, (p & 255) * 2) | (Math.min(255, ((p >>> 8) & 255) * 2) << 8) | (Math.min(255, ((p >>> 16) & 255) * 2) << 16);
    }
  }, destroy() {} }; },
};
const encoder: any = {
  copyBufferToBuffer(source: Buffer, sourceOffset: number, target: Buffer, targetOffset: number, size: number) {
    assert(source !== target, 'no aliased copy commands'); target.words.set(source.words.slice(sourceOffset / 4, (sourceOffset + size) / 4), targetOffset / 4);
  }, clearBuffer(buffer: Buffer) { buffer.words.fill(0); },
};
function runFrames(ast: AvsPresetAst, prepare: () => void, expected: number[]) {
  const runtime = compileRemasteredPreset(graph, ast, 2, 2);
  const output = device.createBuffer({ size: 16 });
  prepare();
  for (const [frame, color] of expected.entries()) {
    runtime.update(audio);
    throws(() => runtime.update(audio), 'double update rejected');
    runtime.encode({ device, encoder, width: 2, height: 2, source: output, target: output } as any);
    assert(output.words.every((value: number) => value === color), `resource state frame ${frame}: expected ${color.toString(16)} got ${output.words[0].toString(16)}`);
    throws(() => runtime.encode({ device, encoder, width: 2, height: 2, source: output, target: output } as any), 'encode without update rejected');
  }
  runtime.destroy(); runtime.destroy();
  throws(() => runtime.update(audio), 'destroyed runtime rejects state advance');
}
const latest = (label: string) => buffers.filter(buffer => buffer.label === label && !buffer.destroyed).at(-1)!;
runFrames(preset([component(44, '1', [0])]), () => latest('REMASTERED $root').words.fill(0x010203), [0x020406, 0x04080c]);
runFrames(preset([component(3, '1', [0,0])]), () => latest('REMASTERED $root').words.fill(0xff123456), [0xff123456,0xff123456]);
runFrames(preset([list('1', [component(44, '1.1', [0])], 0, 1), component(44, '2', [0])]), () => latest('REMASTERED list:1:retained').words.fill(0x010101), [0x040404, 0x080808]);
runFrames(preset([list('1', [component(44, '1.1', [0])], 1, 1, true)]), () => latest('REMASTERED $root').words.fill(0x010101), [0x020202, 0x040404]);
runFrames(preset([list('1', [component(44, '1.1', [0])], 0, 1, true)]), () => latest('REMASTERED list:1:retained').words.fill(0xffffff), [0, 0]);
runFrames(preset([component(18, '1', [0, 0, 0]), component(44, '2', [0]), component(18, '3', [1, 0, 0])]), () => latest('REMASTERED $root').words.fill(0x123456), [0x123456, 0x123456]);
const failedRuntime = compileRemasteredPreset(graph, preset([component(44, '1', [0])]), 2, 2);
failedRuntime.update(audio);
const failingContext: any = { device, width: 2, height: 2, source: device.createBuffer({ size: 16 }), target: device.createBuffer({ size: 16 }), encoder: { copyBufferToBuffer() { throw new Error('injected encode failure'); } } };
throws(() => failedRuntime.encode(failingContext), 'encode failure propagates');
throws(() => failedRuntime.update(audio), 'partially advanced runtime cannot update again');
throws(() => failedRuntime.encode(failingContext), 'partially encoded runtime cannot resume');
throws(() => failedRuntime.detachStateForResize(), 'failed runtime cannot transfer partially advanced CPU state');
failedRuntime.destroy();
assert(buffers.filter(buffer => buffer.label.startsWith('REMASTERED')).every(buffer => buffer.destroyed), 'runtime destroys all owned resident surfaces');
// Actual composite pass, recording device: CPU phase behavior against the classic
// assembled registry, including a completed-frame resize. No WGSL is executed.
(globalThis as any).GPUShaderStage = { COMPUTE: 4 };
Object.assign((globalThis as any).GPUBufferUsage, { UNIFORM: 8 });
Object.assign(device, {
  createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
  createShaderModule: () => ({}), createBindGroup: (descriptor: any) => descriptor,
  createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
  queue: { writeBuffer(buffer: Buffer, offset: number, data: ArrayBuffer | ArrayBufferView, start = 0, length?: number) {
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset + start, length ?? data.byteLength - start)
      : new Uint8Array(data, start, length ?? data.byteLength - start);
    new Uint8Array(buffer.words.buffer).set(bytes, offset);
  } },
});
encoder.beginComputePass = () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} });
function scriptPayload(scripts: string[], words: number[]): Uint8Array {
  const texts = scripts.map(text => new TextEncoder().encode(text + '\0'));
  const bytes = new Uint8Array(1 + texts.reduce((n, text) => n + 4 + text.length, 0) + words.length * 4);
  bytes[0] = 1; let offset = 1;
  const view = new DataView(bytes.buffer);
  for (const text of texts) { view.setInt32(offset, text.length, true); offset += 4; bytes.set(text, offset); offset += text.length; }
  for (const word of words) { view.setInt32(offset, word, true); offset += 4; }
  return bytes;
}
const scopeWriter = { ...component(36, 'phase.scope'), payload: scriptPayload(['', 't=t+1;reg00=t;reg03=rand(1000);', '', 'n=0;t=10;reg02=reg02+1;'], [2, 1, 0xffffff, 0]) };
const dynamicWriter = { ...component(43, 'phase.dynamic'), payload: scriptPayload(['x=x+q*0;y=y;', 'q=q+2;reg01=q;', 'q=q+3;', 'q=20;reg02=reg02+1;'], [0, 1, 2, 2, 0, 0, 0, 0]) };
function customMovement(path: string): AvsComponent {
  const text = new TextEncoder().encode('x=x+reg00;y=y;\0');
  const payload = new Uint8Array(4 + 1 + 4 + text.length + 20), view = new DataView(payload.buffer);
  view.setInt32(0, 32767, true); payload[4] = 1; view.setInt32(5, text.length, true); payload.set(text, 9);
  view.setInt32(9 + text.length + 8, 1, true); // rectangular
  return { ...component(15, path), payload };
}
const phaseMirror = component(26, 'phase.mirror', [1, 15, 1, 1, 2]);
const phaseAst = preset([scopeWriter, dynamicWriter, customMovement('phase.movement'), customMovement('phase.movement2'), phaseMirror, component(18, 'phase.bank', [2, 0, 0])]);
let residentRandom = 0;
let phaseRuntime = compileRemasteredPreset(graph, phaseAst, 4, 2, { randomInt: () => [7, 3, 15][residentRandom++ % 3]! });
const classicPhase = new AvsCompatibilityRuntime(phaseAst, 4, 2);
classicPhase.render(audio, true);
assert(phaseRuntime.global.registers.every(value => value === 0), 'resident preparation executes no normal-frame or init scripts');
assert(latest('AVS custom Movement EEL uniforms').words.every(value => value === 0), 'Movement captured isolated registers at preinit');
let referenceRandom = 0;
const referenceScheduler = new RemasteredMirrorScheduler(() => [7, 3, 15][referenceRandom++ % 3]!);
for (let frame = 0; frame < 12; frame++) {
  const width = frame < 5 ? 4 : 6;
  if (frame === 5) {
    const state = phaseRuntime.detachStateForResize();
    throws(() => phaseRuntime.update(audio), 'detached old pass cannot advance retained VMs');
    phaseRuntime.destroy();
    phaseRuntime = compileRemasteredPreset(graph, phaseAst, width, 2, { state });
    throws(() => compileRemasteredPreset(graph, phaseAst, width, 2, { state }), 'CPU state cannot attach to two GPU passes');
    classicPhase.resize(width, 2);
    assert(latest('REMASTERED $root').words.every(value => value === 0), 'resize clears resident feedback pixels');
    assert(latest('AVS custom Movement EEL uniforms').words.every(value => value === 0), 'resized Movement map still reads isolated registers');
  }
  const frameAudio = { ...audio, beat: frame % 3 === 0 };
  classicPhase.render(frameAudio);
  phaseRuntime.update(frameAudio);
  assert(phaseRuntime.global.registers.every((value, index) => value === classicPhase.registry.eelGlobal.registers[index]), `assembled classic VM/init/RNG/global continuity frame ${frame}`);
  const expectedMirror = prepareExactAvsMirrorGpuFrame(referenceScheduler.next(phaseMirror.path, decodeAvsMirror(phaseMirror.payload), frameAudio.beat), width, 2);
  assert(expectedMirror.every((value, index) => value === latest('AVS exact Mirror CPU-state uniform').words[index]), `mirror smooth/random scheduling survives resize frame ${frame}`);
  const output = device.createBuffer({ size: width * 2 * 4 });
  throws(() => phaseRuntime.detachStateForResize(), 'resize cannot drop a pending updated frame');
  phaseRuntime.encode({ device, encoder, width, height: 2, source: output, target: output } as any);
}
assert(residentRandom === referenceRandom, 'resize preserves scheduler random consumption');
const retainedState = phaseRuntime.detachStateForResize();
assert(retainedState.bufferPhases.get('phase.bank') === 0, 'Buffer Save alternation retained after even frame count');
throws(() => compileRemasteredPreset(graph, preset([]), 6, 2, { state: retainedState }), 'resize transfer rejects a different AST');
phaseRuntime.destroy();
const freshRuntime = compileRemasteredPreset(graph, phaseAst, 6, 2);
assert(freshRuntime.global.registers.every(value => value === 0), 'fresh load/device recovery can reset phase by omitting state');
freshRuntime.destroy();

// Direct classic regression from review: Scope writes shared reg00=1 but custom
// Movement must keep the identity map from its separate zero-valued register bank.
const isolatedAst = preset([{ ...scopeWriter, payload: scriptPayload(['', 'reg00=1;', '', 'n=0;'], [2, 1, 0xffffff, 0]) }, customMovement('isolation.map')]);
const isolatedClassic = new AvsCompatibilityRuntime(isolatedAst, 4, 2);
isolatedClassic.render(audio, true);
isolatedClassic.framebuffer.pixels.set([1, 2, 3, 4, 5, 6, 7, 8]);
isolatedClassic.render(audio);
assert(isolatedClassic.framebuffer.pixels.every((value, index) => value === index + 1), 'classic assembled Movement preserves isolated identity map');
const isolatedResident = compileRemasteredPreset(graph, isolatedAst, 4, 2);
isolatedResident.update(audio);
assert(isolatedResident.global.registers[0] === 1, 'preceding scope advances shared bank');
assert(latest('AVS custom Movement EEL uniforms').words.every(value => value === 0), 'resident Movement remains isolated after preceding frame script');
isolatedResident.destroy();
// Resize on an odd alternating phase creates a readable zero bank before load.
// A following ordinary load and depth reader must see that zero resource.
{
  const ast=preset([component(18,'resize.alternating',[2,0,0]),component(18,'resize.reader',[1,0,0])]);
  let resident=compileRemasteredPreset(graph,ast,2,2);
  const classic=new AvsCompatibilityRuntime(ast,2,2);
  const encodeFrame=(width:number)=>{const output=device.createBuffer({size:width*2*4});resident.update(audio);resident.encode({device,encoder,width,height:2,source:output,target:output} as any);return output;};
  latest('REMASTERED $root').words.fill(0xabcdef);classic.framebuffer.pixels.fill(0xabcdef);
  classic.render(audio);encodeFrame(2);
  const state=resident.detachStateForResize();resident.destroy();resident=compileRemasteredPreset(graph,ast,3,2,{state});classic.resize(3,2);
  latest('REMASTERED $root').words.fill(0x123456);classic.framebuffer.pixels.fill(0x123456);
  classic.render(audio);const output=encodeFrame(3);
  assert(output.words.every((value,index)=>value===classic.framebuffer.pixels[index]&&value===0),'alternating resize load consumes zero bank like classic');
  const bank=latest('AVS global buffer 0');
  assert(bank && bank.words.every(value=>value===0),'alternating load creates zero resource visible to subsequent depth readers');
  resident.destroy();
}
// Custom BPM modifies subsequent siblings but does not escape its containing
// list. Compare script-observed beat sequences and scheduler continuity at resize.
for (const words of [[0,1,0,0,100,1,0],[1,1,0,0,100,1,0],[1,0,1,0,100,2,0],[1,0,0,1,100,1,0],[1,0,0,1,100,1,3]]) {
  let ticks = 0;
  const observer = (path: string, register: number) => ({ ...component(36, path), payload: scriptPayload(['', `reg${register}=b;reg${register+1}=reg${register+1}+b;`, '', 'n=0;'], [2,1,0xffffff,0]) });
  const ast = preset([component(33,'beat.root',words),observer('beat.first',10),
    list('beat.list',[component(33,'beat.inner',[1,0,0,1,100,1,0]),observer('beat.inside',12)],1,1),observer('beat.after',14)]);
  const classic = new AvsCompatibilityRuntime(ast,4,2,registerAvsBeatParticleEffects(createAvsCompatibilityRegistry(),{now:()=>ticks}));
  let resident = compileRemasteredPreset(graph,ast,4,2,{now:()=>ticks});
  classic.render(audio,true);
  for(let frame=0;frame<36;frame++) {
    ticks=frame*43;
    const width=frame<17?4:6;
    if(frame===17){const state=resident.detachStateForResize();resident.destroy();resident=compileRemasteredPreset(graph,ast,width,2,{state});classic.resize(width,2);}
    const input={...audio,beat:frame%3===0};classic.render(input);resident.update(input);
    assert(resident.global.registers.every((value,index)=>value===classic.registry.eelGlobal.registers[index]),`Custom BPM sibling/list/resize parity ${words} frame ${frame}`);
    const output=device.createBuffer({size:width*2*4});resident.encode({device,encoder,width,height:2,source:output,target:output} as any);
  }
  resident.destroy();
}
console.log(`remastered-runtime-check: PASS (${assertions} assertions; 2 actual presets; 160 classic mirror comparisons; 5 resource scheduling scenarios; encode-failure quarantine; assembled VM/register/mirror resize continuity; Movement isolation; no GPU execution)`);
