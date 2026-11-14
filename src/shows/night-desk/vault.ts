// 13 VAULT — "COLD VAULT" (break / breakdown). A machine room in blue-grey gloom, and one red lamp. Centre: a bulbous
// tank in wireframe, wrapped in double-line pipes and hung with cables; it breathes on a two-bar cycle and swells with the
// bass, and the cables sway with it. The lamp on its face is the only red in the frame and blinks on the beat. Below: the
// manifold, sixteen sight glasses whose levels are the bands. Right: four analogue dials with mint rings and white
// needles (core, which reads colder the quieter the music; pressure, flow and level from low, mid and high), and the hold
// panel: bars held, the breathing cycle, bars to go. Payoff: STABLE on the last bar.
import { clamp, TAU } from '../../show/util.ts';
import { col, data, frame, head, jpn, led, lin, poly3, ring, seg3, type P3 } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const A0 = Math.PI * .75, A1 = Math.PI * 2.25;

export default class Vault extends DeskPlate {
  info() { return { no: '13', name: 'Cold Vault', jp: '装置点検', tube: 'mint' as const, log: 'VAULT SEALED  //  CORE HOLDING  //  MANIFOLD BALANCED  //  ONE LAMP ON THE FACE  //  NOTHING TO DO BUT WATCH THE DIALS  //  ' }; }
  override groundGlsl() {
    return /* glsl */ `
      vec3 plate(vec2 p) { return N_SLATE * (0.07 + 0.16 * exp(-length((p - vec2(700.0, 480.0)) / vec2(620.0, 420.0)) * 1.5)); }`;
  }

  draw(d: Draw) {
    const { f, s, lb, c, au, t, th } = d, cam = this.cam;
    const breath = .5 + .5 * Math.sin(TAU * au.songBarAt(t) / 2), sw = 1 + .04 * breath + .035 * f.a.bass;
    cam.cx = 700; cam.cy = 470; cam.dist = 11.5; cam.focal = 1000; cam.near = .3; cam.fogNear = 7; cam.fogFar = 21; cam.pitch = .14; cam.yaw = .5 + .12 * Math.sin(t * .2); cam.target = [0, 0, 0];
    // ------------------------------------------------ the tank
    const P = (lat: number, lon: number, k = 1): P3 => [2.7 * sw * k * Math.cos(lat) * Math.cos(lon), 1.9 * sw * k * Math.sin(lat), 1.9 * sw * k * Math.cos(lat) * Math.sin(lon)];
    const rgb = lin('ice', .55 + .3 * th);
    for (let k = -4; k <= 4; k++) poly3(lb, cam, 24, u => P(k * .32, u * TAU), 1.2, rgb, .85);
    for (let m = 0; m < 12; m++) poly3(lb, cam, 16, u => P((u - .5) * 2.7, m / 12 * TAU), 1, rgb, .7);
    // pipes: up from the shell, out, and down to the floor, drawn as double lines
    for (let i = 0; i < 6; i++) {
      const lon = (i + .3) / 6 * TAU, p0 = P(.35, lon, 1.02), p1: P3 = [p0[0], 2.6 + .5 * (i % 3), p0[2]], p2: P3 = [p1[0] + Math.cos(lon) * 2.3, p1[1], p1[2] + Math.sin(lon) * 2.3], p3: P3 = [p2[0], -2.4, p2[2]];
      for (const off of [0, .12]) { const o = (q: P3): P3 => [q[0] + off, q[1] + off, q[2]]; seg3(lb, cam, o(p0), o(p1), 1.3, lin('ice', .5), .8); seg3(lb, cam, o(p1), o(p2), 1.3, lin('ice', .5), .8); seg3(lb, cam, o(p2), o(p3), 1.3, lin('ice', .5), .8); }
    }
    for (let i = -4; i <= 4; i++) { seg3(lb, cam, [i * 1.2, -2.4, -5], [i * 1.2, -2.4, 5], 1, lin('slate', 2.2), .5); seg3(lb, cam, [-5, -2.4, i * 1.2], [5, -2.4, i * 1.2], 1, lin('slate', 2.2), .5); }
    // cables: they sway with the bass
    for (let i = 0; i < 5; i++) {
      const a: P3 = [-4 + i * 2, 4.6, -1], b = P(1.15, i * 1.3), sway = .18 * Math.sin(t * .8 + i) * (.3 + f.a.bass);
      poly3(lb, cam, 16, u => [a[0] + (b[0] - a[0]) * u + sway * Math.sin(Math.PI * u), a[1] + (b[1] - a[1]) * u - 1.1 * Math.sin(Math.PI * u), a[2] + (b[2] - a[2]) * u], 1.1, lin('ice', .45), .8);
    }
    // the lamp: the only red in the frame
    const lp = cam.project([0, -.3, -1.93 * sw]);
    if (lp) {
      const on = f.beatPhase < .35 ? 1 : .22;
      c.fillStyle = col('red', on); c.beginPath(); c.arc(lp[0], lp[1], 14, 0, TAU); c.fill();
      c.strokeStyle = col('red', .5 * on); c.lineWidth = 2; c.beginPath(); c.arc(lp[0], lp[1], 24, 0, TAU); c.stroke();
      c.strokeStyle = col('ice', .7); c.lineWidth = 1.5; c.strokeRect(lp[0] - 48, lp[1] + 34, 96, 26); data(c, 'UNIT 41', lp[0], lp[1] + 53, 14, { color: col('ice'), align: 'center' });
    }
    // ------------------------------------------------ the manifold: sixteen sight glasses
    for (let i = 0; i < 16; i++) {
      const v = Math.pow((au.mel(t, 2 + i * 3.8) + au.mel(t - .1, 2 + i * 3.8)) / 2, 1.4), x = 96 + i * 78;
      c.strokeStyle = col('ice', .75); c.lineWidth = 1.5; c.beginPath(); c.roundRect(x, 810, 42, 150, 10); c.stroke();
      c.fillStyle = col('mint', .55); c.fillRect(x + 4, 956 - 142 * v, 34, 142 * v);
      c.fillStyle = col('white', .95); c.fillRect(x + 4, 956 - 142 * v - 2, 34, 2);
      for (let k = 1; k < 5; k++) { c.fillStyle = col('ice', .5); c.fillRect(x + 44, 810 + k * 30, 8, 1.5); }
    }
    data(c, 'MANIFOLD', 96, 796, 13, { color: col('mint', .85), track: 2 }); jpn(c, '線路圧', 190, 796, 14, { color: col('mint', .8) });

    // ------------------------------------------------ right: four dials
    const dials: [string, number][] = [['CORE', clamp(1 - f.a.rms * 1.25)], ['PRESS', clamp(f.a.low * 1.1)], ['FLOW', clamp(f.a.mid * 1.2)], ['LEVEL', clamp(f.a.high * 1.3)]];
    dials.forEach(([n, v], i) => {
      const cx = 1530 + (i % 2) * 240, cy = 250 + Math.floor(i / 2) * 250, r = 92, an = A0 + (A1 - A0) * v;
      ring(lb, cx, cy, r, A0, A1, 4, lin('mint', 1.1), 1, 48);
      for (let k = 0; k <= 20; k++) { const a = A0 + (A1 - A0) * k / 20, l = k % 5 === 0 ? 16 : 8; c.strokeStyle = col('mint', .9); c.lineWidth = k % 5 === 0 ? 2 : 1.2; c.beginPath(); c.moveTo(cx + Math.cos(a) * (r - 10), cy + Math.sin(a) * (r - 10)); c.lineTo(cx + Math.cos(a) * (r - 10 - l), cy + Math.sin(a) * (r - 10 - l)); c.stroke(); }
      lb.seg2(cx, cy, cx + Math.cos(an) * (r - 22), cy + Math.sin(an) * (r - 22), 2.6, lin('white', 1.6), 1);
      c.fillStyle = col('white'); c.beginPath(); c.arc(cx, cy, 6, 0, TAU); c.fill();
      data(c, n, cx, cy + 58, 14, { color: col('mint'), align: 'center', track: 2 });
      data(c, String(Math.round(v * 100)).padStart(3, '0'), cx, cy + 118, 20, { color: col('white'), align: 'center' });
    });
    // ------------------------------------------------ right: the hold panel
    frame(c, 1420, 720, 452, 266, { k: 'mint', title: 'Hold', jp: '点検' });
    data(c, 'BARS HELD', 1446, 772, 13, { color: col('mint', .85), track: 2 }); led(c, String(Math.min(999, Math.floor(d.el))).padStart(3, '0'), 1446, 784, 60);
    data(c, 'TO GO', 1700, 772, 13, { color: col('mint', .85), track: 2 }); led(c, String(Math.min(99, Math.ceil(d.barsLeft - 1e-6))).padStart(2, '0'), 1700, 784, 60);
    data(c, 'CYCLE', 1446, 884, 13, { color: col('mint', .85), track: 2 });
    c.strokeStyle = col('mint', .8); c.lineWidth = 1.5; c.strokeRect(1520.75, 870.75, 324.5, 16.5); c.fillStyle = col('mint', .7); c.fillRect(1524, 874, 318 * breath, 10);
    if (d.last) { c.fillStyle = col('white', .95); c.fillRect(1446, 910, 400, 50); head(c, 'Stable', 1646, 945, 26, { color: col('void'), align: 'center' }); }
    else data(c, s.phase, 1446, 944, 18, { color: col('mint'), track: 3 });
  }
}
