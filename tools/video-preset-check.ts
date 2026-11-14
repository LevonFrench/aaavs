import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { compileGraph } from '../src/graph/compile.ts';
import { evaluateDrive, drivenLayers, drivenPost } from '../src/graph/drive.ts';
import { expandGroups, ungroupInstance } from '../src/graph/groups.ts';
import { parseGraph, serialiseGraph, type Graph } from '../src/graph/schema.ts';
import { loadNativeBank, type BankFetch } from '../src/studio-next/native-bank.ts';
import { CAPTURE_DEFAULTS, LONG_SETUP_IDS, canonicalGraph, canonicalManifest, composeNativeGraph, createDraftBank, nativeLayer, palette, type BankManifest } from './node-studio/video-preset-builder.ts';

let assertions = 0;
function checked(body: () => void): void { body(); assertions++; }
async function rejects(body: () => Promise<unknown>, message?: RegExp): Promise<void> { await assert.rejects(body, message); assertions++; }
const draft = createDraftBank();
const bankPath = resolve(process.cwd(), 'presets/node-video/manifest.json');
if (process.argv.includes('--write')) {
  mkdirSync(dirname(bankPath), { recursive: true });
  for (const [file, graph] of draft.graphs) writeFileSync(resolve(dirname(bankPath), file), canonicalGraph(graph), 'utf8');
  writeFileSync(bankPath, canonicalManifest(draft.manifest), 'utf8');
  console.log('Wrote ' + draft.manifest.entries.length + ' editable native graphs to ' + dirname(bankPath));
}
checked(() => assert.throws(() => nativeLayer({ id: 'typo', type: 'scope', params: { inventedRadius: 1 } }), /unused parameter/));
checked(() => assert.throws(() => nativeLayer({ id: 'bad', type: 'scope', params: { radius: NaN } }), /must be finite/));
checked(() => assert.throws(() => nativeLayer({ id: 'bad', type: 'not-a-pass' }), /Unknown native pass/));

const fixture = composeNativeGraph({
  id: 'fixture', name: 'Native fixture', seed: 71, palette: palette('Fixture', 220, 300, 100),
  layers: [{ id: 'scope', type: 'scope', params: { mode: 'circle', segments: 4, gain: 0, radius: .8 } }],
});
checked(() => assert.equal(compileGraph(fixture).ok, true));
const invalid: Graph = { ...fixture, nodes: fixture.nodes.map(node => node.id === 'scope' ? { ...node, kind: 'pass:no-such-pass' } : node) };
const lastGood = compileGraph(fixture), frozen = JSON.stringify(lastGood), priorGraph = serialiseGraph(fixture);
checked(() => { assert.equal(compileGraph(invalid).ok, false); assert.equal(JSON.stringify(lastGood), frozen); assert.equal(serialiseGraph(fixture), priorGraph); });

/** Time-order independence covers controls only; CPU checks do not claim GPU pixels. */
function frameAt(graph: Graph, t: number): unknown {
  const result = compileGraph(graph, { forExport: true });
  assert.equal(result.ok, true);
  if (!result.ok || result.lane !== 'native') throw new Error('Expected native graph');
  const beats = t * CAPTURE_DEFAULTS.captureBpm / 60;
  const frame = evaluateDrive(result.drive, {
    t, beats, bpm: CAPTURE_DEFAULTS.captureBpm, frame: Math.round(t * 60),
    audio: { level: .4, beat: 1 - beats % 1, bands: { sub: .3, low: .55, mid: .4, high: .25, air: .1 }, pan: 0, width: .5, centroid: .3, flatness: .2 },
  });
  assert.ok(frame.values.every(Number.isFinite));
  return { values: frame.values, layers: [...drivenLayers(result.preset, result.drive.targets, frame)], post: drivenPost(result.drive.targets, frame) };
}
function inspectGraph(graph: Graph, label: string): void {
  checked(() => {
    const canonical = serialiseGraph(graph);
    assert.equal(serialiseGraph(parseGraph(canonical)), canonical, label + ' must round trip');
    const result = compileGraph(graph, { forExport: true });
    assert.ok(result.ok, label + ': ' + (!result.ok ? result.errors.map(error => error.message).join('; ') : ''));
    if (!result.ok || result.lane !== 'native') throw new Error(label + ' is not native');
    assert.equal(result.drive.live, false, label + ' must not depend on uncaptured live controls');
    assert.ok(result.preset.layers.length > 0);
  });
  checked(() => {
    const times = [0, .01, .3, 1.1, 3, 7.5, 12, 15.3, 30.01, 7.5];
    const forward = times.map(time => frameAt(graph, time));
    for (const i of [8, 4, 0, 9, 5, 1, 7, 2, 6, 3]) assert.deepEqual(frameAt(graph, times[i]!), forward[i], label + ' seek ' + times[i]);
  });
  checked(() => {
    const expanded = expandGroups(graph);
    assert.ok(expanded.ok, label + ' embedded group interfaces must expand');
    const group = graph.nodes.find(node => node.kind.startsWith('group:'));
    if (group) {
      const ungrouped = ungroupInstance(graph, group.id).graph;
      assert.ok(compileGraph(ungrouped, { forExport: true }).ok, label + ' group must stay editable when expanded');
      assert.deepEqual(frameAt(ungrouped, 3), frameAt(graph, 3), label + ' group expansion preserves controls');
    }
  });
}
assert.ok(existsSync(bankPath), 'Saved bank manifest must exist; use --write only for intentional recipe regeneration');
const raw = JSON.parse(readFileSync(bankPath, 'utf8')) as unknown;
checked(() => {
  assert.ok(raw && typeof raw === 'object' && !Array.isArray(raw));
  const bank = raw as BankManifest;
  assert.equal(bank.format, 'aaavs-node-video-bank'); assert.equal(bank.version, 1);
  assert.ok(Array.isArray(bank.entries) && bank.entries.length > 0);
});
const manifest = raw as BankManifest;
const byPair = new Map<string, typeof manifest.entries[number][]>();
const graphs = new Map<string, Graph>();
const ids = new Set<string>(), files = new Set<string>();
for (const entry of manifest.entries) {
  checked(() => {
    assert.match(entry.id, /^[a-z0-9-]+$/); assert.match(entry.graphFile, /^[a-z0-9-]+\.graph\.json$/);
    assert.ok(!ids.has(entry.id) && !files.has(entry.graphFile), 'Entry/file ids must be unique');
    ids.add(entry.id); files.add(entry.graphFile);
    assert.equal(entry.flashMode, 'limit'); assert.ok(Number.isFinite(entry.captureBpm) && entry.captureBpm > 0);
    assert.ok(Array.isArray(entry.captureTimes) && entry.captureTimes.length >= 3 && entry.captureTimes.every(t => Number.isFinite(t) && t >= 0));
    assert.ok(Array.isArray(entry.sourceRefs) && entry.sourceRefs.length > 0);
    for (const source of entry.sourceRefs) { assert.match(source.url, /^https:\/\/www\.youtube\.com\/watch\?v=/); assert.ok(Number.isFinite(source.timeSec) && source.timeSec >= 0); }
    assert.ok(Array.isArray(entry.gaps) && entry.gaps.length > 0, 'Honest approximation/variation notes are required');
    assert.ok(['draft', 'captured', 'owner-accepted'].includes(entry.visualStatus));
  });
  const graphPath = resolve(dirname(bankPath), entry.graphFile);
  assert.ok(existsSync(graphPath), 'Saved graph file must exist: ' + entry.graphFile);
  const graph = parseGraph(readFileSync(graphPath, 'utf8'));
  graphs.set(entry.id, graph);
  checked(() => assert.equal(graph.name, entry.name));
  inspectGraph(graph, entry.id);
  const pair = byPair.get(entry.pairId) ?? []; pair.push(entry); byPair.set(entry.pairId, pair);
}
for (const [pairId, entries] of byPair) checked(() => {
  assert.equal(entries.length, 2, pairId + ' needs one study and one companion');
  assert.deepEqual(entries.map(entry => entry.variant).sort(), ['creative', 'reconstruction']);
  const a = graphs.get(entries[0]!.id)!, b = graphs.get(entries[1]!.id)!;
  const normalized = (graph: Graph) => JSON.stringify({ nodes: graph.nodes.map(node => ({ kind: node.kind, inputs: node.inputs, props: node.props })), links: graph.links, groups: graph.groups });
  assert.notEqual(normalized(a), normalized(b), pairId + ' companion must change the composition');
});

checked(() => {
  for (const setupId of LONG_SETUP_IDS) assert.ok(manifest.entries.some(entry => entry.variant === 'reconstruction' && entry.sourceRefs.some(source => source.setupId === setupId)), 'Missing long-video setup coverage: ' + setupId);
});
for (const [pairId, entries] of byPair) checked(() => {
  const study = entries.find(entry => entry.variant === 'reconstruction')!, creative = entries.find(entry => entry.variant === 'creative')!;
  assert.notEqual(creative.name, study.name.replace(' · Study', ' · Remix'), pairId + ' companion needs its own design name');
  assert.notEqual(creative.summary, study.summary, pairId + ' companion needs its own design summary');
  const passTopology = (graph: Graph) => graph.nodes.filter(node => node.kind.startsWith('pass:')).map(node => node.kind).sort();
  assert.notDeepEqual(passTopology(graphs.get(study.id)!), passTopology(graphs.get(creative.id)!), pairId + ' companion needs a new native composition, beyond parameter/palette changes');
});

// The browser loader receives only public path slugs, and retries failed requests.
const response = (value: unknown, ok = true, status = 200) => ({ ok, status, json: async () => value, text: async () => typeof value === 'string' ? value : JSON.stringify(value) });
const first = manifest.entries[0]!;
const graphText = serialiseGraph(graphs.get(first.id)!);
const one = { ...manifest, entries: [first] };
await rejects(() => loadNativeBank(async () => response(null)), /Invalid/);
await rejects(() => loadNativeBank(async () => response({ ...one, version: 99 })), /Unsupported/);
await rejects(() => loadNativeBank(async () => response({ ...one, entries: [{ ...first, graphFile: '../private.graph.json' }] })), /Invalid/);
await rejects(() => loadNativeBank(async () => response({ ...one, entries: [{ ...first, graphFile: 'https://bad/scene.graph.json' }] })), /Invalid/);
await rejects(() => loadNativeBank(async () => response({ ...one, entries: [first, first] })), /Invalid/);
await rejects(() => loadNativeBank(async () => response(one, false, 503)), /503/);
let requests = 0, fail = true;
const fakeFetch: BankFetch = async url => {
  if (url.endsWith('manifest.json')) return response(one);
  requests++;
  return fail ? response('', false, 500) : response(graphText);
};
const entries = await loadNativeBank(fakeFetch);
await rejects(() => entries[0]!.load(), /500/);
fail = false;
const loaded = await entries[0]!.load(), cached = await entries[0]!.load();
checked(() => { assert.equal(requests, 2); assert.equal(loaded, cached); assert.equal(serialiseGraph(loaded), graphText); });
let malformed = true;
const parsed = await loadNativeBank(async url => url.endsWith('manifest.json') ? response(one) : response(malformed ? '{broken-json' : graphText));
await rejects(() => parsed[0]!.load());
malformed = false;
checked(() => assert.ok(parsed.length === 1));
const recovered = await parsed[0]!.load();
checked(() => assert.equal(serialiseGraph(recovered), graphText));
console.log('Video preset checks: ' + assertions + ' passed; ' + manifest.entries.length + ' saved/native graphs; ' + byPair.size + ' study/companion pairs. CPU compile/control/loader checks only; GPU pictures and owner acceptance are separate.');
