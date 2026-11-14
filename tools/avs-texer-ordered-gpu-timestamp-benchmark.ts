import { ExactAvsOrderedTexerGpuPass, buildExactAvsTexerRecord, planExactAvsTexerGpu } from '../src/avs/texer-ordered-gpu.ts';
import type { AvsBitmap } from '../src/avs/effects/bitmap-assets.ts';

const passNames = ['clear', 'bin', 'tile-count-scan', 'group-scan', 'offset-fixup', 'compact', 'raster'];
void run().then(finish, error => finish({ error: error instanceof Error ? error.stack ?? error.message : String(error) }));

async function run(): Promise<unknown> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('No adapter');
  if (!adapter.features.has('timestamp-query')) return { supported: false, reason: 'timestamp-query unavailable' };
  const device = await adapter.requestDevice({ requiredFeatures: ['timestamp-query'] });
  const width = 640, height = 360, count = 1024;
  const bitmap: AvsBitmap = { width: 5, height: 5, pixels: Uint32Array.from({ length: 25 }, (_, index) => Math.imul(index + 1, 0x030507) & 0xffffff) };
  const plan = planExactAvsTexerGpu(width, height, bitmap, count);
  if (!plan.eligible) throw new Error(plan.reason ?? 'plan');
  const pass = new ExactAvsOrderedTexerGpuPass(device, plan, bitmap);
  const records = Array.from({ length: count }, (_, index) => buildExactAvsTexerRecord(bitmap, (index * 97) % width, (index * 193) % height, Math.imul(index + 1, 0x070b0d) & 0xffffff));
  pass.update({ records, blendMode: 7, adjustableAlpha: 173, clearInput: false });
  const bytes = width * height * 4;
  const source = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const target = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE });
  const queries = device.createQuerySet({ type: 'timestamp', count: 14 });
  const resolved = device.createBuffer({ size: 112, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size: 112, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const samples = Array.from({ length: 7 }, () => [] as number[]);
  for (let sample = -3; sample < 12; sample++) {
    const encoder = device.createCommandEncoder();
    pass.encodeTimed({ device, encoder, width, height, source, target }, queries);
    encoder.resolveQuerySet(queries, 0, 14, resolved, 0);
    encoder.copyBufferToBuffer(resolved, 0, read, 0, 112);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const values = new BigUint64Array(read.getMappedRange().slice(0));
    read.unmap();
    if (sample >= 0) for (let index = 0; index < 7; index++) samples[index]!.push(Number(values[index * 2 + 1]! - values[index * 2]!) / 1e6);
  }
  const totals = Array.from({ length: samples[0]!.length }, (_, sample) => samples.reduce((sum, values) => sum + values[sample]!, 0));
  const result = {
    supported: true, width, height, records: count,
    passes: Object.fromEntries(passNames.map((name, index) => [name, { medianMs: median(samples[index]!), p95Ms: p95(samples[index]!) }])),
    totalPassMedianMs: median(totals), totalPassP95Ms: p95(totals),
  };
  pass.destroy(); source.destroy(); target.destroy(); resolved.destroy(); read.destroy(); queries.destroy(); device.destroy();
  return result;
}

function median(values: number[]): number { return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!; }
function p95(values: number[]): number { return [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]!; }
function finish(result: unknown): void {
  document.documentElement.dataset.done = 'true';
  const output = document.querySelector('pre') ?? document.body.appendChild(document.createElement('pre'));
  output.textContent = JSON.stringify(result, null, 2);
}
