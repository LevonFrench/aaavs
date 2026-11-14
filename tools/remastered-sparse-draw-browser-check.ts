// Hardware parity for resident OnBeat Clear (5), Ring (14), Dot Grid (17) and
// Dot Fountain (19): the GPU passes against the classic handlers, pixel for
// pixel, end to end on the real GPU, with feedback, beats, every line blend
// and three frame sizes.
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { createAvsCompatibilityRegistry } from '../src/avs/effects/registry.ts';
import { RemasteredOnBeatClearGpuPass, RemasteredOnBeatClearState, RemasteredSparseDrawGpuPass, RemasteredSparseDrawState } from '../src/avs/remastered-sparse-draw.ts';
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
  const words = (values: readonly number[]) => { const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer); values.forEach((value, index) => view.setInt32(index * 4, value, true)); return bytes; };
  const leaf = (effectId: number, values: readonly number[]): AvsComponent => ({ effectId, apeId: null, payload: words(values), path: `sparse.${effectId}.${values.join('.')}`, fileOffset: 0, children: [], list: null, listCode: null });
  // [component, global line blends to run it with]
  const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const fixtures: Array<[AvsComponent, readonly number[]]> = [
    [leaf(5, [0x80c0ff, 0, 1]), [0]], [leaf(5, [0x80c0ff, 1, 2]), [0]], [leaf(5, [0x102030, 1, 0]), [0]],
    [leaf(14, [0, 2, 0xff8040, 0x2040ff, 8, 0]), all], [leaf(14, [20, 2, 0xff8040, 0x2040ff, 31, 1]), [0, 1, 7]], [leaf(14, [40, 1, 0xffffff, 16, 0]), [3, 6]],
    [leaf(17, [2, 0xff8040, 0x2040ff, 8, 128, 128, 3]), all], [leaf(17, [2, 0xff8040, 0x2040ff, 2, -300, 77, 1]), [0]],
    [leaf(17, [1, 0x808080, 3, 0, 0, 2]), [0]], [leaf(17, [1, 0x808080, 17, 50, -50, 0]), [0]],
    [leaf(19, [16, 0x1c6b18, 0xff0a23, 0x2a1d74, 0x9036d9, 0x6b88ff, -20, 0]), all], [leaf(19, [-40, 0x1c6b18, 0xff0a23, 0x2a1d74, 0x9036d9, 0x6b88ff, 30, 90]), [1, 3]],
  ];
  let frames = 0, pixels = 0, clears = 0, writes = 0;
  try {
    for (const [index, [component, modes]] of fixtures.entries()) for (const blendMode of modes) {
      const classic = createAvsCompatibilityRegistry().handler(component)!;
      const clearState = component.effectId === 5 ? new RemasteredOnBeatClearState(component) : null;
      let drawState: RemasteredSparseDrawState | null = null;
      // Sizes change inside the run: the pass is rebuilt with the state kept, as on a resize.
      const plan: ReadonlyArray<readonly [number, number, number]> = blendMode === modes[0] && index % 3 === 0 ? [[31, 19, 10], [320, 180, 10], [1920, 1080, 3]] : [[31, 19, 10], [320, 180, 8]];
      let frame = 0;
      for (const [width, height, count] of plan) {
        if (!clearState) { drawState ??= new RemasteredSparseDrawState(component, width, height); }
        const pass = clearState ? new RemasteredOnBeatClearGpuPass(device, clearState, width, height) : new RemasteredSparseDrawGpuPass(device, width, height, drawState!);
        const bytes = width * height * 4, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
        const a = device.createBuffer({ size: bytes, usage }), b = device.createBuffer({ size: bytes, usage });
        const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        let current = new Uint32Array(width * height);
        let random = (index + 1) * 7654321 + width + blendMode;
        for (let i = 0; i < current.length; i++) { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; current[i] = random & 0xffffff; }
        try {
          for (let step = 0; step < count; step++, frame++) {
            const wave = new Uint8Array(576), spectrum = new Uint8Array(576);
            for (let i = 0; i < 576; i++) { wave[i] = Math.trunc(Math.sin(i * 0.079 + frame * 0.31) * 110) & 255; spectrum[i] = Math.trunc((0.5 + 0.5 * Math.sin(i * 0.04 + frame * 0.19)) * 220); }
            const beat = frame % 3 === 1;
            const audio: AvsAudioFrame = { waveform: [wave, wave], spectrum: [spectrum, spectrum], beat, beatLevel: 0 };
            const line = { blendMode, lineWidth: 1, adjustableAlpha: (frame * 37 + 11) & 255 };
            const input = new AvsFramebuffer(width, height, current.slice()), output = new AvsFramebuffer(width, height);
            const result = classic({ component, input, output, audio, beat, preinit: false, line, buffers: new AvsBufferBank() } as AvsEffectContext);
            const expected = result && (result as { swap?: boolean }).swap ? output.pixels : input.pixels;
            device.queue.writeBuffer(a, 0, current);
            if (pass instanceof RemasteredOnBeatClearGpuPass) pass.update(beat); else { pass.update(audio, line); writes += pass.state.writes.count; }
            const encoder = device.createCommandEncoder();
            pass.encode({ device, encoder, width, height, source: a, target: b });
            encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
            device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
            for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) throw new Error(`${component.path} line blend ${blendMode} ${width}x${height} frame ${frame}, pixel ${i}: 0x${actual[i]!.toString(16)} != 0x${expected[i]!.toString(16)}`);
            if (errors.length) throw new Error(errors.join('\n'));
            if (clearState && actual.some((pixel, i) => pixel !== current[i])) clears++;
            current = actual;
            frames++; pixels += actual.length;
          }
        } finally { pass.destroy(); a.destroy(); b.destroy(); read.destroy(); }
      }
    }
    await device.queue.onSubmittedWorkDone();
    if (errors.length) throw new Error(errors.join('\n'));
    return { pass: true, frames, pixels, clears, touchedPixels: writes, components: fixtures.length, errors };
  } finally { device.destroy(); }
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value); document.documentElement.dataset.done = 'true'; }
