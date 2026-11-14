// Declared, versioned node groups. Expansion is data-only: the renderer and
// drive program continue to receive the same flat graph as before.
import { canConnect, kindSockets } from './catalogue.ts';
import { passType, readPassParam } from './pass-params.ts';
import {
  GRAPH_VERSION, findNode, freshId, linkInto, parseGraph, serialiseGraph, validateGroupDefinition, withNode,
  type Graph, type GraphLink, type GraphNode, type GroupDef, type GroupInput, type GroupOutput, type GroupTarget, type SocketRef, type SocketValue,
} from './schema.ts';
import type { ParamValue } from '../contracts.ts';
import type { SocketType } from './signals.ts';

export const GROUP_INPUT_ID = '$in';
export const GROUP_OUTPUT_ID = '$out';
export const MAX_GROUP_DEPTH = 16;
export const MAX_EXPANDED_NODES = 4096;
export type GroupErrorCode = 'group-missing' | 'group-recursion' | 'group-interface' | 'group-type' | 'group-id' | 'group-limit' | 'group-structural';
export interface GroupDiagnostic { readonly code: GroupErrorCode; readonly node: string; readonly socket?: string; readonly message: string }
export interface GroupOrigin { readonly path: readonly string[]; readonly node: string }
export type GroupExpansion =
  | { readonly ok: true; readonly graph: Graph; readonly origins: ReadonlyMap<string, GroupOrigin>; readonly destinations: ReadonlyMap<string, SocketRef> }
  | { readonly ok: false; readonly errors: readonly GroupDiagnostic[] };
export interface GroupBundle { readonly version: 1; readonly root: string; readonly groups: readonly GroupDef[] }
export interface GroupEditResult { readonly graph: Graph; readonly node: GraphNode }
export class GroupEditError extends Error {}
class GroupRefusal extends Error { constructor(readonly diagnostic: GroupDiagnostic) { super(diagnostic.message); } }
function refuse(code: GroupErrorCode, node: string, message: string, socket?: string): never { throw new GroupRefusal({ code, node, message, ...(socket ? { socket } : {}) }); }
const refKey = (r: SocketRef): string => `${r.node}\u0000${r.socket}`;
const targetKey = (t: GroupTarget): string => 'path' in t ? `${t.node}\u0000props\u0000${t.path.join('\u0000')}` : refKey(t);
const sameRef = (a: SocketRef, b: SocketRef): boolean => a.node === b.node && a.socket === b.socket;
const joinId = (prefix: string, id: string): string => prefix ? `${prefix}/${id}` : id;
const jsonCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function groupDefinition(graph: Pick<Graph, 'groups'>, node: GraphNode | string): GroupDef | undefined {
  const id = typeof node === 'string' ? node.replace(/^group:/, '') : node.kind.startsWith('group:') ? node.kind.slice(6) : '';
  return graph.groups?.find((g) => g.id === id);
}

function storedInput(node: GraphNode, socket: string): { key: string; value: SocketValue | undefined } {
  if (node.kind.startsWith('pass:') && socket === 'color') return { key: 'color', value: typeof node.props['palette'] === 'string' ? node.props['palette'] : 'primary' };
  const p = kindSockets(node.kind)?.inputs.find((s) => s.name === socket)?.param;
  if (p) { const read = readPassParam(p, node.inputs as Readonly<Record<string, ParamValue>>); return { key: read.storedKey ?? socket, value: read.value ?? p.default ?? undefined }; }
  return { key: socket, value: node.inputs[socket] };
}
function applySocketBase(node: GraphNode, socket: string, value: SocketValue): GraphNode {
  if (node.kind.startsWith('pass:') && socket === 'color') return { ...node, props: { ...node.props, palette: value } };
  const slot = kindSockets(node.kind)?.inputs.find((s) => s.name === socket), stored = storedInput(node, socket);
  // Catalogue defaults can remain omitted, preserving the original preset's
  // exact stored representation (including a supplied generic alias).
  if (!Object.prototype.hasOwnProperty.call(node.inputs, stored.key) && value === (slot?.param?.default ?? slot?.default)) return node;
  return { ...node, inputs: { ...node.inputs, [stored.key]: value } };
}
function getPath(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const part of path) { if (!current || typeof current !== 'object') return undefined; current = (current as Record<string, unknown>)[part]; }
  return current;
}
function setPath(props: Readonly<Record<string, unknown>>, path: readonly string[], value: SocketValue): Record<string, unknown> {
  if (!path.length || path.some((p) => ['__proto__', 'constructor', 'prototype'].includes(p))) throw new GroupEditError('Property paths cannot access prototypes.');
  const result = { ...props }; let current: Record<string, unknown> = result;
  path.forEach((part, i) => { if (i === path.length - 1) current[part] = value; else { const next = current[part]; const copy = next && typeof next === 'object' && !Array.isArray(next) ? { ...(next as Record<string, unknown>) } : {}; current[part] = copy; current = copy; } });
  return result;
}
function valueType(value: unknown): SocketType | null {
  if (typeof value === 'number') return 'signal'; if (typeof value === 'boolean') return 'bool'; if (typeof value === 'string') return 'text';
  return Array.isArray(value) && value.every((v) => typeof v === 'number') ? 'vector' : null;
}

/** Validates every binding of an instantiated definition, before any rewrite. */
function validateInterface(group: GroupDef, graph: Graph, owner: string): void {
  const names = (ports: readonly { name: string }[], direction: string): void => {
    const seen = new Set<string>(); for (const p of ports) { if (!p.name || seen.has(p.name)) refuse('group-interface', owner, `${group.name}: ${direction} port names must be nonempty and unique.`, p.name); seen.add(p.name); }
  };
  names(group.interface.inputs, 'input'); names(group.interface.outputs, 'output');
  const bound = new Set<string>();
  for (const input of group.interface.inputs) {
    if (!input.targets.length) refuse('group-interface', owner, `${group.name}: '${input.label}' has no inner target.`, input.name);
    for (const target of input.targets) {
      const node = group.nodes.find((n) => n.id === target.node);
      if (!node) refuse('group-interface', owner, `${group.name}: '${input.label}' targets a missing inner node.`, input.name);
      if (bound.has(targetKey(target))) refuse('group-interface', owner, `${group.name}: two interface inputs feed the same inner field.`, input.name);
      bound.add(targetKey(target));
      if ('path' in target) {
        if (!target.path.length || target.path.some((p) => ['__proto__', 'constructor', 'prototype'].includes(p))) refuse('group-interface', owner, 'A group binding cannot access prototypes.', input.name);
        const type = valueType(getPath(node.props, target.path));
        if (!type || !canConnect(input.type, type)) refuse('group-type', owner, `${group.name}: '${input.label}' does not match its structural field.`, input.name);
        if (input.drivable) refuse('group-structural', owner, `${group.name}: structural fields cannot be driven per frame.`, input.name);
      } else {
        const slot = kindSockets(node.kind, graph)?.inputs.find((s) => s.name === target.socket);
        if (!slot || !canConnect(input.type, slot.type)) refuse('group-type', owner, `${group.name}: '${input.label}' has an incompatible inner input.`, input.name);
        if (input.drivable && !slot.drivable) refuse('group-structural', owner, `${group.name}: '${input.label}' is a structural input.`, input.name);
        if (group.links.some((l) => sameRef(l.to, target))) refuse('group-interface', owner, `${group.name}: '${input.label}' competes with an inner wire.`, input.name);
      }
    }
  }
  for (const output of group.interface.outputs) {
    if (!output.source) refuse('group-interface', owner, `${group.name}: '${output.label}' is not connected inside.`, output.name);
    const node = group.nodes.find((n) => n.id === output.source!.node);
    const slot = node && kindSockets(node.kind, graph)?.outputs.find((s) => s.name === output.source!.socket);
    if (!slot || !canConnect(slot.type, output.type)) refuse('group-type', owner, `${group.name}: '${output.label}' has an incompatible inner output.`, output.name);
  }
}

interface ExpandedLevel {
  nodes: GraphNode[]; links: GraphLink[]; frames: Graph['frames'][number][];
  resolveInput(ref: SocketRef): GroupTarget[];
  resolveOutput(ref: SocketRef): SocketRef;
}

/** Flatten groups, refusing recursion, malformed interfaces and id collisions. */
export function expandGroups(graph: Graph): GroupExpansion {
  if (!graph.nodes.some((n) => n.kind.startsWith('group:'))) return { ok: true, graph, origins: new Map(graph.nodes.map((n) => [n.id, { path: [n.id], node: n.id }])), destinations: new Map() };
  const origins = new Map<string, GroupOrigin>(), destinations = new Map<string, SocketRef>();
  let count = 0;
  try {
    const expand = (body: Pick<Graph, 'nodes' | 'links' | 'frames'>, namespace: string, path: readonly string[], stack: readonly string[]): ExpandedLevel => {
      const nodes: GraphNode[] = [], links: GraphLink[] = [], frames: Graph['frames'][number][] = [];
      const instances = new Map<string, { group: GroupDef; level: ExpandedLevel; node: GraphNode }>();
      const direct = new Map<string, string>();
      for (const node of body.nodes) {
        if (!node.kind.startsWith('group:')) {
          const id = joinId(namespace, node.id); if (++count > MAX_EXPANDED_NODES) refuse('group-limit', path[0] ?? node.id, `Expanded graph exceeds ${MAX_EXPANDED_NODES} nodes.`);
          nodes.push({ ...node, id }); direct.set(node.id, id); origins.set(id, { path: [...path, node.id], node: node.id }); continue;
        }
        const owner = path[0] ?? node.id, group = groupDefinition(graph, node);
        if (!group) refuse('group-missing', owner, `Group definition '${node.kind.slice(6)}' is not in this graph.`);
        if (stack.includes(group.id)) refuse('group-recursion', owner, `Group '${group.name}' recursively contains itself.`);
        if (stack.length >= MAX_GROUP_DEPTH) refuse('group-limit', owner, `Group nesting is limited to ${MAX_GROUP_DEPTH} levels.`);
        validateInterface(group, graph, owner);
        for (const key of Object.keys(node.inputs)) if (!group.interface.inputs.some((p) => p.name === key)) refuse('group-interface', owner, `${group.name}: '${key}' is not a declared input.`, key);
        let innerNodes = group.nodes.map((n) => ({ ...n, inputs: { ...n.inputs }, props: { ...n.props } }));
        for (const input of group.interface.inputs) {
          const value = Object.prototype.hasOwnProperty.call(node.inputs, input.name) ? node.inputs[input.name] : input.default;
          if (value === undefined) continue;
          const type = valueType(value);
          const colorSlot = input.type === 'color' && typeof value === 'string' && ['primary', 'secondary', 'accent', 'bg'].includes(value);
          if (type && !colorSlot && !canConnect(type, input.type)) refuse('group-type', owner, `${group.name}: '${input.label}' has an incompatible base value.`, input.name);
          for (const target of input.targets) innerNodes = innerNodes.map((n) => {
            if (n.id !== target.node) return n;
            if ('path' in target) return { ...n, props: setPath(n.props, target.path, value) };
            return applySocketBase(n, target.socket, value);
          });
        }
        const childNamespace = node.props['preserveIds'] === true ? joinId(namespace, typeof node.props['runtimeNamespace'] === 'string' ? node.props['runtimeNamespace'] : '') : joinId(namespace, node.id);
        const inner = expand({ nodes: innerNodes, links: group.links, frames: group.frames }, childNamespace, [...path, node.id], [...stack, group.id]);
        // Group body layout is relative to its instance. Layout never seeds.
        nodes.push(...inner.nodes.map((n) => ({ ...n, x: n.x + node.x, y: n.y + node.y })));
        links.push(...inner.links); frames.push(...inner.frames.map((f) => ({ ...f, x: f.x + node.x, y: f.y + node.y })));
        instances.set(node.id, { group, level: inner, node });
      }
      const resolveInput = (ref: SocketRef): GroupTarget[] => {
        const id = direct.get(ref.node); if (id) return [{ ...ref, node: id }];
        const instance = instances.get(ref.node); if (!instance) refuse('group-interface', path[0] ?? ref.node, 'An interface wire points at a missing node.');
        const input = instance.group.interface.inputs.find((p) => p.name === ref.socket);
        if (!input) refuse('group-interface', path[0] ?? ref.node, `Group '${instance.group.name}' has no input '${ref.socket}'.`, ref.socket);
        return input.targets.flatMap((t) => 'path' in t ? [{ node: joinId(instance.node.props['preserveIds'] === true ? namespace : joinId(namespace, instance.node.id), t.node), path: t.path }] : instance.level.resolveInput(t));
      };
      const resolveOutput = (ref: SocketRef): SocketRef => {
        const id = direct.get(ref.node); if (id) return { ...ref, node: id };
        const instance = instances.get(ref.node); if (!instance) refuse('group-interface', path[0] ?? ref.node, 'An interface wire points at a missing node.');
        const output = instance.group.interface.outputs.find((p) => p.name === ref.socket);
        if (!output?.source) refuse('group-interface', path[0] ?? ref.node, `Group '${instance.group.name}' has no connected output '${ref.socket}'.`, ref.socket);
        return instance.level.resolveOutput(output.source);
      };
      for (const link of body.links) {
        const fromNode = body.nodes.find((n) => n.id === link.from.node), toNode = body.nodes.find((n) => n.id === link.to.node);
        const fromSlot = fromNode && kindSockets(fromNode.kind, graph)?.outputs.find((s) => s.name === link.from.socket);
        const toSlot = toNode && kindSockets(toNode.kind, graph)?.inputs.find((s) => s.name === link.to.socket);
        if (!fromSlot || !toSlot || !canConnect(fromSlot.type, toSlot.type)) refuse('group-type', path[0] ?? link.to.node, 'A group wire joins incompatible or missing sockets.', link.to.socket);
        const from = resolveOutput(link.from), targets = resolveInput(link.to);
        for (const target of targets) {
          if ('path' in target) refuse('group-structural', path[0] ?? link.to.node, 'Group timing and other structural settings cannot be driven per frame.', link.to.socket);
          links.push({ from, to: target, ...(link.via ? { via: link.via.map((p) => ({ ...p })) } : {}) });
          if (!path.length && toNode?.kind.startsWith('group:')) destinations.set(refKey(target), link.to);
        }
      }
      frames.push(...body.frames.map((f) => ({ ...f, id: joinId(namespace, f.id) })));
      return { nodes, links, frames, resolveInput, resolveOutput };
    };
    const flattened = expand(graph, '', [], []), ids = new Set<string>();
    for (const node of flattened.nodes) { if (ids.has(node.id)) refuse('group-id', origins.get(node.id)?.path[0] ?? node.id, `Expanded node id '${node.id}' collides. Duplicate the group with fresh identity.`); ids.add(node.id); }
    const { groups: _groups, ...base } = graph;
    return { ok: true, graph: { ...base, nodes: flattened.nodes, links: flattened.links, frames: flattened.frames }, origins, destinations };
  } catch (error) {
    if (error instanceof GroupRefusal) return { ok: false, errors: [error.diagnostic] };
    throw error;
  }
}

function freshGroupId(graph: Graph, base: string): string {
  const used = new Set(graph.groups?.map((g) => g.id)); let id = base; for (let i = 2; used.has(id); i++) id = `${base}-${i}`; return id;
}
function portName(existing: readonly { name: string }[], base: string): string {
  const used = new Set(existing.map((p) => p.name)); let name = base.replace(/[^a-zA-Z0-9_-]/g, '-') || 'port';
  const start = name; for (let i = 2; used.has(name); i++) name = `${start}-${i}`; return name;
}

export function instantiateGroup(graph: Graph, definition: GroupDef, at: { x: number; y: number }): GroupEditResult {
  const copy = validateGroupDefinition(jsonCopy(definition));
  const existing = graph.groups?.find((g) => g.id === copy.id);
  const id = existing ? freshGroupId(graph, copy.id) : copy.id;
  const stored = { ...copy, id };
  const node: GraphNode = { id: freshId(graph, id), kind: `group:${id}`, label: copy.name, x: at.x, y: at.y, inputs: Object.fromEntries(copy.interface.inputs.filter((p) => p.default !== undefined).map((p) => [p.name, p.default!])), props: { groupVersion: copy.version } };
  return { graph: withNode({ ...graph, groups: [...(graph.groups ?? []), stored] }, node), node };
}

/** Wrap the selected nodes without changing their runtime identities. */
export function groupSelection(graph: Graph, ids: ReadonlySet<string>, name = 'Group'): GroupEditResult {
  const nodes = graph.nodes.filter((n) => ids.has(n.id)); if (!nodes.length) throw new GroupEditError('Select nodes to make a group.');
  const id = freshGroupId(graph, 'group'), instanceId = freshId(graph, id);
  const x = Math.min(...nodes.map((n) => n.x)), y = Math.min(...nodes.map((n) => n.y));
  const inputs: GroupInput[] = [], outputs: GroupOutput[] = [], outside: GraphLink[] = [], outputNames = new Map<string, string>();
  const inside = graph.links.filter((l) => ids.has(l.from.node) && ids.has(l.to.node));
  for (const link of graph.links) {
    const fromInside = ids.has(link.from.node), toInside = ids.has(link.to.node);
    if (fromInside && toInside) continue;
    if (!fromInside && !toInside) { outside.push(link); continue; }
    if (toInside) {
      const node = findNode(graph, link.to.node)!, slot = kindSockets(node.kind, graph)?.inputs.find((s) => s.name === link.to.socket);
      if (!slot) throw new GroupEditError('The selection has an unknown input socket.');
      const port = portName(inputs, `${node.id}-${slot.name}`), base = storedInput(node, slot.name).value;
      inputs.push({ name: port, label: `${node.label ?? node.id} · ${slot.label}`, type: slot.type, drivable: slot.drivable, ...(base !== undefined ? { default: base } : {}), targets: [link.to] });
      outside.push({ ...link, to: { node: instanceId, socket: port } });
    } else {
      const node = findNode(graph, link.from.node)!, slot = kindSockets(node.kind, graph)?.outputs.find((s) => s.name === link.from.socket);
      if (!slot) throw new GroupEditError('The selection has an unknown output socket.');
      let port = outputNames.get(refKey(link.from));
      if (!port) { port = portName(outputs, `${node.id}-${slot.name}`); outputs.push({ name: port, label: `${node.label ?? node.id} · ${slot.label}`, type: slot.type, source: link.from }); outputNames.set(refKey(link.from), port); }
      outside.push({ ...link, from: { node: instanceId, socket: port } });
    }
  }
  const definition: GroupDef = { id, name, version: 1, interface: { inputs, outputs }, nodes: nodes.map((n) => ({ ...n, x: n.x - x, y: n.y - y })), links: inside, frames: [] };
  const node: GraphNode = { id: instanceId, kind: `group:${id}`, label: name, x, y, inputs: Object.fromEntries(inputs.filter((p) => p.default !== undefined).map((p) => [p.name, p.default!])), props: { groupVersion: 1, preserveIds: true } };
  return { graph: { ...graph, nodes: [...graph.nodes.filter((n) => !ids.has(n.id)), node], links: outside, groups: [...(graph.groups ?? []), definition] }, node };
}

/** One-level ungroup, preserving nested group instances and their identities. */
export function ungroupInstance(graph: Graph, nodeId: string): { graph: Graph; ids: readonly string[] } {
  const instance = findNode(graph, nodeId), definition = instance && groupDefinition(graph, instance);
  if (!instance || !definition) throw new GroupEditError('Select a group instance to ungroup.');
  validateInterface(definition, graph, instance.id);
  const prefix = instance.props['preserveIds'] === true ? typeof instance.props['runtimeNamespace'] === 'string' && instance.props['runtimeNamespace'] ? `${instance.props['runtimeNamespace']}/` : '' : `${instance.id}/`;
  const remap = (ref: SocketRef): SocketRef => ({ ...ref, node: prefix + ref.node });
  let bodyNodes = definition.nodes.map((n) => ({ ...n, id: prefix + n.id, x: n.x + instance.x, y: n.y + instance.y,
    ...(n.kind.startsWith('group:') && n.props['preserveIds'] === true && prefix ? { props: { ...n.props, runtimeNamespace: joinId(prefix.slice(0, -1), typeof n.props['runtimeNamespace'] === 'string' ? n.props['runtimeNamespace'] : '') } } : {}) }));
  for (const input of definition.interface.inputs) {
    const value = instance.inputs[input.name] ?? input.default;
    if (value !== undefined) for (const target of input.targets) bodyNodes = bodyNodes.map((n) => n.id !== prefix + target.node ? n : 'path' in target ? { ...n, props: setPath(n.props, target.path, value) } : applySocketBase(n, target.socket, value));
  }
  const remaining = graph.nodes.filter((n) => n.id !== instance.id), used = new Set(remaining.map((n) => n.id));
  for (const n of bodyNodes) if (used.has(n.id)) throw new GroupEditError(`Ungrouped node id '${n.id}' collides.`); else used.add(n.id);
  const links: GraphLink[] = definition.links.map((l) => ({ ...l, from: remap(l.from), to: remap(l.to) }));
  for (const link of graph.links) {
    if (link.to.node === instance.id) {
      const input = definition.interface.inputs.find((p) => p.name === link.to.socket); if (!input) throw new GroupEditError('Unknown group input.');
      for (const target of input.targets) { if ('path' in target) throw new GroupEditError('Structural group inputs cannot have wires.'); links.push({ ...link, to: remap(target) }); }
    } else if (link.from.node === instance.id) {
      const output = definition.interface.outputs.find((p) => p.name === link.from.socket); if (!output?.source) throw new GroupEditError('Unconnected group output.');
      links.push({ ...link, from: remap(output.source) });
    } else links.push(link);
  }
  const nodes = [...remaining, ...bodyNodes];
  const stillUsed = nodes.some((n) => n.kind === instance.kind) || graph.groups?.some((g) => g.id !== definition.id && g.nodes.some((n) => n.kind === instance.kind));
  return { graph: { ...graph, nodes, links, frames: [...graph.frames, ...definition.frames.map((f) => ({ ...f, id: prefix + f.id, x: f.x + instance.x, y: f.y + instance.y }))], groups: stillUsed ? graph.groups : graph.groups?.filter((g) => g.id !== definition.id) }, ids: bodyNodes.map((n) => n.id) };
}

export function exportGroupBundle(graph: Graph, definitionId: string): GroupBundle {
  const groups: GroupDef[] = [], seen = new Set<string>();
  const visit = (id: string): void => {
    if (seen.has(id)) return; seen.add(id); const def = groupDefinition(graph, id); if (!def) throw new GroupEditError(`Missing group '${id}'.`);
    groups.push(jsonCopy(def)); for (const node of def.nodes) if (node.kind.startsWith('group:')) visit(node.kind.slice(6));
  };
  visit(definitionId); return { version: 1, root: definitionId, groups };
}
export function parseGroupBundle(raw: string | unknown): GroupBundle {
  const value = typeof raw === 'string' ? JSON.parse(raw) as unknown : raw;
  if (!value || typeof value !== 'object') throw new GroupEditError('Group library file must be an object.');
  const bundle = value as Partial<GroupBundle>;
  if (bundle.version !== 1 || typeof bundle.root !== 'string' || !Array.isArray(bundle.groups)) throw new GroupEditError('Unsupported group library file.');
  const groups = bundle.groups.map(validateGroupDefinition);
  if (!groups.some((g) => g.id === bundle.root) || new Set(groups.map((g) => g.id)).size !== groups.length) throw new GroupEditError('Group library definitions are missing or duplicated.');
  for (const def of groups) for (const n of def.nodes) if (n.kind.startsWith('group:') && !groups.some((g) => g.id === n.kind.slice(6))) throw new GroupEditError('Group library dependencies are incomplete.');
  return { version: 1, root: bundle.root, groups };
}
export function insertGroupBundle(graph: Graph, source: GroupBundle, at: { x: number; y: number }): GroupEditResult {
  const bundle = parseGroupBundle(source), ids = new Map<string, string>();
  let definitions = [...(graph.groups ?? [])];
  for (const def of bundle.groups) { const id = freshGroupId({ ...graph, groups: definitions }, def.id); ids.set(def.id, id); definitions.push({ ...def, id }); }
  const imported = definitions.slice(graph.groups?.length ?? 0).map((def) => ({ ...def, nodes: def.nodes.map((n) => n.kind.startsWith('group:') ? { ...n, kind: `group:${ids.get(n.kind.slice(6))!}`, props: { ...n.props } } : n) }));
  definitions = [...(graph.groups ?? []), ...imported];
  const root = definitions.find((d) => d.id === ids.get(bundle.root))!;
  const node: GraphNode = { id: freshId(graph, root.id), kind: `group:${root.id}`, label: root.name, x: at.x, y: at.y, inputs: Object.fromEntries(root.interface.inputs.filter((p) => p.default !== undefined).map((p) => [p.name, p.default!])), props: { groupVersion: root.version } };
  return { graph: withNode({ ...graph, groups: definitions }, node), node };
}

const timingInput = (name: string, label: string, type: SocketType, value: SocketValue, path: readonly string[]): GroupInput => ({ name, label, type, default: value, drivable: false, targets: [{ node: 'gate', path }] });
const builtin = (id: string, name: string, attack: number, hold: number, release: number, division: string): GroupDef => ({
  id, name, version: 1,
  interface: { inputs: [timingInput('division', 'Division', 'text', division, ['trigger', 'division']), timingInput('attack', 'Attack (beats)', 'signal', attack, ['envelope', 'attackBeats']), timingInput('hold', 'Hold (beats)', 'signal', hold, ['envelope', 'holdBeats']), timingInput('release', 'Release (beats)', 'signal', release, ['envelope', 'releaseBeats'])], outputs: [{ name: 'gate', label: 'Gate', type: 'signal', source: { node: 'gate', socket: 'gate' } }] },
  nodes: [{ id: 'gate', kind: 'gate', x: 0, y: 0, inputs: {}, props: { trigger: { division, euclidK: 1, euclidN: 1, probability: 1, offsetSteps: 0 }, envelope: { attackBeats: attack, holdBeats: hold, releaseBeats: release }, anchor: 'start' } }], links: [], frames: [],
});
export const BUILTIN_GROUPS: readonly GroupDef[] = [builtin('sustain', 'Sustain', 0, 8.5, 2, '2bar'), builtin('accentPulse', 'Accent pulse', 0.02, 0.12, 0.55, 'beat')];

/** A group file is a definition snapshot, never the root graph or live state. */
export function serialiseGroupBundle(bundle: GroupBundle, pretty = true): string {
  const canonical = parseGraph(serialiseGraph({ version: GRAPH_VERSION, name: 'Group library', seed: 0, nodes: [], links: [], frames: [], groups: bundle.groups }));
  return JSON.stringify({ version: 1, root: bundle.root, groups: canonical.groups ?? [] }, null, pretty ? 2 : undefined);
}
