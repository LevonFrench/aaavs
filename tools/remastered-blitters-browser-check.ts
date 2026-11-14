// Hardware parity for resident Roto Blitter (9) and Blitter Feedback (4)
// whose zoom or direction follows the beat: the GPU passes against the
// classic handlers, pixel for pixel, end to end on the real GPU, with
// feedback, beats and three frame sizes.
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { createAvsCompatibilityRegistry } from '../src/avs/effects/registry.ts';
import {
  RemasteredBlitterFeedbackGpuPass, RemasteredBlitterFeedbackState, RemasteredRotoBlitterGpuPass, RemasteredRotoBlitterState,
} from '../src/avs/remastered-blitters.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const errors: string[] = [];
void run().then(finish, error => finish({ pass: false, error: String(error?.stack ?? error), errors }));
async function run(): Promise<unknown> {
  if (!navigator.gpu) throw new Error('WebGPU unavailable');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('No adapter');
  if (adapter.info.isFallbackAdapter || /swiftshader|software|warp/i.test(adapter.info.description)) throw new Error('Hardware adapter required');
  const device = await adapter.requestDevice();
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  const blank = new Uint8Array(576), line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
  const words = (values: readonly number[]) => { const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer); values.forEach((value, index) => view.setInt32(index * 4, value, true)); return bytes; };
  const leaf = (effectId: number, values: readonly number[]): AvsComponent => ({ effectId, apeId: null, payload: words(values), path: `blit.${effectId}.${values.join('.')}`, fileOffset: 0, children: [], list: null, listCode: null });
  const components: AvsComponent[] = [];
  // Roto Blitter: zoom, direction, blend, beat reverse, beat speed, beat zoom, beat scale, subpixel.
  for (const [zoom, direction, beatZoom] of [[33, 35, 89], [16, 45, 60], [48, 7, 20], [31, 33, 120]] as const)
    for (const [beatReverse, beatScale, beatSpeed] of [[1, 0, 0], [0, 1, 1], [1, 1, 5]] as const) for (const [blend, subpixel] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const)
      components.push(leaf(9, [zoom, direction, blend, beatReverse, beatSpeed, beatZoom, beatScale, subpixel]));
  // Blitter Feedback: scale, beat scale, blend, change on beat, subpixel.
  for (const [scale, beatScale] of [[21, 100], [100, 21], [30, 18], [32, 60], [64, 0], [40, 33]] as const)
    for (const [blend, subpixel] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) components.push(leaf(4, [scale, beatScale, blend, 1, subpixel]));
  components.push(leaf(4, [32, 32, 0, 0, 0]));
  let frames = 0, pixels = 0, beats = 0;
  try {
    for (const [index, component] of components.entries()) {
      const classic = createAvsCompatibilityRegistry().handler(component)!;
      const rotoState = component.effectId === 9 ? new RemasteredRotoBlitterState(component) : null;
      const feedbackState = component.effectId === 4 ? new RemasteredBlitterFeedbackState(component) : null;
      // Sizes change inside the run: the pass is rebuilt with the state kept, as on a resize.
      const plan: ReadonlyArray<readonly [number, number, number]> = index % 6 === 0 ? [[31, 19, 12], [320, 180, 10], [1920, 1080, 3]] : [[31, 19, 12], [320, 180, 10]];
      for (const [width, height, count] of plan) {
        const pass = rotoState ? new RemasteredRotoBlitterGpuPass(device, rotoState, width, height) : new RemasteredBlitterFeedbackGpuPass(device, feedbackState!, width, height);
        const bytes = width * height * 4, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
        const a = device.createBuffer({ size: bytes, usage }), b = device.createBuffer({ size: bytes, usage });
        const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        let current = new Uint32Array(width * height);
        let random = (index + 1) * 7654321 + width;
        for (let i = 0; i < current.length; i++) { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; current[i] = random & 0xffffff; }
        try {
          for (let frame = 0; frame < count; frame++) {
            const beat = frame % 4 === 1;
            const audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat, beatLevel: 0 };
            const input = new AvsFramebuffer(width, height, current.slice()), output = new AvsFramebuffer(width, height);
            const result = classic({ component, input, output, audio, beat, preinit: false, line, buffers: new AvsBufferBank() } as AvsEffectContext);
            const expected = result && (result as { swap?: boolean }).swap ? output.pixels : input.pixels;
            device.queue.writeBuffer(a, 0, current);
            pass.update(beat);
            const encoder = device.createCommandEncoder();
            pass.encode({ device, encoder, width, height, source: a, target: b });
            encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
            device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
            for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) throw new Error(`${component.path} ${width}x${height} frame ${frame}, pixel ${i}: 0x${actual[i]!.toString(16)} != 0x${expected[i]!.toString(16)}`);
            if (errors.length) throw new Error(errors.join('\n'));
            current = actual; // feedback: the next frame starts from this one
            frames++; pixels += actual.length; if (beat) beats++;
          }
        } finally { pass.destroy(); a.destroy(); b.destroy(); read.destroy(); }
      }
    }
    await device.queue.onSubmittedWorkDone();
    if (errors.length) throw new Error(errors.join('\n'));
    return { pass: true, frames, pixels, beats, components: components.length, errors };
  } finally { device.destroy(); }
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value); document.documentElement.dataset.done = 'true'; }
