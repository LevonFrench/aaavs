import { ExactAvsMirrorCpuState, ExactAvsMirrorGpuPass, planExactAvsMirrorGpu, renderExactAvsMirrorCpu, type AvsMirrorConfig } from '../src/avs/index.ts';
void run().catch(error => finish({ error: error instanceof Error ? error.stack : String(error) }));
async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable'); const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); if (!adapter) throw new Error('No WebGPU adapter'); const device = await adapter.requestDevice();
  let frames = 0, pixels = 0;
  for (const [width, height] of [[17, 11], [18, 12]] as const) for (const mode of [0, 1, 2, 4, 5, 8, 10, 15]) {
    const config = mirrorConfig({ mode }), state = new ExactAvsMirrorCpuState(); await differential(device, deterministicPixels(width * height, mode + width * 99), width, height, config, state.next(config)); frames++; pixels += width * height;
  }
  const config = mirrorConfig({ mode: 5, smooth: true, slower: 2 }), state = new ExactAvsMirrorCpuState();
  for (let index = 0; index < 18; index++) { await differential(device, deterministicPixels(19 * 13, 0x9000 + index), 19, 13, config, state.next(config)); frames++; pixels += 19 * 13; }
  finish({ pass: true, frames, pixels });
}
async function differential(device: GPUDevice, source: Uint32Array, width: number, height: number, config: AvsMirrorConfig, frame: ReturnType<ExactAvsMirrorCpuState['next']>): Promise<void> {
  const plan = planExactAvsMirrorGpu(config, width, height, { terminal: true, mirrorInstances: 1 }); if (!plan.eligible) throw new Error(plan.reason!); const pass = new ExactAvsMirrorGpuPass(device, plan); pass.updateFrame(frame);
  const bytes = source.byteLength, a = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }), b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC }), read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  device.queue.writeBuffer(a, 0, source.buffer as ArrayBuffer, source.byteOffset, source.byteLength); const encoder = device.createCommandEncoder(); pass.encode({ device, encoder, width, height, source: a, target: b }); encoder.copyBufferToBuffer(b, 0, read, 0, bytes); device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
  const actual = new Uint32Array(read.getMappedRange()), expected = renderExactAvsMirrorCpu(source, width, height, frame); for (let index = 0; index < actual.length; index++) if (actual[index] !== expected[index]) throw new Error(`pixel ${index}: ${actual[index]!.toString(16)} != ${expected[index]!.toString(16)}`);
  read.unmap(); pass.destroy(); a.destroy(); b.destroy(); read.destroy();
}
function mirrorConfig(overrides: Partial<AvsMirrorConfig> = {}): AvsMirrorConfig { return { enabled: true, mode: 5, randomOnBeat: false, smooth: false, slower: 4, ...overrides }; }
function deterministicPixels(count: number, seed: number): Uint32Array { const output = new Uint32Array(count); let state = seed >>> 0; for (let index = 0; index < count; index++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; output[index] = state >>> 0; } return output; }
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value, null, 2); document.documentElement.dataset.done = 'true'; }
