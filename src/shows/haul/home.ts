// 09 HOME — "APPROACH" (outro). Home fills the lower frame: a vast wireframe planet whose night side carries the lights
// of cities, a glide slope descending to the landing site with one approach gate per bar, the ship's marker riding it.
// Left: the approach (altitude, speed, descent, distance home); right: the voyage summary in tempo counters (bars flown,
// beats, gates passed, cargo delivered). On the last bar VOYAGE COMPLETE and LOG CLOSED light; if this is the end of the
// song, the console powers down: the picture shrinks to a line, then a dot, then black.
import type * as THREE from 'three';
import { clamp, ease, hash, TAU } from '../../show/util.ts';
import { blocks, col, data, dotText, frame, lin, rot, say, seg3, tag, W, H, type P3 } from './kit.ts';
import { HaulPlate, type Draw } from './plate.ts';

const R = 30;

export default class Home extends HaulPlate {
  override groundUniforms(): Record<string, THREE.IUniform> { return { uRs: { value: 900 } }; }
  /** Planet distance across the window (the ground shader's atmosphere needs it before the vectors are drawn). */
  dist(t: number) { const au = this.ctx.audio, b0 = au.songBarAt(this.ctx.start), q = clamp((au.songBarAt(t) - b0) / Math.max(1, au.songBarAt(this.ctx.end) - b0)); return 52 - 6 * ease.inOutQuad(q); }
  override groundFrame(d: Draw, u: Record<string, THREE.IUniform>) { const D = this.dist(d.f.t); u.uRs!.value = 1150 * R / Math.sqrt(D * D - R * R); }
  override groundGlsl() {
    return /* glsl */ `
      uniform float uRs;
      vec3 plate(vec2 p) {
        float d = length(p - vec2(960.0, 1400.0)) - uRs;
        vec2 cell = floor(p / 3.0);
        float star = step(0.9975, hash12(cell)) * step(20.0, d) * 0.45;
        return H_CYAN * (exp(-max(d, 0.0) / 34.0) * 0.55 + exp(-max(d, 0.0) / 140.0) * 0.12) * step(-2.0, d) + H_ICE * star;
      }`;
  }
  info() { return { no: '09', name: 'Approach', sub: 'HOME  //  PLANET 3  //  ENTRY CORRIDOR 4  //  LANDING SITE KESTREL FIELD', log: 'HOME IN SIGHT  //  ENTRY INTERFACE NOMINAL  //  CREW WAKE SEQUENCE QUEUED  //  CARGO DELIVERY CONFIRMED  //  ' }; }

  draw(d: Draw) {
    const { f, lb, c, th } = d, au = this.ctx.audio, t = f.t, { start, end } = this.ctx, cam = this.cam;
    const on = d.on(2), b0 = au.songBarAt(start), bars = Math.max(1, au.songBarAt(end) - b0), el = au.songBarAt(t) - b0, q = clamp(el / bars);
    const last = au.songBarAt(end) - au.songBarAt(t) <= 1;
    // the planet seen from 50 units out, its centre shifted below the frame (lens shift) so the upper limb arcs across it
    cam.dist = this.dist(t); cam.focal = 1150; cam.cx = 960; cam.cy = 1400; cam.near = .5; cam.fogNear = 40; cam.fogFar = 80;
    cam.yaw = 0; cam.pitch = 0; cam.roll = .04 * Math.sin(t * .2); cam.target = [0, 0, 0];
    const tilt = .42, spin = t * .03, sun: P3 = [.55, .55, -.62];
    const sph = (lat: number, lon: number): P3 => rot(rot([Math.cos(lat) * Math.cos(lon) * R, Math.sin(lat) * R, Math.cos(lat) * Math.sin(lon) * R], spin), 0, tilt);
    const shade = (p: P3) => {
      const v = cam.view(p), vc = cam.view([0, 0, 0]), n = [v[0] - vc[0], v[1] - vc[1], v[2] - vc[2]];
      if (-(n[0]! * v[0] + n[1]! * v[1] + n[2]! * v[2]) < 0) return 0;
      return .2 + .8 * clamp(.35 + (p[0] * sun[0] + p[1] * sun[1] + p[2] * sun[2]) / R);
    };
    for (let i = -8; i <= 8; i++) {
      const lat = i * 10 * Math.PI / 180; let prev = sph(lat, 0);
      for (let k = 1; k <= 160; k++) { const p = sph(lat, k / 160 * TAU); const a = (shade(prev) + shade(p)) / 2; if (a > .01) seg3(lb, cam, prev, p, i === 0 ? 1.8 : 1.1, lin(i === 0 ? 'ice' : 'cyan', 1 + .6 * th), on * a); prev = p; }
    }
    for (let j = 0; j < 48; j++) {
      const lon = j / 48 * TAU; let prev = sph(-Math.PI / 2, lon);
      for (let k = 1; k <= 80; k++) { const p = sph(-Math.PI / 2 + k / 80 * Math.PI, lon); const a = (shade(prev) + shade(p)) / 2; if (a > .01) seg3(lb, cam, prev, p, 1, lin('cyan', .9 + .5 * th), on * a * .75); prev = p; }
    }
    // the limb and its atmosphere
    const vc0 = cam.view([0, 0, 0]), rs = cam.focal * R / Math.sqrt(Math.max(1, vc0[2] * vc0[2] - R * R));
    for (let k = 0; k < 200; k++) {
      const a0 = Math.PI + k / 200 * Math.PI, a1 = Math.PI + (k + 1) / 200 * Math.PI;
      lb.seg2(960 + Math.cos(a0) * rs, 1400 + Math.sin(a0) * rs, 960 + Math.cos(a1) * rs, 1400 + Math.sin(a1) * rs, 2.6, lin('ice', 1.4 + th), on);
    }
    // city lights on the night side: they flicker on the hats
    for (let k = 0; k < 420; k++) {
      const lat = (hash(k, 1) - .5) * 2.2, lon = hash(k, 2) * TAU, p = sph(lat, lon), sv = shade(p);
      if (sv <= 0 || sv > .5) continue;
      const P = cam.project(p); if (!P) continue;
      const tw = .5 + .5 * Math.sin(t * 3 + k);
      lb.seg2(P[0] - 1.5, P[1], P[0] + 1.5, P[1], 3, lin('yellow', 1.6 + f.a.hat * 2), on * tw);
    }
    // glide slope: an arc above the surface from high on the left down to the site, one gate per bar
    const dirAt = (u: number): P3 => { const a = -.55 + u * .62, e = .62 - u * .18; return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)]; };
    const path = (u: number): P3 => { const d0 = dirAt(u), h = R + 7 * Math.pow(1 - u, 1.3) + .2; return [d0[0] * h, d0[1] * h, d0[2] * h]; };
    for (let s2 = 0; s2 < 90; s2++) if (s2 % 2 === 0) seg3(lb, cam, path(s2 / 90), path((s2 + 1) / 90), 1.8, lin('yellow', 1.5), on);
    const site = path(1), up = dirAt(1);
    for (let k = 0; k < 3; k++) { const r = .6 + k * .5, pts: P3[] = []; for (let s2 = 0; s2 <= 24; s2++) { const a = s2 / 24 * TAU, tx: P3 = [Math.cos(a) * r, 0, Math.sin(a) * r]; const q2 = rot(tx, 0, -Math.asin(up[1]) + Math.PI / 2 - Math.PI / 2); pts.push([site[0] + q2[0], site[1] + q2[1] * .3, site[2] + q2[2]]); } for (let s2 = 0; s2 < 24; s2++) seg3(lb, cam, pts[s2]!, pts[s2 + 1]!, 1.4, lin('yellow', 1.4 + .8 * Math.exp(-(f.beat % 1) * 5)), on); }
    const ship = path(clamp(q * .94 + .03));
    const nG = Math.max(1, Math.round(bars));
    for (let g = 0; g < nG; g++) {
      const u = (g + 1) / (nG + 1), p = path(u), passed = q * .94 + .03 > u, sz = .9;
      const pts: P3[] = [[-sz, -sz * .55, 0], [sz, -sz * .55, 0], [sz, sz * .55, 0], [-sz, sz * .55, 0]].map(o => [p[0] + o[0]!, p[1] + o[1]!, p[2] + o[2]!] as P3);
      for (let j = 0; j < 4; j++) seg3(lb, cam, pts[j]!, pts[(j + 1) % 4]!, passed ? 2.2 : 1.4, lin(passed ? 'yellow' : 'cyan', passed ? 1.8 : 1.2), on);
    }
    const SP = cam.project(ship);
    if (SP) for (let k = 0; k < 3; k++) { const r = 10 + k * 8 + 6 * f.a.kick; for (let s = 0; s < 20; s++) { const a0 = s / 20 * TAU, a1 = (s + 1) / 20 * TAU; lb.seg2(SP[0] + Math.cos(a0) * r, SP[1] + Math.sin(a0) * r, SP[0] + Math.cos(a1) * r, SP[1] + Math.sin(a1) * r, 1.6, lin('ice', 2), on * (1 - k * .3)); } }

    // ------------------------------------------------ panels
    c.globalAlpha = on;
    frame(c, 56, 150, 1808, 800, { name: 'Approach', no: 'A' });
    if (SP) { data(c, 'LH-7', SP[0] + 30, SP[1] - 18, 14, { color: col('ice'), track: 2 }); data(c, `GATE ${String(Math.min(nG, Math.floor(el) + 1)).padStart(2, '0')}/${String(nG).padStart(2, '0')}`, SP[0] + 30, SP[1] + 2, 12, { color: col('yellow'), track: 1 }); }
    const alt = 120 * Math.pow(1 - q, 1.3) + 1.2, spd = 7.6 * (1 - q) + .3 + .2 * f.a.rms;
    const left: [string, string][] = [['ALTITUDE', `${alt.toFixed(1)} KM`], ['SPEED', `${spd.toFixed(2)} KM/S`], ['DESCENT', `${(alt / Math.max(1, end - t)).toFixed(2)} KM/S`], ['TO HOME', `${(alt * 9.4).toFixed(0)} KM`]];
    left.forEach(([k, v], i) => { data(c, k, 96, 214 + i * 56, 13, { color: col('cyan', .75), track: 2 }); say(c, v, 96, 240 + i * 56, 18, { color: col('ice') }); });
    data(c, 'HEAT SHIELD', 96, 470, 13, { color: col('cyan', .75), track: 2 });
    blocks(c, 96, 482, 300, 14, 16, clamp(au.env('high', t) * (1 - q) + .1), { gap: 2 });
    const songBars = Math.max(0, Math.floor(au.songBarAt(t))), songBeats = Math.max(0, Math.floor(f.beat));
    const right: [string, string][] = [['BARS FLOWN', String(songBars).padStart(4, '0')], ['BEATS', String(songBeats).padStart(5, '0')], ['CARGO', '48,200 T'], ['CREW', '6 / 6 WELL']];
    right.forEach(([k, v], i) => { data(c, k, 1824, 214 + i * 56, 13, { color: col('cyan', .75), track: 2, align: 'right' }); say(c, v, 1824, 240 + i * 56, 18, { color: col('ice'), align: 'right' }); });
    data(c, 'ETA', 1824, 470, 13, { color: col('cyan', .75), track: 2, align: 'right' });
    dotText(c, String(Math.max(0, Math.ceil(au.songBarAt(end) - au.songBarAt(t) - 1e-6))).padStart(2, '0'), 1824, 482, 9, col('yellow'), col('yellow', .05), { align: 'right' });
    data(c, 'BARS', 1824, 562, 13, { color: col('cyan', .75), track: 2, align: 'right' });
    if (last) { tag(c, 'Voyage complete', 960 - 190, 820, 24, 'yellow', { solid: .85 }); tag(c, 'Log closed', 960 - 92, 880, 16, 'teal', { solid: .8 }); }
    c.globalAlpha = 1;

  }

  override overlay(d: Draw) {
    const au = this.ctx.audio, t = d.f.t, end = this.ctx.end, c = d.c;
    // power-down at the end of the song: a line, then a dot, then black
    const left2 = au.duration - t;
    if (left2 < 2.4 && Math.abs(au.duration - end) < 1) {
      const k = clamp(1 - left2 / 2.4), band = H * Math.pow(1 - clamp(k * 1.6), 2), w = W * (1 - clamp((k - .6) / .3));
      c.fillStyle = col('void'); c.fillRect(0, 0, W, H / 2 - band / 2); c.fillRect(0, H / 2 + band / 2, W, H / 2);
      if (k > .6) { c.fillRect(0, 0, W / 2 - w / 2, H); c.fillRect(W / 2 + w / 2, 0, W, H); }
      if (k < .97) { c.fillStyle = col('ice', clamp(k * 2)); c.fillRect(W / 2 - w / 2, H / 2 - 2, w, 4); }
    }
  }
}
