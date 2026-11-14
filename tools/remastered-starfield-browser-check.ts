import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { RemasteredStarfieldGpuPass, RemasteredStarfieldState } from '../src/avs/remastered-starfield.ts';
import { fixtures, sizes, line, audio, background, component } from './remastered-starfield-cases.ts';

const pre = document.querySelector('pre') ?? document.createElement('pre');
if (!pre.isConnected) (document.body ?? document.documentElement).prepend(pre);
async function run(): Promise<unknown> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('WebGPU unavailable');
  const info = adapter.info;
  const identity = { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description,
    isFallbackAdapter: (adapter as GPUAdapter & { isFallbackAdapter?: boolean }).isFallbackAdapter === true };
  if (identity.isFallbackAdapter || /software|swiftshader|llvmpipe|microsoft basic|\bwarp\b/i.test(`${info.vendor} ${info.device} ${info.description}`)) throw new Error('Software adapter rejected');
  const device = await adapter.requestDevice(), errors: string[] = [];
  device.addEventListener('uncapturederror', e => errors.push(e.error.message));
  let frames = 0, events = 0, overlaps = 0;
  try {
    for (const c of [...fixtures, component(false, true, 0xffffff, true, 0)]) {
      const random = c === fixtures[7] || !fixtures.includes(c) ? () => 128 : undefined;
      const classic = registerAvsBeatParticleEffects(new AvsEffectRegistry(), { random }).handler(c)!;
      let state = new RemasteredStarfieldState(c, 31, 19, random);
      const initial = new AvsFramebuffer(31, 19);
      classic({ component: c, input: initial, output: initial, audio: audio(1), beat: false, preinit: true, line, buffers: new AvsBufferBank() });
      for (let sizeIndex = 0; sizeIndex < sizes.length; sizeIndex++) {
        const [width, height] = sizes[sizeIndex]!, bytes = width * height * 4;
        const a = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        const b = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        const read = device.createBuffer({ size: bytes * 2, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const pass = new RemasteredStarfieldGpuPass(device, c, width, height, state); state = pass.state;
        try {
          for (let local = 0; local < 24; local++) {
            const frame = sizeIndex * 24 + local, preinit = frame === 13;
            const source = background(width * height, frame), framebuffer = new AvsFramebuffer(width, height, source.slice()), af = audio(frame + 1);
            classic({ component: c, input: framebuffer, output: framebuffer, audio: af, beat: af.beat, preinit, line, buffers: new AvsBufferBank() });
            pass.update(af, line, preinit); device.queue.writeBuffer(a, 0, source);
            const encoder = device.createCommandEncoder();
            pass.encode({ device, encoder, width, height, source: a, target: b });
            encoder.copyBufferToBuffer(b, 0, read, 0, bytes); encoder.copyBufferToBuffer(a, 0, read, bytes, bytes);
            device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
            const mapped = read.getMappedRange();
            const result = new Uint32Array(mapped, 0, source.length), retained = new Uint32Array(mapped, bytes, source.length);
            for (let i = 0; i < result.length; i++) {
              if (result[i] !== framebuffer.pixels[i]) throw new Error(`case ${fixtures.indexOf(c)} frame ${frame} pixel ${i}: ${result[i]} != ${framebuffer.pixels[i]}`);
              if (retained[i] !== source[i]) throw new Error('Source changed');
            }
            read.unmap(); frames++; events += state.eventCount; overlaps += state.eventCount - state.count;
            if (errors.length) throw new Error(errors.join('; '));
          }
        } finally { pass.destroy(); a.destroy(); b.destroy(); read.destroy(); }
      }
    }
    if (!frames || !events || !overlaps) throw new Error('Empty differential/overlap coverage');
    await device.queue.onSubmittedWorkDone();
    if (errors.length) throw new Error(errors.join('; '));
    return { pass: true, adapter: identity, cases: fixtures.length + 1, frames, events, overlaps, sizes, errors };
  } finally { device.destroy(); }
}
run().then(value => { pre.textContent = JSON.stringify(value); document.documentElement.dataset.done = 'true'; },
  error => { pre.textContent = JSON.stringify({ pass: false, error: String(error?.stack ?? error) }); document.documentElement.dataset.done = 'true'; });
