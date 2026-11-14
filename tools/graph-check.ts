// Node Studio phase 1 CPU check (docs/design/NODE-STUDIO.md §10).
//
// 1. Every bundled native preset (V2 bank + legacy scenes) opens as a graph
//    and compiles back to the SAME preset (canonical `serialise` string) and
//    the same `planStack` output; also through graph JSON and both hash forms.
// 2. Every bundled .avs (124) opens as an AVS node and exports byte-exact,
//    also after a no-op reorder and a reorder-and-back; record ids follow
//    their records.
// 3. Drive determinism: signal values at time t are identical whether reached
//    by continuous 60 fps stepping or by a cold seek; driven writes never
//    touch the base preset, and a cut wire restores the base value.
// 4. Every refusal code has a fixture that produces it on the right node.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { LayerSpec, ParamValue, Preset } from '../src/contracts.ts';
import { Layer, blendConstantFor, planStack } from '../src/layers.ts';
import { encodeHash, serialise } from '../src/preset.ts';
import { PRESETS, LEGACY_PRESETS } from '../src/presets/index.ts';
import { parseAvsPreset, serializeAvsPreset } from '../src/avs/index.ts';
import {
  IDS, applyDriven, avsNodeBytes, avsNodeModel, avsNodeProps, avsPaths, avsReorder, avsToGraph, compileGraph,
  drivenLayers, encodeGraphHash, evaluateDrive, gateId, graphFromHash, mixId, parseGraph, presetToGraph,
  serialiseGraph, withLink, withNode, withoutNodes, type CompileResult, type Graph, type GraphLink, type GraphNode,
} from '../src/graph/index.ts';

let assertions = 0;
const ok = (cond: unknown, msg: string): void => { assert.ok(cond, msg); assertions++; };
const eq = <T>(a: T, b: T, msg: string): void => { assert.deepEqual(a, b, msg); assertions++; };

function planOf(p: Preset): string {
  return JSON.stringify(planStack(p.layers.map((spec) => ({ layer: new Layer(spec, p.seed), progress: 1, opacity: spec.opacity, blendConstant: blendConstantFor(spec) }))));
}

function native(r: CompileResult, what: string): Extract<CompileResult, { lane: 'native' }> {
  if (!r.ok) assert.fail(`${what}: ${r.errors.map((e) => `${e.code} @${e.node}: ${e.message}`).join('; ')}`);
  assert.equal(r.lane, 'native', `${what}: native lane`);
  return r as Extract<CompileResult, { lane: 'native' }>;
}

// --- 1. native presets --------------------------------------------------------
const presets = [...PRESETS, ...LEGACY_PRESETS];
for (const p of presets) {
  const g = presetToGraph(p);
  const r = native(compileGraph(g), p.name);
  eq(serialise(r.preset), serialise(p), `${p.name}: graph compiles to the identical preset`);
  eq(JSON.stringify(r.plan), planOf(p), `${p.name}: identical pass plan`);
  eq(r.drive.targets.length, 0, `${p.name}: a migrated preset drives nothing`);
  eq(r.warnings.filter((w) => w.code !== 'mix-key').map((w) => w.code), [], `${p.name}: no warnings`);
  const again = parseGraph(serialiseGraph(g));
  eq(serialiseGraph(again), serialiseGraph(g), `${p.name}: graph JSON round trip`);
  eq(serialise(native(compileGraph(again), p.name).preset), serialise(p), `${p.name}: compiles after JSON`);
  const viaHash = graphFromHash('#' + encodeGraphHash(g))!;
  eq(serialise(native(compileGraph(viaHash), p.name).preset), serialise(p), `${p.name}: #g1 hash`);
  const viaLegacy = graphFromHash('#' + encodeHash(p))!;
  eq(serialise(native(compileGraph(viaLegacy), p.name).preset), serialise(p), `${p.name}: legacy #preset hash opens as a graph`);
}
eq(presets.length, 36, 'bundled native presets: 16 V2 + 20 legacy');

// --- 2. AVS byte-exactness ----------------------------------------------------
const avsRoot = resolve('assets/avs-presets');
let avsCount = 0;
for (const collection of readdirSync(avsRoot)) {
  for (const file of readdirSync(join(avsRoot, collection)).filter((f) => f.toLowerCase().endsWith('.avs'))) {
    const bytes = new Uint8Array(readFileSync(join(avsRoot, collection, file)));
    const name = file.slice(0, -4);
    const g = avsToGraph(bytes, name);
    const r = compileGraph(parseGraph(serialiseGraph(g)));
    if (!r.ok || r.lane !== 'avs') assert.fail(`${file}: AVS graph did not compile`);
    ok(r.bytes.length === bytes.length && r.bytes.every((b, i) => b === bytes[i]), `${file}: byte-exact export`);
    // Reorder the root children into the same order, then reverse a sibling set and back.
    const node = g.nodes.find((n) => n.kind === 'avs-preset')!;
    const model = avsNodeModel(node);
    const rootPaths = model.nodes.map((n) => n.path);
    const same = avsReorder(node, null, rootPaths);
    ok(avsNodeBytes(same).every((b, i) => b === bytes[i]), `${file}: no-op reorder keeps the bytes`);
    if (rootPaths.length > 1) {
      const reversed = avsReorder(node, null, [...rootPaths].reverse());
      const revModel = avsNodeModel(reversed);
      const back = avsReorder(reversed, null, revModel.nodes.map((n) => n.path).reverse());
      ok(avsNodeBytes(back).every((b, i) => b === bytes[i]) && avsNodeBytes(back).length === bytes.length, `${file}: reorder and back restores the bytes`);
      eq(avsNodeProps(back).recordIds, avsNodeProps(node).recordIds, `${file}: record ids follow their records`);
      // The record that was first is now last, and still carries id 1.
      const firstId = avsNodeProps(node).recordIds[0]!;
      const revPaths = avsPaths(revModel);
      const lastRoot = revModel.nodes[revModel.nodes.length - 1]!.path;
      eq(avsNodeProps(reversed).recordIds[revPaths.indexOf(lastRoot)], firstId, `${file}: moved record keeps its id`);
    }
    // The model the node shows is the preset the file holds.
    eq(serializeAvsPreset(parseAvsPreset(avsNodeBytes(node))).length, bytes.length, `${file}: parse round trip`);
    avsCount++;
  }
}
eq(avsCount, 124, 'all bundled AVS presets');

// --- 3. drive determinism -----------------------------------------------------
const base = PRESETS.find((p) => p.name === 'cathode-orbit')!;
const sigNode = (id: string, kind: string, inputs: GraphNode['inputs'] = {}, props: GraphNode['props'] = {}): GraphNode => ({ id, kind, x: 0, y: 0, inputs, props });
const L = (fromNode: string, fromSocket: string, toNode: string, toSocket: string): GraphLink => ({ from: { node: fromNode, socket: fromSocket }, to: { node: toNode, socket: toSocket } });
let dg: Graph = presetToGraph(base);
for (const n of [
  sigNode('lfo', 'sig:lfo', { periodBars: 2 }, { shape: 'triangle' }),
  sigNode('range', 'sig:map-range', { toMin: 0.9, toMax: 1.3 }),
  sigNode('pulse', 'sig:pulse', {}, { division: '1/8', euclidK: 3, euclidN: 8, probability: 0.7, offsetSteps: 1 }),
  sigNode('env', 'sig:envelope', { attack: 0.05, release: 0.6 }),
  sigNode('rnd', 'sig:random', { periodBeats: 2 }),
  sigNode('mul', 'sig:math', { b: 0.02 }, { op: 'multiply' }),
  sigNode('add', 'sig:math', { b: 1 }, { op: 'add' }),
  sigNode('clock', 'sig:clock', {}, { division: 'bar' }),
]) dg = withNode(dg, n);
for (const l of [
  L('lfo', 'value', 'range', 'value'), L('range', 'result', 'orbit', 'orbitScale'),
  L('pulse', 'trigger', 'env', 'trigger'), L('env', 'value', mixId('beam-trace'), 'opacity'),
  L('rnd', 'value', 'mul', 'a'), L('mul', 'result', 'add', 'a'), L('add', 'result', 'tube-burn', 'zoomPerBeat'),
  L('clock', 'phase', mixId('split-phosphor'), 'factor'), L(gateId('orbit'), 'gate', 'tube-burn', 'gain'),
]) dg = withLink(dg, l);
const dr = native(compileGraph(dg), 'drive fixture');
eq(dr.drive.targets.length, 5, 'drive fixture: five driven sockets');
eq(dr.drive.live, false, 'drive fixture: pure');
eq(serialise(dr.preset), serialise({ ...base, layers: base.layers.map((l) => l.id === 'split-phosphor' ? { ...l, envelope: { attackBeats: 0, holdBeats: 256, releaseBeats: 0 }, trigger: { division: 'bar', euclidK: 1, euclidN: 1, probability: 1, offsetSteps: 0 }, anchor: 'start' } : l) } as Preset),
  'a non-Gate signal on the factor compiles to the always-on gate');
const bpm = 128;
const ctxAt = (t: number, frame: number) => ({ t, beats: (t * bpm) / 60, bpm, frame, audio: null });
const samples: number[][] = [];
for (let frame = 0; frame <= 60 * 40; frame++) {
  const f = evaluateDrive(dr.drive, ctxAt(frame / 60, frame));
  if (frame % 37 === 0) samples.push([frame, ...f.values]);
}
for (const [frame, ...vals] of samples) {
  const cold = evaluateDrive(dr.drive, ctxAt(frame! / 60, frame!));
  eq(cold.values, vals, `seek to frame ${frame} equals continuous playback`);
}
const valuesOf = (i: number) => samples.map((s) => s[i + 1]!);
ok(valuesOf(0).every((v) => v >= 0.9 && v <= 1.3) && new Set(valuesOf(0)).size > 10, 'LFO -> Map Range moves inside 0.9..1.3');
ok(valuesOf(1).some((v) => v > 0.5) && valuesOf(1).some((v) => v === 0), 'Euclid pulse -> envelope fires and rests');
ok(valuesOf(2).every((v) => v >= 1 && v <= 1.02), 'seeded random scaled into 1..1.02');
// Random holds within its period and is seeded by graph seed + node id.
const r0 = evaluateDrive(dr.drive, ctxAt(0.1, 6)).values[2];
eq(evaluateDrive(dr.drive, ctxAt(0.9, 54)).values[2], r0, 'random holds for its period (2 beats)');
const reseeded = native(compileGraph({ ...dg, seed: dg.seed ^ 1 }), 'reseeded');
ok(evaluateDrive(reseeded.drive, ctxAt(0.1, 6)).values[2] !== r0, 'random follows the graph seed');
// Writes never touch the base preset; a cut wire restores it.
const snapshot = serialise(dr.preset);
const frame = evaluateDrive(dr.drive, ctxAt(3.3, 198));
const driven = drivenLayers(dr.preset, dr.drive.targets, frame);
eq(serialise(dr.preset), snapshot, 'evaluation leaves the base preset untouched');
const live = new Map(dr.preset.layers.map((l) => [l.id, { ...l, params: { ...l.params } } as LayerSpec]));
applyDriven(live, dr.preset, driven);
eq((live.get('orbit')!.params as Record<string, ParamValue>)['orbitScale'], frame.values[0], 'driven param reaches the live spec');
eq((live.get('orbit')!.params as Record<string, ParamValue>)['scale'], 1.1, 'stored alias keys are kept beside the driven key');
applyDriven(live, dr.preset, new Map());
eq(live.get('orbit')!.params, dr.preset.layers[0]!.params, 'a cut wire restores the base params');

// --- 4. refusals --------------------------------------------------------------
const g0 = presetToGraph(base);
let refusals = 0;
const refuse = (graph: Graph, code: string, nodeId: string, what: string, options = {}): void => {
  refusals++;
  const r = compileGraph(graph, options);
  if (r.ok) assert.fail(`${what}: expected ${code}, compiled`);
  eq(r.errors[0]!.code, code, `${what}: code`);
  eq(r.errors[0]!.node, nodeId, `${what}: node`);
  ok(r.errors[0]!.message.length > 10, `${what}: has a message`);
};
refuse(withoutNodes(g0, new Set([IDS.output])), 'no-output', '', 'no Output');
refuse(withNode(g0, { id: 'out2', kind: 'output', x: 0, y: 0, inputs: {}, props: {} }), 'two-outputs', 'out2', 'two Outputs');
{
  const avs = avsToGraph(new Uint8Array(readFileSync(join(avsRoot, 'community-picks', 'duo - warm freeform.avs'))), 'w').nodes[0]!;
  refuse(withLink(withNode(g0, avs), L(avs.id, 'frame', mixId('orbit'), 'a')), 'two-lanes', avs.id, 'AVS under native layers');
  const ag = avsToGraph(avsNodeBytes(avs), 'w');
  const withPost = withLink(withLink(withNode(ag, { id: IDS.post, kind: 'post', x: 0, y: 0, inputs: {}, props: {} }), L(IDS.avs, 'frame', IDS.post, 'in')), L(IDS.post, 'frame', IDS.output, 'in'));
  refuse(withPost, 'post-on-avs', IDS.post, 'Post on an AVS preset');
}
refuse(withLink(withNode(g0, { id: 'spare', kind: 'mix', x: 0, y: 0, inputs: {}, props: { blend: 'add' } }), L('orbit', 'frame', 'spare', 'b')), 'layer-fanout', 'orbit', 'a layer used twice');
refuse(withLink(withoutNodes(g0, new Set([mixId('split-phosphor')])), L('split-phosphor', 'frame', IDS.post, 'in')), 'branch', 'split-phosphor', 'a layer straight into Post');
{
  let g = withNode(g0, { id: 'lonely', kind: 'pass:scope', x: 0, y: 0, inputs: {}, props: { palette: 'accent', resolutionScale: 1, enabled: true } });
  g = withNode(g, { id: 'kal', kind: 'pass:kaleidoscope', x: 0, y: 0, inputs: { segments: 6 }, props: { palette: 'primary', resolutionScale: 1, enabled: true } });
  g = withNode(g, { id: 'kal~mix', kind: 'mix', x: 0, y: 0, inputs: { opacity: 1 }, props: { blend: 'replace' } });
  for (const l of [L('lonely', 'frame', 'kal', 'in'), L(mixId('split-phosphor'), 'frame', 'kal~mix', 'a'), L('kal', 'frame', 'kal~mix', 'b'), L('kal~mix', 'frame', IDS.post, 'in')]) g = withLink(g, l);
  refuse(g, 'op-on-source', 'kal', 'kaleidoscope fed by one source');
}
refuse(withLink(withNode(g0, sigNode('v', 'sig:value', { value: 1 })), L('v', 'value', gateId('orbit'), 'division')), 'structural-drive', gateId('orbit'), 'driving the pulse division');
refuse(withNode(withoutNodes(g0, new Set(['orbit'])), { id: 'orbit', kind: 'pass:not-a-pass', x: 0, y: 0, inputs: {}, props: {} }), 'unknown-type', 'orbit', 'unknown pass type');
{
  let g = withNode(withNode(g0, sigNode('m1', 'sig:math')), sigNode('m2', 'sig:math'));
  for (const l of [L('m1', 'result', 'm2', 'a'), L('m2', 'result', 'm1', 'a'), L('m1', 'result', 'orbit', 'orbitGain')]) g = withLink(g, l);
  refuse(g, 'cycle', 'm1', 'signal loop');
}
refuse(withLink(withNode(g0, sigNode('p', 'sig:pulse')), L('p', 'trigger', 'orbit', 'orbitGain')), 'type', 'orbit', 'trigger into a value');
refuse({ ...g0, links: [...g0.links, L(IDS.black, 'frame', mixId('orbit'), 'a')] }, 'multi-input', mixId('orbit'), 'two wires into one input');
refuse(withNode(g0, { ...g0.nodes.find((n) => n.id === 'orbit')!, props: { palette: 'primary', resolutionScale: 1, enabled: true, family: 'warp' } }), 'family', 'orbit', 'family disagrees with the registry');
refuse(withoutNodes(g0, new Set([IDS.palette])), 'no-palette', '', 'no Palette');
refuse(withLink(withNode(g0, sigNode('a', 'sig:audio')), L('a', 'low', 'orbit', 'orbitGain')), 'export-live', 'a', 'live input in an export', { forExport: true });
refuse(withNode(g0, { ...g0.nodes.find((n) => n.id === 'orbit')!, props: { palette: 'primary', resolutionScale: 5, enabled: true } }), 'invalid-preset', '', 'out-of-range resolution');
ok(compileGraph(withLink(withNode(g0, sigNode('a', 'sig:audio')), L('a', 'low', 'orbit', 'orbitGain'))).ok, 'live input is fine for live playback');

refuse({ ...g0, nodes: [
  { id: 'bad-avs', kind: 'avs-preset', x: 0, y: 0, inputs: {}, props: { bytes: 'AQID', recordIds: [], name: 'broken' } },
  { id: IDS.output, kind: 'output', x: 100, y: 0, inputs: {}, props: {} },
], links: [L('bad-avs', 'frame', IDS.output, 'in')] }, 'avs-bytes', 'bad-avs', 'base64 that is not an AVS preset');

console.log(`graph check: PASS (${assertions} assertions; ${presets.length} native presets, ${avsCount} AVS presets byte-exact, drive determinism, ${refusals} refusal fixtures)`);
