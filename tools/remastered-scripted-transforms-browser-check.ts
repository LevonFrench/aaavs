// Hardware parity for Dynamic Color Modifier (45), Dynamic Shift (42) and
// Dynamic Distance Modifier (35): the resident GPU passes against the classic
// handlers, pixel for pixel, end to end on the real GPU, with feedback, beats,
// audio the scripts read, and three frame sizes.
import type { AvsEffectContext } from '../src/avs/executor.ts';
import { AvsEffectRegistry } from '../src/avs/executor.ts';
import { AvsEelGlobalState } from '../src/avs/eel/vm.ts';
import { AvsBufferBank, AvsFramebuffer } from '../src/avs/framebuffer.ts';
import { PackedAvsGpuFrameGraph, type PackedAvsGpuPass } from '../src/avs/gpu-frame-graph.ts';
import {
  AvsDynamicColorModifierState, AvsDynamicDistanceModifierState, AvsDynamicShiftState,
  decodeAvsDynamicColorModifier, decodeAvsDynamicDistanceModifier, decodeAvsDynamicShift, registerAvsScriptedTransforms,
} from '../src/avs/effects/scripted-transforms.ts';
import { RemasteredDynamicColorModifierGpuPass, RemasteredDynamicDistanceModifierGpuPass, RemasteredDynamicShiftGpuPass } from '../src/avs/remastered-scripted-transforms.ts';
import type { AvsAudioFrame, AvsComponent } from '../src/avs/types.ts';

const errors: string[] = [];
void run().then(finish, error => finish({ pass: false, error: String(error?.stack ?? error), errors }));
/** A version-1 scripted payload: the scripts, each with its length, then the flag words. */
function scripted(effectId: number, scripts: readonly string[], flags: readonly number[], path: string): AvsComponent {
  const encoded = scripts.map(script => new TextEncoder().encode(script + '\0'));
  const payload = new Uint8Array(1 + encoded.reduce((sum, bytes) => sum + 4 + bytes.length, 0) + flags.length * 4), view = new DataView(payload.buffer);
  payload[0] = 1; let offset = 1;
  for (const bytes of encoded) { view.setInt32(offset, bytes.length, true); payload.set(bytes, offset + 4); offset += 4 + bytes.length; }
  for (const flag of flags) { view.setInt32(offset, flag, true); offset += 4; }
  return { effectId, apeId: null, payload, path, fileOffset: 0, children: [], list: null, listCode: null };
}
type Updatable = PackedAvsGpuPass & { update(audio: AvsAudioFrame): void; destroy(): void };
async function run(): Promise<unknown> {
  const sizes: ReadonlyArray<readonly [number, number, number]> = [[31, 19, 14], [320, 180, 10], [1920, 1080, 3]];
  const line = { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 };
  const fixtures: AvsComponent[] = [];
  for (const blend of [0, 1]) for (const subpixel of [0, 1]) {
    // Dynamic Shift: init, frame, beat.
    fixtures.push(scripted(42, ['d=0;', 'x=sin(d)*1.4; y=1.4*cos(d); d=d+0.01;', 'd=d+2'], [blend, subpixel], `s.orbit.${blend}.${subpixel}`));
    fixtures.push(scripted(42, ['t=0', 'x=w*sin(t)*0.8; y=h*cos(t*1.3)*0.8; alpha=0.5+0.7*sin(t*2); t=t+0.4', 't=t+1'], [blend, subpixel], `s.wide.${blend}.${subpixel}`));
    fixtures.push(scripted(42, ['', 'x=getosc(0.2,0.1,0)*9; y=getspec(0.1,0.1,1)*7; alpha=0.3', 'x=rand(40)-20; alpha=-1'], [blend, subpixel], `s.audio.${blend}.${subpixel}`));
    // Dynamic Distance Modifier: point, frame, beat, init.
    fixtures.push(scripted(35, ['d=-t-log(d)-01/acos(r);', 't = t*0.7; b =b *0.1', 't = +.1+cos(b); b=rand(5)/20+b*cos(d)', 't = 1; b = 2;'], [blend, subpixel], `d.bass.${blend}.${subpixel}`));
    fixtures.push(scripted(35, ['d=d*(1+sin(d*dt1)*ds1-sin(d*dt2)*ds2+db)', '', 'dt1=rand(30)+10;ds1=rand(20)/100-0.1; dt2=rand(30)+10;ds2=rand(20)/100-0.1; db=rand(30)/100-0.15', 'u=1;t=0'], [blend, subpixel], `d.tribute.${blend}.${subpixel}`));
    fixtures.push(scripted(35, ['d=atan(d)*1-b', '', '', 'u=1;t=0'], [blend, subpixel], `d.stars.${blend}.${subpixel}`));
    fixtures.push(scripted(35, ['d=sin(d*10+t)*2-1', 't=t+0.3', '', ''], [blend, subpixel], `d.fold.${blend}.${subpixel}`));
    fixtures.push(scripted(35, ['d=-d*50000000', '', '', ''], [blend, subpixel], `d.wrap.${blend}.${subpixel}`));
  }
  // Dynamic Color Modifier: level, frame, beat, init; recompute.
  for (const recompute of [0, 1]) {
    fixtures.push(scripted(45, ['red=(min(1,red*2)-red)*2; red=(min(1,red*2)-red)*2; green=red; blue=red;', '', '', ''], [recompute], `c.fold.${recompute}`));
    fixtures.push(scripted(45, ['red=sin(red*t)*1.2; green=1-green; blue=blue*2-0.3', 't=t+0.1', 't=t+1', 't=1'], [recompute], `c.time.${recompute}`));
    fixtures.push(scripted(45, ['red=getosc(red,0.1,0)+0.5; green=green*(1-beat)+0.2; blue=rand(100)/100', '', '', ''], [recompute], `c.audio.${recompute}`));
  }
  let frames = 0, pixels = 0, leftAlone = 0;
  let random = 0x1234567;
  const next = () => { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return random; };
  const audioFrame = (beat: boolean): AvsAudioFrame => {
    const band = () => Uint8Array.from({ length: 576 }, () => next() >>> 24);
    return { waveform: [band(), band()], spectrum: [band(), band()], beat, beatLevel: beat ? 1 : 0 };
  };
  for (const [width, height, count] of sizes) {
    const graph = await PackedAvsGpuFrameGraph.create({ canvas: new OffscreenCanvas(width, height), width, height, lane: '120',
      onUncapturedError: error => errors.push(error), onDeviceLost: error => errors.push(error) });
    if (!graph) throw new Error('WebGPU unavailable');
    let device!: GPUDevice;
    graph.compileExternalPass(d => { device = d; return { capability: graph.capability, encode() {} }; });
    try {
      for (const [index, component] of fixtures.entries()) {
        if (width === 1920 && index % 3 !== 0) continue;
        const classic = registerAvsScriptedTransforms(new AvsEffectRegistry()).handler(component)!;
        const global = new AvsEelGlobalState();
        let pass: Updatable;
        if (component.effectId === 42) { const config = decodeAvsDynamicShift(component.payload); pass = new RemasteredDynamicShiftGpuPass(device, config, new AvsDynamicShiftState(config, global, component.path), width, height); }
        else if (component.effectId === 35) { const config = decodeAvsDynamicDistanceModifier(component.payload); pass = new RemasteredDynamicDistanceModifierGpuPass(device, config, new AvsDynamicDistanceModifierState(config, global, component.path), width, height); }
        else { const config = decodeAvsDynamicColorModifier(component.payload); pass = new RemasteredDynamicColorModifierGpuPass(device, config, new AvsDynamicColorModifierState(config, global, component.path), width, height); }
        const bytes = width * height * 4, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
        const a = device.createBuffer({ size: bytes, usage }), b = device.createBuffer({ size: bytes, usage });
        const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        // Whole-pixel paths pass the unused top byte through, so half the fixtures carry one.
        const mask = index % 2 === 0 ? 0xffffffff : 0xffffff;
        let current = new Uint32Array(width * height);
        for (let i = 0; i < current.length; i++) current[i] = (next() & mask) >>> 0;
        try {
          classic({ component, input: new AvsFramebuffer(width, height), output: new AvsFramebuffer(width, height), audio: audioFrame(false), beat: false, preinit: true, line, buffers: new AvsBufferBank() } as AvsEffectContext);
          for (let frame = 0; frame < count; frame++) {
            const beat = frame % 3 === 1, audio = audioFrame(beat);
            const input = new AvsFramebuffer(width, height, current.slice()), output = new AvsFramebuffer(width, height);
            const result = classic({ component, input, output, audio, beat, preinit: false, line, buffers: new AvsBufferBank() } as AvsEffectContext);
            const swapped = Boolean(result && (result as { swap?: boolean }).swap);
            if (component.effectId === 42 && !swapped) leftAlone++;
            const expected = swapped ? output.pixels : input.pixels;
            device.queue.writeBuffer(a, 0, current);
            pass.update(audio);
            const encoder = device.createCommandEncoder();
            pass.encode({ device, encoder, width, height, source: a, target: b });
            encoder.copyBufferToBuffer(b, 0, read, 0, bytes);
            device.queue.submit([encoder.finish()]); await read.mapAsync(GPUMapMode.READ);
            const actual = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
            for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) throw new Error(`${component.path} ${width}x${height} frame ${frame}, pixel ${i}: 0x${actual[i]!.toString(16)} != 0x${expected[i]!.toString(16)}`);
            if (errors.length) throw new Error(errors.join('\n'));
            current = actual;
            if (frame % 4 === 3) for (let i = 0; i < current.length; i += 7) current[i] = (current[i]! ^ 0x3c5a17) >>> 0;
            frames++; pixels += actual.length;
          }
        } finally { pass.destroy(); a.destroy(); b.destroy(); read.destroy(); }
      }
      await device.queue.onSubmittedWorkDone();
    } finally { graph.destroy(); }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return { pass: true, frames, pixels, leftAlone, components: fixtures.length, errors };
}
function finish(value: unknown): void { document.querySelector('pre')!.textContent = JSON.stringify(value); document.documentElement.dataset.done = 'true'; }
