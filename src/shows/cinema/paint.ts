// Cinema FUI plates, drawn with Canvas2D at 1920x1080. Every value is a pure function of song time, the song map and the plate window:
// contacts, boxes and lamps come from onset lists and beat/bar phases, never from accumulated state, so seeks replay exactly.
import type { AudioData, AudioSample } from '../../show/audio.ts';
import { font } from '../../show/type.ts';
import type { CinemaPlate } from './show-def.ts';

type C = CanvasRenderingContext2D;
export interface CinemaState {
  au: AudioData; t: number; beat: number; bar: number; beatPhase: number; barPhase: number;
  /** progress through the plate window, its start, end, and bars since it began */
  p: number; start: number; end: number; bars: number;
  a: AudioSample; role: string; sectionAge: number;
}
const W = 1920, H = 1080, TAU = Math.PI * 2;
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const fract = (x: number) => x - Math.floor(x);
const hash = (n: number) => fract(Math.sin(n * 127.1 + 311.7) * 43758.5453);
const ease = (x: number) => x * x * (3 - 2 * x);
const rgba = (r: number, g: number, b: number, a = 1) => `rgba(${r | 0},${g | 0},${b | 0},${clamp(a)})`;
const pad = (n: number, w: number) => String(Math.max(0, Math.floor(n))).padStart(w, '0');
const mmss = (t: number) => `${pad(t / 60, 2)}:${pad(t % 60, 2)}`;
function text(c: C, s: string, x: number, y: number, size: number, color: string, family = 'Plex-500', align: CanvasTextAlign = 'left') {
  c.font = font(family, size); c.textAlign = align; c.textBaseline = 'middle'; c.fillStyle = color; c.fillText(s, x, y);
}
function poly(c: C, pts: number[], fill?: string, stroke?: string, width = 2) {
  c.beginPath(); for (let i = 0; i < pts.length; i += 2) i ? c.lineTo(pts[i]!, pts[i + 1]!) : c.moveTo(pts[i]!, pts[i + 1]!); c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(); }
}
function line(c: C, x: number, y: number, x2: number, y2: number, color: string, width = 2) {
  c.beginPath(); c.moveTo(x, y); c.lineTo(x2, y2); c.strokeStyle = color; c.lineWidth = width; c.stroke();
}
/** Chamfered panel outline (the angular frame of console graphics). */
function chamfer(c: C, x: number, y: number, w: number, h: number, k: number, stroke: string, width = 2, fill?: string) {
  poly(c, [x + k, y, x + w - k, y, x + w, y + k, x + w, y + h - k, x + w - k, y + h, x + k, y + h, x, y + h - k, x, y + k], fill, stroke, width);
}
/** Recent onsets of a kind inside [t - span, t]. */
/** Slices of the canvas copied back with a horizontal offset (a glitch band), independent of the backing scale. */
function tear(c: C, seed: number, count: number, amount: number) {
  const k = c.canvas.width / W;
  for (let i = 0; i < count; i++) { const y = hash(seed + i) * H, h = 8 + 50 * hash(seed * 3 + i); c.drawImage(c.canvas, 0, y * k, W * k, h * k, (hash(seed * 7 + i) - .5) * amount, y, W, h); }
}
const recent = (au: AudioData, kind: string, t: number, span: number) => au.events(kind, t - span, t + 1e-6);
/** Beats per bar as a safe divisor. */
const bpb = (s: CinemaState) => Math.max(1, s.au.beatsPerBar || 4);

// ---------------------------------------------------------------- seven-segment digits
const SEGS: Record<string, string> = { '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd', '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcdfg', '-': 'g', ' ': '' };
function seg7(c: C, value: string, x: number, y: number, h: number, on: string, off: string) {
  const w = h * .52, t = h * .11, sk = h * .1;
  const bar = (x0: number, y0: number, x1: number, y1: number) => { // a segment from (x0,y0) to (x1,y1), thickness t, with skew
    const k = (yy: number) => -sk * (yy - y) / h;
    const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy) || 1, nx = -dy / L * t / 2, ny = dx / L * t / 2, ex = dx / L * t * .45, ey = dy / L * t * .45;
    return [x0 + ex + nx + k(y0), y0 + ey + ny, x1 - ex + nx + k(y1), y1 - ey + ny, x1 - ex - nx + k(y1), y1 - ey - ny, x0 + ex - nx + k(y0), y0 + ey - ny];
  };
  let cx = x;
  for (const ch of value) {
    if (ch === '.' || ch === ':') { c.fillStyle = on; c.fillRect(cx - w * .18, y + h * (ch === '.' ? .92 : .3), t, t); if (ch === ':') c.fillRect(cx - w * .18, y + h * .66, t, t); cx += w * .3; continue; }
    const lit = SEGS[ch] ?? '';
    const P: Record<string, [number, number, number, number]> = {
      a: [cx, y, cx + w, y], b: [cx + w, y, cx + w, y + h / 2], c: [cx + w, y + h / 2, cx + w, y + h], d: [cx, y + h, cx + w, y + h],
      e: [cx, y + h / 2, cx, y + h], f: [cx, y, cx, y + h / 2], g: [cx, y + h / 2, cx + w, y + h / 2],
    };
    for (const [k, v] of Object.entries(P)) poly(c, bar(...v), lit.includes(k) ? on : off);
    cx += w * 1.45;
  }
}

// ---------------------------------------------------------------- scanner: talking-car dashboard
function scanner(c: C, s: CinemaState) {
  const { a } = s, drop = s.role === 'drop', boot = clamp((s.t - s.start) / Math.max(.4, 60 / (s.au.bpm || 120) * bpb(s))); // the dash boots over the first bar
  const RED = (k: number) => rgba(255, 40 + 40 * k, 30 + 20 * k, .15 + .85 * k);
  c.fillStyle = '#070606'; c.fillRect(0, 0, W, H);
  for (let x = 0; x < W; x += 160) line(c, x, 0, x, H, 'rgba(255,255,255,.025)', 1);
  // scanner slot: one pass per beat (ping-pong), twice as fast on drops; brightness follows energy
  const speed = drop ? 2 : 1, u = fract(s.beat * speed / 2) * 2, dir = u < 1 ? 1 : -1, pos = ease(u < 1 ? u : 2 - u);
  const N = 16, x0 = 360, w = 1200, cw = w / N;
  chamfer(c, x0 - 24, 96, w + 48, 104, 18, 'rgba(255,60,40,.35)', 2, '#0c0303');
  for (let i = 0; i < N; i++) {
    const d = (i / (N - 1) - pos) * dir; // behind the head is negative
    const k = clamp(d > 0 ? 1 - d * 9 : 1 + d * 3.2) * (.35 + .65 * clamp(a.rms * 1.6 + .2)) * boot;
    c.fillStyle = RED(k * k); c.fillRect(x0 + i * cw + 6, 116, cw - 12, 64);
  }
  // voice meter: three sectioned columns growing from the centre line (low, mid, high); the middle one is the voice
  const cx = W / 2, cy = 560, cols = [a.low, Math.max(a.mid, a.vocal), a.high];
  chamfer(c, cx - 300, cy - 250, 600, 500, 28, 'rgba(255,60,40,.3)', 2, '#0b0404');
  cols.forEach((v, k) => {
    const x = cx - 200 + k * 160, n = k === 1 ? 11 : 8, lit = Math.round(clamp(v * 1.3 + (k === 1 ? a.kick * .3 : 0)) * n * boot);
    for (let j = 0; j < n; j++) for (const sgn of [-1, 1]) {
      const y = cy + sgn * (j * 20 + 10) - 7;
      c.fillStyle = j < lit ? RED(1 - j / n * .35) : 'rgba(80,14,10,.55)'; c.fillRect(x - 46, y, 92, 14);
    }
  });
  // seven-segment readouts: tempo, bar.beat, song time
  const segOn = 'rgba(255,48,36,1)', segOff = 'rgba(70,10,8,.6)';
  chamfer(c, 120, 360, 440, 400, 22, 'rgba(255,60,40,.25)', 2, '#0a0303');
  text(c, 'TEMPO', 150, 400, 22, 'rgba(255,90,70,.8)'); seg7(c, pad(s.au.bpm, 3), 160, 430, 92, segOn, segOff);
  text(c, 'BAR', 150, 580, 22, 'rgba(255,90,70,.8)'); seg7(c, `${pad(s.bar + 1, 3)}.${Math.floor(fract(s.beat / bpb(s)) * bpb(s)) + 1}`, 160, 610, 92, segOn, segOff);
  chamfer(c, W - 560, 360, 440, 400, 22, 'rgba(255,60,40,.25)', 2, '#0a0303');
  text(c, 'TIME', W - 530, 400, 22, 'rgba(255,90,70,.8)'); seg7(c, mmss(s.t), W - 520, 430, 92, segOn, segOff);
  text(c, 'LEVEL', W - 530, 580, 22, 'rgba(255,90,70,.8)'); seg7(c, pad(a.rms * 99, 2), W - 520, 610, 92, segOn, segOff);
  // mode lamps: the section decides which mode is lit
  const modes = [['CRUISE', ['intro', 'groove', 'outro']], ['PURSUIT', ['build']], ['BOOST', ['drop']], ['SILENT', ['break', 'breakdown']]] as const;
  modes.forEach(([label, roles], k) => {
    const on = (roles as readonly string[]).includes(s.role), x = 520 + k * 230, pulse = on ? .75 + .25 * Math.cos(s.beatPhase * TAU) : 0;
    chamfer(c, x, 860, 200, 70, 10, on ? 'rgba(255,200,80,.9)' : 'rgba(255,200,80,.25)', 2, on ? rgba(110, 70, 10, .5 * pulse + .2) : '#0c0904');
    text(c, label, x + 100, 895, 26, on ? rgba(255, 220, 140, pulse) : 'rgba(255,200,80,.35)', 'Plex-600', 'center');
  });
  // lamp stacks: green/amber/red level ladders (bass left, drums right)
  [[60, a.bass], [W - 100, a.drums]].forEach(([x, v]) => {
    const lit = Math.round(clamp(v! * 1.4) * 14 * boot);
    for (let j = 0; j < 14; j++) { const col = j < 8 ? [60, 255, 90] : j < 11 ? [255, 200, 40] : [255, 50, 40];
      c.fillStyle = j < lit ? rgba(col[0]!, col[1]!, col[2]!, .95) : rgba(col[0]! * .2, col[1]! * .2, col[2]! * .2, .8); c.fillRect(x!, 820 - j * 46, 40, 34); }
  });
}

// ---------------------------------------------------------------- sweep: hemisphere radar with contacts
function sweep(c: C, s: CinemaState) {
  const { au, t } = s, alert = s.role === 'drop' ? clamp(s.sectionAge * (au.bpm || 120) / 60) : 0; // the frame turns red within a beat of a drop
  const frame = alert > .5 ? 'rgba(255,60,50,.95)' : 'rgba(255,150,40,.9)', frameDim = alert > .5 ? 'rgba(255,60,50,.3)' : 'rgba(255,150,40,.3)';
  c.fillStyle = '#04070c'; c.fillRect(0, 0, W, H);
  // angular frame, chips and side scales
  chamfer(c, 60, 60, W - 120, H - 120, 46, frame, 3);
  for (let i = 0; i < 6; i++) { chamfer(c, 110 + i * 150, 84, 130, 34, 8, frameDim, 2); chamfer(c, W - 240 - i * 150, H - 118, 130, 34, 8, frameDim, 2); }
  for (let i = 0; i < 40; i++) { const y = 180 + i * 18, long = i % 5 === 0; line(c, 96, y, long ? 140 : 120, y, frameDim, 2); line(c, W - 96, y, W - (long ? 140 : 120), y, frameDim, 2); }
  // hemisphere wireframe: range rings and meridians, turning one meridian step per bar
  const cx = W / 2, cy = 560, R = 420, ry = .5, BLUE = 'rgba(70,150,255,.55)', BLUE_D = 'rgba(70,150,255,.18)';
  for (let k = 1; k <= 4; k++) { c.beginPath(); c.ellipse(cx, cy, R * k / 4, R * k / 4 * ry, 0, 0, TAU); c.strokeStyle = k === 4 ? BLUE : BLUE_D; c.lineWidth = 2; c.stroke(); }
  const spin = s.bar / 12 + s.barPhase / 12;
  for (let m = 0; m < 12; m++) { const ang = (m / 12 + spin) * TAU; line(c, cx, cy, cx + Math.cos(ang) * R, cy + Math.sin(ang) * R * ry, BLUE_D, 1.5); }
  for (let k = 1; k <= 3; k++) { c.beginPath(); c.ellipse(cx, cy - k * 60, R * Math.cos(k * .35), R * Math.cos(k * .35) * ry, 0, Math.PI, TAU); c.strokeStyle = BLUE_D; c.stroke(); }
  // the sweep: one revolution per bar, with a fading wedge
  const sw = s.barPhase * TAU - Math.PI / 2;
  for (let k = 0; k < 18; k++) { const a0 = sw - k * .04; c.beginPath(); c.moveTo(cx, cy); c.ellipse(cx, cy, R, R * ry, 0, a0 - .04, a0); c.closePath(); c.fillStyle = rgba(80, 170, 255, .18 * (1 - k / 18)); c.fill(); }
  line(c, cx, cy, cx + Math.cos(sw) * R, cy + Math.sin(sw) * R * ry, 'rgba(140,210,255,.95)', 3);
  // contacts: kicks are hostile (red chevrons), snares friendly (green), closing in over two bars; the sweep re-paints them
  const span = 2 * bpb(s) * 60 / (au.bpm || 120);
  let hostile = 0, friendly = 0;
  for (const [kind, red] of [['kick', true], ['snare', false]] as const) for (const [t0, str] of recent(au, kind, t, span)) {
    const h = hash(t0 * 7.13 + (red ? 1 : 2)), ang = h * TAU, age = (t - t0) / span, r = R * (.92 - .55 * age) * (.55 + .45 * hash(t0 * 3.7));
    const x = cx + Math.cos(ang) * r, y = cy + Math.sin(ang) * r * ry;
    const since = ((sw - ang) % TAU + TAU) % TAU, painted = Math.exp(-since * 1.5), k = clamp((1 - age) * (.35 + .65 * painted) * (.6 + str));
    if (red) { hostile++; poly(c, [x, y - 16, x + 14, y + 10, x, y + 3, x - 14, y + 10], rgba(255, 60, 50, k)); }
    else { friendly++; c.beginPath(); c.arc(x, y, 9, 0, TAU); c.strokeStyle = rgba(80, 255, 140, k); c.lineWidth = 3; c.stroke(); }
  }
  // readouts
  text(c, 'CONTACTS', 150, 220, 26, frame, 'Plex-600'); text(c, pad(hostile, 2), 150, 270, 64, 'rgba(255,80,60,1)', 'Plex-700'); text(c, pad(friendly, 2), 260, 270, 64, 'rgba(80,255,140,1)', 'Plex-700');
  text(c, 'RANGE', 150, 360, 26, frame, 'Plex-600'); text(c, `${pad(400 - s.p * 380, 3)} KM`, 150, 405, 44, 'rgba(140,200,255,1)', 'Plex-500');
  text(c, 'BEARING', W - 150, 220, 26, frame, 'Plex-600', 'right'); text(c, pad(((sw + Math.PI / 2) / TAU * 360 + 360) % 360, 3), W - 150, 270, 64, 'rgba(140,200,255,1)', 'Plex-700', 'right');
  text(c, alert > .5 ? 'ALERT' : 'CONDITION 3', W - 150, 360, 34, alert > .5 ? rgba(255, 70, 60, .6 + .4 * Math.cos(s.beatPhase * TAU)) : frame, 'Plex-700', 'right');
}

// ---------------------------------------------------------------- dial: ring dial, a chevron per bar, the gate opens on the last
function glyph(c: C, id: number, x: number, y: number, r: number, color: string, width = 2) {
  c.save(); c.translate(x, y); c.strokeStyle = color; c.lineWidth = width; c.beginPath();
  const n = 2 + Math.floor(hash(id) * 3);
  for (let k = 0; k < n; k++) { const a0 = hash(id * 9 + k) * TAU, a1 = a0 + (.6 + hash(id * 5 + k)) * Math.PI; const r0 = r * (.3 + .6 * hash(id * 3 + k));
    if (hash(id * 11 + k) < .5) { c.moveTo(Math.cos(a0) * r0, Math.sin(a0) * r0); c.lineTo(Math.cos(a1) * r * .9, Math.sin(a1) * r * .9); }
    else { c.moveTo(Math.cos(a0) * r0, Math.sin(a0) * r0); c.arc(0, 0, r0, a0, a1); } }
  c.stroke(); c.restore();
}
function dial(c: C, s: CinemaState) {
  const { au } = s, beats = bpb(s), windowBars = Math.max(1, Math.round((s.end - s.start) * (au.bpm || 120) / 60 / beats));
  const locks = Math.min(7, Math.floor(clamp(s.bars / Math.max(1, windowBars - 1)) * 7 + 1e-6)); // 0..7 across all bars but the last
  const open = s.bars >= windowBars - 1 && windowBars > 1 ? clamp((s.bars - (windowBars - 1)) * 1.2) : 0;
  c.fillStyle = '#020409'; c.fillRect(0, 0, W, H);
  const cx = 820, cy = 560, R = 410, GLYPHS = 39;
  // the ring ratchets one glyph per beat; direction alternates with each lock
  const stepBeat = Math.floor(s.beat), sub = fract(s.beat), snap = sub < .35 ? ease(sub / .35) : 1, dir = locks % 2 ? -1 : 1;
  const rot = dir * (stepBeat + snap) / GLYPHS * TAU;
  c.beginPath(); c.arc(cx, cy, R + 40, 0, TAU); c.arc(cx, cy, R - 40, 0, TAU, true); c.fillStyle = '#0a1220'; c.fill('evenodd');
  for (const rr of [R + 40, R - 40, R + 52]) { c.beginPath(); c.arc(cx, cy, rr, 0, TAU); c.strokeStyle = 'rgba(80,170,255,.6)'; c.lineWidth = 2; c.stroke(); }
  for (let g = 0; g < GLYPHS; g++) { const ang = g / GLYPHS * TAU + rot - Math.PI / 2, top = Math.abs(((ang + Math.PI / 2) % TAU + TAU) % TAU) < TAU / GLYPHS / 2;
    glyph(c, g + 1, cx + Math.cos(ang) * R, cy + Math.sin(ang) * R, 22, top ? 'rgba(255,170,60,1)' : 'rgba(110,190,255,.75)', top ? 3 : 2); }
  // nine chevrons; the top one clamps down on each beat while dialing, locked ones glow red
  for (let k = 0; k < 9; k++) { const ang = -Math.PI / 2 + k / 9 * TAU, order = k === 0 ? 7 : k <= 6 ? k : 0, lit = order > 0 && order <= locks;
    const dip = k === 0 && locks < 7 ? 14 * Math.max(0, 1 - sub * 4) : 0, x = cx + Math.cos(ang) * (R + 62 - dip), y = cy + Math.sin(ang) * (R + 62 - dip);
    c.save(); c.translate(x, y); c.rotate(ang + Math.PI / 2);
    poly(c, [-34, -20, 34, -20, 12, 26, -12, 26], lit ? 'rgba(255,60,40,.95)' : 'rgba(90,30,26,.9)', 'rgba(255,120,90,.6)', 2); c.restore(); }
  // inside: crosshair, then the event horizon on the last bar (ripples from the spectrum)
  if (open > 0) {
    for (let k = 0; k < 24; k++) { const v = s.au.mel(s.t, Math.floor(k * s.au.MEL / 24)), r = (R - 50) * (k / 24) * open;
      c.beginPath(); c.arc(cx, cy, Math.max(1, r + Math.sin(s.t * 3 + k) * 6 * v), 0, TAU); c.strokeStyle = rgba(120, 200, 255, (.25 + .6 * v) * open); c.lineWidth = 6; c.stroke(); }
  } else { line(c, cx - R + 60, cy, cx + R - 60, cy, 'rgba(80,170,255,.25)', 1.5); line(c, cx, cy - R + 60, cx, cy + R - 60, 'rgba(80,170,255,.25)', 1.5); }
  // right panel: the address so far, one glyph slot per lock
  chamfer(c, 1400, 150, 420, 820, 22, 'rgba(80,170,255,.5)', 2, '#050b16');
  for (let k = 0; k < 7; k++) { const y = 210 + k * 108, lit = k < locks;
    text(c, String(k + 1), 1440, y + 30, 34, lit ? 'rgba(255,170,60,1)' : 'rgba(80,170,255,.35)', 'Plex-600');
    chamfer(c, 1500, y, 280, 64, 8, lit ? 'rgba(255,170,60,.9)' : 'rgba(80,170,255,.25)', 2);
    if (lit) glyph(c, 100 + k * 17, 1640, y + 32, 24, 'rgba(255,200,120,1)', 3); }
  text(c, open > 0 ? 'LOCK' : `CHEVRON ${locks} ENCODED`, 140, 120, 40, open > 0 ? rgba(255, 90, 60, .7 + .3 * Math.cos(s.beatPhase * TAU)) : 'rgba(110,190,255,.9)', 'Plex-700');
  for (let i = 0; i < 12; i++) text(c, pad(hash(Math.floor(s.beat) * 13 + i) * 99999, 5), 140, 190 + i * 30, 20, 'rgba(110,190,255,.45)', 'Plex-400');
  for (let i = 0; i < 64; i++) { const v = s.au.mel(s.t, Math.floor(i * s.au.MEL / 64)); c.fillStyle = rgba(110, 190, 255, .1 + .8 * v); c.fillRect(140 + (i % 16) * 22, 830 + Math.floor(i / 16) * 22, 14, 14); }
}

// ---------------------------------------------------------------- surveil: machine point of view
function surveil(c: C, s: CinemaState) {
  const { au, t } = s, zoom = ease(clamp((s.p - .5) * 2.2)), cols = 3, rows = 3, gw = W / cols, gh = H / rows, target = 4;
  c.fillStyle = '#000'; c.fillRect(0, 0, W, H);
  // in the second half the mosaic closes in on the subject's tile (zoom 0: identity; zoom 1: the tile centred, three times larger)
  const tx = (target % cols) * gw, ty = Math.floor(target / cols) * gh, sc = 1 + 2 * zoom;
  const ox = (tx + gw / 2) * zoom, oy = (ty + gh / 2) * zoom, X = (x: number) => (x - ox) * sc + W / 2 * zoom, Y = (y: number) => (y - oy) * sc + H / 2 * zoom;
  const beatLen = 60 / (au.bpm || 120);
  for (let i = 0; i < cols * rows; i++) {
    const x0 = (i % cols) * gw, y0 = Math.floor(i / cols) * gh, X0 = X(x0), Y0 = Y(y0), w = gw * sc, h = gh * sc;
    if (X0 > W || Y0 > H || X0 + w < 0 || Y0 + h < 0) continue;
    c.save(); c.beginPath(); c.rect(X0, Y0, w, h); c.clip();
    // a street seen from a high camera: sky, facades with lit windows, a road converging on a vanishing point
    const vx = X0 + w * (.35 + .3 * hash(i * 7)), vy = Y0 + h * .38;
    const g = c.createLinearGradient(0, Y0, 0, Y0 + h); g.addColorStop(0, rgba(26, 32, 38)); g.addColorStop(.38, rgba(40, 46, 50)); g.addColorStop(1, rgba(16, 18, 20)); c.fillStyle = g; c.fillRect(X0, Y0, w, h);
    for (const side of [-1, 1]) for (let b = 0; b < 5; b++) {
      const near = 1 - b / 5, bx = side < 0 ? X0 + w * .02 * b * 4 : X0 + w - w * .02 * b * 4 - w * .14 * near, bw = w * .14 * near, top = Y0 + h * (.05 + .25 * hash(i * 13 + b * 3 + side));
      c.fillStyle = rgba(18 + b * 3, 21 + b * 3, 24 + b * 3); c.fillRect(bx, top, bw, Y0 + h * .78 - top);
      for (let wy = top + 10 * sc; wy < Y0 + h * .72; wy += 16 * sc) for (let wx = bx + 6 * sc; wx < bx + bw - 8 * sc; wx += 14 * sc) {
        const lit = hash(i * 101 + b * 17 + Math.floor(wx) * .37 + Math.floor(wy) * .11) > .62 ? 1 : 0, flick = lit && hash(Math.floor(s.beat * 2) + wx) > .9 ? .5 : 1;
        if (lit) { c.fillStyle = rgba(255, 200, 120, .45 * flick); c.fillRect(wx, wy, 6 * sc, 8 * sc); } }
    }
    c.fillStyle = rgba(28, 30, 32); c.beginPath(); c.moveTo(vx - 4, vy); c.lineTo(vx + 4, vy); c.lineTo(X0 + w * .95, Y0 + h); c.lineTo(X0 + w * .05, Y0 + h); c.closePath(); c.fill();
    for (let d = 0; d < 6; d++) { const z = fract(d / 6 + s.beat / 6), z2 = z * z; // lane dashes rush toward the camera, one per beat
      const ya = vy + (Y0 + h - vy) * z2, yb = vy + (Y0 + h - vy) * Math.min(1, (z + .05) ** 2); line(c, vx + (X0 + w / 2 - vx) * z2, ya, vx + (X0 + w / 2 - vx) * Math.min(1, (z + .05) ** 2), yb, 'rgba(230,220,160,.55)', 2 + 4 * z2); }
    // cars cross the frame once per bar, headlights on
    const cz = fract(s.bar / 2 + hash(i * 3)), cx2 = X0 - 60 * sc + cz * (w + 120 * sc), cy2 = Y0 + h * .84;
    c.fillStyle = rgba(50, 54, 60); c.fillRect(cx2 - 30 * sc, cy2 - 12 * sc, 60 * sc, 18 * sc); c.fillStyle = 'rgba(255,250,220,.9)'; c.fillRect(cx2 + 28 * sc, cy2 - 8 * sc, 5 * sc, 5 * sc);
    // pedestrians: one stride per beat
    for (let p = 0; p < 4; p++) { const id = i * 10 + p, sp = (hash(id) - .5) * .12, px = X0 + fract(hash(id * 3) + s.beat * sp / 4) * w, py = Y0 + h * (.72 + .18 * hash(id * 5));
      const k = 1.6 * sc, stride = Math.sin(s.beat * Math.PI) * 7 * k / 1.6;
      c.strokeStyle = 'rgba(200,210,220,.85)'; c.lineWidth = 3 * k; c.lineCap = 'round';
      c.beginPath(); c.moveTo(px, py - 14 * k); c.lineTo(px - stride * .6, py); c.moveTo(px, py - 14 * k); c.lineTo(px + stride * .6, py); c.moveTo(px, py - 14 * k); c.lineTo(px, py - 30 * k); c.stroke();
      c.beginPath(); c.arc(px, py - 35 * k, 4 * k, 0, TAU); c.fillStyle = 'rgba(200,210,220,.9)'; c.fill(); c.lineCap = 'butt'; }
    for (let yy = Y0; yy < Y0 + h; yy += 4) { c.fillStyle = 'rgba(0,0,0,.16)'; c.fillRect(X0, yy, w, 1); }
    c.restore();
    c.strokeStyle = 'rgba(255,255,255,.5)'; c.lineWidth = 2; c.strokeRect(X0 + 1, Y0 + 1, w - 2, h - 2);
    const ts = 16 * Math.min(2, sc);
    text(c, `CAM ${pad(i + 1, 2)}  ${mmss(t)}.${pad(fract(t) * 100, 2)}`, X0 + 14, Y0 + 22, ts, 'rgba(255,255,255,.85)', 'Plex-500');
    if (s.beatPhase < .5) { c.beginPath(); c.arc(X0 + w - 40, Y0 + 22, 6 * Math.min(2, sc), 0, TAU); c.fillStyle = 'rgba(255,50,50,.9)'; c.fill(); }
    text(c, 'REC', X0 + w - 54, Y0 + 22, ts, 'rgba(255,255,255,.8)', 'Plex-600', 'right');
  }
  // tracking boxes: dashed corner brackets on onsets; white by default, red on strong kicks, yellow on the bar's first beat
  const span = 2 * beatLen;
  for (const kind of ['snare', 'kick', 'vonset'] as const) for (const [t0, str] of recent(au, kind, t, span)) {
    const i = zoom > .6 ? target : Math.floor(hash(t0 * 5.1) * cols * rows), p = Math.floor(hash(t0 * 2.3) * 4), id = i * 10 + p, sp = (hash(id) - .5) * .12;
    const x0 = (i % cols) * gw, y0 = Math.floor(i / cols) * gh, px = x0 + fract(hash(id * 3) + s.beat * sp / 4) * gw, py = y0 + gh * (.72 + .18 * hash(id * 5));
    const bx = X(px), by = Y(py - 26), half = 34 * sc * (1 + (1 - (t - t0) / span) * .3), k = clamp(1 - (t - t0) / span);
    const downbeat = Math.abs(au.barAt(t0) - Math.round(au.barAt(t0))) < .04;
    const col = kind === 'kick' && str > .6 ? [255, 60, 50] : downbeat ? [255, 220, 40] : [255, 255, 255];
    c.strokeStyle = rgba(col[0]!, col[1]!, col[2]!, k); c.lineWidth = 3; c.setLineDash([10, 8]);
    c.strokeRect(bx - half, by - half * 1.4, half * 2, half * 2.8); c.setLineDash([]);
    text(c, `ID ${pad(hash(id * 9.7) * 9999, 4)}`, bx + half + 8, by - half * 1.4 + 12, 18 * Math.min(2, sc), rgba(col[0]!, col[1]!, col[2]!, k), 'Plex-600');
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) { line(c, bx + sx * half, by + sy * half * 1.4, bx + sx * half - sx * 16, by + sy * half * 1.4, rgba(col[0]!, col[1]!, col[2]!, k), 4); line(c, bx + sx * half, by + sy * half * 1.4, bx + sx * half, by + sy * half * 1.4 - sy * 16, rgba(col[0]!, col[1]!, col[2]!, k), 4); }
  }
  // section changes glitch the feed for an 8th
  const g = s.sectionAge < beatLen / 2 ? 1 - s.sectionAge / (beatLen / 2) : 0;
  if (g > 0) tear(c, Math.floor(t * 30), 10, 120 * g);
  if (zoom > .6) { // threat assessment: one bar per band of the mix
    chamfer(c, W - 520, 80, 460, 360, 14, 'rgba(255,255,255,.7)', 2, 'rgba(0,0,0,.6)');
    text(c, 'THREAT ASSESSMENT', W - 490, 120, 26, 'rgba(255,255,255,.95)', 'Plex-700');
    ([['LOW', s.a.low], ['MID', s.a.mid], ['HIGH', s.a.high], ['VOICE', s.a.vocal], ['DRUMS', s.a.drums]] as const).forEach(([label, v], k) => {
      const y = 170 + k * 52; text(c, label, W - 490, y, 20, 'rgba(255,255,255,.7)', 'Plex-500');
      c.fillStyle = 'rgba(255,255,255,.12)'; c.fillRect(W - 380, y - 10, 290, 20); c.fillStyle = v > .7 ? 'rgba(255,60,50,.95)' : 'rgba(255,220,40,.9)'; c.fillRect(W - 380, y - 10, 290 * clamp(v), 20); }); }
  if (zoom > .6) { chamfer(c, 60, H - 170, 620, 110, 12, 'rgba(255,220,40,.9)', 3, 'rgba(0,0,0,.55)');
    text(c, 'SUBJECT ACQUIRED', 90, H - 135, 34, 'rgba(255,220,40,1)', 'Plex-700'); text(c, `TRACK ${pad(s.bar + 1, 4)} · ${pad(au.bpm, 3)} BPM`, 90, H - 92, 24, 'rgba(255,255,255,.85)', 'Plex-500'); }
}

// ---------------------------------------------------------------- spinner: worn teal and amber flight console
function spinner(c: C, s: CinemaState) {
  const { a, au, t } = s, ghost = clamp(a.high * 1.4 + (s.role === 'drop' ? .4 : 0)), TEAL = (k: number) => rgba(80, 220, 210, k), AMBER = (k: number) => rgba(255, 170, 60, k);
  c.fillStyle = '#031012'; c.fillRect(0, 0, W, H);
  // grainy scan field, rows drifting with the beat
  for (let y = 0; y < H; y += 6) { const v = hash(y * .37 + Math.floor(t * 12)) * .5 + .5 * au.mel(t, Math.floor(y / H * au.MEL)); c.fillStyle = TEAL(.02 + .06 * v); c.fillRect(0, y, W, 3); }
  // terrain grid between the rails: rows rush toward the viewer one per beat; ridge heights are the spectrum
  for (let r = 0; r < 18; r++) {
    const z = fract((r + fract(s.beat)) / 18), zz = z * z, y = 470 + 420 * zz, half = 120 + 520 * zz;
    c.beginPath();
    for (let j = 0; j <= 40; j++) { const u = j / 40, band = Math.floor(Math.abs(u - .5) * 2 * (au.MEL - 1)), hgt = au.mel(t - (1 - z) * .4, band) * 110 * zz;
      const x = W / 2 + (u - .5) * 2 * half; j ? c.lineTo(x, y - hgt) : c.moveTo(x, y - hgt); }
    c.strokeStyle = TEAL(.1 + .4 * zz); c.lineWidth = 1 + 1.5 * zz; c.stroke();
  }
  const draw = (dx: number, dy: number, k: number) => {
    // symmetric tick rails, scrolling one major tick per beat
    for (const side of [-1, 1]) { const x = W / 2 + side * 640 + dx;
      line(c, x, 140 + dy, x, H - 200 + dy, TEAL(.6 * k), 2);
      for (let i = -1; i < 26; i++) { const y = 140 + (i + fract(s.beat)) * 30 + dy; if (y < 140 + dy || y > H - 200 + dy) continue;
        const major = (i + Math.floor(s.beat)) % 4 === 0; line(c, x, y, x - side * (major ? 40 : 18), y, TEAL((major ? .8 : .45) * k), 2); } }
    // horizon bracket banks with the dominant pitch class; the top marker follows it too
    const ch = au.chroma(t); let pc = 0; for (let i = 1; i < 12; i++) if (ch[i]! > ch[pc]!) pc = i;
    const bank = (pc / 11 - .5) * .35 * (.5 + a.mid), cx = W / 2 + dx, cy = 520 + dy;
    c.save(); c.translate(cx, cy); c.rotate(bank);
    line(c, -420, 0, -120, 0, AMBER(.9 * k), 4); line(c, 120, 0, 420, 0, AMBER(.9 * k), 4); line(c, -120, 0, -120, 30, AMBER(.9 * k), 4); line(c, 120, 0, 120, 30, AMBER(.9 * k), 4);
    for (let i = -4; i <= 4; i++) if (i) line(c, -60, i * 70, 60, i * 70, TEAL(.35 * k), 2);
    c.restore();
    poly(c, [cx + (pc - 5.5) * 30 - 18, 120 + dy, cx + (pc - 5.5) * 30 + 18, 120 + dy, cx + (pc - 5.5) * 30, 150 + dy], AMBER(k));
    // four slot readouts with mode chips
    const slots: [string, string][] = [['TMP', pad(au.bpm, 3)], ['ALT', pad(1200 + s.bar * 40 + fract(s.beat) * 40, 4)], ['HDG', pad(pc * 30, 3)], ['PWR', pad(a.rms * 100, 3)]];
    slots.forEach(([label, value], i) => { const x = 260 + i * 370 + dx, y = H - 170 + dy;
      c.strokeStyle = TEAL(.7 * k); c.lineWidth = 2; c.strokeRect(x, y, 320, 100);
      text(c, label, x + 18, y + 30, 22, TEAL(.7 * k), 'Plex-600'); text(c, value, x + 300, y + 62, 54, TEAL(k), 'Plex-500', 'right');
      c.fillStyle = (Math.floor(s.beat) % 4) === i ? AMBER(k) : TEAL(.2 * k); c.fillRect(x + 18, y + 64, 28, 18); });
    // amber and red bar gauges: bass and drums
    [[a.bass, 1700], [a.drums, 1780]].forEach(([v, x]) => { const hgt = 520 * clamp(v! * 1.3);
      c.strokeStyle = AMBER(.5 * k); c.strokeRect(x! + dx, 180 + dy, 44, 520); c.fillStyle = v! > .75 ? rgba(255, 70, 50, .9 * k) : AMBER(.85 * k); c.fillRect(x! + 4 + dx, 700 - hgt + dy, 36, hgt); });
  };
  // ghosting: offset echoes that grow with high-band energy (old, rough-lived tech)
  if (ghost > .05) { draw(-14 * ghost, 3 * ghost, .25 * ghost); draw(22 * ghost, -2 * ghost, .18 * ghost); }
  draw(0, 0, 1);
  // a glitch band on snares
  if (a.snare > .2) tear(c, Math.floor(s.beat * 2), 4, 90 * a.snare);
}

export function paintCinema(c: C, id: CinemaPlate, s: CinemaState): void {
  if (id === 'scanner') scanner(c, s);
  else if (id === 'sweep') sweep(c, s);
  else if (id === 'dial') dial(c, s);
  else if (id === 'surveil') surveil(c, s);
  else spinner(c, s);
}
