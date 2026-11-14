import { strict as assert } from 'node:assert';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank, blendPixel } from '../src/avs/framebuffer.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { RemasteredStarfieldState, RemasteredStarfieldGpuPass } from '../src/avs/remastered-starfield.ts';
import { fixtures, sizes, line, audio, background, component } from './remastered-starfield-cases.ts';
let assertions = 0, overlaps = 0, events = 0;
for (const c of [...fixtures, component(false, true, 0xffffff, true, 0)]) {
  const forcedOverlap = c === fixtures[7] || !fixtures.includes(c);
  const random = forcedOverlap ? () => 128 : undefined;
  const classic = registerAvsBeatParticleEffects(new AvsEffectRegistry(), { random }).handler(c)!;
  const state = new RemasteredStarfieldState(c, 31, 19, random);
  const initial = new AvsFramebuffer(31, 19);
  classic({ component: c, input: initial, output: initial, audio: audio(1), beat: false, preinit: true, line, buffers: new AvsBufferBank() });
  for (let frame = 0; frame < 72; frame++) {
    const [width, height] = sizes[Math.floor(frame / 24)]!;
    state.resize(width, height);
    const reference = new AvsFramebuffer(width, height), seed = background(width * height, frame);
    reference.pixels.set(seed); const a = audio(frame + 1), preinit = frame === 13;
    classic({ component: c, input: reference, output: reference, audio: a, beat: a.beat, preinit, line, buffers: new AvsBufferBank() });
    state.update(a, line, preinit);
    const actual = seed.slice(), visited = new Set<number>(); let eventCount = 0;
    for (let i = 0; i < state.count; i++) {
      const pixel = state.pairs[i * 2]!; assert.ok(!visited.has(pixel)); visited.add(pixel);
      let cursor = state.pairs[i * 2 + 1]!, chain = 0;
      while (cursor !== 0xffffffff) {
        assert.ok(cursor < state.eventCount && chain < 4095); chain++; eventCount++;
        const color = state.events[cursor * 2]!;
        actual[pixel] = state.config.additive ? blendPixel(color, actual[pixel]!, 'additive')
          : state.config.average ? blendPixel(color, actual[pixel]!, 'average') : color;
        cursor = state.events[cursor * 2 + 1]!;
      }
      if (chain > 1) overlaps++;
    }
    assert.equal(eventCount, state.eventCount); assert.ok(eventCount <= 4095);
    if (preinit || !state.config.enabled) assert.equal(state.count, 0);
    assert.deepEqual(actual, reference.pixels, `fixture ${fixtures.indexOf(c)} frame ${frame}`);
    assertions += 3; events += eventCount;
  }
}
assert.ok(overlaps > 0 && events > 0); assertions++;
Object.assign(globalThis, { GPUBufferUsage: { STORAGE: 128, COPY_DST: 8, UNIFORM: 64 }, GPUShaderStage: { COMPUTE: 4 } });
const uploads: number[] = []; let copied = 0, dispatched = 0;
const device = { createBuffer: ({ size }: { size: number }) => ({ size, destroy() {} }), createBindGroupLayout: () => ({}),
  createPipelineLayout: () => ({}), createShaderModule: () => ({}), createComputePipeline: () => ({}), createBindGroup: () => ({}),
  queue: { writeBuffer(_b: unknown, _o: number, data: ArrayBuffer | Uint32Array, _start?: number, bytes?: number) { uploads.push(bytes ?? data.byteLength); } } } as unknown as GPUDevice;
const pass = new RemasteredStarfieldGpuPass(device, fixtures[2]!, 31, 19);
pass.update(audio(1), line);
assert.deepEqual(uploads, [pass.state.count * 8, pass.state.eventCount * 8, 16]); assertions++;
const encoder = { copyBufferToBuffer() { copied++; }, beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() { dispatched++; }, end() {} }) } as unknown as GPUCommandEncoder;
const context = { device, encoder, width: 31, height: 19, source: { size: 31 * 19 * 4 } as GPUBuffer, target: { size: 31 * 19 * 4 } as GPUBuffer };
pass.encode(context); assert.equal(copied, 1); assert.equal(dispatched, 1);
assert.throws(() => pass.encode({ ...context, source: context.target }), /distinct/); assertions += 3;
const retained = pass.state; pass.destroy(); pass.destroy();
const resized = new RemasteredStarfieldGpuPass(device, fixtures[2]!, 64, 37, retained);
assert.equal(resized.state, retained); resized.destroy(); assertions++;
assert.throws(() => resized.update(audio(1), line), /destroyed/); assertions++;
console.log(`remastered-starfield-check: PASS (${assertions} frame/API assertions, ${events} draw events, ${overlaps} overlapping chains; CPU and recording device only)`);
