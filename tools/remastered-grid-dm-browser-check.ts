// Hardware parity for the grid Dynamic Movement lane: the WGSL integer
// interpolation, the f64 step in integer software floats and the sampling
// against their CPU mirror, pixel for pixel, on the real GPU. Every case runs
// twice: as shipped, and with the f64 step forced at every pixel, so the
// software floats are exercised on whole frames. The CPU mirror itself is
// checked against native doubles, unbounded-integer arithmetic, the exact map
// and classic by tools/remastered-f64-check.ts and tools/remastered-exact-dm-check.ts.
import { AvsEelGlobalState, type AvsAudioFrame } from '../src/avs/index.ts';
import type { AvsDynamicMovementConfig } from '../src/avs/effects/dynamic-movement.ts';
import { AvsDynamicMovementGpuMapGenerator } from '../src/avs/effects/dynamic-movement-gpu.ts';
import {
  AVS_DM_GRID_NODE_WORDS, buildAvsDynamicMovementGridAxes, buildAvsDynamicMovementGridMapCpu,
  GridDynamicMovementGpuPass, packAvsDynamicMovementGridNodes,
} from '../src/avs/effects/dynamic-movement-grid-gpu.ts';
import { emulateDynamicMovementSampler } from './remastered-dm-cpu-mirror.ts';

const pre = document.querySelector('pre') ?? document.createElement('pre');
if (!pre.isConnected) (document.body ?? document.documentElement).prepend(pre);

/** `unrepresentable` frames must take the exact-map fallback. */
const scripts: ReadonlyArray<{ name: string; rectangular: boolean; point: string; frame: string; unrepresentable?: boolean }> = [
  { name: 'random jitter and alpha', rectangular: true, frame: '', point: 'x=x+(rand(2000)-1000)*0.0007;y=y+(rand(2000)-1000)*0.0007;alpha=rand(101)/100;' },
  { name: 'animated polar swirl', rectangular: false, frame: 't=t+0.37;', point: 'r=r+sin(d*7+t)*0.6;d=d*(0.6+0.5*cos(t));alpha=0.2+0.6*d;' },
  { name: 'identity (every pixel on a boundary)', rectangular: true, frame: '', point: '' },
  { name: 'far outside the frame', rectangular: true, frame: 't=t+1;', point: 'x=x*2600+t;y=y*900-300;alpha=0.6;' },
  { name: 'constant alpha 0.6', rectangular: false, frame: '', point: 'd=d*0.93;alpha=0.6;' },
  { name: 'unrepresentable grid uses the exact map', rectangular: true, frame: '', point: 'x=x*900000000;alpha=0.4;', unrepresentable: true },
  { name: 'whole-pixel scroll', rectangular: true, frame: 't=t+1;', point: 'x=x+t*2/w;y=y-t*4/h;alpha=0.5;' },
  { name: 'quarter-pixel scroll', rectangular: true, frame: 't=t+1;', point: 'x=x+t*0.5/w;y=y+t*0.5/h;alpha=0.2;' },
  { name: 'doubling', rectangular: false, frame: '', point: 'd=d*2;alpha=0.7;' },
  { name: 'whole frame on the wrap seam', rectangular: true, frame: '', point: 'x=-1;y=-1;alpha=0.4;' },
  { name: 'tripling with drift', rectangular: true, frame: 't=t+0.2;', point: 'x=x+(x*2-t*.5);y=y+(y*2+t*.5);alpha=-.1+cos(t)*.4;' },
];
interface Case { script: number; bilinear: boolean; blend: boolean; wrap: boolean; grid: readonly [number, number]; size: readonly [number, number]; frames: number; force: boolean }
const cases: Case[] = [];
const both = (test: Omit<Case, 'force'>) => { cases.push({ ...test, force: false }, { ...test, force: true }); };
for (const size of [[31, 19], [243, 137]] as const) for (let script = 0; script < scripts.length; script++)
  for (const bilinear of [true, false]) for (const blend of [false, true]) for (const wrap of [false, true]) for (const grid of [[7, 5], [32, 32]] as const)
    both({ script, bilinear, blend, wrap, grid, size, frames: 3 });
for (let script = 0; script < scripts.length; script++) for (const bilinear of [true, false]) for (const blend of [false, true]) for (const wrap of [false, true])
  both({ script, bilinear, blend, wrap, grid: [16, 16], size: [320, 180], frames: 2 });
both({ script: 0, bilinear: true, blend: false, wrap: false, grid: [1, 1], size: [31, 19], frames: 3 });
both({ script: 10, bilinear: false, blend: true, wrap: true, grid: [1, 1], size: [320, 180], frames: 3 });
both({ script: 1, bilinear: true, blend: true, wrap: true, grid: [255, 255], size: [31, 19], frames: 3 });
both({ script: 0, bilinear: true, blend: true, wrap: true, grid: [20, 20], size: [1920, 1080], frames: 1 });
both({ script: 1, bilinear: true, blend: false, wrap: false, grid: [20, 20], size: [1920, 1080], frames: 1 });
both({ script: 1, bilinear: false, blend: true, wrap: true, grid: [20, 20], size: [1920, 1080], frames: 1 });
both({ script: 1, bilinear: true, blend: true, wrap: true, grid: [255, 255], size: [4096, 1023], frames: 1 });
both({ script: 6, bilinear: true, blend: true, wrap: true, grid: [16, 16], size: [1920, 1080], frames: 2 });
both({ script: 7, bilinear: true, blend: true, wrap: false, grid: [16, 16], size: [1920, 1080], frames: 2 });
both({ script: 8, bilinear: true, blend: false, wrap: true, grid: [16, 16], size: [1920, 1080], frames: 1 });
both({ script: 9, bilinear: true, blend: true, wrap: true, grid: [4, 4], size: [1920, 1080], frames: 1 });
both({ script: 10, bilinear: false, blend: true, wrap: true, grid: [1, 1], size: [1920, 1080], frames: 2 });

function audioFrame(frame: number): AvsAudioFrame {
  const wave = new Uint8Array(576), spectrum = new Uint8Array(576);
  for (let i = 0; i < 576; i++) { wave[i] = Math.trunc(Math.sin(i * 0.079 + frame * 0.11) * 110) & 255; spectrum[i] = Math.trunc((0.5 + 0.5 * Math.sin(i * 0.04 + frame * 0.09)) * 180); }
  return { waveform: [wave, wave], spectrum: [spectrum, spectrum], beat: frame % 2 === 1, beatLevel: 0 };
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
  let frames = 0, pixels = 0, gridFrames = 0, exactMapFrames = 0, forcedFrames = 0, f64Values = 0;
  try {
    for (const [caseIndex, test] of cases.entries()) {
      const script = scripts[test.script]!, [width, height] = test.size;
      const label = `${script.name} bilinear=${test.bilinear} blend=${test.blend} wrap=${test.wrap} grid=${test.grid} ${width}x${height} force=${test.force}`;
      const config: AvsDynamicMovementConfig = { point: script.point, frame: script.frame, beat: '', init: '', bilinear: test.bilinear, rectangular: script.rectangular,
        gridWidth: test.grid[0], gridHeight: test.grid[1], blend: test.blend, wrap: test.wrap, buffer: 0, noMove: false };
      // The forced and unforced runs of one case share a seed, so they see the same grids.
      const generator = new AvsDynamicMovementGpuMapGenerator(config, new AvsEelGlobalState(), 0x47444d00 + (caseIndex >> 1));
      const bytes = width * height * 4;
      const source = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      const target = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const pass = new GridDynamicMovementGpuPass(device, generator, width, height);
      pass.setForceExact(test.force);
      const nodes = new Uint32Array(generator.columns * generator.rows * AVS_DM_GRID_NODE_WORDS);
      const axes = buildAvsDynamicMovementGridAxes(generator.columns, generator.rows, width, height);
      const counters = { exact: 0 };
      try {
        for (let frame = 0; frame < test.frames; frame++) {
          let state = (0x9e3779b9 ^ Math.imul((caseIndex >> 1) + 1, 0x85ebca6b) ^ Math.imul(frame + 1, 0xc2b2ae35)) | 1;
          const seed = new Uint32Array(width * height);
          for (let i = 0; i < seed.length; i++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; seed[i] = state & 0xffffff; }
          device.queue.writeBuffer(source, 0, seed);
          const before = pass.exactMapFrames;
          pass.update(audioFrame(frame)); // advances the generator; its grid is now the one the GPU received
          const usedExactMap = pass.exactMapFrames !== before;
          const representable = packAvsDynamicMovementGridNodes(generator.nodeX, generator.nodeY, generator.nodeAlpha, nodes);
          if (representable === usedExactMap) throw new Error(`${label} frame ${frame}: lane choice disagrees with the CPU (representable ${representable})`);
          if (Boolean(script.unrepresentable) !== usedExactMap) throw new Error(`${label} frame ${frame}: expected ${script.unrepresentable ? 'the exact map' : 'the grid'}`);
          const packed = representable ? buildAvsDynamicMovementGridMapCpu(nodes, axes, config, generator.columns, generator.rows, width, height, undefined, test.force, counters)
            : generator.packEvaluatedGrid(width, height).packed;
          const expected = emulateDynamicMovementSampler(seed, null, width, packed, config);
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
          if (usedExactMap) exactMapFrames++; else { gridFrames++; if (test.force) forcedFrames++; }
        }
        f64Values += counters.exact;
      } finally { pass.destroy(); source.destroy(); target.destroy(); read.destroy(); }
    }
    // Time to build one pass and draw its first frame (shader compilation included), for a variant not used above.
    const firstFrameMs: Record<string, number> = {};
    for (const [name, bilinear, blend, wrap] of [['bilinear blend wrap', true, true, true], ['nearest', false, false, false]] as const) {
      const width = 640, height = 359, bytes = width * height * 4, usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
      const a = device.createBuffer({ size: bytes, usage }), b = device.createBuffer({ size: bytes, usage });
      await device.queue.onSubmittedWorkDone();
      const start = performance.now();
      const pass = new GridDynamicMovementGpuPass(device, new AvsDynamicMovementGpuMapGenerator({ point: 'd=d*0.9;', frame: '', beat: '', init: '', bilinear, rectangular: false,
        gridWidth: 9, gridHeight: 9, blend, wrap, buffer: 0, noMove: false }, new AvsEelGlobalState(), 3), width, height);
      pass.update(audioFrame(0));
      const encoder = device.createCommandEncoder(); pass.encode({ device, encoder, width, height, source: a, target: b }); device.queue.submit([encoder.finish()]);
      await device.queue.onSubmittedWorkDone();
      firstFrameMs[name] = Math.round(performance.now() - start);
      pass.destroy(); a.destroy(); b.destroy();
    }
    // Cost of the f64 step when every pixel takes it, at 1920x1080: frames encoded back to back, then one wait.
    const timing: Record<string, number> = {};
    for (const [name, force, point] of [['generic map, f64 step where needed', false, 'r=r+sin(d*7+t)*0.6;d=d*(0.6+0.5*cos(t));alpha=0.2+0.6*d;'],
      ['identity map, every pixel takes the f64 step', false, ''], ['generic map, f64 step forced', true, 'r=r+sin(d*7+t)*0.6;d=d*(0.6+0.5*cos(t));alpha=0.2+0.6*d;']] as const) {
      const width = 1920, height = 1080, bytes = width * height * 4, count = 60;
      const config: AvsDynamicMovementConfig = { point, frame: 't=t+0.37;', beat: '', init: '', bilinear: true, rectangular: false, gridWidth: 16, gridHeight: 16, blend: true, wrap: true, buffer: 0, noMove: false };
      const generator = new AvsDynamicMovementGpuMapGenerator(config, new AvsEelGlobalState(), 7);
      const pass = new GridDynamicMovementGpuPass(device, generator, width, height);
      pass.setForceExact(force);
      const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
      const a = device.createBuffer({ size: bytes, usage }), b = device.createBuffer({ size: bytes, usage });
      const frame = (index: number) => { pass.update(audioFrame(index)); const encoder = device.createCommandEncoder(); pass.encode({ device, encoder, width, height, source: index & 1 ? b : a, target: index & 1 ? a : b }); device.queue.submit([encoder.finish()]); };
      for (let index = 0; index < 6; index++) frame(index);
      await device.queue.onSubmittedWorkDone();
      const start = performance.now();
      for (let index = 0; index < count; index++) frame(index);
      await device.queue.onSubmittedWorkDone();
      timing[name] = Math.round((performance.now() - start) / count * 100) / 100;
      pass.destroy(); a.destroy(); b.destroy();
      if (errors.length) throw new Error(`timing ${name}: ${errors.join('; ')}`);
    }
    return { pass: true, adapter: adapterIdentity, cases: cases.length, frames, pixels, gridFrames, exactMapFrames, forcedFrames, f64Values, firstFrameMs, msPerFrameAt1920x1080: timing, errors };
  } finally { device.destroy(); }
}
run().then(result => { pre.textContent = JSON.stringify(result); document.documentElement.dataset.done = 'true'; },
  error => { pre.textContent = JSON.stringify({ pass: false, error: String(error) }); document.documentElement.dataset.done = 'true'; });
