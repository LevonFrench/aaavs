import {
  ExactAvsBumpGpuPass, renderExactAvsBumpCpu,
  type AvsBumpConfig, type ExactAvsBumpGpuFrame,
} from '../src/avs/index.ts';

void run().catch(error => finish({ error: error instanceof Error ? error.stack : String(error) }));

async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter');
  const timestampQuery = adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: timestampQuery ? ['timestamp-query'] : [] });
  const fixtures: Array<{ config: AvsBumpConfig; frame: ExactAvsBumpGpuFrame }> = [
    { config: bumpConfig(), frame: { currentDepth: 100, lightX: 15, lightY: 9 } },
    { config: bumpConfig({ invertDepth: true }), frame: { currentDepth: 37, lightX: 0, lightY: 0 } },
    { config: bumpConfig({ showLight: true }), frame: { currentDepth: 140, lightX: 30, lightY: 18 } },
    { config: bumpConfig({ showLight: true }), frame: { currentDepth: 80, lightX: 31, lightY: 19 } },
    { config: bumpConfig({ additive: true }), frame: { currentDepth: 250, lightX: 7, lightY: 14 } },
    { config: bumpConfig({ average: true }), frame: { currentDepth: 0, lightX: 22, lightY: 4 } },
    { config: bumpConfig({ additive: true, average: true }), frame: { currentDepth: -30, lightX: 11, lightY: 8 } },
  ];
  let differentialPixels = 0;
  for (let index = 0; index < fixtures.length; index++) {
    const fixture = fixtures[index]!, source = deterministicPixels(31 * 19, 0xabc000 + index);
    source.fill(0, 7 * 31 + 8, 7 * 31 + 13);
    await differential(device, source, 31, 19, fixture.config, fixture.frame);
    differentialPixels += source.length;
  }

  const width = 640, height = 360, source = deterministicPixels(width * height, 0x1234abcd);
  const config = bumpConfig({ showLight: true });
  const frame = { currentDepth: 100, lightX: 320, lightY: 180 };
  const pass = new ExactAvsBumpGpuPass(device, config, width, height, { terminal: true });
  const bytes = source.byteLength;
  const a = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  device.queue.writeBuffer(a, 0, source.buffer as ArrayBuffer, source.byteOffset, source.byteLength);
  const cpuSamples: number[] = [], gpuWallSamples: number[] = [], encodeSubmitSamples: number[] = [], gpuKernelSamples: number[] = [];
  for (let sample = 0; sample < 17; sample++) {
    let started = performance.now(); renderExactAvsBumpCpu(source, width, height, config, frame); cpuSamples.push(performance.now() - started);
    pass.updateFrame(frame); const encoder = device.createCommandEncoder(); started = performance.now();
    pass.encode({ device, encoder, width, height, source: a, target: b });
    device.queue.submit([encoder.finish()]); encodeSubmitSamples.push(performance.now() - started);
    await device.queue.onSubmittedWorkDone(); gpuWallSamples.push(performance.now() - started);
  }
  if (timestampQuery) for (let sample = 0; sample < 17; sample++) {
    const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
    const resolve = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    const read = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    pass.updateFrame(frame); const encoder = device.createCommandEncoder();
    pass.encodeTimed({ device, encoder, width, height, source: a, target: b }, querySet, 0, 1);
    encoder.resolveQuerySet(querySet, 0, 2, resolve, 0); encoder.copyBufferToBuffer(resolve, 0, read, 0, 16);
    device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
    const values = new BigUint64Array(read.getMappedRange()); gpuKernelSamples.push(Number(values[1]! - values[0]!) / 1_000_000);
    read.unmap(); querySet.destroy(); resolve.destroy(); read.destroy();
  }
  finish({ pass: true, fixtures: fixtures.length, differentialPixels, width, height, timestampQuery,
    cpuMedianMs: median(cpuSamples.slice(2)), gpuWallMedianMs: median(gpuWallSamples.slice(2)),
    gpuEncodeSubmitMedianMs: median(encodeSubmitSamples.slice(2)), gpuKernelMedianMs: gpuKernelSamples.length ? median(gpuKernelSamples.slice(2)) : null,
    speedupVsCpu: median(cpuSamples.slice(2)) / median(gpuWallSamples.slice(2)),
    cpuSamples, gpuWallSamples, encodeSubmitSamples, gpuKernelSamples });
}

async function differential(device: GPUDevice, source: Uint32Array, width: number, height: number, config: AvsBumpConfig, frame: ExactAvsBumpGpuFrame): Promise<void> {
  const bytes = source.byteLength, a = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }), b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const pass = new ExactAvsBumpGpuPass(device, config, width, height, { terminal: true }); pass.updateFrame(frame);
  device.queue.writeBuffer(a, 0, source.buffer as ArrayBuffer, source.byteOffset, source.byteLength);
  const encoder = device.createCommandEncoder(); pass.encode({ device, encoder, width, height, source: a, target: b }); encoder.copyBufferToBuffer(b, 0, read, 0, bytes); device.queue.submit([encoder.finish()]);
  await read.mapAsync(GPUMapMode.READ); const actual = new Uint32Array(read.getMappedRange()), expected = renderExactAvsBumpCpu(source, width, height, config, frame);
  for (let index = 0; index < actual.length; index++) if (actual[index] !== expected[index]) {
    throw new Error(`pixel ${index}: ${actual[index]!.toString(16)} != ${expected[index]!.toString(16)}`);
  }
  read.unmap(); pass.destroy(); a.destroy(); b.destroy(); read.destroy();
}

function bumpConfig(overrides: Partial<AvsBumpConfig> = {}): AvsBumpConfig {
  return { enabled: true, onBeat: false, beatDurationFrames: 15, depth: 100, beatDepth: 100, additive: false, average: false,
    frame: '', beat: '', init: '', showLight: false, invertDepth: false, oldStyle: false, buffer: 0, ...overrides };
}
function deterministicPixels(count: number, seed: number): Uint32Array { const result = new Uint32Array(count); let state = seed >>> 0; for (let index = 0; index < count; index++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; result[index] = state & 0x00ffffff; } return result; }
function median(values: number[]): number { return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!; }
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value, null, 2); document.documentElement.dataset.done = 'true'; }
