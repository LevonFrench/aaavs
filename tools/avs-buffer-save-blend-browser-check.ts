// Hardware parity for the Buffer Save blends that go through the classic
// blend table: adjustable at every amount and multiply, on a frame that
// holds every pair of channel values. Each case stores a first frame, blends
// a second into the saved buffer, loads the buffer back, and compares with
// the classic handler doing the same three steps.
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { PackedAvsGpuFrameGraph } from '../src/avs/gpu-frame-graph.ts';
import { planAvsResidentSurfaces } from '../src/avs/gpu-surface-plan.ts';
import { ExactAvsBufferSaveGpuPass, ExactAvsGpuBufferBank } from '../src/avs/effects/buffer-save-gpu.ts';
import { createAvsCompatibilityRegistry } from '../src/avs/effects/registry.ts';
import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from '../src/avs/types.ts';

const errors: string[] = [];
void run().then(finish, error => finish({ pass: false, error: String(error?.stack ?? error), errors }));
/** Buffer Save: direction (0 store, 1 load), buffer index, blend code, adjustable amount. */
function save(direction: number, blend: number, amount: number, path: string): AvsComponent {
  return { effectId: 18, apeId: null, payload: new Uint8Array(Int32Array.of(direction, 0, blend, amount).buffer), path, fileOffset: 0, children: [], list: null, listCode: null };
}
async function run(): Promise<unknown> {
  const width = 256, height = 256, bytes = width * height * 4;
  const graph = await PackedAvsGpuFrameGraph.create({ canvas: new OffscreenCanvas(width, height), width, height, lane: '120',
    onUncapturedError: error => errors.push(error), onDeviceLost: error => errors.push(error) });
  if (!graph) throw new Error('WebGPU unavailable');
  let device!: GPUDevice;
  graph.compileExternalPass(d => { device = d; return { capability: graph.capability, encode() {} }; });
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
  const a = device.createBuffer({ size: bytes, usage }), b = device.createBuffer({ size: bytes, usage });
  const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  // Every pair of channel values: the stored frame varies down the rows, the blended frame across the columns.
  const first = Uint32Array.from({ length: width * height }, (_, i) => { const y = i >> 8; return y | (((y * 7 + 3) & 255) << 8) | ((255 - y) << 16); });
  const second = Uint32Array.from({ length: width * height }, (_, i) => { const x = i & 255; return x | (((x * 5 + 1) & 255) << 8) | ((255 - x) << 16); });
  const blank = new Uint8Array(576), audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
  const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
  let cases = 0, pixels = 0;
  try {
    const blends: Array<readonly [number, number]> = [[10, 0], ...Array.from({ length: 256 }, (_, amount) => [11, amount] as const)];
    for (const [blend, amount] of blends) {
      const steps = [save(0, 0, 128, '1'), save(0, blend, amount, '2'), save(1, 0, 128, '3')], frames = [first, second, second];
      // Classic.
      const registry = createAvsCompatibilityRegistry(), buffers = new AvsBufferBank();
      let expected = new Uint32Array(0);
      for (const [index, component] of steps.entries()) {
        const input = new AvsFramebuffer(width, height, frames[index]!.slice()), output = new AvsFramebuffer(width, height);
        const result = registry.handler(component)!({ component, input, output, audio, beat: false, preinit: false, line, buffers } as AvsEffectContext);
        expected = result && (result as { swap?: boolean }).swap ? output.pixels : input.pixels;
      }
      // Resident kernel.
      const bank = new ExactAvsGpuBufferBank(device, width, height);
      const passes = steps.map(component => {
        const preset: AvsPresetAst = { version: 2, header: 'Nullsoft AVS Preset 0.2\u001a', clearEveryFrame: false, components: [component], byteLength: 0 };
        const operation = planAvsResidentSurfaces(preset).operations.find(op => op.kind === 'buffer-save');
        if (!operation || operation.kind !== 'buffer-save') throw new Error('Missing Buffer Save operation');
        return new ExactAvsBufferSaveGpuPass(device, bank, operation, 0);
      });
      try {
        for (const [index, pass] of passes.entries()) {
          // Each step starts from its own frame, as the classic steps above do.
          device.queue.writeBuffer(a, 0, frames[index]! as Uint32Array<ArrayBuffer>);
          const step = device.createCommandEncoder();
          pass.encode({ device, encoder: step, width, height, source: a, target: b });
          if (index === passes.length - 1) step.copyBufferToBuffer(b, 0, read, 0, bytes);
          device.queue.submit([step.finish()]);
        }
        await read.mapAsync(GPUMapMode.READ);
        const actual = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
        for (let i = 0; i < actual.length; i++) if ((actual[i]! & 0xffffff) !== (expected[i]! & 0xffffff)) throw new Error(`blend ${blend} amount ${amount}, pixel ${i}: 0x${actual[i]!.toString(16)} != 0x${expected[i]!.toString(16)}`);
        if (errors.length) throw new Error(errors.join('\n'));
        cases++; pixels += actual.length;
      } finally { for (const pass of passes) (pass as { destroy?(): void }).destroy?.(); bank.destroy(); }
    }
    await device.queue.onSubmittedWorkDone();
  } finally { a.destroy(); b.destroy(); read.destroy(); graph.destroy(); }
  if (errors.length) throw new Error(errors.join('\n'));
  return { pass: true, frames: cases, pixels, errors };
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value); document.documentElement.dataset.done = 'true'; }
