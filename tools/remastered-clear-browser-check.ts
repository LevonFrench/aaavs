import { AvsEffectRegistry, type AvsLineRenderState } from '../src/avs/executor.ts';
import { AvsFramebuffer, AvsBufferBank } from '../src/avs/framebuffer.ts';
import { registerAvsCoreEffects } from '../src/avs/effects/core.ts';
import { RemasteredClearGpuPass, type RemasteredClearState } from '../src/avs/remastered-clear.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

// Frozen actual Clear Screen payloads from .local/remastered-five-star\inspection.json.
const fixtures = [
  { preset: '01.____________over my head', path: '2', words: [1, 16777215, 0, 0, 0], sha: 'cab1697ca9293cbb823099168a8d1af13ad3af04d99ba7a6cb8cff6383681233' },
  { preset: '01.____________over my head', path: '3.1', words: [1, 8421504, 0, 0, 0], sha: '7c021001b6a1491ce3e316fb5216aaac4b9b05770a6e84cec44fb2133f1b162e' },
  { preset: '01- Underwater', path: '2.1', words: [1, 0, 0, 0, 1], sha: '263296264503a60e3e960f824cfbd91480ee09690a0b7c57f3ab8f43171954a6' },
] as const;
const pre = document.querySelector('pre') ?? document.createElement('pre');
if (!pre.isConnected) (document.body ?? document.documentElement).prepend(pre);
const dimensions = [[47, 31], [67, 33], [19, 23]] as const;
const blank = new Uint8Array(576);
const audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
function payload(words: readonly number[]): Uint8Array {
  const bytes = new Uint8Array(words.length * 4), view = new DataView(bytes.buffer);
  words.forEach((word, index) => view.setInt32(index * 4, word, true));
  return bytes;
}
function component(words: readonly number[], path = '1'): AvsComponent {
  return { effectId: 25, apeId: null, payload: payload(words), path, fileOffset: 0,
    children: [], list: null, listCode: null };
}
async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function run(): Promise<unknown> {
  for (const fixture of fixtures) {
    const observed = await sha256(payload(fixture.words));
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
  const cases: Array<{ component: AvsComponent; mode: number; alpha: number; label: string }> = [];
  for (const fixture of fixtures) cases.push({ component: component(fixture.words, fixture.path), mode: 0, alpha: 0,
    label: `${fixture.preset}/${fixture.path}` });
  for (const blend of [0, 1, 2, 17]) for (const average of [0, 1]) for (const once of [0, 1]) {
    for (const mode of blend === 2 ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 255] : [0]) {
      cases.push({ component: component([1, 0x56acdf, blend, average, once]), mode, alpha: 93,
        label: `blend ${blend}/average ${average}/once ${once}/line ${mode}` });
    }
  }
  cases.push({ component: component([0, 0xffffff, 2, 0, 1]), mode: 7, alpha: 67, label: 'disabled once' });
  let frames = 0;
  try {
    for (const test of cases) {
      const line: AvsLineRenderState = { blendMode: test.mode, adjustableAlpha: test.alpha, lineWidth: 1 };
      const classic = registerAvsCoreEffects(new AvsEffectRegistry()).handler(test.component)!;
      let state: RemasteredClearState | undefined;
      for (let sizeIndex = 0; sizeIndex < dimensions.length; sizeIndex++) {
        const [width, height] = dimensions[sizeIndex]!;
        const bytes = width * height * 4;
        const source = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        const target = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
        const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        const pass = new RemasteredClearGpuPass(device, test.component, width, height, state);
        state = pass.state;
        const surface = new AvsFramebuffer(width, height);
        try {
          for (let local = 0; local < 2; local++) {
            const frame = sizeIndex * 2 + local, preinit = frame === 0;
            const seed = Uint32Array.from({ length: width * height }, (_, i) => ((i * 3101 + frame * 9017) ^ 0x6682bd) & 0xffffff);
            surface.pixels.set(seed);
            device.queue.writeBuffer(source, 0, seed);
            classic({ component: test.component, input: surface, output: surface, audio, beat: false,
              preinit, line, buffers: new AvsBufferBank() });
            pass.update(audio, line, preinit);
            const encoder = device.createCommandEncoder();
            pass.encode({ device, encoder, width, height, source, target });
            encoder.copyBufferToBuffer(target, 0, read, 0, bytes);
            device.queue.submit([encoder.finish()]);
            await read.mapAsync(GPUMapMode.READ);
            const result = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
            const mismatch = result.findIndex((pixel, index) => pixel !== surface.pixels[index]);
            if (mismatch >= 0) throw new Error(`${test.label} frame ${frame} ${width}x${height} pixel ${mismatch}: ${result[mismatch]} != ${surface.pixels[mismatch]}`);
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
