import { registerAvsBasicTransforms } from '../src/avs/effects/basic-transforms.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { RemasteredMosaicGpuPass } from '../src/avs/remastered-mosaic.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const gpuErrors: string[] = [];
void run().catch(error => finish({ pass: false, error: String(error?.stack ?? error), gpuErrors }));
async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No adapter');
  if (adapter.info.isFallbackAdapter || /swiftshader|software|warp/i.test(adapter.info.description)) throw new Error('Hardware adapter required');
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', event => gpuErrors.push(event.error.message));
  const cases = [
    [1, 50, 20, 0, 0, 0, 15], [1, 1, 99, 1, 0, 1, 3],
    [1, 99, 1, 0, 1, 1, 4], [1, 51, 25, 1, 1, 1, 0],
    [1, 0, 50, 0, 0, 0, 2], [1, 100, 0, 0, 0, 1, 2],
    [1, -5, 120, 1, 1, 1, 3], [0, 50, 25, 0, 0, 1, 4],
  ];
  let frames = 0, pixels = 0, inactive = 0;
  for (let fixture = 0; fixture < cases.length; fixture++) {
    const component = mosaic(cases[fixture]!, `mosaic-gpu-${fixture}`);
    const classic = registerAvsBasicTransforms(new AvsEffectRegistry()).handler(component)!;
    let pass: RemasteredMosaicGpuPass | undefined;
    for (let frame = 0; frame < 18; frame++) {
      const [width, height] = frame < 6 ? [1, 3] : frame < 12 ? [31, 19] : [64, 37];
      if (!pass || pass.width !== width || pass.height !== height) {
        const state = pass?.state; pass?.destroy();
        pass = new RemasteredMosaicGpuPass(device, component, width!, height!, state);
      }
      const source = new Uint32Array(width! * height!);
      let random = (frame + 1) * (fixture + 3) * 1234567;
      for (let i = 0; i < source.length; i++) {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        source[i] = random;
      }
      const input = new AvsFramebuffer(width!, height!), output = new AvsFramebuffer(width!, height!);
      input.pixels.set(source);
      const audio: AvsAudioFrame = { waveform: [new Uint8Array(576), new Uint8Array(576)],
        spectrum: [new Uint8Array(576), new Uint8Array(576)], beat: frame % 4 === 0 || frame === 5, beatLevel: 1024 };
      const preinit = frame === 2;
      const classicResult = classic({ component, input, output, audio, beat: audio.beat, preinit,
        line: { blendMode: 0, adjustableAlpha: 128, lineWidth: 1 }, buffers: new AvsBufferBank() });
      pass.update(audio, undefined, preinit);
      if (pass.state.apply !== (classicResult?.swap === true)) throw new Error(`Mosaic schedule fixture ${fixture}, frame ${frame}`);
      if (!pass.state.apply) inactive++;
      const bytes = source.byteLength;
      const a = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      const b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      const read = device.createBuffer({ size: bytes * 2, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(a, 0, source);
      const encoder = device.createCommandEncoder();
      pass.encode({ device, encoder, width: width!, height: height!, source: a, target: b });
      encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
      encoder.copyBufferToBuffer(a, 0, read, bytes, bytes);
      device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
      const mapped = read.getMappedRange();
      const actual = new Uint32Array(mapped, 0, source.length);
      const retained = new Uint32Array(mapped, bytes, source.length);
      const expected = classicResult?.swap ? output.pixels : input.pixels;
      for (let i = 0; i < actual.length; i++) {
        if (actual[i] !== expected[i]) throw new Error(`Mosaic fixture ${fixture}, frame ${frame}, pixel ${i}: ${actual[i]} != ${expected[i]}`);
        if (retained[i] !== source[i]) throw new Error(`Mosaic source changed, fixture ${fixture}, frame ${frame}, pixel ${i}`);
      }
      read.unmap(); a.destroy(); b.destroy(); read.destroy();
      frames++; pixels += source.length;
    }
    pass?.destroy();
  }
  await device.queue.onSubmittedWorkDone();
  if (gpuErrors.length) throw new Error(gpuErrors.join('\n'));
  device.destroy();
  finish({ pass: true, frames, pixels, cases: cases.length, inactive, resized: true, sourcePreserved: true });
}
function mosaic(values: number[], path: string): AvsComponent {
  const payload = new Uint8Array(values.length * 4), view = new DataView(payload.buffer);
  values.forEach((value, i) => view.setInt32(i * 4, value, true));
  return { effectId: 30, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null };
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value, null, 2); document.documentElement.dataset.done = 'true'; }
