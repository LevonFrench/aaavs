// Open existing presets as graphs (NODE-STUDIO.md §7).
//
// A layer-stack preset becomes: Palette, Black, then for every layer a pass
// node (id = LayerSpec.id, params copied VERBATIM, including generic alias
// keys), a Gate (trigger, envelope, anchor verbatim) and a Mix (blend,
// opacity), chained along one frame spine into Post and Output. Nothing is
// renamed or normalised, so `compile(presetToGraph(p))` gives back `p`.
//
// An .avs file becomes a single AVS preset node wired to Output.

import type { LayerSpec, Preset } from '../contracts.ts';
import { avsNodeFromBytes } from './avs-node.ts';
import { passType } from './pass-params.ts';
import { GRAPH_VERSION, type Graph, type GraphLink, type GraphNode } from './schema.ts';

/** Fixed ids of the structure nodes. `~` keeps them clear of any layer id a preset can carry. */
export const IDS = { palette: '~palette', black: '~black', post: '~post', output: '~output', avs: '~avs' } as const;
export const mixId = (layerId: string): string => `${layerId}~mix`;
export const gateId = (layerId: string): string => `${layerId}~gate`;

const COL = 250;
const X0 = 200;
const PASS_Y = 0;
const MIX_Y = 380;
const GATE_Y = 580;

const link = (fromNode: string, fromSocket: string, toNode: string, toSocket: string): GraphLink =>
  ({ from: { node: fromNode, socket: fromSocket }, to: { node: toNode, socket: toSocket } });

/** The pass node of one layer: its params are exactly `LayerSpec.params`. */
export function passNodeFor(spec: LayerSpec, x: number, y: number): GraphNode {
  return {
    id: spec.id, kind: `pass:${spec.type}`, x, y, inputs: { ...spec.params },
    props: { palette: spec.palette, resolutionScale: spec.resolutionScale, enabled: spec.enabled, family: spec.family },
  };
}

export function mixNodeFor(spec: LayerSpec, x: number, y: number): GraphNode {
  return { id: mixId(spec.id), kind: 'mix', x, y, inputs: { opacity: spec.opacity }, props: { blend: spec.blend } };
}

export function gateNodeFor(spec: LayerSpec, x: number, y: number): GraphNode {
  return {
    id: gateId(spec.id), kind: 'gate', x, y, collapsed: true, inputs: {},
    props: { trigger: { ...spec.trigger }, envelope: { ...spec.envelope }, anchor: spec.anchor },
  };
}

export function presetToGraph(preset: Preset): Graph {
  const nodes: GraphNode[] = [
    { id: IDS.palette, kind: 'palette', x: 0, y: PASS_Y, inputs: {}, props: { palette: preset.palette } },
    { id: IDS.black, kind: 'black', x: 0, y: MIX_Y + 20, inputs: {}, props: {} },
  ];
  const links: GraphLink[] = [];
  let spine: { node: string; socket: string } = { node: IDS.black, socket: 'frame' };
  preset.layers.forEach((spec, i) => {
    const x = X0 + i * COL;
    nodes.push(passNodeFor(spec, x, PASS_Y), mixNodeFor(spec, x + 44, MIX_Y), gateNodeFor(spec, x - 180, GATE_Y));
    links.push(link(spine.node, spine.socket, mixId(spec.id), 'a'));
    links.push(link(spec.id, 'frame', mixId(spec.id), 'b'));
    links.push(link(gateId(spec.id), 'gate', mixId(spec.id), 'factor'));
    // A pass that reads the accumulator samples the picture at this point of the spine.
    if ((passType(spec.type)?.input ?? (spec.family === 'source' ? 'none' : 'accumulator')) === 'accumulator') links.push(link(spine.node, spine.socket, spec.id, 'in'));
    spine = { node: mixId(spec.id), socket: 'frame' };
  });
  const endX = X0 + preset.layers.length * COL + 20;
  nodes.push({ id: IDS.post, kind: 'post', x: endX, y: MIX_Y - 10, inputs: {}, props: {} });
  nodes.push({ id: IDS.output, kind: 'output', x: endX + 200, y: MIX_Y - 10, inputs: {}, props: {} });
  links.push(link(spine.node, spine.socket, IDS.post, 'in'));
  links.push(link(IDS.post, 'frame', IDS.output, 'in'));
  return {
    version: GRAPH_VERSION, name: preset.name, seed: preset.seed, nodes, links, frames: [],
    meta: { migratedFrom: 'preset-v1' },
  };
}

/** An .avs file as a graph: one AVS preset node into Output. */
export function avsToGraph(bytes: Uint8Array, name: string, seed = 0): Graph {
  const avs = avsNodeFromBytes(IDS.avs, name, bytes, 200, 40);
  return {
    version: GRAPH_VERSION, name, seed,
    nodes: [avs, { id: IDS.output, kind: 'output', x: 700, y: 40, inputs: {}, props: {} }],
    links: [link(IDS.avs, 'frame', IDS.output, 'in')],
    frames: [],
    meta: { migratedFrom: 'avs' },
  };
}
