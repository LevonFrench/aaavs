import { strict as assert } from 'node:assert';
import { RemasteredScopeLines } from '../src/avs/remastered-scope-lines.ts';
import { RemasteredSuperScopeGpuPass } from '../src/avs/remastered-superscope.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

let checks = 0;
const lines = new RemasteredScopeLines(63, 37);
assert.equal(lines.capture(0, 0, 10, 10, 0xffffff, 1, 1), false); checks++;
lines.enabled = true;
assert.equal(lines.capture(0, 0, 10, 10, 0xffffff, 1, 0), false); checks++;
assert.equal(lines.capture(0, 0, 10, 10, 0xffffff, 1, 1), true); checks++;
assert.deepEqual([...lines.descriptors()], [0, 0, 10, 10, 0xffffff, 1]); checks++;
for (const coordinate of [32769, -32769, NaN, Infinity, 1.5]) {
  assert.equal(lines.capture(coordinate, 0, 10, 10, 0xffffff, 1, 1), false); checks++;
}
assert.equal(lines.capture(0, 0, 10, 10, 0xffffff, Infinity, 1), false); checks++;
assert.equal(lines.count, 1); checks++;
lines.begin(); assert.equal(lines.count, 0); checks++;
lines.resize(31, 19); assert.equal(lines.count, 0); checks++;

function payload(): Uint8Array {
  const texts = ['x=i*1.8-.9;y=sin(i*12);', '', '', 'n=4;'].map(s => new TextEncoder().encode(s + '\0'));
  const out = new Uint8Array(1 + texts.reduce((n, s) => n + 4 + s.length, 0) + 20);
  const view = new DataView(out.buffer); let offset = 1; out[0] = 1;
  for (const item of texts) { view.setUint32(offset, item.length, true); offset += 4; out.set(item, offset); offset += item.length; }
  for (const value of [2, 1, 0xffffff, 1, 0]) { view.setInt32(offset, value, true); offset += 4; }
  return out;
}
const component: AvsComponent = { effectId: 36, apeId: null, payload: payload(), path: 'line-capture-check', fileOffset: 0, children: [], list: null, listCode: null };
const audio: AvsAudioFrame = { waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum: [new Uint8Array(576), new Uint8Array(576)], beat: false, beatLevel: 0 };
Object.assign(globalThis, { GPUBufferUsage: { STORAGE: 128, COPY_DST: 8 }, GPUShaderStage: { COMPUTE: 4 } });
const uploads: number[] = [];
const device = {
  limits: { maxStorageBufferBindingSize: 128 * 1024 * 1024 },
  createBuffer: ({ size }: { size: number }) => ({ size, destroy() {} }),
  createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}), createShaderModule: () => ({}),
  createComputePipeline: () => ({}), createBindGroup: () => ({}),
  queue: { writeBuffer(_buffer: unknown, _offset: number, _source: ArrayBuffer, _sourceOffset: number, size: number) { uploads.push(size); } },
} as unknown as GPUDevice;
const pass = new RemasteredSuperScopeGpuPass(device, component, 63, 37);
assert.equal(pass.state.lines.enabled, true); checks++;
pass.update(audio, { blendMode: 1, lineWidth: 1, adjustableAlpha: 128 });
assert.ok(pass.state.lines.count > 0); checks++;
assert.equal(pass.writes.count, 0); checks++;
assert.ok(uploads.includes(pass.state.lines.count * 24)); checks++;
let copies = 0, clears = 0, dispatches = 0;
const encoder = {
  copyBufferToBuffer() { copies++; }, clearBuffer() { clears++; },
  beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() { dispatches++; }, end() {} }),
} as unknown as GPUCommandEncoder;
pass.encode({ device, encoder, width: 63, height: 37,
  source: { size: 63 * 37 * 4 } as GPUBuffer, target: { size: 63 * 37 * 4 } as GPUBuffer });
assert.deepEqual([copies, clears, dispatches], [1, 1, 2]); checks++;
pass.update(audio, { blendMode: 0, lineWidth: 1, adjustableAlpha: 128 });
assert.equal(pass.state.lines.count, 0); checks++;
assert.ok(pass.writes.count > 0); checks++;
pass.destroy(); pass.destroy();
console.log(`remastered-scope-lines-check: PASS (${checks} assertions; capture bounds, reset, recording GPU passes, and mode-0 CPU fallback)`);
