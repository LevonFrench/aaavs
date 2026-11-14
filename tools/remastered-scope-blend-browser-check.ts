// Hardware parity for SuperScope with every classic line blend (0 to 9): the
// resident GPU pass against the classic SuperScope handler, pixel for pixel,
// end to end on the real GPU, across resizes and at 1920x1080.
import { registerAvsSuperScope } from '../src/avs/effects/superscope.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { REMASTERED_SCOPE_MAX_BLEND, RemasteredSuperScopeGpuPass } from '../src/avs/remastered-superscope.ts';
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
  let frames = 0, pixels = 0, orderedWrites = 0, longestChainFrame = 0, countedFrames = 0;
  const scripts = [
    ['x=sin(i*30+t)*1.4;y=cos(i*17-t)*1.3;red=.4+i*.5;green=.017+i;blue=rand(255)/255;linesize=1+rand(12);', true, 'n=800;'],
    ['x=0;y=0;red=1;green=.5;blue=.25;', false, 'n=40;'],
    ['x=i*4-2;y=sin(t);red=0;green=0;blue=0;', true, 'n=800;'],
    ['x=sin(i*25+t);y=cos(i*23);red=i;green=1-i;blue=.2;drawmode=below(i,.5);skip=above(i,.9);', false, 'n=800;'],
    // Thick lines that cross themselves many times: long chains on one pixel.
    ['x=sin(i*6.3*3+t)*.8;y=cos(i*6.3*5)*.8;red=.6;green=.3;blue=i;linesize=50;', true, 'n=60;'],
    // One colour for the whole frame: the GPU raster counts the writes instead of the CPU chaining them.
    ['x=sin(i*30+t)*1.3;y=cos(i*17-t)*1.3;linesize=3;', true, 'n=300;'],
    ['a=bnot(a);x=-0.025+i*0.1+sin(t)*.3;y=a*0.5-0.25;', true, 'n=w*0.8;'],
    ['x=i*2-1;y=sin(i*9+t)*.8;red=.5;green=.25;blue=1;linesize=40;', true, 'n=200;'],
  ] as const;
  // Sizes change inside each run, so write sets and GPU buffers are rebuilt with the script state kept.
  const plans: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    [[31, 19], [31, 19], [64, 37], [64, 37], [17, 11], [320, 180]],
    [[1920, 1080], [1920, 1080]],
  ];
  for (const [planIndex, plan] of plans.entries()) for (const [scriptIndex, [point, lines, init]] of scripts.entries()) for (let blendMode = 0; blendMode <= REMASTERED_SCOPE_MAX_BLEND; blendMode++) {
    if (planIndex === 1 && (scriptIndex === 1 || scriptIndex === 2 || blendMode % 2 === 0)) continue; // full HD: the heavy scripts, blends 1, 3, 5, 7, 9
    const component = scope(point, lines, init);
    const classicGlobal = new AvsEelGlobalState(), residentGlobal = new AvsEelGlobalState();
    const classic = registerAvsSuperScope(new AvsEffectRegistry(classicGlobal)).handler(component)!;
    let pass: RemasteredSuperScopeGpuPass | undefined;
    let previous = '';
    for (const [frame, [width, height]] of plan.entries()) {
      if (`${width}x${height}` !== previous) {
        const state = pass?.state; pass?.destroy();
        pass = new RemasteredSuperScopeGpuPass(device, component, width, height, residentGlobal, state);
        previous = `${width}x${height}`;
      }
      const reference = new AvsFramebuffer(width, height);
      let random = (frame + 1) * 1234567 + blendMode * 77 + scriptIndex;
      for (let i = 0; i < reference.pixels.length; i++) { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; reference.pixels[i] = random & 0xffffff; }
      const source = reference.pixels.slice();
      const wave = new Uint8Array(576), spec = new Uint8Array(576);
      for (let i = 0; i < 576; i++) { wave[i] = (i * 37 + frame * 13) & 255; spec[i] = (i * 13 + frame * 71) & 255; }
      const audio: AvsAudioFrame = { waveform: [wave, wave], spectrum: [spec, spec], beat: frame % 3 === 0, beatLevel: 1024 };
      const line = { blendMode, lineWidth: 1 + frame * 9 % 23, adjustableAlpha: (frame * 53 + 17 + blendMode * 31) & 255 };
      classic({ component, input: reference, output: reference, audio, beat: audio.beat, preinit: false, buffers: new AvsBufferBank(), line });
      pass!.update(audio, line);
      orderedWrites += pass!.writes.eventCount; longestChainFrame = Math.max(longestChainFrame, pass!.writes.eventCount);
      if (blendMode > 1 && pass!.state.lines.count > 0) countedFrames++;
      const bytes = source.byteLength;
      const a = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      const b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      const read = device.createBuffer({ size: bytes * 2, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(a, 0, source);
      const encoder = device.createCommandEncoder();
      pass!.encode({ device, encoder, width, height, source: a, target: b });
      encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
      encoder.copyBufferToBuffer(a, 0, read, bytes, bytes);
      device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
      const mapped = read.getMappedRange();
      const actual = new Uint32Array(mapped, 0, source.length), retained = new Uint32Array(mapped, bytes, source.length);
      for (let i = 0; i < actual.length; i++) {
        if (actual[i] !== reference.pixels[i]) throw new Error(`scope ${scriptIndex} blend ${blendMode} ${width}x${height} frame ${frame}, pixel ${i}: 0x${actual[i]!.toString(16)} != 0x${reference.pixels[i]!.toString(16)}`);
        if (retained[i] !== source[i]) throw new Error('Source was mutated');
      }
      for (let i = 0; i < classicGlobal.registers.length; i++) if (classicGlobal.registers[i] !== residentGlobal.registers[i]) throw new Error(`VM register ${i} diverged`);
      read.unmap(); a.destroy(); b.destroy(); read.destroy(); frames++; pixels += source.length;
      if (gpuErrors.length) throw new Error(gpuErrors.join('\n'));
    }
    pass?.destroy();
  }
  await device.queue.onSubmittedWorkDone();
  if (gpuErrors.length) throw new Error(gpuErrors.join('\n'));
  device.destroy();
  finish({ pass: true, frames, pixels, cases: scripts.length, modes: REMASTERED_SCOPE_MAX_BLEND + 1, orderedWrites, mostOrderedWritesInOneFrame: longestChainFrame, countedFrames, resized: true, sourcePreserved: true });
}
function scope(point: string, lines: boolean, init: string): AvsComponent {
  const texts = [point, 't=t+.071;reg00=reg00+1;', 't=t+.03;', init].map(s => new TextEncoder().encode(s + '\0'));
  const payload = new Uint8Array(1 + texts.reduce((n, s) => n + s.length + 4, 0) + 20);
  const view = new DataView(payload.buffer); let offset = 1; payload[0] = 1;
  for (const text of texts) { view.setUint32(offset, text.length, true); offset += 4; payload.set(text, offset); offset += text.length; }
  for (const value of [2, 2, 0xff0000, 0x00ff80, lines ? 1 : 0]) { view.setInt32(offset, value, true); offset += 4; }
  return { effectId: 36, apeId: null, payload, path: 'scope-blend-gpu', fileOffset: 0, children: [], list: null, listCode: null };
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value); document.documentElement.dataset.done = 'true'; }
