import {
  ExactAvsOrderedTexerGpuPass,
  buildExactAvsTexer2UnscaledRecord,
  buildExactAvsTexerRecord,
  planExactAvsTexerGpu,
  renderExactAvsTexerRecordsCpu,
  type ExactAvsTexerDrawRecord,
} from '../src/avs/texer-ordered-gpu.ts';
import type { AvsBitmap } from '../src/avs/effects/bitmap-assets.ts';

void run().then(message => finish('pass', message), error => finish('fail', error instanceof Error
  ? error.stack ?? error.message
  : typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : String(error)));

async function run(): Promise<string> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter(); if (!adapter) throw new Error('No WebGPU adapter');
  const device = await adapter.requestDevice();
  const width = 37, height = 29;
  const bitmap: AvsBitmap = { width: 5, height: 5, pixels: Uint32Array.from({ length: 25 }, (_, i) => ((i * 41) & 255) | (((i * 73) & 255) << 8) | (((i * 109) & 255) << 16)) };
  const records: ExactAvsTexerDrawRecord[] = [
    buildExactAvsTexerRecord(bitmap, 3, 3, null), buildExactAvsTexerRecord(bitmap, 3, 3, 0x70b0e0),
    buildExactAvsTexerRecord(bitmap, 17, 15, 0xffffff),
  ];
  for (const args of [[0, 0, true, false], [-1, 1, false, true], [0.01, -0.02, true, true]] as const) {
    const record = buildExactAvsTexer2UnscaledRecord(bitmap, width, height, args[0], args[1], 0xd06090, true, args[2], args[3]);
    if (record) records.push(record);
  }
  const source = Uint32Array.from({ length: width * height }, (_, i) => Math.imul(i + 11, 0x010307) & 0x00ffffff);
  const plan = planExactAvsTexerGpu(width, height, bitmap, 128); if (!plan.eligible) throw new Error(plan.reason ?? 'plan failed');
  device.pushErrorScope('validation');
  const pass = new ExactAvsOrderedTexerGpuPass(device, plan, bitmap);
  const creationError = await device.popErrorScope(); if (creationError) throw creationError;
  const sourceBuffer = device.createBuffer({ size: source.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const targetBuffer = device.createBuffer({ size: source.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const readback = device.createBuffer({ size: source.byteLength, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  device.queue.writeBuffer(sourceBuffer, 0, source.buffer as ArrayBuffer, source.byteOffset, source.byteLength);
  let assertions = 0;
  for (const blendMode of [0, 1, 3, 4, 6, 7, 8, 9]) {
    const frame = { records, blendMode, adjustableAlpha: 173, clearInput: blendMode === 3 };
    pass.update(frame);
    const encoder = device.createCommandEncoder();
    pass.encode({ device, encoder, width, height, source: sourceBuffer, target: targetBuffer });
    encoder.copyBufferToBuffer(targetBuffer, 0, readback, 0, source.byteLength);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const actual = new Uint32Array(readback.getMappedRange().slice(0)); readback.unmap();
    const expected = renderExactAvsTexerRecordsCpu(source, width, height, bitmap, frame);
    const mismatch = expected.findIndex((value, index) => value !== actual[index]);
    if (mismatch >= 0) throw new Error(`GPU mismatch for blend ${blendMode} at ${mismatch}: expected=${expected[mismatch]!.toString(16)} actual=${actual[mismatch]!.toString(16)}`);
    assertions++;
  }
  await device.queue.onSubmittedWorkDone();
  pass.destroy(); sourceBuffer.destroy(); targetBuffer.destroy(); readback.destroy(); device.destroy();
  return `PASS ${assertions} exact ordered Texer GPU differentials`;
}

function finish(status: string, message: string): void {
  document.documentElement.dataset.done = 'true';
  document.body.dataset.status = status;
  const output = document.querySelector('pre') ?? document.body.appendChild(document.createElement('pre'));
  output.textContent = `${status.toUpperCase()} ${message}`;
}
