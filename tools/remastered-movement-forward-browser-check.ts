// Hardware parity for forward (source-mapped) and beat-toggled Movement: the
// resident GPU pass against the classic Movement handler, pixel for pixel,
// end to end on the real GPU, with feedback, beats that flip the direction,
// built-in and custom tables, and three frame sizes.
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { PackedAvsGpuFrameGraph } from '../src/avs/gpu-frame-graph.ts';
import { buildExactAvsMovementGpuMap, buildStaticAvsMovementGpuMap, decodeAvsMovement, registerAvsMovement } from '../src/avs/effects/movement.ts';
import { RemasteredMovementForwardGpuPass, RemasteredMovementModeState } from '../src/avs/remastered-movement-forward.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const errors: string[] = [];
void run().then(finish, error => finish({ pass: false, error: String(error?.stack ?? error), errors }));
/** Custom Movement payload: effect 32767, version byte 1, length-prefixed script, then blend, sourceMapped, rectangular, subpixel, wrap. */
function custom(path: string, script: string, blend: number, sourceMapped: number, subpixel: number, wrap: number): AvsComponent {
  const text = new TextEncoder().encode(script + '\0');
  const payload = new Uint8Array(4 + 1 + 4 + text.length + 20), view = new DataView(payload.buffer);
  view.setInt32(0, 32767, true); payload[4] = 1; view.setInt32(5, text.length, true); payload.set(text, 9);
  const tail = 9 + text.length;
  [blend, sourceMapped, 0, subpixel, wrap].forEach((value, index) => view.setInt32(tail + index * 4, value, true));
  return { effectId: 15, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null };
}
function builtin(path: string, effect: number, blend: number, sourceMapped: number, subpixel: number): AvsComponent {
  const payload = new Uint8Array(Int32Array.of(effect, blend, sourceMapped, 0, subpixel, 0).buffer);
  return { effectId: 15, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null };
}
async function run(): Promise<unknown> {
  const sizes: ReadonlyArray<readonly [number, number, number]> = [[31, 19, 12], [320, 180, 10], [1920, 1080, 3]];
  const blank = new Uint8Array(576), line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
  const fixtures: AvsComponent[] = [];
  for (const sourceMapped of [1, 2, 3]) for (const blend of [0, 1]) {
    fixtures.push(custom(`c.shift.${sourceMapped}.${blend}`, 'x=x-0.01;y=y+0.005', blend, sourceMapped, 1, 0));
    fixtures.push(custom(`c.root.${sourceMapped}.${blend}`, 'd=sqrt(d/6)', blend, sourceMapped, 0, 0));
    fixtures.push(custom(`c.fold.${sourceMapped}.${blend}`, 'x=-x*.7; y=y*4.6', blend, sourceMapped, 1, 1));
    for (const effect of [3, 12, 17]) fixtures.push(builtin(`b.${effect}.${sourceMapped}.${blend}`, effect, blend, sourceMapped, 1));
  }
  let frames = 0, pixels = 0, forwardFrames = 0, inverseFrames = 0;
  for (const [width, height, count] of sizes) {
    const graph = await PackedAvsGpuFrameGraph.create({ canvas: new OffscreenCanvas(width, height), width, height, lane: '120',
      onUncapturedError: error => errors.push(error), onDeviceLost: error => errors.push(error) });
    if (!graph) throw new Error('WebGPU unavailable');
    let device!: GPUDevice;
    graph.compileExternalPass(d => { device = d; return { capability: graph.capability, encode() {} }; });
    try {
      for (const [index, component] of fixtures.entries()) {
        if (width === 1920 && index % 4 !== 0) continue;
        const config = decodeAvsMovement(component.payload), inverseConfig = { ...config, sourceMapped: 0 };
        const classic = registerAvsMovement(new AvsEffectRegistry()).handler(component)!;
        const isCustom = config.effect === 32767;
        const map = isCustom ? buildExactAvsMovementGpuMap(inverseConfig, width, height, new AvsEelGlobalState(), component.path) : buildStaticAvsMovementGpuMap(inverseConfig, width, height);
        if (!map) throw new Error(`${component.path}: no table`);
        const inverse = isCustom ? graph.compileExactMovementMap(inverseConfig, map) : graph.compileExactMovement(inverseConfig);
        const mode = new RemasteredMovementModeState(config.sourceMapped), probe = new RemasteredMovementModeState(config.sourceMapped);
        const pass = new RemasteredMovementForwardGpuPass(device, width, height, map.packedCoordinates, config.blend, inverse, mode);
        const bytes = width * height * 4, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
        const a = device.createBuffer({ size: bytes, usage }), b = device.createBuffer({ size: bytes, usage });
        const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        let current = new Uint32Array(width * height);
        let random = (index + 1) * 7654321 + width;
        for (let i = 0; i < current.length; i++) { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; current[i] = random & 0xffffff; }
        try {
          // The classic handler builds its table on a preinit call, without drawing or toggling.
          const blankFrame: AvsAudioFrame = { waveform: [blank, blank], spectrum: [blank, blank], beat: false, beatLevel: 0 };
          classic({ component, input: new AvsFramebuffer(width, height), output: new AvsFramebuffer(width, height), audio: blankFrame, beat: false, preinit: true, line, buffers: new AvsBufferBank() } as AvsEffectContext);
          for (let frame = 0; frame < count; frame++) {
            const beat = frame % 3 === 1;
            const audio: AvsAudioFrame = { ...blankFrame, beat };
            const input = new AvsFramebuffer(width, height, current.slice()), output = new AvsFramebuffer(width, height);
            const result = classic({ component, input, output, audio, beat, preinit: false, line, buffers: new AvsBufferBank() } as AvsEffectContext);
            const expected = result && (result as { swap?: boolean }).swap ? output.pixels : input.pixels;
            device.queue.writeBuffer(a, 0, current);
            pass.update(beat);
            if (probe.next(beat)) forwardFrames++; else inverseFrames++;
            const encoder = device.createCommandEncoder();
            pass.encode({ device, encoder, width, height, source: a, target: b });
            encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
            device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
            for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) throw new Error(`${component.path} ${width}x${height} frame ${frame}, pixel ${i}: 0x${actual[i]!.toString(16)} != 0x${expected[i]!.toString(16)}`);
            if (errors.length) throw new Error(errors.join('\n'));
            current = actual;
            if (frame % 4 === 3) for (let i = 0; i < current.length; i += 7) current[i] = (current[i]! ^ 0x3c5a17) & 0xffffff;
            frames++; pixels += actual.length;
          }
        } finally { pass.destroy(); a.destroy(); b.destroy(); read.destroy(); }
      }
      await device.queue.onSubmittedWorkDone();
    } finally { graph.destroy(); }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return { pass: true, frames, pixels, forwardFrames, inverseFrames, components: fixtures.length, errors };
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value); document.documentElement.dataset.done = 'true'; }
