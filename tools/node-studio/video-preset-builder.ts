// Native graph recipes and packaging. The renderer, graph schema and host remain shared.
// Reference images/audio are deliberately absent; source timestamps live in the manifest.
import type { BlendMode, LayerSpec, Palette, PaletteSlot, ParamValue } from '../../src/contracts.ts';
import { PRESET_VERSION } from '../../src/contracts.ts';
import { validate } from '../../src/preset.ts';
import { ALWAYS_ON, compileGraph, type PostKey } from '../../src/graph/compile.ts';
import { IDS, gateId, mixId, presetToGraph } from '../../src/graph/migrate.ts';
import { passType, specForStoredKey } from '../../src/graph/pass-params.ts';
import { parseGraph, serialiseGraph, type CommentFrame, type Graph, type GraphLink, type GraphNode, type GroupDef, type SocketRef, type SocketValue } from '../../src/graph/schema.ts';

export const BANK_FORMAT = 'aaavs-node-video-bank';
export const CAPTURE_DEFAULTS = { captureBpm: 128, captureTimes: [3, 7.5, 12] } as const;
export interface SourceRef { readonly url: string; readonly timeSec: number; readonly note: string; readonly setupId?: string }
export interface BankEntry {
  readonly id: string; readonly name: string; readonly pairId: string;
  readonly variant: 'reconstruction' | 'creative'; readonly graphFile: string;
  readonly summary: string; readonly sourceRefs: readonly SourceRef[];
  readonly gaps: readonly string[]; readonly tags: readonly string[];
  readonly visualStatus: 'draft' | 'captured' | 'owner-accepted';
  readonly captureBpm: number; readonly captureTimes: readonly number[];
  readonly flashMode: 'limit';
}
export interface BankManifest {
  readonly format: typeof BANK_FORMAT; readonly version: 1; readonly name: string;
  readonly defaults: typeof CAPTURE_DEFAULTS; readonly entries: readonly BankEntry[];
}
export interface NativeLayer {
  readonly id: string; readonly type: string; readonly label?: string;
  readonly params?: Readonly<Record<string, ParamValue>>; readonly palette?: PaletteSlot;
  readonly blend?: BlendMode; readonly opacity?: number; readonly resolutionScale?: number;
}
export interface NativeComposition {
  readonly id: string; readonly name: string; readonly seed: number; readonly palette: Palette;
  readonly layers: readonly NativeLayer[]; readonly signals?: readonly GraphNode[];
  readonly groups?: readonly GroupDef[]; readonly drives?: readonly GraphLink[];
  readonly post?: Partial<Record<PostKey, number>>; readonly frames?: readonly CommentFrame[];
  readonly note?: string;
}
export interface NativeBank { readonly manifest: BankManifest; readonly graphs: ReadonlyMap<string, Graph> }
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export const ref = (node: string, socket: string): SocketRef => ({ node, socket });
export const wire = (from: SocketRef, to: SocketRef): GraphLink => ({ from, to });

/** Accept only keys the actual pass writer reads; aliases remain supported for old graphs. */
export function nativeLayer(layer: NativeLayer): LayerSpec {
  const spec = passType(layer.type);
  if (!spec) throw new Error('Unknown native pass: ' + layer.type);
  for (const [key, value] of Object.entries(layer.params ?? {})) {
    const parameter = specForStoredKey(layer.type, key);
    if (!parameter) throw new Error(layer.id + ': unused parameter ' + key);
    if (parameter.kind === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) throw new Error(layer.id + ': ' + key + ' must be finite');
    if (parameter.kind === 'text' && typeof value !== 'string') throw new Error(layer.id + ': ' + key + ' must be text');
    if (parameter.kind === 'boolean' && typeof value !== 'boolean' && value !== 0 && value !== 1) throw new Error(layer.id + ': ' + key + ' must be boolean');
  }
  return {
    id: layer.id, type: layer.type, family: spec.family, params: clone(layer.params ?? {}),
    palette: layer.palette ?? 'primary', blend: layer.blend ?? (spec.input === 'accumulator' ? 'replace' : 'add'),
    opacity: layer.opacity ?? 1, enabled: true, resolutionScale: layer.resolutionScale ?? 1,
    trigger: clone(ALWAYS_ON.trigger), envelope: clone(ALWAYS_ON.envelope), anchor: ALWAYS_ON.anchor,
  };
}

/** A current-schema graph, compiled by the real compiler, with no alternate render path. */
export function composeNativeGraph(composition: NativeComposition): Graph {
  if (!/^[a-z0-9-]+$/.test(composition.id)) throw new Error('Composition id must be a public slug');
  const preset = validate({
    version: PRESET_VERSION, name: composition.name, seed: composition.seed,
    palette: clone(composition.palette), layers: composition.layers.map(nativeLayer),
  });
  const migrated = presetToGraph(preset), count = preset.layers.length;
  const labels = new Map(composition.layers.map(layer => [layer.id, layer.label ?? layer.type]));
  const positions = new Map(preset.layers.map((layer, i) => [layer.id, i]));
  const nodes = migrated.nodes.map((node): GraphNode => {
    const layer = preset.layers.find(item => item.id === node.id);
    if (layer) return { ...node, label: labels.get(node.id), x: 280 + positions.get(node.id)! * 250, y: 140, collapsed: true };
    const mixIndex = preset.layers.findIndex(item => mixId(item.id) === node.id);
    if (mixIndex >= 0) return { ...node, label: 'Mix ' + (mixIndex + 1), x: 300 + mixIndex * 250, y: 840, collapsed: true };
    const gateIndex = preset.layers.findIndex(item => gateId(item.id) === node.id);
    if (gateIndex >= 0) return { ...node, label: 'Hold', x: 280 + gateIndex * 250, y: 1040, collapsed: true };
    if (node.id === IDS.palette) return { ...node, label: 'Palette', x: 0, y: 100, collapsed: true };
    if (node.id === IDS.black) return { ...node, x: 0, y: 840 };
    if (node.id === IDS.post) return { ...node, label: 'Finish', x: 330 + count * 250, y: 840, inputs: { ...node.inputs, ...composition.post } };
    if (node.id === IDS.output) return { ...node, label: 'Protected output', x: 590 + count * 250, y: 840 };
    return node;
  });
  const graph: Graph = {
    ...migrated, nodes: [...nodes, ...clone(composition.signals ?? []).map(node => ({ ...node, y: node.y + 640 }))],
    links: [...migrated.links, ...clone(composition.drives ?? [])],
    groups: clone(composition.groups ?? []),
    frames: [
      { id: 'picture', label: 'Picture · ' + composition.name, note: composition.note ?? 'Native sources and operators; expand any node to edit.', x: -40, y: 40, w: 930 + count * 250, h: 1300, color: '#6864b8' },
      ...(composition.signals?.length ? [{ id: 'music', label: 'Music · editable musical groups', note: 'Absolute beat clock; no wall time and no accumulated parameter writes.', x: -40, y: 1380, w: 930 + count * 250, h: 780, color: '#569276' }] : []),
      ...clone(composition.frames ?? []),
    ],
    view: { x: 40, y: 40, zoom: Math.min(.8, 1250 / (count * 250 + 1000)) },
  };
  const result = compileGraph(graph, { forExport: true });
  if (!result.ok || result.lane !== 'native') throw new Error(composition.id + ': ' + (!result.ok ? result.errors.map(error => error.node + ' ' + error.message).join('; ') : 'not native'));
  return parseGraph(serialiseGraph(graph));
}
const target = (name: string, label: string, node: string, socket: string, value: SocketValue) =>
  ({ name, label, type: 'signal' as const, drivable: true, default: value, targets: [ref(node, socket)] });
export const MUSICAL_GROUPS: readonly GroupDef[] = [
  {
    id: 'video-accent', name: 'Musical accent', version: 1,
    interface: {
      inputs: [
        { name: 'division', label: 'Division', type: 'text', drivable: false, default: 'beat', targets: [{ node: 'pulse', path: ['division'] }] },
        target('attack', 'Attack (beats)', 'envelope', 'attack', .025),
        target('hold', 'Hold (beats)', 'envelope', 'hold', .08),
        target('release', 'Release (beats)', 'envelope', 'release', .6),
        target('low', 'Rest value', 'range', 'toMin', .8), target('high', 'Accent value', 'range', 'toMax', 1.2),
      ],
      outputs: [{ name: 'value', label: 'Value', type: 'signal', source: ref('range', 'result') }],
    },
    nodes: [
      { id: 'pulse', kind: 'sig:pulse', label: 'Musical pulse', x: 0, y: 40, inputs: {}, props: { division: 'beat', euclidK: 1, euclidN: 1, probability: 1, offsetSteps: 0 } },
      { id: 'envelope', kind: 'sig:envelope', x: 250, y: 40, inputs: { attack: .025, hold: .08, release: .6 }, props: {} },
      { id: 'range', kind: 'sig:map-range', x: 500, y: 40, inputs: { fromMin: 0, fromMax: 1, toMin: .8, toMax: 1.2 }, props: { clamp: true } },
    ],
    links: [wire(ref('pulse', 'trigger'), ref('envelope', 'trigger')), wire(ref('envelope', 'value'), ref('range', 'value'))],
    frames: [{ id: 'accent-body', label: 'Pulse → envelope → authored range', x: -30, y: 0, w: 780, h: 440, color: '#569276' }],
  },
  {
    id: 'video-sweep', name: 'Musical sweep', version: 1,
    interface: {
      inputs: [target('periodBars', 'Period (bars)', 'lfo', 'periodBars', 2), target('phase', 'Phase', 'lfo', 'phase', 0), target('low', 'Start', 'range', 'toMin', .08), target('high', 'End', 'range', 'toMax', 2.2)],
      outputs: [{ name: 'value', label: 'Value', type: 'signal', source: ref('range', 'result') }],
    },
    nodes: [
      { id: 'lfo', kind: 'sig:lfo', x: 0, y: 40, inputs: { periodBars: 2, phase: 0 }, props: { shape: 'saw' } },
      { id: 'range', kind: 'sig:map-range', x: 250, y: 40, inputs: { fromMin: 0, fromMax: 1, toMin: .08, toMax: 2.2 }, props: { clamp: true } },
    ],
    links: [wire(ref('lfo', 'value'), ref('range', 'value'))],
    frames: [{ id: 'sweep-body', label: 'Absolute bar phase → geometry range', x: -30, y: 0, w: 530, h: 410, color: '#569276' }],
  },
];

export function groupNode(id: string, group: string, inputs: Readonly<Record<string, SocketValue>>, x = 280, y = 780): GraphNode {
  const definition = MUSICAL_GROUPS.find(item => item.id === group);
  if (!definition) throw new Error('Unknown musical group: ' + group);
  return { id, kind: 'group:' + group, label: definition.name, x, y, collapsed: true, inputs, props: { groupVersion: 1 } };
}
export const palette = (name: string, hue: number, secondaryHue: number, accentHue: number): Palette => ({
  name, bg: { l: .02, c: .005, h: hue, intensity: 1 },
  primary: { l: .68, c: .23, h: hue, intensity: 1.7 },
  secondary: { l: .73, c: .19, h: secondaryHue, intensity: 1.35 },
  accent: { l: .88, c: .12, h: accentHue, intensity: 2.4 },
  ramp: [
    { at: 0, color: { l: .32, c: .12, h: hue, intensity: 1 } },
    { at: 1, color: { l: .80, c: .19, h: secondaryHue, intensity: 1.7 } },
  ],
});

interface Recipe {
  readonly id: string; readonly name: string; readonly times: readonly number[];
  readonly note: string; readonly creativeNote?: string; readonly sourceRefs?: readonly SourceRef[]; readonly gaps: readonly string[];
  readonly create: (creative: boolean) => Omit<NativeComposition, 'id' | 'name' | 'seed'>;
}
const SHORT_URL = 'https://www.youtube.com/watch?v=o4B2Ut7nciM';
const FIRST_URL = 'https://www.youtube.com/watch?v=Z0NIxY7svlM';
const fx = (id: string, type: string, params: Readonly<Record<string, ParamValue>>): NativeLayer => ({ id, type, params, label: type, blend: 'replace' });

/** Mitered vertices are the existing scope shader; 3/4/6/8 samples are real polygon outlines. */
function contours(segments: number, creative: boolean, count = 7): Pick<NativeComposition, 'layers' | 'signals' | 'drives' | 'groups'> {
  const layers: NativeLayer[] = [], signals: GraphNode[] = [], drives: GraphLink[] = [];
  for (let i = 0; i < count; i++) {
    const id = 'outline-' + (i + 1), control = 'travel-' + (i + 1);
    layers.push({ id, type: 'scope', label: segments + '-vertex contour ' + (i + 1), palette: i % 2 ? 'secondary' : 'primary', opacity: .80,
      params: { mode: 'circle', segments, radius: .2 + i * .22, gain: creative ? .12 : 0, centreX: 0, centreY: 0, thickness: creative ? .010 : .006, weightVar: .5, spinBeats: creative ? 128 : 1e9 } });
    signals.push(groupNode(control, 'video-sweep', { phase: i / count, periodBars: creative ? 4 : 2, low: .06, high: 2.0 }, 280 + i * 250));
    drives.push(wire(ref(control, 'value'), ref(id, 'radius')));
  }
  layers.push(fx('edges', 'chromatic', { strength: creative ? .16 : .09, radius: 1.2, amount: 1, mix: 1 }));
  if (creative) layers.push(fx('fold', 'mirror', { mode: 'fold', folds: segments * 2, spinTurnsPerBar: 1 / 32, softenPx: 1.1 }));
  return { layers, signals, drives, groups: MUSICAL_GROUPS };
}
const withAccent = (layers: readonly NativeLayer[], socket: SocketRef, creative: boolean) => ({
  layers, groups: MUSICAL_GROUPS,
  signals: [groupNode('accent', 'video-accent', { division: creative ? 'half' : 'beat', low: .65, high: creative ? 1.15 : .95 })],
  drives: [wire(ref('accent', 'value'), socket)],
});
const RECIPES: readonly Recipe[] = [
  {
    id: 'paired-arc-corridor', name: 'Paired arc corridor', times: [100],
    note: 'Two opposed arc walls, warm red/yellow contrast, receding luminous center.',
    gaps: ['Existing scopes draw complete contours: outer arcs crop at the canvas, but the source clip mask and red architecture are approximations.'],
    create: creative => {
      const layers: NativeLayer[] = [];
      for (let i = 0; i < 5; i++) for (const side of [-1, 1]) layers.push({
        id: 'arc-' + i + (side < 0 ? '-left' : '-right'), type: 'scope', label: (side < 0 ? 'Left' : 'Right') + ' arc ' + (i + 1),
        palette: i % 2 ? 'secondary' : 'primary', opacity: .75,
        params: { mode: 'circle', segments: 256, radius: .65 + i * .18, centreX: side * 1.0, centreY: 0, gain: creative ? .2 : .03, thickness: .007 + i * .0015, spinBeats: 128 },
      });
      layers.push({ id: 'core', type: 'eclipse-corona', palette: 'accent', params: { diskCenterX: 0, diskCenterY: 0, diskScale: .22, coronaGain: .9, rayDensity: .3, haloDetail: 1.8 } });
      if (creative) layers.push(fx('rotate', 'kaleidoscope', { segments: 4, rotBars: 64, mix: .8 }));
      return { ...withAccent(layers, ref('core', 'coronaGain'), creative), palette: palette('Warm corridor', creative ? 25 : 30, creative ? 250 : 95, 110), post: { bloom: .25, exposure: .8, vignette: .35, grain: .015 } };
    },
  },
  {
    id: 'orbital-dash-rings', name: 'Orbital dash rings', times: [500],
    note: 'Multiple separated cap rings surrounding a small bright center.',
    gaps: ['Radial caps are analytic wedges rather than independent dot sprites; the source core texture and exact ring counts differ.'],
    create: creative => {
      const layers: NativeLayer[] = [];
      for (let i = 0; i < 6; i++) layers.push({ id: 'ring-' + i, type: 'radialbars', label: 'Cap ring ' + (i + 1), palette: i % 2 ? 'secondary' : 'primary',
        params: { bars: 24 + i * 8, innerRadius: .14 + i * .18, reach: creative ? .09 : .012, bodyLevel: 0, capLevel: 1.2, capThickness: .005 + i * .0006, gap: .64, sweep: 1, centreX: 0, centreY: 0, spinBars: creative ? 8 + i * 4 : 64 } });
      layers.push({ id: 'core', type: 'eclipse-corona', palette: 'accent', params: { diskCenterX: 0, diskCenterY: 0, diskScale: .18, coronaGain: 1.1 } });
      return { ...withAccent(layers, ref('core', 'coronaGain'), creative), palette: palette('Orbital ink', creative ? 160 : 310, creative ? 40 : 245, 110), post: { bloom: .2, exposure: .85, vignette: .25, grain: .01 } };
    },
  },
  {
    id: 'radial-spoke-flight', name: 'Radial spoke flight', times: [200, 129],
    note: 'Separated radial luminous bars repeated through depth, with chromatic edges.',
    gaps: ['Radialbars draws wedges whose width expands with radius, rather than the reference independent rectangular sprites. Motion follows musical reaches rather than matching the video camera.'],
    create: creative => {
      const layers: NativeLayer[] = [];
      for (let i = 0; i < 5; i++) layers.push({ id: 'spokes-' + i, type: 'radialbars', label: 'Spoke depth ' + (i + 1), palette: i % 2 ? 'secondary' : 'primary', opacity: .85,
        params: { bars: creative ? 16 + i * 4 : 24, innerRadius: .10 + i * .29, reach: .15 + i * .04, gain: 2.6, gamma: .4, bodyLevel: 1.3, capLevel: .8, gap: .72, sweep: 1, centreX: 0, centreY: 0, spinBars: creative ? 8 : 64 } });
      layers.push(fx('edges', 'chromatic', { strength: creative ? .17 : .1, radius: 1.6, mix: 1 }));
      return { ...withAccent(layers, ref('spokes-2', 'reach'), creative), palette: palette('Spoke contrast', creative ? 55 : 310, creative ? 280 : 210, 110), post: { bloom: .25, exposure: .80, vignette: .15 } };
    },
  },
  {
    id: 'diamond-runway', name: 'Diamond runway', times: [203],
    note: 'A sequence of real four-vertex scope contours grows from a central vanishing point.',
    gaps: ['Straight four-vertex outlines preserve the motif, but corner rounding, source overlay debris and exact camera travel are absent. The long reference mirrored side rows and floor reflection are not reproduced.'],
    create: creative => ({ ...contours(4, creative), palette: palette('Diamond contrast', creative ? 55 : 220, creative ? 285 : 305, 110), post: { bloom: .22, exposure: .85, vignette: .2, grain: .015 } }),
  },
  {
    id: 'octagon-contours', name: 'Octagon contours', times: [13], sourceRefs: [{ url: FIRST_URL, timeSec: 13, setupId: 'nested-octagons', note: 'Verified first-cycle octagon setup' }],
    note: 'Eight-vertex luminous outlines at phase-offset radii form a nested contour corridor.',
    gaps: ['The reference modulates contour thickness, debris and color continuously; this study keeps editable geometric outlines and discrete palette roles.'],
    create: creative => ({ ...contours(8, creative), palette: palette('Octagon contrast', creative ? 160 : 295, creative ? 45 : 210, 110), post: { bloom: .22, exposure: .85, vignette: .20 } }),
  },
  {
    id: 'eightfold-star', name: 'Eightfold star', times: [400],
    note: 'A four-vertex contour field folded into eight angular sectors produces a star contour family.',
    gaps: ['This is a folded polygon study: exact alternating star radii and reference streak particles are not independently controllable with the current passes.'],
    create: creative => {
      const base = contours(4, false, 6);
      return { ...base, layers: [...base.layers, fx('star-fold', 'kaleidoscope', { segments: creative ? 12 : 8, rotBars: creative ? 32 : 128, mix: 1 })],
        palette: palette('Star contrast', creative ? 25 : 300, creative ? 170 : 230, 110), post: { bloom: .25, exposure: .8, vignette: .2 } };
    },
  },
  {
    id: 'barcode-hourglass', name: 'Barcode hourglass', times: [1404],
    note: 'Pinched wire-cage geometry with mirrored bars and an audio-fed moving scan band.',
    gaps: ['The cage uses curved longitude wires rather than clipped rectangular barcode strips; the reference tile tunnel and exact camera are absent.'],
    create: creative => {
      const layers: NativeLayer[] = [
        { id: 'cage', type: 'hypercylinder', label: 'Pinched barcode cage', params: { scale: 1, density: creative ? 1.1 : 2.4, detail: creative ? 2.2 : .7, spread: .9, speed: creative ? .5 : .25, amount: 1.5 } },
        fx('symmetry', 'mirror', { mode: 'horizontal', posX: .5, softenPx: 1 }),
        fx('edges', 'chromatic', { strength: .07, radius: 1.2, mix: .8 }),
      ];
      if (creative) layers.push(fx('panel-repeat', 'tile', { cols: 2, rows: 1, colsJitter: 0, rowsJitter: 0, rotateDrift: .125, breathe: .03, mix: .55 }));
      return { ...withAccent(layers, ref('cage', 'amount'), creative), palette: palette('Barcode contrast', creative ? 85 : 225, creative ? 270 : 315, 110), post: { bloom: .2, exposure: .85, vignette: .2 } };
    },
  },
  {
    id: 'dark-vortex', name: 'Dark vortex', times: [1100],
    note: 'Sparse luminous logarithmic filaments circulate around a dark core.',
    gaps: ['The existing vortex has a bounded subject mask; the reference full-frame soft vortex and exact shaded circle are approximated.'],
    create: creative => {
      const layers: NativeLayer[] = [
        { id: 'vortex', type: 'ink-vortex', label: 'Logarithmic filaments', params: { inkGain: 1.2, vortexScale: 1.35, filamentDensity: creative ? 1.5 : .375, curlDetail: creative ? 2.4 : 1.1, vortexCenterX: 0, vortexCenterY: 0, filamentThickness: .85, evolutionPeriodBars: 2 } },
        { id: 'rim', type: 'eclipse-corona', label: 'Dark-center rim', palette: 'secondary', opacity: .60, params: { diskScale: .60, diskCenterX: 0, diskCenterY: 0, rayDensity: .2, coronaGain: .55, haloDetail: 1.4 } },
      ];
      if (creative) layers.push(fx('unfold', 'polar', { direction: 'unwrap', zoom: .7, spinTurnsPerBar: 1 / 32, centreX: .5, centreY: .5 }));
      return { ...withAccent(layers, ref('vortex', 'inkGain'), creative), palette: palette('Vortex ink', creative ? 65 : 270, creative ? 165 : 310, 110), post: { bloom: .22, exposure: .75, vignette: .35, grain: .02 } };
    },
  },
];


const LONG_SETUPS: readonly [string, string, number][] = [
  ['rainbow-line-grid', 'Rainbow line grid', 1.75], ['nested-octagons', 'Nested octagons', 13],
  ['wavy-contours', 'Wavy contours', 28], ['broken-orbit-rotor', 'Broken orbit rotor', 41.75],
  ['dense-circular-radar', 'Dense circular radar', 53], ['concentric-rings', 'Concentric rings', 68.3],
  ['cyan-triangle-stack', 'Cyan triangle stack', 82.4], ['dot-wall-stage', 'Dot wall stage', 90.75],
  ['rounded-diamonds', 'Rounded diamonds', 102.3], ['radial-laser-star', 'Radial laser star', 117.7],
  ['radial-streak-tunnel', 'Radial streak tunnel', 130.75], ['pink-crescent-horizon', 'Pink crescent horizon', 140.75],
  ['square-doorway-corridor', 'Square doorway corridor', 150.75], ['triangular-chaos-tunnel', 'Triangular chaos tunnel', 160.75],
  ['barcode-hourglass', 'Barcode hourglass', 170.75], ['segmented-hex-corridor', 'Segmented polygon corridor', 186.5],
  ['dark-metal-triangle', 'Dark metal triangle', 210.75], ['split-red-blue-beams', 'Split red blue beams', 220.75],
  ['barcode-square-corridor', 'Barcode square corridor', 230.75], ['coloured-crescent-vortex', 'Coloured crescent vortex', 243.8],
  ['blue-polygon-iris', 'Blue polygon iris', 263.3], ['angular-spike-tunnel', 'Angular spike tunnel', 277.05],
  ['red-cyan-polygon-iris', 'Red cyan polygon iris', 285.6], ['mirrored-diamond-runway', 'Mirrored diamond runway', 300.75],
  ['light-pillars', 'Light pillars', 310.75], ['random-wire-triangles', 'Random wire triangles', 320.57],
  ['horizontal-stripe-corridor', 'Horizontal stripe corridor', 329.75], ['rounded-triangle-contours', 'Rounded triangle contours', 341],
  ['kaleidoscopic-triangle', 'Kaleidoscopic triangle', 357.5], ['flowing-rainbow-ribbons', 'Flowing rainbow ribbons', 376],
];
export const LONG_SETUP_IDS = LONG_SETUPS.map(item => item[0]);
const SHARED_RECIPES: Readonly<Record<string, string>> = {
  'nested-octagons': 'octagon-contours', 'dense-circular-radar': 'orbital-dash-rings',
  'radial-streak-tunnel': 'radial-spoke-flight', 'barcode-hourglass': 'barcode-hourglass',
  'mirrored-diamond-runway': 'diamond-runway',
};
const REMIX_NOTES: Readonly<Record<string, string>> = {
  'paired-arc-corridor': 'Fold the opposed warm arcs into a four-sector architectural flower; half-note accents illuminate its central corona.',
  'orbital-dash-rings': 'Let traveling cap rings drift over an independent spectrum loom; bar accents illuminate the weave while the half-note core breathes.',
  'radial-spoke-flight': 'Fly unequal spoke rings above a resonant grid floor; bar accents bend the floor while half-note accents extend the spokes.',
  'diamond-runway': 'Rotate an eight-fold mirror over a slower diamond flight; small waveform bends turn rigid gates into a resonant corridor.',
  'octagon-contours': 'Let a separately bar-accented phosphor orbit answer the waveform-flexing octagons inside a sixteen-fold reflected observatory.',
  'eightfold-star': 'Grow a twelve-sector rotating contour flower around an independent bar-accented corona crown while phase-offset contours continue their two-bar flight.',
  'barcode-hourglass': 'Repeat the pinched cage as two drifting panels and accent its ink on half notes, creating a changing double-stage aperture.',
  'dark-vortex': 'Unwrap the log spiral into a slowly rolling horizontal field; half-note ink accents reveal its filament flow.',
};
const SOFTEN = (creative: boolean) => fx('lens', 'lensfield', { lensMix: .85, lensRadius: creative ? 4 : 2.5, refractionStrength: creative ? 1.7 : .65, refractionMix: 1, rimDefinition: .4, centreX: 0, centreY: 0 });
function geometry(sides: number, creative: boolean, count = 7, gain = 0): Pick<NativeComposition, 'layers' | 'signals' | 'drives' | 'groups'> {
  const base = contours(sides, creative, count);
  return { ...base, layers: base.layers.map(layer => layer.type === 'scope' ? { ...layer, params: { ...layer.params, gain: creative ? Math.max(gain, .12) : gain } } : layer) };
}
function breatheGeometry(sides: number, creative: boolean, hue: number, alternate: number): Omit<NativeComposition, 'id' | 'name' | 'seed'> {
  const base = geometry(sides, creative, 3);
  const sweep = clone(MUSICAL_GROUPS.find(group => group.id === 'video-sweep')!);
  const definition: GroupDef = { ...sweep, id: 'video-breathe', name: 'Musical aperture', nodes: sweep.nodes.map(node => node.id === 'lfo' ? { ...node, props: { shape: 'triangle' } } : node) };
  return { ...base, signals: base.signals?.map((node, i) => ({ ...node, kind: 'group:video-breathe', label: 'Musical aperture', inputs: { phase: i * .12, periodBars: creative ? 4 : 2, low: .15 + i * .18, high: .5 + i * .25 } })),
    groups: [...MUSICAL_GROUPS, definition], layers: [...base.layers, SOFTEN(creative)],
    palette: palette('Iris contrast', hue, alternate, 105), post: { bloom: .24, exposure: .78, vignette: .25 } };
}
function radialStudy(creative: boolean, broken: boolean, laser = false): Omit<NativeComposition, 'id' | 'name' | 'seed'> {
  const layers: NativeLayer[] = [];
  for (let i = 0; i < (laser ? 3 : 7); i++) layers.push({
    id: 'rotor-' + i, type: 'radialbars', label: laser ? 'Beam fan ' + (i + 1) : 'Broken orbit ' + (i + 1), palette: i % 2 ? 'secondary' : 'primary',
    params: { bars: laser ? 12 + i * 6 : 30 + i * 7, innerRadius: laser ? .12 + i * .20 : .12 + i * .14,
      reach: laser ? 1.2 : .008, bodyLevel: laser ? 1.4 : 0, capLevel: laser ? .2 : 1.2,
      capThickness: laser ? .003 : .009, sweep: broken ? .72 : 1, gap: laser ? .94 : .48,
      weightVar: .25, centreX: 0, centreY: 0, spinBars: creative ? 8 + i * 4 : 32 + i * 4, gain: 2.4, gamma: .4 },
  });
  if (laser) layers.unshift({ id: 'wires', type: 'gridtunnel', label: 'Crossing-wire background', opacity: .18, palette: 'secondary', params: { density: 1.7, detail: 2, speed: .25, amount: .8 } });
  if (creative) layers.push(fx('fold', 'mirror', { mode: 'fold', folds: laser ? 6 : 4, spinTurnsPerBar: 1 / 32, softenPx: 1.2 }));
  return { ...withAccent(layers, ref(laser ? 'rotor-1' : 'rotor-3', laser ? 'reach' : 'capLevel'), creative),
    palette: palette('Rotor contrast', broken ? 100 : 310, creative ? 25 : 230, 100), post: { bloom: .24, exposure: .8, vignette: .2 } };
}
function lightStage(creative: boolean, dots: boolean): Omit<NativeComposition, 'id' | 'name' | 'seed'> {
  const layers: NativeLayer[] = [
    { id: 'floor', type: 'wavegrid', label: 'Perspective floor', palette: 'secondary', opacity: .35, params: { amp: .10, rows: 32, cols: 20, horizon: -.08, thickness: .009, fog: .2, travelBeats: 4 } },
    { id: 'wall', type: dots ? 'particles' : 'pylons', label: dots ? 'Seeded dot matrix' : 'Spectrum pillars', palette: 'primary', opacity: .9,
      params: dots ? { amount: 1.5, density: 1.7, scale: 1.6, spread: .15, speed: .25 } : { amount: 1.9, density: 1.6, detail: 1.6, spread: 1, speed: .25 } },
  ];
  if (creative) layers.push(fx('surround', dots ? 'polar' : 'kaleidoscope', dots ? { direction: 'wrap', zoom: .7, spinTurnsPerBar: 1 / 16 } : { segments: 6, rotBars: 64, mix: .55 }));
  return { ...withAccent(layers, ref('wall', 'amount'), creative), palette: palette(dots ? 'Dot stage' : 'Pillar stage', creative ? 160 : 230, creative ? 30 : 310, 100), post: { bloom: .22, exposure: .8, vignette: .22 } };
}
function rainbowGrid(creative: boolean): Omit<NativeComposition, 'id' | 'name' | 'seed'> {
  const layers: NativeLayer[] = [], signals: GraphNode[] = [], drives: GraphLink[] = [];
  // Explicit horizontal lines answer the registered loom's vertical warp field.
  // Neither line family depends on waveform amplitude to remain visible.
  for (let i = 0; i < 15; i++) {
    const id = 'cross-line-' + i, control = 'line-travel-' + i;
    layers.push({ id, type: 'scope', label: 'Horizontal lattice rail ' + (i + 1), palette: (['primary', 'secondary', 'accent'] as const)[i % 3],
      params: { mode: 'line', segments: 128, gain: creative ? .12 : 0, spread: 1.18, centreX: 0, centreY: -1.15 + i * 2.3 / 15, thickness: .012, window: .20, weightVar: .15 } });
    signals.push(groupNode(control, 'video-sweep', { phase: i / 15, periodBars: creative ? 4 : 2, low: -1.15, high: 1.15 }, 280 + i * 250));
    drives.push(wire(ref(control, 'value'), ref(id, 'centreY')));
  }
  for (let i = 0; i < 3; i++) layers.push({ id: 'warp-' + i, type: 'spectral-loom', label: 'Vertical lattice rails ' + (i + 1), palette: (['primary', 'secondary', 'accent'] as const)[i], opacity: .48,
    params: { loomScale: 4, loomCenterX: (i - 1) * .08, loomCenterY: 0, warpDensity: .10 + i * .05, weftDensity: .10, threadThickness: .60, stereoSpread: .05, weavePeriodBars: 8 + i * 8, loomGain: 1.7 } });
  signals.push(groupNode('crossing-accent', 'video-accent', { division: creative ? 'half' : 'beat', low: 1.2, high: 1.8 }, 4300));
  drives.push(wire(ref('crossing-accent', 'value'), ref('warp-1', 'loomGain')));
  if (creative) layers.push(fx('panel', 'tile', { cols: 2, rows: 2, colsJitter: 1, rowsJitter: 0, division: '2bar', rotateSteps: 4, rotateChance: 1, breathe: .03, scaleJitter: .05, mix: .85 }));
  return { layers, signals, drives, groups: MUSICAL_GROUPS, palette: palette('Three-color crossing rails', 25, 190, 300), post: { bloom: .22, exposure: .72, vignette: .15 } };
}
function wavyContours(creative: boolean): Omit<NativeComposition, 'id' | 'name' | 'seed'> {
  const layers: NativeLayer[] = [], signals: GraphNode[] = [], drives: GraphLink[] = [];
  for (let i = 0; i < 6; i++) {
    const id = 'lobe-' + i, control = 'lobe-travel-' + i;
    const params = { orbitCenterX: 0, orbitCenterY: 0, orbitScale: .35 + i * .60, harmonicDetail: .1, waveformBend: creative ? .75 : .25, orbitPeriodBars: creative ? 8 : 4, traceThickness: 2.4, orbitGain: 1.25 };
    layers.push({ id: id + '-shoulder', type: 'phosphor-orbit', label: 'Three-lobe shoulder ' + (i + 1), palette: i % 2 ? 'secondary' : 'primary', opacity: .24, params: { ...params, traceThickness: 6 } },
      { id, type: 'phosphor-orbit', label: 'Three-lobe contour ' + (i + 1), palette: i % 2 ? 'secondary' : 'primary', opacity: .92, params });
    signals.push(groupNode(control, 'video-sweep', { phase: i / 6, periodBars: creative ? 4 : 2, low: .18, high: 4 }, 280 + i * 500));
    drives.push(wire(ref(control, 'value'), ref(id, 'orbitScale')), wire(ref(control, 'value'), ref(id + '-shoulder', 'orbitScale')));
  }
  if (creative) layers.push(fx('specimen-fold', 'mirror', { mode: 'fold', folds: 8, spinTurnsPerBar: 1 / 32, softenPx: 1.1 }));
  return { layers, signals, drives, groups: MUSICAL_GROUPS, palette: palette('Harmonic lobed rings', 280, 165, 35), post: { bloom: .2, exposure: .78, vignette: .2 } };
}
function pillarCorridor(creative: boolean): Omit<NativeComposition, 'id' | 'name' | 'seed'> {
  const layers: NativeLayer[] = [
    { id: 'floor', type: 'wavegrid', label: 'Quiet reflective corridor floor', palette: 'accent', opacity: .28, params: { amp: .035, rows: 24, cols: 14, horizon: -.45, thickness: .025, fog: .04, travelBeats: 4 } },
    { id: 'depth', type: 'spectral-cathedral', label: 'Perspective column depth', palette: 'secondary', opacity: .18, params: { frameScale: 2.5, cathedralGain: .65, bayDensity: .1, columnDetail: .25, architectureThickness: .45, horizonCenterX: 0, horizonCenterY: -.18, travelPeriodBars: 8 } },
  ];
  for (let i = 0; i < 3; i++) layers.push({ id: 'pillars-' + i, type: 'spectral-loom', label: 'Separated tall light tubes ' + (i + 1), palette: (['primary', 'secondary', 'accent'] as const)[i], opacity: .65,
    params: { loomCenterX: (i - 1) * .12, loomCenterY: 1.4, loomScale: 3.2, warpDensity: .10 + i * .05, weftDensity: .10, threadThickness: .55, stereoSpread: .05, weavePeriodBars: 8 + i * 8, loomGain: 1.2 } });
  const signals = [groupNode('pillar-light', 'video-accent', { division: creative ? 'half' : 'beat', attack: .06, hold: .18, release: .9, low: .8, high: 1.7 }, 280)];
  const drives = layers.filter(layer => layer.id.startsWith('pillars-')).map(layer => wire(ref('pillar-light', 'value'), ref(layer.id, 'loomGain')));
  if (creative) layers.push(fx('surround', 'kaleidoscope', { segments: 6, rotBars: 64, mix: .55 }));
  return { layers, signals, drives, groups: MUSICAL_GROUPS, palette: palette('Distributed pillar light', creative ? 160 : 25, creative ? 30 : 230, 190), post: { bloom: .22, exposure: .75, vignette: .22 } };
}
function triangleScatter(creative: boolean): Omit<NativeComposition, 'id' | 'name' | 'seed'> {
  const layers: NativeLayer[] = [], signals: GraphNode[] = [], drives: GraphLink[] = [];
  for (let i = 0; i < 9; i++) {
    const id = 'triangle-' + i;
    layers.push({ id, type: 'scope', label: 'Seeded triangle ' + (i + 1), palette: i % 2 ? 'secondary' : 'primary', opacity: .65,
      params: { mode: 'circle', segments: 3, gain: 0, radius: .16 + i * .055, centreX: (i % 3 - 1) * .7, centreY: (Math.floor(i / 3) - 1) * .45, thickness: .0035, spinBeats: 64 + i * 16 } });
    const random = 'position-' + i, range = 'map-' + i;
    signals.push({ id: random, kind: 'sig:random', label: 'Seeded position', x: 280 + i * 250, y: 780, collapsed: true, inputs: { periodBeats: creative ? 4 : 16 }, props: {} },
      { id: range, kind: 'sig:map-range', label: 'Horizontal range', x: 280 + i * 250, y: 920, collapsed: true, inputs: { fromMin: 0, fromMax: 1, toMin: -1.25, toMax: 1.25 }, props: { clamp: true } });
    drives.push(wire(ref(random, 'value'), ref(range, 'value')), wire(ref(range, 'result'), ref(id, 'centreX')));
  }
  if (creative) layers.push(fx('shards', 'kaleidoscope', { segments: 6, rotBars: 64, mix: .7 }));
  return { layers, signals, drives, groups: MUSICAL_GROUPS, palette: palette('Wire tangle', 205, 40, 300), post: { bloom: .18, exposure: .8, vignette: .25 } };
}
function ribbonFlow(creative: boolean): Omit<NativeComposition, 'id' | 'name' | 'seed'> {
  const layers: NativeLayer[] = [], signals: GraphNode[] = [], drives: GraphLink[] = [];
  for (let bundle = 0; bundle < 3; bundle++) for (let trail = 0; trail < 4; trail++) {
    const id = 'trail-' + bundle + '-' + trail;
    layers.push({ id, type: 'scope', label: 'Parallel light trail ' + (bundle + 1) + '.' + (trail + 1), palette: (['primary', 'secondary', 'accent'] as const)[bundle], opacity: .72,
      params: { mode: 'line', segments: 512, centreX: 0, centreY: (bundle - 1) * .57 + (trail - 1.5) * .035, gain: creative ? .42 : .32, spread: 1.2, thickness: .007, window: .22, weightVar: .12 } });
  }
  const accent = groupNode('trail-accent', 'video-accent', { division: creative ? 'half' : 'beat', attack: .06, hold: .15, release: 1, low: .006, high: .011 });
  signals.push(accent); drives.push(wire(ref('trail-accent', 'value'), ref('trail-1-1', 'thickness')));
  if (creative) layers.push(fx('weave', 'mirror', { mode: 'fold', folds: 4, spinTurnsPerBar: 1 / 64, softenPx: 1 }));
  return { layers, signals, drives, groups: MUSICAL_GROUPS, palette: palette('Parallel rainbow light trails', 35, 155, 285), post: { bloom: .2, exposure: .72, vignette: .15 } };
}
function longRecipe(id: string, name: string, time: number, note: string, remix: string, gaps: string[], create: Recipe['create']): Recipe {
  return { id, name, times: [time], sourceRefs: [{ url: FIRST_URL, timeSec: time, note: 'Verified first-cycle setup', setupId: id }], note, creativeNote: remix, gaps, create };
}
const ADDITIONAL_RECIPES: readonly Recipe[] = [
  longRecipe('rainbow-line-grid', 'Rainbow line grid', 1.75, 'Bright horizontal scope rails cross full-frame vertical warp lines; phase-offset rows translate through a three-colour lattice.', 'Make the horizontal rails bend with audio and re-panel their crossings on two-bar boundaries; a half-note accent lights the independent vertical field.', ['The explicit crossing rails preserve a luminous lattice, but the native warp has restrained curvature; free 3D plane transforms, continuous per-line rainbow gradients and intersection flares are absent.'], rainbowGrid),
  longRecipe('wavy-contours', 'Wavy contours', 28, 'Six nested neon contours combine a procedural three-lobe harmonic with a smaller two-lobe wave; independent radius sweeps keep their flight visible in quiet audio.', 'Fold the harmonic lobes into an eight-sector specimen while four-bar flight and stronger waveform bend create a different resonant silhouette.', ['The existing phosphor orbit supplies a fixed three-plus-two harmonic, not the source continuously changing two-to-four-lobe SDF; exact contour phase and per-ring gradients remain absent.'], wavyContours),
  longRecipe('broken-orbit-rotor', 'Broken orbit rotor', 41.75, 'Incomplete annular cap bands counter-rotate around a central void.', 'Fold the broken rotors across four moving axes and place slower accents on cap brightness.', ['Radial sweep gives real missing ring sectors, but rectangular ticks and independently controlled arc masks differ from the reference.'], creative => radialStudy(creative, true)),
  longRecipe('concentric-rings', 'Concentric rings', 68.3, 'A frontal field of thin complete rings grows through evenly staggered musical phases.', 'Add restrained waveform bends and a slow rotating mirror so the circle field becomes a breathing lens.', ['The source has continuous thickness/color modulation; this study uses discrete palette slots and phase-offset radius sweeps.'],
    creative => ({ ...geometry(192, creative, 8), palette: palette('Frontal circles', 30, 200, 310), post: { bloom: .20, exposure: .8, vignette: .2 } })),
  longRecipe('cyan-triangle-stack', 'Cyan triangle stack', 82.4, 'Seven true three-vertex contours cross the vanishing point as their radii advance.', 'Rotate a six-fold reflection through waveform-flexing triangles, replacing rigid flight with a resonant crystalline gate.', ['Current polygon scopes have no per-instance 3D projection; the reference triangle tilts and depth camera are approximated.'],
    creative => ({ ...geometry(3, creative), palette: palette('Cyan gates', 205, 180, 310), post: { bloom: .22, exposure: .8, vignette: .25 } })),
  longRecipe('dot-wall-stage', 'Dot wall stage', 90.75, 'A seeded dot matrix appears above a receding low grid floor as a two-layer stage.', 'Wrap the stage into a rotating polar amphitheater while half-note accents light its matrix.', ['Particles supplies a planar procedural dot lattice, not a projected curved matrix wall; independent elliptic floor rings and per-dot hues are absent.'], creative => lightStage(creative, true)),
  longRecipe('rounded-diamonds', 'Rounded diamonds', 102.3, 'Four-vertex contour flights pass through a large soft refractive lens.', 'Let the diamond outlines flex with audio and a moving eight-fold mirror; a larger lens refracts the central aperture.', ['Lens refraction softens a limited region; it does not provide exact rounded-diamond SDF corners.'],
    creative => ({ ...geometry(4, creative, 7), layers: [...geometry(4, creative, 7).layers!, SOFTEN(creative)], palette: palette('Rounded diamonds', 280, 70, 190), post: { bloom: .25, exposure: .78, vignette: .2 } })),
  longRecipe('radial-laser-star', 'Radial laser star', 117.7, 'Three narrow radial beam fans cross a quiet procedural wire tunnel.', 'Move a six-fold mirror through the beam field while half-note reach accents oppose the wire grid clock.', ['Analytic wedges widen with radius; the reference straight rectangular beam fans and independently placed crossing wires are approximated.'], creative => radialStudy(creative, false, true)),
  longRecipe('pink-crescent-horizon', 'Pink crescent horizon', 140.75, 'A low-framed pink corona arc sits over a quiet reflective grid with smaller orbit accents.', 'Mirror the off-center arc into an asymmetric pink lens stage and accent its rim on half notes.', ['The large corona is cropped by the canvas rather than an explicit crescent mask; reference haze, projected ellipses and oblique camera differ.'],
    creative => {
      const layers: NativeLayer[] = [
        { id: 'floor', type: 'wavegrid', label: 'Low horizon', palette: 'secondary', opacity: .22, params: { rows: 24, cols: 14, amp: .05, horizon: -.5, thickness: .008, fog: .2 } },
        { id: 'crescent', type: 'eclipse-corona', label: 'Cropped corona arc', params: { diskCenterX: -.3, diskCenterY: -.8, diskScale: 3.1, rayDensity: .1, coronaGain: .9, haloDetail: 2.7 } },
        { id: 'orbit', type: 'scope', label: 'Upper ellipse approximation', palette: 'accent', opacity: .3, params: { mode: 'circle', segments: 128, radius: .25, centreX: .5, centreY: .35, gain: .1, thickness: .006 } },
      ];
      if (creative) layers.push(fx('arc-reflection', 'mirror', { mode: 'horizontal', posX: .4, flip: true, softenPx: 1.2 }));
      return { ...withAccent(layers, ref('crescent', 'coronaGain'), creative), palette: palette('Pink horizon', 335, 270, 40), post: { bloom: .24, exposure: .78, vignette: .25 } };
    }),
  longRecipe('square-doorway-corridor', 'Square doorway corridor', 150.75, 'Repeated four-vertex light frames approach over a low, quiet floor.', 'Rotate the four-vertex gates through a slower mirrored frame field while waveform motion ripples the floor.', ['Scope rotation is musical rather than a fixed 45-degree doorway orientation; independent side bars, reflection and exact perspective are absent.'],
    creative => {
      const base = geometry(4, creative, 6);
      return { ...base, layers: [{ id: 'floor', type: 'wavegrid', label: 'Doorway floor', palette: 'secondary', opacity: .22, params: { amp: creative ? .2 : .03, horizon: -.25, rows: 24, cols: 14, fog: .16 } }, ...base.layers!.map(layer => layer.type === 'scope' ? { ...layer, params: { ...layer.params, spinBeats: creative ? 128 : 64 } } : layer)],
        palette: palette('Doorway frames', 25, 195, 310), post: { bloom: .22, exposure: .78, vignette: .25 } };
    }),
  longRecipe('triangular-chaos-tunnel', 'Triangular chaos tunnel', 160.75, 'Ten dense three-vertex flight frames rotate over a faint radial wire tunnel.', 'Slow the triangle flights and fold them across six moving axes; the wire tunnel travels against their rotation.', ['Triangle rotation is 2D, with no free camera or per-instance 3D tilt; exact peripheral streak sprites are absent.'],
    creative => {
      const base = geometry(3, creative, 10);
      return { ...base, layers: [{ id: 'streaks', type: 'gridtunnel', opacity: .18, palette: 'secondary', params: { detail: 1.7, density: .3, amount: .6, speed: .4 } }, ...base.layers!.map(layer => layer.type === 'scope' ? { ...layer, params: { ...layer.params, spinBeats: creative ? 128 : 16 } } : layer)], palette: palette('Triangle chaos', 295, 30, 200), post: { bloom: .2, exposure: .75, vignette: .25 } };
    }),
  longRecipe('segmented-hex-corridor', 'Segmented polygon corridor', 186.5, 'Repeated six-vertex contours approach over a dim floor, preserving the frontal polygon composition.', 'Fold the waveform-bending polygon flights across twelve moving axes and change the floor to a resonant secondary field.', ['The sampled tilted/floor-occluded polygon is not asserted to have exactly six sides; segment gaps, occlusion and camera tilt remain approximations.'],
    creative => {
      const base = geometry(6, creative, 8);
      return { ...base, layers: [{ id: 'floor', type: 'wavegrid', opacity: .18, palette: 'secondary', params: { amp: creative ? .4 : .03, horizon: -.35, rows: 24, cols: 12, fog: .18 } }, ...base.layers!], palette: palette('Polygon corridor', 315, 200, 30), post: { bloom: .22, exposure: .78, vignette: .2 } };
    }),
  longRecipe('dark-metal-triangle', 'Dark metal triangle', 210.75, 'Sparse low-intensity three-vertex frames tumble across a dark field.', 'Make the sparse outlines bend with sound and catch a rotating six-axis reflection, keeping their black negative space.', ['2D emissive scopes cannot reproduce the reference shaded metal materials, volumetric lighting or tumbling mesh projection.'],
    creative => ({ ...geometry(3, creative, 3), palette: { ...palette('Cold metal study', 240, 205, 270), primary: { l: .68, c: .02, h: 240, intensity: 1.1 }, secondary: { l: .55, c: .08, h: 220, intensity: .9 } }, post: { bloom: .12, exposure: .6, vignette: .4 } })),
  longRecipe('split-red-blue-beams', 'Split red blue beams', 220.75, 'Opposed colored radial fans flank a small central cluster.', 'Fold the two asymmetric fan origins into a rotating four-sector stage, then accent the cluster on half notes.', ['Each native fan uses radial wedges and a sweep seam; independent straight beam masks, spark particles and exact separation are approximated.'],
    creative => {
      const layers: NativeLayer[] = [
        { id: 'left-fan', type: 'radialbars', label: 'Red fan', palette: 'primary', params: { bars: 14, centreX: -1.05, centreY: 0, innerRadius: .12, reach: 1.1, sweep: .48, gap: .87, gain: 3, bodyLevel: 1.4, capLevel: .2, spinBars: 16 } },
        { id: 'right-fan', type: 'radialbars', label: 'Blue fan', palette: 'secondary', params: { bars: 14, centreX: 1.05, centreY: 0, innerRadius: .12, reach: 1.1, sweep: .48, gap: .87, gain: 3, bodyLevel: 1.4, capLevel: .2, spinBars: 32 } },
        { id: 'core', type: 'particles', label: 'Central procedural cluster', palette: 'accent', opacity: .12, params: { scale: .35, density: .4, amount: .6, spread: .1, speed: .25 } },
      ];
      if (creative) layers.push(fx('fans-fold', 'kaleidoscope', { segments: 4, rotBars: 64, mix: .65 }));
      return { ...withAccent(layers, ref('core', 'amount'), creative), palette: palette('Split fans', 25, 235, 310), post: { bloom: .24, exposure: .78, vignette: .2 } };
    }),
  longRecipe('barcode-square-corridor', 'Barcode square corridor', 230.75, 'Four-vertex flight frames alternate with a pulse-lit pinched barcode cage.', 'Let the cage and waveform-flexing gates trade prominence on half notes under a slow eight-fold reflection.', ['The barcode field is the existing wire-cage geometry, not a masked rectangular stripe source; fixed doorway orientation and exact reflection differ.'],
    creative => {
      const base = geometry(4, creative, 5), id = 'barcode';
      const accent = groupNode('stripe-accent', 'video-accent', { division: creative ? 'half' : 'beat', low: .04, high: .45 }, 1700, 780);
      return { ...base, layers: [...base.layers!, { id, type: 'hypercylinder', label: 'Pulse-lit barcode overlay', palette: 'secondary', opacity: .15, params: { density: 3, detail: .4, amount: 1.6, spread: 1, speed: .25 } }],
        signals: [...base.signals!, accent], drives: [...base.drives!, wire(ref('stripe-accent', 'value'), ref(mixId(id), 'opacity'))], palette: palette('Barcode gates', 190, 310, 30), post: { bloom: .2, exposure: .72, vignette: .2 } };
    }),
  longRecipe('coloured-crescent-vortex', 'Coloured crescent vortex', 243.8, 'Two displaced filament fields and a separated cap ring swirl around a dark core.', 'Wrap the displaced spiral fields into a rotating polar fan and illuminate the cap ring on half notes.', ['Current log-filament fields and cap wedges approximate multicolour arc/confetti instances; precise crescent shape, emission and outward travel are absent.'],
    creative => {
      const layers: NativeLayer[] = [
        { id: 'vortex-a', type: 'ink-vortex', label: 'Warm spiral fragments', params: { vortexCenterX: -.15, vortexCenterY: 0, filamentDensity: .375, filamentThickness: 2.2, vortexScale: 1.5, curlDetail: 1.6, inkGain: 1.2, evolutionPeriodBars: 2 } },
        { id: 'vortex-b', type: 'ink-vortex', label: 'Cool spiral fragments', palette: 'secondary', opacity: .65, params: { vortexCenterX: .18, vortexCenterY: .1, filamentDensity: .75, filamentThickness: 1.2, vortexScale: 1.4, curlDetail: 2.2, inkGain: 1.1, evolutionPeriodBars: -4 } },
        { id: 'confetti', type: 'radialbars', label: 'Separated cap fragments', palette: 'accent', opacity: .5, params: { innerRadius: .65, bars: 20, reach: .1, bodyLevel: 0, capLevel: 1, gap: .78, capThickness: .02, centreX: 0, centreY: 0, sweep: .85, spinBars: 16 } },
      ];
      if (creative) layers.push(fx('spiral-wrap', 'polar', { direction: 'wrap', zoom: .9, spinTurnsPerBar: 1 / 32 }));
      return { ...withAccent(layers, ref('confetti', 'capLevel'), creative), palette: palette('Crescent fragments', 25, 200, 310), post: { bloom: .25, exposure: .8, vignette: .25 } };
    }),
  longRecipe('blue-polygon-iris', 'Blue polygon iris', 263.3, 'Three cool polygon contours open and close on a triangle-shaped musical aperture signal.', 'Add waveform flex and sixteen-fold reflection to the four-bar aperture; a broader lens changes the ring overlap.', ['Lens refraction approximates rounded corners within a bounded area; exact rounded-polygon band masks and source iris curve are absent.'], creative => breatheGeometry(8, creative, 220, 305)),
  longRecipe('angular-spike-tunnel', 'Angular spike tunnel', 277.05, 'Three thin angular contours approach through large areas of black negative space.', 'Fold the sparse contours into a rotating six-sector gate while small waveform bends change the angular silhouette.', ['Closed three-vertex scopes approximate the source tapered V/spikes; open-instance topology and exact tapered projection are absent.'],
    creative => ({ ...geometry(3, creative, 3), palette: palette('Sparse angular tunnel', 280, 225, 315), post: { bloom: .16, exposure: .6, vignette: .4 } })),
  longRecipe('red-cyan-polygon-iris', 'Red cyan polygon iris', 285.6, 'Three red/cyan six-vertex rings breathe with changed band spacing and opposed phases.', 'Make the red/cyan aperture feed twelve reflected sectors and audio-flexing edges at a slower four-bar period.', ['This retains the source palette/layout variant without claiming a new geometry family; rounded band masks and exact aperture timing differ.'], creative => breatheGeometry(6, creative, 25, 200)),
  longRecipe('light-pillars', 'Light pillars', 310.75, 'Separated tall warp tubes span a quiet floor over a dim perspective column corridor; beat accents change light without compact EQ silhouettes.', 'Turn the separated tube corridor into six slowly rotating architectural sectors while half-note illumination drives the light.', ['Native warp tubes use an analytic boundary and the depth source includes arches; these approximate distributed vertical lights rather than independent 3D pillar meshes, exact floor reflections or a free camera.'], pillarCorridor),
  longRecipe('random-wire-triangles', 'Random wire triangles', 320.57, 'Thin seeded triangle outlines move among deterministic held positions while tumbling at different phrase rates.', 'Change held positions each bar and fold the tangle into a six-sector constellation; each triangle keeps its own slow spin.', ['Position changes are held musical steps rather than the reference continuous 3D tumbling; generic perspective instance controls are absent.'], triangleScatter),
  longRecipe('horizontal-stripe-corridor', 'Horizontal stripe corridor', 329.75, 'A pinched cage of dense horizontal bands is reflected across the horizontal stage axis.', 'Unwrap the cage into an opposing horizontal ribbon corridor and accent band illumination on half notes.', ['The native cage includes curved longitude wires and cannot expose four independently masked stripe walls; exact bar-spacing camera motion differs.'],
    creative => {
      const layers: NativeLayer[] = [{ id: 'bands', type: 'hypercylinder', label: 'Dense horizontal bands', params: { density: 3.8, detail: .1, spread: 1.9, amount: 1.4, speed: .4 } }, fx('reflect-bands', 'mirror', { mode: 'vertical', posY: .5, softenPx: 1.2 })];
      if (creative) layers.push(fx('unwrap-bands', 'polar', { direction: 'unwrap', zoom: .8, spinTurnsPerBar: -1 / 32 }));
      return { ...withAccent(layers, ref('bands', 'amount'), creative), palette: palette('Stripe corridor', 205, 35, 310), post: { bloom: .24, exposure: .75, vignette: .25 } };
    }),
  longRecipe('rounded-triangle-contours', 'Rounded triangle contours', 341, 'Parallel three-vertex outlines pass through a central refractive lens.', 'Move a six-fold reflection through waveform-flexing triangular outlines under a larger, stronger lens.', ['Three-point mitered geometry plus lens refraction approximates rounded triangle corners; a true rounded-triangle SDF and per-edge hues are absent.'],
    creative => {
      const base = geometry(3, creative, 7);
      return { ...base, layers: [...base.layers!, SOFTEN(creative)], palette: palette('Rounded triangle study', 310, 190, 35), post: { bloom: .24, exposure: .8, vignette: .2 } };
    }),
  longRecipe('kaleidoscopic-triangle', 'Kaleidoscopic triangle', 357.5, 'A frontal triangle flight is composited over an independently mirrored filament surround.', 'Slow the triangle flight under a twelve-sector surround and an independent bar-accented phosphor halo; separate geometry clocks create a musical counterpoint.', ['The existing mirrored log filaments approximate the reference orb/crescent surround; exact 3D triangular camera and independent arc instances are absent.'],
    creative => {
      const base = geometry(3, false, 6);
      const layers: NativeLayer[] = [{ id: 'surround', type: 'ink-vortex', palette: 'secondary', opacity: .4, params: { vortexScale: 1.8, filamentDensity: 1.8, inkGain: 1.5, vortexCenterX: 0, vortexCenterY: 0 } }, fx('surround-fold', 'kaleidoscope', { segments: creative ? 12 : 6, rotBars: creative ? 32 : 64, mix: 1 }), ...base.layers!];
      return { ...base, layers, signals: base.signals!.map(node => ({ ...node, inputs: { ...node.inputs, periodBars: creative ? 4 : 2 } })), palette: palette('Triangle surround', 200, 310, 35), post: { bloom: .24, exposure: .8, vignette: .2 } };
    }),
  longRecipe('flowing-rainbow-ribbons', 'Flowing rainbow ribbons', 376, 'Three separated bundles of four narrow parallel scope trails bend smoothly across a reduced, non-wrapping waveform window.', 'Fold the parallel trail bundles across four slowly moving axes and add a restrained half-note line-width accent; black gaps keep the flowing strands distinct.', ['Waveform trails preserve thin parallel continuity without scrolling buffer splice cuts; arbitrary spline bends, continuous rainbow gradients and exact lateral source travel remain absent.'], ribbonFlow),
];


const CREATIVE_NAMES: Readonly<Record<string, string>> = {
  'paired-arc-corridor': 'Arclight Blossom', 'orbital-dash-rings': 'Orbital Loom', 'radial-spoke-flight': 'Spoke Atrium',
  'diamond-runway': 'Counterphase Gate', 'octagon-contours': 'Counterphase Observatory', 'eightfold-star': 'Twelvefold Crown',
  'barcode-hourglass': 'Crossed Apertures', 'dark-vortex': 'Unfolded Current',
  'rainbow-line-grid': 'Prismatic Switchyard', 'wavy-contours': 'Resonant Specimen', 'broken-orbit-rotor': 'Broken Compass',
  'concentric-rings': 'Breathing Lens', 'cyan-triangle-stack': 'Crystal Echo Gate', 'dot-wall-stage': 'Polar Amphitheater',
  'rounded-diamonds': 'Refracted Signal Gates', 'radial-laser-star': 'Laser Counterpoint', 'pink-crescent-horizon': 'Pink Lens Stage',
  'square-doorway-corridor': 'Resonant Doorway', 'triangular-chaos-tunnel': 'Slow Crystal Engine',
  'segmented-hex-corridor': 'Twelve-Axis Passage', 'dark-metal-triangle': 'Quiet Metal Echo',
  'split-red-blue-beams': 'Opposed Fan Pavilion', 'barcode-square-corridor': 'Stripes Between Gates',
  'coloured-crescent-vortex': 'Confetti Compass', 'blue-polygon-iris': 'Blue Aperture Prism',
  'angular-spike-tunnel': 'Negative Space Gate', 'red-cyan-polygon-iris': 'Red Cyan Kaleidograph',
  'light-pillars': 'Pillar Cathedral', 'random-wire-triangles': 'Constellation Switch',
  'horizontal-stripe-corridor': 'Unfolded Barcode River', 'rounded-triangle-contours': 'Triangular Glass Choir',
  'kaleidoscopic-triangle': 'Twelvefold Halo Passage', 'flowing-rainbow-ribbons': 'Four-Axis Ribbon Weave',
};
/** Lighting stays in existing native passes: broad shoulders, bright cores, composable HDR glow. */
function tuneComposition(id: string, original: Omit<NativeComposition, 'id' | 'name' | 'seed'>, creative: boolean): Omit<NativeComposition, 'id' | 'name' | 'seed'> {
  let layers = clone(original.layers) as NativeLayer[];
  const signals = [...clone(original.signals ?? [])], drives = [...clone(original.drives ?? [])];
  const addControl = (control: string, destination: SocketRef, values: Record<string, SocketValue>, i: number, group = 'video-sweep') => {
    signals.push(groupNode(control, group, values, 280 + i * 250, 780));
    drives.push(wire(ref(control, 'value'), destination));
  };
  if (id === 'paired-arc-corridor') {
    layers = layers.map(layer => {
      if (layer.id.startsWith('arc-')) {
        const side = layer.id.endsWith('left') ? -1 : 1;
        return { ...layer, opacity: .96, params: { ...layer.params, centreX: side * 2.3, radius: 1.2, gain: creative ? .06 : 0, thickness: .018, weightVar: .2 } };
      }
      if (layer.id === 'core') return { id: 'core', type: 'scope', label: 'Luminous vanishing point', palette: 'accent', opacity: .9, params: { mode: 'circle', segments: 64, gain: .25, radius: .025, centreX: 0, centreY: 0, thickness: .035, weightVar: .2 } };
      return layer;
    });
    for (let i = 0; i < 5; i++) {
      addControl('arc-depth-' + i, ref('arc-' + i + '-left', 'radius'), { phase: i / 5, periodBars: creative ? 2 : 1, low: 2.10, high: .35 }, i);
      drives.push(wire(ref('arc-depth-' + i, 'value'), ref('arc-' + i + '-right', 'radius')));
    }
    drives.splice(0, drives.length, ...drives.map(link => link.to.node === 'core' && link.to.socket === 'coronaGain' ? { ...link, to: ref(mixId('core'), 'opacity') } : link));
    layers.unshift({ id: 'wall-striations', type: 'gridtunnel', label: 'Quiet architectural striations', palette: 'primary', opacity: .055, params: { amount: .8, density: .18, detail: .25, speed: .5 } });
  }
  if (id === 'orbital-dash-rings' || id === 'radial-spoke-flight') {
    const radial = layers.filter(layer => layer.type === 'radialbars');
    radial.forEach((layer, i) => addControl('depth-' + i, ref(layer.id, 'innerRadius'), { phase: i / radial.length, periodBars: creative ? 4 : 2, low: .08, high: id === 'orbital-dash-rings' ? 1.35 : 1.7 }, i));
    if (creative && id === 'orbital-dash-rings') {
      layers.unshift({ id: 'loom-counterpoint', type: 'spectral-loom', label: 'Independent spectrum loom', palette: 'secondary', opacity: .28, params: { loomCenterX: 0, loomCenterY: 0, loomScale: 1.4, warpDensity: .4, weftDensity: 1.8, weavePeriodBars: 8, threadThickness: 1.2, stereoSpread: 1.2, loomGain: .8 } });
      addControl('loom-phrase', ref('loom-counterpoint', 'loomGain'), { division: 'bar', attack: .1, hold: .4, release: 2, low: .45, high: 1.25 }, 7, 'video-accent');
    }
    if (creative && id === 'radial-spoke-flight') {
      layers.unshift({ id: 'atrium-floor', type: 'wavegrid', label: 'Independent resonant floor', palette: 'secondary', opacity: .36, params: { rows: 28, cols: 18, amp: .2, horizon: -.12, thickness: .012, fog: .16, travelBeats: 4 } });
      addControl('floor-phrase', ref('atrium-floor', 'amp'), { division: 'bar', attack: .1, hold: .3, release: 2, low: .06, high: .42 }, 6, 'video-accent');
    }
  }
  if (creative && id === 'octagon-contours') {
    layers.unshift({ id: 'orbit-counterpoint', type: 'phosphor-orbit', label: 'Independent phosphor orbit', palette: 'accent', opacity: .50, params: { orbitCenterX: .12, orbitCenterY: -.04, orbitScale: .5, orbitGain: 1.3, orbitPeriodBars: 8, traceThickness: 2.5, harmonicDetail: 1.7, waveformBend: .7 } });
    addControl('orbit-phrase', ref('orbit-counterpoint', 'orbitGain'), { division: 'bar', attack: .1, hold: .3, release: 2, low: .45, high: 1.8 }, 8, 'video-accent');
  }
  if (creative && id === 'eightfold-star') {
    layers.push({ id: 'crown-core', type: 'eclipse-corona', label: 'Independent pulse crown', palette: 'accent', opacity: .7, params: { diskCenterX: 0, diskCenterY: 0, diskScale: .42, coronaGain: 1.2, rayDensity: .4, haloDetail: 2.2 } });
    addControl('crown-phrase', ref('crown-core', 'coronaGain'), { division: 'bar', attack: .1, hold: .2, release: 2, low: .25, high: 1.6 }, 7, 'video-accent');
  }
  if (creative && id === 'kaleidoscopic-triangle') {
    layers.unshift({ id: 'halo-counterpoint', type: 'phosphor-orbit', label: 'Independent halo counterpoint', palette: 'accent', opacity: .40, params: { orbitCenterX: -.18, orbitCenterY: .06, orbitScale: .55, orbitGain: 1.2, orbitPeriodBars: 8, traceThickness: 2.4, harmonicDetail: 1.5, waveformBend: .75 } });
    addControl('halo-phrase', ref('halo-counterpoint', 'orbitGain'), { division: 'bar', attack: .12, hold: .3, release: 2.2, low: .3, high: 1.6 }, 8, 'video-accent');
  }

  if (id === 'dark-vortex') {
    layers = layers.map(layer => layer.id === 'rim' ? { ...layer, opacity: creative ? .025 : .40 }
      : layer.id === 'vortex' ? { ...layer, params: { ...layer.params, filamentThickness: creative ? 2.8 : 2.2 } } : layer);
    for (let i = 0; i < signals.length; i++) if (signals[i]!.id === 'accent') signals[i] = { ...signals[i]!, inputs: { ...signals[i]!.inputs, low: 1.4, high: 2.6 } };
  }
  // The shoulder repeats the same geometry and the same wires, never an independent oscillator.
  const shoulders = new Map<string, string>(), bright: NativeLayer[] = [];
  for (const layer of layers) {
    if (layer.type === 'scope' && layer.id !== 'core') {
      const haloId = layer.id + '-shoulder', width = Math.max(Number(layer.params?.['thickness'] ?? .006), .014);
      shoulders.set(layer.id, haloId);
      bright.push({ ...layer, id: haloId, label: (layer.label ?? layer.id) + ' · shoulder', opacity: (layer.opacity ?? 1) * .20, params: { ...layer.params, thickness: width * 4.4 } });
      bright.push({ ...layer, label: (layer.label ?? layer.id) + ' · core', opacity: Math.max(layer.opacity ?? 1, .9), params: { ...layer.params, thickness: width } });
    } else if (layer.type === 'chromatic') bright.push({ ...layer, params: { ...layer.params, strength: .018, radius: .45, mix: .45 } });
    else bright.push(layer);
  }
  for (const link of [...drives]) {
    const shoulder = shoulders.get(link.to.node);
    if (shoulder) drives.push({ ...link, to: ref(shoulder, link.to.socket) });
    for (const [core, halo] of shoulders) if (link.to.node === mixId(core)) drives.push({ ...link, to: ref(mixId(halo), link.to.socket) });
  }
  bright.push(fx('video-neon', 'neon', { strength: .45, radius: .85, detail: .7, mix: .2, speed: .25 }),
    fx('video-glow', 'bloom', { strength: .85, radius: 2.1, mix: 1, speed: .25 }));
  const dark = id === 'dark-metal-triangle' || id === 'angular-spike-tunnel';
  const sourcePalette = original.palette;
  return { ...original, layers: bright, signals, drives, groups: original.groups ?? MUSICAL_GROUPS,
    palette: {
      ...sourcePalette,
      primary: { ...sourcePalette.primary, l: dark ? .73 : .84, c: Math.min(sourcePalette.primary.c, .17), intensity: dark ? 1.6 : 3.1 },
      secondary: { ...sourcePalette.secondary, l: dark ? .69 : .86, c: Math.min(sourcePalette.secondary.c, .14), intensity: dark ? 1.25 : 2.8 },
      accent: { ...sourcePalette.accent, l: .93, c: Math.min(sourcePalette.accent.c, .085), intensity: 3.4 },
    },
  };
}

/** Early authored studies; no image embedding and no substitution from an existing preset bank. */
export function createDraftBank(): NativeBank {
  const graphs = new Map<string, Graph>(), entries: BankEntry[] = [];
  [...RECIPES, ...ADDITIONAL_RECIPES].forEach((recipe, index) => {
    for (const creative of [false, true]) {
      const variant = creative ? 'creative' : 'reconstruction', id = recipe.id + (creative ? '-remix' : '-study');
      const name = creative ? CREATIVE_NAMES[recipe.id]! : recipe.name + ' · Study';
      const graph = composeNativeGraph({ ...tuneComposition(recipe.id, recipe.create(creative), creative), id, name, seed: 0x4e560000 + index * 17, note: recipe.note });
      const graphFile = id + '.graph.json';
      graphs.set(graphFile, graph);
      entries.push({
        id, name, pairId: recipe.id, variant, graphFile, summary: creative ? recipe.creativeNote ?? REMIX_NOTES[recipe.id]! : recipe.note,
        sourceRefs: recipe.sourceRefs ?? [...recipe.times.map((timeSec, i) => ({ url: i === 0 ? SHORT_URL : FIRST_URL, timeSec, note: i === 0 ? 'Sampled short reference motif' : 'Matching long reference family' })), ...LONG_SETUPS.filter(([setupId]) => SHARED_RECIPES[setupId] === recipe.id).map(([setupId, , timeSec]) => ({ url: FIRST_URL, timeSec, setupId, note: 'Verified first-cycle setup' }))],
        gaps: creative ? ['A deliberate companion variation, not a reconstruction of the source video.'] : recipe.gaps,
        tags: [recipe.id, 'native', 'musical', variant], visualStatus: 'draft',
        captureBpm: CAPTURE_DEFAULTS.captureBpm, captureTimes: [...CAPTURE_DEFAULTS.captureTimes], flashMode: 'limit',
      });
    }
  });
  return { manifest: { format: BANK_FORMAT, version: 1, name: 'Native VJ studies', defaults: CAPTURE_DEFAULTS, entries }, graphs };
}
export function canonicalGraph(graph: Graph): string { return serialiseGraph(graph, true) + '\n'; }
export function canonicalManifest(manifest: BankManifest): string { return JSON.stringify(manifest, null, 2) + '\n'; }
