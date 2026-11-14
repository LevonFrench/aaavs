import { RemasteredInterleaveGpuPass, RemasteredInterleaveState } from '../src/avs/remastered-interleave.ts';
import { interleaveCases } from './avs-remastered-interleave-cases.ts';

void run().catch(error => finish({ pass: false, error: error instanceof Error ? error.stack : String(error) }));
async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No WebGPU adapter');
  if(adapter.info.isFallbackAdapter || /swiftshader|software|warp/i.test(adapter.info.description))throw new Error('Hardware adapter required');
  const device = await adapter.requestDevice();
  let pass: RemasteredInterleaveGpuPass | undefined, state: RemasteredInterleaveState | undefined, sequence = -1, frames = 0, pixels = 0;
  device.pushErrorScope('validation');
  try {
    for (const test of interleaveCases()) {
      if (test.sequence !== sequence) {
        pass?.destroy(); state = new RemasteredInterleaveState(test.config);
        pass = new RemasteredInterleaveGpuPass(device, state); sequence = test.sequence;
      } else if (frames % 15 === 5) {
        // Completed-frame resize must preserve CPU scheduling even if GPU passes rebuild.
        pass!.destroy(); pass = new RemasteredInterleaveGpuPass(device, state!);
      }
      const bytes = test.source.byteLength;
      const source = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const target = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      try {
        device.queue.writeBuffer(source, 0, test.source.buffer as ArrayBuffer, test.source.byteOffset, bytes);
        pass!.update(test.beat);
        const encoder = device.createCommandEncoder();
        pass!.encode({ device, encoder, width: test.width, height: test.height, source, target });
        encoder.copyBufferToBuffer(target, 0, read, 0, bytes); device.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const actual = new Uint32Array(read.getMappedRange());
        for (let i = 0; i < actual.length; i++) if (actual[i] !== test.expected[i]) throw new Error(`Classic GPU parity ${test.label} pixel ${i}: ${actual[i]!.toString(16)} != ${test.expected[i]!.toString(16)}`);
        read.unmap(); frames++; pixels += test.source.length;
      } finally { source.destroy(); target.destroy(); read.destroy(); }
    }
    const error = await device.popErrorScope();
    if (error) throw new Error(error.message);
    finish({ pass: true, frames, pixels, adapter: { vendor:adapter.info.vendor, architecture:adapter.info.architecture, description:adapter.info.description }, oracle: 'classic executor, changing dimensions and beat phases' });
  } finally { pass?.destroy(); device.destroy(); }
}
function finish(result: unknown): void {
  document.querySelector('pre')!.textContent = JSON.stringify(result, null, 2);
  document.documentElement.dataset.done = 'true';
}
