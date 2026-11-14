// Graph -> what the renderer already runs (NODE-STUDIO.md §5).
//
// A native graph compiles to a `Preset` (ordered LayerSpecs, which LayerStack
// and planStack turn into a StackPlan exactly as today) plus a drive program
// for signal wires. An AVS graph compiles to the preset's bytes. The renderer
// is never asked to do anything it cannot already do: a graph it cannot
// express is refused with a diagnostic on the offending node, and the caller
// keeps playing the last good result. Nothing is ever rendered approximately.
//
// Pure: no DOM, no GPU, no clock.

import type { Anchor, BlendMode, Envelope, LayerSpec, ParamValue, Preset, TriggerSpec } from '../contracts.ts';
import { PRESET_VERSION } from '../contracts.ts';
import { Layer, blendConstantFor, planStack, type StackPlan } from '../layers.ts';
import { validate } from '../preset.ts';
import { parseAvsPreset } from '../avs/preset.ts';
import { AVS_NODE_KIND, avsNodeBytes, avsNodeProps } from './avs-node.ts';
import { canConnect, isPassKind, kindSockets, POST_KEYS } from './catalogue.ts';
import { passType } from './pass-params.ts';
import { findNode, linkInto, linksFrom, type Graph, type GraphLink, type GraphNode, type SocketRef } from './schema.ts';
import { signalDeterminism, signalNode, signalValidation } from './signals.ts';
import { expandGroups, type GroupErrorCode } from './groups.ts';

export type DiagnosticCode = GroupErrorCode
  | 'no-output' | 'two-outputs' | 'two-lanes' | 'branch' | 'op-on-source' | 'layer-fanout' | 'color-slot'
  | 'mix-key' | 'structural-drive' | 'unknown-type' | 'unknown-kind' | 'post-on-avs' | 'cycle' | 'type'
  | 'multi-input' | 'family' | 'no-palette' | 'invalid-preset' | 'avs-bytes' | 'export-live' | 'unused';

export interface Diagnostic {
  readonly code: DiagnosticCode;
  /** The offending node, or '' for the graph as a whole. */
  readonly node: string;
  readonly socket?: string;
  readonly message: string;
  /** Group instance path followed by the offending inner node. */
  readonly path?: readonly string[];
}

export type PostKey = (typeof POST_KEYS)[number];

export interface DriveTarget {
  /** param: a pass parameter; opacity: Mix opacity; gate: a non-Gate signal on Mix.factor (multiplies opacity); post: a Post value. */
  readonly kind: 'param' | 'opacity' | 'gate' | 'post';
  /** The layer written (pass node id), or '' for post. */
  readonly layerId: string;
  readonly key: string;
  readonly source: SocketRef;
  /** Public destination socket, including an outer group declaration. */
  readonly destination?: SocketRef;
  /** Flat inner destination, for Properties while editing a group. */
  readonly resolvedDestination?: SocketRef;
}

/** Everything the per-frame evaluator needs, as data. `nodes` are in evaluation order. */
export interface DriveProgram {
  readonly seed: number;
  readonly nodes: readonly GraphNode[];
  readonly links: readonly GraphLink[];
  readonly targets: readonly DriveTarget[];
  /** True when any node reads live input (not reproducible offline). */
  readonly live: boolean;
}

export type CompileResult =
  | {
    readonly ok: true; readonly lane: 'native'; readonly preset: Preset; readonly plan: StackPlan;
    readonly post: Partial<Record<PostKey, number>>; readonly drive: DriveProgram; readonly warnings: readonly Diagnostic[];
  }
  | {
    readonly ok: true; readonly lane: 'avs'; readonly bytes: Uint8Array; readonly name: string; readonly avsNode: string;
    readonly drive: DriveProgram; readonly warnings: readonly Diagnostic[];
  }
  | { readonly ok: false; readonly errors: readonly Diagnostic[]; readonly warnings: readonly Diagnostic[] };

export interface CompileOptions {
  /** Offline render: refuse live-class drivers (rule C15). */
  readonly forExport?: boolean;
}

/** A layer with no Gate: re-armed every bar, instant attack, held for the validator's maximum. Stays at exactly 1. */
export const ALWAYS_ON: { trigger: TriggerSpec; envelope: Envelope; anchor: Anchor } = {
  trigger: { division: 'bar', euclidK: 1, euclidN: 1, probability: 1, offsetSteps: 0 },
  envelope: { attackBeats: 0, holdBeats: 256, releaseBeats: 0 },
  anchor: 'start',
};

class Refusal extends Error {
  constructor(readonly diagnostic: Diagnostic) { super(diagnostic.message); }
}

const label = (n: GraphNode): string => n.label ?? (n.kind.startsWith('pass:') ? n.id : n.kind);
const typeName = (n: GraphNode): string => {
  const t = n.kind.startsWith('pass:') ? n.kind.slice(5) : n.kind;
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export function compileGraph(graph: Graph, options: CompileOptions = {}): CompileResult {
  const expanded = expandGroups(graph);
  if (!expanded.ok) return { ok: false, errors: expanded.errors, warnings: [] };
  const result = compileFlatGraph(expanded.graph, options);
  const diagnostic = (d: Diagnostic): Diagnostic => {
    const origin = expanded.origins.get(d.node);
    return origin && origin.path.length > 1 ? { ...d, node: origin.path[0]!, path: origin.path } : d;
  };
  const warnings = result.warnings.map(diagnostic);
  if (!result.ok) return { ...result, errors: result.errors.map(diagnostic), warnings };
  return { ...result, warnings, drive: { ...result.drive, targets: result.drive.targets.map((target) => {
    const destination = target.destination;
    const publicSocket = destination && expanded.destinations.get(`${destination.node}\u0000${destination.socket}`);
    return publicSocket ? { ...target, destination: publicSocket, resolvedDestination: destination } : target;
  }) } };
}

function compileFlatGraph(graph: Graph, options: CompileOptions): CompileResult {
  const errors: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];
  const fail = (d: Diagnostic): CompileResult => ({ ok: false, errors: [...errors, d], warnings });
  try {
    checkLinks(graph, errors);
    if (errors.length) return { ok: false, errors, warnings };

    const outputs = graph.nodes.filter((n) => n.kind === 'output');
    if (outputs.length === 0) return fail({ code: 'no-output', node: '', message: 'Nothing reaches Output: add an Output node.' });
    if (outputs.length > 1) return fail({ code: 'two-outputs', node: outputs[1]!.id, message: 'A preset has one Output. Remove the extra one.' });
    const output = outputs[0]!;
    const outLink = linkInto(graph, output.id, 'in');
    if (!outLink) return fail({ code: 'no-output', node: output.id, socket: 'in', message: 'Nothing reaches Output.' });

    let root = node(graph, outLink.from.node);
    let post: GraphNode | null = null;
    if (root.kind === 'post') {
      post = root;
      const inLink = linkInto(graph, post.id, 'in');
      if (!inLink) return fail({ code: 'no-output', node: post.id, socket: 'in', message: 'Post has no picture: link its input from the chain.' });
      root = node(graph, inLink.from.node);
    }

    const reached = new Set<string>([output.id, ...(post ? [post.id] : [])]);
    if (root.kind === AVS_NODE_KIND) {
      if (post) return fail({ code: 'post-on-avs', node: post.id, message: 'Post has no effect on AVS presets yet. Remove it.' });
      let bytes: Uint8Array;
      try { bytes = avsNodeBytes(root); parseAvsPreset(bytes); } catch (err) {
        return fail({ code: 'avs-bytes', node: root.id, message: `This AVS preset cannot be read: ${(err as Error).message}` });
      }
      reached.add(root.id);
      const drive = buildDrive(graph, [], reached, options, errors);
      if (errors.length) return { ok: false, errors, warnings };
      unused(graph, reached, warnings);
      return { ok: true, lane: 'avs', bytes, name: avsNodeProps(root).name, avsNode: root.id, drive, warnings };
    }
    return compileNative(graph, root, post, reached, options, errors, warnings);
  } catch (err) {
    if (err instanceof Refusal) return fail(err.diagnostic);
    throw err;
  }
}

function compileNative(
  graph: Graph, root: GraphNode, post: GraphNode | null, reached: Set<string>, options: CompileOptions,
  errors: Diagnostic[], warnings: Diagnostic[],
): CompileResult {
  // Walk the frame spine back from the picture root to Black.
  const spine: GraphNode[] = [];
  let cur = root;
  while (cur.kind === 'mix') {
    if (spine.includes(cur)) throw new Refusal({ code: 'cycle', node: cur.id, message: 'The picture chain loops back on itself.' });
    spine.unshift(cur);
    const a = linkInto(graph, cur.id, 'a');
    if (!a) throw new Refusal({ code: 'branch', node: cur.id, socket: 'a', message: 'This Mix has nothing under it. Link A from the previous Mix (or Black).' });
    cur = node(graph, a.from.node);
  }
  if (cur.kind === AVS_NODE_KIND) {
    throw new Refusal({ code: 'two-lanes', node: cur.id, message: "An AVS preset and native layers can't share one picture yet: the renderer runs one lane at a time. Cue the other as its own preset." });
  }
  if (cur.kind !== 'black') {
    const msg = isPassKind(cur.kind)
      ? `${label(cur)} must composite through a Mix: link it into a Mix's B input, and the Mix into the chain.`
      : 'The picture is one chain that starts at Black. This input must come from the previous Mix (or Black).';
    throw new Refusal({ code: 'branch', node: cur.id, message: msg });
  }
  reached.add(cur.id);

  const palettes = graph.nodes.filter((n) => n.kind === 'palette');
  if (palettes.length !== 1) {
    throw new Refusal({ code: 'no-palette', node: palettes[1]?.id ?? '', message: palettes.length ? 'A preset has one Palette. Remove the extra one.' : 'Add a Palette node: every layer colour is one of its slots.' });
  }
  const paletteNode = palettes[0]!;
  reached.add(paletteNode.id);

  const layers: LayerSpec[] = [];
  const targets: DriveTarget[] = [];
  let prevPoint = cur.id;
  for (const mix of spine) {
    reached.add(mix.id);
    const b = linkInto(graph, mix.id, 'b');
    if (!b) throw new Refusal({ code: 'branch', node: mix.id, socket: 'b', message: 'This Mix has no layer: link a source or effect into B.' });
    const pass = node(graph, b.from.node);
    if (!isPassKind(pass.kind)) {
      if (pass.kind.startsWith('pass:')) throw new Refusal({ code: 'unknown-type', node: pass.id, message: `${typeName(pass)} isn't in this build.` });
      throw new Refusal({ code: 'branch', node: mix.id, socket: 'b', message: "B must be a layer (a source or an effect), not another part of the chain." });
    }
    reached.add(pass.id);
    const type = pass.kind.slice(5);
    const t = passType(type)!;
    if (linksFrom(graph, pass.id, 'frame').length !== 1) {
      throw new Refusal({ code: 'layer-fanout', node: pass.id, message: 'A layer composites once. Duplicate the node (Shift+D) to use it twice.' });
    }
    if (t.input === 'accumulator') {
      const inLink = linkInto(graph, pass.id, 'in');
      if (!inLink || inLink.from.node !== prevPoint) {
        const from = inLink ? findNode(graph, inLink.from.node) : undefined;
        const tail = from && isPassKind(from.kind)
          ? `Link its input from the chain, or put ${label(from)} into a Mix first.`
          : 'Link its input from the chain: the Mix (or Black) just before this layer.';
        throw new Refusal({ code: 'op-on-source', node: pass.id, socket: 'in', message: `${typeName(pass)} reads the whole picture so far, not one source. ${tail}` });
      }
    }
    const family = (pass.props['family'] as LayerSpec['family'] | undefined) ?? t.family;
    if (family !== t.family) {
      throw new Refusal({ code: 'family', node: pass.id, message: `${typeName(pass)} is a ${t.family} pass; the renderer refuses it as '${family}'.` });
    }

    // Colour: a palette slot, chosen in place or wired straight from the Palette.
    let palette = (pass.props['palette'] as LayerSpec['palette'] | undefined) ?? 'primary';
    const colorLink = linkInto(graph, pass.id, 'color');
    if (colorLink) {
      const src = node(graph, colorLink.from.node);
      if (src.kind !== 'palette') throw new Refusal({ code: 'color-slot', node: pass.id, socket: 'color', message: "Layer colour is a palette slot; the renderer can't take a computed colour." });
      palette = colorLink.from.socket as LayerSpec['palette'];
    }

    // Timing: a Gate on the factor is the layer's own trigger/envelope/anchor.
    let timing = ALWAYS_ON;
    const f = linkInto(graph, mix.id, 'factor');
    if (f) {
      const src = node(graph, f.from.node);
      if (src.kind === 'gate') {
        reached.add(src.id);
        const g = src.props as { trigger?: TriggerSpec; envelope?: Envelope; anchor?: Anchor };
        timing = { trigger: g.trigger ?? ALWAYS_ON.trigger, envelope: g.envelope ?? ALWAYS_ON.envelope, anchor: g.anchor ?? ALWAYS_ON.anchor };
      } else {
        targets.push({ kind: 'gate', layerId: pass.id, key: 'opacity', source: f.from, destination: f.to });
      }
    }
    const opacityLink = linkInto(graph, mix.id, 'opacity');
    if (opacityLink) targets.push({ kind: 'opacity', layerId: pass.id, key: 'opacity', source: opacityLink.from, destination: opacityLink.to });

    const params: Record<string, ParamValue> = {};
    for (const [k, v] of Object.entries(pass.inputs)) {
      if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') params[k] = v;
    }
    for (const l of graph.links) {
      if (l.to.node !== pass.id || l.to.socket === 'in' || l.to.socket === 'color') continue;
      targets.push({ kind: 'param', layerId: pass.id, key: l.to.socket, source: l.from, destination: l.to });
    }
    const blend = (mix.props['blend'] as BlendMode | undefined) ?? 'add';
    if (blend === 'adjustable' && t.params.some((p) => p.key === 'mix' || p.aliases.includes('mix'))) {
      warnings.push({ code: 'mix-key', node: mix.id, message: `'mix' is both this layer's blend amount and ${typeName(pass)}'s own mix: one value serves both.` });
    }
    const opacity = typeof mix.inputs['opacity'] === 'number' ? mix.inputs['opacity'] : 1;
    layers.push({
      id: pass.id, type, family, params, blend, opacity,
      envelope: { ...timing.envelope }, trigger: { ...timing.trigger }, anchor: timing.anchor, palette,
      enabled: pass.props['enabled'] !== false,
      resolutionScale: typeof pass.props['resolutionScale'] === 'number' ? pass.props['resolutionScale'] : 0.5,
    });
    prevPoint = mix.id;
  }

  const postValues: Partial<Record<PostKey, number>> = {};
  if (post) {
    for (const k of POST_KEYS) {
      const v = post.inputs[k];
      if (typeof v === 'number') postValues[k] = v;
      const l = linkInto(graph, post.id, k);
      if (l) targets.push({ kind: 'post', layerId: '', key: k, source: l.from, destination: l.to });
    }
  }

  let preset: Preset;
  try {
    preset = validate({ version: PRESET_VERSION, name: graph.name, seed: graph.seed, layers, palette: paletteNode.props['palette'] });
  } catch (err) {
    throw new Refusal({ code: 'invalid-preset', node: '', message: (err as Error).message });
  }
  const drive = buildDrive(graph, targets, reached, options, errors);
  if (errors.length) return { ok: false, errors, warnings };
  unused(graph, reached, warnings);
  const plan = planStack(preset.layers.map((spec) => ({ layer: new Layer(spec, preset.seed), progress: 1, opacity: spec.opacity, blendConstant: blendConstantFor(spec) })));
  return { ok: true, lane: 'native', preset, plan, post: postValues, drive, warnings };
}

/** Every link joins existing sockets of compatible types, and every input takes one wire. */
function checkLinks(graph: Graph, errors: Diagnostic[]): void {
  const seenInputs = new Set<string>();
  for (const n of graph.nodes) {
    const invalid = signalValidation(n.kind, n.props);
    if (invalid) errors.push({ code: 'invalid-preset', node: n.id, message: invalid });
    if (!kindSockets(n.kind)) {
      const code = n.kind.startsWith('pass:') ? 'unknown-type' : 'unknown-kind';
      errors.push({ code, node: n.id, message: code === 'unknown-type' ? `${typeName(n)} isn't in this build.` : `Unknown node kind '${n.kind}'.` });
    }
  }
  if (errors.length) return;
  for (const l of graph.links) {
    const from = node(graph, l.from.node), to = node(graph, l.to.node);
    const key = `${l.to.node}\u0000${l.to.socket}`;
    if (seenInputs.has(key)) { errors.push({ code: 'multi-input', node: to.id, socket: l.to.socket, message: 'An input takes one wire.' }); continue; }
    seenInputs.add(key);
    if (to.kind === 'gate') {
      errors.push({ code: 'structural-drive', node: to.id, message: "Pulse division and pattern set the layer's grid and can't change per frame. Drive opacity or the gate's envelope instead." });
      continue;
    }
    const out = kindSockets(from.kind)!.outputs.find((s) => s.name === l.from.socket);
    const inp = kindSockets(to.kind)!.inputs.find((s) => s.name === l.to.socket);
    if (!out || !inp) {
      errors.push({ code: 'type', node: out ? to.id : from.id, socket: out ? l.to.socket : l.from.socket, message: `There is no socket '${out ? l.to.socket : l.from.socket}' on this node.` });
      continue;
    }
    if (!canConnect(out.type, inp.type)) {
      const hint = out.type === 'trigger' && inp.type === 'signal' ? ' A trigger becomes a value through an Envelope.' : '';
      errors.push({ code: 'type', node: to.id, socket: inp.name, message: `A ${out.type} can't feed a ${inp.type} input.${hint}` });
      continue;
    }
    if (inp.type !== 'frame' && inp.type !== 'color' && inp.type !== 'audio' && !inp.drivable) {
      errors.push({ code: 'structural-drive', node: to.id, socket: inp.name, message: `${inp.label} can't be driven per frame.` });
    }
  }
}

/** Signal nodes feeding the targets, in evaluation order; refuses loops and (for export) live input. */
function buildDrive(graph: Graph, targets: readonly DriveTarget[], reached: Set<string>, options: CompileOptions, errors: Diagnostic[]): DriveProgram {
  const order: GraphNode[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string): void => {
    const s = state.get(id);
    if (s === 'done') return;
    const n = node(graph, id);
    if (s === 'visiting') throw new Refusal({ code: 'cycle', node: id, message: `Signal loop through ${label(n)}. Signals cannot feed themselves.` });
    state.set(id, 'visiting');
    if (n.kind !== 'gate' && !signalNode(n.kind)) {
      throw new Refusal({ code: 'type', node: id, message: `${label(n)} does not produce a signal.` });
    }
    for (const l of graph.links) if (l.to.node === id) visit(l.from.node);
    state.set(id, 'done');
    order.push(n);
  };
  for (const t of targets) visit(t.source.node);
  // Only connected drivers affect export determinism and unused diagnostics.
  const connected = [...order];
  for (const n of connected) reached.add(n.id);
  const live = connected.some((n) => signalDeterminism(n.kind, n.props) === 'live');
  if (live && options.forExport) {
    const n = connected.find((m) => signalDeterminism(m.kind, m.props) === 'live')!;
    errors.push({ code: 'export-live', node: n.id, message: "Offline render can't reproduce live input. Record it to a lane first." });
  }
  // A placed source has a live meter before the first wire is connected.
  for (const n of graph.nodes) if (signalNode(n.kind) || n.kind === 'gate') visit(n.id);
  const ids = new Set(order.map((n) => n.id));
  return { seed: graph.seed, nodes: order, links: graph.links.filter((l) => ids.has(l.to.node)), targets, live };
}

function unused(graph: Graph, reached: Set<string>, warnings: Diagnostic[]): void {
  for (const n of graph.nodes) {
    if (!reached.has(n.id) && n.kind !== 'palette') warnings.push({ code: 'unused', node: n.id, message: `${label(n)} doesn't reach Output.` });
  }
}

function node(graph: Graph, id: string): GraphNode {
  const n = findNode(graph, id);
  if (!n) throw new Refusal({ code: 'type', node: id, message: `Missing node '${id}'.` });
  return n;
}
