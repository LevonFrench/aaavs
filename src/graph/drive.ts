// Per-frame evaluation of a compiled drive program (NODE-STUDIO.md §5.3).
//
// Runs once per frame, before `stack.update/resolve`, against the one
// AudioSnapshot and the one (t, beats) pair the frame already uses. Every node
// is a pure function of that context (signals.ts), so a seek lands on exactly
// what continuous playback would have shown.
//
// Writes go through the sanctioned hot path (the same `LayerSpec` fields
// `ui.ts` `hotSet` writes): params, opacity. The BASE values stay in the
// compiled preset; every frame starts again from them, so nothing accumulates
// and cutting a wire restores the stored value.

import type { Anchor, Envelope, LayerSpec, ParamValue, Preset, TriggerSpec } from '../contracts.ts';
import { anchorLeadBeats } from '../contracts.ts';
import { evalEnvelope, layerSeed } from '../layers.ts';
import type { DriveProgram, DriveTarget, PostKey } from './compile.ts';
import { lastPulse, nodeSeed, signalNode, type SignalContext, type SignalValue } from './signals.ts';

export interface DriveFrame {
  /** Target values, aligned with `program.targets`. */
  readonly values: readonly number[];
  /** Every evaluated output, for socket meters: `${node}.${socket}` -> value (triggers as 1 on their firing beat window, else 0). */
  readonly outputs: ReadonlyMap<string, number>;
  /** Evaluated signal input sockets, for declared group boundaries and driven-field inspection. */
  readonly inputs?: ReadonlyMap<string, number>;
}

const num = (v: SignalValue | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** A Gate used as a plain signal: the value the layer's own envelope has now (look-ahead included). */
function gateValue(props: Readonly<Record<string, unknown>>, beats: number, seed: number): number {
  const trigger = props['trigger'] as TriggerSpec | undefined;
  const envelope = props['envelope'] as Envelope | undefined;
  if (!trigger || !envelope) return 1;
  const lead = anchorLeadBeats((props['anchor'] as Anchor | undefined) ?? 'start', envelope);
  const fired = lastPulse(beats + lead, trigger.division, trigger.euclidK, trigger.euclidN, trigger.probability, trigger.offsetSteps, seed);
  if (!Number.isFinite(fired)) return 0;
  return evalEnvelope(envelope, beats - (fired - lead));
}

export function evaluateDrive(program: DriveProgram, ctx: SignalContext): DriveFrame {
  const values = new Map<string, SignalValue>();
  const meters = new Map<string, number>();
  const inputs = new Map<string, number>();
  const into = new Map<string, { node: string; socket: string }>();
  for (const l of program.links) into.set(`${l.to.node}.${l.to.socket}`, l.from);
  for (const n of program.nodes) {
    if (n.kind === 'gate') {
      const v = gateValue(n.props, ctx.beats, layerSeed(program.seed, n.id));
      values.set(`${n.id}.gate`, v);
      meters.set(`${n.id}.gate`, v);
      continue;
    }
    const def = signalNode(n.kind);
    if (!def) continue;
    const input = (name: string): SignalValue => {
      const src = into.get(`${n.id}.${name}`);
      const stored = n.inputs[name];
      const value: SignalValue = src ? values.get(`${src.node}.${src.socket}`) ?? 0
        : typeof stored === 'number' ? stored
        : typeof stored === 'boolean' ? stored ? 1 : 0
        : def.inputs.find((d) => d.name === name)?.default ?? 0;
      inputs.set(`${n.id}.${name}`, typeof value === 'number' ? value
        : Number.isFinite(value.last) && ctx.beats >= value.last && ctx.beats - value.last < .25 ? 1 : 0);
      return value;
    };
    const out = def.evaluate(input, { ...def.props, ...n.props }, ctx, nodeSeed(program.seed, n.id));
    for (const [socket, v] of Object.entries(out)) {
      values.set(`${n.id}.${socket}`, v);
      meters.set(`${n.id}.${socket}`, typeof v === 'number' ? v : Number.isFinite(v.last) && ctx.beats >= v.last && ctx.beats - v.last < 0.25 ? 1 : 0);
    }
  }
  return {
    values: program.targets.map((t) => num(values.get(`${t.source.node}.${t.source.socket}`))),
    outputs: meters,
    inputs,
  };
}

/** The layer specs as this frame should see them: base preset values with the frame's driven values applied. */
export interface DrivenLayer {
  readonly params: Readonly<Record<string, ParamValue>>;
  readonly opacity: number;
}

/**
 * Resolve one frame's writes per layer, from the BASE preset. Pure: returns
 * the new params/opacity for every layer that has a driven socket.
 */
export function drivenLayers(preset: Preset, targets: readonly DriveTarget[], frame: DriveFrame): Map<string, DrivenLayer> {
  const out = new Map<string, { params: Record<string, ParamValue> | null; opacity: number | null; mul: number }>();
  targets.forEach((t, i) => {
    if (t.kind === 'post') return;
    const slot = out.get(t.layerId) ?? { params: null, opacity: null, mul: 1 };
    const v = frame.values[i] ?? 0;
    if (t.kind === 'param') {
      slot.params ??= {};
      slot.params[t.key] = v;
    } else if (t.kind === 'opacity') slot.opacity = v;
    else slot.mul *= v;
    out.set(t.layerId, slot);
  });
  const result = new Map<string, DrivenLayer>();
  for (const spec of preset.layers) {
    const w = out.get(spec.id);
    if (!w) continue;
    const opacity = clamp01((w.opacity ?? spec.opacity) * w.mul);
    result.set(spec.id, { params: w.params ? { ...spec.params, ...w.params } : spec.params, opacity });
  }
  return result;
}

export function drivenPost(targets: readonly DriveTarget[], frame: DriveFrame): Partial<Record<PostKey, number>> {
  const out: Partial<Record<PostKey, number>> = {};
  targets.forEach((t, i) => { if (t.kind === 'post') out[t.key as PostKey] = frame.values[i] ?? 0; });
  return out;
}

/**
 * Write driven values into live specs (the hot path). `live` maps layer id to
 * the running spec; `base` is the compiled preset. Layers without a driven
 * socket are restored to their base values, so a cut wire takes effect on the
 * next frame.
 */
export function applyDriven(
  live: ReadonlyMap<string, LayerSpec>,
  base: Preset,
  driven: ReadonlyMap<string, DrivenLayer>,
): void {
  for (const spec of base.layers) {
    const target = live.get(spec.id) as { params: Readonly<Record<string, ParamValue>>; opacity: number } | undefined;
    if (!target) continue;
    const d = driven.get(spec.id);
    const params = d ? d.params : spec.params;
    const opacity = d ? d.opacity : spec.opacity;
    if (target.params !== params) target.params = params;
    if (target.opacity !== opacity) target.opacity = opacity;
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
