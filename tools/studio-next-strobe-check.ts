// A wired 30 Hz signal traverses the graph compiler and hot drive path, then
// the native final-picture presenter. This is a CPU fake-context check, not a
// GPU rendering test: a uniform black/white picture models the hot value's
// worst-case output, and a separate analyser judges the retained shown pixels.
import assert from 'node:assert/strict';
import { PRESETS } from '../src/presets/index.ts';
import {
  applyDriven, compileGraph, drivenLayers, drivenPost, evaluateDrive, IDS, mixId,
  passType, presetToGraph, serialiseGraph, type Graph, type SignalContext,
} from '../src/graph/index.ts';
import { presentNativeFrame } from '../src/native-presentation.ts';
import { FlashGate, PROBE_H, PROBE_W } from '../src/flash-gate.ts';
import type { FlashMode } from '../src/flash-limiter.ts';

const FPS = 60, FRAMES = FPS * 5;
const layer = PRESETS[0]!.layers[0]!;
const param = passType(layer.type)!.params.find((p) => p.kind === 'number')!.key;
// One source layer with no history, so only the wired value can flicker.
const base = presetToGraph({ ...PRESETS[0]!, layers: [{ ...layer, opacity: 1 }] });
const lfo = { id: 'check-30hz', kind: 'sig:lfo', x: 0, y: 0,
  inputs: { periodBars: 1 / 60, phase: 0.25 }, props: { shape: 'square' } };
type Target = 'opacity' | 'gate' | 'param' | 'post';
function graphFor(target: Target): Graph {
  const node = target === 'post' ? IDS.post : target === 'param' ? layer.id : mixId(layer.id);
  const socket = target === 'post' ? 'exposure' : target === 'param' ? param : target === 'gate' ? 'factor' : 'opacity';
  // Remove the migrated structural Gate. The fixture is continuously visible
  // and a factor signal must become a per-frame target rather than timing.
  return { ...base, nodes: [...base.nodes.filter((n) => n.kind !== 'gate'), lfo],
    links: [...base.links.filter((l) => !l.from.node.endsWith('~gate')),
      { from: { node: lfo.id, socket: 'value' }, to: { node, socket } }] };
}

// Independent general-flash analyser. It operates on composited sRGB bytes,
// shares no state or functions with FlashLimiter, and counts turning points
// with 0.1 linear-luminance hysteresis in a rolling one-second window.
function luminance(v: number): number {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}
function maxTransitions(series: readonly number[]): number {
  const hits: number[] = [];
  let from = series[0] ?? 0, cur = from, dir = 0, counted = false;
  series.forEach((v, f) => {
    if (dir === 0) {
      if (Math.abs(v - from) < 0.1) return;
      dir = v > from ? 1 : -1; cur = v;
    } else if (dir > 0 ? v >= cur : v <= cur) cur = v;
    else if (Math.abs(v - cur) >= 0.1) { from = cur; cur = v; dir = -dir; counted = false; }
    if (!counted && Math.abs(cur - from) >= 0.1 && Math.min(cur, from) < 0.8) { hits.push(f); counted = true; }
  });
  let max = 0;
  for (let i = 0, j = 0; i < hits.length; i++) {
    while (hits[i]! - hits[j]! >= FPS) j++;
    max = Math.max(max, i - j + 1);
  }
  return max;
}

interface Run { transitions: number; limited: number; minBlend: number; draws: number; hash: number }
function run(target: Target, mode: FlashMode): Run {
  const graph = graphFor(target), graphBefore = serialiseGraph(graph);
  const compiled = compileGraph(graph);
  assert.ok(compiled.ok && compiled.lane === 'native', `${target}: fixture compiles`);
  assert.equal(compiled.drive.targets.length, 1, `${target}: exactly one wired drive target`);
  assert.equal(compiled.drive.targets[0]!.kind, target, `${target}: target takes the sanctioned hot path`);
  const presetBefore = JSON.stringify(compiled.preset);
  const live = new Map(structuredClone(compiled.preset.layers).map((l) => [l.id, l]));
  const pixels = new Uint8ClampedArray(PROBE_W * PROBE_H * 4);
  const source = { width: 640, height: 360 } as HTMLCanvasElement;
  const gate = new FlashGate(mode, () => pixels);
  const shown: number[] = [];
  let byte = 0, retained = 0, draws = 0, limited = 0, minBlend = 1, hash = 0x811c9dc5;
  const ctx = { globalAlpha: 1, canvas: { width: source.width, height: source.height }, drawImage() {
    // The native retained 2D presentation quantises globalAlpha and channels.
    retained = Math.round(retained + (byte - retained) * (Math.round(this.globalAlpha * 255) / 255));
    draws++;
  } };
  for (let f = 0; f < FRAMES; f++) {
    const context: SignalContext = { t: f / FPS, beats: f / FPS * 2, bpm: 120, frame: f, audio: null };
    const frame = evaluateDrive(compiled.drive, context);
    const drive = drivenLayers(compiled.preset, compiled.drive.targets, frame);
    applyDriven(live, compiled.preset, drive);
    const value = target === 'post' ? drivenPost(compiled.drive.targets, frame).exposure
      : target === 'param' ? live.get(layer.id)!.params[param] : live.get(layer.id)!.opacity;
    assert.equal(value, f % 2 === 0 ? 1 : 0, `${target}: 30 Hz wire drives frame ${f}`);
    assert.equal(frame.outputs.get(`${lfo.id}.value`), value, `${target}: socket meter matches actual hot value`);
    byte = value === 1 ? 255 : 0;
    for (let p = 0; p < pixels.length; p += 4) { pixels[p] = byte; pixels[p + 1] = byte; pixels[p + 2] = byte; pixels[p + 3] = 255; }
    const decision = presentNativeFrame(gate, ctx, source, f * 1000 / FPS);
    if (decision.limited) limited++;
    minBlend = Math.min(minBlend, decision.blend);
    assert.equal(ctx.globalAlpha, 1, `${target}: presenter restores alpha`);
    shown.push(luminance(retained));
    hash = Math.imul(hash ^ retained, 0x01000193) >>> 0;
  }
  assert.equal(serialiseGraph(graph), graphBefore, `${target}: performance never writes base graph`);
  assert.equal(JSON.stringify(compiled.preset), presetBefore, `${target}: performance never writes compiled base`);
  // Cutting a driver restores the base on the next hot write.
  applyDriven(live, compiled.preset, new Map());
  assert.deepEqual([...live.values()], compiled.preset.layers, `${target}: cutting restores base values`);
  return { transitions: maxTransitions(shown), limited, minBlend, draws, hash };
}

const results: Record<string, { off: Run; limit: Run; strict: Run }> = {};
for (const target of ['opacity', 'gate', 'param', 'post'] as const) {
  const off = run(target, 'off'), limit = run(target, 'limit'), strict = run(target, 'strict');
  assert.ok(off.transitions >= 58, `${target}: independent analyser detects unprotected 30 Hz strobe (${off.transitions})`);
  assert.ok(limit.transitions <= 6, `${target}: retained 'limit' output stays within 3 flashes/s (${limit.transitions} transitions)`);
  assert.ok(strict.transitions <= 4, `${target}: retained 'strict' output stays within 2 flashes/s (${strict.transitions} transitions)`);
  assert.ok(limit.limited > 0 && limit.minBlend < 1, `${target}: limiter actually attenuates the wired picture`);
  assert.ok(limit.transitions >= 4, `${target}: safe transitions still present; fixture is not just frozen`);
  assert.equal(off.draws, FRAMES, `${target}: off draws every source frame`);
  assert.equal(limit.hash, run(target, 'limit').hash, `${target}: identical wired input repeats identical retained output`);
  results[target] = { off, limit, strict };
}
console.log(`studio-next-strobe-check: PASS (wired 30 Hz opacity, gate, param, post; independent retained-output analysis) ${JSON.stringify(results)}`);
