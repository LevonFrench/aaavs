// Declared groups preserve native compilation; history remains the root document.
import assert from 'node:assert/strict';
import { PRESETS } from '../src/presets/index.ts';
import { serialise } from '../src/preset.ts';
import { presetToGraph } from '../src/graph/migrate.ts';
import { compileGraph, type CompileResult } from '../src/graph/compile.ts';
import { parseGraph, serialiseGraph, withLink, type Graph, type GraphNode, type GroupDef } from '../src/graph/schema.ts';
import { BUILTIN_GROUPS, expandGroups, groupSelection, instantiateGroup, ungroupInstance, exportGroupBundle, parseGroupBundle, serialiseGroupBundle, insertGroupBundle } from '../src/graph/groups.ts';
import { GraphEditorModel, createNode } from '../src/studio-next/model.ts';
import { nodeSockets } from '../src/graph/catalogue.ts';

let assertions = 0;
const ok = (a: unknown, message: string): void => { assert.ok(a, message); assertions++; };
const eq = (a: unknown, b: unknown, message: string): void => { assert.deepEqual(a, b, message); assertions++; };
function native(result: CompileResult): Extract<CompileResult, { ok: true; lane: 'native' }> {
  if (!result.ok) assert.fail(result.errors.map((e) => `${e.code}:${e.node} ${e.message}`).join('\n'));
  eq(result.lane, 'native', 'native lane'); return result as Extract<CompileResult, { ok: true; lane: 'native' }>;
}
function refused(graph: Graph, code: string, message: string): void {
  const result = compileGraph(graph); ok(!result.ok && result.errors.some((e) => e.code === code), message);
}
const original = presetToGraph(PRESETS[0]!);
eq(serialiseGraph({ ...original, groups: [] }), serialiseGraph(original), 'empty additive groups keep original canonical JSON');
eq(serialiseGraph(parseGraph(serialiseGraph(original))), serialiseGraph(original), 'old JSON roundtrip unchanged');

for (const preset of PRESETS) {
  const graph = presetToGraph(preset), exact = serialise(preset);
  const whole = groupSelection(graph, new Set(graph.nodes.map((n) => n.id)), 'Whole');
  eq(serialise(native(compileGraph(whole.graph)).preset), exact, `${preset.name}: whole graph grouping preserves IDs and renderer data`);
  const nested = groupSelection(whole.graph, new Set([whole.node.id]), 'Nested');
  eq(serialise(native(compileGraph(nested.graph)).preset), exact, `${preset.name}: nested grouping preserves seed identity`);
  const unwrapped = ungroupInstance(nested.graph, nested.node.id);
  eq(serialise(native(compileGraph(unwrapped.graph)).preset), exact, `${preset.name}: nested ungroup preserves native result`);
  const flat = ungroupInstance(unwrapped.graph, whole.node.id);
  eq(serialise(native(compileGraph(flat.graph)).preset), exact, `${preset.name}: full ungroup preserves native result`);
  const id = preset.layers[0]!.id;
  const triplet = groupSelection(graph, new Set([id, `${id}~mix`, `${id}~gate`]), 'Layer');
  eq(serialise(native(compileGraph(triplet.graph)).preset), exact, `${preset.name}: declared layer boundary preserves accumulator topology`);
  eq(serialise(native(compileGraph(ungroupInstance(triplet.graph, triplet.node.id).graph)).preset), exact, `${preset.name}: layer boundary ungroup unchanged`);
}

// Built-in timing is the renderer's real Gate (look-ahead and anchor retained).
const sustain = instantiateGroup(original, BUILTIN_GROUPS[0]!, { x: 10, y: 20 });
const firstLayer = PRESETS[0]!.layers[0]!.id;
const gated = withLink(sustain.graph, { from: { node: sustain.node.id, socket: 'gate' }, to: { node: `${firstLayer}~mix`, socket: 'factor' } });
const gateResult = native(compileGraph(gated));
eq(gateResult.preset.layers[0]!.envelope, { attackBeats: 0, holdBeats: 8.5, releaseBeats: 2 }, 'Sustain expands to exact structural envelope');
eq(gateResult.preset.layers[0]!.trigger.division, '2bar', 'Sustain exact trigger division');
eq(gateResult.preset.layers[0]!.anchor, 'start', 'Sustain retains native start anchor');
const gateEditor = new GraphEditorModel(gated);
gateEditor.setInput(sustain.node.id, 'hold', 3.5);
eq(native(gateEditor.compile).preset.layers[0]!.envelope.holdBeats, 3.5, 'declared timing base edits native Gate field');
ok(nodeSockets(sustain.node, gated)?.inputs.some((p) => p.name === 'hold' && !p.drivable), 'group sockets declare timing structural');
const source = createNode(gated, 'sig:value', { x: 0, y: 0 });
refused(withLink({ ...gated, nodes: [...gated.nodes, source] }, { from: { node: source.id, socket: 'value' }, to: { node: sustain.node.id, socket: 'hold' } }), 'group-structural', 'live wire into timing refused');
ok(!gateEditor.connect({ node: source.id, socket: 'value' }, { node: sustain.node.id, socket: 'hold' }), 'model refuses missing/structural source');

// Reuse creates independent namespaces; local wrapping keeps existing identity.
const second = instantiateGroup(sustain.graph, BUILTIN_GROUPS[0]!, { x: 10, y: 20 });
const expanded = expandGroups(second.graph); ok(expanded.ok, 'two reusable copies expand');
if (expanded.ok) {
  ok(expanded.graph.nodes.some((n) => n.id === `${sustain.node.id}/gate`), 'first library runtime id is namespaced');
  ok(expanded.graph.nodes.some((n) => n.id === `${second.node.id}/gate`), 'second library runtime id is independently namespaced');
}
const nestedBody = groupSelection({ ...original, nodes: [source], links: [], frames: [] }, new Set([source.id]), 'Inner');
const wrapper = groupSelection(nestedBody.graph, new Set([nestedBody.node.id]), 'Outer');
const bundle = parseGroupBundle(serialiseGroupBundle(exportGroupBundle(wrapper.graph, wrapper.node.kind.slice(6))));
eq(bundle.groups.length, 2, 'saved bundle includes nested definition snapshots');
const imported = insertGroupBundle(original, bundle, { x: 0, y: 0 });
const beforeUngroup = expandGroups(imported.graph); ok(beforeUngroup.ok, 'nested bundle expands after insertion');
const afterUngroup = expandGroups(ungroupInstance(imported.graph, imported.node.id).graph); ok(afterUngroup.ok, 'nested preserve child expands after parent ungroup');
if (beforeUngroup.ok && afterUngroup.ok) eq(beforeUngroup.graph.nodes.map((n) => n.id).sort(), afterUngroup.graph.nodes.map((n) => n.id).sort(), 'ungrouping normal namespace retains nested preserve identity');
const partlyUngrouped = ungroupInstance(imported.graph, imported.node.id).graph;
const innerInstance = partlyUngrouped.nodes.find((n) => n.kind.startsWith('group:'))!;
const completelyUngrouped = expandGroups(ungroupInstance(partlyUngrouped, innerInstance.id).graph);
if (beforeUngroup.ok && completelyUngrouped.ok) eq(beforeUngroup.graph.nodes.map((n) => n.id).sort(), completelyUngrouped.graph.nodes.map((n) => n.id).sort(), 'repeated ungroup keeps previous runtime namespace');
const importedAgain = insertGroupBundle(imported.graph, bundle, { x: 0, y: 0 });
ok(importedAgain.node.kind !== imported.node.kind, 'library import collision remaps definitions');
ok(expandGroups(importedAgain.graph).ok, 'collision-remapped dependency bundle expands');

// One undo history crosses nested editing, while root and group view stay session navigation.
const editor = new GraphEditorModel(original);
editor.select(firstLayer); ok(editor.groupSelected('Source'), 'model wraps source');
const groupId = editor.focused!, documentGrouped = serialiseGraph(editor.document), rootGood = editor.lastGood;
ok(editor.enterGroup(groupId), 'enter group');
eq(editor.scopePath, [groupId], 'breadcrumb stores instance path');
eq(editor.runtimeId(firstLayer), firstLayer, 'local wrapping meter uses unchanged runtime id');
editor.select(firstLayer); editor.moveSelected(25, 10); editor.pan(500, 100);
const insideView = editor.graph.view;
ok(editor.undo(), 'undo inner edit from root history'); eq(editor.graph.view, insideView, 'inner viewport survives root undo');
eq(serialiseGraph(editor.document), documentGrouped, 'inner undo restores whole root snapshot');
ok(editor.redo(), 'redo inner edit');
const colorPort = editor.exposeInput(firstLayer, 'color', 'Colour'); ok(colorPort, 'expose typed input');
const framePort = editor.exposeOutput(firstLayer, 'frame', 'Picture'); ok(framePort, 'expose output can reuse existing declaration');
eq(editor.runtimeSocket({ node: firstLayer, socket: 'frame' }), { node: firstLayer, socket: 'frame' }, 'inner output meter points at flat node');
ok(editor.currentGroup!.interface.inputs.some((p) => p.name === colorPort && p.type === 'color'), 'declared interface is stored in root');
const amountSlot = nodeSockets(editor.graph.nodes[0]!, editor.graph)!.inputs.find((p) => p.type === 'signal' && p.drivable)!;
const amountPort = editor.exposeInput(firstLayer, amountSlot.name, 'Amount')!;
ok(editor.detach({ node: firstLayer, socket: amountSlot.name }), 'detach boundary input binding');
ok(!editor.compile.ok, 'unconnected declaration is editable diagnostic');
ok(editor.lastGood !== null, 'draft interface retains a successful picture');
ok(editor.connect({ node: '$in', socket: amountPort }, { node: firstLayer, socket: amountSlot.name }), 'virtual input wire rebinds declaration');
ok(editor.compile.ok, 'rebound declaration compiles');
ok(editor.detach({ node: '$out', socket: framePort! }), 'detach virtual output creates draft');
ok(!editor.compile.ok, 'draft output is refused');
ok(editor.connect({ node: firstLayer, socket: 'frame' }, { node: '$out', socket: framePort! }), 'virtual output rebinds declaration');
ok(editor.compile.ok, 'rebound output recompiles');
const cutGood = editor.lastGood, beforeCutDepth = editor.history.undoDepth;
const cutAmount = editor.cutLinks([{ x: 50, y: -10 }, { x: 50, y: 10 }], () => ({ x: 0, y: 0 }), (link) => link.to.node === '$out' ? [{ x: 0, y: 0 }, { x: 100, y: 0 }] : [{ x: 0, y: 100 }, { x: 100, y: 100 }]);
eq(cutAmount, 1, 'Ctrl drag cuts a virtual declared output wire');
ok(!editor.compile.ok && editor.lastGood === cutGood, 'cut boundary keeps last good picture');
eq(editor.history.undoDepth, beforeCutDepth + 1, 'boundary cut is one root history snapshot');
editor.undo(); ok(editor.compile.ok, 'undo boundary cut restores compile');
ok(editor.patchGroupPort('input', amountPort, { label: 'Strength', default: 0.75 }), 'interface label/base edits are undoable');
const nestedSelection = new Set(editor.graph.nodes.map((n) => n.id)); editor.selected.clear(); for (const id of nestedSelection) editor.selected.add(id);
ok(editor.groupSelected('Nested source'), 'wrap inner nodes with declared parent interface');
ok(editor.compile.ok, 'nested selection rebinds existing parent interface');
ok(editor.ungroupSelected(), 'ungroup inner selection with parent interface');
ok(editor.compile.ok, 'ungroup rebinds parent declarations');
ok(editor.removeGroupPort('input', amountPort), 'unexpose declared input');
ok(editor.leaveGroup(), 'leave group');
eq(editor.scopePath, [], 'leave restores root scope');
eq(editor.runtimeSocket({ node: groupId, socket: framePort! }), { node: firstLayer, socket: 'frame' }, 'outer group output meter follows declared source');
ok(editor.ungroupSelected(), 'ungroup model restores source');
ok(editor.compile.ok && rootGood !== null, 'ungroup compile remains valid');
editor.undo(); ok(editor.document.nodes.some((n) => n.id === groupId), 'cold root undo restores instance and definitions');
editor.select(groupId); editor.duplicateSelected();
const duplicate = editor.graph.nodes.find((n) => editor.selected.has(n.id))!;
eq(duplicate.props['preserveIds'], false, 'duplicate group gets new seed identity');
const clipboardEditor = new GraphEditorModel(gated); clipboardEditor.select(sustain.node.id); clipboardEditor.copySelection();
clipboardEditor.load(original); ok(clipboardEditor.pasteClipboard(), 'group clipboard survives opening a different document');
const pastedGroup = clipboardEditor.graph.nodes.find((n) => n.kind.startsWith('group:'))!;
ok(clipboardEditor.groupDefinition(pastedGroup.kind.slice(6)), 'group clipboard carries declared definition snapshot');
ok(clipboardEditor.compile.ok, 'pasted reusable group compiles in other document');

// Saved groups are snapshots; updates are explicit, atomic and undoable.
const savedEditor = new GraphEditorModel(gated), savedSnapshot = exportGroupBundle(gated, sustain.node.kind.slice(6));
const changed = { ...savedSnapshot, groups: savedSnapshot.groups.map((g) => ({ ...g, name: 'Updated sustain', version: 2, interface: { ...g.interface, inputs: g.interface.inputs.map((p) => p.name === 'hold' ? { ...p, default: 99 } : p) } })) };
eq(savedEditor.groupDefinition(sustain.node.kind.slice(6))!.name, 'Sustain', 'external saved edit cannot mutate instance definition');
ok(savedEditor.updateGroupBundle(sustain.node.kind.slice(6), changed), 'explicit saved bundle update applies');
eq(savedEditor.groupDefinition(sustain.node.kind.slice(6))!.name, 'Updated sustain', 'explicit update replaces snapshot metadata');
eq(native(savedEditor.compile).preset.layers[0]!.envelope.holdBeats, 8.5, 'explicit update retains stored instance base');
savedEditor.undo(); eq(savedEditor.groupDefinition(sustain.node.kind.slice(6))!.version, 1, 'single undo restores prior definition version');

// Refusals are actionable, bounded and never execute undeclared dummy nodes.
refused({ ...sustain.graph, groups: [] }, 'group-missing', 'missing definition refused');
const def = BUILTIN_GROUPS[0]!;
const definitionGraph = (definition: GroupDef): Graph => ({ ...sustain.graph, groups: [definition] });
refused(definitionGraph({ ...def, interface: { ...def.interface, outputs: [{ ...def.interface.outputs[0]!, source: undefined }] } }), 'group-interface', 'unbound output refused');
refused(definitionGraph({ ...def, interface: { ...def.interface, inputs: [{ ...def.interface.inputs[0]!, targets: [{ node: 'gate', path: ['__proto__', 'bad'] }] }] } }), 'group-interface', 'prototype field binding refused');
refused(definitionGraph({ ...def, interface: { ...def.interface, inputs: [{ ...def.interface.inputs[0]!, type: 'color' }] } }), 'group-type', 'wrong structural type refused');
const recursive: GroupDef = { id: 'recursive', name: 'Recursive', version: 1, interface: { inputs: [], outputs: [] }, nodes: [{ id: 'again', kind: 'group:recursive', x: 0, y: 0, inputs: {}, props: {} }], links: [], frames: [] };
const rootInstance: GraphNode = { id: 'instance', kind: 'group:recursive', x: 0, y: 0, inputs: {}, props: {} };
refused({ ...original, groups: [recursive], nodes: [...original.nodes, rootInstance] }, 'group-recursion', 'recursive dependency refused');
const chain = Array.from({ length: 17 }, (_, i): GroupDef => ({ ...recursive, id: `depth-${i}`, name: `Depth ${i}`, nodes: i === 16 ? [] : [{ ...rootInstance, kind: `group:depth-${i + 1}` }] }));
refused({ ...original, groups: chain, nodes: [...original.nodes, { ...rootInstance, kind: 'group:depth-0' }] }, 'group-limit', 'depth above sixteen refused');
const huge: GroupDef = { ...recursive, id: 'huge', nodes: Array.from({ length: 4097 }, (_, i) => ({ ...source, id: `signal-${i}` })) };
refused({ ...original, groups: [huge], nodes: [...original.nodes, { ...rootInstance, kind: 'group:huge' }] }, 'group-limit', 'expanded node cap refused');
const local = groupSelection(original, new Set([firstLayer]));
refused({ ...local.graph, nodes: [...local.graph.nodes, original.nodes.find((n) => n.id === firstLayer)!] }, 'group-id', 'seed-preserving identity collision refused');
assert.throws(() => parseGraph(serialiseGraph(definitionGraph({ ...def, interface: { ...def.interface, inputs: [{ ...def.interface.inputs[0]!, targets: [{ node: 'gate', path: ['constructor'] }] }] } }))), /prototype/); assertions++;
assert.throws(() => parseGroupBundle({ version: 1, root: 'missing', groups: [def] }), /missing/); assertions++;

// Public driven sockets and inner sockets both identify the actual hot write.
const drivenEditor = new GraphEditorModel(original), pass = original.nodes.find((n) => n.id === firstLayer)!;
const parameter = nodeSockets(pass, original)!.inputs.find((p) => p.type === 'signal' && p.drivable)!;
drivenEditor.edit('add value', (g) => ({ ...g, nodes: [...g.nodes, source] }));
drivenEditor.connect({ node: source.id, socket: 'value' }, { node: firstLayer, socket: parameter.name });
drivenEditor.select(firstLayer); drivenEditor.groupSelected('Driven source');
const drivenGroup = drivenEditor.focused!, driven = native(drivenEditor.compile).drive.targets[0]!;
eq(driven.destination!.node, drivenGroup, 'driver public destination addresses group instance');
eq(driven.resolvedDestination, { node: firstLayer, socket: parameter.name }, 'driver resolved destination addresses inner field');
drivenEditor.detach(driven.destination!);
eq(serialise(native(drivenEditor.compile).preset), serialise(PRESETS[0]!), 'cut group driver restores untouched original base and aliases');
const invalidInner = createNode(original, 'sig:step', { x: 0, y: 0 });
const invalidWrapped = groupSelection({ ...original, nodes: [...original.nodes, { ...invalidInner, props: { steps: [true] } }] }, new Set([invalidInner.id]));
const innerError = compileGraph(invalidWrapped.graph);
ok(!innerError.ok, 'malformed disconnected signal inside group refused');
if (!innerError.ok) {
  eq(innerError.errors[0]!.node, invalidWrapped.node.id, 'inner diagnostic addresses visible wrapper');
  eq(innerError.errors[0]!.path, [invalidWrapped.node.id, invalidInner.id], 'inner diagnostic carries navigation path');
}
refused({ ...sustain.graph, nodes: sustain.graph.nodes.map((n) => n.id === sustain.node.id ? { ...n, inputs: { ...n.inputs, unknown: 1 } } : n) }, 'group-interface', 'undeclared instance input refused');
refused({ ...sustain.graph, nodes: sustain.graph.nodes.map((n) => n.id === sustain.node.id ? { ...n, inputs: { ...n.inputs, hold: 'wrong' } } : n) }, 'group-type', 'incompatible input base refused');
const colourEditor = new GraphEditorModel(original); colourEditor.select(firstLayer); colourEditor.groupSelected('Colour source');
const colourInstance = colourEditor.focused!; colourEditor.enterGroup(colourInstance);
const colourName = colourEditor.exposeInput(firstLayer, 'color')!;
colourEditor.leaveGroup(); colourEditor.setInput(colourInstance, colourName, 'accent');
eq(native(colourEditor.compile).preset.layers[0]!.palette, 'accent', 'declared colour base writes semantic palette slot');
colourEditor.ungroupSelected(); eq(native(colourEditor.compile).preset.layers[0]!.palette, 'accent', 'ungroup keeps declared colour base');
const fieldEditor = new GraphEditorModel(original); fieldEditor.select(`${firstLayer}~gate`); fieldEditor.groupSelected('Timing');
const fieldInstance = fieldEditor.focused!; fieldEditor.enterGroup(fieldInstance);
const holdPort = fieldEditor.exposeField(`${firstLayer}~gate`, ['envelope', 'holdBeats'], 'Hold')!;
ok(holdPort, 'native Gate property can become declared structural input');
ok(!fieldEditor.currentGroup!.interface.inputs.find((p) => p.name === holdPort)!.drivable, 'exposed timing field is structural');
eq(fieldEditor.exposeField(`${firstLayer}~gate`, ['__proto__', 'holdBeats']), null, 'model refuses exposing prototype field');
fieldEditor.leaveGroup(); fieldEditor.setInput(fieldInstance, holdPort, 2.25);
eq(native(fieldEditor.compile).preset.layers[0]!.envelope.holdBeats, 2.25, 'exposed Gate property base changes exact native timing');

const aliasGraph = { ...original, nodes: original.nodes.map((n) => n.id === firstLayer ? { ...n, inputs: { ...n.inputs, gain: 0.42 } } : n) };
const aliasEditor = new GraphEditorModel(aliasGraph), aliasPreset = serialise(native(aliasEditor.compile).preset);
aliasEditor.edit('add driver', (g) => ({ ...g, nodes: [...g.nodes, source] }));
aliasEditor.connect({ node: source.id, socket: 'value' }, { node: firstLayer, socket: 'orbitGain' }); aliasEditor.select(firstLayer); aliasEditor.groupSelected('Alias source');
const aliasTarget = native(aliasEditor.compile).drive.targets[0]!.destination!; aliasEditor.detach(aliasTarget);
eq(serialise(native(aliasEditor.compile).preset), aliasPreset, 'generic alias base remains verbatim through grouping and cut');

console.log(`Graph groups PASS (${assertions} assertions): legacy JSON, exact native identity/topology across ${PRESETS.length} V2 presets, built-in Gate timing, nested bundle snapshots, root history/scopes, declared boundaries, explicit update and bounded refusals.`);
