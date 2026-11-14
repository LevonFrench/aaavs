import { strict as assert } from 'node:assert';
import { registerAvsBasicTransforms } from '../src/avs/effects/basic-transforms.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { RemasteredMosaicGpuPass, RemasteredMosaicState, assessRemasteredMosaic, renderRemasteredMosaicCpu } from '../src/avs/remastered-mosaic.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

let assertions = 0;
function component(values: number[], path: string): AvsComponent {
  const payload = new Uint8Array(values.length * 4), view = new DataView(payload.buffer);
  values.forEach((value, i) => view.setInt32(i * 4, value, true));
  return { effectId: 30, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null };
}
const cases = [
  [1, 50, 20, 0, 0, 0, 15], [1, 1, 99, 1, 0, 1, 3],
  [1, 99, 1, 0, 1, 1, 4], [1, 51, 25, 1, 1, 1, 0],
  [1, 0, 50, 0, 0, 0, 2], [1, 100, 0, 0, 0, 1, 2],
  [1, -5, 120, 1, 1, 1, 3], [0, 50, 25, 0, 0, 1, 4],
  [1], [],
];
const audio: AvsAudioFrame = { waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum: [new Uint8Array(576), new Uint8Array(576)], beat: false, beatLevel: 0 };
let seed = 0x12345678;
for (let fixture = 0; fixture < cases.length; fixture++) {
  const node = component(cases[fixture]!, `mosaic-case-${fixture}`);
  assert.equal(assessRemasteredMosaic(node).eligible, true); assertions++;
  const classic = registerAvsBasicTransforms(new AvsEffectRegistry()).handler(node)!;
  const state = new RemasteredMosaicState(node);
  for (const [width, height] of [[1, 1], [2, 1], [1, 3], [7, 5], [31, 17]]) {
    for (let frame = 0; frame < 14; frame++) {
      const input = new AvsFramebuffer(width!, height!), output = new AvsFramebuffer(width!, height!);
      for (let i = 0; i < input.pixels.length; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        input.pixels[i] = seed;
      }
      const beat = frame % 4 === 0 || frame === 5;
      const preinit = frame === 2;
      const result = classic({ component: node, input, output, audio, beat, preinit,
        line: { blendMode: 0, lineWidth: 1, adjustableAlpha: 128 }, buffers: new AvsBufferBank() });
      state.update(audio, width!, height!, beat, preinit);
      const rendered = renderRemasteredMosaicCpu(input.pixels, state, width!, height!);
      assert.equal(state.apply, result?.swap === true, `schedule fixture ${fixture}, ${width}x${height}, frame ${frame}`); assertions++;
      assert.deepEqual(rendered, result?.swap ? output.pixels : input.pixels,
        `pixels fixture ${fixture}, ${width}x${height}, frame ${frame}`); assertions++;
    }
  }
}
const wrong = { ...component([1], 'wrong'), effectId: 25 };
assert.equal(assessRemasteredMosaic(wrong).eligible, false); assertions++;
assert.throws(() => new RemasteredMosaicState(wrong), /Mosaic leaf/); assertions++;

Object.assign(globalThis, { GPUBufferUsage: { STORAGE: 128, COPY_DST: 8, UNIFORM: 64 }, GPUShaderStage: { COMPUTE: 4 } });
let uploaded = 0, copied = 0, dispatched = 0;
const device = {
  createBuffer: ({ size }: { size: number }) => ({ size, destroy() {} }),
  createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }),
  createBindGroup: () => ({}),
  queue: { writeBuffer() { uploaded++; } },
} as unknown as GPUDevice;
const node = component([1, 50, 25, 1, 1, 1, 3], 'recording-gpu');
const gpu = new RemasteredMosaicGpuPass(device, node, 7, 5);
gpu.update(audio);
assert.equal(gpu.state.apply, true); assertions++;
assert.equal(uploaded, 3); assertions++;
const encoder = { copyBufferToBuffer() { copied++; }, beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() { dispatched++; }, end() {} }) } as unknown as GPUCommandEncoder;
const context = { device, encoder, width: 7, height: 5, source: { size: 140 } as GPUBuffer, target: { size: 140 } as GPUBuffer };
gpu.encode(context);
assert.equal(copied, 0); assert.equal(dispatched, 1); assertions += 2;
gpu.update(audio); assert.equal(uploaded, 4, 'stable maps do not reupload'); assertions++;
gpu.destroy(); gpu.destroy();
assert.throws(() => gpu.update(audio), /destroyed/); assertions++;
console.log(`remastered-mosaic-check: PASS (${assertions} assertions; classic CPU pixels and schedule across tiny dimensions, beats, modes, and recording GPU)`);
