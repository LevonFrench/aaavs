// The graph editor's operations, history and geometry. No DOM, GPU or clock.
// Invalid intermediate graphs stay editable; only the last successful compile
// is presented by the host. Drags use one snapshot transaction.
import { ALWAYS_ON, compileGraph, type CompileResult } from '../graph/compile.ts';
import { canConnect, kindSockets } from '../graph/catalogue.ts';
import { passType } from '../graph/pass-params.ts';
import { signalNode, type SocketType } from '../graph/signals.ts';
import { GROUP_INPUT_ID, GROUP_OUTPUT_ID, groupDefinition, groupSelection, ungroupInstance, instantiateGroup, insertGroupBundle, exportGroupBundle, type GroupBundle } from '../graph/groups.ts';
import { readPassParam } from '../graph/pass-params.ts';
import type { Palette } from '../contracts.ts';
import {
  findNode, freshId, linkInto, parseGraph, serialiseGraph, withLink, withNode, withoutLink, withoutNodes,
  type Graph, type GraphLink, type GraphNode, type GroupDef, type GroupInput, type GroupOutput, type SocketRef, type SocketValue,
} from '../graph/schema.ts';

export interface Point { readonly x: number; readonly y: number }
export interface Rect extends Point { readonly w: number; readonly h: number }
export type SelectionMode = 'replace' | 'add' | 'subtract' | 'toggle';
export type Direction = 'left' | 'right' | 'up' | 'down';
export type GoodCompile = Extract<CompileResult, { ok: true }>;
export interface GraphHistoryEntry { readonly label: string; readonly before: string; readonly after: string }

const defaultPalette = (): Palette => ({
  name: 'studio',
  bg: { l: 0.02, c: 0.01, h: 250, intensity: 1 },
  primary: { l: 0.78, c: 0.18, h: 205, intensity: 2 },
  secondary: { l: 0.7, c: 0.2, h: 320, intensity: 1.5 },
  accent: { l: 0.9, c: 0.15, h: 80, intensity: 2.5 },
  ramp: [],
});

/** The AvsEditorHistory record / peek / commit protocol, with graph snapshots. */
export class GraphEditorHistory {
  private past: GraphHistoryEntry[] = [];
  private future: GraphHistoryEntry[] = [];
  private droppedSteps = 0;
  constructor(readonly limit = 64) {
    if (!Number.isInteger(limit) || limit < 1) throw new Error('History limit must be a positive integer.');
  }
  get undoDepth(): number { return this.past.length; }
  get redoDepth(): number { return this.future.length; }
  get dropped(): number { return this.droppedSteps; }
  get canReplayToLoaded(): boolean { return this.droppedSteps === 0; }
  record(entry: GraphHistoryEntry): boolean {
    if (entry.before === entry.after) return false;
    this.past.push({ ...entry }); this.future = [];
    while (this.past.length > this.limit) { this.past.shift(); this.droppedSteps++; }
    return true;
  }
  peekUndo(): GraphHistoryEntry | null { return this.past.at(-1) ?? null; }
  peekRedo(): GraphHistoryEntry | null { return this.future.at(-1) ?? null; }
  commitUndo(): void { const e = this.past.pop(); if (e) this.future.push(e); }
  commitRedo(): void { const e = this.future.pop(); if (e) this.past.push(e); }
  reset(): void { this.past = []; this.future = []; this.droppedSteps = 0; }
}

export function connectionProblem(graph: Graph, from: SocketRef, to: SocketRef): string | null {
  const source = findNode(graph, from.node), destination = findNode(graph, to.node);
  if (!source || !destination) return 'A socket node no longer exists.';
  const output = kindSockets(source.kind, graph)?.outputs.find((s) => s.name === from.socket);
  const input = kindSockets(destination.kind, graph)?.inputs.find((s) => s.name === to.socket);
  if (!output || !input) return 'That socket is not available on this node.';
  if (!canConnect(output.type, input.type)) return `A ${output.type} cannot feed a ${input.type} input.`;
  if (!input.drivable && !['frame', 'color', 'audio'].includes(input.type)) return 'This setting cannot be driven.';
  return null;
}

/** Defaults are catalogue values; never substitute a stored alias on an edit. */
export function createNode(graph: Graph, kind: string, at: Point): GraphNode {
  const sockets = kindSockets(kind, graph);
  if (!sockets) throw new Error(`Unknown node kind '${kind}'.`);
  const inputs: Record<string, SocketValue> = {};
  for (const input of sockets.inputs) {
    if (input.param?.default !== null && input.param?.default !== undefined) inputs[input.name] = input.param.default;
    else if (input.default !== undefined) inputs[input.name] = input.default;
  }
  let props: Record<string, unknown> = { ...(signalNode(kind)?.props ?? {}) };
  if (kind.startsWith('pass:')) props = { family: passType(kind.slice(5))!.family, enabled: true, palette: 'primary', resolutionScale: 1 };
  if (kind === 'mix') props = { blend: 'add' };
  if (kind === 'gate') props = { trigger: { ...ALWAYS_ON.trigger }, envelope: { ...ALWAYS_ON.envelope }, anchor: ALWAYS_ON.anchor };
  if (kind === 'palette') {
    const existing = graph.nodes.find((n) => n.kind === 'palette')?.props;
    props = { ...(existing ?? {}), palette: existing?.['palette'] ?? defaultPalette() };
  }
  const base = kind.replace(/^pass:|^sig:/, '').replace(/[^a-zA-Z0-9_-]/g, '-');
  return { id: freshId(graph, base), kind, x: at.x, y: at.y, inputs, props };
}

export const defaultNodeBounds = (node: GraphNode): Rect => ({ x: node.x, y: node.y, w: 190, h: node.collapsed ? 32 : 120 });
const edge = (from: SocketRef, to: SocketRef): GraphLink => ({ from, to });
const frameRef = (id: string): SocketRef => ({ node: id, socket: 'frame' });

/** A selected native pass represents its Mix on the frame spine. */
function mixForPass(graph: Graph, pass: string): GraphNode | undefined {
  const destination = graph.links.find((l) => l.from.node === pass && l.from.socket === 'frame' && l.to.socket === 'b');
  const node = destination && findNode(graph, destination.to.node);
  return node?.kind === 'mix' ? node : undefined;
}

function reconnectRemoved(graph: Graph, removed: ReadonlySet<string>): Graph {
  let next = withoutNodes(graph, removed);
  const sourceBefore = (from: SocketRef, visited = new Set<string>()): SocketRef | null => {
    if (!removed.has(from.node)) return from;
    if (visited.has(from.node)) return null;
    visited.add(from.node);
    const node = findNode(graph, from.node);
    if (!node) return null;
    const preferred = node.kind === 'mix' ? 'a' : 'in';
    const output = kindSockets(node.kind, graph)?.outputs.find((s) => s.name === from.socket);
    const incoming = graph.links.filter((l) => l.to.node === node.id);
    incoming.sort((a, b) => Number(b.to.socket === preferred) - Number(a.to.socket === preferred));
    for (const link of incoming) {
      const parent = findNode(graph, link.from.node);
      const socket = parent && kindSockets(parent.kind, graph)?.outputs.find((s) => s.name === link.from.socket);
      if (!output || !socket || !canConnect(socket.type, output.type)) continue;
      const found = sourceBefore(link.from, new Set(visited));
      if (found) return found;
    }
    return null;
  };
  for (const link of graph.links) {
    if (!removed.has(link.from.node) || removed.has(link.to.node)) continue;
    const from = sourceBefore(link.from);
    if (from && !connectionProblem(next, from, link.to)) next = withLink(next, edge(from, link.to));
  }
  return next;
}

/** Insert or reorder a complete native layer, preserving pass/Mix/Gate ids. */
export function insertNodeOnLink(graph: Graph, nodeId: string, to: SocketRef): Graph | null {
  const node = findNode(graph, nodeId), original = linkInto(graph, to.node, to.socket);
  if (!node || !original || node.id === to.node || node.id === original.from.node) return null;
  if (node.kind === 'mix') {
    const layer = linkInto(graph, node.id, 'b');
    if (layer && findNode(graph, layer.from.node)?.kind.startsWith('pass:')) return insertNodeOnLink(graph, layer.from.node, to);
  }
  if (node.kind.startsWith('pass:')) {
    const target = findNode(graph, to.node);
    if (!(target?.kind === 'mix' && to.socket === 'a') && !(target?.kind === 'post' && to.socket === 'in') && !(target?.kind === 'output' && to.socket === 'in')) return null;
    let next = graph;
    let mix = mixForPass(graph, node.id);
    if (mix?.id === to.node || mix?.id === original.from.node) return null;
    if (mix) {
      const under = linkInto(graph, mix.id, 'a');
      if (!under) return null;
      // Detach only the Mix from its old spine. Keep its pass and Gate.
      next = { ...graph, links: graph.links.filter((l) => l.from.node !== mix!.id && !(l.to.node === mix!.id && l.to.socket === 'a') && !(l.to.node === node.id && l.to.socket === 'in')) };
      for (const outgoing of graph.links.filter((l) => l.from.node === mix!.id)) next = withLink(next, edge(under.from, outgoing.to));
    } else {
      mix = createNode(next, 'mix', { x: node.x + 44, y: node.y + 380 });
      next = withNode(next, mix);
      const gate = createNode(next, 'gate', { x: node.x - 180, y: node.y + 580 });
      next = withNode(next, { ...gate, collapsed: true });
      next = withLink(next, edge(frameRef(node.id), { node: mix.id, socket: 'b' }));
      next = withLink(next, edge({ node: gate.id, socket: 'gate' }, { node: mix.id, socket: 'factor' }));
    }
    const destination = linkInto(next, to.node, to.socket);
    const before = destination && findNode(next, destination.from.node);
    if (!destination || (before?.kind !== 'black' && before?.kind !== 'mix')) return null;
    next = withLink(next, edge(destination.from, { node: mix.id, socket: 'a' }));
    next = withLink(next, edge(frameRef(mix.id), to));
    if (passType(node.kind.slice(5))?.input === 'accumulator') next = withLink(next, edge(destination.from, { node: node.id, socket: 'in' }));
    if (target?.kind === 'mix') {
      const successor = linkInto(next, target.id, 'b');
      const pass = successor && findNode(next, successor.from.node);
      if (pass?.kind.startsWith('pass:') && passType(pass.kind.slice(5))?.input === 'accumulator') {
        next = withLink(next, edge(frameRef(mix.id), { node: pass.id, socket: 'in' }));
      }
    }
    return next;
  }
  const sourceNode = findNode(graph, original.from.node), targetNode = findNode(graph, to.node);
  const source = sourceNode && kindSockets(sourceNode.kind, graph)?.outputs.find((s) => s.name === original.from.socket);
  const target = targetNode && kindSockets(targetNode.kind, graph)?.inputs.find((s) => s.name === to.socket);
  const sockets = kindSockets(node.kind, graph);
  if (!source || !target || !sockets) return null;
  const input = sockets.inputs.find((s) => canConnect(source.type, s.type));
  const output = sockets.outputs.find((s) => canConnect(s.type, target.type));
  if (!input || !output) return null;
  // A connected signal/effect can also be moved. Splice its previous source
  // back into its old destinations, while keeping independent side inputs.
  let next = withNode(reconnectRemoved(graph, new Set([node.id])), node);
  for (const link of graph.links) if (link.to.node === node.id && link.to.socket !== input.name) next = withLink(next, link);
  const destination = linkInto(next, to.node, to.socket);
  if (!destination || destination.from.node === node.id) return null;
  next = withoutLink(next, to);
  next = withLink(next, edge(destination.from, { node: node.id, socket: input.name }));
  return withLink(next, edge({ node: node.id, socket: output.name }, to));
}

export class GraphEditorModel {
  private current: Graph;
  private scopes: { instanceId: string; definitionId: string; view?: Graph['view'] }[] = [];
  readonly selected = new Set<string>();
  focused: string | null = null;
  readonly history = new GraphEditorHistory();
  compile: CompileResult;
  lastGood: GoodCompile | null = null;
  lastError: string | null = null;
  private transaction: { label: string; before: string } | null = null;
  private clipboard: { nodes: GraphNode[]; links: GraphLink[]; groups: GroupDef[] } | null = null;
  constructor(graph: Graph) { this.current = parseGraph(serialiseGraph(graph)); this.compile = compileGraph(this.current); if (this.compile.ok) this.lastGood = this.compile; }
  get document(): Graph { return this.current; }
  get currentGroup(): GroupDef | null { const scope = this.scopes.at(-1); return scope ? groupDefinition(this.current, scope.definitionId) ?? null : null; }
  get scopePath(): readonly string[] { return this.scopes.map((s) => s.instanceId); }
  get graph(): Graph {
    const group = this.currentGroup, scope = this.scopes.at(-1);
    if (!group || !scope) return this.current;
    return { version: this.current.version, name: group.name, seed: this.current.seed, nodes: group.nodes, links: group.links, frames: group.frames, groups: this.current.groups, ...(scope.view ? { view: scope.view } : {}) };
  }
  get boundaryLinks(): readonly GraphLink[] {
    const group = this.currentGroup; if (!group) return [];
    return [
      ...group.interface.inputs.flatMap((p) => p.targets.flatMap((t) => 'socket' in t ? [{ from: { node: GROUP_INPUT_ID, socket: p.name }, to: t }] : [])),
      ...group.interface.outputs.flatMap((p) => p.source ? [{ from: p.source, to: { node: GROUP_OUTPUT_ID, socket: p.name } }] : []),
    ];
  }
  runtimeId(nodeId: string): string {
    let namespace = '', body: readonly GraphNode[] = this.current.nodes;
    for (const scope of this.scopes) {
      const instance = body.find((n) => n.id === scope.instanceId);
      if (!instance) break;
      const part = instance.props['preserveIds'] === true ? typeof instance.props['runtimeNamespace'] === 'string' ? instance.props['runtimeNamespace'] : '' : instance.id;
      if (part) namespace = namespace ? `${namespace}/${part}` : part;
      body = groupDefinition(this.current, scope.definitionId)?.nodes ?? [];
    }
    return namespace ? `${namespace}/${nodeId}` : nodeId;
  }
  /** Resolve a public output to the flat runtime socket used by signal meters. */
  runtimeSocket(ref: SocketRef): SocketRef {
    let socket = ref, namespace = this.runtimeId(''), graph = this.graph;
    if (namespace.endsWith('/')) namespace = namespace.slice(0, -1);
    const seen = new Set<string>();
    while (true) {
      const node = findNode(graph, socket.node), definition = node && groupDefinition(this.current, node);
      if (!node || !definition || seen.has(definition.id)) return { ...socket, node: namespace ? `${namespace}/${socket.node}` : socket.node };
      const source = definition.interface.outputs.find((p) => p.name === socket.socket)?.source;
      if (!source) return { ...socket, node: this.runtimeId(ref.node) };
      seen.add(definition.id);
      const part = node.props['preserveIds'] === true ? typeof node.props['runtimeNamespace'] === 'string' ? node.props['runtimeNamespace'] : '' : node.id;
      if (part) namespace = namespace ? `${namespace}/${part}` : part;
      socket = source; graph = { ...graph, nodes: definition.nodes, links: definition.links, frames: definition.frames };
    }
  }
  enterGroup(instanceId: string): boolean {
    const instance = findNode(this.graph, instanceId), group = instance && groupDefinition(this.current, instance);
    if (!group || this.scopes.some((s) => s.definitionId === group.id) || this.scopes.length >= 16) return false;
    if (this.transaction) this.commitTransaction();
    this.scopes.push({ instanceId, definitionId: group.id }); this.selected.clear(); this.focused = null; return true;
  }
  leaveGroup(): boolean {
    if (!this.scopes.length) return false;
    if (this.transaction) this.commitTransaction();
    const scope = this.scopes.pop()!; this.select(scope.instanceId); return true;
  }
  get selection(): Set<string> { return this.selected; }
  get focusedId(): string | null { return this.focused; }
  set focusedId(id: string | null) { this.focused = id; }
  load(graph: Graph): void {
    this.current = parseGraph(serialiseGraph(graph)); this.scopes = []; this.history.reset(); this.transaction = null;
    this.selected.clear(); this.focused = null; this.recompile();
  }
  replaceGraph(graph: Graph): void { this.load(graph); }
  edit(label: string, transform: (graph: Graph) => Graph): boolean {
    return this.editDocument(label, (root) => {
      const next = transform(this.graph), group = this.currentGroup;
      if (!group) return next;
      const updated = { ...group, name: next.name, nodes: next.nodes, links: next.links, frames: next.frames };
      return { ...root, groups: (next.groups ?? root.groups ?? []).map((g) => g.id === group.id ? updated : g) };
    });
  }
  private editDocument(label: string, transform: (graph: Graph) => Graph): boolean {
    const before = serialiseGraph(this.current), next = parseGraph(serialiseGraph(transform(this.current))), after = serialiseGraph(next);
    if (before === after) return false;
    this.current = next; this.recompile();
    if (!this.transaction) this.history.record({ label, before, after });
    return true;
  }
  groupDefinition(id: string): GroupDef | null { return groupDefinition(this.current, id) ?? null; }
  private changeCurrentGroup(label: string, transform: (group: GroupDef) => GroupDef): boolean {
    const group = this.currentGroup; if (!group) return false;
    return this.editDocument(label, (root) => ({ ...root, groups: root.groups?.map((g) => g.id === group.id ? transform(g) : g) }));
  }
  private groupAttempt(action: () => boolean): boolean {
    try { this.lastError = null; return action(); } catch (error) { this.lastError = (error as Error).message; return false; }
  }
  groupSelected(name = 'Group'): boolean {
    return this.groupAttempt(() => {
      const parent = this.currentGroup, selected = new Set(this.selected), result = groupSelection(this.graph, selected, name);
      if (parent) {
        let definition = result.graph.groups!.find((g) => g.id === result.node.kind.slice(6))!;
        const allocate = (ports: readonly { name: string }[], base: string): string => { let value = base, i = 2; while (ports.some((p) => p.name === value)) value = `${base}-${i++}`; return value; };
        const inputs = parent.interface.inputs.map((input) => ({ ...input, targets: input.targets.map((target) => {
          if (!selected.has(target.node)) return target;
          const name = allocate(definition.interface.inputs, input.name);
          definition = { ...definition, interface: { ...definition.interface, inputs: [...definition.interface.inputs, { ...input, name, targets: [target] }] } };
          return { node: result.node.id, socket: name };
        }) }));
        const outputs = parent.interface.outputs.map((output) => {
          if (!output.source || !selected.has(output.source.node)) return output;
          const name = allocate(definition.interface.outputs, output.name);
          definition = { ...definition, interface: { ...definition.interface, outputs: [...definition.interface.outputs, { ...output, name }] } };
          return { ...output, source: { node: result.node.id, socket: name } };
        });
        const updatedParent = { ...parent, nodes: result.graph.nodes, links: result.graph.links, frames: result.graph.frames, interface: { inputs, outputs } };
        this.editDocument('make group', (root) => ({ ...root, groups: result.graph.groups!.map((g) => g.id === definition.id ? definition : g.id === parent.id ? updatedParent : g) }));
      } else this.edit('make group', () => result.graph);
      this.select(result.node.id); return true;
    });
  }
  ungroupSelected(): boolean {
    return this.groupAttempt(() => {
      const instance = this.graph.nodes.find((n) => this.selected.has(n.id) && n.kind.startsWith('group:'));
      if (!instance) return false;
      const definition = groupDefinition(this.current, instance)!, parent = this.currentGroup, result = ungroupInstance(this.graph, instance.id);
      if (parent) {
        const prefix = instance.props['preserveIds'] === true ? typeof instance.props['runtimeNamespace'] === 'string' && instance.props['runtimeNamespace'] ? `${instance.props['runtimeNamespace']}/` : '' : `${instance.id}/`;
        const inputs = parent.interface.inputs.map((input) => ({ ...input, targets: input.targets.flatMap((target) => {
          if (target.node !== instance.id || !('socket' in target)) return [target];
          return definition.interface.inputs.find((p) => p.name === target.socket)?.targets.map((t) => ({ ...t, node: prefix + t.node })) ?? [];
        }) }));
        const outputs = parent.interface.outputs.map((output) => {
          if (output.source?.node !== instance.id) return output;
          const source = definition.interface.outputs.find((p) => p.name === output.source!.socket)?.source;
          return { ...output, source: source ? { ...source, node: prefix + source.node } : undefined };
        });
        this.editDocument('ungroup', (root) => ({ ...root, groups: result.graph.groups?.map((g) => g.id === parent.id ? { ...parent, nodes: result.graph.nodes, links: result.graph.links, frames: result.graph.frames, interface: { inputs, outputs } } : g) }));
      } else this.edit('ungroup', () => result.graph);
      this.selected.clear(); for (const id of result.ids) this.selected.add(id); this.focused = result.ids[0] ?? null; return true;
    });
  }
  insertGroup(definition: GroupDef, at: Point): GraphNode {
    const result = instantiateGroup(this.graph, definition, at); this.edit('insert group', () => result.graph); this.select(result.node.id); return result.node;
  }
  insertBundle(bundle: GroupBundle, at: Point): GraphNode {
    const result = insertGroupBundle(this.graph, bundle, at); this.edit('insert saved group', () => result.graph); this.select(result.node.id); return result.node;
  }
  updateGroupDefinition(definition: GroupDef): boolean {
    if (!groupDefinition(this.current, definition.id)) return false;
    return this.editDocument('update group definition', (root) => ({ ...root, groups: root.groups?.map((g) => g.id === definition.id ? definition : g) }));
  }
  updateGroupBundle(definitionId: string, bundle: GroupBundle): boolean {
    if (!groupDefinition(this.current, definitionId)) return false;
    return this.groupAttempt(() => this.editDocument('update saved group', (root) => {
      const imported = insertGroupBundle(root, bundle, { x: 0, y: 0 }), importedRoot = imported.node.kind.slice(6);
      const definitions = imported.graph.groups!.filter((g) => g.id !== definitionId).map((g) => ({ ...g, id: g.id === importedRoot ? definitionId : g.id, nodes: g.nodes.map((n) => n.kind === `group:${importedRoot}` ? { ...n, kind: `group:${definitionId}` } : n) }));
      return { ...root, groups: definitions };
    }));
  }
  exposeInput(nodeId: string, socket: string, label?: string): string | null {
    const group = this.currentGroup, node = findNode(this.graph, nodeId), slot = node && kindSockets(node.kind, this.graph)?.inputs.find((s) => s.name === socket);
    if (!group || !node || !slot) return null;
    const already = group.interface.inputs.find((p) => p.targets.some((t) => 'socket' in t && t.node === nodeId && t.socket === socket)); if (already) return already.name;
    const base = `${nodeId}-${socket}`.replace(/[^a-zA-Z0-9_-]/g, '-'); let name = base, suffix = 2;
    while (group.interface.inputs.some((p) => p.name === name)) name = `${base}-${suffix++}`;
    const value = node.kind.startsWith('pass:') && socket === 'color' ? typeof node.props['palette'] === 'string' ? node.props['palette'] : 'primary' : slot.param ? readPassParam(slot.param, node.inputs as Readonly<Record<string, import('../contracts.ts').ParamValue>>).value : node.inputs[socket] ?? slot.default;
    const input: GroupInput = { name, label: label ?? slot.label, type: slot.type, drivable: slot.drivable, ...(value !== null && value !== undefined ? { default: value } : {}), targets: [{ node: nodeId, socket }] };
    this.changeCurrentGroup('expose input', (g) => ({ ...g, links: g.links.filter((l) => !(l.to.node === nodeId && l.to.socket === socket)), interface: { ...g.interface, inputs: [...g.interface.inputs, input] } })); return name;
  }
  exposeOutput(nodeId: string, socket: string, label?: string): string | null {
    const group = this.currentGroup, node = findNode(this.graph, nodeId), slot = node && kindSockets(node.kind, this.graph)?.outputs.find((s) => s.name === socket);
    if (!group || !node || !slot) return null;
    const already = group.interface.outputs.find((p) => p.source?.node === nodeId && p.source.socket === socket); if (already) return already.name;
    const base = `${nodeId}-${socket}`.replace(/[^a-zA-Z0-9_-]/g, '-'); let name = base, suffix = 2;
    while (group.interface.outputs.some((p) => p.name === name)) name = `${base}-${suffix++}`;
    const output: GroupOutput = { name, label: label ?? slot.label, type: slot.type, source: { node: nodeId, socket } };
    this.changeCurrentGroup('expose output', (g) => ({ ...g, interface: { ...g.interface, outputs: [...g.interface.outputs, output] } })); return name;
  }
  exposeField(nodeId: string, path: readonly string[], label?: string): string | null {
    const group = this.currentGroup, node = findNode(this.graph, nodeId);
    if (!group || !node || !path.length || path.some((p) => ['__proto__', 'constructor', 'prototype'].includes(p))) return null;
    let value: unknown = node.props;
    for (const part of path) { if (!value || typeof value !== 'object') return null; value = (value as Record<string, unknown>)[part]; }
    const type: SocketType | null = typeof value === 'number' ? 'signal' : typeof value === 'boolean' ? 'bool' : typeof value === 'string' ? 'text' : Array.isArray(value) && value.every((v) => typeof v === 'number' && Number.isFinite(v)) ? 'vector' : null;
    if (!type || (typeof value === 'number' && !Number.isFinite(value))) return null;
    const existing = group.interface.inputs.find((p) => p.targets.some((t) => 'path' in t && t.node === nodeId && t.path.join('\u0000') === path.join('\u0000')));
    if (existing) return existing.name;
    const base = `${nodeId}-${path.join('-')}`.replace(/[^a-zA-Z0-9_-]/g, '-'); let name = base, suffix = 2;
    while (group.interface.inputs.some((p) => p.name === name)) name = `${base}-${suffix++}`;
    const input: GroupInput = { name, label: label ?? path.at(-1)!, type, default: value as SocketValue, drivable: false, targets: [{ node: nodeId, path: [...path] }] };
    this.changeCurrentGroup('expose structural field', (g) => ({ ...g, interface: { ...g.interface, inputs: [...g.interface.inputs, input] } })); return name;
  }
  bindGroupInput(name: string, target: SocketRef): boolean {
    const group = this.currentGroup, port = group?.interface.inputs.find((p) => p.name === name), node = findNode(this.graph, target.node), slot = node && kindSockets(node.kind, this.graph)?.inputs.find((s) => s.name === target.socket);
    if (!port || !slot || !canConnect(port.type, slot.type) || (port.drivable && !slot.drivable)) { this.lastError = 'That declaration cannot feed this input.'; return false; }
    return this.changeCurrentGroup('bind group input', (g) => ({ ...g, links: g.links.filter((l) => !(l.to.node === target.node && l.to.socket === target.socket)), interface: { ...g.interface, inputs: g.interface.inputs.map((p) => ({ ...p, targets: [...p.targets.filter((t) => !('socket' in t && t.node === target.node && t.socket === target.socket)), ...(p.name === name ? [target] : [])] })) } }));
  }
  bindGroupOutput(name: string, source: SocketRef): boolean {
    const group = this.currentGroup, port = group?.interface.outputs.find((p) => p.name === name), node = findNode(this.graph, source.node), slot = node && kindSockets(node.kind, this.graph)?.outputs.find((s) => s.name === source.socket);
    if (!port || !slot || !canConnect(slot.type, port.type)) { this.lastError = 'That output cannot feed this declaration.'; return false; }
    return this.changeCurrentGroup('bind group output', (g) => ({ ...g, interface: { ...g.interface, outputs: g.interface.outputs.map((p) => p.name === name ? { ...p, source } : p) } }));
  }
  patchGroupPort(direction: 'input' | 'output', name: string, patch: { label?: string; default?: SocketValue }): boolean {
    return this.changeCurrentGroup('edit group interface', (g) => ({ ...g, interface: direction === 'input' ? { ...g.interface, inputs: g.interface.inputs.map((p) => p.name === name ? { ...p, ...patch } : p) } : { ...g.interface, outputs: g.interface.outputs.map((p) => p.name === name ? { ...p, ...(patch.label !== undefined ? { label: patch.label } : {}) } : p) } }));
  }
  removeGroupPort(direction: 'input' | 'output', name: string): boolean {
    const group = this.currentGroup; if (!group) return false;
    return this.editDocument('remove group declaration', (root) => {
      const strip = (body: Pick<Graph, 'nodes' | 'links'>): Pick<Graph, 'nodes' | 'links'> => {
        const instances = new Set(body.nodes.filter((n) => n.kind === `group:${group.id}`).map((n) => n.id));
        return { nodes: body.nodes.map((n) => { if (direction !== 'input' || !instances.has(n.id)) return n; const { [name]: _base, ...inputs } = n.inputs; return { ...n, inputs }; }), links: body.links.filter((l) => direction === 'input' ? !(instances.has(l.to.node) && l.to.socket === name) : !(instances.has(l.from.node) && l.from.socket === name)) };
      };
      return { ...root, ...strip(root), groups: root.groups?.map((g) => ({ ...g, ...strip(g), ...(g.id === group.id ? { interface: direction === 'input' ? { ...g.interface, inputs: g.interface.inputs.filter((p) => p.name !== name) } : { ...g.interface, outputs: g.interface.outputs.filter((p) => p.name !== name) } } : {}) })) };
    });
  }
  beginTransaction(label: string): void {
    if (this.transaction) throw new Error('An editor transaction is already active.');
    this.transaction = { label, before: serialiseGraph(this.current) };
  }
  commitTransaction(): boolean {
    const transaction = this.transaction; this.transaction = null;
    return transaction ? this.history.record({ ...transaction, after: serialiseGraph(this.current) }) : false;
  }
  cancelTransaction(): void {
    const transaction = this.transaction; this.transaction = null;
    if (transaction) this.restoreSnapshot(transaction.before);
  }
  undo(): boolean {
    if (this.transaction) this.cancelTransaction();
    const entry = this.history.peekUndo(); if (!entry) return false;
    this.restoreSnapshot(entry.before); this.history.commitUndo(); return true;
  }
  redo(): boolean {
    if (this.transaction) this.cancelTransaction();
    const entry = this.history.peekRedo(); if (!entry) return false;
    this.restoreSnapshot(entry.after); this.history.commitRedo(); return true;
  }
  private restoreSnapshot(snapshot: string): void {
    const restored = parseGraph(snapshot);
    const { view: _savedView, ...document } = restored;
    // Pan and zoom are session navigation. Restoring document history must
    // keep the owner's current viewport, including navigation during a drag.
    this.current = { ...document, ...(this.current.view ? { view: this.current.view } : {}) };
    this.recompile();
  }
  private recompile(): void {
    let body = this.current.nodes;
    for (let i = 0; i < this.scopes.length; i++) {
      const scope = this.scopes[i]!, instance = body.find((n) => n.id === scope.instanceId), group = instance && groupDefinition(this.current, instance);
      if (!group || group.id !== scope.definitionId) { this.scopes.splice(i); break; }
      body = group.nodes;
    }
    this.compile = compileGraph(this.current); if (this.compile.ok) this.lastGood = this.compile;
    const ids = new Set(this.graph.nodes.map((n) => n.id));
    for (const id of this.selected) if (!ids.has(id)) this.selected.delete(id);
    if (this.focused && !ids.has(this.focused)) this.focused = null;
  }
  select(id: string | null, mode: SelectionMode = 'replace'): void {
    if (mode === 'replace') this.selected.clear();
    if (id === null || !findNode(this.graph, id)) { if (mode === 'replace') this.focused = null; return; }
    if (mode === 'subtract' || (mode === 'toggle' && this.selected.has(id))) {
      this.selected.delete(id);
      this.focused = this.selected.values().next().value ?? null;
    } else { this.selected.add(id); this.focused = id; }
  }
  selectBox(rect: Rect, bounds: (node: GraphNode) => Rect = defaultNodeBounds, mode: SelectionMode = 'replace'): void {
    if (mode === 'replace') this.selected.clear();
    for (const node of this.graph.nodes) if (rectsIntersect(rect, bounds(node))) {
      if (mode === 'subtract' || (mode === 'toggle' && this.selected.has(node.id))) this.selected.delete(node.id);
      else this.selected.add(node.id);
    }
    this.focused = this.selected.values().next().value ?? null;
  }
  selectAll(): void { this.selected.clear(); for (const n of this.graph.nodes) this.selected.add(n.id); }
  selectLinked(): void {
    const linked = new Set(this.selected); let changed = true;
    while (changed) { changed = false; for (const l of this.graph.links) if (linked.has(l.from.node) || linked.has(l.to.node)) {
      if (!linked.has(l.from.node) || !linked.has(l.to.node)) changed = true;
      linked.add(l.from.node); linked.add(l.to.node);
    } }
    this.selected.clear(); for (const id of linked) this.selected.add(id);
  }
  moveSelected(dx: number, dy: number): boolean {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return false;
    return this.edit('move nodes', (g) => ({ ...g, nodes: g.nodes.map((n) => this.selected.has(n.id) ? { ...n, x: n.x + dx, y: n.y + dy } : n) }));
  }
  nudge(dx: number, dy: number): boolean { return this.moveSelected(dx, dy); }
  patchNode(id: string, patch: Partial<Omit<GraphNode, 'id' | 'kind'>>): boolean {
    return this.edit('edit node', (g) => { const n = findNode(g, id); return n ? withNode(g, { ...n, ...patch, id: n.id, kind: n.kind }) : g; });
  }
  setInput(id: string, key: string, value: SocketValue): boolean {
    const n = findNode(this.graph, id); return n ? this.patchNode(id, { inputs: { ...n.inputs, [key]: value } }) : false;
  }
  connect(from: SocketRef, to: SocketRef): boolean {
    if (from.node === GROUP_INPUT_ID && this.currentGroup) return this.bindGroupInput(from.socket, to);
    if (to.node === GROUP_OUTPUT_ID && this.currentGroup) return this.bindGroupOutput(to.socket, from);
    this.lastError = connectionProblem(this.graph, from, to); if (this.lastError) return false;
    return this.edit('connect sockets', (g) => withLink(g, edge(from, to)));
  }
  detach(to: SocketRef): boolean {
    const group = this.currentGroup;
    if (group && to.node === GROUP_OUTPUT_ID) return this.changeCurrentGroup('detach group output', (g) => ({ ...g, interface: { ...g.interface, outputs: g.interface.outputs.map((p) => { if (p.name !== to.socket) return p; const { source: _source, ...rest } = p; return rest; }) } }));
    if (group?.interface.inputs.some((p) => p.targets.some((t) => 'socket' in t && t.node === to.node && t.socket === to.socket))) return this.changeCurrentGroup('detach group input', (g) => ({ ...g, interface: { ...g.interface, inputs: g.interface.inputs.map((p) => ({ ...p, targets: p.targets.filter((t) => !('socket' in t && t.node === to.node && t.socket === to.socket)) })) } }));
    return this.edit('detach wire', (g) => withoutLink(g, to));
  }
  insertOnLink(nodeId: string, to: SocketRef): boolean {
    const next = insertNodeOnLink(this.graph, nodeId, to);
    if (!next) { this.lastError = 'This node cannot be inserted on that wire.'; return false; }
    this.lastError = null; return this.edit('insert on wire', () => next);
  }
  addReroute(to: SocketRef, point: Point, index?: number): boolean {
    return this.edit('add reroute', (g) => { const l = linkInto(g, to.node, to.socket); if (!l) return g;
      const via = [...(l.via ?? [])]; via.splice(index ?? via.length, 0, point); return withLink(g, { ...l, via }); });
  }
  cutLinks(polyline: readonly Point[], positions: (ref: SocketRef, direction: 'input' | 'output') => Point, geometry?: (link: GraphLink) => readonly Point[]): number {
    if (polyline.length < 2) return 0;
    const cut = new Set([...this.graph.links, ...this.boundaryLinks].filter((l) => polylinesIntersect(polyline, geometry?.(l) ?? wirePolyline(positions(l.from, 'output'), positions(l.to, 'input'), l.via))));
    const group = this.currentGroup;
    if (cut.size && group) this.changeCurrentGroup('cut wires', (g) => ({ ...g, links: g.links.filter((l) => !cut.has(l)), interface: {
      inputs: g.interface.inputs.map((p) => ({ ...p, targets: p.targets.filter((t) => !('socket' in t && [...cut].some((l) => l.from.node === GROUP_INPUT_ID && l.from.socket === p.name && l.to.node === t.node && l.to.socket === t.socket))) })),
      outputs: g.interface.outputs.map((p) => { if (![...cut].some((l) => l.to.node === GROUP_OUTPUT_ID && l.to.socket === p.name)) return p; const { source: _source, ...rest } = p; return rest; }),
    } }));
    else if (cut.size) this.edit('cut wires', (g) => ({ ...g, links: g.links.filter((l) => !cut.has(l)) }));
    return cut.size;
  }
  deleteSelection(reconnect = false): boolean {
    const remove = new Set(this.selected);
    if (reconnect) for (const id of this.selected) {
      const n = findNode(this.graph, id);
      const mix = n?.kind.startsWith('pass:') ? mixForPass(this.graph, id) : n?.kind === 'mix' ? n : undefined;
      if (!mix) continue;
      remove.add(mix.id);
      const pass = linkInto(this.graph, mix.id, 'b'); if (pass) remove.add(pass.from.node);
      const gate = linkInto(this.graph, mix.id, 'factor');
      if (gate && findNode(this.graph, gate.from.node)?.kind === 'gate' && this.graph.links.filter((l) => l.from.node === gate.from.node).length === 1) remove.add(gate.from.node);
    }
    return this.edit(reconnect ? 'delete and reconnect' : 'delete nodes', (g) => reconnect ? reconnectRemoved(g, remove) : withoutNodes(g, remove));
  }
  copySelection(): boolean {
    const ids = this.selected;
    const nodes = this.graph.nodes.filter((n) => ids.has(n.id));
    if (!nodes.length) return false;
    const definitions = new Map<string, GroupDef>();
    for (const node of nodes) if (node.kind.startsWith('group:')) for (const definition of exportGroupBundle(this.current, node.kind.slice(6)).groups) definitions.set(definition.id, definition);
    this.clipboard = JSON.parse(JSON.stringify({ nodes, links: this.graph.links.filter((l) => ids.has(l.from.node) && ids.has(l.to.node)), groups: [...definitions.values()] })) as typeof this.clipboard;
    return true;
  }
  pasteClipboard(at?: Point): boolean {
    const clipboard = this.clipboard; if (!clipboard?.nodes.length) return false;
    const x = Math.min(...clipboard.nodes.map((n) => n.x)), y = Math.min(...clipboard.nodes.map((n) => n.y));
    const dx = at ? at.x - x : 32, dy = at ? at.y - y : 32;
    const pasted: string[] = [];
    const changed = this.edit('paste nodes', (g) => {
      let next = g; const ids = new Map<string, string>();
      const definitions = [...(g.groups ?? [])], definitionIds = new Map<string, string>();
      for (const definition of clipboard.groups) {
        let id = definition.id, suffix = 2;
        while (definitions.some((d) => d.id === id)) id = `${definition.id}-${suffix++}`;
        definitionIds.set(definition.id, id);
        definitions.push({ ...definition, id });
      }
      const importedIds = new Set(clipboard.groups.map((d) => definitionIds.get(d.id)!));
      next = { ...next, groups: definitions.map((d) => importedIds.has(d.id) ? { ...d, nodes: d.nodes.map((n) => n.kind.startsWith('group:') ? { ...n, kind: `group:${definitionIds.get(n.kind.slice(6)) ?? n.kind.slice(6)}` } : n) } : d) };
      for (const n of clipboard.nodes) { const id = freshId(next, n.id); ids.set(n.id, id); pasted.push(id); next = withNode(next, { ...n, id, x: n.x + dx, y: n.y + dy, ...(n.kind.startsWith('group:') ? { kind: `group:${definitionIds.get(n.kind.slice(6)) ?? n.kind.slice(6)}`, props: { ...n.props, preserveIds: false, runtimeNamespace: '' } } : {}) }); }
      for (const l of clipboard.links) next = withLink(next, { from: { ...l.from, node: ids.get(l.from.node)! }, to: { ...l.to, node: ids.get(l.to.node)! }, ...(l.via ? { via: l.via.map((p) => ({ x: p.x + dx, y: p.y + dy })) } : {}) });
      return next;
    });
    if (changed) { this.selected.clear(); for (const id of pasted) this.selected.add(id); this.focused = pasted[0] ?? null; }
    return changed;
  }
  duplicateSelected(offset: Point = { x: 32, y: 32 }): boolean {
    const nodes = this.graph.nodes.filter((n) => this.selected.has(n.id)); if (!nodes.length || !this.copySelection()) return false;
    return this.pasteClipboard({ x: Math.min(...nodes.map((n) => n.x)) + offset.x, y: Math.min(...nodes.map((n) => n.y)) + offset.y });
  }
  collapseSelection(): boolean {
    const collapse = this.graph.nodes.some((n) => this.selected.has(n.id) && !n.collapsed);
    return this.edit('collapse nodes', (g) => ({ ...g, nodes: g.nodes.map((n) => this.selected.has(n.id) ? { ...n, collapsed: collapse } : n) }));
  }
  hideUnusedSockets(): boolean {
    const hide = this.graph.nodes.some((n) => this.selected.has(n.id) && n.props['hiddenSockets'] !== 'unused');
    return this.edit('hide unused sockets', (g) => ({ ...g, nodes: g.nodes.map((n) => this.selected.has(n.id) ? { ...n, props: { ...n.props, hiddenSockets: hide ? 'unused' : 'none' } } : n) }));
  }
  frameSelection(bounds: (node: GraphNode) => Rect = defaultNodeBounds, label = 'Selection'): boolean {
    const nodes = this.graph.nodes.filter((n) => this.selected.has(n.id)); if (!nodes.length) return false;
    const rect = boundsOf(nodes.map(bounds));
    return this.edit('frame selection', (g) => {
      const used = new Set(g.frames.map((f) => f.id)); let id = 'frame'; for (let i = 2; used.has(id); i++) id = `frame-${i}`;
      return { ...g, frames: [...g.frames, { id, label, x: rect.x - 24, y: rect.y - 42, w: rect.w + 48, h: rect.h + 66 }] };
    });
  }
  focusNearest(direction: Direction): string | null {
    const current = this.focused && findNode(this.graph, this.focused);
    if (!current) { const first = this.graph.nodes[0]; if (first) this.select(first.id); return first?.id ?? null; }
    const candidates = this.graph.nodes.filter((n) => n.id !== current.id).map((n) => {
      const dx = n.x - current.x, dy = n.y - current.y;
      const forward = direction === 'left' ? -dx : direction === 'right' ? dx : direction === 'up' ? -dy : dy;
      const side = direction === 'left' || direction === 'right' ? Math.abs(dy) : Math.abs(dx);
      return { node: n, forward, score: Math.hypot(dx, dy) + side * 0.75 };
    }).filter((c) => c.forward > 0).sort((a, b) => a.score - b.score || a.node.id.localeCompare(b.node.id));
    const chosen = candidates[0]?.node; if (chosen) this.select(chosen.id); return chosen?.id ?? this.focused;
  }
  setView(view: { x: number; y: number; zoom: number }): void {
    if (![view.x, view.y, view.zoom].every(Number.isFinite)) return;
    const next = { x: view.x, y: view.y, zoom: Math.min(2.5, Math.max(0.15, view.zoom)) }, scope = this.scopes.at(-1);
    if (scope) scope.view = next; else this.current = { ...this.current, view: next };
  }
  pan(dx: number, dy: number): void { const view = this.graph.view ?? { x: 0, y: 0, zoom: 1 }; this.setView({ ...view, x: view.x + dx, y: view.y + dy }); }
  zoomAt(factor: number, point: Point): void {
    const view = this.graph.view ?? { x: 0, y: 0, zoom: 1 };
    const zoom = Math.min(2.5, Math.max(0.15, view.zoom * factor));
    this.setView({ zoom, x: point.x - (point.x - view.x) * zoom / view.zoom, y: point.y - (point.y - view.y) * zoom / view.zoom });
  }
}

export function boundsOf(rects: readonly Rect[]): Rect {
  if (!rects.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}
function normalRect(r: Rect): Rect { return { x: Math.min(r.x, r.x + r.w), y: Math.min(r.y, r.y + r.h), w: Math.abs(r.w), h: Math.abs(r.h) }; }
export function rectsIntersect(a: Rect, b: Rect): boolean {
  a = normalRect(a); b = normalRect(b);
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}
export function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const cross = (p: Point, q: Point, r: Point): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const on = (p: Point, q: Point, r: Point): boolean => Math.abs(cross(p, q, r)) < 1e-7 && r.x >= Math.min(p.x, q.x) - 1e-7 && r.x <= Math.max(p.x, q.x) + 1e-7 && r.y >= Math.min(p.y, q.y) - 1e-7 && r.y <= Math.max(p.y, q.y) + 1e-7;
  const u = cross(a, b, c), v = cross(a, b, d), w = cross(c, d, a), x = cross(c, d, b);
  return (u * v < 0 && w * x < 0) || on(a, b, c) || on(a, b, d) || on(c, d, a) || on(c, d, b);
}
export function polylinesIntersect(a: readonly Point[], b: readonly Point[]): boolean {
  for (let i = 1; i < a.length; i++) for (let j = 1; j < b.length; j++) if (segmentsIntersect(a[i - 1]!, a[i]!, b[j - 1]!, b[j]!)) return true;
  return false;
}
/** Same cubic controls as the DOM wire layer; also used by cutting. */
export function wirePolyline(from: Point, to: Point, via: readonly Point[] = []): Point[] {
  const stops = [from, ...via, to], points: Point[] = [from];
  for (let segment = 1; segment < stops.length; segment++) {
    const a = stops[segment - 1]!, b = stops[segment]!, dx = Math.max(45, Math.abs(b.x - a.x) * 0.45);
    for (let step = 1; step <= 24; step++) {
      const t = step / 24, u = 1 - t;
      points.push({ x: u ** 3 * a.x + 3 * u * u * t * (a.x + dx) + 3 * u * t * t * (b.x - dx) + t ** 3 * b.x, y: u ** 3 * a.y + 3 * u * u * t * a.y + 3 * u * t * t * b.y + t ** 3 * b.y });
    }
  }
  return points;
}
export const FOCUS_REGIONS = ['library', 'picture', 'canvas', 'properties', 'transport'] as const;
export function nextFocusRegion(current: string | null, backwards = false, regions: readonly string[] = FOCUS_REGIONS): string {
  if (!regions.length) return '';
  const index = current === null ? -1 : regions.indexOf(current);
  if (index < 0) return regions[backwards ? regions.length - 1 : 0]!;
  return regions[(index + (backwards ? -1 : 1) + regions.length) % regions.length]!;
}
