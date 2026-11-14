// 07 DOCK — "DOCKING" (groove / drop). Final approach to the ring station. The camera is the freighter's docking camera
// closing on the collar across the window (range falls from 38 m to contact); the station turns slowly. Within every bar
// the ship drifts off the axis and the docking burn snaps it back on the downbeat (a thruster puff, the target cross
// sliding back to centre), so the alignment breathes with the bars. The kick pulses the reticle boxes, the snare flashes
// the collar brackets. Error meters (X, Y, roll), range in dot-matrix and closure rate; on the last bar the errors read
// zero, the brackets close and HARD DOCK lights (the payoff).
import { clamp, ease, hash, TAU } from '../../show/util.ts';
import { col, data, dotText, frame, lin, say, seg3, tag } from './kit.ts';
import { station, type Model } from './models.ts';
import { HaulPlate, type Draw } from './plate.ts';
import { lastOnset } from './util.ts';

const ST: Model = station();
const GROUP_K = ['cyan', 'cyan', 'cyan', 'ice', 'teal'] as const;

export default class Dock extends HaulPlate {
  info() { return { no: '07', name: 'Docking', sub: 'KESTREL DEPOT  //  RING STATION  //  COLLAR 2  //  AUTOMATIC APPROACH', log: 'APPROACH CORRIDOR CLEAR  //  COLLAR 2 ASSIGNED  //  CLOSURE NOMINAL  //  RCS QUADS ARMED  //  LATCHES READY  //  ' }; }

  draw(d: Draw) {
    const { f, lb, c, th } = d, au = this.ctx.audio, t = f.t, { start, end } = this.ctx, cam = this.cam;
    const on = d.on(2);
    const b0 = au.songBarAt(start), bars = Math.max(1, au.songBarAt(end) - b0), bar = au.songBarAt(t), el = bar - b0;
    const q = this.hot ? clamp(.35 + el / bars * .65) : clamp(el / bars);
    const last = au.songBarAt(end) - bar <= 1;
    const range = last ? 1.2 + 1.2 * clamp(au.songBarAt(end) - bar) : 24 * Math.pow(1 - ease.inOutQuad(q), 1.3) + 2.4;
    // drift within the bar, snapped back on the downbeat
    const bi = Math.floor(bar), frac = bar - bi, k = (1 - q) * (last ? 0 : 1);
    const ex = (hash(bi, 1) - .5) * 2 * frac * .07 * k, ey = (hash(bi, 2) - .5) * 2 * frac * .05 * k, er = (hash(bi, 3) - .5) * 2 * frac * .25 * k;
    const spin = t * .05;
    cam.dist = range + 2.4; cam.focal = 1050; cam.cx = 960; cam.cy = 540; cam.near = .3; cam.fogNear = 30; cam.fogFar = 70;
    cam.yaw = ex; cam.pitch = ey; cam.roll = er; cam.target = [0, 0, 0];
    // the camera looks down -z from +z: rotate the model so its +z (the collar) faces the camera
    const xf = (p: [number, number, number]): [number, number, number] => { const a = spin, cs = Math.cos(a), sn = Math.sin(a); return [p[0] * cs - p[1] * sn, p[0] * sn + p[1] * cs, -p[2]]; };
    const sAge = t - lastOnset(au, 'snare', t, .4);
    for (let i = 0; i < ST.edges.length; i++) {
      const g = ST.group[i]!, [a, b] = ST.edges[i]!;
      const kk = g === 3 && sAge < .3 ? 'yellow' : GROUP_K[g]!;
      seg3(lb, cam, xf(a), xf(b), g === 3 ? 2.2 : g === 0 ? 1 : 1.3, lin(kk, (g === 3 ? 1.8 : 1.15) * (1 + .6 * th)), on * (g === 0 ? .75 : 1));
    }
    // collar strobes: four lights blinking on the beat, habitat windows along the ring flickering on the hats
    const strobe = Math.exp(-(f.beat - Math.floor(f.beat)) * 6);
    for (let j = 0; j < 4; j++) { const a = j / 4 * TAU + TAU / 8, p = xf([Math.cos(a) * 1.15, Math.sin(a) * 1.15, 2.4]); seg3(lb, cam, p, [p[0] + .05, p[1], p[2]], 6, lin('yellow', 3 * strobe), on * strobe); }
    for (let j = 0; j < 72; j++) { const a = j / 72 * TAU, p = xf([Math.cos(a) * 6.75, Math.sin(a) * 6.75, .25]), lit = hash(j, Math.floor(t * 2)) > .45; if (lit) seg3(lb, cam, p, xf([Math.cos(a + .02) * 6.75, Math.sin(a + .02) * 6.75, .25]), 3, lin('yellow', 1.2 + 1.5 * f.a.hat), on * .9); }
    // approach corridor: square guide frames every 4 m toward the collar
    for (let z = 4; z < Math.min(40, range + 2.4 - 1); z += 4) {
      const zz = -z, s = 1.4;
      const fr = [[-s, -s], [s, -s], [s, s], [-s, s]] as const;
      for (let j = 0; j < 4; j++) { const [x0, y0] = fr[j]!, [x1, y1] = fr[(j + 1) % 4]!; seg3(lb, cam, xf([x0, y0, zz]), xf([x1, y1, zz]), 1, lin('teal', 1.2), on * .6); }
    }
    // thruster puff on each downbeat correction
    const dAge = (bar - bi) * 240 / au.bpm * ((au.beatsPerBar || 4) / 4);
    const puff = dAge < .25 && !last ? 1 - dAge / .25 : 0;

    // ------------------------------------------------ overlay
    c.globalAlpha = on;
    frame(c, 56, 150, 1808, 800, { name: 'Docking Camera', no: 'A' });
    const P = cam.project(xf([0, 0, 2.4]));
    const kick = Math.exp(-(t - lastOnset(au, 'kick', t, .5)) * 7);
    c.strokeStyle = col('cyan', .75); c.lineWidth = 1.5;
    for (let i = 1; i <= 3; i++) { const s = i * 70 * (1 + .06 * kick); c.strokeRect(960 - s, 540 - s, s * 2, s * 2); }
    c.strokeStyle = col('ice'); c.lineWidth = 2;
    c.beginPath(); c.moveTo(900, 540); c.lineTo(1020, 540); c.moveTo(960, 480); c.lineTo(960, 600); c.stroke();
    if (P) {
      const close = last ? clamp(1 - (au.songBarAt(end) - bar)) : 0;
      c.strokeStyle = col(last ? 'yellow' : 'teal'); c.lineWidth = 2.5;
      c.beginPath(); c.moveTo(P[0] - 40, P[1]); c.lineTo(P[0] + 40, P[1]); c.moveTo(P[0], P[1] - 40); c.lineTo(P[0], P[1] + 40); c.stroke();
      const bw = 150 - 60 * close, L = 26;
      c.strokeStyle = col(sAge < .3 || last ? 'yellow' : 'cyan'); c.lineWidth = 3;
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) { c.beginPath(); c.moveTo(P[0] + sx * bw, P[1] + sy * bw - sy * L); c.lineTo(P[0] + sx * bw, P[1] + sy * bw); c.lineTo(P[0] + sx * bw - sx * L, P[1] + sy * bw); c.stroke(); }
      if (puff > 0) { c.strokeStyle = col('ice', puff); c.lineWidth = 2; for (let j = 0; j < 4; j++) { const a = j / 4 * TAU + .78, r0 = 228, r1 = 228 + 70 * (1 - puff) + 20; for (const o of [-.06, 0, .06]) { c.beginPath(); c.moveTo(960 + Math.cos(a + o) * r0, 540 + Math.sin(a + o) * r0); c.lineTo(960 + Math.cos(a + o) * r1, 540 + Math.sin(a + o) * r1); c.stroke(); } } data(c, 'RCS', 960 + 250, 540 - 250, 12, { color: col('ice', puff), track: 2 }); }
    }
    // error meters
    const meter = (y: number, label: string, v: number, unit: string) => {
      data(c, label, 96, y, 13, { color: col('cyan', .75), track: 2 });
      c.strokeStyle = col('cyan', .6); c.lineWidth = 1; c.strokeRect(96.5, y + 10.5, 300, 18);
      c.fillStyle = col('cyan', .5); c.fillRect(246, y + 8, 1.5, 22);
      const m = clamp(v, -1, 1), x = 246 + m * 148;
      c.fillStyle = col(Math.abs(m) > .6 ? 'yellow' : 'ice'); c.fillRect(Math.min(246, x), y + 13, Math.abs(x - 246) + 2, 12);
      data(c, `${(v * 10).toFixed(2)} ${unit}`, 410, y + 25, 14, { color: col('ice') });
    };
    meter(214, 'LATERAL X', ex / .07, 'M'); meter(274, 'LATERAL Y', ey / .05, 'M'); meter(334, 'ROLL', er / .25, 'DEG');
    data(c, 'RANGE', 1824, 214, 13, { color: col('cyan', .75), track: 2, align: 'right' });
    dotText(c, (Math.max(0, range - 1.2) * 1).toFixed(1).padStart(5, '0'), 1824, 226, 9, col('ice'), col('cyan', .06), { align: 'right' });
    data(c, 'M', 1830, 286, 14, { color: col('cyan') });
    const rate = last ? .1 : 38 * 1.4 * Math.pow(1 - q, .4) / Math.max(1, (end - start)) + .02;
    data(c, 'CLOSURE', 1824, 334, 13, { color: col('cyan', .75), track: 2, align: 'right' });
    say(c, `-${rate.toFixed(2)} M/S`, 1824, 366, 20, { color: col('ice'), align: 'right' });
    data(c, 'LATCHES', 96, 850, 13, { color: col('cyan', .75), track: 2 });
    for (let i = 0; i < 12; i++) { const lit = last ? i < 12 * clamp(1.2 - (au.songBarAt(end) - bar)) : i < Math.floor(q * 6); c.fillStyle = col(lit ? 'yellow' : 'cyan', lit ? .95 : .12); c.fillRect(96 + i * 30, 862, 24, 24); }
    if (last) tag(c, 'Hard dock', 960 - 110, 860, 26, 'yellow', { solid: Math.floor(f.beat * 2) % 2 ? 1 : .7 });
    else data(c, `CORRECTIONS ${String(Math.floor(el) + 1).padStart(3, '0')}`, 1824, 900, 15, { color: col('cyan'), track: 2, align: 'right' });
    c.globalAlpha = 1;
  }
}
