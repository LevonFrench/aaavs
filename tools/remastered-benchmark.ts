/** Full CPU-runtime comparison. No GPU extraction, browser or display timings. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { cpus } from 'node:os';
import { performance } from 'node:perf_hooks';
import { deflateSync } from 'node:zlib';
import {
  AVS_AUDIO_SAMPLES, AvsCompatibilityRuntime, createAvsCompatibilityRegistry,
  decodeAvsBmp, parseAvsPreset, registerAvsBeatParticleEffects,
  type AvsAudioFrame, type AvsBitmap, type AvsComponent,
} from '../src/avs/index.ts';
import { BUILTIN_NAMES } from '../src/avs/preset-taxonomy.ts';

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(`Usage: node tools/run-remastered-benchmark.mjs
  --source <preset.avs> --candidate <preset.avs> --output <new-directory>
  [--width 320] [--height 180] [--frames 120] [--warmup 30] [--repeats 5]
  [--seed 1831565813] [--assets <BMP-directory>] [--attribution]
Bounds: width 16..1920, height 16..1080, frames 1..1800, warmup 0..300,
repeats 3..15, seed uint32; total rendered pixel-frames <= 2 billion.
Output must not exist. CPU render() time only, deterministic synthetic AVS audio.
BMP lookup: preset's sibling files, then optional --assets directory (nonrecursive).
Exit 2: incomplete assets/effects, no renderer executions, or nondeterministic repeats.
Exit 0 means measurement completed, not visual/performance acceptance.`);
  process.exit(0);
}
const allowed = new Set(['source', 'candidate', 'output', 'width', 'height', 'frames', 'warmup', 'repeats', 'seed', 'assets', 'attribution']);
const flags = new Map<string, string>();
for (let i = 0; i < args.length; i++) {
  const key = args[i]!.replace(/^--/, '');
  if (args[i] === '--attribution' && !flags.has(key)) { flags.set(key, 'true'); continue; }
  if (!args[i]!.startsWith('--') || !allowed.has(key) || flags.has(key) || !args[i + 1] || args[i + 1]!.startsWith('--')) {
    throw new Error(`Unknown, duplicate or missing argument: ${args[i]}`);
  }
  flags.set(key, args[++i]!);
}
function required(key: string): string {
  const value = flags.get(key);
  if (!value) throw new Error(`--${key} is required`);
  return resolve(value);
}
function integer(key: string, fallback: number, low: number, high: number): number {
  const value = Number(flags.get(key) ?? fallback);
  if (!Number.isSafeInteger(value) || value < low || value > high) throw new Error(`--${key} must be an integer ${low}..${high}`);
  return value;
}
const options = {
  source: required('source'), candidate: required('candidate'), output: required('output'),
  width: integer('width', 320, 16, 1920), height: integer('height', 180, 16, 1080),
  frames: integer('frames', 120, 1, 1800), warmup: integer('warmup', 30, 0, 300),
  repeats: integer('repeats', 5, 3, 15), seed: integer('seed', 0x6d2b79f5, 0, 0xffffffff),
  assets: flags.has('assets') ? required('assets') : null,
  attribution: flags.has('attribution'),
};
const pixelFrames = options.width * options.height * (
  (options.frames + options.warmup + 1) * options.repeats * 2
  + (options.attribution ? (Math.min(options.frames, 60) + options.warmup + 1) * 2 : 0)
);
if (pixelFrames > 2e9) {
  throw new Error('Requested workload exceeds 2 billion rendered pixel-frames; reduce size/frames/repeats');
}
if (existsSync(options.output)) throw new Error(`Output already exists: ${options.output}`);
const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
const audio = Array.from({ length: options.warmup + options.frames + 1 }, (_, frame): AvsAudioFrame => {
  const waveform = [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)] as const;
  const spectrum = [new Uint8Array(AVS_AUDIO_SAMPLES), new Uint8Array(AVS_AUDIO_SAMPLES)] as const;
  const beat = frame % 30 === 1;
  for (let ch = 0; ch < 2; ch++) for (let i = 0; i < AVS_AUDIO_SAMPLES; i++) {
    waveform[ch][i] = Math.trunc(Math.sin(i * (ch ? 0.113 : 0.071) + frame * 0.37) * (beat ? 112 : 48)) & 255;
    spectrum[ch][i] = Math.max(0, Math.trunc((220 - i * 0.35 - ch * 17) * (0.65 + 0.35 * Math.sin(frame * 0.07) ** 2)));
  }
  return { waveform, spectrum, beat, beatLevel: AVS_AUDIO_SAMPLES * (beat ? 72 : 24) };
});
const stillFrames = [...new Set([0, Math.floor((options.frames - 1) / 2), options.frames - 1])];
function load(path: string) {
  const bytes = readFileSync(path);
  const ast = parseAvsPreset(bytes);
  const missing = new Set<string>();
  const used = new Map<string, { path: string; sha256: string }>();
  const assetErrors = new Set<string>();
  const cache = new Map<string, AvsBitmap | null>();
  const directories = [...new Set([dirname(path), ...(options.assets ? [options.assets] : [])])];
  const indexes = directories.map(directory => ({ directory, names: readdirSync(directory).sort() }));
  const bitmapResolver = (name: string): AvsBitmap | null => {
    if (cache.has(name)) return cache.get(name)!;
    const leaf = name.replace(/\\/g, '/').split('/').at(-1)!.toLowerCase();
    for (const { directory, names } of indexes) {
      const matches = names.filter(entry => entry.toLowerCase() === leaf);
      if (matches.length > 1) { assetErrors.add(`Ambiguous bitmap ${name} in ${directory}`); break; }
      if (!matches.length) continue;
      const assetPath = join(directory, matches[0]!);
      try {
        const assetBytes = readFileSync(assetPath);
        const bitmap = decodeAvsBmp(assetBytes);
        used.set(name, { path: assetPath, sha256: sha256(assetBytes) });
        cache.set(name, bitmap);
        return bitmap;
      } catch (error) { assetErrors.add(`${assetPath}: ${String(error)}`); break; }
    }
    missing.add(name || '(empty Texer image)'); cache.set(name, null); return null;
  };
  function registry() {
    let randomState = options.seed;
    const random = () => { randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0; return randomState; };
    const value = createAvsCompatibilityRegistry({ randomInt: maximum => random() % Math.max(1, maximum) }, { bitmapResolver });
    let tick = 0;
    registerAvsBeatParticleEffects(value, { now: () => (tick += 1000 / 60), random });
    return value;
  }
  const unsupported: { path: string; effectId: number; apeId: string | null }[] = [];
  const probe = registry();
  function walk(components: readonly AvsComponent[]) {
    for (const component of components) {
      if (!component.list && !probe.handler(component)) unsupported.push({ path: component.path, effectId: component.effectId, apeId: component.apeId });
      walk(component.children);
    }
  }
  walk(ast.components);
  return { path, sha256: sha256(bytes), ast, registry, missing, used, assetErrors, unsupported };
}
const inputs = { source: load(options.source), candidate: load(options.candidate) };
type Side = keyof typeof inputs;
const runs: ReturnType<typeof run>[] = [];
const stills = new Map<Side, Map<number, Uint8Array>>();
mkdirSync(options.output, { recursive: true });
for (let repeat = 0; repeat < options.repeats; repeat++) {
  const order: Side[] = repeat % 2 ? ['candidate', 'source'] : ['source', 'candidate'];
  for (const side of order) {
    console.error(`Repeat ${repeat + 1}/${options.repeats}: ${side}`);
    runs.push(run(side, repeat));
  }
}
function run(side: Side, repeat: number) {
  const input = inputs[side];
  const runtime = new AvsCompatibilityRuntime(input.ast, options.width, options.height, input.registry());
  let rendered = 0, unsupportedExecutions = 0;
  const render = (frame: number, preinit = false) => {
    const result = runtime.render(audio[frame]!, preinit);
    rendered += result.stats.rendered; unsupportedExecutions += result.stats.unsupported;
  };
  // Construction/preinit/warmup are explicitly outside the measured render window.
  render(0, true);
  for (let frame = 1; frame <= options.warmup; frame++) render(frame);
  const samplesMs: number[] = [], frameHashes: string[] = [];
  const images = new Map<number, Uint8Array>();
  for (let frame = 0; frame < options.frames; frame++) {
    const started = performance.now();
    render(options.warmup + frame + 1);
    samplesMs.push(performance.now() - started);
    // RGBA conversion, SHA and PNG encoding are excluded from the timer.
    const rgba = runtime.rgbaBytes();
    frameHashes.push(sha256(rgba));
    if (repeat === 0 && stillFrames.includes(frame)) images.set(frame, new Uint8Array(rgba));
  }
  if (repeat === 0) {
    stills.set(side, images);
    for (const [frame, rgba] of images) writeFileSync(join(options.output, `${side}-frame-${frame}.png`), png(options.width, options.height, rgba));
  }
  return { side, repeat, samplesMs, timing: summarize(samplesMs), frameHashes, rendered, unsupportedExecutions };
}
function summarize(samples: number[]) {
  const ordered = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return {
    samples: ordered.length,
    medianMs: ordered.length % 2 ? ordered[middle]! : (ordered[middle - 1]! + ordered[middle]!) / 2,
    p95Ms: ordered[Math.ceil(ordered.length * 0.95) - 1]!, minMs: ordered[0]!, maxMs: ordered.at(-1)!,
  };
}
const summarizeSide = (side: Side) => {
  const selected = runs.filter(run => run.side === side);
  const input = inputs[side];
  return {
    path: input.path, sha256: input.sha256, timing: summarize(selected.flatMap(run => run.samplesMs)),
    repeatMedians: summarize(selected.map(run => run.timing.medianMs)),
    deterministic: selected.every(run => run.frameHashes.join() === selected[0]!.frameHashes.join()),
    unsupported: input.unsupported, missingAssets: [...input.missing], assetErrors: [...input.assetErrors],
    resolvedAssets: Object.fromEntries(input.used),
  };
};
const source = summarizeSide('source'), candidate = summarizeSide('candidate');
function profile(side: Side) {
  const registry = inputs[side].registry();
  const originalHandler = registry.handler.bind(registry);
  const totals = new Map<string, { path: string; effect: string; calls: number; totalMs: number }>();
  let measured = false;
  registry.handler = component => {
    const handler = originalHandler(component);
    if (!handler) return undefined;
    return context => {
      if (!measured) return handler(context);
      const started = performance.now();
      const result = handler(context);
      const entry = totals.get(component.path) ?? { path: component.path, effect: component.apeId ?? BUILTIN_NAMES[component.effectId] ?? `builtin ${component.effectId}`, calls: 0, totalMs: 0 };
      entry.totalMs += performance.now() - started; entry.calls++;
      totals.set(component.path, entry);
      return result;
    };
  };
  const runtime = new AvsCompatibilityRuntime(inputs[side].ast, options.width, options.height, registry);
  runtime.render(audio[0]!, true);
  for (let frame = 1; frame <= options.warmup; frame++) runtime.render(audio[frame]!);
  measured = true;
  // A separate, bounded diagnostic pass never contributes to benchmark samples.
  const frames = Math.min(options.frames, 60);
  for (let frame = 0; frame < frames; frame++) runtime.render(audio[options.warmup + frame + 1]!);
  const totalMs = [...totals.values()].reduce((sum, value) => sum + value.totalMs, 0);
  const paths = [...totals.values()].sort((a, b) => b.totalMs - a.totalMs).map(value => ({ ...value, shareOfHandlerTime: totalMs ? value.totalMs / totalMs : 0, meanMsPerFrame: value.totalMs / frames }));
  const effects = new Map<string, { effect: string; calls: number; totalMs: number }>();
  for (const value of paths) {
    const entry = effects.get(value.effect) ?? { effect: value.effect, calls: 0, totalMs: 0 };
    entry.calls += value.calls; entry.totalMs += value.totalMs; effects.set(value.effect, entry);
  }
  return { frames, note: 'Separate instrumented CPU handler pass; includes timer overhead, excludes list/executor overhead. Ranking diagnostic only.', paths,
    effects: [...effects.values()].sort((a, b) => b.totalMs - a.totalMs).map(value => ({ ...value, shareOfHandlerTime: totalMs ? value.totalMs / totalMs : 0, meanMsPerFrame: value.totalMs / frames })) };
}
const attribution = options.attribution ? { source: profile('source'), candidate: profile('candidate') } : null;
const incomplete = [source, candidate].some(value => !value.deterministic || value.unsupported.length || value.missingAssets.length || value.assetErrors.length)
  || runs.some(run => !run.rendered || run.unsupportedExecutions);
const sheetWidth = options.width * stillFrames.length, sheetHeight = options.height * 2;
const sheet = new Uint8Array(sheetWidth * sheetHeight * 4);
for (const [row, side] of (['source', 'candidate'] as const).entries()) {
  for (const [col, frame] of stillFrames.entries()) {
    const rgba = stills.get(side)!.get(frame)!;
    for (let y = 0; y < options.height; y++) sheet.set(rgba.subarray(y * options.width * 4, (y + 1) * options.width * 4), ((row * options.height + y) * sheetWidth + col * options.width) * 4);
  }
}
writeFileSync(join(options.output, 'contact-sheet.png'), png(sheetWidth, sheetHeight, sheet));
const receipt = {
  schemaVersion: 1, generatedAt: new Date().toISOString(), command: process.argv,
  environment: { node: process.version, platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model ?? 'unknown' },
  options, backend: 'AvsCompatibilityRuntime CPU render() full graph; no GPU measurement',
  timingScope: 'Synchronous render(audio) including executor stats, excluding construction, preinit, warmup, audio generation, RGBA conversion, hashing and file IO; not host FPS or PCM analysis.',
  audio: { kind: 'synthetic deterministic AVS byte waveform/spectrum', fps: 60, beatEveryFrames: 30, sha256: sha256(Buffer.concat(audio.flatMap(frame => [...frame.waveform, ...frame.spectrum].map(bytes => Buffer.from(bytes))))) },
  randomness: 'Classic and particle callbacks seeded per run; existing EEL per-component/path seeds remain runtime defaults. Custom BPM clock advances 1000/60 ms per read.',
  status: incomplete ? 'incomplete' : 'measurement-complete', source, candidate, runs, attribution,
  comparison: {
    candidateOverSourceMedian: candidate.timing.medianMs / source.timing.medianMs,
    pairedMedianRatios: Array.from({ length: options.repeats }, (_, repeat) => runs.find(run => run.side === 'candidate' && run.repeat === repeat)!.timing.medianMs / runs.find(run => run.side === 'source' && run.repeat === repeat)!.timing.medianMs),
    identicalPixels: runs.find(run => run.side === 'source')!.frameHashes.join() === runs.find(run => run.side === 'candidate')!.frameHashes.join(),
    acceptance: 'No visual or performance verdict. Inspect repeat variation and stills; owner live acceptance remains required.',
  },
  contactSheet: { path: join(options.output, 'contact-sheet.png'), rows: ['source', 'candidate'], measuredFrameColumns: stillFrames, absoluteFrameColumns: stillFrames.map(frame => options.warmup + frame + 1) },
};
writeFileSync(join(options.output, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(`${receipt.status}: ${join(options.output, 'receipt.json')}`);
if (incomplete) process.exitCode = 2;

// Minimal RGBA PNG writer using Node's built-in zlib; no optional image dependency.
function png(width: number, height: number, rgba: Uint8Array): Buffer {
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const name = Buffer.from(type), length = Buffer.alloc(4), crcBytes = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    let crc = 0xffffffff;
    for (const byte of Buffer.concat([name, data])) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    crcBytes.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([length, name, data, crcBytes]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]);
}
