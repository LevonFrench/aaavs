// Node Studio phase 2: CPU checks of user operations and retained compilation.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PRESETS } from '../src/presets/index.ts';
import { serialise } from '../src/preset.ts';
import { avsNodeBytes, avsNodeModel, avsReorder } from '../src/graph/avs-node.ts';
import { avsToGraph, presetToGraph } from '../src/graph/migrate.ts';
import { compileGraph, type CompileResult } from '../src/graph/compile.ts';
import { linkInto, serialiseGraph, withNode, type Graph, type SocketRef } from '../src/graph/schema.ts';
import {
  GraphEditorHistory, GraphEditorModel, connectionProblem, createNode, insertNodeOnLink, nextFocusRegion,
  rectsIntersect, segmentsIntersect, wirePolyline, type Point,
} from '../src/studio-next/model.ts';

let assertions = 0;
const eq = (a: unknown, b: unknown, message: string): void => { assert.deepEqual(a, b, message); assertions++; };
const ok = (value: unknown, message: string): void => { assert.ok(value, message); assertions++; };
function native(result: CompileResult): Extract<CompileResult, { ok: true; lane: 'native' }> {
  if (!result.ok) assert.fail(result.errors.map((e) => `${e.code}: ${e.message}`).join('\n'));
  assert.equal(result.lane, 'native'); assertions++;
  return result as Extract<CompileResult, { ok: true; lane: 'native' }>;
}
const preset = PRESETS[0]!;
const original = presetToGraph(preset);
const model = new GraphEditorModel(original);
eq(serialise(native(model.compile).preset), serialise(preset), 'opening preserves exact native preset');

// Selection is session state and never enters graph history.
const first = preset.layers[0]!.id, second = preset.layers[1]!.id;
model.select(first); model.select(second, 'add');
eq([...model.selected], [first, second], 'Shift adds selected nodes');
model.select(first, 'subtract'); eq([...model.selection], [second], 'Ctrl subtracts selection');
model.select(second, 'toggle'); eq(model.selected.size, 0, 'toggle removes selected node');
const firstPosition = original.nodes.find((n) => n.id === first)!;
model.selectBox({ x: firstPosition.x + 25, y: firstPosition.y + 25, w: -30, h: -30 }, (n) => ({ x: n.x, y: n.y, w: 30, h: 30 }));
ok(model.selected.size > 0, 'backward box select normalises negative rectangle');
eq(model.history.undoDepth, 0, 'selection never adds undo steps');
model.select(first); model.beginTransaction('drag nodes');
for (let i = 0; i < 25; i++) model.moveSelected(2, 1);
eq(model.history.undoDepth, 0, 'pointer moves do not record separate steps');
ok(model.commitTransaction(), 'completed drag records');
eq(model.history.undoDepth, 1, 'one drag is one history step');
eq(model.graph.nodes.find((n) => n.id === first)!.x, original.nodes.find((n) => n.id === first)!.x + 50, 'drag moves selected nodes');
eq(serialise(native(model.compile).preset), serialise(preset), 'layout edits preserve renderer preset');
ok(model.undo(), 'undo drag'); eq(serialiseGraph(model.graph), serialiseGraph(original), 'cold snapshot undo returns exact graph');
ok(model.redo(), 'redo drag');
model.beginTransaction('cancel drag'); model.moveSelected(100, 100); model.cancelTransaction();
eq(model.history.undoDepth, 1, 'cancelled drag has no history');
eq(model.graph.nodes.find((n) => n.id === first)!.x, original.nodes.find((n) => n.id === first)!.x + 50, 'cancel restores drag start');
model.undo(); model.edit('no-op', (g) => g);
eq(model.history.redoDepth, 1, 'no-op edit keeps redo');
model.moveSelected(1, 0); eq(model.history.redoDepth, 0, 'fresh edit clears redo');

// A wrong wire cannot mutate history. An incomplete graph remains editable,
// retaining the last good render until a successful compile is available.
model.load(original);
const output: SocketRef = { node: '~output', socket: 'in' };
const good = model.lastGood;
ok(!model.connect({ node: '~palette', socket: 'primary' }, output), 'color cannot connect to frame');
eq(model.history.undoDepth, 0, 'refused socket connection does not mutate');
ok(connectionProblem(model.graph, { node: 'missing', socket: 'frame' }, output), 'missing source is explained');
model.detach(output);
ok(!model.compile.ok, 'cut output makes compile diagnostic');
ok(model.lastGood === good, 'invalid graph retains exact last good result');
eq(model.graph.links.some((l) => l.to.node === '~output'), false, 'invalid edit remains in document');
model.undo(); eq(serialise(native(model.compile).preset), serialise(preset), 'undo recompiles correct picture');
model.redo(); ok(!model.compile.ok, 'redo may restore invalid editable state');
model.undo();

const repairedPalette = new GraphEditorModel(original);
repairedPalette.select('~palette'); repairedPalette.deleteSelection();
ok(!repairedPalette.compile.ok && repairedPalette.compile.errors.some((e) => e.code === 'no-palette'), 'deleted palette stays an editable diagnostic');
const newPalette = createNode(repairedPalette.graph, 'palette', { x: 0, y: 0 });
ok(newPalette.props['palette'] && typeof newPalette.props['palette'] === 'object', 'new Palette has valid data without an existing Palette');
repairedPalette.edit('recreate Palette', (g) => withNode(g, newPalette));
ok(repairedPalette.compile.ok, 'recreating Palette repairs no-palette and compiles');
eq(native(repairedPalette.compile).preset.palette.name, 'studio', 'standalone default palette is named and renderer-valid');

const value = createNode(model.graph, 'sig:value', { x: 0, y: 800 });
model.edit('add value', (g) => withNode(g, value));
const opacity: SocketRef = { node: `${first}~mix`, socket: 'opacity' };
model.connect({ node: value.id, socket: 'value' }, opacity);
eq(native(model.compile).drive.targets.length, 1, 'signal socket compiles to driver');
const replacement = createNode(model.graph, 'sig:value', { x: 240, y: 800 });
model.edit('add replacement', (g) => withNode(g, replacement));
model.connect({ node: replacement.id, socket: 'value' }, opacity);
eq(model.graph.links.filter((l) => l.to.node === opacity.node && l.to.socket === opacity.socket).length, 1, 'reconnect replaces single input wire');
eq(linkInto(model.graph, opacity.node, opacity.socket)!.from.node, replacement.id, 'new source owns the input');
const base = model.graph.nodes.find((n) => n.id === opacity.node)!.inputs['opacity'];
model.detach(opacity); eq(model.graph.nodes.find((n) => n.id === opacity.node)!.inputs['opacity'], base, 'cut restores untouched stored base');
eq(native(model.compile).drive.targets.length, 0, 'cut signal removes driver');

// Every V2 graph supports moving the final layer to the front, then deleting
// it with reconnect. Accumulator inputs follow both old and new successors.
for (const p of PRESETS) {
  const g = presetToGraph(p), editor = new GraphEditorModel(g);
  const last = p.layers.at(-1)!, head = p.layers[0]!;
  ok(editor.insertOnLink(last.id, { node: `${head.id}~mix`, socket: 'a' }), `${p.name}: insert final pass at front`);
  const moved = native(editor.compile).preset;
  eq(moved.layers.map((l) => l.id), [last.id, ...p.layers.slice(0, -1).map((l) => l.id)], `${p.name}: Mix spine sets reordered layers`);
  eq(JSON.parse(JSON.stringify(moved.layers.find((l) => l.id === last.id))), last, `${p.name}: inserted layer keeps all renderer settings`);
  eq(editor.history.undoDepth, 1, `${p.name}: topology move is one undo`);
  editor.undo(); eq(serialiseGraph(editor.graph), serialiseGraph(g), `${p.name}: topology undo restores exact original`);
  editor.redo(); editor.select(last.id); editor.deleteSelection(true);
  eq(native(editor.compile).preset.layers.map((l) => l.id), p.layers.slice(0, -1).map((l) => l.id), `${p.name}: Ctrl+X reconnects old spine`);
  ok(!editor.graph.nodes.some((n) => [last.id, `${last.id}~mix`, `${last.id}~gate`].includes(n.id)), `${p.name}: delete/reconnect removes owned layer triplet`);
  editor.load(g);
  ok(editor.insertOnLink(`${head.id}~mix`, { node: '~post', socket: 'in' }), `${p.name}: dragging Mix moves its triplet to tail`);
  eq(native(editor.compile).preset.layers.map((l) => l.id), [...p.layers.slice(1).map((l) => l.id), head.id], `${p.name}: moving head to tail updates old and new successors`);
  editor.load(g); editor.select(p.layers[0]!.id); editor.select(p.layers[1]!.id, 'add'); editor.deleteSelection(true);
  eq(native(editor.compile).preset.layers.map((l) => l.id), p.layers.slice(2).map((l) => l.id), `${p.name}: reconnect skips multiple adjacent deleted layers`);
}

const insertion = new GraphEditorModel(original);
const bare = createNode(insertion.graph, 'pass:bloom', { x: 500, y: 400 });
insertion.edit('add bare effect', (g) => withNode(g, bare));
ok(insertion.insertOnLink(bare.id, { node: '~post', socket: 'in' }), 'insert bare accumulator pass creates Mix and Gate');
eq(native(insertion.compile).preset.layers.at(-1)!.id, bare.id, 'new pass reaches renderer via Mix');
const bareMix = insertion.graph.links.find((l) => l.from.node === bare.id && l.to.socket === 'b')!.to.node;
ok(!insertion.insertOnLink(bare.id, { node: bareMix, socket: 'a' }), 'inserting layer into itself refuses');
eq(insertion.history.undoDepth, 2, 'refused insertion does not add history');
insertion.select(bare.id); insertion.deleteSelection(true);
eq(serialise(native(insertion.compile).preset), serialise(preset), 'bare inserted effect deletion restores exact native preset');

// Generic signal insert and comment/reroute edits also join the same history.
const generic = new GraphEditorModel(original);
const a = createNode(generic.graph, 'sig:value', { x: 50, y: 900 });
generic.edit('add signal', (g) => withNode(g, a));
generic.connect({ node: a.id, socket: 'value' }, opacity);
const math = createNode(generic.graph, 'sig:math', { x: 350, y: 900 });
generic.edit('add math', (g) => withNode(g, math));
ok(generic.insertOnLink(math.id, opacity), 'insert compatible math onto signal wire');
eq(linkInto(generic.graph, math.id, 'a')!.from.node, a.id, 'generic insertion links first matching input');
eq(linkInto(generic.graph, opacity.node, opacity.socket)!.from.node, math.id, 'generic insertion reconnects destination');
ok(generic.compile.ok, 'inserted signal chain compiles');
generic.addReroute(opacity, { x: 600, y: 750 });
eq(linkInto(generic.graph, opacity.node, opacity.socket)!.via, [{ x: 600, y: 750 }], 'reroutes persist as points on links');
generic.select(a.id); generic.select(math.id, 'add'); generic.frameSelection(undefined, 'Signal controls');
eq(generic.graph.frames[0]!.label, 'Signal controls', 'comment frames are authored document data');
const duplicatedOriginalIds = new Set(generic.graph.nodes.map((n) => n.id));
generic.duplicateSelected();
eq(generic.selected.size, 2, 'duplicate selects copies');
ok([...generic.selected].every((id) => !duplicatedOriginalIds.has(id)), 'duplicate creates fresh seed ids');
const copied = [...generic.selected];
ok(generic.graph.links.some((l) => copied.includes(l.from.node) && copied.includes(l.to.node)), 'duplicate maps internal endpoints');
eq(generic.graph.links.filter((l) => copied.includes(l.from.node) && l.to.node === opacity.node).length, 0, 'duplicate never steals external destinations');
generic.undo(); eq(generic.graph.nodes.filter((n) => copied.includes(n.id)).length, 0, 'duplicate undo removes copies');
const secondSignal = createNode(generic.graph, 'sig:value', { x: 350, y: 1100 });
generic.edit('add second signal', (g) => withNode(g, secondSignal));
const secondOpacity = { node: `${second}~mix`, socket: 'opacity' };
generic.connect({ node: secondSignal.id, socket: 'value' }, secondOpacity);
ok(generic.insertOnLink(math.id, secondOpacity), 'moving connected math node splices old signal chain');
eq(linkInto(generic.graph, opacity.node, opacity.socket)!.from.node, a.id, 'old destination reconnects to original signal source');
eq(linkInto(generic.graph, math.id, 'a')!.from.node, secondSignal.id, 'moved math input follows new wire');
ok(generic.compile.ok, 'moved signal chains stay compilable');

// Cut samples the actual cubic and handles endpoints, reroutes and collinear
// strokes. One stroke cuts all crossed wires in a single undo entry.
ok(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 }), 'crossing lines intersect');
ok(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 15, y: 0 }), 'collinear overlapping cut counts');
ok(!segmentsIntersect({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }), 'separated collinear lines do not cut');
ok(rectsIntersect({ x: 10, y: 10, w: -10, h: -10 }, { x: 0, y: 0, w: 1, h: 1 }), 'negative box selection works');
const curve = wirePolyline({ x: 0, y: 0 }, { x: 100, y: 200 });
eq(curve[12], { x: 50, y: 100 }, 'cut cubic has same midpoint as rendered wire');
const cutting = new GraphEditorModel(original), beforeCut = serialiseGraph(cutting.graph);
const historyBeforeCut = cutting.history.undoDepth;
const wirePosition = (ref: SocketRef): Point => ({ x: ref.node === '~post' ? 100 : 0, y: ref.node === '~post' ? 200 : 0 });
const count = cutting.cutLinks([{ x: 40, y: 100 }, { x: 60, y: 100 }], wirePosition, (l) => l.to.node === '~post' ? curve : [{ x: 200, y: 0 }, { x: 200, y: 200 }]);
eq(count, 1, 'cut crosses cubic path');
eq(cutting.history.undoDepth, historyBeforeCut + 1, 'whole cut stroke is one history entry');
ok(!cutting.compile.ok, 'cut leaves invalid frame chain editable');
cutting.undo(); eq(serialiseGraph(cutting.graph), beforeCut, 'cut undo restores all wires');

// The history protocol commits only after a successful restoration.
const history = new GraphEditorHistory(4);
for (let i = 0; i < 6; i++) history.record({ label: `edit ${i}`, before: String(i), after: String(i + 1) });
eq(history.undoDepth, 4, 'history bound'); eq(history.dropped, 2, 'history tracks discarded snapshots');
ok(!history.canReplayToLoaded, 'history explains bounded revert');
const peek = history.peekUndo(); eq(history.peekUndo(), peek, 'peek is read-only'); eq(history.undoDepth, 4, 'peek does not advance');
history.commitUndo(); eq(history.redoDepth, 1, 'commit after successful restore opens redo');
ok(!history.record({ label: 'noop', before: '7', after: '7' }), 'equal canonical snapshots ignored');
eq(history.redoDepth, 1, 'no-op record preserves redo');
history.reset(); eq(history.dropped, 0, 'load clears history accounting');
const badUndo = new GraphEditorModel(original);
badUndo.history.record({ label: 'corrupt test snapshot', before: 'invalid', after: serialiseGraph(original) });
assert.throws(() => badUndo.undo()); assertions++;
eq(badUndo.history.undoDepth, 1, 'failed snapshot parse does not commit undo');
eq(serialiseGraph(badUndo.graph), serialiseGraph(original), 'failed undo does not change graph');

// AVS byte edits are graph edits and use exactly the same history.
const bytes = new Uint8Array(readFileSync('assets/avs-presets/winamp-5-picks/UnConeD - Reflectocube.avs'));
const avs = new GraphEditorModel(avsToGraph(bytes, 'AVS check'));
const avsNode = avs.graph.nodes.find((n) => n.kind === 'avs-preset')!;
const recordPaths = avsNodeModel(avsNode).nodes.map((n) => n.path);
ok(recordPaths.length > 1, 'AVS fixture has reorderable records');
avs.edit('AVS reorder', (g) => withNode(g, avsReorder(avsNode, null, [...recordPaths].reverse())));
eq(avs.history.undoDepth, 1, 'AVS reorder joins graph undo'); avs.undo();
eq(avsNodeBytes(avs.graph.nodes.find((n) => n.kind === 'avs-preset')!), bytes, 'AVS undo restores byte-exact source');
const avsGood = avs.lastGood;
avs.patchNode(avsNode.id, { props: { ...avsNode.props, bytes: 'AQID' } });
ok(!avs.compile.ok && avs.compile.errors.some((e) => e.code === 'avs-bytes'), 'malformed AVS bytes are an editable diagnostic');
ok(avs.lastGood === avsGood, 'malformed AVS edit preserves the last good AVS picture');
avs.undo(); eq(avsNodeBytes(avs.graph.nodes.find((n) => n.kind === 'avs-preset')!), bytes, 'malformed AVS undo returns exact bytes');

// Pure keyboard focus and view geometry. View moves are session navigation,
// and never create graph edit history; zoom holds the world point at pointer.
eq(nextFocusRegion('transport'), 'library', 'F6 wraps from bottom bar');
eq(nextFocusRegion('library', true), 'transport', 'Shift+F6 wraps backwards');
eq(nextFocusRegion('hidden', false, ['picture', 'canvas']), 'picture', 'hidden region falls back to first visible panel');
eq(nextFocusRegion(null, true), 'transport', 'reverse F6 starts at last region');
model.load(original); model.select(first); const focused = model.focusNearest('right');
ok(focused !== first && focused !== null, 'arrow focuses a node to the right');
eq(model.history.undoDepth, 0, 'keyboard focus does not edit graph');
model.setView({ x: 10, y: 20, zoom: 1 }); model.zoomAt(2, { x: 210, y: 120 });
eq(model.graph.view, { x: -190, y: -80, zoom: 2 }, 'zoom preserves pointer world point');
model.pan(10, 15); eq(model.graph.view, { x: -180, y: -65, zoom: 2 }, 'pan moves view');
model.zoomAt(100, { x: 0, y: 0 }); eq(model.graph.view!.zoom, 2.5, 'zoom has finite maximum');
eq(model.history.undoDepth, 0, 'navigation stays outside undo');
model.select(first); model.moveSelected(10, 0); model.pan(500, 100);
const navigatedView = model.graph.view;
model.undo(); eq(model.graph.view, navigatedView, 'undo preserves current session pan and zoom');
model.redo(); eq(model.graph.view, navigatedView, 'redo preserves current session pan and zoom');
model.beginTransaction('cancel moved selection'); model.moveSelected(20, 20); model.pan(10, 20);
const cancelledView = model.graph.view;
model.cancelTransaction(); eq(model.graph.view, cancelledView, 'cancelled drag preserves viewport navigation');
model.select(first); model.selectBox({ x: -10000, y: -10000, w: 10, h: 10 });
eq(model.selected.size, 0, 'empty replace box clears selection');
eq(model.focused, null, 'empty replace box clears stale focused node');
model.select(first); model.select(first, 'subtract'); eq(model.focused, null, 'subtracting final selection clears focus');

console.log(`Node Studio model PASS (${assertions} assertions): selection, transactions, typed wires, retained compilation, native triplet insert/reorder/reconnect across ${PRESETS.length} V2 presets, cut geometry, frames, clipboard, bounded snapshot history, byte-exact AVS undo, keyboard focus and view.`);
