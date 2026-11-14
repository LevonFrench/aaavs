// 02 TRACE — "PURSUIT TRACE" (groove / drop). The desk follows a unit through the city. Centre: a green city in steep
// perspective. The road runs away from the camera in a yellower green; the blocks either side are brighter, and each
// row's heights are the spectrum of the beat on which that row came over the horizon, so the street is the song's recent
// past. The city advances one row per beat (two in a drop). A pea-green route runs ahead of the white unit marker to an
// amber gate that closes in across the window; the snare snaps brackets onto the gate. Left: the trace box (speed from
// the tempo, range to the gate, a countdown in bars and beats that lands on 00:00 and holds). Right: the mode list, the
// street profile (live spectrum with peak holds) and the route strip. In a drop the buildings are stripped to footprints
// on black and the speed doubles. Payoff: IN SIGHT on the last beat.
import { clamp, ease, TAU } from '../../show/util.ts';
import { col, data, frame, head, jpn, lastOnset, led, lin, seg3, ticks, tri, type P3 } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const ROWS = 22, CELL = 1.7, COLS = [-5, -4, -3, -2, 2, 3, 4, 5];

export default class Trace extends DeskPlate {
  info() { return { no: '02', name: 'Pursuit Trace', jp: '追尾', tube: 'green' as const, log: 'UNIT 12 ON ROUTE  //  GATE AHEAD  //  TRAFFIC CONTROL HOLDING GREEN  //  AIR UNIT OVERHEAD  //  KEEP THE LINE OPEN  //  ' }; }
  override groundGlsl() {
    return /* glsl */ `
      vec3 plate(vec2 p) {
        float h = exp(-abs(p.y - 170.0) / 110.0) * smoothstep(1500.0, 300.0, abs(p.x - 900.0));
        return N_GREEN * h * (0.05 + 0.04 * uThump);
      }`;
  }

  draw(d: Draw) {
    const { f, s, lb, c, au, t, th } = d, cam = this.cam, { start } = this.ctx, hunt = s.transit;
    const speed = hunt ? 2 : 1, b0 = Math.floor(au.beatAt(start) + 1e-3);
    const travel = (d.nb + ease.outCubic(clamp(d.bph * 2.2))) * speed; // rows travelled: a step on every beat
    cam.cx = 900; cam.cy = 372; cam.dist = 12; cam.focal = 900; cam.near = .4; cam.fogNear = 8; cam.fogFar = 46; cam.target = [0, 0, 9];
    cam.pitch = .5; cam.yaw = .05 * Math.sin(t * .4) + .03 * (f.a.bass - .4); cam.roll = 0;
    const zOf = (r: number) => (r - travel) * CELL;
    const r0 = Math.floor(travel) - 1;
    // ------------------------------------------------ the road and the cross streets (yellower green)
    for (const x of [-1.15, 1.15]) seg3(lb, cam, [x, 0, -3], [x, 0, ROWS * CELL], 1.6, lin('pea', 1.1 + .5 * th), .9);
    for (let r = r0; r < r0 + ROWS + 2; r++) {
      const z = zOf(r);
      seg3(lb, cam, [-9.6, 0, z], [-1.15, 0, z], 1, lin('pea', .8), .5); seg3(lb, cam, [1.15, 0, z], [9.6, 0, z], 1, lin('pea', .8), .5);
      if (r % 2 === 0) seg3(lb, cam, [0, 0, z + .25], [0, 0, z + CELL - .25], 1.2, lin('pea', 1), .7);
      // ---- the blocks: heights from the beat on which the row came over the horizon
      const tr = au.timeOfBeat(b0 + (r - ROWS) / speed);
      for (let k = 0; k < COLS.length; k++) {
        const cx = COLS[k]! * 1.75 + (COLS[k]! < 0 ? .45 : -.45), band = Math.abs(COLS[k]!) < 3 ? 4 + k * 3 : 20 + k * 5;
        const h = hunt ? 0 : .25 + 3.1 * Math.pow(au.mel(tr, band), 1.5), w = .68, z0 = z + .2, z1 = z + CELL - .2;
        const rgb = lin('green', hunt ? .7 : .95 + .5 * th), a = hunt ? .45 : .85;
        const q: P3[] = [[cx - w, h, z0], [cx + w, h, z0], [cx + w, h, z1], [cx - w, h, z1]];
        for (let i = 0; i < 4; i++) { seg3(lb, cam, q[i]!, q[(i + 1) % 4]!, 1.3, rgb, a); if (h > 0) seg3(lb, cam, [q[i]![0], 0, q[i]![2]], q[i]!, 1, rgb, a * .7); }
      }
    }
    // ------------------------------------------------ the route, the unit, the gate
    const gateZ = 2.5 + 30 * (1 - (d.zero ? 1 : d.prog * .97)), uz = 2.5;
    seg3(lb, cam, [0, .02, uz], [0, .02, gateZ], 3, lin('pea', 1.6), .95);
    const gA: P3 = [-1.15, 0, gateZ], gB: P3 = [1.15, 0, gateZ], gh = 1.9;
    seg3(lb, cam, gA, [gA[0], gh, gateZ], 2.4, lin('amber', 1.5), 1); seg3(lb, cam, gB, [gB[0], gh, gateZ], 2.4, lin('amber', 1.5), 1);
    seg3(lb, cam, [gA[0], gh, gateZ], [gB[0], gh, gateZ], 2.4, lin('amber', 1.5), 1);
    const up = cam.project([0, .05, uz]), gp = cam.project([0, gh + .5, gateZ]), gc = cam.project([0, gh / 2, gateZ]);
    if (up) tri(c, up[0], up[1], 26 + 6 * th, -Math.PI / 2, col('white'), col('white'));
    const gateNo = 13 + Math.floor(au.songBarAt(start)) % 60;
    if (gp) { head(c, `Gate ${gateNo}`, gp[0], gp[1] - 6, 22, { color: col('amber'), align: 'center' }); }
    if (gc) {
      const sT = lastOnset(au, 'snare', t), sn = Math.exp(-(t - sT) * 5), b = (60 + 420 / Math.max(3, gateZ)) * (1 + .5 * sn);
      c.strokeStyle = col('white', .55 + .45 * sn); c.lineWidth = 2.5; c.beginPath();
      for (const [ux, uy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) { c.moveTo(gc[0] + ux * b, gc[1] + uy * (b * .7 - 14)); c.lineTo(gc[0] + ux * b, gc[1] + uy * b * .7); c.lineTo(gc[0] + ux * (b - 14), gc[1] + uy * b * .7); }
      c.stroke();
    }
    // ------------------------------------------------ left: the trace box
    c.fillStyle = col('void', .86); c.fillRect(72, 706, 440, 280); c.fillStyle = col('green', .13); c.fillRect(72, 706, 440, 280);
    frame(c, 72, 706, 440, 280, { title: hunt ? 'Pursuit' : 'Trace', jp: hunt ? '追尾' : '追尾' });
    const kmh = Math.round(au.bpm * speed * (.92 + .08 * f.a.rms)), rng = Math.max(0, (gateZ - uz) * .08);
    data(c, 'SPEED', 96, 752, 14, { color: col('green', .8), track: 2 }); data(c, `${kmh} KM/H`, 488, 752, 24, { color: col('green'), align: 'right' });
    data(c, 'RANGE', 96, 790, 14, { color: col('green', .8), track: 2 }); data(c, `${rng.toFixed(2)} KM`, 488, 790, 24, { color: col('green'), align: 'right' });
    const nLeft = d.zero ? 0 : Math.ceil(d.beatsLeft - 1 - 1e-6);
    data(c, 'TO GATE   BARS : BEATS', 96, 826, 13, { color: col('amber', .85), track: 2 });
    led(c, `${String(Math.min(99, Math.floor(nLeft / d.bpb))).padStart(2, '0')}:${String(nLeft % d.bpb).padStart(2, '0')}`, 96, 840, 70, d.zero ? 'white' : 'amber');
    if (d.zero) { c.fillStyle = col('white', .95); c.fillRect(300, 850, 190, 50); head(c, 'In sight', 395, 885, 26, { color: col('void'), align: 'center' }); }
    else if (d.last && f.beatPhase < .55) head(c, 'Closing', 320, 886, 26, { color: col('amber') });
    ticks(c, 96, 944, 392, Math.max(4, Math.round(d.bars) * d.bpb), { major: d.bpb });
    c.fillStyle = col('white'); c.fillRect(96 + 392 * clamp(d.el / d.bars) - 1.5, 932, 3, 24);
    // ------------------------------------------------ right: mode, street profile, route strip
    frame(c, 1500, 122, 372, 214, { title: 'Mode', jp: 'モード', back: .86 });
    const modes = ['Trace', 'Navigate', 'Auto', 'Pursuit'], sel = hunt ? 3 : 0;
    modes.forEach((m, i) => {
      const y = 170 + i * 38;
      if (i === sel) { c.fillStyle = col('green', .3 + .2 * th); c.fillRect(1520, y - 24, 332, 32); c.strokeStyle = col('green'); c.lineWidth = 1.5; c.strokeRect(1520.75, y - 23.25, 330.5, 30.5); }
      head(c, m, 1536, y, 20, { color: col(i === sel ? 'white' : 'green', i === sel ? 1 : .6), weight: 600 });
    });
    frame(c, 1500, 366, 372, 300, { title: 'Street profile', jp: '路上', back: .86 });
    for (let i = 0; i < 28; i++) {
      const v = Math.pow(au.mel(t, 2 + i * 2.2), 1.4), x = 1522 + i * 11.8; let pk = 0;
      for (let k = 1; k <= 6; k++) pk = Math.max(pk, au.mel(t - k * .1, 2 + i * 2.2));
      c.strokeStyle = col('green', .5 + .5 * v); c.lineWidth = 1.5; c.strokeRect(x + .75, 640 - 220 * v, 8, 220 * v);
      c.fillStyle = col('pea'); c.fillRect(x, 640 - 220 * Math.pow(pk, 1.4) - 3, 9, 2);
    }
    frame(c, 1500, 696, 372, 290, { title: 'Route', jp: '経路', back: .86 });
    // a top-down strip of the route: turns are fixed, the marker is the window's progress
    const pts: [number, number][] = [[1530, 950], [1530, 880], [1620, 880], [1620, 800], [1740, 800], [1740, 740], [1830, 740]];
    let total = 0; for (let i = 1; i < pts.length; i++) total += Math.abs(pts[i]![0] - pts[i - 1]![0]) + Math.abs(pts[i]![1] - pts[i - 1]![1]);
    let go = total * clamp(d.zero ? 1 : d.prog * .97), mx = pts[0]![0], my = pts[0]![1];
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1]!, [bx, by] = pts[i]!, L = Math.abs(bx - ax) + Math.abs(by - ay), k = clamp(go / L);
      lb.seg2(ax, ay, bx, by, 1.4, lin('dim', 1.6), .9);
      if (go > 0) { mx = ax + (bx - ax) * k; my = ay + (by - ay) * k; lb.seg2(ax, ay, mx, my, 2.6, lin('pea', 1.5), 1); }
      go -= L;
    }
    tri(c, mx, my, 12, -Math.PI / 2, col('white')); tri(c, 1830, 740, 12, 0, null, col('amber'));
    data(c, `GATE ${gateNo}`, 1846, 728, 13, { color: col('amber'), align: 'right' });
    data(c, `GRID ${String.fromCharCode(65 + gateNo % 8)}-${String(d.nb % 100).padStart(2, '0')}   HDG ${String(Math.round(47 + 20 * Math.sin(t * .4))).padStart(3, '0')}`, 1522, 974, 13, { color: col('green', .8) });
    void TAU;
  }
}
