// Hardware parity for Grain with per-frame random: the resident GPU pass
// against the classic handler, pixel for pixel, end to end on the real GPU,
// with feedback over many frames so the generator state carried on the GPU
// is exercised, and with frames from empty to dense.
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { PackedAvsGpuFrameGraph } from '../src/avs/gpu-frame-graph.ts';
import { createAvsCompatibilityRegistry } from '../src/avs/effects/registry.ts';
import { RemasteredRandomGrainGpuPass } from '../src/avs/remastered-grain-random.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const errors: string[] = [];
void run().then(finish, error => finish({ pass: false, error: String(error?.stack ?? error), errors }));
let seed = 0x13572468;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
/** Grain: enabled, additive, average, amount, static. */
function grain(additive: number, average: number, amount: number, path: string): AvsComponent {
  return { effectId: 24, apeId: null, payload: new Uint8Array(Int32Array.of(1, additive, average, amount, 0).buffer), path, fileOffset: 0, children: [], list: null, listCode: null };
}
async function run(): Promise<unknown> {
  const sizes: ReadonlyArray<readonly [number, number, number]> = [[31, 19, 30], [320, 180, 16], [1920, 1080, 5]];
  const blank = new Uint8Array(576), audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
  const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
  let frames = 0, pixels = 0, cases = 0;
  for (const [width, height, count] of sizes) {
    const graph = await PackedAvsGpuFrameGraph.create({ canvas: new OffscreenCanvas(width, height), width, height, lane: '120',
      onUncapturedError: error => errors.push(error), onDeviceLost: error => errors.push(error) });
    if (!graph) throw new Error('WebGPU unavailable');
    let device!: GPUDevice;
    graph.compileExternalPass(d => { device = d; return { capability: graph.capability, encode() {} }; });
    const bytes = width * height * 4, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const a = device.createBuffer({ size: bytes, usage }), b = device.createBuffer({ size: bytes, usage });
    const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const variants: Array<readonly [number, number, number]> = width === 1920 ? [[0, 0, 100], [1, 0, 50], [0, 1, 80]]
        : [[0, 0, 100], [0, 0, 33], [1, 0, 50], [1, 0, 100], [0, 1, 80], [1, 1, 60], [0, 0, 0], [0, 0, 250]];
      for (const [additive, average, amount] of variants) {
        const component = grain(additive, average, amount, `grain.${additive}.${average}.${amount}`);
        const classic = createAvsCompatibilityRegistry().handler(component)!;
        const pass = new RemasteredRandomGrainGpuPass(device, component, width, height);
        try {
          let current = new Uint32Array(width * height);
          for (let frame = 0; frame < count; frame++) {
            // Fresh content from empty to dense now and then; otherwise the previous result is fed back.
            if (frame % 4 === 0) { const density = [3, 1, 40, 1000000][(frame / 4) % 4]!; current = Uint32Array.from({ length: width * height }, () => random() % density === 0 ? (frame % 8 ? random() : random() >>> 8) : 0); }
            const input = new AvsFramebuffer(width, height, current.slice());
            classic({ component, input, output: new AvsFramebuffer(width, height), audio, beat: false, preinit: false, line, buffers: new AvsBufferBank() } as AvsEffectContext);
            device.queue.writeBuffer(a, 0, current as Uint32Array<ArrayBuffer>);
            const encoder = device.createCommandEncoder();
            pass.encode({ device, encoder, width, height, source: a, target: b });
            encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
            device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
            for (let i = 0; i < actual.length; i++) if (actual[i] !== input.pixels[i]) throw new Error(`${component.path} ${width}x${height} frame ${frame}, pixel ${i}: 0x${actual[i]!.toString(16)} != 0x${input.pixels[i]!.toString(16)}`);
            if (errors.length) throw new Error(errors.join('\n'));
            current = actual; frames++; pixels += actual.length;
          }
          cases++;
        } finally { pass.destroy(); }
      }
      await device.queue.onSubmittedWorkDone();
    } finally { a.destroy(); b.destroy(); read.destroy(); graph.destroy(); }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return { pass: true, frames, pixels, cases, errors };
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value); document.documentElement.dataset.done = 'true'; }
