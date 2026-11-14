// 05 SECTOR — "SECTOR MAP" (groove / breakdown). The area map the patrols work from. Left: a full-bleed map of stepped,
// pixel-edged regions in four inks (purple, dark green, blue, olive); the regions are thresholds of a field that the bass
// shifts, so the borders breathe with the low end. Two white horizontal and two white vertical lines box one cell; the
// box moves one cell per beat along a fixed route and arrives on the amber cell on the last bar; the snare snaps brackets
// onto it. An ink key on the map's edge meters low, mid, high and loudness in the four inks. Right: an electric-blue
// blueprint of the district that draws itself across the window (the hats churn its glyph cluster), and a two-screen
// handheld: an orange street map of the cells round the box, and a line compass that turns with the stereo balance.
// Payoff: POSITION FIXED.
import type * as THREE from 'three';
import { clamp, ease, hash } from '../../show/util.ts';
import { col, countOnsets, data, frame, head, jpn, lastOnset, led, lin } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const MX = 72, MY = 112, MW = 1332, MH = 874, NC = 9, NR = 6, CW = MW / NC, CH = MH / NR;
const cellName = (cx: number, cy: number) => `${String.fromCharCode(65 + cx)}${cy + 1}`;

export default class Sector extends DeskPlate {
  path: [number, number][] = [];
  plan: number[][] = [];
  info() { return { no: '05', name: 'Sector Map', jp: '区域図', tube: 'blue' as const, log: 'PATROLS REPORTING BY CELL  //  SURVEY OVERLAY CURRENT  //  HANDHELD LINKED  //  FIX CONVERGING  //  ' }; }
  override groundUniforms(): Record<string, THREE.IUniform> { return { uBass: { value: 0 } }; }
  override groundFrame(d: Draw, u: Record<string, THREE.IUniform>) { u.uBass!.value = d.au.env('bass', d.t); }
  override groundGlsl() {
    return /* glsl */ `
      uniform float uBass;
      vec3 plate(vec2 p) {
        vec2 q = (p - vec2(${MX}.0, ${MY}.0)) / vec2(${MW}.0, ${MH}.0);
        if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) return vec3(0.0);
        vec2 g = floor((p - vec2(${MX}.0, ${MY}.0)) / 12.0);
        float n = fbm(g * 0.021 + vec2(3.7, 1.3 + t * 0.004), 4) * 0.5 + 0.5 + (uBass - 0.35) * 0.16;
        vec3 ink = n < 0.4 ? vec3(0.085, 0.022, 0.23) : n < 0.52 ? vec3(0.018, 0.12, 0.05) : n < 0.64 ? vec3(0.03, 0.2, 0.42) : vec3(0.22, 0.3, 0.05);
        return ink * (0.9 + 0.35 * uThump);
      }`;
  }
  override setup() {
    // the box's route: from a start cell to the amber cell, one cell at a time (columns first, then rows)
    const tx = 6, ty = 2; let x = 1, y = 5; this.path = [[x, y]];
    while (x !== tx) { x += Math.sign(tx - x); this.path.push([x, y]); }
    while (y !== ty) { y += Math.sign(ty - y); this.path.push([x, y]); }
    // the blueprint: district outlines as closed loops in a unit square, fixed
    this.plan = [];
    for (let i = 0; i < 9; i++) {
      const x0 = .06 + .88 * hash(i, 1) * .8, y0 = .08 + .8 * hash(i, 2) * .8, w = .1 + .24 * hash(i, 3), h = .08 + .2 * hash(i, 4), n = hash(i, 5) < .5 ? w * .4 : 0;
      this.plan.push(n ? [x0, y0, x0 + w, y0, x0 + w, y0 + h * .5, x0 + w - n, y0 + h * .5, x0 + w - n, y0 + h, x0, y0 + h] : [x0, y0, x0 + w, y0, x0 + w, y0 + h, x0, y0 + h]);
    }
  }

  draw(d: Draw) {
    const { f, lb, c, au, t, th } = d, { start } = this.ctx;
    const hats = countOnsets(au, 'hat', start, t), sT = lastOnset(au, 'snare', t), sn = Math.exp(-(t - sT) * 5);
    // ------------------------------------------------ the box: one cell per beat, home on the last bar
    const P = this.path, L = P.length - 1, pos = d.last ? L : Math.min(L - 1, d.nb % Math.max(1, L)), pv = d.last ? L : (pos + L - 1) % L;
    const k = ease.outCubic(clamp(d.bph * 3)), A = P[d.last || pos === 0 ? pos : pv]!, B = P[pos]!;
    const bx = MX + (A[0] + (B[0] - A[0]) * k) * CW, by = MY + (A[1] + (B[1] - A[1]) * k) * CH, tgt = P[L]!;
    const w = lin('white', 1.2 + 1.2 * Math.exp(-d.bph * 5) * clamp(f.a.drums * 1.5));
    lb.seg2(MX, by, MX + MW, by, 1.6, w, .95); lb.seg2(MX, by + CH, MX + MW, by + CH, 1.6, w, .95);
    lb.seg2(bx, MY, bx, MY + MH, 1.6, w, .95); lb.seg2(bx + CW, MY, bx + CW, MY + MH, 1.6, w, .95);
    c.strokeStyle = col('amber', d.last ? (f.beatPhase < .5 ? 1 : .5) : .85); c.lineWidth = 3; c.strokeRect(MX + tgt[0] * CW + 5, MY + tgt[1] * CH + 5, CW - 10, CH - 10);
    data(c, cellName(tgt[0], tgt[1]), MX + tgt[0] * CW + 14, MY + tgt[1] * CH + 32, 20, { color: col('amber') });
    { const b = 16 + 16 * sn, x0 = bx - 6, y0 = by - 6, x1 = bx + CW + 6, y1 = by + CH + 6; c.strokeStyle = col('white', .5 + .5 * sn); c.lineWidth = 3; c.beginPath();
      c.moveTo(x0, y0 + b); c.lineTo(x0, y0); c.lineTo(x0 + b, y0); c.moveTo(x1 - b, y0); c.lineTo(x1, y0); c.lineTo(x1, y0 + b);
      c.moveTo(x1, y1 - b); c.lineTo(x1, y1); c.lineTo(x1 - b, y1); c.moveTo(x0 + b, y1); c.lineTo(x0, y1); c.lineTo(x0, y1 - b); c.stroke(); }
    for (let i = 0; i < NC; i++) data(c, String.fromCharCode(65 + i), MX + (i + .5) * CW, MY + 20, 13, { color: col('white', .75), align: 'center' });
    for (let j = 0; j < NR; j++) data(c, String(j + 1), MX + 10, MY + (j + .5) * CH + 5, 13, { color: col('white', .75) });
    // the ink key: four meters in the four inks
    const inks = ['rgba(120,70,230,', 'rgba(50,170,90,', 'rgba(70,150,235,', 'rgba(170,200,70,'], lv = [f.a.low, f.a.mid, f.a.high, clamp(f.a.rms * 1.3)];
    ['LOW', 'MID', 'HIGH', 'LOUD'].forEach((n, i) => {
      const y = MY + MH - 132 + i * 28;
      c.fillStyle = 'rgba(2,4,3,0.7)'; c.fillRect(MX + 24, y - 14, 300, 20);
      c.fillStyle = `${inks[i]}0.95)`; c.fillRect(MX + 84, y - 10, 230 * clamp(lv[i]!), 12);
      data(c, n, MX + 30, y, 13, { color: col('white', .9) });
    });
    if (d.last) { c.fillStyle = col('white', .95); c.fillRect(MX + MW - 400, MY + MH - 76, 372, 48); head(c, 'Position fixed', MX + MW - 214, MY + MH - 42, 26, { color: col('void'), align: 'center' }); }
    frame(c, MX, MY, MW, MH, { k: 'white', title: 'Sectors', jp: '区域' });

    // ------------------------------------------------ right: the blueprint (draws itself across the window)
    const BX = 1440, BY = 112, BW = 432, BH = 372, shown = this.hot && d.el < .5 ? 1 : clamp(.12 + d.prog);
    frame(c, BX, BY, BW, BH, { k: 'blue', title: 'Survey', jp: '測量図' });
    this.plan.forEach((loop, i) => {
      const n = loop.length >> 1, vis = clamp(shown * this.plan.length - i);
      if (vis <= 0) return;
      // an oblique view: shear the unit square
      const X = (u: number, v: number) => BX + 22 + (u * 1.02 + v * .16) * (BW - 70), Y = (u: number, v: number) => BY + 46 + (v * 1.12 + (1 - u) * .14) * (BH - 110);
      for (let j = 0; j < n; j++) {
        if (j / n > vis) break;
        const a = j, b = (j + 1) % n;
        lb.seg2(X(loop[a * 2]!, loop[a * 2 + 1]!), Y(loop[a * 2]!, loop[a * 2 + 1]!), X(loop[b * 2]!, loop[b * 2 + 1]!), Y(loop[b * 2]!, loop[b * 2 + 1]!), 1.5, lin('blue', 1.3 + .8 * th), .95);
      }
    });
    for (let i = 0; i < 7; i++) { c.fillStyle = col('green', .5 + .5 * hash(hats, i)); c.fillRect(BX + BW - 150 + i * 16, BY + 22 + 8 * hash(hats, i, 2), 10, 4 + 10 * hash(hats, i, 3)); }
    data(c, `DRAWN ${String(Math.round(shown * 100)).padStart(3, '0')} %`, BX + 20, BY + BH - 16, 13, { color: col('blue') });

    // ------------------------------------------------ right: the handheld (street map and compass)
    const HX = 1500, HY = 514, HW = 312, HH = 472;
    c.fillStyle = 'rgba(14,18,22,0.96)'; c.strokeStyle = col('slate'); c.lineWidth = 2; c.beginPath(); c.roundRect(HX, HY, HW, HH, 22); c.fill(); c.stroke();
    const sx = HX + 22, sy = HY + 22, sw = HW - 44, sh = 220;
    c.save(); c.beginPath(); c.rect(sx, sy, sw, sh); c.clip();
    c.fillStyle = col('amber', .85); c.fillRect(sx, sy, sw, sh);
    const cw = 92, ox = (bx - MX) / CW, oy = (by - MY) / CH; // the map scrolls with the box
    for (let i = -1; i <= 4; i++) for (let j = -1; j <= 3; j++) {
      const gx = Math.floor(ox) + i - 1, gy = Math.floor(oy) + j - 1, x = sx + sw / 2 + (gx - ox - .5) * cw + cw / 2, y = sy + sh / 2 + (gy - oy - .5) * cw + cw / 2;
      c.fillStyle = col('white', .95); c.fillRect(x - 4, y - 4, cw, 8); c.fillRect(x - 4, y - 4, 8, cw);
      if (hash(gx, gy, 6) < .38) { c.fillStyle = 'rgba(40,150,70,0.95)'; c.fillRect(x + 14, y + 14, cw * (.3 + .4 * hash(gx, gy, 7)), cw * (.3 + .4 * hash(gx, gy, 8))); }
      if (gx >= 0 && gx < NC && gy >= 0 && gy < NR) data(c, cellName(gx, gy), x + 10, y + cw - 12, 13, { color: col('void', .85) });
    }
    c.strokeStyle = col('void'); c.lineWidth = 2; c.strokeRect(sx + sw / 2 - cw / 2, sy + sh / 2 - cw / 2, cw, cw);
    c.restore();
    const cy0 = sy + sh + 16, chh = 150;
    c.fillStyle = 'rgba(8,16,48,0.96)'; c.fillRect(sx, cy0, sw, chh);
    const wv = au.waveAt(t), bal = clamp((Math.abs(wv[1]) - Math.abs(wv[0])) * 2 + .25 * Math.sin(t * .5), -1, 1), ccx = sx + sw / 2, ccy = cy0 + chh / 2;
    c.strokeStyle = col('ice', .9); c.lineWidth = 1.5; c.beginPath(); c.arc(ccx, ccy, 58, 0, Math.PI * 2); c.stroke();
    ['N', 'E', 'S', 'W'].forEach((n, i) => { const a = i * Math.PI / 2 - Math.PI / 2 + bal * .8; data(c, n, ccx + Math.cos(a) * 44, ccy + Math.sin(a) * 44 + 5, 14, { color: col('ice'), align: 'center' }); c.beginPath(); c.moveTo(ccx + Math.cos(a) * 58, ccy + Math.sin(a) * 58); c.lineTo(ccx + Math.cos(a) * 68, ccy + Math.sin(a) * 68); c.stroke(); });
    c.fillStyle = 'rgba(40,150,70,0.95)'; c.fillRect(ccx - 9, ccy - 14, 18, 28);
    data(c, cellName(B[0], B[1]), sx + 10, cy0 + 24, 20, { color: col('ice') });
    for (let i = 0; i < 5; i++) { c.fillStyle = col('slate', .9); c.fillRect(sx + i * 56, HY + HH - 46, 46, 22); }
    c.fillStyle = col('amber', f.beatPhase < .4 ? 1 : .25); c.beginPath(); c.arc(HX + HW - 34, HY + HH - 35, 8, 0, Math.PI * 2); c.fill();
    jpn(c, '通信機', HX + HW + 10, HY + 30, 14, { color: col('blue', .9) });
    data(c, 'STEPS', HX + HW + 10, HY + HH - 60, 11, { color: col('amber', .85), track: 2 });
    led(c, String(Math.min(99, Math.max(0, L - pos))).padStart(2, '0'), HX + HW + 10, HY + HH - 50, 34);
  }
}
