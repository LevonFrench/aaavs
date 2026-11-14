// CPU simulation of the Auto render-quality governor (src/render-resolution.ts QualityGovernor) against measured show costs.
// No browser and no GPU: frame costs come from the D3D11 rows of the Phase 0 receipt (docs/perf/vulkan-phase0-results-2026-10.json,
// request-to-bitmap p50/p95 per show at 1920x1080 and 3840x2160 on an RTX 3080 Ti), drawn from a log-normal fitted to each
// p50/p95 and bounded like the measured histograms, and paced like the hosts: one request per rAF tick while none is in flight, the
// reply presented at the next tick.
//
//   node tools/sim-quality-governor.mjs [--baseline <older render-resolution.ts>] [--variant name=<render-resolution.ts>]...
//                                       [--hz 120] [--seconds 120] [--tail 1.5] [--seed 0] [--json <out.json>]
//
// Model: the show engine renders 1920x1080 x scale (src/show/scale-switch.ts showScaleFor of the tier's surface), so a tier costs the
// 4K row at scale 2 and the 1080p row at scale 1 whatever its output size. A scale change takes effect after 20 requests and costs one
// rebuild frame (the row's measured first frame); a new plate's worker starts at the current scale. The host feeds the round trip
// and, for the show engine, the scale-squared work ladder (src/mpc-host.ts). Real frames are correlated and plates change cost inside
// a scene: this compares governor policies on identical synthetic traces; it does not predict absolute frame rates.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const args = (name) => argv.flatMap((a, i) => a === `--${name}` && argv[i + 1] ? [argv[i + 1]] : []);
const HZ = Number(arg('hz', '120')), SECONDS = Number(arg('seconds', '120')), TAIL = Number(arg('tail', '1.5')), JSON_OUT = arg('json', null);
const SEED = Number(arg('seed', '0')) >>> 0;   // added to every trace seed: rerun with other seeds to see the spread

async function load(path) {
  const r = await build({ entryPoints: [path], bundle: true, format: 'esm', write: false, logLevel: 'error', absWorkingDir: ROOT });
  return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);
}
const current = await load(resolve(ROOT, 'src/render-resolution.ts'));
const { showScaleFor } = await load(resolve(ROOT, 'src/show/scale-switch.ts'));
const policies = [];
if (arg('baseline', null)) { const B = await load(resolve(arg('baseline'))); policies.push({ name: 'baseline', make: () => new B.QualityGovernor() }); }
policies.push({ name: 'current, no display rate', make: () => new current.QualityGovernor() });
policies.push({ name: `current, ${HZ} Hz`, make: () => { const g = new current.QualityGovernor(); g.setDisplayHz(HZ); return g; } });
for (const v of args('variant')) {
  const [name, path] = v.split('='); const M = await load(resolve(path));
  policies.push({ name: `${name}, ${HZ} Hz`, make: () => { const g = new M.QualityGovernor(); g.setDisplayHz?.(HZ); return g; } });
}

// ---- measured costs: D3D11 show rows, both rounds averaged
const receipt = JSON.parse(readFileSync(resolve(ROOT, 'docs/perf/vulkan-phase0-results-2026-10.json'), 'utf8'));
const cases = new Map();
for (const row of receipt.rows) {
  if (row.backend !== 'd3d11' || row.job?.kind !== 'show' || !row.result?.frameMs) continue;
  const id = `${row.job.family}/${row.job.plate}`, size = row.job.height >= 2160 ? 2 : 1;
  const entry = cases.get(id) ?? {}; (entry[size] ??= []).push({ p50: row.result.frameMs.p50, p95: row.result.frameMs.p95, fps: row.result.fps, first: row.result.firstMs ?? 200 });
  cases.set(id, entry);
}
const mean = (list, key) => list.reduce((s, x) => s + x[key], 0) / list.length;
const costOf = (rows) => ({ p50: mean(rows, 'p50'), p95: mean(rows, 'p95'), fps: mean(rows, 'fps'), first: mean(rows, 'first') });
/** Each plate: its cost row per engine scale (1 = the 1920x1080 row, 2 = the 3840x2160 row). */
const SHOWS = [...cases].filter(([, e]) => e[1] && e[2]).map(([id, e]) => ({ id, 1: costOf(e[1]), 2: costOf(e[2]) }));
// Synthetic CPU-bound plates (the 1080p cost at both scales): what a step down does when pixels are not the bottleneck.
const CPU_BOUND = ['nerv/magi', 'nerv/alert', 'nerv/sync'].map(id => { const s = SHOWS.find(x => x.id === id); return { id: `cpu-bound ${id}`, 1: s[1], 2: s[1] }; });

// ---- deterministic randomness
function rng(seed) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, normal: () => { const u = Math.max(1e-12, next()), v = next(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); } };
}
const sigmaOf = (c) => Math.max(0.05, Math.log(Math.max(c.p95, c.p50 * 1.01) / c.p50) / 1.6449);
// Bounded like the measured histograms (docs/perf/gpu-srgb-fix-ab-2026-09-30.json: max 1.1-1.6 x p95, p99 within 1.4 x p95).
const sample = (c, r) => Math.min(c.p95 * TAIL, Math.max(0.1, c.p50 * Math.exp(sigmaOf(c) * r.normal())));

// ---- displays: the tier surfaces, engine scales and the work ladder the host feeds (src/mpc-host.ts showEngineWork)
const DISPLAYS = [['3840x2160', 3840, 2160], ['2560x1440', 2560, 1440], ['1920x1080', 1920, 1080]].map(([name, width, height]) => {
  const surfaces = current.FIXED_TIERS.map(tier => current.resolveRender({ kind: 'nerv', cssWidth: width, cssHeight: height, dpr: 1, tier }).render);
  const scales = surfaces.map(s => showScaleFor(s.width, s.height));
  return { name, tiers: current.FIXED_TIERS, surfaces, scales, ladder: scales.map(s => s * s) };
});

/** Pace one trace through a governor; `plates.every` ms per plate. `slack`: host time a reply needs before the tick that shows it. */
function pace({ seconds, hz, slack, seed, plates, display, governor }) {
  const r = rng(seed + SEED), tick = 1000 / hz, ticks = Math.round(seconds * 1000 / tick);
  const tierIndex = () => governor ? display.tiers.indexOf(governor.tier) : display.tiers.indexOf('high');
  let busyUntil = -Infinity, sentAt = 0, inFlight = false, frames = 0, plateIndex = -1, engineScale = 1, want = 1, streak = 0, pending = 0;
  let hitches = 0, changes = 0, pixelSum = 0, highTicks = 0;
  for (let k = 0; k < ticks; k++) {
    const now = k * tick, p = Number.isFinite(plates.every) ? Math.floor(now / plates.every) % plates.list.length : 0;
    if (p !== plateIndex) { plateIndex = p; engineScale = want = display.scales[tierIndex()]; streak = 0; }
    const plate = plates.list[plateIndex];
    if (inFlight && busyUntil <= now - slack) {
      inFlight = false; frames++;
      const rtt = busyUntil - sentAt;
      if (rtt > 50) hitches++;
      if (governor && governor.record(rtt, busyUntil, display.ladder)) changes++;
    }
    const t = tierIndex(), surface = display.surfaces[t];
    pixelSum += surface.width * surface.height; if (display.tiers[t] === 'high') highTicks++;
    if (!inFlight) {
      const target = display.scales[t];   // ShowScaleSwitch: follow a new scale after 20 consecutive requests, then rebuild once
      if (target !== engineScale) { if (target !== want) { want = target; streak = 0; } if (++streak >= 20) { engineScale = target; streak = 0; pending = plate[engineScale].first; } }
      else { want = engineScale; streak = 0; }
      const cost = pending > 0 ? pending : sample(plate[engineScale], r);
      pending = 0; sentAt = now; busyUntil = now + cost; inFlight = true;
    }
  }
  return { fps: frames / seconds, hitches, changes, megapixels: pixelSum / ticks / 1e6, highShare: highTicks / ticks };
}

// ---- calibrate the host slack so fixed-size pacing reproduces the measured D3D11 frame rates
let fit = null;
for (let slack = 0; slack <= 3.0001; slack += 0.25) {
  let err = 0, n = 0;
  for (const show of SHOWS) for (const scale of [1, 2]) {
    const one = { 1: show[scale], 2: show[scale] };
    const sim = pace({ seconds: 30, hz: 120, slack, seed: 11, plates: { list: [one], every: Infinity }, display: DISPLAYS[2], governor: null }).fps;
    err += (Math.log(sim) - Math.log(show[scale].fps)) ** 2; n++;
  }
  const rms = Math.sqrt(err / n);
  if (!fit || rms < fit.rms) fit = { slack, rms };
}
console.log(`Pacing model: host slack ${fit.slack.toFixed(2)} ms reproduces the measured D3D11 fps of ${SHOWS.length * 2} rows within ${(100 * (Math.exp(fit.rms) - 1)).toFixed(1)}% RMS at 120 Hz`);
console.log('Cells: fresh fps · mean output Mpx · share of time at High · tier changes · frames over 50 ms');

const sha = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const out = { hz: HZ, seconds: SECONDS, tail: TAIL, seed: SEED, sources: { current: sha(resolve(ROOT, 'src/render-resolution.ts')), ...(arg('baseline', null) ? { baseline: sha(resolve(arg('baseline'))) } : {}) }, slack: fit.slack, fitRmsLog: fit.rms, results: [] };
const cell = (res) => `${res.fps.toFixed(1)} · ${res.megapixels.toFixed(2)} · ${(100 * res.highShare).toFixed(0)}% · ${res.changes} · ${res.hitches}`;
for (const display of DISPLAYS) {
  console.log(`\n${display.name} display at ${HZ} Hz (engine scale by tier P/B/H: ${display.scales.slice(0, 3).join('/')}), ${SECONDS} s per plate`);
  console.log(['plate', ...policies.map(p => p.name)].join(' | '));
  const totals = policies.map(() => ({ logFps: 0, mpx: 0, n: 0 }));
  const row = (label, plates, seconds, seed, total) => {
    const res = policies.map(policy => pace({ seconds, hz: HZ, slack: fit.slack, seed, plates, display, governor: policy.make() }));
    res.forEach((x, i) => { out.results.push({ display: display.name, plate: label, policy: policies[i].name, ...x }); if (total) { totals[i].logFps += Math.log(x.fps); totals[i].mpx += x.megapixels; totals[i].n++; } });
    console.log([label, ...res.map(cell)].join(' | '));
  };
  for (const show of SHOWS) row(show.id, { list: [show], every: Infinity }, SECONDS, 7, true);
  console.log(['geomean fps · mean Mpx (all plates)', ...totals.map(t => `${Math.exp(t.logFps / t.n).toFixed(1)} · ${(t.mpx / t.n).toFixed(2)}`)].join(' | '));
  totals.forEach((t, i) => out.results.push({ display: display.name, plate: 'geomean', policy: policies[i].name, fps: Math.exp(t.logFps / t.n), megapixels: t.mpx / t.n }));
  // a show: every NERV plate for 16 s (8 bars at 120 BPM), in order, twice; the governor keeps its state across plates as the host does
  const nerv = SHOWS.filter(s => s.id.startsWith('nerv/'));
  row('NERV sequence (16 plates x 16 s, twice)', { list: nerv, every: 16000 }, nerv.length * 32, 9, false);
  for (const cpu of CPU_BOUND) row(cpu.id, { list: [cpu], every: Infinity }, SECONDS, 5, false);
}
if (JSON_OUT) { writeFileSync(resolve(JSON_OUT), JSON.stringify(out, null, 1)); console.log(`\nwrote ${resolve(JSON_OUT)}`); }
