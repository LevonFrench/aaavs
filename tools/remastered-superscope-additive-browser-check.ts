import { registerAvsSuperScope } from '../src/avs/effects/superscope.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { RemasteredSuperScopeGpuPass } from '../src/avs/remastered-superscope.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const gpuErrors: string[] = [];
void run().catch(error => finish({ pass: false, error: String(error?.stack ?? error), gpuErrors }));
async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No adapter');
  if(adapter.info.isFallbackAdapter || /swiftshader|software|warp/i.test(adapter.info.description))throw new Error('Hardware adapter required');
  const device = await adapter.requestDevice();
  const errors = gpuErrors;
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  let frames = 0, pixels = 0;
  // Low colors expose lost intersection contributions before saturation; black
  // points exercise high-byte clearing; black lines must leave source untouched.
  const scripts = [
    ['x=sin(i*30+t)*1.4;y=cos(i*17-t)*1.3;red=.009;green=.017;blue=rand(5)/255;linesize=1+rand(12);', true],
    ['x=0;y=0;red=0;green=0;blue=0;', false],
    ['x=i*4-2;y=sin(t);red=0;green=0;blue=0;', true],
    ['x=sin(i*25+t);y=cos(i*23);red=i;green=1-i;blue=.2;drawmode=below(i,.5);skip=above(i,.9);', false],
  ] as const;
  for (const [point, lines] of scripts) {
    const component = scope(point, lines);
    const classicGlobal = new AvsEelGlobalState(), residentGlobal = new AvsEelGlobalState();
    const classic = registerAvsSuperScope(new AvsEffectRegistry(classicGlobal)).handler(component)!;
    let pass: RemasteredSuperScopeGpuPass | undefined;
    let previousWidth = 0;
    for (let frame = 0; frame < 18; frame++) {
      const [width, height] = frame < 6 ? [31, 19] : frame < 12 ? [64, 37] : [17, 11];
      if (width !== previousWidth) {
        const state = pass?.state; pass?.destroy();
        pass = new RemasteredSuperScopeGpuPass(device, component, width!, height!, residentGlobal, state);
        previousWidth = width!;
      }
      const reference = new AvsFramebuffer(width!, height!);
      let random = (frame + 1) * 1234567;
      for (let i = 0; i < reference.pixels.length; i++) {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        reference.pixels[i] = random;
      }
      const source = reference.pixels.slice();
      const wave = new Uint8Array(576), spec = new Uint8Array(576);
      for (let i = 0; i < 576; i++) { wave[i] = (i * 37 + frame * 13) & 255; spec[i] = (i * 13 + frame * 71) & 255; }
      const audio: AvsAudioFrame = { waveform: [wave, wave], spectrum: [spec, spec], beat: frame % 3 === 0, beatLevel: 1024 };
      const line = { blendMode: frame % 3 === 0 ? 0 : 1, lineWidth: 1 + frame % 9, adjustableAlpha: frame * 15 };
      classic({ component, input: reference, output: reference, audio, beat: audio.beat, preinit: false, buffers: new AvsBufferBank(), line });
      pass!.update(audio, line);
      const bytes = source.byteLength;
      const a = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      const b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      const read = device.createBuffer({ size: bytes * 2, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(a, 0, source);
      const encoder = device.createCommandEncoder();
      pass!.encode({ device, encoder, width: width!, height: height!, source: a, target: b });
      encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
      encoder.copyBufferToBuffer(a, 0, read, bytes, bytes);
      device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
      const mapped = read.getMappedRange();
      const actual = new Uint32Array(mapped, 0, source.length);
      const retained = new Uint32Array(mapped, bytes, source.length);
      for (let i = 0; i < actual.length; i++) {
        if (actual[i] !== reference.pixels[i]) throw new Error(`scope ${point.slice(0, 24)} frame ${frame}, mode ${line.blendMode}, pixel ${i}: ${actual[i]} != ${reference.pixels[i]}`);
        if (retained[i] !== source[i]) throw new Error('Source was mutated');
      }
      for (let i = 0; i < classicGlobal.registers.length; i++) if (classicGlobal.registers[i] !== residentGlobal.registers[i]) throw new Error(`VM register ${i} diverged`);
      read.unmap(); a.destroy(); b.destroy(); read.destroy(); frames++; pixels += source.length;
    }
    pass?.destroy();
  }
  await device.queue.onSubmittedWorkDone();
  if (errors.length) throw new Error(errors.join('\n'));
  device.destroy(); finish({ pass: true, frames, pixels, cases: scripts.length, modes: [0, 1], resized: true, sourcePreserved: true });
}
function scope(point: string, lines: boolean): AvsComponent {
  const texts = [point, 't=t+.071;reg00=reg00+1;', 't=t+.03;', 'n=800;'].map(s => new TextEncoder().encode(s + '\0'));
  const payload = new Uint8Array(1 + texts.reduce((n, s) => n + s.length + 4, 0) + 20);
  const view = new DataView(payload.buffer); let offset = 1; payload[0] = 1;
  for (const text of texts) { view.setUint32(offset, text.length, true); offset += 4; payload.set(text, offset); offset += text.length; }
  for (const value of [2, 2, 0xff0000, 0x00ff80, lines ? 1 : 0]) { view.setInt32(offset, value, true); offset += 4; }
  return { effectId: 36, apeId: null, payload, path: 'scope-additive-gpu', fileOffset: 0, children: [], list: null, listCode: null };
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value, null, 2); document.documentElement.dataset.done = 'true'; }
