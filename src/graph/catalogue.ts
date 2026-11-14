// What every node kind looks like from outside: its input and output sockets.
//
// Structure nodes are declared here; pass nodes come from the generated pass
// table (one input socket per key the pass's writer reads); signal nodes come
// from signals.ts. Nothing is hand-listed twice. See NODE-STUDIO.md §4.

import { PASS_PARAMS, passType, type PassParamSpec } from './pass-params.ts';
import { signalNode, type SocketDecl, type SocketType } from './signals.ts';
import type { Graph, GraphNode, GroupDef } from './schema.ts';

export type { SocketDecl, SocketType };

export interface InputSocket extends SocketDecl {
  /** Can a signal drive it per frame? False for structural and text sockets (rule C10). */
  readonly drivable: boolean;
  /** For a pass-param socket: the spec it shows. */
  readonly param?: PassParamSpec;
}

export interface NodeSockets {
  readonly inputs: readonly InputSocket[];
  readonly outputs: readonly SocketDecl[];
}

export const PALETTE_SLOTS = ['bg', 'primary', 'secondary', 'accent'] as const;
export const POST_KEYS = ['bloom', 'exposure', 'vignette', 'grain'] as const;

const frame = (name: string, label: string): SocketDecl => ({ name, type: 'frame', label });
const input = (name: string, type: SocketType, label: string, drivable: boolean, def?: number): InputSocket =>
  ({ name, type, label, drivable, ...(def !== undefined ? { default: def } : {}) });

const STRUCTURE: Record<string, NodeSockets> = {
  black: { inputs: [], outputs: [frame('frame', 'Frame')] },
  palette: { inputs: [], outputs: PALETTE_SLOTS.map((s) => ({ name: s, type: 'color' as const, label: s })) },
  mix: {
    inputs: [
      input('a', 'frame', 'A · under', false), input('b', 'frame', 'B · layer', false),
      input('factor', 'signal', 'Gate', true, 1), input('opacity', 'signal', 'Opacity', true, 1),
    ],
    outputs: [frame('frame', 'Frame')],
  },
  gate: { inputs: [], outputs: [{ name: 'gate', type: 'signal', label: 'Gate' }] },
  post: {
    inputs: [input('in', 'frame', 'Picture', false), ...POST_KEYS.map((k) => input(k, 'signal', k[0]!.toUpperCase() + k.slice(1), true))],
    outputs: [frame('frame', 'Frame')],
  },
  output: { inputs: [input('in', 'frame', 'Picture', false)], outputs: [] },
  'avs-preset': { inputs: [input('audio', 'audio', 'Audio', false)], outputs: [frame('frame', 'Frame')] },
};

const cache = new Map<string, NodeSockets>();

/** Sockets of a node kind, or null for a kind this build does not know. */
export function kindSockets(kind: string, graph?: Pick<Graph, 'groups'>): NodeSockets | null {
  if (kind.startsWith('group:')) {
    const group = graph?.groups?.find((g) => g.id === kind.slice(6));
    return group ? groupSockets(group) : null;
  }
  const hit = cache.get(kind);
  if (hit) return hit;
  let out: NodeSockets | null = STRUCTURE[kind] ?? null;
  if (!out && kind.startsWith('pass:')) {
    const t = passType(kind.slice(5));
    if (t) {
      const inputs: InputSocket[] = [];
      if (t.input === 'accumulator') inputs.push(input('in', 'frame', 'Picture so far', false));
      inputs.push(input('color', 'color', 'Colour', false));
      for (const p of t.params) {
        const type: SocketType = p.kind === 'boolean' ? 'bool' : p.kind === 'text' ? 'text' : 'signal';
        inputs.push({ name: p.key, type, label: p.unit ? `${p.label} (${p.unit})` : p.label, drivable: p.kind !== 'text', param: p });
      }
      out = { inputs, outputs: [frame('frame', 'Frame')] };
    }
  }
  if (!out) {
    const s = signalNode(kind);
    if (s) out = { inputs: s.inputs.map((d) => ({ ...d, drivable: true })), outputs: s.outputs };
  }
  if (out) cache.set(kind, out);
  return out;
}

export function nodeSockets(node: GraphNode, graph?: Pick<Graph, 'groups'>): NodeSockets | null {
  return kindSockets(node.kind, graph);
}

export function groupSockets(group: GroupDef): NodeSockets {
  return {
    inputs: group.interface.inputs.map((p) => ({ name: p.name, label: p.label, type: p.type, drivable: p.drivable, ...(typeof p.default === 'number' ? { default: p.default } : {}) })),
    outputs: group.interface.outputs.map((p) => ({ name: p.name, label: p.label, type: p.type })),
  };
}

/** Types a link may join: equal, or bool <-> signal (0/1 and >= 0.5, as paramFromUnit). */
export function canConnect(from: SocketType, to: SocketType): boolean {
  if (from === to) return true;
  return (from === 'bool' && to === 'signal') || (from === 'signal' && to === 'bool');
}

export function isPassKind(kind: string): boolean {
  return kind.startsWith('pass:') && Object.prototype.hasOwnProperty.call(PASS_PARAMS, kind.slice(5));
}
