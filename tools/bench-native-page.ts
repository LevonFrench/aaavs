// Phase 0 native-engine benchmark. Loading this module never probes or uses a GPU.
// The command runner owns browser launch permission and calls runNative explicitly.
// This exercises the actual native renderer and the Studio's present shader, with
// synthetic fixed-step audio; it omits Studio UI, director, graph driving, projector,
// real audio analysis and the flash-limited Canvas2D presentation copy.
import { initGpu, createSampler, createFullscreenPipeline, type Gpu } from '../src/gpu.ts';
import { AudioGpu } from '../src/audiogpu.ts';
import { LayerStack } from '../src/layers.ts';
import { Renderer } from '../src/renderer.ts';
import { GpuTimer } from '../src/gputimer.ts';
import { SyntheticAudio } from '../src/testkit.ts';
import { SOURCE_PASSES } from '../src/sources/index.ts';
import { OPERATOR_PASSES } from '../src/ops/index.ts';
import {
  cathodeOrbit, cathedralDrive, paperAttractor, foldEngine, temporalArray,
} from '../src/presets/visual-v2.ts';
import type { Preset } from '../src/contracts.ts';
import presentWGSL from '../src/shaders/present.wgsl';

const PRESETS: readonly Preset[] = [
  cathodeOrbit, cathedralDrive, paperAttractor, foldEngine, temporalArray,
];
const OMISSIONS = [
  'Studio UI, editor, director and transitions',
  'Node Studio graph evaluation and live input',
  'real AudioContext, analyser, worklet and song map',
  'projector/link transport and worker bitmap presentation',
  'flash-limited Canvas2D presentation copy (direct WebGPU swapchain here)',
] as const;
const presetMetadata = (preset: Preset) => ({
  id: preset.name, seed: preset.seed, layers: preset.layers.length,
  types: preset.layers.map((layer) => layer.type),
  resolutionScales: preset.layers.map((layer) => layer.resolutionScale),
});
const SELECTION = PRESETS.map(presetMetadata);

export interface NativeBenchOptions {
  seconds: number;
  warmup: number;
  width: number;
  height: number;
  presetId?: string;
  /** Default true: use the existing async GpuTimer; false measures without it. */
  timestamps?: boolean;
}
interface Summary { n: number; p50: number | null; p95: number | null; mean: number | null; max: number | null }
function summarize(values: readonly number[]): Summary {
  const sorted = [...values].sort((a, b) => a - b), n = sorted.length;
  return {
    n, p50: n ? sorted[Math.ceil(n * 0.5) - 1]! : null,
    p95: n ? sorted[Math.ceil(n * 0.95) - 1]! : null,
    mean: n ? sorted.reduce((a, b) => a + b, 0) / n : null,
    max: n ? sorted[n - 1]! : null,
  };
}
function validate(o: NativeBenchOptions): void {
  for (const key of ['seconds', 'warmup', 'width', 'height'] as const) {
    if (!Number.isFinite(o[key])) throw new Error(`${key} must be finite`);
  }
  if (o.seconds < 0.1 || o.seconds > 3600 || o.warmup < 0 || o.warmup > 120) {
    throw new Error('seconds must be 0.1..3600 and warmup must be 0..120');
  }
  if (![o.width, o.height].every((v) => Number.isInteger(v) && v >= 16 && v <= 8192)) {
    throw new Error('width and height must be integers in 16..8192');
  }
}
function angleReceipt() {
  // A separate WebGL context identifies ANGLE, not the WebGPU device. The actual
  // WebGPU adapter receipt below comes from device.adapterInfo, when exposed.
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2');
  if (!gl) return null;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const result = {
    vendor: String(gl.getParameter(ext ? ext.UNMASKED_VENDOR_WEBGL : gl.VENDOR)),
    renderer: String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
    source: 'separate WebGL2 ANGLE context',
  };
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return result;
}
function adapterReceipt(gpu: Gpu) {
  const info = gpu.device.adapterInfo;
  return info ? {
    vendor: info.vendor, architecture: info.architecture,
    device: info.device, description: info.description,
    isFallbackAdapter: info.isFallbackAdapter,
    source: 'actual WebGPU device.adapterInfo',
  } : null;
}
async function queueDrain(gpu: Gpu): Promise<void> {
  let timeout = 0;
  try {
    await Promise.race([
      gpu.device.queue.onSubmittedWorkDone(),
      new Promise<never>((_, reject) => {
        timeout = window.setTimeout(() => reject(new Error('GPU queue drain timed out')), 15000);
      }),
    ]);
  } finally { clearTimeout(timeout); }
}

let running = false;
export async function runNative(o: NativeBenchOptions) {
  validate(o);
  if (running) throw new Error('A native benchmark is already running');
  const preset = PRESETS.find((p) => p.name === (o.presetId ?? 'cathedral-drive'));
  if (!preset) throw new Error(`Unknown native preset ${o.presetId}; choose ${PRESETS.map((p) => p.name).join(', ')}`);
  const base = {
    kind: 'native', presetId: preset.name, selection: SELECTION,
    workload: presetMetadata(preset), width: o.width, height: o.height,
    clock: { kind: 'fixed-step', dt: 1 / 60, seed: 7, bpm: 128 },
    omissions: OMISSIONS,
    fpsMeaning: 'frames submitted per measured wall second, paced by rAF; GPU queue completion checked once after timing',
  };
  // Capability absence is a measurement result, never a fabricated zero-fps run.
  if (!navigator.gpu) return {
    ...base, status: 'unavailable', reason: 'navigator.gpu is unavailable',
    fps: null, frames: 0, seconds: 0, frameMs: summarize([]), stages: {},
    gpu: { available: false, timestampQuery: false, adapter: null, renderer: null }, errors: [],
  };
  if (document.hidden) throw new Error('Native benchmark requires a visible foreground page for rAF pacing');
  running = true;
  const canvas = document.createElement('canvas');
  canvas.id = 'native-present'; canvas.width = o.width; canvas.height = o.height;
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;background:#000';
  document.body.append(canvas);
  const errors: string[] = [];
  let gpu: Gpu | undefined, audioGpu: AudioGpu | undefined;
  let timer: GpuTimer | undefined, renderer: Renderer | undefined, postParams: GPUBuffer | undefined;
  let normalTeardown = false;
  try {
    const initStarted = performance.now();
    try { gpu = await initGpu(canvas); }
    catch (e) {
      return {
        ...base, status: 'unavailable', reason: e instanceof Error ? e.message : String(e),
        fps: null, frames: 0, seconds: 0, frameMs: summarize([]), stages: {},
        gpu: { available: false, timestampQuery: false, adapter: null, renderer: null }, errors,
      };
    }
    const g = gpu, device = g.device;
    device.addEventListener('uncapturederror', (event) => errors.push(`GPU validation/runtime: ${event.error.message}`));
    device.lost.then((info) => {
      if (!normalTeardown) errors.push(`GPU device lost: ${info.reason}: ${info.message}`);
    });
    const receipt = { adapter: adapterReceipt(g), renderer: angleReceipt() };
    timer = new GpuTimer(device, g.hasTimestamp && o.timestamps !== false);
    audioGpu = new AudioGpu(device);
    renderer = new Renderer({ gpu: g, timer, audioGpu });
    renderer.register(...SOURCE_PASSES, ...OPERATOR_PASSES);
    const stack = new LayerStack(); stack.load(preset);
    const audio = new SyntheticAudio(7, 128);
    const sampler = createSampler(g);
    const presentPipeline = createFullscreenPipeline(g, 'native-bench-present', presentWGSL, g.swapFormat);
    postParams = device.createBuffer({ label: 'native-bench-post', size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const post = postParams, postData = new Float32Array(8);
    const presentBinds = new Map<GPUTextureView, GPUBindGroup>();
    const bindFor = (view: GPUTextureView) => {
      let bind = presentBinds.get(view);
      if (!bind) {
        bind = device.createBindGroup({ layout: presentPipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: view }, { binding: 1, resource: sampler },
          { binding: 2, resource: { buffer: post } },
        ] });
        presentBinds.set(view, bind);
      }
      return bind;
    };
    const initMs = performance.now() - initStarted;
    const samples: Record<'audioGenerate' | 'plan' | 'audioUpload' | 'encode' | 'submit' | 'timerPoll' | 'cpuFrame', number[]> = {
      audioGenerate: [], plan: [], audioUpload: [], encode: [], submit: [], timerPoll: [], cpuFrame: [],
    };
    const intervals: number[] = [];
    const dt = 1 / 60, bpm = 128, warmupFrames = Math.round(o.warmup / dt);
    let frame = 0, measured = 0, measurementStarted = 0, ended = 0, previousStart = 0;
    let totalPlanPasses = 0, maxPlanPasses = 0, rafId = 0;
    const runStarted = performance.now();
    const r = renderer, t = timer, ag = audioGpu;
    await new Promise<void>((resolve, reject) => {
      // A hidden tab must fail explicitly instead of hanging indefinitely.
      const watchdog = window.setTimeout(() => {
        cancelAnimationFrame(rafId); reject(new Error('Native benchmark exceeded wall-time limit (page may be hidden)'));
      }, Math.max(120000, o.seconds * 1000 + o.warmup * 30000 + 30000));
      const stop = (error?: unknown) => {
        clearTimeout(watchdog); cancelAnimationFrame(rafId);
        ended = performance.now(); error === undefined ? resolve() : reject(error);
      };
      const tick = () => {
        try {
          if (document.hidden) throw new Error('Native benchmark page became hidden');
          if (errors.length) throw new Error(errors[errors.length - 1]);
          const measuring = frame >= warmupFrames;
          const started = performance.now();
          if (measuring && !measurementStarted) measurementStarted = started;
          if (measuring && measured > 0 && started - measurementStarted >= o.seconds * 1000) return stop();
          const time = frame * dt, beats = time * bpm / 60;
          audio.generate(time, dt);
          const generatedAt = performance.now();
          stack.update(beats);
          const framed = stack.frame(beats);
          const plannedAt = performance.now();
          t.beginFrame();
          ag.upload(audio, device.queue);
          const uploadedAt = performance.now();
          const encoder = device.createCommandEncoder();
          const output = r.execute(encoder, framed.plan, {
            resolved: framed.resolved, audio, palette: preset.palette,
            time, beats, bpm, dtBeats: dt * bpm / 60, dtSeconds: dt, frame,
          });
          // Identical post defaults to src/main.ts. The time and grain are fixed
          // functions of frame index; browser wall time never enters the image.
          postData.set([0.28, 1, 0.7, o.width / o.height, 0.35, time, 0, 0]);
          device.queue.writeBuffer(post, 0, postData);
          const pass = t.beginPass(encoder, g.context.getCurrentTexture().createView(), 'present', 'clear');
          pass.setPipeline(presentPipeline); pass.setBindGroup(0, bindFor(output.view)); pass.draw(3); t.endPass(pass);
          t.endFrame(encoder);
          const commands = encoder.finish(), encodedAt = performance.now();
          device.queue.submit([commands]);
          const submittedAt = performance.now();
          // Existing timer uses mapAsync and a bounded staging ring. No queue
          // wait, canvas readback or synchronous GPU timer is in this frame path.
          t.poll();
          const polledAt = performance.now();
          if (measuring) {
            if (previousStart) intervals.push(started - previousStart);
            previousStart = started;
            samples.audioGenerate.push(generatedAt - started); samples.plan.push(plannedAt - generatedAt);
            samples.audioUpload.push(uploadedAt - plannedAt); samples.encode.push(encodedAt - uploadedAt);
            samples.submit.push(submittedAt - encodedAt); samples.timerPoll.push(polledAt - submittedAt);
            samples.cpuFrame.push(polledAt - started);
            totalPlanPasses += framed.plan.passCount; maxPlanPasses = Math.max(maxPlanPasses, framed.plan.passCount);
            measured++;
          }
          frame++;
          rafId = requestAnimationFrame(tick);
        } catch (e) { stop(e); }
      };
      rafId = requestAnimationFrame(tick);
    });
    const measuredSeconds = (ended - measurementStarted) / 1000;
    const drainStarted = performance.now();
    await queueDrain(g);
    // Let timer map completions update their cache before reading rolling means.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const drainMs = performance.now() - drainStarted;
    const timings = t.timings.map(({ label, ms }) => ({ label, ms }));
    return {
      ...base, status: errors.length ? 'failed' : 'measured', initMs,
      fps: measured / measuredSeconds, frames: measured, seconds: measuredSeconds,
      warmupFrames, warmupWallSeconds: (measurementStarted - runStarted) / 1000,
      authoredSeconds: measured * dt, renderedFrames: frame,
      frameMs: summarize(intervals), stages: Object.fromEntries(Object.entries(samples).map(([key, values]) => [key, summarize(values)])),
      passCount: { mean: totalPlanPasses / Math.max(1, measured), max: maxPlanPasses },
      gpu: {
        available: true, timestampQuery: g.hasTimestamp, timingEnabled: t.enabled,
        ...receipt, timings, totalMs: timings.length ? t.totalMs : null,
        sampling: 'existing GpuTimer rolling per-pass averages, asynchronous; not individual frame p50/p95',
        queueDrainMs: drainMs,
      }, errors,
    };
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
    throw new Error(`Native benchmark failed (${preset.name}): ${errors.join('; ')}`);
  } finally {
    normalTeardown = true;
    renderer?.destroy(); timer?.destroy(); audioGpu?.destroy(); postParams?.destroy();
    gpu?.context.unconfigure(); gpu?.device.destroy(); canvas.remove(); running = false;
  }
}

declare global {
  interface Window {
    nativeReady: boolean;
    nativePresets: typeof SELECTION;
    runNative: typeof runNative;
  }
}
window.nativePresets = SELECTION;
window.runNative = runNative;
window.nativeReady = true;
