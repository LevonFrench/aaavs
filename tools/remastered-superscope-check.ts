import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { blendLine } from '../src/avs/effects/core.ts';
import { registerAvsSuperScope } from '../src/avs/effects/superscope.ts';
import { RemasteredSuperScopeWrites, RemasteredSuperScopeGpuPass } from '../src/avs/remastered-superscope.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import type { AvsComponent, AvsAudioFrame } from '../src/avs/types.ts';

let checks = 0;
function payload(point: string, init: string, lines: boolean): Uint8Array {
  const texts = [point, 't=t+0.071;reg00=reg00+1;', '', init].map(s => new TextEncoder().encode(s + '\0'));
  const out = new Uint8Array(1 + texts.reduce((n, s) => n + s.length + 4, 0) + 20);
  const view = new DataView(out.buffer); let pos = 1; out[0] = 1;
  for (const text of texts) { view.setUint32(pos, text.length, true); pos += 4; out.set(text, pos); pos += text.length; }
  for (const value of [2, 2, 0xff0000, 0x00ff80, lines ? 1 : 0]) { view.setInt32(pos, value, true); pos += 4; }
  return out;
}
function component(point: string, init: string, lines = true): AvsComponent {
  return { effectId: 36, apeId: null, payload: payload(point, init, lines), path: 'scope-test', fileOffset: 0, children: [], list: null, listCode: null };
}
function audio(frame: number): AvsAudioFrame {
  const waveform = [new Uint8Array(576), new Uint8Array(576)] as const;
  const spectrum = [new Uint8Array(576), new Uint8Array(576)] as const;
  for (let c = 0; c < 2; c++) for (let i = 0; i < 576; i++) {
    waveform[c][i] = Math.trunc(Math.sin(i * .071 + frame * .3 + c) * 100) & 255;
    spectrum[c][i] = (i * 37 + frame * 17 + c * 13) & 255;
  }
  return { waveform, spectrum, beat: frame % 3 === 0, beatLevel: 1024 };
}
const fixtures = [
  component('x=sin(i*30+t)*1.3;y=cos(i*17-t)*1.3;red=i;green=1-i;blue=rand(100)/100;linesize=5;', 'n=800'),
  component('x=i*3-1.5;y=sin(t);red=0;green=0;blue=0;linesize=5;', 'n=2'),
  component('x=0;y=0;red=0;green=0;blue=0;', 'n=3', false),
  component('x=sin(i*30+t)*1.3;y=cos(i*17-t)*1.3;red=.009;green=.017;blue=.023;linesize=1+rand(12);', 'n=800'),
  component('x=sin(i*25+t);y=cos(i*23);drawmode=below(i,.5);skip=above(i,.9);', 'n=800', false),
];
const frozen = [
  '59e929e350016235cd65a34e0e30906f8cfc351589e377f311acd71e6c5ca8c9',
  '0d698cd917d1ddd37b51dd439d615a05afacfd37f15d154dcefebaeea0a37d8b',
];
function scopes(nodes: readonly AvsComponent[]): AvsComponent[] {
  return nodes.flatMap(c => [...(c.effectId === 36 ? [c] : []), ...scopes(c.children)]);
}
for (const hash of frozen) {
  const ast = parseAvsPreset(readFileSync(`.local/remastered/gpu-baseline/presets/${hash}.avs`));
  const found = scopes(ast.components); assert.equal(found.length, 2); fixtures.push(...found); checks++;
}
let seed = 12345;
for (const [width, height] of [[7, 5], [63, 37], [320, 180]]) for (const fixture of fixtures) for (const blendMode of [0, 1]) {
  const reference = new AvsFramebuffer(width!, height!);
  const captured = new AvsFramebuffer(width!, height!);
  const writes = new RemasteredSuperScopeWrites(width! * height!);
  const cpuGlobal = new AvsEelGlobalState(), sinkGlobal = new AvsEelGlobalState();
  const cpu = registerAvsSuperScope(new AvsEffectRegistry(cpuGlobal)).handler(fixture)!;
  const sink = registerAvsSuperScope(new AvsEffectRegistry(sinkGlobal), sinkGlobal, writes).handler(fixture)!;
  for (let frame = 0; frame < 8; frame++) {
    for (let i = 0; i < reference.pixels.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; reference.pixels[i] = seed; }
    captured.pixels.set(reference.pixels);
    const context = { component: fixture, input: reference, output: reference, buffers: new AvsBufferBank(),
      audio: audio(frame), beat: frame % 3 === 0, line: { blendMode, lineWidth: 1 + frame % 7, adjustableAlpha: frame * 31 }, preinit: false };
    cpu(context); writes.begin(); sink({ ...context, input: captured, output: captured });
    const pairs = writes.pairs(); const unique = new Set<number>();
    for (let i = 0; i < pairs.length; i += 2) { unique.add(pairs[i]!); captured.pixels[pairs[i]!] = blendLine(pairs[i + 1]!, captured.pixels[pairs[i]!]!, blendMode, 0); }
    if (fixture === fixtures[1] && blendMode === 0) {
      assert.ok(pairs.length > 0, 'black line emits writes');
      for (let i = 1; i < pairs.length; i += 2) assert.equal(pairs[i], 0, 'black overwrite retained');
      checks++;
    }
    assert.equal(unique.size, writes.count);
    assert.deepEqual(captured.pixels, reference.pixels, `exact capture mode ${blendMode} ${fixture.path} ${width}x${height} frame ${frame}`);
    checks += 2;
  }
}
// Exercise the concrete bridge with a non-GPU recording device: uploads, rejection
// before persistent EEL advances, exact binding range, no duplicate scatter slots.
Object.assign(globalThis, { GPUBufferUsage: { STORAGE: 128, COPY_DST: 8 }, GPUShaderStage: { COMPUTE: 4 } });
let uploaded = new Uint32Array(); let copied = 0; let dispatched = 0;
const device = {
  createBuffer: ({ size }: { size: number }) => ({ size, destroy() {} }),
  createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}),
  createComputePipeline: () => ({}), createBindGroup: () => ({}),
  queue: { writeBuffer(_b: unknown, _o: number, source: ArrayBuffer, offset: number, size: number) { uploaded = new Uint32Array(source, offset, size / 4).slice(); } },
} as unknown as GPUDevice;
const global = new AvsEelGlobalState();
// Preserve the original CPU-sparse reconstruction contract independently of the GPU line path.
const scope = new RemasteredSuperScopeGpuPass(device, fixtures[0]!, 63, 37, global, undefined, false);
const beforeReject = global.registers.slice();
assert.throws(() => scope.update(audio(0), { blendMode: 10, lineWidth: 5, adjustableAlpha: 128 }), /line blends 0 to 9/); checks++;
assert.deepEqual(global.registers, beforeReject); checks++;
const afterReject = global.registers.slice();
scope.update(audio(0), { blendMode: 0, lineWidth: 5, adjustableAlpha: 128 });
assert.equal(global.registers[0], afterReject[0]! + 1); checks++;
assert.equal(uploaded.length, scope.writes.count * 2); checks++;
const encoder = { copyBufferToBuffer() { copied++; }, beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() { dispatched++; }, end() {} }) } as unknown as GPUCommandEncoder;
scope.encode({ device, encoder, width: 63, height: 37, source: { size: 63 * 37 * 4 } as GPUBuffer, target: { size: 63 * 37 * 4 } as GPUBuffer });
assert.equal(copied, 1); assert.equal(dispatched, 1); checks += 2;
scope.destroy(); scope.destroy();
// Animated sparse raster bridge survives GPU surface replacement at new sizes.
// Compare against one classic registry retained over the same resize sequence.
const animated = fixtures[0]!;
const classicResizeGlobal = new AvsEelGlobalState(), residentResizeGlobal = new AvsEelGlobalState();
const classicResizeRender = registerAvsSuperScope(new AvsEffectRegistry(classicResizeGlobal)).handler(animated)!;
let residentResize = new RemasteredSuperScopeGpuPass(device, animated, 31, 19, residentResizeGlobal, undefined, false);
for (let frame = 0; frame < 15; frame++) {
  const [width, height] = frame < 4 ? [31, 19] : frame < 9 ? [45, 23] : [17, 11];
  if (frame === 4 || frame === 9) {
    const state = residentResize.state;
    residentResize.destroy();
    residentResize = new RemasteredSuperScopeGpuPass(device, animated, width!, height!, residentResizeGlobal, state, false);
  }
  const classicPixels = new AvsFramebuffer(width!, height!);
  const reconstructed = new Uint32Array(width! * height!);
  for (let pixel = 0; pixel < reconstructed.length; pixel++) {
    const color = (Math.imul(pixel, 9781751) + Math.imul(frame, 7929731)) >>> 0;
    reconstructed[pixel] = color; classicPixels.pixels[pixel] = color;
  }
  const line = { blendMode: frame % 2, lineWidth: 1 + frame % 7, adjustableAlpha: frame * 17 };
  classicResizeRender({ component: animated, input: classicPixels, output: classicPixels, audio: audio(frame),
    beat: frame % 3 === 0, preinit: false, buffers: new AvsBufferBank(), line });
  residentResize.update(audio(frame), line);
  const pairs = residentResize.writes.pairs();
  for (let index = 0; index < pairs.length; index += 2) reconstructed[pairs[index]!] = blendLine(pairs[index + 1]!, reconstructed[pairs[index]!]!, line.blendMode, 0);
  assert.deepEqual(reconstructed, classicPixels.pixels, `animated seeded scope sparse pixels across resize frame ${frame}`);
  assert.deepEqual(residentResizeGlobal.registers, classicResizeGlobal.registers, `scope phase register continuity frame ${frame}`);
  checks += 2;
  residentResize.encode({ device, encoder, width: width!, height: height!, source: { size: width! * height! * 4 } as GPUBuffer, target: { size: width! * height! * 4 } as GPUBuffer });
}
residentResize.destroy();
// Black points are real additive writes (clear high byte), while the classic
// raster intentionally skips black additive lines. Repeated colors must sum.
const aggregate = new RemasteredSuperScopeWrites(2);
aggregate.begin();
aggregate.point(0, 0xff102080, 1, 255); aggregate.point(0, 0xff208090, 1, 0);
aggregate.point(1, 0xff000000, 1, 64);
assert.deepEqual([...aggregate.pairs()], [0, 0x30a0ff, 1, 0]); checks++;
aggregate.begin(); aggregate.point(0, 0x010203, 1, 0);
assert.deepEqual([...aggregate.pairs()], [0, 0x010203]); checks++;
for (const mode of [-1, 10, 11, 255, 2.5, NaN]) {
  const registers = residentResizeGlobal.registers.slice();
  assert.throws(() => residentResize.state.update(audio(0), { blendMode: mode, lineWidth: 1, adjustableAlpha: 1 }), /line blends/);
  assert.deepEqual(residentResizeGlobal.registers, registers); checks += 2;
}
console.log(`remastered-superscope-check: PASS (${checks} assertions; exact CPU capture/reconstruction, 15 animated resize frames, and recording device only, no GPU execution)`);

