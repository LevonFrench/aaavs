import { AvsEffectRegistry, type AvsLineRenderState } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { RemasteredMovingParticleGpuPass, type RemasteredMovingParticleState } from '../src/avs/remastered-particle.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

// Frozen from .local/remastered-four-star\inspection.json.
const fixtures = [
  { preset: '02-Userkaft - Dimensional Gate', path: '2.3', words: [3, 16512, 1, 8, 25, 2], sha: '6755a2c25a5dd3bf62159a2a81043094ef95cb3e5e0043c34732b24a88d81d55' },
  { preset: '02-Userkaft - Dimensional Gate', path: '2.4', words: [3, 12632256, 20, 8, 62, 2], sha: '5ad7029ed01d9ad26d4648a0b52596e1f6d58070e0d62ae02bf6feaaa9ffcfce' },
  { preset: '02-Userkaft - Dimensional Gate', path: '4.5', words: [3, 8421504, 32, 1, 83, 1], sha: '24201e124386f91aaa056788d9f5b9cf17628a2d3699f2ac250629e26100e660' },
  { preset: '02-Userkaft - Dimensional Gate', path: '4.6', words: [3, 8388608, 32, 1, 83, 1], sha: 'abc0c6fd5f695ba8b5ca7df9d4bcf4e459fe4646ce73966e334069a6d80f9819' },
  { preset: '01-Userkaft - Phsycotic', path: '2.3', words: [3, 16512, 1, 8, 25, 2], sha: '6755a2c25a5dd3bf62159a2a81043094ef95cb3e5e0043c34732b24a88d81d55' },
  { preset: '01-Userkaft - Phsycotic', path: '2.4', words: [3, 12632256, 20, 8, 62, 2], sha: '5ad7029ed01d9ad26d4648a0b52596e1f6d58070e0d62ae02bf6feaaa9ffcfce' },
  { preset: 'justin - new interferences rule', path: '1', words: [1, 16777215, 32, 30, 8, 0], sha: '36e7c369f7ad922dd3bed5be1cf6fe2500e9eebecac5b2340168306fc5a0702a' },
  { preset: 'Still Motion', path: '2.2', words: [1, 16711680, 32, 8, 8, 1], sha: '2325068eac8714e3897255827873e6d46c4c36e5d8dc133c86434b774ea02edb' },
] as const;
const pre = document.querySelector('pre') ?? document.createElement('pre');
if (!pre.isConnected) (document.body ?? document.documentElement).prepend(pre);
const dimensions = [[47, 31], [67, 33], [19, 23]] as const;
const blank = new Uint8Array(576);
const makePayload = (words: readonly number[]): Uint8Array => {
  const bytes = new Uint8Array(words.length * 4), view = new DataView(bytes.buffer);
  words.forEach((word, index) => view.setInt32(index * 4, word, true));
  return bytes;
};
const component = (words: readonly number[], path = '1'): AvsComponent => ({ effectId: 8, apeId: null,
  payload: makePayload(words), fileOffset: 0, path, children: [], list: null, listCode: null });
const audio = (frame: number): AvsAudioFrame => ({ waveform: [blank, blank], spectrum: [blank, blank],
  beat: frame % 3 === 0, beatLevel: 0 });
async function digest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function run(): Promise<unknown> {
  for (const fixture of fixtures) {
    const observed = await digest(makePayload(fixture.words));
    if (observed !== fixture.sha) throw new Error(`Source payload changed: ${fixture.preset}/${fixture.path}: ${observed}`);
  }
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('WebGPU adapter unavailable');
  const info = adapter.info;
  const adapterIdentity = { vendor: info.vendor, architecture: info.architecture, device: info.device,
    description: info.description, isFallbackAdapter: (adapter as GPUAdapter & { isFallbackAdapter?: boolean }).isFallbackAdapter === true };
  if (adapterIdentity.isFallbackAdapter || /software|swiftshader|llvmpipe|microsoft basic|\bwarp\b/i.test(
    `${adapterIdentity.vendor} ${adapterIdentity.device} ${adapterIdentity.description}`)) {
    throw new Error(`Software/fallback adapter rejected: ${JSON.stringify(adapterIdentity)}`);
  }
  const device = await adapter.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  const cases: Array<{ component: AvsComponent; mode: number; label: string }> = [];
  for (const blend of [0, 1, 2, 3, 17]) for (const mode of blend === 3 ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] : [0]) {
    cases.push({ component: component([3, 0x56acdf, 24, 5, 43, blend]), mode, label: `synthetic ${blend}/${mode}` });
  }
  for (const fixture of fixtures) {
    cases.push({ component: component(fixture.words, fixture.path), mode: 0, label: `${fixture.preset}/${fixture.path}` });
  }
  let frames = 0;
  try {
    for (const test of cases) {
      const l: AvsLineRenderState = { blendMode: test.mode, adjustableAlpha: 97, lineWidth: 1 };
      const classic = registerAvsBeatParticleEffects(new AvsEffectRegistry()).handler(test.component)!;
      let state: RemasteredMovingParticleState | undefined;
      for (let sizeIndex = 0; sizeIndex < dimensions.length; sizeIndex++) {
        const [width, height] = dimensions[sizeIndex]!;
        const bytes = width * height * 4;
        const source = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        const target = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const pass = new RemasteredMovingParticleGpuPass(device, test.component, width, height, state);
        state = pass.state;
        const framebuffer = new AvsFramebuffer(width, height);
        try {
          for (let local = 0; local < 3; local++) {
            const frame = sizeIndex * 3 + local;
            const seed = Uint32Array.from({ length: width * height }, (_, i) => ((i * 3101 + frame * 9017) ^ 0x6682bd) & 0xffffff);
            framebuffer.pixels.set(seed);
            device.queue.writeBuffer(source, 0, seed);
            const a = audio(frame);
            classic({ component: test.component, input: framebuffer, output: framebuffer, audio: a,
              beat: a.beat, preinit: false, line: l, buffers: new AvsBufferBank() });
            pass.update(a, l);
            const encoder = device.createCommandEncoder();
            pass.encode({ device, encoder, width, height, source, target });
            encoder.copyBufferToBuffer(target, 0, read, 0, bytes);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const result = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
            const mismatch = result.findIndex((pixel, i) => pixel !== framebuffer.pixels[i]);
            if (mismatch >= 0) throw new Error(`${test.label} frame ${frame} ${width}x${height} pixel ${mismatch}: ${result[mismatch]} != ${framebuffer.pixels[mismatch]}`);
            if (errors.length) throw new Error(errors.join('; '));
            frames++;
          }
        } finally { pass.destroy(); source.destroy(); target.destroy(); read.destroy(); }
      }
    }
    return { pass: true, adapter: adapterIdentity, cases: cases.length, actualPayloads: fixtures.length,
      dimensions, frames, errors };
  } finally { device.destroy(); }
}

run().then(result => { pre.textContent = JSON.stringify(result); document.documentElement.dataset.done = 'true'; },
  error => { pre.textContent = JSON.stringify({ pass: false, error: String(error) }); document.documentElement.dataset.done = 'true'; });
