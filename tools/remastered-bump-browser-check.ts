import { registerAvsBump } from '../src/avs/effects/bump.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { createRemasteredBumpPass, RemasteredBumpState } from '../src/avs/remastered-bump.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

void run().catch(error => finish({ pass: false, error: String(error?.stack ?? error) }));

async function run(): Promise<void> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No adapter');
  if (adapter.info.isFallbackAdapter || /swiftshader|software|warp/i.test(adapter.info.description)) throw new Error('Hardware adapter required');
  const device = await adapter.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));

  const cases = [
    { name: 'Net2 style', config: { depth: 100, beatDepth: 100, average: 0,
      frame: 'x=50+sin(t)*30;y=50+cos(t)*30;t=t+.07;bi=.25+.75*getspec(0,0,1);' } },
    { name: 'beat interpolation and average', config: { depth: 30, beatDepth: 100, duration: 4,
      onBeat: 1, average: 1, oldStyle: 0, showLight: 1,
      init: 'x=.5;y=.5;reg01=17;', frame: 'x=.5+sin(t)*.25;y=.5+cos(t)*.25;t=t+.11;bi=.9;reg00=isbeat+islbeat;',
      beat: 'reg02=reg02+1;' } },
    { name: 'invert additive RNG', config: { depth: 140, beatDepth: 50, duration: 3,
      onBeat: 1, additive: 1, invert: 1, oldStyle: 1,
      init: 'x=30;y=40;', frame: 'x=rand(99);y=rand(99);bi=.6+.3*getosc(0,0,1);reg03=reg03+1;' } },
    { name: 'light and local memory', config: { depth: 85, beatDepth: 150,
      onBeat: 1, duration: 5, showLight: 1, average: 1, oldStyle: 0,
      init: 'x=.3;y=.7;megabuf(0)=4;', frame: 'x=x+.013;y=y-.009;bi=.8;reg04=megabuf(0);megabuf(0)=megabuf(0)+1;',
      beat: 'reg05=rand(1024);' } },
  ] as const;
  let frames = 0, pixels = 0, resizeEvents = 0;
  for (const fixture of cases) {
    const component = bump(fixture.config);
    const classicGlobal = new AvsEelGlobalState(), residentGlobal = new AvsEelGlobalState();
    const classic = registerAvsBump(new AvsEffectRegistry(classicGlobal)).handler(component)!;
    const state = new RemasteredBumpState(component, residentGlobal);
    let pass: ReturnType<typeof createRemasteredBumpPass> | undefined;
    let previousWidth = 0;
    for (let frame = 0; frame < 18; frame++) {
      const [width, height] = frame < 6 ? [31, 19] : frame < 12 ? [64, 37] : [17, 11];
      if (width !== previousWidth) {
        if (pass) { pass.destroy(); resizeEvents++; }
        pass = createRemasteredBumpPass(device, state, width!, height!);
        previousWidth = width!;
      }
      const source = pixelsFor(width! * height!, frame + fixture.name.length * 65537);
      // Exercise the no-neighbor early exit and the light marker on sparse input.
      source.fill(0, width! * 3 + 4, width! * 3 + 9);
      const wave = new Uint8Array(576), spec = new Uint8Array(576);
      for (let i = 0; i < 576; i++) { wave[i] = (i * 23 + frame * 19) & 255; spec[i] = (i * 43 + frame * 31) & 255; }
      const audio: AvsAudioFrame = { waveform: [wave, wave], spectrum: [spec, spec], beat: frame % 5 === 0 || frame % 7 === 3, beatLevel: 0 };
      const input = new AvsFramebuffer(width!, height!, source.slice());
      const output = new AvsFramebuffer(width!, height!);
      classic({ component, input, output, audio, beat: audio.beat, preinit: false,
        buffers: new AvsBufferBank(), line: { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 } });
      pass!.updateFrame(state.update(audio, width!, height!));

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
        if (actual[i] !== output.pixels[i]) throw new Error(`${fixture.name} frame ${frame} pixel ${i}: ${actual[i]!.toString(16)} != classic ${output.pixels[i]!.toString(16)}`);
        if (retained[i] !== source[i]) throw new Error(`${fixture.name} frame ${frame}: source mutated at ${i}`);
      }
      for (let i = 0; i < classicGlobal.registers.length; i++) {
        if (classicGlobal.registers[i] !== residentGlobal.registers[i]) throw new Error(`${fixture.name} frame ${frame}: register ${i} diverged`);
      }
      read.unmap(); a.destroy(); b.destroy(); read.destroy(); frames++; pixels += source.length;
    }
    pass?.destroy();
  }
  await device.queue.onSubmittedWorkDone();
  if (errors.length) throw new Error(errors.join('\n'));
  device.destroy();
  finish({ pass: true, frames, pixels, cases: cases.length, sizes: [[31, 19], [64, 37], [17, 11]],
    resizeEvents, sourcePreserved: true, classicOracle: true });
}

function bump(options: { depth: number; beatDepth: number; duration?: number; onBeat?: number;
  additive?: number; average?: number; frame: string; beat?: string; init?: string;
  showLight?: number; invert?: number; oldStyle?: number }): AvsComponent {
  const scripts = [options.frame, options.beat ?? '', options.init ?? ''].map(s => new TextEncoder().encode(`${s}\0`));
  const payload = new Uint8Array(28 + scripts.reduce((n, s) => n + 4 + s.length, 0) + 16);
  const view = new DataView(payload.buffer);
  [1, options.onBeat ?? 0, options.duration ?? 15, options.depth, options.beatDepth,
    options.additive ?? 0, options.average ?? 0].forEach((value, i) => view.setInt32(i * 4, value, true));
  let offset = 28;
  for (const script of scripts) { view.setInt32(offset, script.length, true); offset += 4; payload.set(script, offset); offset += script.length; }
  [options.showLight ?? 0, options.invert ?? 0, options.oldStyle ?? 0, 0]
    .forEach(value => { view.setInt32(offset, value, true); offset += 4; });
  return { effectId: 29, apeId: null, payload, path: 'bump-resident-browser', fileOffset: 0, children: [], list: null, listCode: null };
}
function pixelsFor(count: number, seed: number): Uint32Array {
  const result = new Uint32Array(count); let value = seed >>> 0;
  for (let i = 0; i < count; i++) { value ^= value << 13; value ^= value >>> 17; value ^= value << 5; result[i] = value & 0xffffff; }
  return result;
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value, null, 2); document.documentElement.dataset.done = 'true'; }
