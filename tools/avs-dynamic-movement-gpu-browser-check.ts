import { AVS_AUDIO_SAMPLES, AvsEelGlobalState, type AvsAudioFrame } from '../src/avs/index.ts';
import { decodeAvsDynamicMovement, type AvsDynamicMovementConfig } from '../src/avs/effects/dynamic-movement.ts';
import {
  AvsDynamicMovementGpuMapGenerator, EnhancedDynamicMovementGpuPass, type AvsDynamicMovementGpuMap,
} from '../src/avs/effects/dynamic-movement-gpu.ts';
import {
  compileEnhancedDynamicMovementResident, EnhancedDynamicMovementResidentGpuPass, EnhancedDynamicMovementResidentState,
} from '../src/avs/effects/dynamic-movement-eel-gpu.ts';

void run().catch(error => finish({ error: error instanceof Error ? error.stack : String(error) }));

async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('no adapter');
  const device = await adapter.requestDevice();
  const width = 64, height = 36;
  const audio: AvsAudioFrame = {
    waveform: [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)],
    spectrum: [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)], beat: false, beatLevel: 0,
  };
  const source = pixels(width * height);
  const uploaded = await checkUploadedMap(device, audio, source, width, height);
  const resident = await checkResidentMap(device, audio, source, width, height);
  const timingWidth = 640, timingHeight = 360, timingSource = pixels(timingWidth * timingHeight);
  const timingConfig = decodeAvsDynamicMovement(payload());
  const timingProgram = compileEnhancedDynamicMovementResident(timingConfig);
  if (!timingProgram.eligible) throw new Error(timingProgram.reason);
  const uploadedTiming = await benchmark(device, timingSource, timingWidth, timingHeight, () => {
    const generator = new AvsDynamicMovementGpuMapGenerator(timingConfig, new AvsEelGlobalState(), 1);
    const pass = new EnhancedDynamicMovementGpuPass(device, generator, timingWidth, timingHeight);
    return { pass, update: () => pass.update(audio) };
  });
  const residentTiming = await benchmark(device, timingSource, timingWidth, timingHeight, () => {
    const state = new EnhancedDynamicMovementResidentState(timingConfig, timingProgram.program, new AvsEelGlobalState(), 1);
    const pass = new EnhancedDynamicMovementResidentGpuPass(device, state, timingWidth, timingHeight);
    return { pass, update: () => pass.update(audio) };
  });
  finish({ pass: true, uploaded, resident, warmed640x360: { uploadedMapMs: uploadedTiming, residentMapMs: residentTiming } });
}

async function benchmark(
  device: GPUDevice,
  source: Uint32Array,
  width: number,
  height: number,
  create: () => { pass: { encode(context: { device: GPUDevice; encoder: GPUCommandEncoder; width: number; height: number; source: GPUBuffer; target: GPUBuffer }): void; destroy(): void }; update(): void },
): Promise<{ median: number; p95: number; iterations: number }> {
  const bytes = source.byteLength;
  const input = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const output = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE });
  device.queue.writeBuffer(input, 0, source);
  const { pass, update } = create();
  const runFrame = async (): Promise<number> => {
    const started = performance.now(); update();
    const encoder = device.createCommandEncoder(); pass.encode({ device, encoder, width, height, source: input, target: output });
    device.queue.submit([encoder.finish()]); await device.queue.onSubmittedWorkDone(); return performance.now() - started;
  };
  for (let index = 0; index < 5; index++) await runFrame();
  const samples: number[] = [];
  for (let index = 0; index < 20; index++) samples.push(await runFrame());
  samples.sort((a, b) => a - b);
  pass.destroy(); input.destroy(); output.destroy();
  return { median: samples[Math.trunc(samples.length / 2)]!, p95: samples[Math.trunc(samples.length * 0.95)]!, iterations: samples.length };
}

async function checkUploadedMap(
  device: GPUDevice, audio: AvsAudioFrame, source: Uint32Array, width: number, height: number,
): Promise<unknown> {
  const config = decodeAvsDynamicMovement(payload());
  const generator = new AvsDynamicMovementGpuMapGenerator(config, new AvsEelGlobalState(), 1);
  const map = generator.generate(audio, width, height);
  const expected = emulate(source, width, map);
  const result = await execute(device, source, width, height, (encoder, input, output) => {
    const pass = new EnhancedDynamicMovementGpuPass(device, generator, width, height);
    pass.update(audio); pass.encode({ device, encoder, width, height, source: input, target: output }); return pass;
  });
  assertPixels(result.actual, expected);
  result.pass.destroy();
  return { exactPixels: result.actual.length, submitGpuReadbackMs: result.ms, hostUploadBytes: width * height * 8 };
}

async function checkResidentMap(
  device: GPUDevice, audio: AvsAudioFrame, source: Uint32Array, width: number, height: number,
): Promise<unknown> {
  const base = decodeAvsDynamicMovement(payload());
  const config: AvsDynamicMovementConfig = {
    ...base, point: 'x=0;y=0;alpha=1', rectangular: true, bilinear: false, blend: false, wrap: false,
  };
  const compiled = compileEnhancedDynamicMovementResident(config);
  if (!compiled.eligible) throw new Error(compiled.reason);
  const expected = new Uint32Array(source.length).fill(source[Math.trunc(width * 0.5) + Math.trunc(height * 0.5) * width]!);
  const result = await execute(device, source, width, height, (encoder, input, output) => {
    const state = new EnhancedDynamicMovementResidentState(config, compiled.program, new AvsEelGlobalState(), 1);
    const pass = new EnhancedDynamicMovementResidentGpuPass(device, state, width, height);
    pass.update(audio); pass.encode({ device, encoder, width, height, source: input, target: output }); return pass;
  });
  assertPixels(result.actual, expected);
  result.pass.destroy();
  return { exactEnhancedPixels: result.actual.length, submitGpuReadbackMs: result.ms, hostUploadBytes: 64 };
}

async function execute<T extends { destroy(): void }>(
  device: GPUDevice,
  source: Uint32Array,
  width: number,
  height: number,
  encode: (encoder: GPUCommandEncoder, input: GPUBuffer, output: GPUBuffer) => T,
): Promise<{ actual: Uint32Array; ms: number; pass: T }> {
  const bytes = source.byteLength;
  const input = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const output = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  device.queue.writeBuffer(input, 0, source);
  device.pushErrorScope('validation');
  const encoder = device.createCommandEncoder();
  const pass = encode(encoder, input, output);
  encoder.copyBufferToBuffer(output, 0, read, 0, bytes);
  const started = performance.now();
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const ms = performance.now() - started;
  const validation = await device.popErrorScope();
  if (validation) throw validation;
  const actual = new Uint32Array(new Uint32Array(read.getMappedRange()).slice());
  read.unmap(); input.destroy(); output.destroy(); read.destroy();
  return { actual, ms, pass };
}

function assertPixels(actual: Uint32Array, expected: Uint32Array): void {
  for (let index = 0; index < actual.length; index++) {
    if (actual[index] !== expected[index]) throw new Error(`pixel ${index}: ${actual[index]!.toString(16)} != ${expected[index]!.toString(16)}`);
  }
}

function payload(): Uint8Array {
  const strings = ['x=x+0.05*sin(d*5);y=y+0.03*cos(r);alpha=0.25+0.5*d', '', '', ''].map(value => new TextEncoder().encode(value));
  const out = new Uint8Array(1 + strings.reduce((sum, value) => sum + 4 + value.length, 0) + 32);
  const view = new DataView(out.buffer); let offset = 0; out[offset++] = 1;
  for (const value of strings) { view.setUint32(offset, value.length, true); offset += 4; out.set(value, offset); offset += value.length; }
  for (const value of [1, 1, 16, 16, 1, 0, 0, 0]) { view.setInt32(offset, value, true); offset += 4; }
  return out;
}

function emulate(source: Uint32Array, width: number, map: AvsDynamicMovementGpuMap): Uint32Array {
  const output = new Uint32Array(source.length), table = (a: number, b: number) => Math.trunc((a / 255) * b);
  for (let index = 0; index < source.length; index++) {
    const offset = map.packed[index * 2]!, extra = map.packed[index * 2 + 1]!;
    const fx = extra & 255, fy = (extra >>> 8) & 255;
    const weights = [table(255 - fx, 255 - fy), table(fx, 255 - fy), table(255 - fx, fy), table(fx, fy)];
    const samples = [source[offset]!, source[offset + 1]!, source[offset + width]!, source[offset + width + 1]!];
    const channel = (shift: number) => samples.reduce((sum, pixel, sample) => sum + table((pixel >>> shift) & 255, weights[sample]!), 0) & 255;
    const sampled = channel(0) | (channel(8) << 8) | (channel(16) << 16);
    const alpha = (extra >>> 16) & 255, inverse = 255 - alpha, current = source[index]!;
    const blend = (shift: number) => table((sampled >>> shift) & 255, alpha) + table((current >>> shift) & 255, inverse);
    output[index] = blend(0) | (blend(8) << 8) | (blend(16) << 16);
  }
  return output;
}

function pixels(count: number): Uint32Array {
  let state = 0x44594e41; const output = new Uint32Array(count);
  for (let index = 0; index < count; index++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; output[index] = state & 0xffffff; }
  return output;
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value, null, 2); document.documentElement.dataset.done = 'true'; }
