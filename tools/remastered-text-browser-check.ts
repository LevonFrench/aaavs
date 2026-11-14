import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { registerAvsText } from '../src/avs/effects/text.ts';
import { parseAvsPreset } from '../src/avs/preset.ts';
import { RemasteredTextState, RemasteredTextGpuPass } from '../src/avs/remastered-text.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

// The generic runner reads the first pre.
const pre = document.querySelector('pre') ?? document.body.appendChild(document.createElement('pre'));
const gpuErrors: string[] = [];
let adapterInfo: Record<string, unknown> | null = null;
function finish(result: Record<string, unknown>): void {
  pre.textContent = JSON.stringify({ ...result, adapter: adapterInfo, gpuErrors }, null, 2);
  document.documentElement.dataset.done = 'true';
}

async function run(): Promise<void> {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error('WebGPU adapter unavailable');
  const info = adapter.info;
  const fallback = Boolean((adapter as GPUAdapter & { isFallbackAdapter?: boolean }).isFallbackAdapter);
  const software = /software|swiftshader|llvmpipe|warp|basic render/i.test(`${info.vendor} ${info.architecture} ${info.device} ${info.description}`);
  adapterInfo = { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description, fallback, software };
  if (fallback || software) throw new Error(`Hardware adapter required; fallback=${fallback}, software=${software}`);
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', event => gpuErrors.push(event.error.message));
  const dimensions: readonly (readonly [number, number])[] = [[64, 32], [79, 43], [64, 32]];
  const cases = [...syntheticCases(), ...fixtureCases()];
  let comparisons = 0;
  let sourceChecks = 0;
  for (const { label, component } of cases) {
    // Keep both classic scheduler and resident state across three pass recreations.
    const registry = registerAvsText(new AvsEffectRegistry());
    const handler = registry.handler(component)!;
    const buffers = new AvsBufferBank();
    const state = new RemasteredTextState(component);
    let frameNumber = 0;
    for (const [width, height] of dimensions) {
      const size = width * height * 4;
      device.pushErrorScope('validation'); device.pushErrorScope('out-of-memory');
      const pass = new RemasteredTextGpuPass(device, state, width, height);
      const source = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      const target = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const outputRead = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const sourceRead = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      try {
        for (let localFrame = 0; localFrame < 5; localFrame++, frameNumber++) {
          const input = new Uint32Array(new ArrayBuffer(size));
          for (let i = 0; i < input.length; i++) input[i] = ((i * 17 + frameNumber * 71) & 255)
            | (((i * 47 + frameNumber * 13) & 255) << 8) | (((i * 23 + frameNumber * 3) & 255) << 16);
          const sample = audio(localFrame === 1 || localFrame === 4);
          const classic = new AvsFramebuffer(width, height, input.slice());
          handler({ component, input: classic, output: classic, audio: sample, beat: sample.beat,
            buffers, line: { blendMode: 0, adjustableAlpha: 128, lineWidth: 1 }, preinit: false });
          device.queue.writeBuffer(source, 0, input);
          pass.update(sample);
          const encoder = device.createCommandEncoder();
          pass.encode({ device, encoder, width, height, source, target });
          encoder.copyBufferToBuffer(target, 0, outputRead, 0, size);
          encoder.copyBufferToBuffer(source, 0, sourceRead, 0, size);
          device.queue.submit([encoder.finish()]);
          await outputRead.mapAsync(GPUMapMode.READ);
          const actual = new Uint32Array(outputRead.getMappedRange().slice(0)); outputRead.unmap();
          await sourceRead.mapAsync(GPUMapMode.READ);
          const preserved = new Uint32Array(sourceRead.getMappedRange().slice(0)); sourceRead.unmap();
          for (let i = 0; i < actual.length; i++) {
            if (actual[i] !== classic.pixels[i]) throw new Error(`${label} ${width}x${height} frame ${frameNumber} pixel ${i}: GPU ${actual[i]?.toString(16)} classic ${classic.pixels[i]?.toString(16)}`);
            if (preserved[i] !== input[i]) throw new Error(`${label} ${width}x${height} frame ${frameNumber} changed source pixel ${i}`);
          }
          comparisons++; sourceChecks++;
        }
      } finally {
        pass.destroy(); source.destroy(); target.destroy(); outputRead.destroy(); sourceRead.destroy();
        const memoryError = await device.popErrorScope(); const validationError = await device.popErrorScope();
        if (memoryError) gpuErrors.push(`${label} ${width}x${height}: ${memoryError.message}`);
        if (validationError) gpuErrors.push(`${label} ${width}x${height}: ${validationError.message}`);
      }
      if (gpuErrors.length) throw new Error(`GPU errors in ${label} ${width}x${height}`);
    }
  }
  device.destroy();
  finish({ pass: true, comparisons, sourceChecks, cases: cases.map(entry => entry.label), dimensions });
}

function syntheticCases(): Array<{ label: string; component: AvsComponent }> {
  return [
    { label: 'replace', component: component('TEXT;BEAT', {}) },
    { label: 'additive', component: component('TEXT;BEAT', { additive: 1 }) },
    { label: 'average', component: component('TEXT;BEAT', { average: 1 }) },
    { label: 'additive-over-average', component: component('TEXT;BEAT', { additive: 1, average: 1 }) },
    { label: 'disabled', component: component('TEXT;BEAT', { enabled: 0 }) },
    { label: 'beat-gated', component: component('TEXT;BEAT', { onBeat: 1 }) },
    { label: 'random-word-position-outline', component: component('ONE;TWO;THREE', { randomWord: 1, randomPosition: 1, outline: 1 }) },
    { label: 'shadow-blank', component: component('SHADOW;TEST', { shadow: 1, insertBlank: 1 }) },
  ];
}
interface TextFlags { enabled?: number; additive?: number; average?: number; onBeat?: number; randomWord?: number; randomPosition?: number; outline?: number; shadow?: number; insertBlank?: number }
function component(text: string, flags: TextFlags): AvsComponent {
  const chars = new TextEncoder().encode(`${text}\0`);
  const payload = new Uint8Array(44 + 60 + 60 + 4 + chars.length + 28);
  const view = new DataView(payload.buffer);
  view.setInt32(0, flags.enabled ?? 1, true); view.setInt32(4, 0xd82074, true);
  view.setInt32(8, flags.additive ?? 0, true); view.setInt32(12, flags.average ?? 0, true);
  view.setInt32(16, flags.onBeat ?? 0, true); view.setInt32(20, flags.insertBlank ?? 0, true);
  view.setInt32(24, flags.randomPosition ?? 0, true); view.setInt32(28, 4, true);
  view.setInt32(32, 1, true); view.setInt32(36, 2, true); view.setInt32(40, 2, true);
  view.setInt32(44 + 60, -7, true);
  view.setInt32(44 + 60 + 60, chars.length, true);
  payload.set(chars, 44 + 60 + 60 + 4);
  const suffix = 44 + 60 + 60 + 4 + chars.length;
  view.setInt32(suffix, flags.outline ?? 0, true); view.setInt32(suffix + 4, 0x124c9e, true);
  view.setInt32(suffix + 16, 2, true); view.setInt32(suffix + 20, flags.randomWord ?? 0, true);
  view.setInt32(suffix + 24, flags.shadow ?? 0, true);
  return { effectId: 28, apeId: null, payload, fileOffset: 0,
    path: `text-${text}-${JSON.stringify(flags)}`, children: [], list: null, listCode: null };
}
function fixtureCases(): Array<{ label: string; component: AvsComponent }> {
  const bytes = Uint8Array.from(atob(FOUR_STAR_PRESET_BASE64), character => character.charCodeAt(0));
  const preset = parseAvsPreset(bytes);
  const found: AvsComponent[] = [];
  const visit = (components: readonly AvsComponent[]): void => {
    for (const component of components) { if (component.effectId === 28) found.push(component); visit(component.children); }
  };
  visit(preset.components);
  if (found.length !== 1) throw new Error(`Expected one Text leaf in actual da7f3251 fixture; found ${found.length}`);
  return found.map(component => ({ label: `actual-da7f3251-${component.path}`, component }));
}
function audio(beat: boolean): AvsAudioFrame { return { waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum: [new Uint8Array(576), new Uint8Array(576)], beat, beatLevel: 0 }; }
// Original 801-byte da7f3251 AVS fixture; embedded so no file server route is needed.
const FOUR_STAR_PRESET_BASE64 = 'TnVsbHNvZnQgQVZTIFByZXNldCAwLjIaAP7////fAQAAgAAAACSAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAABwAAAAVAQAAAQAAAACA/wAAAAAAAAAAAAAAAAAAAAAAAQAAAAQAAAABAAAAMQAAAJYAAAA8AAAA/gGhAAAAAACAdUEBLAEAAEEBAQD///8AAAAAAAAAAAAAAAAAAAAAAAAAAAAEIQAAAAAAAAAAAADY////AAAAAAAAAAAAAAAAvAIAAAAAAAADAgExQ291cmllciBOZXcATWVkQ29uAAAAAAAAAAAAAAAAAABRAAAAMTQzOz07SSBsb3ZlIHlvdTsuLi47U29tZXRoaW5nO0k7bmV2ZXI7YmVsaWV2ZWQ7dW50aWw7c2hlO3NhaWQ7dGhvc2U7d29yZHM7dG87bWUAAQAAAP///wD7////+P///wMAAAAAAAAAAAAAAAYAAAAIAAAAAwAAAAAAAAArAAAAhQAAAAEaAAAAeT15KzAuMDIreTE7DQp4PXgrMC4wMit4MQAWAAAAeTE9eTEreTF5Ow0KeDE9eDEreDF4ACQAAAB4MXg9cmFuZCgyKS8yNTAwOw0KeTF5PXJhbmQoMikvMjUwMAAAAAAAAQAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAArAAAArgAAAAEtAAAAeD14K3NpbiAoeXQrY29zICh5KSk7DQp5PXkrc2luICh4dCtjb3MgKHgpKTsAFgAAAHh0PXh0K3h0MTsNCnl0PXl0K3l0MQA6AAAAeHQxPXJhbmQoNSkvMTAwLXJhbmQoMykvMTAwOw0KeXQxPXJhbmQoNSkvMTAwLXJhbmQoMykvMTAwAAAAAAABAAAAAQAAACAAAAAgAAAAAAAAAAEAAAAAAAAAAAAAAB0AAABLAAAAAQAAAAAAAAAPAAAAZAAAAGQAAAAAAAAAAQAAAA4AAAB4PTAuNTsNCnk9MC41AAAAAAAFAAAAdD0wOwAAAAAAAQAAAAAAAAAAAAAADAAAABAAAAABAAAAICAgACAgIAAKAAAA';
run().catch(error => finish({ pass: false, error: error instanceof Error ? error.stack ?? error.message : String(error) }));
