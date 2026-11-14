/**
 * CPU-only benchmark of the frozen heavy-ten AVS presets
 * (docs/perf/vulkan-avs-selection-2026-10.json) through the production CPU
 * executor. Never creates a browser or GPU device.
 *
 * Timed: AvsCompatibilityRuntime.renderPcm (audio analysis + full CPU graph),
 * the same call the AVS worker makes each frame, with the registry, bitmaps,
 * seeds and synthetic PCM of tools/vulkan-avs-rank.ts (so 640x360/12/16 frame
 * hashes reproduce the frozen selection). A second, separately instrumented
 * runtime attributes time to each component handler; work outside handlers
 * (Effect List blends/copies, audio analysis) is reported as "executor".
 *
 * --reference=DIR (via the runner) bundles DIR/src/avs as a second engine and
 * runs both interleaved frame by frame: A/B timings share the same machine
 * load, and every measured frame's pixels are compared word for word, so any
 * optimisation that is not bit-exact fails the run (exit 1).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { constants as osConstants, setPriority } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import * as candidate from '../src/avs/index.ts';
import type { AvsComponent, AvsEffectHandler, AvsEffectRegistry } from '../src/avs/executor.ts';
import type { AvsPresetAst } from '../src/avs/types.ts';
import { AVS_RANK_SEED, createAvsRankPcmFrames } from './vulkan-avs-rank.ts';

type AvsModule = typeof candidate;
type Runtime = InstanceType<AvsModule['AvsCompatibilityRuntime']>;

const BUILTINS = [
  'Simple', 'Dot Plane', 'Oscilloscope Star', 'Fade Out', 'Blitter Feedback',
  'OnBeat Clear', 'Blur', 'Bass Spin', 'Moving Particle', 'Roto Blitter',
  'SVP Loader', 'Color Fade', 'Color Clip', 'Rotating Stars', 'Ring',
  'Movement', 'Scatter', 'Dot Grid', 'Buffer Save', 'Dot Fountain', 'Water',
  'Comment', 'Brightness', 'Interleave', 'Grain', 'Clear Screen', 'Mirror',
  'Starfield', 'Text', 'Bump', 'Mosaic', 'Water Bump', 'AVI', 'Custom BPM',
  'Picture', 'Dynamic Distance Modifier', 'SuperScope', 'Invert', 'Unique Tone',
  'Timescope', 'Set Render Mode', 'Interferences', 'Dynamic Shift',
  'Dynamic Movement', 'Fast Brightness', 'Dynamic Color Modifier',
] as const;

interface Options {
  width: number; height: number; warmup: number; frames: number; profileFrames: number;
  seed: number; preset: string; json: string; noProfile: boolean; rounds: number; highPriority: boolean;
}

interface Timing { p50Ms: number; meanMs: number; minMs: number; p95Ms: number; cpuMsPerFrame: number }

interface PresetResult extends Timing {
  rank: number;
  path: string;
  sha256: string;
  frameHash: string;
  samples: number;
  reference?: Timing & { frameHash: string; mismatchedFrames: number };
  components: Array<{ path: string; label: string; msPerFrame: number; share: number }>;
  byEffect: Array<{ label: string; msPerFrame: number; share: number }>;
}

const root = resolve('.');
const options = parseOptions(process.argv.slice(2));
if (options.highPriority) {
  // Own-process scheduling priority only; reduces noise when other work shares the CPU.
  try { setPriority(0, osConstants.priority.PRIORITY_HIGH); } catch (error) { console.log(`--high-priority ignored: ${String(error)}`); }
}
const referenceUrl = process.env.AAAVS_AVS_BENCH_REFERENCE_BUNDLE;
const reference = referenceUrl ? await import(referenceUrl) as AvsModule : null;
const selection = JSON.parse(readFileSync(join(root, 'docs/perf/vulkan-avs-selection-2026-10.json'), 'utf8')) as {
  selected: Array<{ rank: number; path: string; sha256: string }>;
};
const bitmaps = loadBitmaps();
const totalFrames = 1 + options.warmup + options.frames;
const pcmFrames = createAvsRankPcmFrames(Math.max(totalFrames, 1 + options.warmup + options.profileFrames), options.seed);

console.log(`AVS heavy ten @ ${options.width}x${options.height}: ${options.warmup} warm-up + ${options.frames} measured frames, `
  + `${options.rounds} round(s)${reference ? `, interleaved A/B against ${process.env.AAAVS_AVS_BENCH_REFERENCE_DIR}` : ''}`);
const results: PresetResult[] = [];
let mismatches = 0;
for (const entry of selection.selected) {
  if (options.preset && !entry.path.toLowerCase().includes(options.preset.toLowerCase())) continue;
  const bytes = readFileSync(join(root, entry.path));
  const sha = createHash('sha256').update(bytes).digest('hex');
  if (sha !== entry.sha256) throw new Error(`${entry.path}: sha256 ${sha} differs from the frozen selection ${entry.sha256}`);
  const measured = measurePreset(bytes);
  const profile = options.noProfile ? { components: [], byEffect: [] } : profilePreset(candidate, candidate.parseAvsPreset(bytes));
  const result: PresetResult = {
    rank: entry.rank, path: entry.path, sha256: sha,
    ...measured.candidate, samples: options.frames,
    ...(measured.reference ? { reference: measured.reference } : {}),
    ...profile,
  };
  if (measured.reference?.mismatchedFrames) mismatches++;
  results.push(result);
  printPreset(result);
  if (reference && !options.noProfile) {
    const before = profilePreset(reference, reference.parseAvsPreset(bytes));
    console.log('   reference handlers:');
    for (const effect of before.byEffect.slice(0, 8)) {
      console.log(`   ${effect.msPerFrame.toFixed(2).padStart(8)} ms ${(effect.share * 100).toFixed(1).padStart(5)}%  ${effect.label}`);
    }
  }
}

const sumP50 = results.reduce((sum, result) => sum + result.p50Ms, 0);
const sumCpu = results.reduce((sum, result) => sum + result.cpuMsPerFrame, 0);
console.log(`\nsum over ${results.length} presets: p50 ${sumP50.toFixed(1)} ms, cpu ${sumCpu.toFixed(1)} ms/frame`);
if (reference) {
  const refP50 = results.reduce((sum, result) => sum + result.reference!.p50Ms, 0);
  const refCpu = results.reduce((sum, result) => sum + result.reference!.cpuMsPerFrame, 0);
  console.log(`reference:            p50 ${refP50.toFixed(1)} ms, cpu ${refCpu.toFixed(1)} ms/frame  `
    + `(candidate/reference p50 ${(sumP50 / refP50).toFixed(3)}, cpu ${(sumCpu / refCpu).toFixed(3)})`);
  console.log(mismatches ? `PIXELS DIFFER in ${mismatches} preset(s): not bit-exact` : 'pixels: every measured frame identical to the reference');
  if (mismatches) process.exitCode = 1;
}
if (options.json) {
  writeFileSync(resolve(options.json), `${JSON.stringify({
    schemaVersion: 1,
    kind: 'avs-heavy-ten-cpu-benchmark',
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    cpu: process.env.PROCESSOR_IDENTIFIER ?? 'unknown',
    reference: process.env.AAAVS_AVS_BENCH_REFERENCE_DIR ?? null,
    options,
    method: {
      timed: 'AvsCompatibilityRuntime.renderPcm per frame; per frame index the best of --rounds; p50/mean/min/p95 over measured frames',
      cpu: 'process.cpuUsage user+system per frame summed over measured frames, best round (Windows ticks are coarse, so use the sum)',
      ab: 'with a reference, candidate and reference render the same frame index back to back, alternating which goes first',
      hash: 'FNV-1a over packed 0x00RRGGBB words of every measured frame, outside timing',
      profile: 'separate instrumented candidate runtime; handler wall time per component path; executor = renderPcm total minus handlers',
    },
    presets: results,
    sumP50Ms: sumP50,
    sumCpuMsPerFrame: sumCpu,
  }, null, 2)}\n`);
}

interface EngineRun { runtime: Runtime; samples: number[]; cpuMicros: number; hash: number; frames: Uint32Array[] }

function measurePreset(bytes: Uint8Array): { candidate: Timing & { frameHash: string }; reference?: Timing & { frameHash: string; mismatchedFrames: number } } {
  const engines: AvsModule[] = reference ? [candidate, reference] : [candidate];
  const best = engines.map(() => new Array<number>(options.frames).fill(Number.POSITIVE_INFINITY));
  const cpu = engines.map(() => Number.POSITIVE_INFINITY);
  const hashes = engines.map(() => '');
  let mismatchedFrames = 0;
  for (let round = 0; round < options.rounds; round++) {
    const runs: EngineRun[] = engines.map(engine => {
      const runtime = new engine.AvsCompatibilityRuntime(engine.parseAvsPreset(bytes), options.width, options.height, makeRegistry(engine));
      runtime.renderPcm(pcmFrames[0]!, true);
      return { runtime, samples: [], cpuMicros: 0, hash: 0x811c9dc5, frames: [] };
    });
    for (let frame = 1; frame <= options.warmup; frame++) for (const run of runs) run.runtime.renderPcm(pcmFrames[frame]!);
    for (let measured = 0; measured < options.frames; measured++) {
      const frame = 1 + options.warmup + measured;
      // Alternate the order so neither engine always runs on a warmer cache.
      const order = measured % 2 === 0 ? runs : [...runs].reverse();
      for (const run of order) {
        const cpuStart = process.cpuUsage();
        const start = performance.now();
        run.runtime.renderPcm(pcmFrames[frame]!);
        run.samples.push(performance.now() - start);
        const used = process.cpuUsage(cpuStart);
        run.cpuMicros += used.user + used.system;
      }
      const pixels = runs.map(run => run.runtime.framebuffer.pixels);
      for (const [index, run] of runs.entries()) {
        const words = pixels[index]!;
        let hash = run.hash;
        for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i]!, 0x01000193);
        run.hash = hash;
      }
      if (pixels.length === 2 && round === 0 && !sameWords(pixels[0]!, pixels[1]!)) mismatchedFrames++;
    }
    for (const [index, run] of runs.entries()) {
      for (let i = 0; i < options.frames; i++) best[index]![i] = Math.min(best[index]![i]!, run.samples[i]!);
      cpu[index] = Math.min(cpu[index]!, run.cpuMicros / 1000 / options.frames);
      const hash = (run.hash >>> 0).toString(16).padStart(8, '0');
      if (hashes[index] && hashes[index] !== hash) throw new Error('frame hash differs between rounds (nondeterministic)');
      hashes[index] = hash;
    }
  }
  const timing = (index: number): Timing & { frameHash: string } => {
    const sorted = [...best[index]!].sort((a, b) => a - b);
    return {
      p50Ms: median(sorted),
      meanMs: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
      minMs: sorted[0]!,
      p95Ms: sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!,
      cpuMsPerFrame: cpu[index]!,
      frameHash: hashes[index]!,
    };
  };
  return reference
    ? { candidate: timing(0), reference: { ...timing(1), mismatchedFrames } }
    : { candidate: timing(0) };
}

function profilePreset(engine: AvsModule, ast: AvsPresetAst): Pick<PresetResult, 'components' | 'byEffect'> {
  const perComponent = new Map<string, { label: string; ms: number }>();
  const registry = makeRegistry(engine);
  const original = registry.handler.bind(registry);
  registry.handler = (component: AvsComponent): AvsEffectHandler | undefined => {
    const handler = original(component);
    if (!handler) return undefined;
    const label = effectLabel(component);
    return (context) => {
      const start = performance.now();
      try { return handler(context); } finally {
        const current = perComponent.get(component.path) ?? { label, ms: 0 };
        current.ms += performance.now() - start;
        perComponent.set(component.path, current);
      }
    };
  };
  const runtime = new engine.AvsCompatibilityRuntime(ast, options.width, options.height, registry);
  runtime.renderPcm(pcmFrames[0]!, true);
  for (let frame = 1; frame <= options.warmup; frame++) runtime.renderPcm(pcmFrames[frame]!);
  perComponent.clear();
  let total = 0;
  for (let frame = 1 + options.warmup; frame < 1 + options.warmup + options.profileFrames; frame++) {
    const start = performance.now();
    runtime.renderPcm(pcmFrames[frame]!);
    total += performance.now() - start;
  }
  const frames = options.profileFrames;
  const handlerMs = [...perComponent.values()].reduce((sum, value) => sum + value.ms, 0);
  const components = [...perComponent.entries()].map(([path, value]) => ({
    path, label: value.label, msPerFrame: value.ms / frames, share: total ? value.ms / total : 0,
  }));
  components.push({ path: '-', label: 'executor (lists, blends, copies, audio)', msPerFrame: (total - handlerMs) / frames, share: total ? (total - handlerMs) / total : 0 });
  components.sort((a, b) => b.msPerFrame - a.msPerFrame);
  const effects = new Map<string, number>();
  for (const component of components) effects.set(component.label, (effects.get(component.label) ?? 0) + component.msPerFrame);
  const totalPerFrame = total / frames;
  const byEffect = [...effects.entries()].map(([label, msPerFrame]) => ({ label, msPerFrame, share: totalPerFrame ? msPerFrame / totalPerFrame : 0 }))
    .sort((a, b) => b.msPerFrame - a.msPerFrame);
  return { components, byEffect };
}

function makeRegistry(engine: AvsModule): AvsEffectRegistry {
  // Identical to tools/vulkan-avs-rank.ts so frame hashes match the frozen selection.
  const resolveBitmap = engine.createAvsBitmapResolver(bitmaps);
  const random = seededRandom(options.seed);
  const registry = engine.createAvsCompatibilityRegistry(
    { randomInt: maximum => maximum <= 0 ? 0 : random() % maximum },
    { bitmapResolver: name => resolveBitmap(name) },
  );
  let tick = 0;
  engine.registerAvsBeatParticleEffects(registry, { now: () => (tick += 25), random });
  return registry as AvsEffectRegistry;
}

function loadBitmaps(): Map<string, Uint8Array> {
  const source = readFileSync(join(root, 'src/avs/bundled-bitmaps.ts'), 'utf8');
  const names = [...source.matchAll(/from\s+['"]\.\.\/\.\.\/assets\/avs\/([^'"]+\.bmp)['"]/g)].map(match => match[1]!);
  const map = new Map<string, Uint8Array>();
  for (const name of names) {
    if (basename(name) !== name) throw new Error(`unexpected bitmap path ${name}`);
    map.set(name, readFileSync(join(root, 'assets/avs', name)));
  }
  return map;
}

function printPreset(result: PresetResult): void {
  console.log(`\n#${result.rank} ${basename(result.path)}  p50 ${result.p50Ms.toFixed(2)} ms  mean ${result.meanMs.toFixed(2)}  `
    + `min ${result.minMs.toFixed(2)}  p95 ${result.p95Ms.toFixed(2)}  cpu ${result.cpuMsPerFrame.toFixed(2)} ms/frame  hash ${result.frameHash}`);
  const ref = result.reference;
  if (ref) {
    console.log(`   reference p50 ${ref.p50Ms.toFixed(2)} ms  min ${ref.minMs.toFixed(2)}  cpu ${ref.cpuMsPerFrame.toFixed(2)} ms/frame  `
      + `-> candidate/reference p50 ${(result.p50Ms / ref.p50Ms).toFixed(3)}, cpu ${(result.cpuMsPerFrame / ref.cpuMsPerFrame).toFixed(3)}  `
      + (ref.mismatchedFrames ? `PIXELS DIFFER in ${ref.mismatchedFrames} frame(s)` : 'pixels identical'));
  }
  for (const effect of result.byEffect.slice(0, 8)) {
    console.log(`   ${effect.msPerFrame.toFixed(2).padStart(8)} ms ${(effect.share * 100).toFixed(1).padStart(5)}%  ${effect.label}`);
  }
}

function sameWords(a: Uint32Array, b: Uint32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
function effectLabel(component: AvsComponent): string {
  return component.apeId ?? `builtin:${component.effectId} ${BUILTINS[component.effectId] ?? 'Unknown'}`;
}
function seededRandom(seed: number): () => number {
  let state = seed || AVS_RANK_SEED;
  return () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return state >>> 0; };
}
function parseOptions(args: readonly string[]): Options {
  const read = (name: string, fallback: string) => args.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
  const size = /^(\d+)x(\d+)$/.exec(read('size', '1280x720'));
  if (!size) throw new Error('--size must be WxH');
  return {
    width: Number(size[1]), height: Number(size[2]),
    warmup: Number(read('warmup', '12')),
    frames: Number(read('frames', '16')),
    profileFrames: Number(read('profile-frames', '6')),
    seed: Number(read('seed', String(AVS_RANK_SEED))),
    rounds: Number(read('rounds', '1')),
    preset: read('preset', ''),
    json: read('json', ''),
    noProfile: args.includes('--no-profile'),
    highPriority: args.includes('--high-priority'),
  };
}
