// Dump the registries the node editor is built from, as plain JSON.
//
// Phase 0 of docs/design/NODE-STUDIO.md: the static mockups under
// docs/design/node-studio/ are drawn from THIS data, not from made-up names, so
// that what the owner judges is the real catalogue. Nothing here draws or
// renders; it imports the same registries `main.ts` registers and asks them
// what they are.
//
// Param keys are found by probing: each pass's uniform writer runs once with a
// params object that records every key it reads. That is the list a node's
// input sockets would show, and it is also the check phase 1 needs ("every key
// a pass reads has a descriptor").

import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AudioSnapshot, LayerSpec, ParamValue, PassContext, PassDescriptor } from '../../src/contracts.ts';
import { SOURCE_PASSES } from '../../src/sources/index.ts';
import { OPERATOR_PASSES } from '../../src/ops/index.ts';
import { BLEND_INFO, BLEND_ORDER } from '../../src/blend.ts';
import { DIVISIONS } from '../../src/clock.ts';
import { PRESETS, LEGACY_PRESETS, PRESET_BANK } from '../../src/presets/index.ts';
import { globalParamEntries, avsFieldParams } from '../../src/params/index.ts';
import { Layer, planStack, blendConstantFor } from '../../src/layers.ts';
import { createAvsEditorModel, parseAvsPreset, serializeAvsEditorModel, type AvsEditorNode } from '../../src/avs/index.ts';

import { LORENZ_DEFAULTS } from '../../src/sources/lorenz.ts';
import { ROSSLER_DEFAULTS } from '../../src/sources/rossler.ts';
import { THOMAS_DEFAULTS } from '../../src/sources/thomas.ts';
import { HALVORSEN_DEFAULTS } from '../../src/sources/halvorsen.ts';
import { CLIFFORD_DEFAULTS } from '../../src/sources/clifford.ts';
import { DEJONG_DEFAULTS } from '../../src/sources/dejong.ts';
import { GENERATIVE_DEFAULTS } from '../../src/sources/generative.ts';
import { VISUAL_V2_SOURCE_DEFAULTS } from '../../src/sources/visual-v2.ts';
import {
  DITHER_DEFAULTS, FEEDBACK_DEFAULTS, KALEIDO_DEFAULTS, MIRROR_DEFAULTS, POLAR_DEFAULTS, TILE_DEFAULTS,
  MODERN_FX_DEFAULTS,
} from '../../src/ops/index.ts';
import {
  NEGATIVE_SPACE_DEFAULTS, DIFFRACTION_DEFAULTS, ENGRAVE_DEFAULTS, FOLDGLASS_DEFAULTS, RANK_STRETCH_DEFAULTS,
  RISO_DEFAULTS, EDGEFLOW_DEFAULTS, LENSFIELD_DEFAULTS, DROP_REST_DEFAULTS,
} from '../../src/ops/visual-v2.ts';
import { TEMPORAL_V2_DEFAULTS } from '../../src/ops/temporal-v2.ts';

// The exported default tables, keyed by pass type. Passes without an exported
// table fall back to literals inside their uniform writers; phase 1 gives every
// key a descriptor so the editor can show those numbers too.
const DEFAULT_TABLES: Record<string, Readonly<Record<string, ParamValue>>> = {
  lorenz: LORENZ_DEFAULTS, rossler: ROSSLER_DEFAULTS, thomas: THOMAS_DEFAULTS, halvorsen: HALVORSEN_DEFAULTS,
  clifford: CLIFFORD_DEFAULTS, dejong: DEJONG_DEFAULTS,
  ...Object.fromEntries(['particles', 'lissajous', 'reaction', 'voronoi', 'flowfield', 'heightmesh', 'hypercylinder', 'gridtunnel', 'dometunnel', 'pylons'].map((t) => [t, GENERATIVE_DEFAULTS as Record<string, ParamValue>])),
  ...Object.fromEntries(['phosphor-orbit', 'quasicrystal', 'magnetic-flux', 'spectral-loom', 'harmonic-knot', 'eclipse-corona', 'moire-portal', 'ink-vortex', 'signal-garden', 'spectral-cathedral'].map((t) => [t, VISUAL_V2_SOURCE_DEFAULTS])),
  dither: DITHER_DEFAULTS as Record<string, ParamValue>, feedback: FEEDBACK_DEFAULTS, kaleidoscope: KALEIDO_DEFAULTS,
  mirror: MIRROR_DEFAULTS, polar: POLAR_DEFAULTS, tile: TILE_DEFAULTS,
  ...Object.fromEntries(['bloom', 'chromatic', 'displace', 'glitch', 'grade', 'crt', 'contour', 'neon', 'scanwarp'].map((t) => [t, MODERN_FX_DEFAULTS as Record<string, ParamValue>])),
  'negative-space': NEGATIVE_SPACE_DEFAULTS, diffraction: DIFFRACTION_DEFAULTS, engrave: ENGRAVE_DEFAULTS,
  foldglass: FOLDGLASS_DEFAULTS, 'rank-stretch': RANK_STRETCH_DEFAULTS, riso: RISO_DEFAULTS, edgeflow: EDGEFLOW_DEFAULTS,
  lensfield: LENSFIELD_DEFAULTS, 'drop-rest': DROP_REST_DEFAULTS,
  'temporal-prism': TEMPORAL_V2_DEFAULTS, 'slit-memory': TEMPORAL_V2_DEFAULTS,
};

function probeKeys(pass: PassDescriptor, given: Record<string, ParamValue> = {}): { keys: string[]; error?: string } {
  const seen = new Set<string>();
  const params = new Proxy(given, {
    get(t, key) { if (typeof key === 'string') seen.add(key); return typeof key === 'string' ? t[key] : undefined; },
    has(t, key) { if (typeof key === 'string') seen.add(key); return typeof key === 'string' && key in t; },
  });
  const zeros = new Float32Array(4096);
  const audio = {
    time: 0, level: 0, beat: 0, bands: { sub: 0, low: 0, mid: 0, high: 0, air: 0 }, pan: 0, width: 0,
    crest: 0, centroid: 0, flatness: 0, perceptualBands: new Float32Array(12), perceptualFlux: new Float32Array(12),
    waveform: zeros, spectrum: zeros, bandPan: zeros, spectrogram: zeros, spectrogramRow: 0, peaks: zeros,
  } as AudioSnapshot;
  const spec = { id: 'probe', type: pass.type, family: pass.family, params } as unknown as LayerSpec;
  const color = { l: 0.7, c: 0.1, h: 200, intensity: 1 };
  const ctx = {
    spec, params, progress: 1, opacity: 1, seed: 1, audio,
    palette: { name: 'probe', bg: color, primary: color, secondary: color, accent: color, ramp: [] },
    color, time: 1, beats: 2, bars: 0.5, bpm: 120, dtBeats: 0.03, dtSeconds: 0.016,
    width: 640, height: 360, aspect: 16 / 9, frame: 1,
  } as unknown as PassContext;
  try {
    if (pass.writeUniforms) pass.writeUniforms(new Float32Array(pass.uniformFloats ?? 0), ctx);
    for (const s of pass.storage ?? []) {
      const bytes = s.bytes(params);
      if (s.init) s.init(new Float32Array(Math.ceil(Math.min(bytes, 1 << 22) / 4)), 1, params);
    }
    if (pass.compute) pass.compute.workgroups(ctx);
    if (pass.draw && pass.draw.kind === 'vertices') pass.draw.vertexCount(ctx);
    return { keys: [...seen].filter((k) => k !== 'constructor' && k !== 'toJSON') };
  } catch (err) {
    return { keys: [...seen], error: String(err) };
  }
}

function describePass(pass: PassDescriptor) {
  const probe = probeKeys(pass);
  // A key K is an alias of S when giving S a value stops the writer reading K:
  // the V2 writers read a semantic name first and a generic one as fallback.
  const aliases: Record<string, string[]> = {};
  for (const key of probe.keys) {
    const again = new Set(probeKeys(pass, { [key]: 0.5 }).keys);
    const dropped = probe.keys.filter((k) => k !== key && !again.has(k));
    if (dropped.length) aliases[key] = dropped;
  }
  return {
    type: pass.type,
    family: pass.family,
    input: pass.input ?? (pass.family === 'source' ? 'none' : 'accumulator'),
    history: pass.history ?? pass.family === 'feedback',
    usesAudio: Boolean(pass.usesAudio),
    compute: Boolean(pass.compute),
    storage: (pass.storage ?? []).map((s) => s.label),
    draw: pass.draw?.kind ?? 'fullscreen',
    uniformFloats: pass.uniformFloats ?? 0,
    defaultResolutionScale: pass.defaultResolutionScale ?? null,
    paramKeys: probe.keys,
    aliases,
    defaults: DEFAULT_TABLES[pass.type] ?? null,
    probeError: probe.error ?? null,
  };
}

// Defaults as the shipped presets actually use them: first value seen per (type, key).
function presetDefaults() {
  const out: Record<string, Record<string, ParamValue>> = {};
  for (const preset of [...PRESETS, ...LEGACY_PRESETS]) {
    for (const layer of preset.layers) {
      const slot = (out[layer.type] ??= {});
      for (const [k, v] of Object.entries(layer.params)) if (!(k in slot)) slot[k] = v;
    }
  }
  return out;
}

const host = {
  patchParams() {}, readParam: (_t: string, _k: string, f: number) => f,
  post: { bloom: 0.6, exposure: 1, vignette: 0.3, grain: 0.1 },
  toggleKaleidoscopeMix() {}, toggleAutoPresets() {}, stepPreset() {}, randomPreset() {},
  toggleTransport() {}, skipBar() {},
};

function avsNode(node: AvsEditorNode): unknown {
  const inspection = node.inspection as Record<string, unknown>;
  const fields = avsFieldParams(node.inspection, node.path).map((f) => ({ ...f.descriptor, value: f.read(node.inspection) }));
  let detail: Record<string, unknown> = {};
  if (node.inspection.kind === 'effect-list') {
    detail = { settings: node.inspection.settings, code: node.inspection.code ? { init: node.inspection.code.init, frame: node.inspection.code.frame, enabled: node.inspection.code.enabled } : null };
  } else if ('config' in inspection) {
    detail = { config: JSON.parse(JSON.stringify(inspection.config, (_k, v) => (v instanceof Uint8Array ? `<${v.length} bytes>` : v))) };
  } else {
    detail = JSON.parse(JSON.stringify(inspection));
  }
  // Comment (21) payloads are a u32 length and windows-1252 text. Nothing in
  // src/ decodes them yet; the mockup shows them as canvas comment frames.
  if (node.effectId === 21 && node.payload.length >= 4) {
    const len = new DataView(node.payload.buffer, node.payload.byteOffset).getUint32(0, true);
    detail = { ...detail, text: new TextDecoder('windows-1252').decode(node.payload.subarray(4, 4 + len)).replace(/\0+$/, '') };
  }
  return {
    path: node.path, rendererName: node.rendererName, summary: node.summary, effectId: node.effectId, apeId: node.apeId,
    enabled: node.enabled, payloadBytes: node.payload.length, kind: node.inspection.kind, fields, detail,
    children: node.children.map(avsNode),
  };
}

function avsPreset(file: string) {
  const bytes = new Uint8Array(readFileSync(file));
  const model = createAvsEditorModel(parseAvsPreset(bytes));
  const round = serializeAvsEditorModel(model);
  const exact = round.length === bytes.length && round.every((b, i) => b === bytes[i]);
  return { file: file.replace(/^.*assets\//, 'assets/'), byteLength: bytes.length, roundTripExact: exact, clearEveryFrame: model.clearEveryFrame, nodes: model.nodes.map(avsNode) };
}

const editorModelSource = readFileSync(resolve('src/avs/editor-model.ts'), 'utf8');
const builtinNames = JSON.parse(
  '[' + (editorModelSource.match(/BUILTIN_RENDERER_NAMES = \[([\s\S]*?)\] as const/)?.[1] ?? '').replace(/'/g, '"').replace(/,\s*$/, '') + ']',
) as string[];

// The pass plan each shipped preset compiles to with every layer live: the
// renderer's own answer to "which nodes share a pass", shown on the nodes.
function presetPlans() {
  return Object.fromEntries(PRESETS.map((preset) => {
    const resolved = preset.layers.map((spec) => ({ layer: new Layer(spec, preset.seed), progress: 1, opacity: spec.opacity, blendConstant: blendConstantFor(spec) }));
    return [preset.name, planStack(resolved)];
  }));
}

const avsFiles = (process.env.AVS_SAMPLES ?? '').split('|').filter(Boolean);

const out = {
  note: 'Generated by tools/node-studio/dump-registry.mjs from the live registries. Do not hand-edit.',
  sources: SOURCE_PASSES.map(describePass),
  operators: OPERATOR_PASSES.map(describePass),
  presetDefaults: presetDefaults(),
  blends: BLEND_ORDER.map((m) => {
    const b = BLEND_INFO[m];
    return { mode: b.mode, label: b.label, description: b.description, implementation: b.implementation, readsDestination: b.readsDestination, perceptual: (b as { wgslIsPerceptual?: boolean }).wgslIsPerceptual ?? false };
  }),
  divisions: DIVISIONS,
  globals: globalParamEntries(host as never).map((e) => e.descriptor),
  presets: PRESETS,
  legacyPresetNames: LEGACY_PRESETS.map((p) => p.name),
  presetBank: PRESET_BANK,
  presetPlans: presetPlans(),
  avs: {
    builtinNames,
    collections: ['community-picks', 'winamp-5-picks'].map((name) => ({
      name, files: readdirSync(resolve('assets/avs-presets', name)).filter((f) => f.endsWith('.avs')).map((f) => f.slice(0, -4)).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })),
    })),
    samples: avsFiles.map(avsPreset),
  },
};

process.stdout.write(JSON.stringify(out, null, 1));
