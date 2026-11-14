// Long Haul: the shared console kit. Every plate is one instrument of a deep-space freighter's flight computer, and every
// instrument is a real sound visualizer. The look is cassette futurism: phosphor-cyan vector wireframes in real 3D, chunky
// colour-block tiles with knocked-out labels, wide extended caps for names, a terminal mono for data, dot-matrix numerals,
// a faint drafting grid and a CRT pass over everything. See docs/design/SHOW-BAR.md (the standard) and
// docs/LONG-HAUL-PLATES.md (this show's bible).
//
//  - palette: HX / col() for Canvas, lin() for vector lines, HAUL_GLSL for shaders
//  - type: wide() (Michroma), mono() (Share Tech Mono), term() (VT323), loaded in init so no frame draws a fallback face
//  - 3D: Cam (orbit camera with focal-length projection), seg3/poly3 with near-plane clipping and depth fade
//  - instruments: tile, blocks, dotText (5x7 matrix numerals), rail, frame, tag
//  - grammar: songState() (section phase, the last-beat collapse before a drop, the drop impact), haulPost()
import * as THREE from 'three';
import type { AudioData } from '../../show/audio.ts';
import type { Frame } from '../../show/scene.ts';
import { FSPass, W, H } from '../../show/gl.ts';
import type { LineBatch } from '../../show/lines.ts';
import { fontFamily, loadFont } from '../../show/font-library.ts';
import { clamp, hexToLinear, TAU } from '../../show/util.ts';

// ---------------------------------------------------------------- palette
export const HX = {
  void: '#020609', // cold console black
  deep: '#06131A', // raised panel
  panel: '#0B1F28',
  grid: '#0F3A44', // drafting grid
  dim: '#1F6B78', // dim vector
  cyan: '#5CF2FF', // phosphor cyan: every vector line and most text
  ice: '#E8FDFF', // hot white: the brightest strokes and the big numerals
  yellow: '#FFD23F', // signal yellow: highlights, the index chips, the countdown
  red: '#FF3355', // alert: sparingly (thresholds, the last beat)
  teal: '#14C8A8', // colour-block tiles
  blue: '#3D6BFF', // colour-block tiles
  violet: '#A47BFF', // the transit (drop) accent only
} as const;
export type HK = keyof typeof HX;
export type RGB = [number, number, number];
const LINS = Object.fromEntries(Object.entries(HX).map(([k, v]) => [k, hexToLinear(v)])) as Record<HK, RGB>;
/** Linear colour for LineBatch (values above 1 bloom). */
export const lin = (k: HK, s = 1): RGB => [LINS[k][0] * s, LINS[k][1] * s, LINS[k][2] * s];
const COL_HEAD = Object.fromEntries(Object.entries(HX).map(([k, v]) => { const n = parseInt(v.slice(1), 16); return [k, `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},`]; })) as Record<HK, string>;
export function col(k: HK, a = 1): string {
  return `${COL_HEAD[k]}${a})`;
}
const v3 = (c: RGB) => `vec3(${c.map(x => x.toFixed(5)).join(', ')})`;
/** Palette constants for shaders. */
export const HAUL_GLSL = Object.entries(LINS).map(([k, c]) => `const vec3 H_${k.toUpperCase()} = ${v3(c)};`).join('\n');

// ---------------------------------------------------------------- type
const FONTS = { wide: 'michroma', mono: 'sharetechmono', term: 'vt323' } as const;
/** Prepare the three faces before the first frame (fonts that are still loading would draw Archivo for a frame). */
export async function loadHaulFonts() { await Promise.all(Object.values(FONTS).map(id => loadFont(id).catch(() => undefined))); }
export const wide = (px: number) => `${px}px "${fontFamily(FONTS.wide)}"`;
export const mono = (px: number) => `${px}px "${fontFamily(FONTS.mono)}"`;
export const term = (px: number) => `${px}px "${fontFamily(FONTS.term)}"`;

type TextOpts = { color?: string; align?: CanvasTextAlign; track?: number; base?: CanvasTextBaseline; alpha?: number };
/** AAAVS (performance): no measureText here (it shaped every label of every frame and no caller read the width); tag() and frame() measure
 *  the strings whose width they lay out. */
function text(c: CanvasRenderingContext2D, f: string, s: string, x: number, y: number, o: TextOpts): void {
  c.save();
  c.font = f; c.fillStyle = o.color ?? col('cyan'); c.textAlign = o.align ?? 'left'; c.textBaseline = o.base ?? 'alphabetic';
  c.letterSpacing = `${o.track ?? 0}px`; if (o.alpha !== undefined) c.globalAlpha *= o.alpha;
  c.fillText(s, x, y);
  c.restore();
}
/** Wide extended caps (names, titles). */
export const say = (c: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, o: TextOpts = {}) => text(c, wide(px), s.toUpperCase(), x, y, { track: px * 0.12, ...o });
/** Terminal mono (data, labels). */
export const data = (c: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, o: TextOpts = {}) => text(c, mono(px), s, x, y, { track: px * 0.08, ...o });
/** The computer's own voice (VT323): boot logs, decoded transmissions. */
export const voice = (c: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, o: TextOpts = {}) => text(c, term(px), s, x, y, o);

/** A solid colour chip with the label knocked out in black (the console's sticker labels). Returns the width. */
export function tag(c: CanvasRenderingContext2D, s: string, x: number, y: number, px: number, k: HK = 'yellow', o: { solid?: number; align?: 'left' | 'right'; pad?: number } = {}) {
  c.save();
  c.font = wide(px); c.letterSpacing = `${px * 0.12}px`;
  const pad = o.pad ?? px * 0.55, w = c.measureText(s.toUpperCase()).width + pad * 2, h = px * 1.7, x0 = o.align === 'right' ? x - w : x;
  const solid = o.solid ?? 1;
  c.fillStyle = col(k, solid); c.fillRect(x0, y, w, h);
  c.strokeStyle = col(k, 1); c.lineWidth = 1.5; c.strokeRect(x0 + .75, y + .75, w - 1.5, h - 1.5);
  c.fillStyle = solid > .5 ? col('void') : col(k); c.textBaseline = 'middle';
  c.fillText(s.toUpperCase(), x0 + pad, y + h / 2 + 1);
  c.restore();
  return w;
}

// ---------------------------------------------------------------- shapes and instruments
/** A console bay: thin outline, registration crosses at the corners, an optional index chip and name on the top edge. */
export function frame(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, o: { name?: string; no?: string; k?: HK; alpha?: number; fill?: string } = {}) {
  const k = o.k ?? 'cyan';
  c.save();
  c.globalAlpha *= o.alpha ?? 1;
  if (o.fill) { c.fillStyle = o.fill; c.fillRect(x, y, w, h); }
  c.strokeStyle = col(k, .55); c.lineWidth = 1; c.strokeRect(x + .5, y + .5, w - 1, h - 1);
  c.strokeStyle = col(k, 1); c.lineWidth = 2;
  const m = 9;
  for (const [cx, cy] of [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] as const) {
    c.beginPath(); c.moveTo(cx - m, cy); c.lineTo(cx + m, cy); c.moveTo(cx, cy - m); c.lineTo(cx, cy + m); c.stroke();
  }
  if (o.name) {
    let xx = x + 14;
    if (o.no) xx += tag(c, o.no, xx, y - 11, 11, 'yellow') + 8;
    c.fillStyle = col('void'); c.font = wide(12); c.letterSpacing = '1.6px';
    const tw = c.measureText(o.name.toUpperCase()).width;
    c.fillRect(xx - 6, y - 8, tw + 12, 16);
    say(c, o.name, xx, y + 5, 12, { color: col(k) });
  }
  c.restore();
}

/** A colour-block tile: solid when lit (label knocked out), outline when not. `v` 0..1 fills from the bottom. */
export function tile(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, k: HK, label: string, value: string, lit: number, v = 1) {
  c.save();
  c.fillStyle = col('void', .85); c.fillRect(x, y, w, h);
  const fh = h * clamp(v);
  c.fillStyle = col(k, .16 + .84 * lit); c.fillRect(x, y + h - fh, w, fh);
  c.strokeStyle = col(k, .9); c.lineWidth = 1.5; c.strokeRect(x + .75, y + .75, w - 1.5, h - 1.5);
  const ink = lit > .5 && v > .55 ? col('void') : col('ice', .95);
  data(c, label, x + 8, y + 17, 12, { color: ink, track: 1.5 });
  say(c, value, x + 8, y + h - 10, Math.min(20, h * .32), { color: ink });
  c.restore();
}

/** Chunky segmented bar: n blocks filled to v, cyan → yellow → red near the top. */
export function blocks(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, n: number, v: number, o: { vertical?: boolean; gap?: number; k?: HK; hot?: number; peak?: number } = {}) {
  const g = o.gap ?? 3, lit = clamp(v) * n, hot = o.hot ?? .8, k = o.k ?? 'cyan';
  const pk = o.peak !== undefined ? Math.min(n - 1, Math.floor(clamp(o.peak) * n)) : -1;
  for (let i = 0; i < n; i++) {
    const f = i / n, on = i < Math.floor(lit) ? 1 : i < lit ? lit - i : 0;
    const kk: HK = f >= .92 && hot < 1 ? 'red' : f >= hot ? 'yellow' : k;
    c.fillStyle = on > 0 || i === pk ? col(kk, .35 + .65 * Math.max(on, i === pk ? 1 : 0)) : col(k, .09);
    if (o.vertical) { const bh = (h - g * (n - 1)) / n; c.fillRect(x, y + h - (i + 1) * bh - i * g, w, bh); }
    else { const bw = (w - g * (n - 1)) / n; c.fillRect(x + i * (bw + g), y, bw, h); }
  }
}

/** Tick rail with a marker at position p (0..1); `n` ticks, every `major` longer. */
export function rail(c: CanvasRenderingContext2D, x: number, y: number, w: number, n: number, p: number, o: { major?: number; k?: HK; up?: boolean } = {}) {
  const k = o.k ?? 'cyan', mj = o.major ?? 4, d = o.up ? -1 : 1;
  c.save();
  c.strokeStyle = col(k, .7); c.lineWidth = 1;
  c.beginPath(); c.moveTo(x, y); c.lineTo(x + w, y);
  for (let i = 0; i <= n; i++) { const xx = x + w * i / n; c.moveTo(xx, y); c.lineTo(xx, y + d * (i % mj === 0 ? 10 : 5)); }
  c.stroke();
  const mx = x + w * clamp(p);
  c.fillStyle = col('yellow');
  c.beginPath(); c.moveTo(mx, y - d * 2); c.lineTo(mx - 6, y - d * 12); c.lineTo(mx + 6, y - d * 12); c.closePath(); c.fill();
  c.restore();
}

// 5x7 dot-matrix glyphs, one row per number (bit 4 = left column).
const DOTS: Record<string, number[]> = {
  0: [14, 17, 19, 21, 25, 17, 14], 1: [4, 12, 4, 4, 4, 4, 14], 2: [14, 17, 1, 2, 4, 8, 31], 3: [31, 2, 4, 2, 1, 17, 14], 4: [2, 6, 10, 18, 31, 2, 2],
  5: [31, 16, 30, 1, 1, 17, 14], 6: [6, 8, 16, 30, 17, 17, 14], 7: [31, 1, 2, 4, 8, 8, 8], 8: [14, 17, 17, 14, 17, 17, 14], 9: [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30], C: [14, 17, 16, 16, 16, 17, 14], D: [28, 18, 17, 17, 17, 18, 28], E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16], G: [14, 17, 16, 23, 17, 17, 15], H: [17, 17, 17, 31, 17, 17, 17], I: [14, 4, 4, 4, 4, 4, 14], J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17], L: [16, 16, 16, 16, 16, 16, 31], M: [17, 27, 21, 21, 17, 17, 17], N: [17, 17, 25, 21, 19, 17, 17], O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16], Q: [14, 17, 17, 17, 21, 18, 13], R: [30, 17, 17, 30, 20, 18, 17], S: [15, 16, 16, 14, 1, 1, 30], T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14], V: [17, 17, 17, 17, 17, 10, 4], W: [17, 17, 17, 21, 21, 21, 10], X: [17, 17, 10, 4, 10, 17, 17], Y: [17, 17, 17, 10, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31], ':': [0, 12, 12, 0, 12, 12, 0], '.': [0, 0, 0, 0, 0, 12, 12], '-': [0, 0, 0, 31, 0, 0, 0], '+': [0, 4, 4, 31, 4, 4, 0],
  '%': [24, 25, 2, 4, 8, 19, 3], '/': [1, 1, 2, 4, 8, 16, 16], ' ': [0, 0, 0, 0, 0, 0, 0],
};
/** Dot-matrix text: `cell` px per dot; unlit dots drawn in `dim` (null skips them). Returns the width. */
export function dotText(c: CanvasRenderingContext2D, s: string, x: number, y: number, cell: number, color: string, dim: string | null = null, o: { align?: 'left' | 'center' | 'right'; glow?: number } = {}) {
  const adv = cell * 6, w = s.length * adv - cell;
  let cx = o.align === 'center' ? x - w / 2 : o.align === 'right' ? x - w : x;
  const d = cell * .78, r = (cell - d) / 2;
  c.save();
  if (o.glow) { c.shadowColor = color; c.shadowBlur = o.glow; }
  for (const ch of s.toUpperCase()) {
    const g = DOTS[ch] ?? DOTS[' ']!;
    for (let row = 0; row < 7; row++) for (let k = 0; k < 5; k++) {
      const on = (g[row]! >> (4 - k)) & 1;
      if (!on && !dim) continue;
      c.fillStyle = on ? color : dim!;
      c.fillRect(cx + k * cell + r, y + row * cell + r, d, d);
    }
    cx += adv;
  }
  c.restore();
  return w;
}

// ---------------------------------------------------------------- 3D vectors
export type P3 = [number, number, number];
/** Rotate a point by yaw (around y) then pitch (around x) then roll (around z). */
export function rot(p: P3, yaw: number, pitch = 0, roll = 0): P3 {
  let [x, y, z] = p;
  if (yaw) { const c = Math.cos(yaw), s = Math.sin(yaw); [x, z] = [x * c + z * s, -x * s + z * c]; }
  if (pitch) { const c = Math.cos(pitch), s = Math.sin(pitch); [y, z] = [y * c - z * s, y * s + z * c]; }
  if (roll) { const c = Math.cos(roll), s = Math.sin(roll); [x, y] = [x * c - y * s, x * s + y * c]; }
  return [x, y, z];
}

/** An orbit camera: looks at `target` from `dist`, rotated by yaw/pitch/roll; projects with a focal length in px. */
export class Cam {
  yaw = 0; pitch = 0; roll = 0; dist = 10; focal = 1100; cx = W / 2; cy = H / 2; near = .2; fogNear = 6; fogFar = 30;
  target: P3 = [0, 0, 0];
  /** World point to camera space (z forward, y down on screen). */
  view(p: P3): P3 {
    const q = rot([p[0] - this.target[0], p[1] - this.target[1], p[2] - this.target[2]], -this.yaw, -this.pitch, 0);
    const r = rot(q, 0, 0, this.roll);
    return [r[0], -r[1], r[2] + this.dist];
  }
  screen(v: P3): [number, number] { const k = this.focal / v[2]; return [this.cx + v[0] * k, this.cy + v[1] * k]; }
  fog(z: number) { return clamp(1 - (z - this.fogNear) / (this.fogFar - this.fogNear), .08, 1); }
  /** Project a world point; null behind the near plane. */
  project(p: P3): [number, number, number] | null { const v = this.view(p); if (v[2] < this.near) return null; const [x, y] = this.screen(v); return [x, y, v[2]]; }
}

/** A 3D segment with near-plane clipping and depth fade. */
export function seg3(lb: LineBatch, cam: Cam, a: P3, b: P3, w: number, rgb: RGB, alpha = 1) {
  let va = cam.view(a), vb = cam.view(b);
  if (va[2] < cam.near && vb[2] < cam.near) return;
  if (va[2] < cam.near || vb[2] < cam.near) {
    const t = (cam.near - va[2]) / (vb[2] - va[2]), m: P3 = [va[0] + (vb[0] - va[0]) * t, va[1] + (vb[1] - va[1]) * t, cam.near];
    if (va[2] < cam.near) va = m; else vb = m;
  }
  const [ax, ay] = cam.screen(va), [bx, by] = cam.screen(vb);
  const f = cam.fog((va[2] + vb[2]) / 2);
  lb.seg2(ax, ay, bx, by, w, rgb, alpha * f);
}
/** A 3D polyline from n+1 samples of fn(i / n); `closed` joins the ends. `alphaAt` dims per point (back faces). */
export function poly3(lb: LineBatch, cam: Cam, n: number, fn: (u: number) => P3, w: number, rgb: RGB, alpha = 1, alphaAt?: (u: number, p: P3) => number) {
  let prev = fn(0), pu = 0;
  for (let i = 1; i <= n; i++) {
    const u = i / n, p = fn(u);
    const a = alphaAt ? (alphaAt(pu, prev) + alphaAt(u, p)) / 2 : 1;
    if (a > .01) seg3(lb, cam, prev, p, w, rgb, alpha * a);
    prev = p; pu = u;
  }
}

// ---------------------------------------------------------------- the song grammar (pure, see grammar.ts)
export { haulPost, songState, thump, type SongState } from './grammar.ts';
import type { SongState } from './grammar.ts';

/** Draw the pre-drop collapse over everything: the picture squeezes to a bright line on the last beat. */
export function collapseOverlay(c: CanvasRenderingContext2D, s: SongState) {
  if (s.collapse <= 0) return;
  const q = s.collapse, band = H * Math.pow(1 - q, 2.2), y0 = H / 2 - band / 2;
  c.save();
  c.fillStyle = col('void', 1);
  c.fillRect(0, 0, W, y0); c.fillRect(0, y0 + band, W, H - y0 - band);
  c.fillStyle = col('ice', .25 + .75 * q);
  c.fillRect(0, H / 2 - 1.5 - 2 * q, W, 3 + 4 * q);
  c.fillStyle = col('ice', q);
  c.fillRect(W / 2 - 220 * (1 - q) - 6, H / 2 - 4, 440 * (1 - q) + 12, 8);
  c.restore();
}

// ---------------------------------------------------------------- the console chrome
export interface ChromeInfo { no: string; name: string; sub: string; log: string }
const SYSTEMS: [string, HK][] = [['NAV', 'cyan'], ['COMMS', 'teal'], ['LIFE', 'teal'], ['POWER', 'yellow'], ['DRIVE', 'violet'], ['HULL', 'blue'], ['CARGO', 'blue'], ['AUX', 'cyan']];
const met = (t: number) => {
  const s = Math.max(0, t), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = Math.floor(s) % 60, d = Math.floor(s * 10) % 10;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${d}`;
};
/** Header and footer shared by every plate: index chip and name, mission clock, the bar/beat lamps, the chroma key strip,
 *  the systems tiles (bands; the snare flips one), the ship's log ticker and the phase chip (the song map, shown). */
export function chrome(c: CanvasRenderingContext2D, f: Frame, au: AudioData, s: SongState, info: ChromeInfo, reveal = 1) {
  const t = f.t;
  c.save();
  c.fillStyle = col('void', .78); c.fillRect(0, 0, W, 120); c.fillRect(0, 978, W, H - 978);
  c.globalAlpha *= reveal;
  // ---- header
  tag(c, info.no, 56, 40, 20, 'yellow');
  say(c, info.name, 140, 70, 30, { color: col('ice') });
  data(c, info.sub, 142, 96, 13, { color: col('cyan', .75), track: 2 });
  c.fillStyle = col('cyan', .5); c.fillRect(56, 112, W - 112, 1);
  // mission clock + bar/beat lamps
  data(c, 'MET', 1000, 46, 12, { color: col('cyan', .7), track: 2 });
  dotText(c, met(t), 1000, 54, 4, col('ice'), col('cyan', .07));
  const bar = Math.max(0, Math.floor(au.songBarAt(t))), bpb = au.beatsPerBar || 4, bt = Math.floor(f.beat + 1e-6) - Math.floor(au.beatAt(au.songBarTime(bar)) + 1e-6);
  data(c, `BAR ${String(bar).padStart(3, '0')}`, 1000, 104, 13, { color: col('cyan'), track: 2 });
  for (let i = 0; i < bpb; i++) {
    const on = i === ((bt % bpb) + bpb) % bpb;
    c.fillStyle = on ? col(i === 0 ? 'yellow' : 'cyan', 1) : col('cyan', .12);
    c.fillRect(1100 + i * 22, 93, 16, 12);
  }
  // chroma key strip: twelve blocks, the song's pitch classes
  const ch = au.chroma(t);
  data(c, 'KEY', 1370, 46, 12, { color: col('cyan', .7), track: 2 });
  for (let i = 0; i < 12; i++) {
    const v = clamp(ch[i] ?? 0), k: HK = i % 3 === 0 ? 'yellow' : i % 3 === 1 ? 'teal' : 'blue';
    c.fillStyle = col(k, .1 + .9 * v * v);
    c.fillRect(1370 + i * 22, 56, 17, 48);
  }
  // vessel id
  data(c, 'VESSEL', W - 56, 52, 12, { color: col('cyan', .7), align: 'right', track: 2 });
  say(c, 'LH-7 KESTREL', W - 56, 100, 15, { color: col('cyan'), align: 'right' });
  // ---- footer
  const fy = 1004;
  c.fillStyle = col('cyan', .5); c.fillRect(56, fy - 18, W - 112, 1);
  const sn = au.onsets.snare ? au.events('snare', 0, t).length : 0, flip = sn % SYSTEMS.length, sp = f.a.snare;
  SYSTEMS.forEach(([name, k], i) => {
    const band = au.mel(t, 4 + i * 7), x = 56 + i * 104;
    const lit = i === flip ? clamp(.35 + sp * 1.6) : .2;
    tile(c, x, fy, 96, 52, k, name, String(Math.round(band * 99)).padStart(2, '0'), lit, .25 + .75 * band);
  });
  c.save(); c.beginPath(); c.rect(920, fy, 640, 52); c.clip();
  const lw = 1400, off = -((t * 70) % lw);
  for (let x = off; x < 640; x += lw) data(c, info.log, 920 + x, fy + 34, 15, { color: col('cyan', .8), track: 2 });
  c.restore();
  c.strokeStyle = col('cyan', .5); c.lineWidth = 1; c.strokeRect(920.5, fy + .5, 640, 51);
  tag(c, s.phase, W - 56, fy + 6, 15, s.transit ? 'violet' : s.role === 'build' ? 'yellow' : 'teal', { align: 'right' });
  c.restore();
}

// ---------------------------------------------------------------- background
/** The drafting-grid ground under every plate, plus a plate-specific term `vec3 plate(vec2 p)` (p in logical px, y down). */
export function makeGround(plateGlsl = 'vec3 plate(vec2 p) { return vec3(0.0); }', uniforms: Record<string, THREE.IUniform> = {}) {
  return new FSPass(/* glsl */ `
    ${HAUL_GLSL}
    uniform float t, uThump, uOn;
    ${plateGlsl}
    void main() {
      vec2 p = vec2(FRAG_PX.x, 1080.0 - FRAG_PX.y);
      vec3 c = H_VOID;
      vec2 g = mod(p, 24.0), G = mod(p - 8.0, 120.0);
      float minor = pxLine(min(g.x, g.y), 0.4, 1.2), major = pxLine(min(G.x, G.y), 0.5, 1.4);
      c += H_GRID * (minor * 0.16 + major * 0.38) * (1.0 + 0.6 * uThump);
      float vg = 1.0 - 0.5 * smoothstep(0.35, 1.0, length((p - vec2(960.0, 540.0)) / vec2(1100.0, 760.0)));
      c *= vg;
      c += plate(p) * uOn;
      fragColor = vec4(c, 1.0);
    }`, { t: { value: 0 }, uThump: { value: 0 }, uOn: { value: 1 }, ...uniforms });
}

export { W, H, TAU };
