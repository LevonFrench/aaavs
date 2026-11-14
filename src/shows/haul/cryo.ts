// 08 CRYO — "CREW BAY" (break / breakdown). The quiet run: six crew asleep in cryo pods (wireframe capsules, frost
// drifting up inside them) under a breathing ring that expands and settles over two bars. Below, six heart monitors:
// each heartbeat is locked to the tempo (every second beat while the drums play, every fourth when they drop out), each
// pod a hair behind the last so the six beats ripple and fall into line on the downbeat; trace height is that pod's band.
// Tiles read the bay: temperature, the crew's shared heart rate (the song's tempo halved), the sleep cycle in bars.
import { clamp, hash, TAU } from '../../show/util.ts';
import { blocks, col, data, dotText, frame, lin, say, seg3 } from './kit.ts';
import { pod, type Model } from './models.ts';
import { HaulPlate, type Draw } from './plate.ts';

const POD: Model = pod();
const CREW = ['PILOT', 'ENGINEER', 'NAVIGATOR', 'MEDIC', 'CARGO MASTER', 'COMMS'];

/** One heartbeat over phase 0..1: P wave, QRS spike, T wave. */
function ecg(x: number) {
  const g = (m: number, w: number, a: number) => a * Math.exp(-((x - m) * (x - m)) / (2 * w * w));
  return g(.1, .025, .12) - g(.2, .008, .12) + g(.225, .01, 1) - g(.25, .01, .28) + g(.45, .045, .22);
}

export default class Cryo extends HaulPlate {
  info() { return { no: '08', name: 'Crew Bay', sub: 'CRYO DECK  //  6 OF 6 STABLE  //  -196 °C  //  QUIET RUN', log: 'CREW ASLEEP  //  VITALS STABLE  //  COOLANT FLOW NOMINAL  //  WAKE CYCLE AT HOME ORBIT  //  LIGHTS DIMMED  //  ' }; }

  draw(d: Draw) {
    const { f, lb, c, th } = d, au = this.ctx.audio, t = f.t, cam = this.cam, { start } = this.ctx;
    const on = d.on(2), drums = clamp(au.env('drums', t) * 1.4), every = drums > .25 ? 2 : 4;
    cam.dist = 21; cam.focal = 1350; cam.cx = 960; cam.cy = 360; cam.near = .3; cam.fogNear = 18; cam.fogFar = 34;
    cam.yaw = .18 * Math.sin(t * .11); cam.pitch = .36; cam.target = [0, 0, 1.8];
    const bar = au.songBarAt(t), breath = .5 - .5 * Math.cos((bar / 2) * TAU);
    // breathing ring on the deck
    for (let s = 0; s < 96; s++) {
      const a0 = s / 96 * TAU, a1 = (s + 1) / 96 * TAU, r = 6.4 + .9 * breath;
      seg3(lb, cam, [Math.cos(a0) * r, -1.9, 1 + Math.sin(a0) * r * .6], [Math.cos(a1) * r, -1.9, 1 + Math.sin(a1) * r * .6], 2 + 2 * breath, lin('teal', .8 + .8 * breath), on);
      seg3(lb, cam, [Math.cos(a0) * (r - .6), -1.9, 1 + Math.sin(a0) * (r - .6) * .6], [Math.cos(a1) * (r - .6), -1.9, 1 + Math.sin(a1) * (r - .6) * .6], 1, lin('cyan', .9), on * .6);
    }
    // the pods
    const pods: [number, number, number][] = [[-5.2, 0, 0], [0, 0, 0], [5.2, 0, 0], [-5.2, 0, 3.6], [0, 0, 3.6], [5.2, 0, 3.6]];
    const beatOf = (i: number) => { const ph = (f.beat / every - i * .035) % 1; return ph < 0 ? ph + 1 : ph; };
    pods.forEach((pp, i) => {
      const hb = Math.exp(-beatOf(i) * 9);
      for (const [a, b] of POD.edges) seg3(lb, cam, [a[0] + pp[0], a[1] + pp[1], a[2] + pp[2]], [b[0] + pp[0], b[1] + pp[1], b[2] + pp[2]], 1.2, lin(hb > .5 ? 'ice' : 'teal', 1.1 + .9 * hb + .4 * th), on);
      // frost rising inside
      for (let k = 0; k < 14; k++) {
        const u = (hash(i, k, 1) + t * (.05 + .05 * hash(i, k, 2))) % 1, a = hash(i, k, 3) * TAU, r = .35 * hash(i, k, 4);
        const p: [number, number, number] = [pp[0] + Math.cos(a) * r, pp[1] - 1.4 + u * 2.8, pp[2] + Math.sin(a) * r];
        seg3(lb, cam, p, [p[0], p[1] + .06, p[2]], 2, lin('ice', 1.2), on * Math.sin(u * Math.PI) * .8);
      }
      const P = cam.project([pp[0], pp[1] + 2.2, pp[2]]);
      if (P) { c.globalAlpha = on; data(c, `POD ${i + 1}`, P[0], P[1] - 4, 13, { color: col(hb > .5 ? 'ice' : 'teal'), align: 'center', track: 2 }); }
    });

    // ------------------------------------------------ heart monitors
    c.globalAlpha = on;
    frame(c, 56, 150, 1808, 440, { name: 'Cryo Deck', no: 'A', k: 'teal' });
    const hr = au.bpm / every * ((au.beatsPerBar || 4) / 4);
    for (let i = 0; i < 6; i++) {
      const col0 = i % 3, row = Math.floor(i / 3), x = 56 + col0 * 610, y = 620 + row * 168, w = 588, h = 150;
      frame(c, x, y, w, h, { name: `${CREW[i]}`, no: String(i + 1), k: 'teal' });
      const amp = .45 + .55 * clamp(au.mel(t, 4 + i * 9) * 1.3);
      const lx = x + 20, lw = 420, ly = y + 92;
      lb.seg2(lx, ly, lx + lw, ly, 1, lin('dim', 1.1), on * .7);
      let qx = 0, qy = 0;
      for (let k = 0; k <= 180; k++) {
        const ts = t - 3 + k / 180 * 3, bt = au.beatAt(ts) / every - i * .035, ph = bt - Math.floor(bt);
        const v = ecg(ph) * amp, xx = lx + k / 180 * lw, yy = ly - v * 58;
        if (k) lb.seg2(qx, qy, xx, yy, k > 170 ? 2.6 : 1.8, lin(k > 170 ? 'ice' : 'teal', 1.2 + (k > 170 ? 1.2 : 0)), on * (.35 + .65 * k / 180));
        qx = xx; qy = yy;
      }
      data(c, 'HR', x + 460, y + 54, 12, { color: col('teal', .8), track: 2 });
      dotText(c, String(Math.round(hr)).padStart(3, '0'), x + 460, y + 64, 6, col('ice'), col('teal', .06));
      data(c, `${(-196 + .4 * Math.sin(t * .2 + i)).toFixed(1)} °C`, x + 460, y + 134, 12, { color: col('teal'), track: 1 });
    }
    // bay summary on the deck frame
    data(c, 'SLEEP CYCLE', 96, 214, 13, { color: col('teal', .8), track: 2 });
    dotText(c, String(Math.max(0, Math.floor(bar))).padStart(4, '0'), 96, 226, 6, col('ice'), col('teal', .06));
    data(c, 'BARS', 96, 290, 12, { color: col('teal', .8), track: 2 });
    data(c, 'O2 RESERVE', 1640, 214, 13, { color: col('teal', .8), track: 2 });
    blocks(c, 1640, 226, 190, 16, 10, .82 + .1 * Math.sin(t * .05), { gap: 2, k: 'teal' });
    data(c, 'COOLANT', 1640, 274, 13, { color: col('teal', .8), track: 2 });
    blocks(c, 1640, 286, 190, 16, 10, clamp(.5 + .45 * breath), { gap: 2, k: 'teal' });
    say(c, every === 2 ? 'Rhythm locked' : 'Deep sleep', 96, 560, 14, { color: col('teal') });
    data(c, `CYCLE ${String(Math.floor(f.beat - au.beatAt(start) + 1e-6) + 1).padStart(4, '0')}`, 1824, 560, 13, { color: col('teal'), align: 'right', track: 2 });
    c.globalAlpha = 1;
  }
}
