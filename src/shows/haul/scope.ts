// 03 SCOPE — "LONG-RANGE COMMS" (groove / break). The signal the ship woke for. Top left: a mel waterfall in chunky
// colour-block cells (newest row at the top, six seconds deep), the live spectrum traced over its top edge with peak
// holds. Bottom left: a four-lane scope with phosphor persistence (the waveform, the bass and high envelopes, the kicks).
// Right: the transmission decodes into a character grid (the track title and artist); undecoded cells churn on the hats,
// each vocal onset decodes a burst, and the grid completes on the window's last bar (SIGNAL LOCKED). The lock percentage
// and the dish (a 3D parabolic wireframe) track with it.
import type * as THREE from 'three';
import { showTrack } from '../../show/track-registry.ts';
import { SPECTRUM_GLSL, spectrumUniforms } from '../../show/spectrum.ts';
import { clamp, hash, TAU } from '../../show/util.ts';
import { blocks, col, data, dotText, frame, lin, rot, say, seg3, tag, voice, type P3 } from './kit.ts';
import { HaulPlate, type Draw } from './plate.ts';
import { countOnsets, lastOnset } from './util.ts';

const WX = 76, WY = 262, WW = 1000, WH = 334, HIST = 6;
const COLS = 12, ROWS = 8, GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%&*+=<>/?';

export default class Scope extends HaulPlate {
  msg = '';
  order: number[] = [];
  info() { return { no: '03', name: 'Long-Range Comms', sub: 'BAND 7  //  1420.40 MHZ  //  DEEP SPACE ARRAY  //  DECODE IN PROGRESS', log: 'CARRIER ACQUIRED  //  DOPPLER CORRECTED  //  FRAME SYNC OK  //  ERROR RATE FALLING  //  DISH SLEW NOMINAL  //  RECORDING TO CORE  //  ' }; }
  override groundUniforms(): Record<string, THREE.IUniform> { return { ...spectrumUniforms(this.ctx.spectrum) }; }
  override groundGlsl() {
    return /* glsl */ `
      ${SPECTRUM_GLSL}
      vec3 ramp(float v) {
        v = clamp(v, 0.0, 1.0);
        if (v < 0.25) return mix(H_VOID, H_BLUE * 0.55, v / 0.25);
        if (v < 0.5) return mix(H_BLUE * 0.55, H_TEAL * 0.9, (v - 0.25) / 0.25);
        if (v < 0.75) return mix(H_TEAL * 0.9, H_CYAN * 1.1, (v - 0.5) / 0.25);
        return mix(H_CYAN * 1.1, H_YELLOW * 1.4, (v - 0.75) / 0.25);
      }
      vec3 plate(vec2 p) {
        vec2 q = (p - vec2(${WX}.0, ${WY}.0)) / vec2(${WW}.0, ${WH}.0);
        if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) return vec3(0.0);
        float cx = floor(q.x * 64.0), cy = floor(q.y * 70.0);
        vec2 f = fract(vec2(q.x * 64.0, q.y * 70.0));
        float gap = step(0.08, f.x) * step(f.x, 0.92) * step(0.12, f.y);
        float v = melAt(t - cy / 70.0 * ${HIST}.0, cx);
        v = pow(v, 1.6);
        return ramp(v) * gap * (1.0 - 0.5 * q.y);
      }`;
  }
  override setup() {
    const p = { ...showTrack().params, ...this.ctx.params } as Record<string, string>;
    const title = (p.title || 'UNKNOWN SIGNAL').toUpperCase(), artist = (p.artist || 'ORIGIN UNRESOLVED').toUpperCase();
    const lines = [title, `// ${artist}`, p.album ? p.album.toUpperCase() : 'DEEP FIELD', 'RELAY TO HOME', 'BAND 7 CLEAR'];
    const cells: string[] = [];
    for (const l of lines) {
      let row = '';
      for (const w0 of l.split(/\s+/).filter(Boolean)) {
        const w = w0.slice(0, COLS);
        if (row && row.length + 1 + w.length > COLS) { cells.push(row.padEnd(COLS)); row = w; } else row = row ? `${row} ${w}` : w;
      }
      if (row) cells.push(row.padEnd(COLS));
    }
    this.msg = cells.slice(0, ROWS).join('').padEnd(COLS * ROWS);
    // decode order: a fixed shuffle, so cells resolve scattered across the grid
    this.order = Array.from({ length: COLS * ROWS }, (_, i) => i).sort((a, b) => hash(a, 3) - hash(b, 3));
  }

  draw(d: Draw) {
    const { f, lb, c, th } = d, au = this.ctx.audio, t = f.t, { start, end } = this.ctx;
    const on = d.on(2);
    // ------------------------------------------------ waterfall overlays: the live spectrum on its top edge, peak holds
    let px = 0, py = 0;
    for (let i = 0; i < 64; i++) {
      const v = Math.pow(au.mel(t, i), 1.6), x = WX + (i + .5) / 64 * WW, y = WY - 10 - v * 66;
      if (i) lb.seg2(px, py, x, y, 2.2, lin('ice', 1.4 + th), on);
      px = x; py = y;
      let pk = 0; for (let k = 1; k <= 6; k++) pk = Math.max(pk, au.mel(t - k * .12, i));
      const yp = WY - 10 - Math.pow(pk, 1.6) * 66;
      lb.seg2(x - 6, yp, x + 6, yp, 1.6, lin('yellow', 1.4), on * .8);
    }
    // ------------------------------------------------ the four-lane scope
    const lanes = [690, 756, 822, 888], LX = 210, LW = 866;
    for (const y of lanes) { lb.seg2(LX, y, LX + LW, y, 1, lin('dim', 1.2), on * .8); for (let k = 0; k <= 16; k++) lb.seg2(LX + LW * k / 16, y - 3, LX + LW * k / 16, y + 3, 1, lin('dim', 1.2), on * .6); }
    for (let ghost = 3; ghost >= 0; ghost--) {
      const tg = t - ghost / 60, a = on * (ghost ? .22 / ghost : 1), w = ghost ? 1.2 : 2;
      let qx = 0, qy = 0;
      for (let k = 0; k <= 300; k++) {
        const ts = tg - .05 + k / 300 * .05, v = au.waveAt(ts)[0], x = LX + k / 300 * LW, y = lanes[0]! - v * 30;
        if (k) lb.seg2(qx, qy, x, y, w, lin(ghost ? 'cyan' : 'ice', 1.3), a);
        qx = x; qy = y;
      }
    }
    const hist = (name: string, lane: number, k: 'cyan' | 'teal' | 'yellow') => {
      let qx = 0, qy = 0;
      for (let i = 0; i <= 200; i++) {
        const ts = t - 4 + i / 200 * 4, v = clamp(au.env(name, ts)), x = LX + i / 200 * LW, y = lanes[lane]! + 26 - v * 52;
        if (i) lb.seg2(qx, qy, x, y, 1.8, lin(k, 1.2 + (i > 190 ? 1 : 0)), on);
        qx = x; qy = y;
      }
    };
    hist('bass', 1, 'teal'); hist('high', 2, 'cyan');
    for (const [ot, s] of au.events('kick', t - 4, t)) { const x = LX + (ot - t + 4) / 4 * LW, fresh = Math.exp(-(t - ot) * 3); lb.seg2(x, lanes[3]! + 24, x, lanes[3]! + 24 - 48 * s, 2.4, lin(fresh > .5 ? 'yellow' : 'cyan', 1 + 2 * fresh), on); }

    // ------------------------------------------------ decode state
    const bars = Math.max(1, au.songBarAt(end) - au.songBarAt(start)), el = au.songBarAt(t) - au.songBarAt(start);
    const vocal = countOnsets(au, 'vocal', start, t), hats = countOnsets(au, 'hat', start, t);
    const base = clamp(el / Math.max(1, bars - 1)), frac = this.hot ? 1 : clamp(base * .85 + Math.min(.15, vocal * .01) + (el >= bars - 1 ? 1 : 0));
    const nDone = Math.floor(frac * COLS * ROWS), lock = frac;
    const vT = lastOnset(au, 'vocal', t, .3);

    // ------------------------------------------------ panels
    c.globalAlpha = on;
    frame(c, 56, 150, 1040, 470, { name: 'Waterfall  //  Mel 64', no: 'A' });
    data(c, '0.03', WX, WY + WH + 18, 11, { color: col('cyan', .7) });
    data(c, '2.0', WX + WW * .45, WY + WH + 18, 11, { color: col('cyan', .7), align: 'center' });
    data(c, '16.0 KHZ', WX + WW, WY + WH + 18, 11, { color: col('cyan', .7), align: 'right' });
    data(c, 'NOW', WX + WW + 8, WY + 8, 11, { color: col('yellow') });
    data(c, `-${HIST}S`, WX + WW + 8, WY + WH, 11, { color: col('cyan', .7) });
    frame(c, 56, 650, 1040, 300, { name: 'Scope  //  4 Lanes', no: 'B' });
    ['WAVE', 'BASS', 'HIGH', 'KICK'].forEach((n, i) => { tag(c, n, 84, lanes[i]! - 12, 11, (['cyan', 'teal', 'cyan', 'yellow'] as const)[i]!, { solid: .9 }); });
    // decode grid
    frame(c, 1136, 150, 728, 470, { name: 'Transmission', no: 'C' });
    const gx = 1166, gy = 196, cw = 56, chh = 52;
    const done = new Set(this.order.slice(0, nDone));
    for (let i = 0; i < COLS * ROWS; i++) {
      const cx = gx + (i % COLS) * cw, cy = gy + Math.floor(i / COLS) * chh, ok = done.has(i), ch = this.msg[i] ?? ' ';
      const rank = this.order.indexOf(i), fresh = ok && nDone - rank <= 3 && !this.hot && t - vT < .4;
      c.fillStyle = col(ok ? 'cyan' : 'blue', ok ? .07 : .1); c.fillRect(cx, cy, cw - 6, chh - 6);
      const g = ok ? ch : GLYPHS[Math.floor(hash(i, hats, 5) * GLYPHS.length)]!;
      if (ok && ch === ' ') continue;
      voice(c, g, cx + (cw - 6) / 2, cy + chh - 16, 44, { color: col(fresh ? 'yellow' : ok ? 'ice' : 'blue', ok ? 1 : .55), align: 'center' });
    }
    // lock + dish panel
    frame(c, 1136, 650, 728, 300, { name: 'Lock', no: 'D' });
    data(c, 'SIGNAL LOCK', 1164, 700, 13, { color: col('cyan', .75), track: 2 });
    dotText(c, `${String(Math.round(lock * 100)).padStart(3, '0')}%`, 1164, 712, 10, col(lock >= 1 ? 'yellow' : 'ice'), col('cyan', .06));
    data(c, 'SNR', 1164, 816, 13, { color: col('cyan', .75), track: 2 });
    blocks(c, 1220, 805, 300, 14, 20, clamp(.2 + .8 * lock * (.7 + .3 * f.a.rms)), { gap: 2 });
    data(c, 'BER', 1164, 846, 13, { color: col('cyan', .75), track: 2 });
    data(c, (Math.pow(10, -2 - 5 * lock)).toExponential(1).toUpperCase(), 1220, 846, 15, { color: col('ice'), track: 1 });
    if (lock >= 1) tag(c, 'Signal locked', 1164, 878, 16, 'yellow', { solid: .6 + .4 * Math.exp(-(t - au.songBarTime(Math.floor(au.songBarAt(t)))) * 3) });
    else data(c, `FRAMES ${String(vocal + hats).padStart(5, '0')}`, 1164, 900, 14, { color: col('cyan'), track: 2 });
    c.globalAlpha = 1;

    // ------------------------------------------------ the dish
    const cam = this.cam;
    cam.dist = 9; cam.focal = 430; cam.cx = 1710; cam.cy = 800; cam.near = .3; cam.fogNear = 20; cam.fogFar = 40;
    cam.yaw = .6 + .25 * Math.sin(t * .3) + .15 * clamp(au.env('bass', t)); cam.pitch = .35; cam.target = [0, .4, 0];
    const dishP = (r: number, a: number): P3 => rot([Math.cos(a) * r, r * r * .28, Math.sin(a) * r], 0, -.9);
    for (let ring = 1; ring <= 5; ring++) { const r = ring * .48; let prev = dishP(r, 0); for (let k = 1; k <= 36; k++) { const p = dishP(r, k / 36 * TAU); seg3(lb, cam, prev, p, ring === 5 ? 1.8 : 1, lin('cyan', 1.2 + th), on); prev = p; } }
    for (let k = 0; k < 12; k++) { const a = k / 12 * TAU; let prev = dishP(.1, a); for (let j = 1; j <= 5; j++) { const p = dishP(j * .48, a); seg3(lb, cam, prev, p, 1, lin('cyan', 1.1), on * .8); prev = p; } }
    const feed = rot([0, 1.6, 0], 0, -.9);
    for (let k = 0; k < 3; k++) seg3(lb, cam, dishP(2.4, k / 3 * TAU + .5), feed, 1, lin('cyan', 1), on * .8);
    seg3(lb, cam, [0, 0, 0], [0, -2.2, 0], 2, lin('cyan', 1), on);
    if (t - vT < .5) { const k = 1 - (t - vT) / .5; for (let j = 0; j < 4; j++) { const r = .3 + j * .5 + (1 - k) * 1.2; let prev = rot([r, 1.6 + j * .5, 0], 0, -.9); for (let s = 1; s <= 16; s++) { const a = s / 16 * TAU; const p = rot([Math.cos(a) * r, 1.6 + j * .5, Math.sin(a) * r], 0, -.9); seg3(lb, cam, prev, p, 1.2, lin('yellow', 2 * k), k); prev = p; } } }
    c.globalAlpha = on;
    say(c, 'Array 7', 1840, 930, 12, { color: col('cyan', .7), align: 'right' });
    c.globalAlpha = 1;
  }
}
