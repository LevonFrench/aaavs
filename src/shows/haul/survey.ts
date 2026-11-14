// 04 SURVEY — "TERRAIN SURVEY" (groove / drop). Low-altitude flight over a landscape built from the song: every terrain
// row is the mel spectrum captured when that row came over the horizon, so the music rolls toward the camera as
// mountains (bass in the corridor walls nearest the flight line, treble on the far ridges). A ringed gas giant sits on the
// horizon. The flight HUD reads it: heading tape, speed and altitude tapes, a pitch ladder that the kick jolts and the bass
// sways, the flight-path marker, a radar altimeter in dot-matrix. Survey counters tick on the beat. In a drop the ship
// opens the throttle: double speed, violet terrain, the ladder strobing on the downbeats.
import type * as THREE from 'three';
import { clamp, fbm2, TAU } from '../../show/util.ts';
import { blocks, col, data, dotText, frame, lin, say, seg3, tag, type P3 } from './kit.ts';
import { HaulPlate, type Draw } from './plate.ts';
import { countOnsets, lastOnset } from './util.ts';

const NX = 49, NZ = 46, DZ = 1.45, XW = 26, ZMAX = NZ * DZ;

export default class Survey extends HaulPlate {
  horizon = 470;
  info() { return { no: '04', name: 'Terrain Survey', sub: 'SURFACE PASS  //  MOON II  //  ALT 340 M  //  LIDAR MAPPING', log: 'LIDAR SWATH 2.4 KM  //  ORE SIGNATURE RISING  //  TERRAIN FOLLOW ON  //  GROUND TRACK 042  //  SURVEY GRID 7 OF 12  //  ' }; }
  override groundUniforms(): Record<string, THREE.IUniform> { return { uHz: { value: 470 }, uTr: { value: 0 } }; }
  /** The flight camera at time t (the sky shader needs its horizon before the terrain is drawn). */
  setCam(d: Draw) {
    const au = this.ctx.audio, t = d.f.t, cam = this.cam;
    const kAge = t - lastOnset(au, 'kick', t, .5), jolt = kAge < .3 ? Math.exp(-kAge * 12) : 0;
    const roll = .07 * Math.sin(t * .5) + .05 * (clamp(au.env('bass', t)) - .4), pitch = .16 + .01 * Math.sin(t * .7) - .012 * jolt;
    cam.dist = 0; cam.focal = 1000; cam.cx = 960; cam.cy = 360; cam.near = .3; cam.fogNear = 12; cam.fogFar = ZMAX;
    cam.yaw = .05 * Math.sin(t * .23); cam.pitch = -pitch; cam.roll = roll; cam.target = [0, 3.4, 0];
    const hz = cam.project([0, 0, 900]);
    this.horizon = hz ? clamp(hz[1], 160, 940) : 470;
    return { jolt, roll, pitch };
  }
  override groundFrame(d: Draw, u: Record<string, THREE.IUniform>) { this.setCam(d); u.uHz!.value = this.horizon; u.uTr!.value = d.s.transit ? 1 : 0; }
  override groundGlsl() {
    return /* glsl */ `
      uniform float uHz, uTr;
      vec3 plate(vec2 p) {
        if (p.x < 58.0 || p.x > 1862.0 || p.y < 152.0 || p.y > 948.0) return vec3(0.0);
        float above = uHz - p.y;
        vec3 c = vec3(0.0);
        // horizon glow
        c += mix(H_CYAN, H_VIOLET, uTr) * 0.35 * exp(-abs(above) / 26.0);
        c += H_BLUE * 0.06 * exp(-max(0.0, above) / 220.0) * step(0.0, above);
        if (above > 0.0) {
          // stars
          vec2 cell = floor(p / 3.0);
          c += H_ICE * step(0.998, hash12(cell)) * 0.45;
          // gas giant on the horizon: banded disc and its ring
          vec2 g = p - vec2(1320.0, uHz + 30.0);
          float r = length(g);
          float disc = 1.0 - smoothstep(279.0, 281.0, r);
          float band = pxLine(abs(fract(g.y / 22.0 + 0.1 * sin(g.x / 140.0 + t * 0.2)) - 0.5) * 22.0, 0.6, 1.6);
          float limb = pxLine(abs(r - 280.0), 0.8, 2.0);
          c = mix(c, H_VOID, disc * 0.9);
          c += H_TEAL * disc * (band * 0.28 + 0.04) + H_CYAN * limb * 0.9;
          vec2 e = vec2(g.x, (g.y + 10.0) * 4.2);
          float rr = length(e);
          float ring = pxLine(abs(rr - 430.0), 0.8, 2.2) + pxLine(abs(rr - 470.0), 0.6, 1.6) * 0.6;
          c += H_CYAN * ring * 0.7 * (g.y > -10.0 || r > 280.0 ? 1.0 : 0.0);
        }
        return c;
      }`;
  }

  draw(d: Draw) {
    const { f, lb, c, th, s } = d, au = this.ctx.audio, t = f.t, cam = this.cam;
    const on = d.on(2), tr = s.transit, speed = tr ? 15 : 7.5;
    const { jolt, roll, pitch } = this.setCam(d);
    const ph = (t * speed) % DZ;
    const height = (x: number, z: number) => {
      const tau = t - (ZMAX - z) / speed, ax = Math.abs(x) / XW;
      const band = 2 + ax * 56, v = Math.pow(clamp(au.mel(tau, band)), 1.5);
      const ridge = fbm2(x * .12, (z + t * speed) * .08, 3, 7) * 1.6;
      return (v * 6.5 + ridge + .4) * (.12 + .88 * Math.pow(ax, .8));
    };
    const P: P3[][] = [];
    for (let j = 0; j < NZ; j++) {
      const z = j * DZ - ph + 1, row: P3[] = [];
      for (let i = 0; i < NX; i++) { const x = -XW + i / (NX - 1) * XW * 2; row.push([x, height(x, z), z]); }
      P.push(row);
    }
    const base = tr ? 'violet' : 'cyan';
    for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) {
      const p = P[j]![i]!, hot = p[1] > 4.2;
      const k = lin(hot ? 'yellow' : base, (hot ? 1.5 : 1) * (1 + .6 * th));
      if (i + 1 < NX) seg3(lb, cam, p, P[j]![i + 1]!, 1.3, k, on);
      if (j + 1 < NZ) seg3(lb, cam, p, P[j + 1]![i]!, 1, lin(base, .8 + .5 * th), on * .8);
    }
    // flight line markers on the corridor floor, one per beat
    for (let b = 0; b < 10; b++) {
      const z = (Math.ceil(f.beat) + b - f.beat) * 60 / Math.max(40, au.bpm) * speed + 2;
      if (z > ZMAX) break;
      seg3(lb, cam, [-.8, .3, z], [.8, .3, z], 2, lin('yellow', 1.4), on * cam.fog(z));
    }

    // ------------------------------------------------ the flight HUD
    c.globalAlpha = on;
    frame(c, 56, 150, 1808, 800, { name: 'Survey Camera', no: 'A' });
    const cx = 960, cy = 520;
    c.save();
    c.translate(cx, cy); c.rotate(-roll);
    c.strokeStyle = col('ice', .9); c.fillStyle = col('ice', .9); c.lineWidth = 2;
    for (let deg = -20; deg <= 20; deg += 5) {
      if (!deg) continue;
      const y = (deg + (pitch - .16) * 57) * 14 - 0;
      const w = deg % 10 === 0 ? 150 : 90;
      c.globalAlpha = on * (tr && Math.floor(f.beat) % 2 === 0 ? 1 : .75);
      c.beginPath(); c.moveTo(-w, y); c.lineTo(-40, y); c.moveTo(40, y); c.lineTo(w, y);
      c.moveTo(-w, y); c.lineTo(-w, y + (deg > 0 ? 10 : -10)); c.moveTo(w, y); c.lineTo(w, y + (deg > 0 ? 10 : -10)); c.stroke();
      data(c, String(Math.abs(deg)), w + 12, y + 5, 13, { color: col('ice', .9) });
    }
    c.globalAlpha = on;
    // flight path marker
    const fy = -40 * jolt;
    c.strokeStyle = col('yellow'); c.lineWidth = 2.5;
    c.beginPath(); c.arc(0, fy, 14, 0, TAU); c.moveTo(-14, fy); c.lineTo(-44, fy); c.moveTo(14, fy); c.lineTo(44, fy); c.moveTo(0, fy - 14); c.lineTo(0, fy - 28); c.stroke();
    c.restore();
    // heading tape
    const hdg = (42 + t * 1.6 + 6 * Math.sin(t * .23)) % 360;
    c.save(); c.beginPath(); c.rect(660, 170, 600, 50); c.clip();
    for (let k = -40; k <= 40; k++) {
      const v = Math.floor(hdg) + k, x = 960 + (v - hdg) * 14;
      c.fillStyle = col('cyan', .9); c.fillRect(x, 196, 1.5, v % 5 === 0 ? 14 : 7);
      if (v % 10 === 0) data(c, String(((v % 360) + 360) % 360).padStart(3, '0'), x, 190, 13, { color: col('cyan'), align: 'center' });
    }
    c.restore();
    c.fillStyle = col('yellow'); c.beginPath(); c.moveTo(960, 214); c.lineTo(952, 226); c.lineTo(968, 226); c.closePath(); c.fill();
    // speed (left) and altitude (right) tapes
    const tape = (x: number, v: number, step: number, label: string, fmt: (n: number) => string, right: boolean) => {
      c.save(); c.beginPath(); c.rect(x - 70, 300, 140, 440); c.clip();
      for (let k = -12; k <= 12; k++) {
        const n = Math.round(v / step) + k, y = 520 - (n * step - v) / step * 34;
        c.fillStyle = col('cyan', .8); c.fillRect(right ? x - 60 : x + 40, y, 20, 1.5);
        if (n % 2 === 0) data(c, fmt(n * step), right ? x - 30 : x + 30, y + 5, 14, { color: col('cyan'), align: right ? 'left' : 'right' });
      }
      c.restore();
      c.strokeStyle = col('ice'); c.lineWidth = 2; c.strokeRect(x - 66, 500, 132, 40);
      c.fillStyle = col('void', .85); c.fillRect(x - 65, 501, 130, 38);
      say(c, fmt(v), x, 528, 16, { color: col('ice'), align: 'center' });
      data(c, label, x, 290, 13, { color: col('cyan', .75), align: 'center', track: 2 });
    };
    const mach = (tr ? 3.1 : 1.4) + .5 * f.a.rms, alt = 340 + 60 * Math.sin(t * .4) - 30 * clamp(au.env('bass', t));
    tape(250, mach, .1, 'MACH', n => n.toFixed(1), false);
    tape(1670, alt, 10, 'ALT M', n => String(Math.round(n)).padStart(4, '0'), true);
    // radar altimeter + survey counters
    data(c, 'RADAR ALT', 960, 800, 13, { color: col('cyan', .75), align: 'center', track: 2 });
    dotText(c, String(Math.round(alt - height(0, 4) * 20)).padStart(4, '0'), 960, 812, 7, col('ice'), col('cyan', .05), { align: 'center' });
    const beats = Math.floor(f.beat - au.beatAt(this.ctx.start) + 1e-6);
    data(c, 'CELLS MAPPED', 96, 830, 13, { color: col('cyan', .75), track: 2 });
    dotText(c, String(Math.max(0, beats) * 16 + 1024).padStart(5, '0'), 96, 842, 6, col('yellow'), col('yellow', .05));
    data(c, 'ORE DENSITY', 1520, 830, 13, { color: col('cyan', .75), track: 2 });
    blocks(c, 1520, 846, 312, 18, 16, clamp(au.env('mid', t) * 1.2), { gap: 2, k: 'teal' });
    data(c, `SNARE MARKS ${String(countOnsets(au, 'snare', this.ctx.start, t)).padStart(3, '0')}`, 1520, 900, 13, { color: col('cyan'), track: 2 });
    if (tr) tag(c, 'Throttle open', 960, 880, 15, 'violet', { solid: .5 + .5 * (Math.floor(f.beat) % 2 === 0 ? 1 : 0) });
    say(c, 'Moon II', 96, 930, 13, { color: col('cyan', .6) });
    c.globalAlpha = 1;
  }
}
