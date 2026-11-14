import { AvsEffectRegistry, AvsExecutor } from '../src/avs/executor.ts';
import { registerAvsBasicTransforms } from '../src/avs/effects/basic-transforms.ts';
import { AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { createRemasteredColorFadePass, RemasteredColorFadeState } from '../src/avs/remastered-color-fade.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

void run().catch(error => finish({ pass: false, error: String(error?.stack ?? error) }));

async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No GPU adapter');
  if (adapter.info.isFallbackAdapter || /swiftshader|software|warp/i.test(adapter.info.description)) throw new Error('Hardware adapter required');
  const device = await adapter.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  const fixtures = [
    { enabled: 0, values: [8, -8, -8, 10, -20, 30] },
    { enabled: 1, values: [8, -8, -8, 10, -20, 30] },
    { enabled: 4, values: [-12, 15, 19, 9, -30, 45] },
    { enabled: 5, values: [11, -9, 7, -40, 24, -35] },
    { enabled: 6, values: [3, -2, 1, 16, -20, 21] },
    { enabled: 7, values: [7, -12, -16, 30, 22, -4] },
    { enabled: 5, values: [2147483647, -2147483648, 2147483647, -2147483648, 2147483647, -2147483648] },
    { enabled: 1, values: [-2147483648, 2147483647, -2147483648, 2147483647, -2147483648, 2147483647] },
  ];
  let frames = 0, pixels = 0, resizeEvents = 0;
  for (const fixture of fixtures) {
    const component = makeComponent(fixture.enabled, fixture.values);
    const preset: AvsPresetAst = { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false,
      components: [component], byteLength: component.payload.length };
    const classic = new AvsExecutor(preset, registerAvsBasicTransforms(new AvsEffectRegistry()));
    const state = new RemasteredColorFadeState(component);
    let pass: ReturnType<typeof createRemasteredColorFadePass> | undefined;
    for (let frame = 0; frame < 15; frame++) {
      const [width, height] = frame < 5 ? [31, 19] : frame < 10 ? [64, 37] : [17, 11];
      if (frame === 0 || frame === 5 || frame === 10) {
        if (pass) { pass.destroy(); resizeEvents++; }
        pass = createRemasteredColorFadePass(device, state);
      }
      const source = pixelsFor(width! * height!, frame * 101 + fixture.enabled * 997);
      const beat = frame % 3 === 0 || frame % 7 === 2;
      const expected = new AvsFramebuffer(width!, height!, source.slice());
      classic.render(expected, audio(beat));
      pass!.update(beat);
      const bytes = source.byteLength;
      const a = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      const b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const read = device.createBuffer({ size: bytes * 2, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(a, 0, source);
      const encoder = device.createCommandEncoder();
      pass!.encode({ device, encoder, width: width!, height: height!, source: a, target: b });
      encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
      encoder.copyBufferToBuffer(a, 0, read, bytes, bytes);
      device.queue.submit([encoder.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const mapped = read.getMappedRange();
      const actual = new Uint32Array(mapped, 0, source.length);
      const retained = new Uint32Array(mapped, bytes, source.length);
      for (let i = 0; i < source.length; i++) {
        if (actual[i] !== expected.pixels[i]) throw new Error(`enabled=${fixture.enabled} frame=${frame} pixel=${i}: ${actual[i]!.toString(16)} != ${expected.pixels[i]!.toString(16)}`);
        if (retained[i] !== source[i]) throw new Error(`source mutated: enabled=${fixture.enabled} frame=${frame} pixel=${i}`);
      }
      read.unmap(); a.destroy(); b.destroy(); read.destroy(); frames++; pixels += source.length;
    }
    pass?.destroy();
  }
  await device.queue.onSubmittedWorkDone();
  if (errors.length) throw new Error(errors.join('\n'));
  device.destroy();
  finish({ pass: true, frames, pixels, cases: fixtures.length, resizeEvents, sourcePreserved: true, classicOracle: true });
}

function makeComponent(enabled: number, values: number[]): AvsComponent {
  const payload = new Uint8Array(28); const view = new DataView(payload.buffer);
  [enabled, ...values].forEach((value, index) => view.setInt32(index * 4, value, true));
  return { effectId: 11, apeId: null, payload, path: 'color-fade-browser', fileOffset: 0, children: [], list: null, listCode: null };
}
function audio(beat: boolean): AvsAudioFrame {
  const empty = new Uint8Array(576);
  return { waveform: [empty, empty], spectrum: [empty, empty], beat, beatLevel: 0 };
}
function pixelsFor(count: number, seed: number): Uint32Array {
  const result = new Uint32Array(count); let value = seed >>> 0;
  for (let i = 0; i < count; i++) {
    value ^= value << 13; value ^= value >>> 17; value ^= value << 5;
    result[i] = i < 5 ? [0, 0xffffffff, 0xff00ff00, 0x00ff0000, 0x800000ff][i]! : value >>> 0;
  }
  return result;
}
function finish(value: unknown): void {
  document.querySelector('pre')!.textContent = JSON.stringify(value, null, 2);
  document.documentElement.dataset.done = 'true';
}
