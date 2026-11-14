// Probe every registered pass for the parameter keys its uniform writer reads.
//
// Bundled and run by tools/generate-pass-params.mjs, which writes the result to
// src/graph/pass-params.generated.ts (or, with --check, fails when that file is
// stale). The node editor draws one input socket per key, so "every key a pass
// reads has a spec" is enforced here rather than hoped for: a pass that starts
// reading a new key changes this output and the check goes red.
//
// How: each writer (and storage init, compute workgroups, vertex count) runs
// once with a params Proxy that records every key it touches. A key K is an
// alias of S when giving S a value stops the writer reading K (the V2 writers
// read a semantic name first and a generic one as the fallback).

import type { AudioSnapshot, LayerSpec, ParamValue, PassContext, PassDescriptor } from '../src/contracts.ts';
import { SOURCE_PASSES } from '../src/sources/index.ts';
import { OPERATOR_PASSES } from '../src/ops/index.ts';
import { PRESETS, LEGACY_PRESETS } from '../src/presets/index.ts';
import { LORENZ_DEFAULTS } from '../src/sources/lorenz.ts';
import { ROSSLER_DEFAULTS } from '../src/sources/rossler.ts';
import { THOMAS_DEFAULTS } from '../src/sources/thomas.ts';
import { HALVORSEN_DEFAULTS } from '../src/sources/halvorsen.ts';
import { CLIFFORD_DEFAULTS } from '../src/sources/clifford.ts';
import { DEJONG_DEFAULTS } from '../src/sources/dejong.ts';
import { GENERATIVE_DEFAULTS } from '../src/sources/generative.ts';
import { VISUAL_V2_SOURCE_DEFAULTS } from '../src/sources/visual-v2.ts';
import {
  DITHER_DEFAULTS, FEEDBACK_DEFAULTS, KALEIDO_DEFAULTS, MIRROR_DEFAULTS, POLAR_DEFAULTS, TILE_DEFAULTS, MODERN_FX_DEFAULTS,
} from '../src/ops/index.ts';
import {
  NEGATIVE_SPACE_DEFAULTS, DIFFRACTION_DEFAULTS, ENGRAVE_DEFAULTS, FOLDGLASS_DEFAULTS, RANK_STRETCH_DEFAULTS,
  RISO_DEFAULTS, EDGEFLOW_DEFAULTS, LENSFIELD_DEFAULTS, DROP_REST_DEFAULTS,
} from '../src/ops/visual-v2.ts';
import { TEMPORAL_V2_DEFAULTS } from '../src/ops/temporal-v2.ts';

type Table = Readonly<Record<string, ParamValue>>;
const GENERATIVE = ['particles', 'lissajous', 'reaction', 'voronoi', 'flowfield', 'heightmesh', 'hypercylinder', 'gridtunnel', 'dometunnel', 'pylons'];
const V2_SOURCES = ['phosphor-orbit', 'quasicrystal', 'magnetic-flux', 'spectral-loom', 'harmonic-knot', 'eclipse-corona', 'moire-portal', 'ink-vortex', 'signal-garden', 'spectral-cathedral'];
const MODERN = ['bloom', 'chromatic', 'displace', 'glitch', 'grade', 'crt', 'contour', 'neon', 'scanwarp'];
const DEFAULT_TABLES: Record<string, Table> = {
  lorenz: LORENZ_DEFAULTS, rossler: ROSSLER_DEFAULTS, thomas: THOMAS_DEFAULTS, halvorsen: HALVORSEN_DEFAULTS,
  clifford: CLIFFORD_DEFAULTS, dejong: DEJONG_DEFAULTS,
  ...Object.fromEntries(GENERATIVE.map((t) => [t, GENERATIVE_DEFAULTS as Table])),
  ...Object.fromEntries(V2_SOURCES.map((t) => [t, VISUAL_V2_SOURCE_DEFAULTS])),
  dither: DITHER_DEFAULTS as Table, feedback: FEEDBACK_DEFAULTS, kaleidoscope: KALEIDO_DEFAULTS,
  mirror: MIRROR_DEFAULTS, polar: POLAR_DEFAULTS, tile: TILE_DEFAULTS,
  ...Object.fromEntries(MODERN.map((t) => [t, MODERN_FX_DEFAULTS as Table])),
  'negative-space': NEGATIVE_SPACE_DEFAULTS, diffraction: DIFFRACTION_DEFAULTS, engrave: ENGRAVE_DEFAULTS,
  foldglass: FOLDGLASS_DEFAULTS, 'rank-stretch': RANK_STRETCH_DEFAULTS, riso: RISO_DEFAULTS, edgeflow: EDGEFLOW_DEFAULTS,
  lensfield: LENSFIELD_DEFAULTS, 'drop-rest': DROP_REST_DEFAULTS,
  'temporal-prism': TEMPORAL_V2_DEFAULTS, 'slit-memory': TEMPORAL_V2_DEFAULTS,
};

function probe(pass: PassDescriptor, given: Record<string, ParamValue> = {}): string[] {
  const seen = new Set<string>();
  const params = new Proxy(given, {
    get(t, key) { if (typeof key === 'string') seen.add(key); return typeof key === 'string' ? t[key] : undefined; },
    has(t, key) { if (typeof key === 'string') seen.add(key); return typeof key === 'string' && key in t; },
  });
  const zeros = new Float32Array(4096);
  const audio = {
    time: 0, level: 0, beat: 0, bands: { sub: 0, low: 0, mid: 0, high: 0, air: 0 }, pan: 0, width: 0, crest: 0, centroid: 0,
    flatness: 0, perceptualBands: new Float32Array(12), perceptualFlux: new Float32Array(12), waveform: zeros, spectrum: zeros,
    bandPan: zeros, spectrogram: zeros, spectrogramRow: 0, peaks: zeros,
  } as AudioSnapshot;
  const color = { l: 0.7, c: 0.1, h: 200, intensity: 1 };
  const ctx = {
    spec: { id: 'probe', type: pass.type, family: pass.family, params } as unknown as LayerSpec, params, progress: 1, opacity: 1,
    seed: 1, audio, palette: { name: 'probe', bg: color, primary: color, secondary: color, accent: color, ramp: [] }, color,
    time: 1, beats: 2, bars: 0.5, bpm: 120, dtBeats: 0.03, dtSeconds: 0.016, width: 640, height: 360, aspect: 16 / 9, frame: 1,
  } as unknown as PassContext;
  if (pass.writeUniforms) pass.writeUniforms(new Float32Array(pass.uniformFloats ?? 0), ctx);
  for (const s of pass.storage ?? []) {
    const bytes = s.bytes(params);
    if (s.init) s.init(new Float32Array(Math.ceil(Math.min(bytes, 1 << 22) / 4)), 1, params);
  }
  if (pass.compute) pass.compute.workgroups(ctx);
  if (pass.draw && pass.draw.kind === 'vertices') pass.draw.vertexCount(ctx);
  return [...seen].filter((k) => k !== 'constructor' && k !== 'toJSON' && k !== 'then');
}

const UNITS: readonly (readonly [string, string])[] = [['PerBeat', '/beat'], ['PerBar', '/bar'], ['Bars', 'bars'], ['Beats', 'beats'], ['Px', 'px'], ['Turns', 'turns']];
const LABELS: Record<string, readonly [string, string]> = {
  tauBeats: ['Trail length τ', 'beats'], rotTurnsPerBar: ['Rotation', 'turns/bar'], zoomPerBeat: ['Zoom', '/beat'],
  fLo: ['Low frequency', ''], fHi: ['High frequency', ''], simPerBeat: ['Sim steps', '/beat'],
  spinBars: ['Spin period', 'bars'], hueBars: ['Hue period', 'bars'], spinBeats: ['Spin period', 'beats'],
};
function humanize(key: string): { label: string; unit: string } {
  const fixed = LABELS[key];
  if (fixed) return { label: fixed[0], unit: fixed[1] };
  let k = key;
  let unit = '';
  for (const [suffix, u] of UNITS) {
    if (k.endsWith(suffix) && k.length > suffix.length) { k = k.slice(0, -suffix.length); unit = u; break; }
  }
  const words = k.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').toLowerCase().replace(/^rot /, 'rotation ');
  return { label: words.charAt(0).toUpperCase() + words.slice(1), unit };
}

// First value each (type, key) takes in the shipped presets: the kind and a
// sensible starting value when the pass has no exported default table.
const presetValues: Record<string, Record<string, ParamValue>> = {};
for (const preset of [...PRESETS, ...LEGACY_PRESETS]) {
  for (const layer of preset.layers) {
    const slot = (presetValues[layer.type] ??= {});
    for (const [k, v] of Object.entries(layer.params)) if (!(k in slot)) slot[k] = v;
  }
}

function softRange(v: ParamValue | null): [number, number] {
  if (typeof v !== 'number' || !Number.isFinite(v)) return [0, 1];
  if (v >= 0 && v < 1) return [0, 1];
  if (v === 1) return [0, 2];
  if (Number.isInteger(v) && v > 1) return [0, Math.max(4, v * 4)];
  const m = Math.max(1, Math.abs(v) * 2);
  return v < 0 ? [-m, m] : [0, m];
}

const out: Record<string, unknown> = {};
for (const pass of [...SOURCE_PASSES, ...OPERATOR_PASSES]) {
  const keys = probe(pass);
  const aliases: Record<string, string[]> = {};
  for (const key of keys) {
    const again = new Set(probe(pass, { [key]: 0.5 }));
    const dropped = keys.filter((k) => k !== key && !again.has(k));
    if (dropped.length) aliases[key] = dropped;
  }
  const aliasOf = new Set(Object.values(aliases).flat());
  const table = DEFAULT_TABLES[pass.type] ?? {};
  const seenValues = presetValues[pass.type] ?? {};
  const params = keys.filter((k) => !aliasOf.has(k)).map((key) => {
    const names = [key, ...(aliases[key] ?? [])];
    const fromTable = names.map((n) => table[n]).find((v) => v !== undefined);
    const fromPresets = names.map((n) => seenValues[n]).find((v) => v !== undefined);
    const def = fromTable ?? null;
    const sample = def ?? fromPresets ?? null;
    const kind = typeof sample === 'boolean' ? 'boolean' : typeof sample === 'string' ? 'text' : 'number';
    const vec = /^(.*)([XYZ])$/.exec(key);
    const vector = vec && keys.includes(`${vec[1]}X`) && keys.includes(`${vec[1]}Y`) ? vec[1] : undefined;
    const { label, unit } = humanize(key);
    const [softMin, softMax] = softRange(sample);
    return { key, label, unit, kind, default: def, aliases: aliases[key] ?? [], ...(vector !== undefined ? { vector } : {}), softMin, softMax };
  });
  out[pass.type] = {
    family: pass.family,
    input: pass.input ?? (pass.family === 'source' ? 'none' : 'accumulator'),
    usesAudio: Boolean(pass.usesAudio),
    history: pass.history ?? pass.family === 'feedback',
    params,
  };
}
process.stdout.write(JSON.stringify(out));
