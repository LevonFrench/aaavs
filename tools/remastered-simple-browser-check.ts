import { registerAvsLowCountBuiltins } from '../src/avs/effects/low-count-builtins.ts';
import { RemasteredSimpleGpuPass, RemasteredSimpleState } from '../src/avs/remastered-simple.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const gpuErrors: string[] = [];
void run().catch(error => finish({ pass: false, error: String(error?.stack ?? error), gpuErrors }));

async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter || adapter.info.isFallbackAdapter || /swiftshader|software|warp/i.test(adapter.info.description)) throw new Error('Hardware adapter required');
  const device = await adapter.requestDevice();
  const errors = gpuErrors;
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  let frames = 0, pixels = 0;
  for (const effect of [0, 1, 2, 3, 64, 66, 2 | (2 << 2) | (2 << 4)]) for (const blendMode of [0, 1]) {
    const component = fixture(effect);
    const classic = registerAvsLowCountBuiltins(new AvsEffectRegistry()).handler(component)!;
    const state = new RemasteredSimpleState(component, 31, 19);
    let pass: RemasteredSimpleGpuPass | undefined;
    for (let frame = 0; frame < 9; frame++) {
      const [width, height] = frame < 3 ? [31, 19] : frame < 6 ? [73, 37] : [13, 7];
      if (frame % 3 === 0) { pass?.destroy(); pass = new RemasteredSimpleGpuPass(device, component, width, height, state); }
      const source = new Uint32Array(width * height);
      for (let i = 0; i < source.length; i++) source[i] = (Math.imul(i + 17, 9781751) + Math.imul(frame, 7929731)) & 0xffffff;
      const reference = new AvsFramebuffer(width, height, source.slice());
      const audio = sound(frame), line = { blendMode, adjustableAlpha: frame * 17, lineWidth: frame % 5 + 1 };
      classic({ component, input: reference, output: reference, audio, line, beat: audio.beat,
        preinit: false, buffers: new AvsBufferBank() });
      pass!.update(audio, line);
      const bytes = source.byteLength;
      const a = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      const b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(a, 0, source);
      const encoder = device.createCommandEncoder();
      pass!.encode({ device, encoder, width, height, source: a, target: b });
      encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
      device.queue.submit([encoder.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const actual = new Uint32Array(read.getMappedRange());
      for (let i = 0; i < source.length; i++) if (actual[i] !== reference.pixels[i])
        throw new Error(`effect ${effect} mode ${blendMode} frame ${frame} pixel ${i}: ${actual[i]!.toString(16)} != ${reference.pixels[i]!.toString(16)}`);
      read.unmap(); a.destroy(); b.destroy(); read.destroy(); frames++; pixels += source.length;
    }
    pass?.destroy();
  }
  await device.queue.onSubmittedWorkDone();
  if (errors.length) throw new Error(errors.join('; '));
  finish({ pass: true, adapter: adapter.info.description, frames, pixels });
}
function fixture(effect: number): AvsComponent {
  const payload = new Uint8Array(20), data = new DataView(payload.buffer);
  data.setInt32(0, effect, true); data.setInt32(4, 3, true);
  data.setInt32(8, 0xff0034, true); data.setInt32(12, 0x00baff, true); data.setInt32(16, 0, true);
  return { effectId: 0, apeId: null, payload, fileOffset: 0, path: 'simple-browser', children: [], list: null, listCode: null };
}
function sound(frame: number): AvsAudioFrame {
  const waveform = [new Uint8Array(576), new Uint8Array(576)] as const;
  const spectrum = [new Uint8Array(576), new Uint8Array(576)] as const;
  for (let c = 0; c < 2; c++) for (let i = 0; i < 576; i++) {
    waveform[c][i] = Math.trunc(Math.sin(i * .071 + frame * .3 + c) * 120) & 255;
    spectrum[c][i] = (i * 37 + frame * 17 + c * 13) & 255;
  }
  return { waveform, spectrum, beat: frame % 3 === 0, beatLevel: 1024 };
}
function finish(result: Record<string, unknown>): void {
  const node = document.querySelector('pre') ?? document.body.appendChild(document.createElement('pre'));
  node.textContent = JSON.stringify(result);
  document.documentElement.dataset.done = 'true';
}
