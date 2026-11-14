// Hardware parity for Texer and Texer II: the resident GPU passes against the
// classic handlers, pixel for pixel, end to end on the real GPU. Texer: the
// row scan, the stamp list, the indirect scatter and the composite, from a
// few dots to a dense frame. Texer II: the classic preinit call and frames
// with beats, every line blend, scaled and unscaled sprites, flips and wraps.
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { PackedAvsGpuFrameGraph } from '../src/avs/gpu-frame-graph.ts';
import type { AvsBitmap } from '../src/avs/effects/bitmap-assets.ts';
import {
  AVS_TEXER_APE_ID, AVS_TEXER_II_APE_ID, AvsTexer2State, decodeAvsTexer2Config, decodeAvsTexerConfig, registerAvsTexerEffects, resolveAvsTexer2Bitmap,
} from '../src/avs/effects/texer.ts';
import { RemasteredTexer2GpuPass, RemasteredTexerGpuPass } from '../src/avs/remastered-texer.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const errors: string[] = [];
void run().then(finish, error => finish({ pass: false, error: String(error?.stack ?? error), errors }));
let seed = 0x2468ace1;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed; };
const audioFrame = (beat: boolean, silent = false): AvsAudioFrame => {
  const band = () => silent ? new Uint8Array(576) : Uint8Array.from({ length: 576 }, () => random() >>> 24);
  return { waveform: [band(), band()], spectrum: [band(), band()], beat, beatLevel: beat ? 1 : 0 };
};
function noiseBitmap(width: number, height: number): AvsBitmap {
  return { width, height, pixels: Uint32Array.from({ length: width * height }, () => (random() >>> 28) < 4 ? 0 : random() >>> 8) };
}
function ape(apeId: string, payload: Uint8Array, path: string): AvsComponent { return { effectId: 16384, apeId, payload, path, fileOffset: 0, children: [], list: null, listCode: null }; }
function texerPayload(addToInput: boolean, colorize: boolean, particles: number): Uint8Array {
  const payload = new Uint8Array(288), view = new DataView(payload.buffer);
  payload.set(new TextEncoder().encode('test.bmp'), 16);
  view.setInt32(276, (addToInput ? 2 : 1) | (colorize ? 8 : 4), true); view.setInt32(280, particles, true);
  return payload;
}
function texer2Payload(version: number, image: string, resize: boolean, wrap: boolean, colorize: boolean, scripts: readonly [string, string, string, string]): Uint8Array {
  const encoded = scripts.map(script => new TextEncoder().encode(script + '\0'));
  const payload = new Uint8Array(280 + encoded.reduce((sum, bytes) => sum + 4 + bytes.length, 0)), view = new DataView(payload.buffer);
  view.setInt32(0, version, true); payload.set(new TextEncoder().encode(image), 4);
  view.setInt32(264, resize ? 1 : 0, true); view.setInt32(268, wrap ? 1 : 0, true); view.setInt32(272, colorize ? 1 : 0, true);
  let offset = 280;
  for (const bytes of encoded) { view.setUint32(offset, bytes.length, true); payload.set(bytes, offset + 4); offset += 4 + bytes.length; }
  return payload;
}
const SCRIPTS: ReadonlyArray<readonly [string, string, string, string]> = [
  ['n=300;', '', '', 'x=rand(200)/100-1; y=rand(200)/100-1'],
  ['n=60', 't=t+0.1', 'n=n+11', 'x=i*2-1; y=sin(i*6+t)*0.8; sizex=0.5+i*2; sizey=1.5-i; red=i; green=1-i; blue=0.5'],
  ['n=24', 't=t+0.3', '', 'x=cos(i*7+t)*1.1; y=sin(i*5)*1.1; sizex=-1-i; sizey=if(above(i,0.5),-0.7,2); red=sin(t)+0.5; blue=2'],
  ['n=5', '', '', 'x=i*3-1.5; y=v; sizex=9; sizey=7; green=0.4'],
];
async function run(): Promise<unknown> {
  const sizes: ReadonlyArray<readonly [number, number]> = [[31, 19], [320, 180], [1920, 1080]];
  let texerFrames = 0, texer2Frames = 0, pixels = 0;
  for (const [width, height] of sizes) {
    const graph = await PackedAvsGpuFrameGraph.create({ canvas: new OffscreenCanvas(width, height), width, height, lane: '120',
      onUncapturedError: error => errors.push(error), onDeviceLost: error => errors.push(error) });
    if (!graph) throw new Error('WebGPU unavailable');
    let device!: GPUDevice;
    graph.compileExternalPass(d => { device = d; return { capability: graph.capability, encode() {} }; });
    const bytes = width * height * 4, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const a = device.createBuffer({ size: bytes, usage }), b = device.createBuffer({ size: bytes, usage });
    const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const draw = async (source: Uint32Array, encode: (encoder: GPUCommandEncoder) => void): Promise<Uint32Array> => {
      device.queue.writeBuffer(a, 0, source as Uint32Array<ArrayBuffer>);
      const encoder = device.createCommandEncoder(); encode(encoder);
      encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
      device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
      const actual = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
      if (errors.length) throw new Error(errors.join('\n'));
      return actual;
    };
    const same = (actual: Uint32Array, expected: Uint32Array, label: string): void => {
      for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) throw new Error(`${label}, pixel ${i} (${i % width},${Math.trunc(i / width)}): 0x${actual[i]!.toString(16)} != 0x${expected[i]!.toString(16)}`);
      pixels += actual.length;
    };
    const full = width === 1920;
    try {
      // Texer.
      const texerCases: Array<readonly [number, number, boolean, boolean, number]> = full
        ? [[10, 10, false, true, 209], [150, 150, false, true, 250], [21, 21, true, false, 100000]]
        : [[2, 2, false, false, 1], [10, 10, false, true, 209], [21, 21, true, true, 0], [40, 3, true, false, 100], [150, 150, false, true, 250], [5, 4, true, true, 1000000]];
      for (const [bw, bh, addToInput, colorize, particles] of texerCases) {
        const bitmap = noiseBitmap(bw, bh), component = ape(AVS_TEXER_APE_ID, texerPayload(addToInput, colorize, particles), 'texer');
        const classic = registerAvsTexerEffects(new AvsEffectRegistry(), { bitmapResolver: () => bitmap }).handler(component)!;
        const pass = new RemasteredTexerGpuPass(device, decodeAvsTexerConfig(component.payload), bitmap, width, height);
        try {
          // 150x150 stamps on a dense full-HD frame would take the classic loop minutes; that pair keeps to sparse frames.
          const densities = full && bw === 150 ? [20000, 5000] : full ? [20000, 300, 3] : [400, 60, 9, 3, 1];
          for (const [frame, density] of densities.entries()) {
            const source = Uint32Array.from({ length: width * height }, () => random() % density === 0 ? (frame % 2 ? random() : random() >>> 8) : (frame % 2 ? (random() & 0xff000000) >>> 0 : 0));
            const input = new AvsFramebuffer(width, height, source.slice()), output = new AvsFramebuffer(width, height);
            classic({ component, input, output, audio: audioFrame(false), beat: false, preinit: false, line: { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 }, buffers: new AvsBufferBank() } as AvsEffectContext);
            same(await draw(source, encoder => pass.encode({ device, encoder, width, height, source: a, target: b })), output.pixels, `Texer ${bw}x${bh} add ${addToInput} colorize ${colorize} particles ${particles} ${width}x${height} frame ${frame}`);
            texerFrames++;
          }
        } finally { pass.destroy(); }
      }
      // Texer II.
      let variant = 0;
      for (const scripts of SCRIPTS) for (const resize of [false, true]) for (const wrap of [false, true]) {
        variant++;
        if (full && variant % 4 !== 1) continue;
        const version = variant % 2, colorize = variant % 3 !== 0, blendMode = variant % 11, alpha = [0, 77, 128, 255][variant % 4]!;
        const bitmap = variant % 3 === 0 ? null : noiseBitmap(variant % 3 === 1 ? 15 : 37, variant % 3 === 1 ? 15 : 9);
        const options = { bitmapResolver: () => bitmap };
        const component = ape(AVS_TEXER_II_APE_ID, texer2Payload(version, bitmap ? 'test.bmp' : '', resize, wrap, colorize, scripts), `texer2.${variant}`);
        const classic = registerAvsTexerEffects(new AvsEffectRegistry(), options).handler(component)!;
        const config = decodeAvsTexer2Config(component.payload);
        const pass = new RemasteredTexer2GpuPass(device, config, new AvsTexer2State(config, new AvsEelGlobalState(), component.path), resolveAvsTexer2Bitmap(config.image, options), width, height);
        try {
          for (let frame = -1; frame < (full ? 3 : 8); frame++) {
            const preinit = frame < 0, beat = !preinit && frame % 3 === 1, audio = audioFrame(beat, preinit);
            const line = preinit ? { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 } : { blendMode, adjustableAlpha: alpha, lineWidth: 1 };
            const source = Uint32Array.from({ length: width * height }, () => frame % 2 ? random() : random() >>> 8);
            const input = new AvsFramebuffer(width, height, source.slice());
            classic({ component, input, output: new AvsFramebuffer(width, height), audio, beat, preinit, line, buffers: new AvsBufferBank() } as AvsEffectContext);
            pass.update(audio, line, preinit);
            same(await draw(source, encoder => pass.encode({ device, encoder, width, height, source: a, target: b })), input.pixels, `Texer II ${component.path} [${scripts[3]}] resize ${resize} wrap ${wrap} blend ${blendMode} ${width}x${height} frame ${frame}`);
            texer2Frames++;
          }
        } finally { pass.destroy(); }
      }
      await device.queue.onSubmittedWorkDone();
    } finally { a.destroy(); b.destroy(); read.destroy(); graph.destroy(); }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return { pass: true, frames: texerFrames + texer2Frames, texerFrames, texer2Frames, pixels, errors };
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value); document.documentElement.dataset.done = 'true'; }
