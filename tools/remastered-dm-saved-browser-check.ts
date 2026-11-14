// Hardware parity for Dynamic Movement from a saved global buffer and for
// no-move mode, on both lanes (grid and exact map): each WGSL variant against
// the CPU mirror in tools/remastered-dm-cpu-mirror.ts, pixel for pixel, on the
// real GPU. The mirror is checked against classic by
// tools/remastered-dm-saved-buffer-check.ts.
import { AvsEelGlobalState, type AvsAudioFrame } from '../src/avs/index.ts';
import type { AvsDynamicMovementConfig } from '../src/avs/effects/dynamic-movement.ts';
import { AvsDynamicMovementGpuMapGenerator, EnhancedDynamicMovementGpuPass, type AvsDynamicMovementSavedSource } from '../src/avs/effects/dynamic-movement-gpu.ts';
import {
  AVS_DM_GRID_NODE_WORDS, buildAvsDynamicMovementGridAxes, buildAvsDynamicMovementGridMapCpu,
  GridDynamicMovementGpuPass, packAvsDynamicMovementGridNodes,
} from '../src/avs/effects/dynamic-movement-grid-gpu.ts';
import { emulateDynamicMovementSampler } from './remastered-dm-cpu-mirror.ts';

const pre = document.querySelector('pre') ?? document.createElement('pre');
if (!pre.isConnected) (document.body ?? document.documentElement).prepend(pre);

// Every frame script counts in reg20, so a frame that must be skipped (saved buffer absent) shows if the VM ran.
const scripts: ReadonlyArray<{ name: string; rectangular: boolean; point: string; frame: string; unrepresentable?: boolean }> = [
  { name: 'random jitter and alpha', rectangular: true, frame: 'reg20=reg20+1;', point: 'x=x+(rand(2000)-1000)*0.0007;y=y+(rand(2000)-1000)*0.0007;alpha=rand(101)/100;' },
  { name: 'animated polar swirl', rectangular: false, frame: 'reg20=reg20+1;t=t+0.37;', point: 'r=r+sin(d*7+t)*0.6;d=d*(0.6+0.5*cos(t));alpha=0.2+0.6*d;' },
  { name: 'whole-pixel scroll (every pixel on a boundary)', rectangular: true, frame: 'reg20=reg20+1;t=t+1;', point: 'x=x+t*2/w;y=y-t*4/h;alpha=0.5;' },
  { name: 'alpha ramp over the frame', rectangular: true, frame: 'reg20=reg20+1;t=t+0.21;', point: 'alpha=sqr(x+sin(t))*1.9+sqr(y)*1.9;' },
  { name: 'unrepresentable coordinates', rectangular: true, frame: 'reg20=reg20+1;', point: 'x=x*900000000;alpha=0.4;', unrepresentable: true },
];
interface Case { lane: 'grid' | 'exact'; script: number; bilinear: boolean; blend: boolean; wrap: boolean; saved: boolean; noMove: boolean; grid: readonly [number, number]; size: readonly [number, number]; frames: number }
const cases: Case[] = [];
for (const size of [[31, 19], [243, 137]] as const) for (let script = 0; script < scripts.length; script++) for (const saved of [true, false]) for (const noMove of [false, true]) {
  if (!saved && !noMove) continue; // current-source move mode is the grid-dm suite
  for (const blend of [false, true]) for (const wrap of noMove ? [false] : [false, true]) {
    cases.push({ lane: 'grid', script, bilinear: true, blend, wrap, saved, noMove, grid: [7, 5], size, frames: 4 });
    cases.push({ lane: 'exact', script, bilinear: true, blend, wrap, saved, noMove, grid: [7, 5], size, frames: 4 });
    if (!noMove) for (const lane of ['exact', 'grid'] as const) cases.push({ lane, script, bilinear: false, blend, wrap, saved, noMove, grid: [7, 5], size, frames: 4 });
  }
}
// No-move ignores the bilinear flag; the grid lane must accept it switched off.
cases.push({ lane: 'grid', script: 3, bilinear: false, blend: false, wrap: false, saved: true, noMove: true, grid: [20, 20], size: [320, 180], frames: 3 });
for (const lane of ['grid', 'exact'] as const) {
  cases.push({ lane, script: 1, bilinear: true, blend: true, wrap: true, saved: true, noMove: false, grid: [30, 30], size: [1920, 1080], frames: 3 });
  cases.push({ lane, script: 3, bilinear: true, blend: false, wrap: false, saved: true, noMove: true, grid: [20, 20], size: [1920, 1080], frames: 3 });
  cases.push({ lane, script: 3, bilinear: true, blend: false, wrap: true, saved: false, noMove: true, grid: [16, 16], size: [1920, 1080], frames: 2 });
}
cases.push({ lane: 'grid', script: 2, bilinear: true, blend: true, wrap: true, saved: true, noMove: false, grid: [16, 16], size: [1920, 1080], frames: 3 });
cases.push({ lane: 'grid', script: 1, bilinear: true, blend: true, wrap: true, saved: true, noMove: false, grid: [255, 255], size: [4096, 1023], frames: 2 });
cases.push({ lane: 'grid', script: 3, bilinear: true, blend: true, wrap: false, saved: true, noMove: true, grid: [255, 255], size: [4096, 1023], frames: 2 });

function audioFrame(frame: number): AvsAudioFrame {
  const wave = new Uint8Array(576), spectrum = new Uint8Array(576);
  for (let i = 0; i < 576; i++) { wave[i] = Math.trunc(Math.sin(i * 0.079 + frame * 0.11) * 110) & 255; spectrum[i] = Math.trunc((0.5 + 0.5 * Math.sin(i * 0.04 + frame * 0.09)) * 180); }
  return { waveform: [wave, wave], spectrum: [spectrum, spectrum], beat: frame % 2 === 1, beatLevel: 0 };
}
function noise(length: number, seed: number): Uint32Array<ArrayBuffer> {
  const output = new Uint32Array(length); let state = seed | 1;
  for (let i = 0; i < length; i++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; output[i] = state & 0xffffff; }
  return output;
}

async function run(): Promise<unknown> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('WebGPU adapter unavailable');
  const info = adapter.info;
  const adapterIdentity = { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description,
    isFallbackAdapter: (adapter as GPUAdapter & { isFallbackAdapter?: boolean }).isFallbackAdapter === true };
  if (adapterIdentity.isFallbackAdapter || /software|swiftshader|llvmpipe|microsoft basic|\bwarp\b/i.test(`${adapterIdentity.vendor} ${adapterIdentity.device} ${adapterIdentity.description}`)) {
    throw new Error(`Software/fallback adapter rejected: ${JSON.stringify(adapterIdentity)}`);
  }
  const device = await adapter.requestDevice();
  const errors: string[] = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  let frames = 0, pixels = 0, gridFrames = 0, exactMapFrames = 0, skippedFrames = 0, savedFrames = 0, noMoveFrames = 0;
  try {
    for (const [caseIndex, test] of cases.entries()) {
      const script = scripts[test.script]!, [width, height] = test.size;
      const label = `${test.lane} ${script.name} bilinear=${test.bilinear} blend=${test.blend} wrap=${test.wrap} saved=${test.saved} noMove=${test.noMove} grid=${test.grid} ${width}x${height}`;
      const config: AvsDynamicMovementConfig = { point: script.point, frame: script.frame, beat: '', init: '', bilinear: test.bilinear, rectangular: script.rectangular,
        gridWidth: test.grid[0], gridHeight: test.grid[1], blend: test.blend, wrap: test.wrap, buffer: test.saved ? 3 : 0, noMove: test.noMove };
      const global = new AvsEelGlobalState();
      const generator = new AvsDynamicMovementGpuMapGenerator(config, global, 0x53415600 + caseIndex);
      const bytes = width * height * 4, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
      const source = device.createBuffer({ size: bytes, usage }), target = device.createBuffer({ size: bytes, usage }), savedBuffer = device.createBuffer({ size: bytes, usage });
      const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      // The first frame runs before the buffer exists: the pass must copy the frame through and leave the VM alone.
      let exists = false;
      const savedSource: AvsDynamicMovementSavedSource | undefined = test.saved ? { exists: () => exists, resource: () => exists ? savedBuffer : null } : undefined;
      const pass = test.lane === 'grid' ? new GridDynamicMovementGpuPass(device, generator, width, height, savedSource)
        : new EnhancedDynamicMovementGpuPass(device, generator, width, height, savedSource);
      const nodes = new Uint32Array(generator.columns * generator.rows * AVS_DM_GRID_NODE_WORDS);
      const axes = buildAvsDynamicMovementGridAxes(generator.columns, generator.rows, width, height);
      let vmFrames = 0;
      try {
        for (let frame = 0; frame < test.frames; frame++) {
          exists = frame > 0;
          const seed = noise(width * height, 0x9e3779b9 ^ Math.imul(caseIndex + 1, 0x85ebca6b) ^ Math.imul(frame + 1, 0xc2b2ae35));
          const savedPixels = noise(width * height, 0x7f4a7c15 ^ Math.imul(caseIndex + 3, 0x165667b1) ^ Math.imul(frame + 1, 0x27d4eb2f));
          device.queue.writeBuffer(source, 0, seed); device.queue.writeBuffer(savedBuffer, 0, savedPixels);
          const before = test.lane === 'grid' ? (pass as GridDynamicMovementGpuPass).exactMapFrames : 0;
          pass.update(audioFrame(frame));
          let expected: Uint32Array;
          const skipped = test.saved && !exists;
          if (skipped) { expected = seed; skippedFrames++; }
          else {
            vmFrames++;
            let packed: Uint32Array;
            if (test.lane === 'grid') {
              const usedExactMap = (pass as GridDynamicMovementGpuPass).exactMapFrames !== before;
              const representable = packAvsDynamicMovementGridNodes(generator.nodeX, generator.nodeY, generator.nodeAlpha, nodes, test.noMove);
              if (representable === usedExactMap) throw new Error(`${label} frame ${frame}: lane choice disagrees with the CPU (representable ${representable})`);
              if ((Boolean(script.unrepresentable) && !test.noMove) !== usedExactMap) throw new Error(`${label} frame ${frame}: expected ${usedExactMap ? 'the grid' : 'the exact map'}`);
              if (test.noMove && usedExactMap) throw new Error(`${label} frame ${frame}: no-move must be drawn from the grid`);
              packed = representable ? buildAvsDynamicMovementGridMapCpu(nodes, axes, config, generator.columns, generator.rows, width, height)
                : generator.packEvaluatedGrid(width, height).packed;
              if (usedExactMap) exactMapFrames++; else gridFrames++;
            } else { packed = generator.packEvaluatedGrid(width, height).packed; exactMapFrames++; }
            expected = emulateDynamicMovementSampler(seed, test.saved ? savedPixels : null, width, packed, config);
            if (test.saved) savedFrames++;
            if (test.noMove) noMoveFrames++;
          }
          if (global.registers[20] !== vmFrames) throw new Error(`${label} frame ${frame}: the VM ran ${global.registers[20]} frames, expected ${vmFrames}`);
          const encoder = device.createCommandEncoder();
          pass.encode({ device, encoder, width, height, source, target });
          encoder.copyBufferToBuffer(target, 0, read, 0, bytes);
          device.queue.submit([encoder.finish()]);
          await read.mapAsync(GPUMapMode.READ);
          const result = new Uint32Array(read.getMappedRange()).slice(); read.unmap();
          const mismatch = result.findIndex((pixel, index) => pixel !== expected[index]);
          if (mismatch >= 0) {
            const count = result.reduce((total, pixel, index) => total + Number(pixel !== expected[index]), 0);
            throw new Error(`${label} frame ${frame}: ${count} mismatches; pixel ${mismatch}: 0x${result[mismatch]!.toString(16)} != 0x${expected[mismatch]!.toString(16)}`);
          }
          if (errors.length) throw new Error(`${label} frame ${frame}: ${errors.join('; ')}`);
          frames++; pixels += seed.length;
        }
      } finally { pass.destroy(); source.destroy(); target.destroy(); savedBuffer.destroy(); read.destroy(); }
    }
    return { pass: true, adapter: adapterIdentity, cases: cases.length, frames, pixels, gridFrames, exactMapFrames, skippedFrames, savedFrames, noMoveFrames, errors };
  } finally { device.destroy(); }
}
run().then(result => { pre.textContent = JSON.stringify(result); document.documentElement.dataset.done = 'true'; },
  error => { pre.textContent = JSON.stringify({ pass: false, error: String(error) }); document.documentElement.dataset.done = 'true'; });
