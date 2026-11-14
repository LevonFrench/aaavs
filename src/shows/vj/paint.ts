// VJ Lines plates, drawn with Canvas2D at 1920x1080 in additive light. Every frame is a pure function of song time and the song map:
// echoes are the same drawing at earlier times (no feedback buffer), so a seek replays exactly.
import type { AudioData } from '../../show/audio.ts';
import type { VjVariant } from './show-def.ts';

type C = CanvasRenderingContext2D;
export interface VjState { au: AudioData; t: number; start: number; end: number; role: string; sectionP: number; sectionAge: number }
const W = 1920, H = 1080, CX = W / 2, CY = H / 2, TAU = Math.PI * 2;
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const fract = (x: number) => x - Math.floor(x);
const hash = (n: number) => fract(Math.sin(n * 127.1 + 311.7) * 43758.5453);

const PALETTES: Record<string, readonly (readonly [number, number, number])[]> = {
  neon: [[80, 230, 255], [255, 70, 220], [150, 110, 255], [60, 255, 200]],
  ember: [[255, 90, 40], [255, 180, 50], [255, 60, 110], [255, 230, 140]],
  acid: [[120, 255, 80], [230, 255, 60], [40, 255, 210], [180, 255, 160]],
  ice: [[90, 170, 255], [200, 240, 255], [70, 110, 255], [140, 255, 255]],
  rainbow: [[255, 70, 90], [255, 200, 60], [80, 255, 140], [70, 170, 255], [190, 100, 255]],
  redblue: [[255, 60, 70], [70, 140, 255], [255, 150, 160], [150, 200, 255]],
  pink: [[255, 80, 200], [255, 160, 230], [255, 120, 120], [200, 120, 255]],
};
/** Section shaping: how hard and fast a plate plays, how many echoes trail it, and whether the palette flips (drops). */
function mood(s: VjState) {
  const r = s.role;
  if (r === 'drop') return { gain: 1.3, speed: 1.6, echoes: 4, flip: true };
  if (r === 'build') return { gain: .7 + .55 * s.sectionP, speed: 1 + s.sectionP, echoes: 2, flip: false };
  if (r === 'break' || r === 'breakdown') return { gain: .55, speed: .5, echoes: 3, flip: false };
  if (r === 'intro' || r === 'outro') return { gain: .6, speed: .7, echoes: 1, flip: false };
  return { gain: .9, speed: 1, echoes: 1, flip: false };
}
interface Frame { t: number; beat: number; bar: number; phase: number; e: number; kick: number; snare: number; bands: Float32Array; pal: readonly (readonly [number, number, number])[]; gain: number; speed: number; alpha: number }
const col = (f: Frame, i: number, a = 1) => { const c = f.pal[((i % f.pal.length) + f.pal.length) % f.pal.length]!; return `rgba(${c[0]},${c[1]},${c[2]},${clamp(a * f.alpha)})`; };
const band = (f: Frame, u: number) => f.bands[Math.min(f.bands.length - 1, Math.max(0, Math.floor(u * f.bands.length)))]!;
/** A neon stroke: a wide faint halo, then the bright core. */
function glow(c: C, path: Path2D, color: (a: number) => string, width: number) {
  c.lineWidth = width * 4; c.strokeStyle = color(.16); c.stroke(path);
  c.lineWidth = width; c.strokeStyle = color(1); c.stroke(path);
}
function polygon(n: number, r: number, rot: number, x = CX, y = CY): Path2D {
  const p = new Path2D();
  for (let k = 0; k <= n; k++) { const a = rot + k / n * TAU - Math.PI / 2; k ? p.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r) : p.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r); }
  return p;
}

// ---------------------------------------------------------------- families
/** Depth of layer i of n travelling toward the viewer: one layer arrives per beat (times speed). 0 far .. 1 at the lens. */
const depth = (f: Frame, i: number, n: number) => fract(i / n + f.beat * f.speed / n);
const persp = (z: number) => 1 / (1.06 - z) - .9;

function rings(c: C, f: Frame, v: VjVariant) {
  const n = 16, dx = Math.sin(f.t * .4) * 60, dy = Math.cos(f.t * .3) * 40;
  for (let i = 0; i < n; i++) {
    const z = depth(f, i, n), r = 60 * persp(z) * (1 + f.kick * .08), a = Math.min(1, z * 2.2) * (1 - Math.max(0, z - .92) * 12);
    if (r < 4 || r > 2600 || a <= 0) continue;
    const p = new Path2D(); p.arc(CX + dx * (1 - z), CY + dy * (1 - z), r, 0, TAU);
    if (v.dashed) { c.setLineDash([6 + 30 * band(f, i / n), 18]); c.lineDashOffset = -f.beat * 40 * (i % 2 ? 1 : -1); }
    glow(c, p, al => col(f, i, al * a), 2 + 6 * z + 6 * band(f, i / n) * f.gain);
    c.setLineDash([]);
  }
}
function corridor(c: C, f: Frame, v: VjVariant) {
  const n = 14, sides = v.shape ?? 6, twist = (v.spin ?? .08) * (f.gain > 1.2 ? 2 : 1);
  for (let i = 0; i < n; i++) {
    const z = depth(f, i, n), r = 70 * persp(z), a = Math.min(1, z * 2) * (1 - Math.max(0, z - .9) * 10);
    if (r < 5 || r > 2800 || a <= 0) continue;
    const rot = f.bar * TAU / sides * .5 + (1 - z) * twist * TAU;
    glow(c, polygon(sides, r * (1 + f.kick * .06), rot), al => col(f, i, al * a), 2.5 + 7 * z * (.6 + band(f, i / n)));
  }
}
function spokes(c: C, f: Frame) {
  const k = 72, rot = f.bar * .08 + f.t * .05;
  for (let i = 0; i < k; i++) {
    const a = rot + i / k * TAU, b = band(f, Math.abs(i / k - .5) * 2), r0 = 140 + 40 * f.kick, r1 = r0 + (260 + 620 * b) * f.gain; // a full burst even when quiet
    const p = new Path2D(); p.moveTo(CX + Math.cos(a) * r0, CY + Math.sin(a) * r0); p.lineTo(CX + Math.cos(a) * r1, CY + Math.sin(a) * r1);
    glow(c, p, al => col(f, i % 3, al * (.5 + .5 * b)), 3 + 6 * b);
  }
  const core = new Path2D(); core.arc(CX, CY, 90 + 40 * f.kick, 0, TAU); glow(c, core, al => col(f, 1, al), 6);
}
function beams(c: C, f: Frame) {
  for (const side of [-1, 1]) {
    const ox = side < 0 ? 0 : W, oy = H, n = 14, sweep = Math.sin((f.beat * f.speed * .5 + (side < 0 ? 0 : .5)) * Math.PI) * .35;
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 - side * (.1 + i / n * 1.1) - sweep * side, len = 1500 + 900 * band(f, i / n); // fans aim inward from the bottom corners
      const p = new Path2D(); p.moveTo(ox, oy); p.lineTo(ox + Math.cos(a) * len, oy + Math.sin(a) * len);
      const hit = side < 0 ? f.kick : f.snare;
      glow(c, p, al => col(f, side < 0 ? 0 : 1, al * (.4 + .6 * hit + .3 * band(f, i / n))), 3 + 5 * hit);
    }
  }
}
function contours(c: C, f: Frame, v: VjVariant) {
  const n = 11, spin = v.spin ?? 0;
  for (let i = 0; i < n; i++) {
    const s = 1 - i / n, p = new Path2D(), steps = 160;
    for (let k = 0; k <= steps; k++) {
      const th = k / steps * TAU, w = 1 + .22 * Math.sin(3 * th + f.t * .9 + i * .5) * band(f, .1) + .16 * Math.sin(5 * th - f.t * 1.3) * band(f, .4) + .1 * Math.sin(7 * th + f.beat) * band(f, .7);
      const r = (40 + 460 * s) * w * (1 + .1 * f.kick * s), a = th + spin * (1 - s) * (1.5 + Math.sin(f.t * .3));
      const x = CX + Math.cos(a) * r * 1.25, y = CY + Math.sin(a) * r;
      k ? p.lineTo(x, y) : p.moveTo(x, y);
    }
    glow(c, p, al => col(f, i, al * (.55 + .45 * s)), 2.5 + 3 * f.gain);
  }
}
function lattice(c: C, f: Frame) {
  const amp = 50 + 110 * f.e * f.gain, k = .006, ph = f.beat * .5;
  for (let i = -2; i <= 26; i++) {
    const y0 = i * 48, p = new Path2D();
    for (let x = -40; x <= W + 40; x += 24) { const y = y0 + Math.sin(x * k + ph + i * .3) * amp * (.45 + band(f, i / 26)); x === -40 ? p.moveTo(x, y) : p.lineTo(x, y); }
    glow(c, p, al => col(f, i, al * .7), 2);
  }
  for (let j = -2; j <= 42; j++) {
    const x0 = j * 48, p = new Path2D();
    for (let y = -40; y <= H + 40; y += 24) { const x = x0 + Math.sin(y * k - ph + j * .25) * amp * (.45 + band(f, j / 42)); y === -40 ? p.moveTo(x, y) : p.lineTo(x, y); }
    glow(c, p, al => col(f, j + 2, al * .55), 2);
  }
}
function pillars(c: C, f: Frame) {
  const n = 64, scroll = fract(f.beat * f.speed / 8);
  for (let i = 0; i < n; i++) {
    const u = (i / n + scroll) % 1, x = u * W, pinch = .25 + .75 * Math.pow(Math.abs(u - .5) * 2, 1.4), b = band(f, Math.abs(u - .5) * 2);
    const h = (300 + 380 * b) * pinch * f.gain, p = new Path2D(); p.moveTo(x, CY - h); p.lineTo(x, CY + h);
    glow(c, p, al => col(f, i, al * (.4 + .6 * b)), 3 + 4 * b);
  }
}
function ribbons(c: C, f: Frame) {
  for (let r = 0; r < 5; r++) {
    const p = new Path2D(), braid = f.gain > 1.2 ? 1 : 0;
    for (let x = -40; x <= W + 40; x += 16) {
      const y = CY + Math.sin(x * .004 + f.t * (.6 + r * .13) + r) * (140 + 160 * band(f, r / 5)) + Math.sin(x * .011 - f.beat * .5 + r * 2) * 60 * f.e + braid * Math.sin(x * .02 + r * Math.PI * .4) * 40 - (r - 2) * 70 * (1 - braid);
      x === -40 ? p.moveTo(x, y) : p.lineTo(x, y);
    }
    glow(c, p, al => col(f, r, al), 5 + 10 * band(f, r / 5) * f.gain);
  }
}
function dots(c: C, f: Frame) {
  const cols = 48, rows = 27, sp = 40, wave = fract(f.beat * f.speed / 2);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const x = (i + .5) * sp, y = (j + .5) * sp, d = Math.hypot(x - CX, y - CY) / 1100, ring = Math.exp(-Math.pow((d - wave) * 9, 2));
    const b = band(f, d), r = 2 + 9 * (ring * f.gain + b * .6);
    c.fillStyle = col(f, Math.floor(d * 8), .25 + .75 * Math.max(ring, b * .7)); c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  }
}
function horizon(c: C, f: Frame) {
  const R = 640, cy = CY + 420, arc = new Path2D(); arc.arc(CX, cy, R, Math.PI * 1.05, Math.PI * 1.95);
  glow(c, arc, al => col(f, 0, al), 8);
  for (let i = 0; i <= 64; i++) { const a = Math.PI * (1.05 + .9 * i / 64), b = band(f, i / 64), l = 24 + 200 * b * f.gain, p = new Path2D();
    p.moveTo(CX + Math.cos(a) * (R + 14), cy + Math.sin(a) * (R + 14)); p.lineTo(CX + Math.cos(a) * (R + 14 + l), cy + Math.sin(a) * (R + 14 + l)); glow(c, p, al => col(f, 1, al * (.5 + .5 * b)), 3); }
  for (const side of [-1, 1]) { const orbit = f.t * .3 * side + f.bar * .1, x = CX + side * 640 + Math.cos(orbit) * 50, y = CY - 260 + Math.sin(orbit) * 40, p = new Path2D(); p.arc(x, y, 110 + 50 * f.kick, 0, TAU); glow(c, p, al => col(f, 2, al), 7); }
}
function shards(c: C, f: Frame, s: VjState) {
  const span = 2 * 60 / (s.au.bpm || 120);
  for (const kind of ['kick', 'snare', 'hat'] as const) for (const [t0, str] of s.au.events(kind, f.t - span, f.t + 1e-6)) {
    const age = (f.t - t0) / span, a = hash(t0 * 9.1) * TAU, d = 80 + age * 900 * (kind === 'hat' ? .6 : 1), size = (kind === 'kick' ? 220 : kind === 'snare' ? 150 : 60) * (1 - age * .4) * (.7 + str);
    const x = CX + Math.cos(a) * d, y = CY + Math.sin(a) * d * .8;
    glow(c, polygon(3, size, a + age * 3 * (hash(t0) - .5), x, y), al => col(f, kind === 'kick' ? 0 : kind === 'snare' ? 1 : 2, al * (1 - age * .8)), 4 + 5 * (1 - age));
  }
}
function star(c: C, f: Frame, v: VjVariant) {
  const n = v.shape ?? 8, layers = 7;
  for (let i = 0; i < layers; i++) {
    const r = 80 + i * 75 * (1 + f.kick * .05), inner = r * (.45 + .2 * band(f, i / layers)), rot = (i % 2 ? 1 : -1) * (f.bar * .15 + f.t * .1) + i * .2, p = new Path2D();
    for (let k = 0; k <= n * 2; k++) { const a = rot + k / (n * 2) * TAU, rr = k % 2 ? inner : r; k ? p.lineTo(CX + Math.cos(a) * rr, CY + Math.sin(a) * rr) : p.moveTo(CX + Math.cos(a) * rr, CY + Math.sin(a) * rr); }
    glow(c, p, al => col(f, i, al * (.5 + .5 * band(f, i / layers))), 2.5 + 3 * f.gain);
  }
}

export function paintVj(c: C, v: VjVariant, s: VjState): void {
  c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
  const m = mood(s), base = PALETTES[v.palette] ?? PALETTES.neon!, pal = m.flip ? [...base.slice(1), base[0]!] : base;
  const beatLen = 60 / (s.au.bpm || 120), step = beatLen / 16;
  c.save(); c.globalCompositeOperation = 'lighter'; c.lineCap = 'round'; c.lineJoin = 'round';
  // echoes first (faint, earlier in time), then the present frame
  for (let k = m.echoes - 1; k >= 0; k--) {
    const t = s.t - k * step, a = s.au.sample(t);
    const f: Frame = { t, beat: s.au.beatAt(t), bar: s.au.barAt(t), phase: fract(s.au.beatAt(t)), e: clamp(a.rms * 1.4), kick: a.kick, snare: a.snare,
      bands: s.au.melFrame(t), pal, gain: m.gain, speed: m.speed, alpha: Math.pow(.5, k) * (k ? .7 : 1) };
    const intro = clamp((s.t - s.start) / Math.max(.3, beatLen * 2)), outro = clamp((s.end - s.t) / Math.max(.3, beatLen * 2));
    f.alpha *= Math.min(intro, outro) * .85 + .15;
    switch (v.family) {
      case 'rings': rings(c, f, v); break; case 'corridor': corridor(c, f, v); break; case 'spokes': spokes(c, f); break; case 'beams': beams(c, f); break;
      case 'contours': contours(c, f, v); break; case 'lattice': lattice(c, f); break; case 'pillars': pillars(c, f); break; case 'ribbons': ribbons(c, f); break;
      case 'dots': dots(c, f); break; case 'horizon': horizon(c, f); break; case 'shards': shards(c, f, s); break; case 'star': star(c, f, v); break;
    }
  }
  c.restore();
}
