// Hardware parity for resident Channel Shift with "randomize on beat": the
// GPU pass against the classic handler, pixel for pixel, end to end on the
// real GPU, over many beats and two frame sizes.
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { PackedAvsGpuFrameGraph } from '../src/avs/gpu-frame-graph.ts';
import { AVS_CHANNEL_SHIFT_APE_ID, AVS_CHANNEL_SHIFT_MODES, registerAvsNamedApeEffects } from '../src/avs/effects/named-apes.ts';
import { RemasteredChannelShiftGpuPass, RemasteredChannelShiftState } from '../src/avs/remastered-channel-shift.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const errors: string[] = [];
void run().then(finish, error => finish({ pass: false, error: String(error?.stack ?? error), errors }));
async function run(): Promise<unknown> {
  const graph = await PackedAvsGpuFrameGraph.create({ canvas: new OffscreenCanvas(64, 36), width: 64, height: 36, lane: '120',
    onUncapturedError: error => errors.push(error), onDeviceLost: error => errors.push(error) });
  if (!graph) throw new Error('WebGPU unavailable');
  let device!: GPUDevice;
  graph.compileExternalPass(d => { device = d; return { capability: graph.capability, encode() {} }; });
  const blank = new Uint8Array(576);
  const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
  let frames = 0, pixels = 0, beats = 0;
  const modesDrawn = new Set<number>();
  try {
    for (const start of [...AVS_CHANNEL_SHIFT_MODES, 1023]) for (const [width, height] of [[31, 19], [320, 180]] as const) {
      const payload = new Uint8Array(8); new DataView(payload.buffer).setInt32(0, start, true); new DataView(payload.buffer).setInt32(4, 1, true);
      const component: AvsComponent = { effectId: 16384, apeId: AVS_CHANNEL_SHIFT_APE_ID, payload, path: `shift-${start}`, fileOffset: 0, children: [], list: null, listCode: null };
      const classic = registerAvsNamedApeEffects(new AvsEffectRegistry()).handler(component)!;
      const state = new RemasteredChannelShiftState(component);
      const pass = new RemasteredChannelShiftGpuPass(graph, state);
      const bytes = width * height * 4, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
      const a = device.createBuffer({ size: bytes, usage }), b = device.createBuffer({ size: bytes, usage });
      const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      try {
        for (let frame = 0; frame < 48; frame++) {
          const beat = frame % 3 === 1;
          const audio: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat, beatLevel: 0 };
          const reference = new AvsFramebuffer(width, height);
          let random = (frame + 1) * 7654321 + start;
          for (let i = 0; i < reference.pixels.length; i++) { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; reference.pixels[i] = random; }
          device.queue.writeBuffer(a, 0, reference.pixels);
          const before = reference.pixels.slice();
          classic({ component, input: reference, output: new AvsFramebuffer(width, height), audio, beat, preinit: false, line, buffers: new AvsBufferBank() });
          pass.update(beat);
          const encoder = device.createCommandEncoder();
          pass.encode({ device, encoder, width, height, source: a, target: b });
          encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
          device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
          const actual = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
          for (let i = 0; i < actual.length; i++) if (actual[i] !== reference.pixels[i]) throw new Error(`start ${start} ${width}x${height} frame ${frame}, pixel ${i}: 0x${actual[i]!.toString(16)} != 0x${reference.pixels[i]!.toString(16)} (source 0x${before[i]!.toString(16)})`);
          if (errors.length) throw new Error(errors.join('\n'));
          // Which order was drawn, read off a pixel with three distinct channels.
          const probe = before.findIndex(pixel => new Set([pixel & 255, (pixel >>> 8) & 255, (pixel >>> 16) & 255]).size === 3);
          modesDrawn.add((actual[probe]! & 0xffffff) === (before[probe]! & 0xffffff) ? 0 : [16, 8, 0].map(shift => [16, 8, 0].findIndex(from => ((before[probe]! >>> from) & 255) === ((actual[probe]! >>> shift) & 255))).reduce((key, index) => key * 3 + index, 1));
          frames++; pixels += actual.length; if (beat) beats++;
        }
      } finally { pass.destroy(); a.destroy(); b.destroy(); read.destroy(); }
    }
    await device.queue.onSubmittedWorkDone();
    if (errors.length) throw new Error(errors.join('\n'));
    return { pass: true, frames, pixels, beats, channelOrdersDrawn: modesDrawn.size, errors };
  } finally { graph.destroy(); }
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value); document.documentElement.dataset.done = 'true'; }
