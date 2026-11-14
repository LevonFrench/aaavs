// 02 ORBIT — "NAVIGATION" (groove). The home-system planet in wireframe: latitude rings and meridians that turn with the
// planet, the far side dimmed, the night side darker than the day side. Around its limb a ring of 96 radial bars is the
// mel spectrum (mirrored left and right, bass at the bottom). The freighter rides an inclined orbit, one revolution per
// eight bars, a solid trail behind it and the predicted path dashed ahead; a moon circles every sixteen bars and the
// snare snaps the targeting brackets onto it. Right column: orbital elements (the period is the tempo: eight bars in
// seconds), the burn plan (a rail of the next sixteen bars, a burn on every fourth downbeat with a beat countdown to it)
// and the thrusters (low / mid / high bands).
import { clamp, pulse, TAU } from '../../show/util.ts';
import { blocks, col, data, dotText, frame, lin, rail, rot, say, seg3, tag, type P3 } from './kit.ts';
import { HaulPlate, type Draw } from './plate.ts';
import { lastOnset } from './util.ts';

const R = 4.4, CXP = 690, CYP = 560;

export default class Orbit extends HaulPlate {
  info() { return { no: '02', name: 'Navigation', sub: 'ORBIT PLOT  //  HOME SYSTEM  //  PLANET 4  //  PARKING ORBIT', log: 'ORBIT STABLE  //  BURN PLAN LOADED  //  MOON TRANSIT IN 16 BARS  //  GYROS NOMINAL  //  ATTITUDE HOLD  //  STAR TRACKER LOCK  //  ' }; }
  override groundGlsl() {
    return /* glsl */ `
      vec3 plate(vec2 p) {
        vec2 cell = floor(p / 3.0);
        float s = step(0.9975, hash12(cell)) * (0.4 + 0.6 * hash12(cell + 9.1));
        float tw = 0.6 + 0.4 * sin(t * 2.0 + hash12(cell + 3.0) * 30.0);
        float d = length(p - vec2(${CXP}.0, ${CYP}.0));
        float halo = exp(-max(0.0, d - 298.0) / 60.0) * step(292.0, d) * 0.22;
        return H_ICE * s * tw * 0.5 * step(310.0, d) + H_CYAN * halo;
      }`;
  }

  draw(d: Draw) {
    const { f, lb, c, th } = d, au = this.ctx.audio, t = f.t, cam = this.cam;
    cam.dist = 17; cam.focal = 1150; cam.cx = CXP; cam.cy = CYP; cam.near = .5; cam.fogNear = 30; cam.fogFar = 60;
    cam.yaw = 0; cam.pitch = .38; cam.target = [0, 0, 0];
    const bar = au.songBarAt(t), spin = t * .09, sun: P3 = [.8, .35, .5];
    const on = d.on(2), kick = f.a.kick;
    const centre = cam.view([0, 0, 0]);
    const shade = (p: P3) => {
      const v = cam.view(p), n: P3 = [v[0] - centre[0], v[1] - centre[1], v[2] - centre[2]];
      const front = -(n[0] * v[0] + n[1] * v[1] + n[2] * v[2]) > 0;
      const day = clamp(.25 + .9 * (p[0] * sun[0] + p[1] * sun[1] + p[2] * sun[2]) / R);
      return (front ? .35 + .65 * day : .08) * on;
    };
    const sph = (lat: number, lon: number): P3 => rot([Math.cos(lat) * Math.cos(lon) * R, Math.sin(lat) * R, Math.cos(lat) * Math.sin(lon) * R], spin);
    // latitude rings and meridians
    for (let i = -5; i <= 5; i++) {
      const lat = i * 15 * Math.PI / 180, eq = i === 0;
      let prev = sph(lat, 0);
      for (let k = 1; k <= 64; k++) { const p = sph(lat, k / 64 * TAU); const a = (shade(prev) + shade(p)) / 2; seg3(lb, cam, prev, p, eq ? 2 : 1.2, lin(eq ? 'ice' : 'cyan', (eq ? 1.4 : 1) * (1 + .7 * th)), a); prev = p; }
    }
    for (let j = 0; j < 24; j++) {
      const lon = j / 24 * TAU;
      let prev = sph(-Math.PI / 2, lon);
      for (let k = 1; k <= 32; k++) { const p = sph(-Math.PI / 2 + k / 32 * Math.PI, lon); const a = (shade(prev) + shade(p)) / 2; seg3(lb, cam, prev, p, j % 6 === 0 ? 1.6 : 1, lin('cyan', 1 + .7 * th), a * (j % 6 === 0 ? 1 : .7)); prev = p; }
    }
    // the limb and its atmosphere
    const rs = R * cam.focal / centre[2];
    for (let k = 0; k < 120; k++) {
      const a0 = k / 120 * TAU, a1 = (k + 1) / 120 * TAU;
      lb.seg2(CXP + Math.cos(a0) * rs, CYP + Math.sin(a0) * rs, CXP + Math.cos(a1) * rs, CYP + Math.sin(a1) * rs, 2.2, lin('ice', 1.2 + th), on);
      lb.seg2(CXP + Math.cos(a0) * (rs + 6), CYP + Math.sin(a0) * (rs + 6), CXP + Math.cos(a1) * (rs + 6), CYP + Math.sin(a1) * (rs + 6), 8, lin('cyan', .5), on * .25);
    }
    // spectrum ring: 96 radial bars, mirrored, bass at the bottom
    for (let i = 0; i < 96; i++) {
      const half = i < 48, k = half ? i : 95 - i, band = k * 63 / 47;
      const a = Math.PI / 2 + (half ? 1 : -1) * (k + .5) / 48 * Math.PI;
      const v = clamp(Math.pow(au.mel(t, band), 1.5));
      const r0 = rs + 18, r1 = r0 + 6 + v * 84;
      const hot = v > .8;
      lb.seg2(CXP + Math.cos(a) * r0, CYP + Math.sin(a) * r0, CXP + Math.cos(a) * r1, CYP + Math.sin(a) * r1, 4, lin(hot ? 'yellow' : 'cyan', .7 + 1.1 * v), on * (.45 + .55 * v));
    }
    // orbit: inclined ellipse, solid trail behind the ship, dashed path ahead
    const orbit = (u: number): P3 => rot([Math.cos(u) * 7.4, 0, Math.sin(u) * 6.1], .4, .32, .12);
    const us = TAU * bar / 8;
    for (let k = 0; k < 160; k++) {
      const u0 = us - TAU + k / 160 * TAU, u1 = us - TAU + (k + 1) / 160 * TAU;
      const behind = k / 160;
      const p0 = orbit(u0), p1 = orbit(u1);
      if (behind > .7 || k % 2 === 0) seg3(lb, cam, p0, p1, behind > .7 ? 2.4 : 1.2, lin(behind > .7 ? 'yellow' : 'cyan', behind > .7 ? 1.6 * behind : .9), on * (behind > .7 ? behind : .55));
    }
    // ship marker + burn pulse on each fourth downbeat
    const sp = orbit(us), sp2 = orbit(us + .05), P = cam.project(sp), Q = cam.project(sp2);
    const burnBar = Math.floor(bar / 4) * 4, burn = pulse(t, au.songBarTime(burnBar), .25);
    if (P && Q) {
      const dx = Q[0] - P[0], dy = Q[1] - P[1], L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
      const s = 16 + 6 * kick;
      const tip = [P[0] + ux * s, P[1] + uy * s], l = [P[0] - ux * s * .7 - uy * s * .6, P[1] - uy * s * .7 + ux * s * .6], r = [P[0] - ux * s * .7 + uy * s * .6, P[1] - uy * s * .7 - ux * s * .6];
      lb.seg2(tip[0]!, tip[1]!, l[0]!, l[1]!, 2.4, lin('ice', 2), on); lb.seg2(tip[0]!, tip[1]!, r[0]!, r[1]!, 2.4, lin('ice', 2), on); lb.seg2(l[0]!, l[1]!, r[0]!, r[1]!, 2.4, lin('ice', 2), on);
      if (burn > .02) lb.seg2(P[0] - ux * s, P[1] - uy * s, P[0] - ux * (s + 90 * burn), P[1] - uy * (s + 90 * burn), 6, lin('yellow', 3 * burn), 1);
      for (let k = 0; k < 3; k++) { const rr = 26 + k * 9 + 40 * (1 - Math.exp(-(t - lastOnset(au, 'kick', t)) * 3)); if (t - lastOnset(au, 'kick', t) < .5) for (let j = 0; j < 24; j++) { const a0 = j / 24 * TAU, a1 = (j + 1) / 24 * TAU; lb.seg2(P[0] + Math.cos(a0) * rr, P[1] + Math.sin(a0) * rr, P[0] + Math.cos(a1) * rr, P[1] + Math.sin(a1) * rr, 1, lin('cyan', 1.2), (.5 - (t - lastOnset(au, 'kick', t))) * (1 - k * .3)); } }
    }
    // the moon: a small sphere every sixteen bars, bracketed on the snare
    const mu = TAU * bar / 16 + 1.2, mc = rot([Math.cos(mu) * 8.4, 1.4, Math.sin(mu) * 7.2], .4, .32, .12);
    const msph = (lat: number, lon: number): P3 => { const q = rot([Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)], -t * .2); return [mc[0] + q[0], mc[1] + q[1], mc[2] + q[2]]; };
    for (let i = -2; i <= 2; i++) { let prev = msph(i * .5, 0); for (let k = 1; k <= 20; k++) { const p = msph(i * .5, k / 20 * TAU); seg3(lb, cam, prev, p, 1, lin('teal', 1.4), on * .8); prev = p; } }
    for (let j = 0; j < 8; j++) { let prev = msph(-1.5, j / 8 * TAU); for (let k = 1; k <= 12; k++) { const p = msph(-1.5 + k / 12 * 3, j / 8 * TAU); seg3(lb, cam, prev, p, 1, lin('teal', 1.4), on * .8); prev = p; } }
    const M = cam.project(mc);

    // ------------------------------------------------ panels
    c.globalAlpha = on;
    frame(c, 56, 150, 1268, 800, { name: 'Orbit Plot', no: 'A' });
    data(c, 'PLANET 4  //  R 6,371 KM  //  SPIN 0.09 RAD/S', 84, 186, 13, { color: col('cyan', .8), track: 2 });
    data(c, `LAT/LON GRID 15°`, 84, 206, 13, { color: col('cyan', .6), track: 2 });
    if (M) {
      const snareT = lastOnset(au, 'snare', t, .4), sAge = t - snareT, snap = sAge < .5 ? 1 - Math.min(1, sAge / .12) : 0;
      const bw = 70 + 40 * snap, x = M[0], y = M[1];
      c.strokeStyle = col(sAge < .25 ? 'yellow' : 'teal'); c.lineWidth = 2;
      const L = 14;
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
        c.beginPath(); c.moveTo(x + sx * bw / 2, y + sy * bw / 2 - sy * L); c.lineTo(x + sx * bw / 2, y + sy * bw / 2); c.lineTo(x + sx * bw / 2 - sx * L, y + sy * bw / 2); c.stroke();
      }
      data(c, sAge < .25 ? 'TGT ACQ' : 'MOON I', x + bw / 2 + 10, y - bw / 2 + 12, 13, { color: col(sAge < .25 ? 'yellow' : 'teal'), track: 2 });
      data(c, `RNG ${(384 + 40 * Math.sin(mu)).toFixed(1)} MM`, x + bw / 2 + 10, y - bw / 2 + 30, 12, { color: col('teal', .85), track: 1 });
    }
    if (P) {
      c.strokeStyle = col('ice', .7); c.lineWidth = 1;
      c.beginPath(); c.moveTo(P[0] + 20, P[1] - 20); c.lineTo(P[0] + 60, P[1] - 60); c.lineTo(P[0] + 120, P[1] - 60); c.stroke();
      data(c, 'LH-7', P[0] + 64, P[1] - 66, 14, { color: col('ice'), track: 2 });
      data(c, `ALT ${(412 + 30 * Math.sin(us)).toFixed(1)} KM`, P[0] + 64, P[1] - 44, 12, { color: col('cyan'), track: 1 });
    }
    // ---- orbital elements
    const per = 8 * 240 / au.bpm * ((au.beatsPerBar || 4) / 4), vel = 7.66 + .4 * au.env('bass', t) + .05 * Math.sin(us);
    frame(c, 1364, 150, 500, 360, { name: 'Orbital Elements', no: 'B' });
    const rows: [string, string][] = [['APOAPSIS', `${(442 + 12 * au.env('low', t)).toFixed(1)} KM`], ['PERIAPSIS', `${(382 + 4 * Math.sin(t * .3)).toFixed(1)} KM`],
      ['INCLINATION', '21.40°'], ['PERIOD', `${per.toFixed(2)} S  /  8 BARS`], ['ORBIT', String(Math.floor(bar / 8) + 1).padStart(3, '0')]];
    rows.forEach(([k, v], i) => { data(c, k, 1390, 196 + i * 30, 14, { color: col('cyan', .75), track: 2 }); data(c, v, 1838, 196 + i * 30, 15, { color: col('ice'), align: 'right', track: 1 }); });
    data(c, 'VELOCITY KM/S', 1390, 362, 13, { color: col('cyan', .75), track: 2 });
    dotText(c, vel.toFixed(2), 1390, 376, 11, col('yellow'), col('yellow', .06));
    blocks(c, 1390, 470, 448, 14, 24, clamp(f.a.rms * 1.2), { gap: 2 });
    // ---- burn plan: the next sixteen bars, a burn every fourth downbeat
    frame(c, 1364, 550, 500, 230, { name: 'Burn Plan', no: 'C' });
    const b0 = Math.floor(bar), phrase = (bar % 16) / 16;
    rail(c, 1390, 640, 448, 64, phrase, { major: 4 });
    for (let k = 0; k <= 4; k++) { const x = 1390 + 448 * k / 4; c.fillStyle = col('yellow', .9); c.fillRect(x - 3, 616, 6, 14); }
    const nextBurn = (Math.floor(bar / 4) + 1) * 4, beatsTo = Math.max(0, Math.ceil(au.beatAt(au.songBarTime(nextBurn)) - f.beat - 1e-6));
    data(c, 'NEXT BURN IN', 1390, 690, 13, { color: col('cyan', .75), track: 2 });
    dotText(c, `${String(beatsTo).padStart(2, '0')}`, 1390, 702, 8, col('ice'), col('cyan', .06));
    data(c, 'BEATS', 1490, 752, 13, { color: col('cyan', .75), track: 2 });
    if (burn > .05) tag(c, 'Burn', 1838, 700, 18, 'yellow', { align: 'right', solid: clamp(burn * 2) });
    else data(c, `BAR ${String(b0 % 16 + 1).padStart(2, '0')} / 16`, 1838, 730, 15, { color: col('cyan'), align: 'right', track: 2 });
    // ---- thrusters
    frame(c, 1364, 820, 500, 130, { name: 'Thrusters', no: 'D' });
    (['low', 'mid', 'high'] as const).forEach((b, i) => {
      data(c, ['PITCH', 'YAW', 'ROLL'][i]!, 1390, 870 + i * 26, 13, { color: col('cyan', .75), track: 2 });
      blocks(c, 1480, 860 + i * 26, 358, 12, 20, clamp(au.env(b, t) * 1.1), { gap: 2, k: 'teal' });
    });
    say(c, 'Parking orbit', 84, 930, 14, { color: col('cyan', .6) });
    c.globalAlpha = 1;
  }
}
