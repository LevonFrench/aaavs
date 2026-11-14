import { assessRemasteredInterleave, decodeRemasteredInterleave, RemasteredInterleaveGpuPass, RemasteredInterleaveState } from '../src/avs/remastered-interleave.ts';
import { interleaveCases, interleaveShaderMirror } from './avs-remastered-interleave-cases.ts';

let checks = 0;
function assert(condition: boolean, message: string): void { checks++; if (!condition) throw new Error(message); }
for (const test of interleaveCases()) {
  const actual = interleaveShaderMirror(test);
  assert(actual.every((p, i) => p === test.expected[i]), `Classic parity ${test.label}`);
}
const defaults = decodeRemasteredInterleave(new Uint8Array());
assert(defaults.normalX === 1 && defaults.normalY === 1 && defaults.duration === 4 && defaults.enabled, 'Truncated payload defaults');
for (const duration of [-449, 65, Infinity, NaN, 1.5]) assert(!assessRemasteredInterleave({ ...defaults, duration }).eligible, `Reject pathological duration ${duration}`);
assert(!assessRemasteredInterleave({ ...defaults, normalX: 2147483648 }).eligible, 'Reject out of range dimensions');

// GPU seam tested without starting a browser: uploads only 32 bytes, never pixels,
// encode does not advance phase, and recreating a pass retains caller state.
Object.assign(globalThis, { GPUBufferUsage: { UNIFORM: 1, COPY_DST: 2 }, GPUShaderStage: { COMPUTE: 4 } });
let uploaded = new Uint32Array(), destroyed = 0, dispatches = 0;
const device = {
  createBuffer: () => ({ destroy: () => { destroyed++; } }), createBindGroupLayout: () => ({}), createPipelineLayout: () => ({}),
  createShaderModule: () => ({}), createComputePipeline: () => ({}), createBindGroup: () => ({}),
  queue: { writeBuffer: (_buffer: unknown, _offset: number, data: Uint32Array) => { uploaded = data.slice(); } },
} as unknown as GPUDevice;
const state = new RemasteredInterleaveState({ ...defaults, normalX: 2, normalY: 3, beatX: 11, beatY: 7, onBeat: true });
const pass = new RemasteredInterleaveGpuPass(device, state);
const encoder = { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() { dispatches++; }, end() {} }) } as unknown as GPUCommandEncoder;
const context = (width: number, height: number) => ({ device, encoder, width, height, source: { size: width * height * 4 } as GPUBuffer, target: { size: width * height * 4 } as GPUBuffer });
pass.update(true); pass.encode(context(3, 5));
assert(uploaded.length === 8 && uploaded[2] === 11 && uploaded[3] === 7, 'Beat phase uploaded as 32 bytes');
pass.encode(context(8, 7));
assert(uploaded[2] === 11 && uploaded[0] === 8 && dispatches === 2, 'Encode and resize do not schedule phase');
pass.destroy(); pass.destroy();
const resized = new RemasteredInterleaveGpuPass(device, state); resized.update(false); resized.encode(context(8, 7));
assert(uploaded[2] === 9 && uploaded[3] === 6, 'CPU smoothing survives pass recreation');
resized.destroy(); assert(destroyed === 2, 'Destroy is idempotent');
console.log(`avs-remastered-interleave-check: PASS (${checks} assertions, ${interleaveCases().length} classic frames)`);
