// 03 PLOT — "AIR PICTURE" (groove / drop). The air-defence plot over a fictional coast. Left: a slate map with thin
// green coastline over a dark grid; an amber sector panel slides and resizes on the bar; green triangle tracks with
// numeric tags and leader lines step once per beat (the picture only redraws when the kick comes round); the snare
// identifies one track (white brackets, an amber tag); pea vectors and the red limit line appear as the picture fills.
// Right: a one-hue blue range display (arcs that breathe on the bass, a bass-pitch tape, a loudness tape, two boxed
// readouts that are the bar and the beat) and the watch-station list (white, a check box per snare, a level per band).
// In a drop the field becomes the amber scanline scope: red track chains and a large green marker. Payoff: PICTURE CLEAR.
import type * as THREE from 'three';
import { clamp, ease, fbm1, hash, mod, TAU } from '../../show/util.ts';
import { boxed, col, data, frame, head, jpn, lastOnset, led, lin, poly2, ticks, tri } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const MX = 72, MY = 112, MW = 1230, MH = 874, NT = 7;
const STATIONS = ['12 CAPE', '23 RIDGE', '31 HARBOR', '36 ISLE', '44 STRAIT', '48 PLAIN', '52 DELTA', '57 REEF'];

export default class Plot extends DeskPlate {
  coast: number[][] = [];
  info() { return { no: '03', name: 'Air Picture', jp: '防空状況', tube: 'green' as const, log: 'PLOT UPDATING ON SWEEP  //  ALL STATIONS REPORTING  //  TRACKS CORRELATED  //  SECTOR WATCH ROTATING  //  NO UNKNOWNS HELD  //  ' }; }
  override groundUniforms(): Record<string, THREE.IUniform> { return { uScope: { value: 0 } }; }
  override groundFrame(d: Draw, u: Record<string, THREE.IUniform>) { u.uScope!.value = d.s.transit ? 1 : 0; }
  override groundGlsl() {
    return /* glsl */ `
      uniform float uScope;
      vec3 plate(vec2 p) {
        vec2 q = (p - vec2(${MX}.0, ${MY}.0)) / vec2(${MW}.0, ${MH}.0);
        vec3 c = vec3(0.0);
        if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0) {
          vec2 g = mod(p - vec2(${MX}.0, ${MY}.0), 82.0);
          float grid = 1.0 - pxLine(min(g.x, g.y), 0.6, 1.4);
          vec3 map = N_SLATE * 0.34 * (0.45 + 0.55 * grid);
          float sl = 0.62 + 0.38 * step(1.5, mod(p.y, 3.0));
          vec3 scope = vec3(0.30, 0.25, 0.03) * sl * (1.0 + 0.5 * uThump);
          c = mix(map, scope, uScope);
        }
        vec2 r = (p - vec2(1340.0, 112.0)) / vec2(532.0, 400.0);
        if (r.x > 0.0 && r.x < 1.0 && r.y > 0.0 && r.y < 1.0) c = N_BLUE * 0.035;
        return c;
      }`;
  }
  override setup() {
    // a fictional coast: one long shoreline and three islands, fixed
    const main: number[] = [];
    for (let y = MY - 10; y <= MY + MH + 10; y += 11) main.push(MX + 470 + 230 * fbm1(y * .0055, 4, 11) + 46 * fbm1(y * .03, 2, 5), y);
    this.coast = [main];
    for (let k = 0; k < 3; k++) {
      const cx = MX + 170 + k * 150 + 60 * hash(k, 1), cy = MY + 190 + k * 250, r = 46 + 40 * hash(k, 2), isle: number[] = [];
      for (let i = 0; i <= 30; i++) { const a = i / 30 * TAU, rr = r * (1 + .4 * fbm1(Math.cos(a) * 1.4 + k * 9, 3, 7 + k) + .25 * Math.sin(a * 2 + k)); isle.push(cx + Math.cos(a) * rr * 1.3, cy + Math.sin(a) * rr); }
      this.coast.push(isle);
    }
  }

  draw(d: Draw) {
    const { f, s, lb, c, au, t, th } = d, scope = s.transit;
    const sT = lastOnset(au, 'snare', t), fresh = Math.exp(-(t - sT) * 5), step = Math.exp(-d.bph * 5) * clamp(f.a.drums * 1.6);
    const idN = d.last ? NT : Math.min(NT - 1, Math.floor(d.prog * NT)), barN = Math.floor(au.songBarAt(t));
    // ------------------------------------------------ the map: coast, sweep, limit line
    if (!scope) {
      for (const line of this.coast) poly2(lb, line, 1.4, lin('green', .75 + .35 * th), .9);
      const ox = MX + 640, oy = MY + 470, a0 = d.barPh * TAU - Math.PI / 2;
      for (let j = 0; j < 5; j++) {
        const a = a0 - j * .035, cx = Math.cos(a), cy = Math.sin(a);
        const reach = Math.min(cx > 0 ? (MX + MW - ox) / cx : cx < 0 ? (MX - ox) / cx : 1e9, cy > 0 ? (MY + MH - oy) / cy : cy < 0 ? (MY - oy) / cy : 1e9);
        lb.seg2(ox, oy, ox + cx * reach, oy + cy * reach, j ? 1.2 : 2, lin('green', j ? .8 : 1.5), j ? .3 / j : .8);
      }
    }
    if (scope || d.prog > .55) { const k = scope ? 1 : clamp((d.prog - .55) * 6); lb.seg2(MX + 760, MY + 20, MX + 1000, MY + MH - 20, 2, lin('red', 1.3), .85 * k); }
    c.save(); c.beginPath(); c.rect(MX, MY, MW, MH); c.clip();
    // ------------------------------------------------ the amber sector panel (slides on the bar)
    const sect = (n: number) => [MX + 90 + hash(n, 1) * 640, MY + 70 + hash(n, 2) * 400, 230 + hash(n, 3) * 330, 170 + hash(n, 4) * 260];
    const A = sect(barN - 1), B = sect(barN), q = ease.outCubic(clamp(d.barPh * d.bpb));
    const sx = A[0]! + (B[0]! - A[0]!) * q, sy = A[1]! + (B[1]! - A[1]!) * q, sw = A[2]! + (B[2]! - A[2]!) * q, sh = A[3]! + (B[3]! - A[3]!) * q;
    if (!scope) {
      c.fillStyle = col('amber', .12 + .06 * th); c.fillRect(sx, sy, sw, sh);
      c.strokeStyle = col('amber', .9); c.lineWidth = 1.5; c.strokeRect(sx + .75, sy + .75, sw - 1.5, sh - 1.5);
      data(c, `SECTOR ${String.fromCharCode(65 + (barN % 6))}`, sx + 10, sy + 22, 14, { color: col('amber') });
      data(c, `${String(Math.floor(t / 60)).padStart(2, '0')} ${String(Math.floor(t) % 60).padStart(2, '0')}`, sx + sw - 10, sy + 22, 14, { color: col('amber'), align: 'right' });
    }
    // ------------------------------------------------ tracks: one step per beat
    for (let i = 0; i < NT; i++) {
      const ang = hash(i, 3) * TAU, sp = 9 + 13 * hash(i, 4), dx = Math.cos(ang) * sp, dy = Math.sin(ang) * sp;
      const at = (n: number): [number, number] => [MX + 40 + mod(hash(i, 1) * 1150 + dx * n, MW - 80), MY + 40 + mod(hash(i, 2) * 790 + dy * n, MH - 80)];
      const [x, y] = at(d.nb), id = i < idN, justId = id && i === idN - 1 ? fresh : 0, k = scope ? 'red' : 'green';
      for (let j = 1; j <= (scope ? 6 : 3); j++) {
        const [px, py] = at(d.nb - j); if (Math.hypot(px - x, py - y) > sp * j + 2) break;
        if (scope) tri(c, px, py, 9, ang, col('red', .9 - j * .12)); else { c.fillStyle = col('green', .6 - j * .15); c.fillRect(px - 2, py - 2, 4, 4); }
      }
      tri(c, x, y, scope ? 14 : 11 + 4 * step, ang, col(k, .35 + .5 * step), col(step > .5 ? 'white' : k));
      if (d.prog > .3 || scope) { c.strokeStyle = col(scope ? 'green' : 'pea', .8); c.lineWidth = 1.5; c.setLineDash(scope ? [10, 5] : [5, 5]); c.beginPath(); c.moveTo(x, y); c.lineTo(x + dx * 3.2, y + dy * 3.2); c.stroke(); c.setLineDash([]); }
      c.strokeStyle = col(id ? 'amber' : k, .8); c.lineWidth = 1; c.beginPath(); c.moveTo(x + 8, y - 8); c.lineTo(x + 28, y - 24); c.lineTo(x + 36, y - 24); c.stroke();
      data(c, `${String(i + 2).padStart(2, '0')}-${String(1000 + Math.floor(hash(i, 9) * 8999))}`, x + 40, y - 19, 14, { color: col(id ? 'amber' : k) });
      if (id) {
        const b = 22 + 14 * justId; c.strokeStyle = col('white', .6 + .4 * justId); c.lineWidth = 2; c.beginPath();
        for (const [ux, uy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) { c.moveTo(x + ux * b, y + uy * (b - 8)); c.lineTo(x + ux * b, y + uy * b); c.lineTo(x + ux * (b - 8), y + uy * b); }
        c.stroke();
      }
    }
    if (scope) {
      tri(c, MX + MW - 250, MY + 150, 70 + 14 * th, -Math.PI / 2, col('green', .9));
      for (let j = 0; j < 6; j++) { c.fillStyle = col('green', .8); c.fillRect(MX + MW - 430 + j * 30, MY + 330 + j * 46, 190, 10); }
      head(c, `${String(barN % 100).padStart(2, '0')}-${String(d.nb).padStart(4, '0')}`, MX + 90, MY + 96, 64, { color: col('red') });
    }
    if (d.last && !scope) { c.fillStyle = col('green', .92); c.fillRect(MX + 28, MY + MH - 76, 372, 48); head(c, 'Picture clear', MX + 214, MY + MH - 42, 26, { color: col('void'), align: 'center' }); }
    data(c, `TRACKS ${NT}   IDENT ${idN}`, MX + MW - 24, MY + MH - 22, 16, { color: col(scope ? 'red' : 'green'), align: 'right' });
    c.restore();
    frame(c, MX, MY, MW, MH, { k: scope ? 'amber' : 'green', title: scope ? 'Scope' : 'Plot', jp: scope ? '追尾' : '状況図' });

    // ------------------------------------------------ the range display (one hue)
    const RX = 1340, RY = 112, RW = 532, RH = 400;
    c.save(); c.beginPath(); c.rect(RX, RY, RW, RH); c.clip();
    c.strokeStyle = col('blue', .8); c.lineWidth = 1.2;
    for (let k = 1; k <= 6; k++) { c.beginPath(); c.arc(RX + 40, RY + RH + 30, k * 88 * (1 + .03 * f.a.bass), -Math.PI / 2, 0); c.stroke(); }
    c.beginPath(); c.moveTo(RX + 40, RY + RH + 30); c.lineTo(RX + RW, RY + 40); c.stroke();
    c.strokeRect(RX + 196, RY + 96, 170, 170);
    c.lineWidth = 2; c.beginPath(); c.moveTo(RX + 246, RY + 210); c.lineTo(RX + 281, RY + 150); c.lineTo(RX + 316, RY + 210); c.moveTo(RX + 281, RY + 150); c.lineTo(RX + 281, RY + 232); c.stroke();
    // the bass-pitch tape (left) and the loudness tape (right)
    const midi = au.bassMidi(t) || 36, fr = midi - Math.floor(midi);
    for (let k = -6; k <= 6; k++) {
      const y = RY + 190 - (k - fr) * 22, n = Math.floor(midi) + k;
      c.fillStyle = col('blue', .9); c.fillRect(RX + 84, y, n % 5 === 0 ? 20 : 10, 1.5);
      if (n % 5 === 0) data(c, String(n), RX + 78, y + 5, 13, { color: col('blue'), align: 'right' });
    }
    tri(c, RX + 118, RY + 190, 10, Math.PI, col('blue'));
    ticks(c, RX + RW - 50, RY + 60, 260, 20, { vertical: true, k: 'blue', side: -1, major: 5 });
    tri(c, RX + RW - 40, RY + 320 - 260 * clamp(f.a.rms * 1.3), 10, Math.PI, col('blue'));
    c.restore();
    frame(c, RX, RY, RW, RH, { k: 'blue', title: 'Range', jp: '測距' });
    boxed(c, String(barN % 1000).padStart(3, '0'), RX + 196, RY + 330, 22); data(c, 'BAR', RX + 200, RY + 384, 11, { color: col('blue', .8), track: 2 });
    boxed(c, String(d.bib + 1).padStart(3, '0'), RX + 296, RY + 330, 22); data(c, 'BEAT', RX + 300, RY + 384, 11, { color: col('blue', .8), track: 2 });

    // ------------------------------------------------ the watch stations
    frame(c, 1340, 540, 532, 446, { k: 'white', title: 'Watch stations', jp: '監視所' });
    const nChk = d.last ? 8 : Math.min(7, Math.floor(d.prog * 8));
    STATIONS.forEach((name, i) => {
      const y = 596 + i * 44, ok = i < nChk, hotRow = ok && i === nChk - 1 ? fresh : 0, v = Math.pow(au.mel(t, 4 + i * 7), 1.3);
      c.strokeStyle = col('white', .9); c.lineWidth = 1.5; c.strokeRect(1366.75, y - 15.25, 15.5, 15.5);
      if (ok) { c.fillStyle = col(hotRow > .4 ? 'amber' : 'white'); c.fillRect(1370, y - 12, 9, 9); }
      data(c, name, 1398, y, 19, { color: col('white', ok ? 1 : .6) });
      c.fillStyle = col('white', .14); c.fillRect(1620, y - 12, 226, 8); c.fillStyle = col('white', .85); c.fillRect(1620, y - 12, 226 * v, 8);
    });
    data(c, 'REPORTING', 1366, 964, 12, { color: col('white', .7), track: 2 });
    led(c, `${nChk}`, 1470, 944, 24, 'amber'); data(c, '/ 8', 1492, 964, 14, { color: col('white', .7) });
  }
}
