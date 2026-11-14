// Night Desk: the shared kit. Every plate is one channel patched into the night desk of a city's public-security bureau,
// and every channel is a real sound visualizer. The look is the vector and phosphor screen of late-1980s and 1990s
// animated science fiction: wireframe subjects, steep-perspective maps, thin tabbed frames, callouts on leader lines,
// triangle tracks with numeric tags, seven-segment clocks. All of it is drawn here; nothing is traced or embedded.
// See docs/design/SHOW-BAR.md (the standard) and docs/NIGHT-DESK-PLATES.md (this show's bible).
//
//  - palette: NX / col() for Canvas, lin() for vector lines, DESK_GLSL for shaders. Every colour has one job (bible).
//  - type: head() (Chakra Petch bold caps), data() (Share Tech Mono), jpn() (bundled Japanese sans), led() (7-segment)
//  - shapes: frame, callout, ticks, boxed, tri, micro (dense print), lamps, tube (a small CRT), stamp, ring, poly2
//  - chrome: one header line and one footer line, every field true
//  - grammar: songState() / deskPost() (grammar.ts), collapseOverlay(), wipeCover() (the top-down entry wipe)
import * as THREE from 'three';
import type { AudioData } from '../../show/audio.ts';
import type { Frame } from '../../show/scene.ts';
import { FSPass, W, H } from '../../show/gl.ts';
import type { LineBatch } from '../../show/lines.ts';
import { fontFamily, loadFont } from '../../show/font-library.ts';
import { clamp, hash, hexToLinear, smoothstep, TAU } from '../../show/util.ts';
import { JP_SANS, JP_SERIF, sevenSeg } from '../nerv/_eva.ts';

// ---------------------------------------------------------------- palette
export const NX = {
  void: '#020403', // tube black
  green: '#35F07A', // live sensing: scans, optics, traces
  dim: '#0F5A2C', // a trace that has gone cold
  pea: '#A6D84A', // predicted: routes ahead, dial bars, vectors
  cyan: '#3FE6F0', // data at rest: records, wireframe subjects, print
  blue: '#3D74FF', // structure: blueprints, panel borders, the range display
  magenta: '#E64FC8', // classification: file frames and headings
  amber: '#FFA71A', // time and position: clocks, counters, LED digits, tags, sector panels
  red: '#FF3B30', // thresholds and hot hardware
  slate: '#27405E', // map grounds and dead tubes
  white: '#F2F7F4', // the cursor, a fresh event, callout text
  mint: '#8CF5CF', // analogue instrument faces (the flight deck)
  ice: '#A9D8FF', // camera pictures (the street tubes)
} as const;
export type NK = keyof typeof NX;
export type RGB = [number, number, number];
const LINS = Object.fromEntries(Object.entries(NX).map(([k, v]) => [k, hexToLinear(v)])) as Record<NK, RGB>;
/** Linear colour for LineBatch (values above 1 bloom). */
export const lin = (k: NK, s = 1): RGB => [LINS[k][0] * s, LINS[k][1] * s, LINS[k][2] * s];
const COL_HEAD = Object.fromEntries(Object.entries(NX).map(([k, v]) => { const n = parseInt(v.slice(1), 16); return [k, `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},`]; })) as Record<NK, string>;
export const col = (k: NK, a = 1): string => `${COL_HEAD[k]}${a})`;
const v3 = (c: RGB) => `vec3(${c.map(x => x.toFixed(5)).join(', ')})`;
/** Palette constants for shaders (N_GREEN, N_AMBER, ...). */
export const DESK_GLSL = Object.entries(LINS).map(([k, c]) => `const vec3 N_${k.toUpperCase()} = ${v3(c)};`).join('\n');

// ---------------------------------------------------------------- type
const FONTS = { head: 'chakrapetch', mono: 'sharetechmono' } as const;
/** Prepare the faces before the first frame (a face that is still loading would draw the fallback for a frame). */
export async function loadDeskFonts() { await Promise.all(Object.values(FONTS).map(id => loadFont(id).catch(() => undefined))); }
type TextOpts = { color?: string; align?: CanvasTextAlign; track?: number; base?: CanvasTextBaseline; alpha?: number; weight?: number };
function text(c: CanvasRenderingContext2D, f: string, s: string, x: number, y: number, o: TextOpts): void {
  c.save();
  c.font = f; c.fillStyle = o.color ?? col('white'); c.textAlign = o.align ?? 'left'; c.textBaseline = o.base ?? 'alphabetic';
  c.letterSpacing = `${o.track ?? 0}px`; if (o.alpha !== undefined) c.globalAlpha *= o.alpha;
  c.fillText(s, x, y);
  c.restore();
}
export const headFont = (px: number, weight = 700) => `${weight} ${px}px "${fontFamily(FONTS.head)}"`;
/** Bold caps (headings, the file tab, the plate name). */
export const head = (c: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, o: TextOpts = {}) => text(c, headFont(px, o.weight), s.toUpperCase(), x, y, { track: px * .06, ...o });
/** Terminal mono (data, tags, logs). */
export const data = (c: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, o: TextOpts = {}) => text(c, `${px}px "${fontFamily(FONTS.mono)}"`, s, x, y, { track: px * .06, ...o });
/** The desk's Japanese labels (bundled subset: check new strings with tools/jp-coverage.mjs). */
export const jpn = (c: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, o: TextOpts & { serif?: boolean } = {}) => text(c, `${o.weight ?? 500} ${px}px ${o.serif ? JP_SERIF : JP_SANS}`, s, x, y, o);
/** Seven-segment digits: every clock and counter. Returns the width. */
export const led = (c: CanvasRenderingContext2D, s: string, x: number, y: number, h: number, k: NK = 'amber', a = 1) => sevenSeg(c, s, x, y, h, col(k, a), col(k, .07 * a), { skew: .08 });

// ---------------------------------------------------------------- shapes
/** A thin single-line frame. `bar`: a filled heading bar with the title knocked out (the file tab); otherwise the title breaks the top
 *  line. `tab`: a raised notch of that width at the top right. `back`: dark glass behind it (0..1), never a coloured fill. */
export function frame(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, o: { k?: NK; title?: string; jp?: string; bar?: boolean; tab?: number; lw?: number; alpha?: number; back?: number } = {}) {
  const k = o.k ?? 'green', lw = o.lw ?? 1.5;
  c.save();
  c.globalAlpha *= o.alpha ?? 1;
  if (o.back) { c.fillStyle = col('void', o.back); c.fillRect(x, y, w, h); } // dark glass, only where line work runs behind the frame
  c.strokeStyle = col(k, .85); c.lineWidth = lw;
  c.beginPath();
  if (o.tab) { const tx = x + w - o.tab; c.moveTo(x, y); c.lineTo(tx - 14, y); c.lineTo(tx, y - 16); c.lineTo(x + w, y - 16); c.lineTo(x + w, y + h); c.lineTo(x, y + h); c.closePath(); }
  else c.rect(x + lw / 2, y + lw / 2, w - lw, h - lw);
  c.stroke();
  if (o.title) {
    c.font = headFont(o.bar ? 22 : 13); c.letterSpacing = `${(o.bar ? 22 : 13) * .06}px`;
    const tw = c.measureText(o.title.toUpperCase()).width;
    if (o.bar) {
      c.fillStyle = col(k); c.fillRect(x, y, tw + 44, 40);
      head(c, o.title, x + 20, y + 29, 22, { color: col('void') });
      if (o.jp) jpn(c, o.jp, x + tw + 60, y + 28, 17, { color: col(k) });
    } else {
      c.fillStyle = col('void'); c.fillRect(x + 12, y - 8, tw + 14 + (o.jp ? o.jp.length * 14 + 10 : 0), 16);
      head(c, o.title, x + 18, y + 5, 13, { color: col(k) });
      if (o.jp) jpn(c, o.jp, x + 28 + tw, y + 5, 13, { color: col(k, .8) });
    }
  }
  c.restore();
}

/** A callout: a dot at the anchor, an angled leader to the elbow, a rule under the text. `right`: the text runs to the right of the elbow. */
export function callout(c: CanvasRenderingContext2D, ax: number, ay: number, ex: number, ey: number, label: string, value: string, o: { right?: boolean; k?: NK; a?: number; w?: number } = {}) {
  const k = o.k ?? 'white', a = o.a ?? 1, w = o.w ?? 210, d = o.right ? 1 : -1;
  if (a <= 0) return;
  c.save();
  c.globalAlpha *= a;
  c.strokeStyle = col(k, .9); c.lineWidth = 1.5;
  c.beginPath(); c.moveTo(ax, ay); c.lineTo(ex, ey); c.lineTo(ex + d * w, ey); c.stroke();
  c.fillStyle = col(k); c.beginPath(); c.arc(ax, ay, 3.5, 0, TAU); c.fill();
  const x0 = o.right ? ex + 8 : ex - w + 4;
  jpn(c, label, x0, ey - 9, 17, { color: col(k, .92), serif: true });
  data(c, value, ex + d * w - (o.right ? 4 : -w + 104), ey - 9, 20, { color: col(k), align: 'right' });
  c.restore();
}

/** A tick scale along a line; every `major`-th tick longer. `side` +1 draws ticks below / right of the line. */
export function ticks(c: CanvasRenderingContext2D, x: number, y: number, len: number, n: number, o: { vertical?: boolean; major?: number; k?: NK; side?: 1 | -1; size?: number; a?: number; line?: boolean } = {}) {
  const k = o.k ?? 'green', mj = o.major ?? 5, d = o.side ?? 1, sz = o.size ?? 8;
  c.save();
  c.strokeStyle = col(k, o.a ?? .8); c.lineWidth = 1;
  c.beginPath();
  if (o.line !== false) { c.moveTo(x, y); if (o.vertical) c.lineTo(x, y + len); else c.lineTo(x + len, y); }
  for (let i = 0; i <= n; i++) {
    const l = d * (i % mj === 0 ? sz * 1.8 : sz), q = len * i / n;
    if (o.vertical) { c.moveTo(x, y + q); c.lineTo(x + l, y + q); } else { c.moveTo(x + q, y); c.lineTo(x + q, y + l); }
  }
  c.stroke();
  c.restore();
}

/** A boxed readout (three digits in a thin box). Returns the width. */
export function boxed(c: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, k: NK = 'blue') {
  const w = s.length * px * .66 + px * .7, h = px * 1.5;
  c.save();
  c.strokeStyle = col(k, .9); c.lineWidth = 1.5; c.strokeRect(x + .75, y + .75, w - 1.5, h - 1.5);
  data(c, s, x + w / 2, y + h * .72, px, { color: col(k), align: 'center' });
  c.restore();
  return w;
}

/** A triangle symbol pointing along `ang` (radians, 0 = right). */
export function tri(c: CanvasRenderingContext2D, x: number, y: number, r: number, ang: number, fill: string | null, stroke: string | null = null) {
  c.beginPath();
  for (let i = 0; i < 3; i++) { const a = ang + (i === 0 ? 0 : i === 1 ? 2.45 : -2.45), rr = i === 0 ? r : r * .8; if (i) c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); else c.moveTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
  c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1.5; c.stroke(); }
}

/** Dense print: rows of short runs that read as small text. `step` scrolls it (pass an onset count). */
export function micro(c: CanvasRenderingContext2D, x: number, y: number, w: number, rows: number, seed: number, o: { k?: NK; a?: number; lh?: number; step?: number } = {}) {
  const lh = o.lh ?? 7, th = Math.max(1.5, lh * .36), step = o.step ?? 0;
  c.fillStyle = col(o.k ?? 'cyan', o.a ?? .75);
  for (let r = 0; r < rows; r++) {
    const rr = r + step;
    if (hash(seed, rr, 9) < .08) continue; // a blank line between paragraphs
    const end = w * (hash(seed, rr, 2) < .22 ? .3 + .55 * hash(seed, rr, 3) : 1);
    let xx = hash(seed, rr, 1) < .16 ? w * .1 : 0;
    for (let i = 0; xx < end && i < 60; i++) {
      const run = 3 + hash(seed, rr, i, 4) * 20;
      if (hash(seed, rr, i, 5) > .2) c.fillRect(x + xx, y + r * lh, Math.min(run, end - xx), th);
      xx += run + 3;
    }
  }
}

/** A bank of round lamps, `cols` wide; `on(i)` 0..1 per lamp. */
export function lamps(c: CanvasRenderingContext2D, x: number, y: number, n: number, cols: number, pitch: number, r: number, on: (i: number) => number, kOf: (i: number) => NK) {
  for (let i = 0; i < n; i++) {
    const v = clamp(on(i)), cx = x + (i % cols) * pitch, cy = y + Math.floor(i / cols) * pitch, k = kOf(i);
    c.fillStyle = col(k, .1 + .9 * v); c.beginPath(); c.arc(cx, cy, r, 0, TAU); c.fill();
    if (v > .5) { c.fillStyle = col('white', .55 * v); c.beginPath(); c.arc(cx - r * .25, cy - r * .25, r * .35, 0, TAU); c.fill(); }
  }
}

/** A small CRT: dark glass in a rounded bezel, with a label under it. Draw the picture inside [x+10, y+10, w-20, h-20]. */
export function tube(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, k: NK, label = '', glass = 'rgba(2,6,10,0.92)') {
  c.save();
  c.fillStyle = glass; c.strokeStyle = col(k, .7); c.lineWidth = 2;
  c.beginPath(); c.roundRect(x, y, w, h, 16); c.fill(); c.stroke();
  c.strokeStyle = col(k, .22); c.lineWidth = 1; c.beginPath(); c.roundRect(x + 7, y + 7, w - 14, h - 14, 11); c.stroke();
  if (label) data(c, label, x + 4, y + h + 18, 12, { color: col(k, .85), track: 1.5 });
  c.restore();
}

/** A payoff stamp: a heading in a double frame, set at a slight angle. */
export function stamp(c: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, k: NK, a = 1, rot = -.07) {
  if (a <= 0) return;
  c.save();
  c.translate(x, y); c.rotate(rot); c.globalAlpha *= a;
  c.font = headFont(px); c.letterSpacing = `${px * .06}px`;
  const w = c.measureText(s.toUpperCase()).width + px * 1.1, h = px * 1.55;
  c.fillStyle = col('void', .85); c.fillRect(-w / 2, -h / 2, w, h);
  c.strokeStyle = col(k); c.lineWidth = 4; c.strokeRect(-w / 2, -h / 2, w, h);
  c.lineWidth = 1.5; c.strokeRect(-w / 2 + 7, -h / 2 + 7, w - 14, h - 14);
  head(c, s, 0, px * .36, px, { color: col(k), align: 'center' });
  c.restore();
}

/** An arc of n segments in the line batch. */
export function ring(lb: LineBatch, cx: number, cy: number, r: number, a0: number, a1: number, w: number, rgb: RGB, alpha = 1, n = 48) {
  let px = cx + Math.cos(a0) * r, py = cy + Math.sin(a0) * r;
  for (let i = 1; i <= n; i++) { const a = a0 + (a1 - a0) * i / n, x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r; lb.seg2(px, py, x, y, w, rgb, alpha); px = x; py = y; }
}
/** A 2D polyline from a flat [x0, y0, x1, y1, ...] list. */
export function poly2(lb: LineBatch, pts: ArrayLike<number>, w: number, rgb: RGB, alpha = 1, closed = false) {
  const n = pts.length >> 1;
  for (let i = 1; i < n; i++) lb.seg2(pts[i * 2 - 2]!, pts[i * 2 - 1]!, pts[i * 2]!, pts[i * 2 + 1]!, w, rgb, alpha);
  if (closed && n > 2) lb.seg2(pts[n * 2 - 2]!, pts[n * 2 - 1]!, pts[0]!, pts[1]!, w, rgb, alpha);
}
/** The stereo waveform as a line: `ch` 0 left, 1 right, `span` seconds ending at t. */
export function wave(lb: LineBatch, au: AudioData, t: number, x: number, y: number, w: number, amp: number, lw: number, rgb: RGB, alpha = 1, ch: 0 | 1 = 0, span = .04, n = 160) {
  let px = 0, py = 0;
  for (let i = 0; i <= n; i++) { const v = au.waveAt(t - span + span * i / n)[ch], xx = x + w * i / n, yy = y - v * amp; if (i) lb.seg2(px, py, xx, yy, lw, rgb, alpha); px = xx; py = yy; }
}

const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** The strongest pitch class at t (a short average), as a note name. */
export function keyName(au: AudioData, t: number): string {
  let best = 0, bv = -1;
  for (let k = 0; k < 12; k++) { let v = 0; for (let j = 0; j < 4; j++) v += au.chroma(t - j * .12)[k]!; if (v > bv) { bv = v; best = k; } }
  return NOTES[best]!;
}

// ---------------------------------------------------------------- 3D and onsets (shared helpers)
export { Cam, poly3, rot, seg3, type P3 } from '../haul/kit.ts';
export { countOnsets, lastOnset } from '../haul/util.ts';
export { deskPost, songState, startsHot, thump, type SongState } from './grammar.ts';
import type { SongState } from './grammar.ts';

// ---------------------------------------------------------------- the grammar on screen
/** The pre-drop collapse: on the last beat the tube squeezes to a bright line, then to a dot. */
export function collapseOverlay(c: CanvasRenderingContext2D, s: SongState) {
  if (s.collapse <= 0) return;
  const q = s.collapse, band = H * Math.pow(1 - q, 2.4), y0 = H / 2 - band / 2, sh = smoothstep(.55, 1, q), lw = W * (1 - .985 * sh);
  c.save();
  c.fillStyle = col('void'); c.fillRect(0, 0, W, y0); c.fillRect(0, y0 + band, W, H - y0 - band);
  if (sh > 0) { c.fillRect(0, 0, W / 2 - lw / 2, H); c.fillRect(W / 2 + lw / 2, 0, W / 2 - lw / 2, H); }
  c.fillStyle = col('white', .3 + .7 * q); c.fillRect(W / 2 - lw / 2, H / 2 - 1.5 - 2 * q, lw, 3 + 4 * q);
  if (sh > .5) { c.fillStyle = col('white', sh); c.beginPath(); c.arc(W / 2, H / 2, 5 + 10 * (1 - sh), 0, TAU); c.fill(); }
  c.restore();
}
/** The entry: the channel is patched in with a top-down wipe over the first beat. `p` 0..1; covers what the wipe has not reached. */
export function wipeCover(c: CanvasRenderingContext2D, p: number, k: NK) {
  if (p >= 1) return;
  const y = 90 + (998 - 90) * (1 - Math.pow(1 - clamp(p), 2.2));
  c.save();
  c.fillStyle = col('void'); c.fillRect(0, y, W, 998 - y);
  c.fillStyle = col(k, .9); c.fillRect(0, y - 2, W, 3);
  c.fillStyle = col('white', .8); c.fillRect(0, y - 1, W, 1);
  c.restore();
}

// ---------------------------------------------------------------- the desk chrome
export interface ChromeInfo { no: string; name: string; jp: string; log: string; tube: NK }
const p2 = (n: number) => String(n).padStart(2, '0');
/** Media time as a 30-frame timecode. */
export const timecode = (t: number) => { const s = Math.max(0, t); return `${p2(Math.floor(s / 3600))}:${p2(Math.floor(s / 60) % 60)}:${p2(Math.floor(s) % 60)}:${p2(Math.floor(s * 30) % 30)}`; };
/** One header line and one footer line shared by every plate. Every field is true: the channel, the timecode and its REC dot, the bar
 *  and beat, the shift phase (the song map), bars left in the section, a 32-band line level, the desk log and the tempo. */
export function chrome(c: CanvasRenderingContext2D, f: Frame, au: AudioData, s: SongState, info: ChromeInfo) {
  const t = f.t, k = info.tube;
  c.save();
  c.fillStyle = col('void', .84); c.fillRect(0, 0, W, 90); c.fillRect(0, 998, W, H - 998);
  // ---- header
  c.fillStyle = col(k); c.fillRect(48, 32, 92, 36);
  data(c, `CH ${info.no}`, 94, 58, 21, { color: col('void'), align: 'center' });
  head(c, info.name, 158, 62, 30);
  c.font = headFont(30); c.letterSpacing = '1.8px';
  jpn(c, info.jp, 178 + c.measureText(info.name.toUpperCase()).width, 60, 18, { color: col(k, .9) });
  if (f.beatPhase < .5) { c.fillStyle = col('red'); c.beginPath(); c.arc(1000, 50, 7, 0, TAU); c.fill(); }
  data(c, 'REC', 1014, 56, 14, { color: col('red', .9), track: 2 });
  led(c, timecode(t), 1064, 35, 30);
  const bar = Math.max(0, Math.floor(au.songBarAt(t))), bpb = au.beatsPerBar || 4, bt = Math.floor(f.beat + 1e-6) - Math.floor(au.beatAt(au.songBarTime(bar)) + 1e-6);
  data(c, `BAR ${String(bar).padStart(3, '0')}`, 1318, 58, 17, { color: col(k), track: 2 });
  for (let i = 0; i < bpb; i++) {
    const on = i === ((bt % bpb) + bpb) % bpb;
    c.fillStyle = on ? col(i === 0 ? 'white' : k) : col(k, .14);
    c.fillRect(1424 + i * 22, 44, 16, 14);
  }
  head(c, s.phase, W - 122, 62, 22, { color: col(k), align: 'right' });
  led(c, p2(Math.min(99, s.barsLeft)), W - 108, 34, 26);
  data(c, 'BARS', W - 106, 78, 11, { color: col('amber', .8), track: 2 });
  c.fillStyle = col(k, .55); c.fillRect(48, 86, W - 96, 1);
  // ---- footer
  c.fillRect(48, 1002, W - 96, 1);
  data(c, 'LINE', 48, 1041, 13, { color: col(k, .8), track: 2 });
  for (let i = 0; i < 32; i++) {
    const v = Math.pow(au.mel(t, i * 2), 1.5), h = 3 + 30 * v;
    c.fillStyle = col(v > .82 ? 'white' : k, .35 + .65 * v); c.fillRect(104 + i * 14, 1046 - h, 10, h);
  }
  c.save(); c.beginPath(); c.rect(590, 1010, 990, 44); c.clip();
  const lw = 1700, off = -((t * 64) % lw);
  for (let x = off; x < 990; x += lw) data(c, info.log, 590 + x, 1041, 15, { color: col(k, .8), track: 2 });
  c.restore();
  data(c, `${au.bpm.toFixed(1)} BPM`, W - 48, 1041, 17, { color: col('amber'), align: 'right', track: 2 });
  c.restore();
}

// ---------------------------------------------------------------- background
/** The tube ground under every plate (black with a scanline weave in the channel's hue), plus a plate-specific term
 *  `vec3 plate(vec2 p)` (p in logical px, y down). */
export function makeGround(plateGlsl = 'vec3 plate(vec2 p) { return vec3(0.0); }', uniforms: Record<string, THREE.IUniform> = {}) {
  return new FSPass(/* glsl */ `
    ${DESK_GLSL}
    uniform float t, uThump, uOn;
    uniform vec3 uTube;
    ${plateGlsl}
    void main() {
      vec2 p = vec2(FRAG_PX.x, 1080.0 - FRAG_PX.y);
      float weave = 0.5 + 0.5 * cos(p.y * 3.14159265);
      vec3 c = N_VOID + uTube * 0.014 * (0.55 + 0.45 * weave) * (1.0 + 0.8 * uThump);
      c += plate(p) * uOn;
      c *= 1.0 - 0.55 * smoothstep(0.3, 1.0, length((p - vec2(960.0, 540.0)) / vec2(1150.0, 780.0)));
      fragColor = vec4(c, 1.0);
    }`, { t: { value: 0 }, uThump: { value: 0 }, uOn: { value: 1 }, uTube: { value: new THREE.Vector3() }, ...uniforms });
}

export { W, H, TAU };
