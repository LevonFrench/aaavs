// The node graph: versioned, JSON round-trippable, no DOM and no GPU.
//
// A graph is what the node Studio edits and saves. It never reaches the
// renderer directly: `compile.ts` turns it into the `Preset` (ordered
// `LayerSpec`s) or AVS bytes the renderer already runs, plus a small drive
// program for signal wires. See docs/design/NODE-STUDIO.md §2.
//
// Base values always live on the node (`inputs`). A link overrides a value per
// frame and never overwrites it, so cutting a wire restores the stored value
// and a saved graph never contains a performance.

import type { ParamValue } from '../contracts.ts';
import type { SocketType } from './signals.ts';

export const GRAPH_VERSION = 1;

export class GraphError extends Error {}

export type SocketValue = ParamValue | readonly number[];

export interface GraphNode {
  /** Immutable. For a layer's pass node it is the LayerSpec.id and therefore the layer's seed id. */
  readonly id: string;
  /** Catalogue key: 'black', 'palette', 'pass:<type>', 'mix', 'gate', 'post', 'output', 'avs-preset', 'sig:<name>'. */
  readonly kind: string;
  /** Editable display name; never seeds anything. */
  readonly label?: string;
  readonly x: number;
  readonly y: number;
  readonly collapsed?: boolean;
  /** Base values of input sockets. For pass nodes these are exactly `LayerSpec.params`. */
  readonly inputs: Readonly<Record<string, SocketValue>>;
  /** Non-socket data (palette, gate timing, blend mode, AVS bytes, ...). Shape depends on `kind`. */
  readonly props: Readonly<Record<string, unknown>>;
}

export interface SocketRef {
  readonly node: string;
  readonly socket: string;
}

export interface GraphLink {
  readonly from: SocketRef;
  readonly to: SocketRef;
  /** Reroute points: a reroute is a point on a link, never a node, so it cannot carry logic. */
  readonly via?: readonly { readonly x: number; readonly y: number }[];
}

export interface CommentFrame {
  readonly id: string;
  readonly label: string;
  readonly note?: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly color?: string;
}

/** Inputs explicitly bind to inner sockets, or to a structural props field. */
export type GroupTarget = SocketRef | { readonly node: string; readonly path: readonly string[] };
export interface GroupInput {
  readonly name: string; readonly label: string; readonly type: SocketType;
  readonly default?: SocketValue;
  readonly drivable: boolean;
  readonly targets: readonly GroupTarget[];
}
export interface GroupOutput {
  readonly name: string; readonly label: string; readonly type: SocketType;
  /** Absent while the declared port is being connected in the editor. */
  readonly source?: SocketRef;
}
export interface GroupDef {
  readonly id: string; readonly name: string; readonly version: number;
  readonly interface: { readonly inputs: readonly GroupInput[]; readonly outputs: readonly GroupOutput[] };
  readonly nodes: readonly GraphNode[]; readonly links: readonly GraphLink[]; readonly frames: readonly CommentFrame[];
}

export interface Graph {
  readonly version: typeof GRAPH_VERSION;
  readonly name: string;
  /** Preset.seed: the root of every hashed decision. */
  readonly seed: number;
  readonly nodes: readonly GraphNode[];
  readonly links: readonly GraphLink[];
  readonly frames: readonly CommentFrame[];
  /** Additive v1 extension. Missing/empty remains the original canonical JSON. */
  readonly groups?: readonly GroupDef[];
  readonly view?: { readonly x: number; readonly y: number; readonly zoom: number };
  readonly meta?: { readonly migratedFrom?: 'preset-v1' | 'avs' };
}

// ---------------------------------------------------------------------------
// Canonical JSON
// ---------------------------------------------------------------------------

/** Deterministic JSON: nodes by id, links by endpoints, object keys sorted. Equal graphs give equal strings. */
export function serialiseGraph(graph: Graph, pretty = false): string {
  const canonical = {
    version: GRAPH_VERSION,
    name: graph.name,
    seed: graph.seed,
    nodes: [...graph.nodes].sort((a, b) => cmp(a.id, b.id)).map((n) => sortKeys({
      id: n.id, kind: n.kind, ...(n.label !== undefined ? { label: n.label } : {}), x: n.x, y: n.y,
      ...(n.collapsed ? { collapsed: true } : {}), inputs: n.inputs, props: n.props,
    })),
    links: [...graph.links].sort((a, b) => cmp(linkKey(a), linkKey(b))).map((l) => ({
      from: { node: l.from.node, socket: l.from.socket }, to: { node: l.to.node, socket: l.to.socket },
      ...(l.via && l.via.length ? { via: l.via.map((p) => ({ x: p.x, y: p.y })) } : {}),
    })),
    frames: [...graph.frames].sort((a, b) => cmp(a.id, b.id)).map((f) => sortKeys({ ...f })),
    ...(graph.groups?.length ? { groups: [...graph.groups].sort((a, b) => cmp(a.id, b.id)).map((g) => ({
      id: g.id, name: g.name, version: g.version,
      interface: sortKeys(g.interface),
      nodes: [...g.nodes].sort((a, b) => cmp(a.id, b.id)).map((n) => sortKeys({ ...n })),
      links: [...g.links].sort((a, b) => cmp(linkKey(a), linkKey(b))).map((l) => sortKeys(l)),
      frames: [...g.frames].sort((a, b) => cmp(a.id, b.id)).map((f) => sortKeys(f)),
    })) } : {}),
    ...(graph.view ? { view: { x: graph.view.x, y: graph.view.y, zoom: graph.view.zoom } } : {}),
    ...(graph.meta ? { meta: sortKeys({ ...graph.meta }) } : {}),
  };
  return pretty ? JSON.stringify(canonical, null, 2) : JSON.stringify(canonical);
}

/** Parse and validate the shape, or throw `GraphError`. Unknown top-level keys are dropped. */
export function parseGraph(text: string): Graph {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (err) { throw new GraphError(`Graph is not valid JSON: ${(err as Error).message}`); }
  return validateGraph(raw);
}

export function validateGraph(raw: unknown): Graph {
  const o = asObject(raw, 'graph');
  if (o['version'] !== GRAPH_VERSION) throw new GraphError(`Graph version ${String(o['version'])} is not supported (this build reads ${GRAPH_VERSION}).`);
  const nodes = asArray(o['nodes'], 'graph.nodes').map((n, i) => {
    const r = asObject(n, `graph.nodes[${i}]`);
    return {
      id: asString(r['id'], `graph.nodes[${i}].id`),
      kind: asString(r['kind'], `graph.nodes[${i}].kind`),
      ...(r['label'] !== undefined ? { label: asString(r['label'], `graph.nodes[${i}].label`) } : {}),
      x: asNumber(r['x'], `graph.nodes[${i}].x`),
      y: asNumber(r['y'], `graph.nodes[${i}].y`),
      ...(r['collapsed'] === true ? { collapsed: true } : {}),
      inputs: asObject(r['inputs'] ?? {}, `graph.nodes[${i}].inputs`) as Record<string, SocketValue>,
      props: asObject(r['props'] ?? {}, `graph.nodes[${i}].props`),
    } satisfies GraphNode;
  });
  const ids = new Set<string>();
  for (const n of nodes) {
    if (ids.has(n.id)) throw new GraphError(`Two nodes have id '${n.id}'. Node ids seed layers and must be unique.`);
    ids.add(n.id);
  }
  const ref = (v: unknown, where: string): SocketRef => {
    const r = asObject(v, where);
    const node = asString(r['node'], `${where}.node`);
    if (!ids.has(node)) throw new GraphError(`${where} points at a node that does not exist ('${node}').`);
    return { node, socket: asString(r['socket'], `${where}.socket`) };
  };
  const links = asArray(o['links'] ?? [], 'graph.links').map((l, i) => {
    const r = asObject(l, `graph.links[${i}]`);
    const via = r['via'] === undefined ? undefined : asArray(r['via'], `graph.links[${i}].via`).map((p, j) => {
      const q = asObject(p, `graph.links[${i}].via[${j}]`);
      return { x: asNumber(q['x'], 'x'), y: asNumber(q['y'], 'y') };
    });
    return { from: ref(r['from'], `graph.links[${i}].from`), to: ref(r['to'], `graph.links[${i}].to`), ...(via ? { via } : {}) };
  });
  const frames = asArray(o['frames'] ?? [], 'graph.frames').map((f, i) => {
    const r = asObject(f, `graph.frames[${i}]`);
    return {
      id: asString(r['id'], 'frame.id'), label: String(r['label'] ?? ''),
      ...(typeof r['note'] === 'string' ? { note: r['note'] } : {}),
      x: asNumber(r['x'], 'x'), y: asNumber(r['y'], 'y'), w: asNumber(r['w'], 'w'), h: asNumber(r['h'], 'h'),
      ...(typeof r['color'] === 'string' ? { color: r['color'] } : {}),
    };
  });
  const seed = asNumber(o['seed'], 'graph.seed');
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new GraphError('graph.seed must be a 32-bit unsigned integer.');
  const view = o['view'] === undefined ? undefined : (() => {
    const v = asObject(o['view'], 'graph.view');
    return { x: asNumber(v['x'], 'view.x'), y: asNumber(v['y'], 'view.y'), zoom: asNumber(v['zoom'], 'view.zoom') };
  })();
  const meta = o['meta'] === undefined ? undefined : (asObject(o['meta'], 'graph.meta') as Graph['meta']);
  const groups = o['groups'] === undefined ? undefined : asArray(o['groups'], 'graph.groups').map(validateGroupDefinition);
  if (groups && new Set(groups.map((g) => g.id)).size !== groups.length) throw new GraphError('Group definition ids must be unique.');
  return {
    version: GRAPH_VERSION, name: asString(o['name'], 'graph.name'), seed, nodes, links, frames,
    ...(groups?.length ? { groups } : {}),
    ...(view ? { view } : {}), ...(meta ? { meta } : {}),
  };
}

/** Shape validation only. Interface compatibility is a compiler diagnostic. */
export function validateGroupDefinition(raw: unknown): GroupDef {
  const g = asObject(raw, 'group');
  const id = asString(g['id'], 'group.id'), name = asString(g['name'], 'group.name');
  const version = asNumber(g['version'], 'group.version');
  if (!Number.isInteger(version) || version < 1) throw new GraphError('Group version must be a positive integer.');
  const body = validateGraph({ version: GRAPH_VERSION, name, seed: 0, nodes: g['nodes'], links: g['links'] ?? [], frames: g['frames'] ?? [] });
  const boundary = asObject(g['interface'], 'group.interface');
  const socketType = (v: unknown): SocketType => {
    const type = asString(v, 'group port.type');
    if (!['frame', 'signal', 'trigger', 'audio', 'color', 'vector', 'bool', 'text'].includes(type)) throw new GraphError(`Unknown group socket type '${type}'.`);
    return type as SocketType;
  };
  const socketRef = (v: unknown): SocketRef => { const r = asObject(v, 'group port ref'); return { node: asString(r['node'], 'node'), socket: asString(r['socket'], 'socket') }; };
  const input = (v: unknown): GroupInput => {
    const p = asObject(v, 'group input');
    const value = p['default'];
    if (value !== undefined && typeof value !== 'string' && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value)) && !(Array.isArray(value) && value.every((x) => typeof x === 'number' && Number.isFinite(x)))) throw new GraphError('Group input default must be a finite socket value.');
    const targets = asArray(p['targets'] ?? [], 'group input.targets').map((v): GroupTarget => {
      const t = asObject(v, 'group target');
      if (t['path'] === undefined) return socketRef(t);
      const path = asArray(t['path'], 'group target.path').map((part) => asString(part, 'path part'));
      if (!path.length || path.some((k) => ['__proto__', 'prototype', 'constructor'].includes(k))) throw new GraphError('Group property paths must be nonempty and cannot access prototypes.');
      return { node: asString(t['node'], 'group target.node'), path };
    });
    return { name: asString(p['name'], 'group input.name'), label: asString(p['label'], 'group input.label'), type: socketType(p['type']), ...(value !== undefined ? { default: value as SocketValue } : {}), drivable: p['drivable'] === true, targets };
  };
  const output = (v: unknown): GroupOutput => {
    const p = asObject(v, 'group output');
    return { name: asString(p['name'], 'group output.name'), label: asString(p['label'], 'group output.label'), type: socketType(p['type']), ...(p['source'] !== undefined ? { source: socketRef(p['source']) } : {}) };
  };
  return { id, name, version, interface: { inputs: asArray(boundary['inputs'] ?? [], 'group inputs').map(input), outputs: asArray(boundary['outputs'] ?? [], 'group outputs').map(output) }, nodes: body.nodes, links: body.links, frames: body.frames };
}

// ---------------------------------------------------------------------------
// Small immutable edit helpers (the editor's operations build on these)
// ---------------------------------------------------------------------------

export function findNode(graph: Graph, id: string): GraphNode | undefined {
  return graph.nodes.find((n) => n.id === id);
}

export function linkInto(graph: Graph, node: string, socket: string): GraphLink | undefined {
  return graph.links.find((l) => l.to.node === node && l.to.socket === socket);
}

export function linksFrom(graph: Graph, node: string, socket?: string): GraphLink[] {
  return graph.links.filter((l) => l.from.node === node && (socket === undefined || l.from.socket === socket));
}

export function withNode(graph: Graph, node: GraphNode): Graph {
  const i = graph.nodes.findIndex((n) => n.id === node.id);
  const nodes = graph.nodes.slice();
  if (i < 0) nodes.push(node); else nodes[i] = node;
  return { ...graph, nodes };
}

export function withoutNodes(graph: Graph, ids: ReadonlySet<string>): Graph {
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => !ids.has(n.id)),
    links: graph.links.filter((l) => !ids.has(l.from.node) && !ids.has(l.to.node)),
  };
}

/** Connect, replacing whatever fed that input before (an input takes one wire). */
export function withLink(graph: Graph, link: GraphLink): Graph {
  const links = graph.links.filter((l) => !(l.to.node === link.to.node && l.to.socket === link.to.socket));
  links.push(link);
  return { ...graph, links };
}

export function withoutLink(graph: Graph, to: SocketRef): Graph {
  return { ...graph, links: graph.links.filter((l) => !(l.to.node === to.node && l.to.socket === to.socket)) };
}

/** A node id not yet used: `base`, then `base-2`, `base-3`, ... */
export function freshId(graph: Graph, base: string): string {
  const used = new Set(graph.nodes.map((n) => n.id));
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
}

// ---------------------------------------------------------------------------

function linkKey(l: GraphLink): string {
  return `${l.to.node}\u0000${l.to.socket}\u0000${l.from.node}\u0000${l.from.socket}`;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object' && !(value instanceof Uint8Array)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = sortKeys(v);
    }
    return out;
  }
  return value;
}

function asObject(v: unknown, where: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new GraphError(`${where} must be an object.`);
  return v as Record<string, unknown>;
}
function asArray(v: unknown, where: string): unknown[] {
  if (!Array.isArray(v)) throw new GraphError(`${where} must be an array.`);
  return v;
}
function asString(v: unknown, where: string): string {
  if (typeof v !== 'string') throw new GraphError(`${where} must be a string.`);
  return v;
}
function asNumber(v: unknown, where: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new GraphError(`${where} must be a finite number.`);
  return v;
}
