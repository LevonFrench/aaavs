// 14 BAY — "SERVICE BAY" (groove). The motor pool's service schematic, blue on black, with the machine in white: a
// six-legged walker of our own design (an eight-sided hull, a sensor dome with three lenses, six two-joint legs on round
// pads) turning slowly on a floor grid. It walks on the spot: one leg lifts and sets down on every beat, in order, and
// the hull bobs with the bass. White callouts on leader lines follow the six knees and read each leg's load, which is
// one band of the spectrum. The lenses blink on the hats. Left: service notes in dense print that scroll on the hats.
// Right: the checklist (a check across the window, the newest flashing on the snare, a level per item) and the gait
// panel: steps taken (true beats), which leg is up, bars to go. Payoff: SERVICE COMPLETE.
import { clamp, hash, TAU } from '../../show/util.ts';
import { callout, col, countOnsets, data, frame, head, lastOnset, led, lin, micro, rot, seg3, type P3 } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const ITEMS = ['LEG 1', 'LEG 2', 'LEG 3', 'LEG 4', 'LEG 5', 'LEG 6', 'HULL', 'SENSOR'];

export default class Bay extends DeskPlate {
  info() { return { no: '14', name: 'Service Bay', jp: '機器点検', tube: 'blue' as const, log: 'WALKER 6 ON THE STAND  //  JOINTS CYCLING  //  LOADS WITHIN LIMITS  //  SENSORS ALIGNED  //  BACK ON THE STREET BY MORNING  //  ' }; }

  draw(d: Draw) {
    const { f, lb, c, au, t, th } = d, cam = this.cam, { start } = this.ctx;
    const hats = countOnsets(au, 'hat', start, t), sn = Math.exp(-(t - lastOnset(au, 'snare', t)) * 5), up = d.nb % 6;
    cam.cx = 790; cam.cy = 600; cam.dist = 10.8; cam.focal = 1050; cam.near = .3; cam.fogNear = 9; cam.fogFar = 24; cam.pitch = .36; cam.yaw = 0; cam.target = [0, .9, 0];
    const yaw = t * .12, bob = .1 * f.a.bass, R = (p: P3): P3 => rot([p[0], p[1] + bob, p[2]], yaw), G = (p: P3): P3 => rot(p, yaw);
    const white = lin('white', 1.05 + .6 * th), L = (a: P3, b: P3, w = 1.6, rgb = white, al = .95) => seg3(lb, cam, R(a), R(b), w, rgb, al);
    // ------------------------------------------------ the floor grid and the span line
    for (let i = -5; i <= 5; i++) { seg3(lb, cam, G([i, 0, -5]), G([i, 0, 5]), 1, lin('blue', .9), .45); seg3(lb, cam, G([-5, 0, i]), G([5, 0, i]), 1, lin('blue', .9), .45); }
    seg3(lb, cam, G([-3.7, 0, 4.7]), G([3.7, 0, 4.7]), 1.4, lin('blue', 1.5), .95);
    for (const x of [-3.7, 3.7]) seg3(lb, cam, G([x, 0, 4.45]), G([x, 0, 4.95]), 1.4, lin('blue', 1.5), .95);
    const sp = cam.project(G([0, 0, 4.7])); if (sp) data(c, 'SPAN 7.4 M', sp[0], sp[1] + 24, 14, { color: col('blue'), align: 'center' });
    // ------------------------------------------------ the hull, the deck and the dome
    const oct = (r: number, y: number, k: number): P3 => [Math.cos((k + .5) / 8 * TAU) * r, y, Math.sin((k + .5) / 8 * TAU) * r];
    for (let k = 0; k < 8; k++) {
      L(oct(1.5, 1.25, k), oct(1.5, 1.25, k + 1)); L(oct(1.5, 1.85, k), oct(1.5, 1.85, k + 1)); L(oct(1.5, 1.25, k), oct(1.5, 1.85, k));
      L(oct(1, 2.1, k), oct(1, 2.1, k + 1)); L(oct(1.5, 1.85, k), oct(1, 2.1, k), 1.2);
    }
    for (const [r, y] of [[.82, 2.1], [.66, 2.45], [.36, 2.72]] as const) for (let k = 0; k < 12; k++) L([Math.cos(k / 12 * TAU) * r, y, Math.sin(k / 12 * TAU) * r], [Math.cos((k + 1) / 12 * TAU) * r, y, Math.sin((k + 1) / 12 * TAU) * r], 1.2);
    for (let m = 0; m < 3; m++) { // the lenses blink on the hats
      const a = -Math.PI / 2 + (m - 1) * .5, ctr: P3 = [Math.cos(a) * 1.52, 1.55, Math.sin(a) * 1.52], tx = -Math.sin(a), tz = Math.cos(a), al = hash(hats, m) < .4 ? 1 : .45;
      for (let k = 0; k < 10; k++) { const q0 = k / 10 * TAU, q1 = (k + 1) / 10 * TAU; L([ctr[0] + tx * .2 * Math.cos(q0), ctr[1] + .2 * Math.sin(q0), ctr[2] + tz * .2 * Math.cos(q0)], [ctr[0] + tx * .2 * Math.cos(q1), ctr[1] + .2 * Math.sin(q1), ctr[2] + tz * .2 * Math.cos(q1)], 1.6, lin('white', 1.6), al); }
    }
    // ------------------------------------------------ six legs: one steps per beat
    let nl = 0, nr = 0;
    for (let i = 0; i < 6; i++) {
      const a = (i + .5) / 6 * TAU, ca = Math.cos(a), sa = Math.sin(a), lift = i === up ? .95 * Math.sin(Math.PI * clamp(d.bph)) : 0, hot = i === up;
      const hip: P3 = [ca * 1.5, 1.45, sa * 1.5], knee: P3 = [ca * 2.75, 2.5 + lift * .3, sa * 2.75], rgb = hot ? lin('white', 1.8) : white;
      for (const o of [0, .13]) { L([hip[0], hip[1] + o, hip[2]], [knee[0], knee[1] + o, knee[2]], 2, rgb); }
      // the foot rests on the floor (it does not bob with the hull)
      const foot: P3 = [ca * 3.75, lift, sa * 3.75], kq = R(knee), fq = G(foot);
      seg3(lb, cam, kq, fq, 2, rgb, .95); seg3(lb, cam, R([knee[0] + ca * .12, knee[1], knee[2] + sa * .12]), G([foot[0] + ca * .12, foot[1], foot[2] + sa * .12]), 2, rgb, .95);
      for (let k = 0; k < 10; k++) seg3(lb, cam, G([foot[0] + Math.cos(k / 10 * TAU) * .32, foot[1], foot[2] + Math.sin(k / 10 * TAU) * .32]), G([foot[0] + Math.cos((k + 1) / 10 * TAU) * .32, foot[1], foot[2] + Math.sin((k + 1) / 10 * TAU) * .32]), 1.4, rgb, .9);
      const q = cam.project(kq); if (!q) continue;
      const left = q[0] < cam.cx, rank = left ? nl++ : nr++, load = Math.pow(au.mel(t, 6 + i * 9), 1.3);
      callout(c, q[0], q[1], left ? 330 : 1230, 196 + rank * 92, `L${i + 1}`, `${String(Math.round(load * 100)).padStart(3, '0')} %`, { right: !left, k: hot ? 'white' : 'cyan', w: left ? 230 : 170 });
    }
    // ------------------------------------------------ left: service notes
    frame(c, 72, 716, 430, 270, { k: 'blue', title: 'Notes', jp: '記録', back: .82 });
    micro(c, 96, 752, 382, 26, 5, { step: hats, lh: 8 });
    // ------------------------------------------------ right: the checklist and the gait
    frame(c, 1440, 112, 432, 430, { k: 'blue', title: 'Checklist', jp: '点検', back: .82 });
    const nChk = d.last ? 8 : Math.min(7, Math.floor(d.prog * 8));
    ITEMS.forEach((n, i) => {
      const y = 166 + i * 46, ok = i < nChk, fresh = ok && i === nChk - 1 ? sn : 0, v = Math.pow(au.mel(t, 6 + i * 7), 1.3);
      if (i === up) { c.fillStyle = col('blue', .22); c.fillRect(1456, y - 26, 400, 36); }
      c.strokeStyle = col('white', .9); c.lineWidth = 1.5; c.strokeRect(1466.75, y - 15.25, 15.5, 15.5);
      if (ok) { c.fillStyle = col(fresh > .4 ? 'amber' : 'white'); c.fillRect(1470, y - 12, 9, 9); }
      data(c, n, 1498, y, 19, { color: col('white', ok || i === up ? 1 : .6) });
      data(c, ok ? 'OK' : i === up ? 'UP' : '--', 1608, y, 16, { color: col(ok ? 'white' : 'cyan', .9) });
      c.fillStyle = col('white', .14); c.fillRect(1660, y - 12, 190, 8); c.fillStyle = col('cyan', .9); c.fillRect(1660, y - 12, 190 * v, 8);
    });
    frame(c, 1440, 572, 432, 414, { k: 'blue', title: 'Gait', jp: '装置', back: .82 });
    data(c, 'STEPS', 1466, 622, 13, { color: col('amber', .85), track: 2 }); led(c, String(d.nb % 10000).padStart(4, '0'), 1466, 636, 64);
    for (let i = 0; i < 6; i++) {
      const x = 1466 + i * 64, on = i === up;
      c.strokeStyle = col(on ? 'white' : 'blue'); c.lineWidth = 2; c.strokeRect(x + 1, 741, 50, 50);
      if (on) { c.fillStyle = col('white', .9); c.fillRect(x + 6, 746 + 40 * (1 - Math.sin(Math.PI * clamp(d.bph))), 40, 6); }
      data(c, String(i + 1), x + 26, 812, 13, { color: col(on ? 'white' : 'blue'), align: 'center' });
    }
    data(c, 'ONE LEG PER BEAT', 1466, 846, 13, { color: col('blue'), track: 2 });
    data(c, 'BARS TO GO', 1466, 884, 13, { color: col('amber', .85), track: 2 }); led(c, String(Math.min(99, Math.ceil(d.barsLeft - 1e-6))).padStart(2, '0'), 1620, 860, 36);
    if (d.last) { c.fillStyle = col('white', .95); c.fillRect(1466, 916, 380, 50); head(c, 'Service complete', 1656, 951, 24, { color: col('void'), align: 'center' }); }
    else if (f.beatPhase < .6) data(c, 'CYCLING', 1466, 950, 18, { color: col('blue'), track: 3 });
  }
}
