// 01 SCAN — "FULL SCAN" (intro). The desk checks its own line before the shift. Centre: a green wireframe solid of
// revolution on black, tilted; its profile is the mel spectrum, so the object being scanned is the sound. A triple-line slab
// frame sweeps it front to back once per bar (the kick steps it one beat at a time) and leaves a dim trail: rings the slab
// has passed burn bright, rings ahead keep the last pass. Left: a legend that stays still and eight line checks (the snare
// checks one). Right: the carrier device (bars that wobble on the bass, the left and right waveforms), three radial
// pressure dials whose pea-green bars bounce on the snare, and the sweep counter. Lower centre: a number block that churns
// on the hats. Payoff: 100 % and SCAN COMPLETE on the last bar.
import { clamp, ease, hash, TAU } from '../../show/util.ts';
import { col, countOnsets, data, frame, head, jpn, lastOnset, led, lin, seg3, ticks, wave, type P3 } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const RINGS = 44, SEGS = 24, ZL = 2.5;

export default class Scan extends DeskPlate {
  info() { return { no: '01', name: 'Full Scan', jp: '全域走査', tube: 'green' as const, log: 'LINE CHECK BEFORE SHIFT  //  CARRIER STEADY  //  NO FOREIGN SIGNAL ON TRUNK  //  SWEEP LOCKED TO BAR CLOCK  //  DESK 7 ON WATCH  //  ' }; }
  override groundGlsl() {
    return /* glsl */ `
      vec3 plate(vec2 p) {
        float g = exp(-length((p - vec2(800.0, 560.0)) / vec2(520.0, 360.0)) * 2.2);
        return N_GREEN * g * (0.035 + 0.03 * uThump);
      }`;
  }

  draw(d: Draw) {
    const { f, lb, c, au, t, th } = d, cam = this.cam, { start } = this.ctx;
    cam.cx = 800; cam.cy = 556; cam.dist = 8.2; cam.focal = 1020; cam.near = .3; cam.fogNear = 6.5; cam.fogFar = 15; cam.target = [0, 0, 0];
    cam.yaw = .72 + .1 * Math.sin(t * .23); cam.pitch = .24;
    // ------------------------------------------------ the scanned solid: 44 rings, radius from the spectrum
    const zs = -ZL + 2 * ZL * (d.bib + ease.outCubic(clamp(d.bph * 2.6))) / d.bpb;
    const rad: number[] = [];
    for (let k = 0; k < RINGS; k++) {
      const u = k / (RINGS - 1), b = u * 63;
      const v = Math.pow((au.mel(t, b) + au.mel(t - .07, b) + au.mel(t - .14, b)) / 3, 1.3);
      rad.push((.5 + 1.75 * v) * (.32 + .68 * Math.pow(Math.sin(Math.PI * u), .6)) * (1 + .05 * f.a.bass));
    }
    const P = (k: number, a: number): P3 => [rad[k]! * Math.cos(a), rad[k]! * Math.sin(a), -ZL + 2 * ZL * k / (RINGS - 1)];
    const spin = t * .22;
    for (let k = 0; k < RINGS; k++) {
      const z = -ZL + 2 * ZL * k / (RINGS - 1), dz = zs - z, done = dz >= 0, near = Math.exp(-Math.abs(dz) * 5);
      const rgb = near > .5 ? lin('white', 1.6) : done ? lin('green', 1.15 + .9 * th) : lin('dim', 1.4);
      const a = done ? .95 : .55, w = near > .5 ? 2.2 : 1.3;
      let prev = P(k, spin);
      for (let s = 1; s <= SEGS; s++) { const p = P(k, spin + s / SEGS * TAU); seg3(lb, cam, prev, p, w, rgb, a); prev = p; }
      if (k) for (let j = 0; j < 12; j++) { const an = spin + j / 12 * TAU; seg3(lb, cam, P(k - 1, an), P(k, an), 1, done ? lin('green', .9) : lin('dim', 1.2), done ? .7 : .4); }
    }
    // the slab: a triple-line frame and its trail
    for (let j = 0; j < 7; j++) {
      const z = zs - (j < 3 ? j * .07 : (j - 2) * .5), a = j < 3 ? 1 - j * .28 : .16 / (j - 2), S = 2.9;
      if (z < -ZL - .2) continue;
      const q: P3[] = [[-S, -S, z], [S, -S, z], [S, S, z], [-S, S, z]];
      for (let i = 0; i < 4; i++) seg3(lb, cam, q[i]!, q[(i + 1) % 4]!, j === 0 ? 2.4 : 1.4, lin(j === 0 ? 'white' : 'green', j === 0 ? 1.5 : 1.2), a);
    }
    seg3(lb, cam, [0, 0, -ZL - .5], [0, 0, ZL + .5], 1, lin('dim', 1.5), .7);

    // ------------------------------------------------ left: the legend and the line checks
    head(c, 'Full sweep', 72, 146, 24, { color: col('green') });
    data(c, 'LIVE  //  INTEGRITY', 72, 174, 15, { color: col('green', .85) });
    data(c, 'REF 0.500   TOL 0.020', 72, 196, 15, { color: col('green', .85) });
    data(c, '-0.51  +0.49', 72, 218, 15, { color: col('green', .6) });
    const nChk = d.last ? 8 : Math.min(7, Math.floor(d.prog * 8)), sT = lastOnset(au, 'snare', t), fresh = Math.exp(-(t - sT) * 5);
    for (let i = 0; i < 8; i++) {
      const y = 278 + i * 36, ok = i < nChk, hotRow = ok && i === nChk - 1 ? fresh : 0, v = au.mel(t, 3 + i * 8);
      data(c, `LINE 0${i + 1}`, 72, y, 16, { color: col(hotRow > .4 ? 'white' : 'green', ok ? 1 : .55) });
      c.fillStyle = col('green', .14); c.fillRect(158, y - 11, 96, 10);
      c.fillStyle = col(ok ? 'green' : 'dim', .9); c.fillRect(158, y - 11, 96 * v, 10);
      data(c, ok ? 'CHECK' : 'OPEN', 268, y, 16, { color: col(ok ? (hotRow > .4 ? 'white' : 'pea') : 'dim') });
    }
    jpn(c, '回線照合', 72, 580, 15, { color: col('green', .7) });
    // the axis tripod
    c.strokeStyle = col('green', .8); c.lineWidth = 1.5;
    c.beginPath(); c.moveTo(118, 930); c.lineTo(190, 912); c.moveTo(118, 930); c.lineTo(132, 858); c.moveTo(118, 930); c.lineTo(86, 962); c.stroke();
    data(c, 'X', 196, 916, 13, { color: col('green') }); data(c, 'Y', 128, 850, 13, { color: col('green') }); data(c, 'Z', 70, 976, 13, { color: col('green') });

    // ------------------------------------------------ lower centre: the number block (hats) and the pass counter
    const hats = countOnsets(au, 'hat', start, t), pass = Math.min(99, Math.floor(d.el) + 1);
    ['FX', 'FZ', 'PH'].forEach((n, i) => data(c, `${n} : ${String(Math.floor(hash(hats, i, 3) * 99999)).padStart(5, '0')}`, 1010, 902 + i * 24, 17, { color: col('green', .9) }));
    data(c, 'PASS', 1196, 902, 14, { color: col('amber', .85), track: 2 });
    led(c, String(pass).padStart(2, '0'), 1196, 912, 46);

    // ------------------------------------------------ right: carrier, pressure dials, sweep
    frame(c, 1420, 122, 452, 280, { title: 'Carrier', jp: '信号波' });
    for (let i = 0; i < 8; i++) {
      const v = Math.pow(au.mel(t, 1 + i * 2.5), 1.4), h = 26 + 118 * v, x = 1446 + i * 51 + 7 * Math.sin(t * 9 + i * 1.7) * f.a.bass;
      c.fillStyle = col('green', .45 + .55 * v); c.fillRect(x, 296 - h, 34, h);
    }
    wave(lb, au, t, 1446, 330, 400, 22, 1.6, lin('green', 1.3), 1, 0);
    wave(lb, au, t, 1446, 374, 400, 22, 1.6, lin('pea', 1.2), 1, 1);
    data(c, 'L', 1430, 334, 12, { color: col('green', .8) }); data(c, 'R', 1430, 378, 12, { color: col('pea', .8) });

    frame(c, 1420, 432, 452, 300, { title: 'Line pressure', jp: '線路圧' });
    (['LOW', 'MID', 'HIGH'] as const).forEach((n, i) => {
      const cx = 1500 + i * 146, cy = 584, v = clamp([f.a.low, f.a.mid, f.a.high][i]! * (1 + .4 * f.a.snare));
      for (let k = 0; k < 37; k++) {
        const a = Math.PI * .75 + k / 36 * Math.PI * 1.5, on = k < v * 37, r0 = 44, r1 = on ? 64 : 56;
        c.strokeStyle = col(on ? (k > 30 ? 'white' : 'pea') : 'dim', on ? 1 : .7); c.lineWidth = on ? 3 : 1.5;
        c.beginPath(); c.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); c.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1); c.stroke();
      }
      data(c, String(Math.round(v * 99)).padStart(2, '0'), cx, cy + 8, 24, { color: col('pea'), align: 'center' });
      data(c, n, cx, cy + 96, 13, { color: col('green', .8), align: 'center', track: 2 });
    });
    c.strokeStyle = col('green', .8); c.lineWidth = 1.5; c.beginPath(); c.arc(1836, 702, 16, 0, TAU); c.stroke();
    c.beginPath(); c.moveTo(1836, 702); c.lineTo(1836 + 14 * Math.cos(d.barPh * TAU - Math.PI / 2), 702 + 14 * Math.sin(d.barPh * TAU - Math.PI / 2)); c.stroke();

    frame(c, 1420, 762, 452, 222, { title: 'Sweep', jp: '走査' });
    const pct = d.last ? 100 : Math.min(99, Math.floor(d.prog * 100));
    led(c, String(pct).padStart(3, ' '), 1446, 792, 66);
    data(c, '%', 1578, 856, 26, { color: col('amber') });
    data(c, `PASS ${String(pass).padStart(2, '0')} / ${String(Math.round(d.bars)).padStart(2, '0')}`, 1846, 818, 16, { color: col('green'), align: 'right' });
    data(c, `BEAT ${d.bib + 1} OF ${d.bpb}`, 1846, 842, 14, { color: col('green', .7), align: 'right' });
    ticks(c, 1446, 890, 400, Math.max(4, Math.round(d.bars) * d.bpb), { major: d.bpb, k: 'green' });
    c.fillStyle = col('white'); c.fillRect(1446 + 400 * clamp(d.el / d.bars) - 1.5, 878, 3, 24);
    if (d.last) { c.fillStyle = col('green', .9); c.fillRect(1446, 926, 400, 42); head(c, 'Scan complete', 1646, 956, 24, { color: col('void'), align: 'center' }); }
    else if (f.beatPhase < .6) data(c, 'SCANNING', 1446, 954, 18, { color: col('green'), track: 3 });
  }
}
