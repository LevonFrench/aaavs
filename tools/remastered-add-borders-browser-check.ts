// Hardware parity for resident Addborders: the shader against its CPU mirror on the real GPU.
// The mirror is checked against the classic handler by tools/remastered-add-borders-check.ts.
import type { AvsAddBordersConfig } from '../src/avs/effects/add-borders.ts';
import { RemasteredAddBordersGpuPass, renderRemasteredAddBordersCpu } from '../src/avs/remastered-add-borders.ts';

const pre = document.querySelector('pre') ?? document.createElement('pre');
if (!pre.isConnected) (document.body ?? document.documentElement).prepend(pre);
let seed = 0x13579bdf;
const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };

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
  let frames = 0, pixels = 0, cases = 0;
  try {
    for (const [width, height] of [[2, 2], [7, 9], [31, 19], [243, 137], [1920, 1080]] as const) {
      const bytes = width * height * 4;
      const source = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      const target = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      try {
        for (const size of [1, 2, 5, 9, 50, 540, 5000]) for (const color of [0, 0xffffff, 0x804020]) {
          const config: AvsAddBordersConfig = { enabled: true, color, size };
          const seedPixels = Uint32Array.from({ length: width * height }, () => random());
          device.queue.writeBuffer(source, 0, seedPixels);
          const pass = new RemasteredAddBordersGpuPass(device, config, width, height);
          try {
            const encoder = device.createCommandEncoder();
            pass.encode({ device, encoder, width, height, source, target });
            encoder.copyBufferToBuffer(target, 0, read, 0, bytes);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const result = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
            const expected = renderRemasteredAddBordersCpu(seedPixels, width, height, config);
            const mismatch = result.findIndex((pixel, index) => pixel !== expected[index]);
            if (mismatch >= 0) throw new Error(`size ${size} colour ${color.toString(16)} ${width}x${height} pixel ${mismatch}: 0x${result[mismatch]!.toString(16)} != 0x${expected[mismatch]!.toString(16)}`);
            if (errors.length) throw new Error(errors.join('; '));
            frames++; pixels += seedPixels.length; cases++;
          } finally { pass.destroy(); }
        }
      } finally { source.destroy(); target.destroy(); read.destroy(); }
    }
    return { pass: true, adapter: adapterIdentity, cases, frames, pixels, errors };
  } finally { device.destroy(); }
}
run().then(result => { pre.textContent = JSON.stringify(result); document.documentElement.dataset.done = 'true'; },
  error => { pre.textContent = JSON.stringify({ pass: false, error: String(error) }); document.documentElement.dataset.done = 'true'; });
