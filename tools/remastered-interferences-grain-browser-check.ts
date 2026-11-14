// Hardware parity for resident Interferences (41) and static Grain (24):
// each shader against its CPU mirror on the real GPU. The mirrors are checked
// against the classic handlers by tools/remastered-interferences-grain-check.ts.
import type { AvsComponent } from '../src/avs/types.ts';
import { decodeRemasteredInterferences, RemasteredInterferencesGpuPass, RemasteredInterferencesState, renderRemasteredInterferencesCpu } from '../src/avs/remastered-interferences.ts';
import { buildRemasteredGrainTable, decodeRemasteredGrain, RemasteredGrainGpuPass, renderRemasteredGrainCpu } from '../src/avs/remastered-grain.ts';

const pre = document.querySelector('pre') ?? document.createElement('pre');
if (!pre.isConnected) (document.body ?? document.documentElement).prepend(pre);
let seed = 0x2468ace1;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
function pixels(count: number): Uint32Array<ArrayBuffer> {
  const out = new Uint32Array(count);
  for (let i = 0; i < count; i++) { const value = random(); out[i] = value % 5 === 0 ? 0 : value % 11 === 0 ? value : value & 0xffffff; }
  return out;
}
function leaf(effectId: number, path: string, payload: Uint8Array): AvsComponent { return { effectId, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null }; }
function words(values: readonly number[], float?: number): Uint8Array {
  const bytes = new Uint8Array(values.length * 4 + (float === undefined ? 0 : 4)), view = new DataView(bytes.buffer);
  values.forEach((value, index) => view.setInt32(index * 4, value, true));
  if (float !== undefined) view.setFloat32(values.length * 4, float, true);
  return bytes;
}

async function run(): Promise<unknown> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU adapter unavailable');
  const info = adapter.info;
  const adapterIdentity = { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description,
    isFallbackAdapter: (adapter as GPUAdapter & { isFallbackAdapter?: boolean }).isFallbackAdapter === true };
  if (adapterIdentity.isFallbackAdapter || /software|swiftshader|llvmpipe|microsoft basic|\bwarp\b/i.test(`${adapterIdentity.vendor} ${adapterIdentity.device} ${adapterIdentity.description}`)) {
    throw new Error(`Software/fallback adapter rejected: ${JSON.stringify(adapterIdentity)}`);
  }
  const device = await adapter.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  let frames = 0, pixelCount = 0, interferenceCases = 0, grainCases = 0;
  async function compare(label: string, width: number, height: number, source: Uint32Array<ArrayBuffer>, expected: Uint32Array,
    encode: (context: { device: GPUDevice; encoder: GPUCommandEncoder; width: number; height: number; source: GPUBuffer; target: GPUBuffer }) => void,
    buffers: { source: GPUBuffer; target: GPUBuffer; read: GPUBuffer }): Promise<void> {
    device.queue.writeBuffer(buffers.source, 0, source);
    const encoder = device.createCommandEncoder();
    encode({ device, encoder, width, height, source: buffers.source, target: buffers.target });
    encoder.copyBufferToBuffer(buffers.target, 0, buffers.read, 0, source.byteLength);
    device.queue.submit([encoder.finish()]);
    await buffers.read.mapAsync(GPUMapMode.READ);
    const result = new Uint32Array(buffers.read.getMappedRange()).slice(); buffers.read.unmap();
    const mismatch = result.findIndex((pixel, index) => pixel !== expected[index]);
    if (mismatch >= 0) {
      const count = result.reduce((total, pixel, index) => total + Number(pixel !== expected[index]), 0);
      throw new Error(`${label}: ${count} mismatches; pixel ${mismatch}: 0x${result[mismatch]!.toString(16)} != 0x${expected[mismatch]!.toString(16)}`);
    }
    if (errors.length) throw new Error(errors.join('; '));
    frames++; pixelCount += source.length;
  }
  const makeBuffers = (bytes: number) => ({
    source: device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }),
    target: device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }),
    read: device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }),
  });
  const sizes = [[7, 9], [31, 19], [243, 137], [1920, 1080]] as const;
  try {
    for (const [width, height] of sizes) {
      const buffers = makeBuffers(width * height * 4), large = width * height > 100000;
      try {
        // Interferences: every count, blend mode and channel mode; three frames each so beat state moves.
        for (let count = 1; count <= 8; count++) for (const [additive, average] of [[0, 0], [1, 0], [0, 1]] as const) for (const rgb of [0, 1]) {
          if (large && !(count === 3 || count === 6 || count === 8)) continue;
          const component = leaf(41, `i.${count}.${additive}${average}${rgb}`, words([1, count, random() % 256, (random() % 60) - 10, random() % 256, (random() % 21) - 10, additive, average, random() % 90, random() % 256, (random() % 61) - 30, rgb, 1], 0.3));
          const config = decodeRemasteredInterferences(component);
          const gpuState = new RemasteredInterferencesState(component), cpuState = new RemasteredInterferencesState(component);
          const pass = new RemasteredInterferencesGpuPass(device, gpuState, width, height);
          try {
            for (let frame = 0; frame < (large ? 1 : 3); frame++) {
              const beat = frame === 1, source = pixels(width * height);
              pass.update(beat);
              const expected = renderRemasteredInterferencesCpu(source, width, height, config, cpuState.next(beat));
              await compare(`Interferences count ${count} additive ${additive} average ${average} rgb ${rgb} ${width}x${height} frame ${frame}`, width, height, source, expected, context => pass.encode(context), buffers);
            }
          } finally { pass.destroy(); }
          interferenceCases++;
        }
        // Static Grain: every blend mode and a range of amounts.
        for (const [additive, average] of [[0, 0], [1, 0], [0, 1]] as const) for (const amount of large ? [100] : [0, 20, 39, 100, 150, -5]) {
          const component = leaf(24, `g.${additive}${average}.${amount}`, words([1, additive, average, amount, 1]));
          const config = decodeRemasteredGrain(component), table = buildRemasteredGrainTable(component.path, width, height);
          const pass = new RemasteredGrainGpuPass(device, component, width, height);
          try {
            for (let frame = 0; frame < (large ? 1 : 2); frame++) {
              const source = pixels(width * height);
              await compare(`Grain additive ${additive} average ${average} amount ${amount} ${width}x${height} frame ${frame}`, width, height, source, renderRemasteredGrainCpu(source, table, config), context => pass.encode(context), buffers);
            }
          } finally { pass.destroy(); }
          grainCases++;
        }
      } finally { buffers.source.destroy(); buffers.target.destroy(); buffers.read.destroy(); }
    }
    return { pass: true, adapter: adapterIdentity, cases: interferenceCases + grainCases, interferenceCases, grainCases, frames, pixels: pixelCount, sizes, errors };
  } finally { device.destroy(); }
}
run().then(result => { pre.textContent = JSON.stringify(result); document.documentElement.dataset.done = 'true'; },
  error => { pre.textContent = JSON.stringify({ pass: false, error: String(error) }); document.documentElement.dataset.done = 'true'; });
