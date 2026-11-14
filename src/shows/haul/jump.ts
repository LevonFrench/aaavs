// 06 JUMP — "TRANSIT" (drop). The drive fires. A star-streak tunnel (shader) races past; inside it a wireframe lattice
// tunnel rolls with the bass, and a ring gate arrives on every beat, passing the camera exactly on the beat: downbeat gates
// are larger and white, backbeat gates (the snare) yellow. The HUD stays out of the way: a rotating reticle ringed by the
// spectrum, velocity as a fraction of light in dot-matrix, the gates passed (a beat counter) and the bar count. It opens
// at full power on its first frame; the drop impact (flash, punch-in, shake) comes from the shared post.
import type * as THREE from 'three';
import { clamp, TAU } from '../../show/util.ts';
import { col, data, dotText, frame, lin, say, seg3, tag, type P3 } from './kit.ts';
import { HaulPlate, type Draw } from './plate.ts';
import { lastOnset } from './util.ts';

export default class Jump extends HaulPlate {
  speed = 1;
  info() { return { no: '06', name: 'Transit', sub: 'JUMP DRIVE ENGAGED  //  CORRIDOR 7  //  GATE CHAIN LOCKED TO CLOCK  //  ALL HANDS SECURE', log: 'IN TRANSIT  //  GATE CHAIN NOMINAL  //  FIELD STABLE  //  HULL STRESS NOMINAL  //  ETA HOME FALLING  //  ' }; }
  override groundUniforms(): Record<string, THREE.IUniform> { return { uSp: { value: 1 }, uImp: { value: 0 } }; }
  override groundFrame(d: Draw, u: Record<string, THREE.IUniform>) { this.speed = .55 + .9 * clamp(d.f.a.rms * 1.3) + .6 * d.s.impact; u.uSp!.value = this.speed; u.uImp!.value = d.s.impact; }
  override groundGlsl() {
    return /* glsl */ `
      uniform float uSp, uImp;
      vec3 plate(vec2 p) {
        vec2 q = p - vec2(960.0, 540.0);
        float r = length(q), a = atan(q.y, q.x);
        float bins = 540.0, b = floor((a / TAU + 0.5) * bins);
        float h = hash12(vec2(b, 1.7)), h2 = hash12(vec2(b, 9.3));
        float z = fract(h - t * uSp * (0.25 + 0.5 * h2));
        float rr = pow(z, 2.2) * 1400.0, len = 30.0 + 260.0 * z * z;
        float aw = abs(fract((a / TAU + 0.5) * bins) - 0.5);
        float streak = smoothstep(rr - len, rr, r) * (1.0 - smoothstep(rr, rr + 6.0, r)) * (1.0 - smoothstep(0.08, 0.3, aw * (1.0 + r / 600.0)));
        vec3 c = mix(H_VIOLET, h > 0.7 ? H_ICE : H_CYAN, h2) * streak * (0.4 + 1.6 * z) * step(0.35, h2);
        c += H_VIOLET * 0.5 * exp(-r / 220.0) + H_ICE * 1.6 * exp(-r / 40.0);
        c += H_ICE * uImp * 0.6 * exp(-r / 500.0);
        return c;
      }`;
  }

  draw(d: Draw) {
    const { f, lb, c, th, s } = d, au = this.ctx.audio, t = f.t, cam = this.cam, { start, end } = this.ctx;
    const on = d.on(2), beatLen = 60 / Math.max(40, au.bpm), bpb = au.beatsPerBar || 4;
    cam.dist = 0; cam.focal = 900; cam.cx = 960; cam.cy = 540; cam.near = .4; cam.fogNear = 30; cam.fogFar = 95;
    cam.yaw = 0; cam.pitch = 0; cam.roll = t * .18 + .25 * (clamp(au.env('bass', t)) - .4); cam.target = [0, 0, 0];
    const GS = 16 / beatLen; // gate approach speed: a gate travels 16 units per beat
    // lattice tunnel
    for (let k = 0; k < 16; k++) {
      const a = k / 16 * TAU, R = 6.5;
      seg3(lb, cam, [Math.cos(a) * R, Math.sin(a) * R, 1], [Math.cos(a) * R, Math.sin(a) * R, 95], 1.2, lin(k % 4 ? 'violet' : 'cyan', 1.2 + th), on * .7);
    }
    const ph = (t * GS / 4) % 8;
    for (let z = 8 - ph; z < 95; z += 8) for (let k = 0; k < 16; k++) {
      const a0 = k / 16 * TAU, a1 = (k + 1) / 16 * TAU, R = 6.5;
      seg3(lb, cam, [Math.cos(a0) * R, Math.sin(a0) * R, z], [Math.cos(a1) * R, Math.sin(a1) * R, z], 1, lin('violet', 1.1), on * .55);
    }
    // ring gates: one per beat, passing the camera on the beat
    const b0 = Math.floor(f.beat);
    for (let i = 0; i <= 6; i++) {
      const bi = b0 + i, tb = au.timeOfBeat(bi), z = (tb - t) * GS + .6;
      if (z < .45 || z > 95) continue;
      const inBar = ((bi % bpb) + bpb) % bpb, down = inBar === 0, back = bpb === 4 ? inBar === 1 || inBar === 3 : inBar % 2 === 1;
      const R = down ? 5.4 : 4.6, n = 8, rot0 = bi * .39, near = clamp(1 - z / 60);
      const k = lin(down ? 'ice' : back ? 'yellow' : 'cyan', (1.1 + 2.2 * near) * (1 + .5 * th));
      const pt = (j: number, r: number): P3 => { const a = rot0 + j / n * TAU; return [Math.cos(a) * r, Math.sin(a) * r, z]; };
      for (let j = 0; j < n; j++) {
        seg3(lb, cam, pt(j, R), pt(j + 1, R), down ? 3 : 2.2, k, on);
        seg3(lb, cam, pt(j, R * .82), pt(j + 1, R * .82), 1.2, k, on * .8);
        seg3(lb, cam, pt(j, R * .82), pt(j + .5, R), 1, k, on * .7);
        seg3(lb, cam, pt(j + .5, R), pt(j + 1, R * .82), 1, k, on * .7);
      }
      if (down) for (let j = 0; j < 4; j++) { const a = rot0 + j / 4 * TAU + TAU / 16; seg3(lb, cam, [Math.cos(a) * R, Math.sin(a) * R, z], [Math.cos(a) * (R + 1.2), Math.sin(a) * (R + 1.2), z], 3, k, on); }
    }
    // the gate just passed: a white rim flash at the frame edge
    const lastB = au.timeOfBeat(b0), pass = Math.exp(-(t - lastB) * 9);
    // ------------------------------------------------ HUD
    c.globalAlpha = on;
    frame(c, 56, 150, 1808, 800, { name: 'Forward View', no: 'A', k: 'violet' });
    if (pass > .05) { c.strokeStyle = col('ice', pass * .8); c.lineWidth = 10 * pass; c.strokeRect(70, 164, 1780, 772); }
    // reticle with its spectrum ring
    const rr = 120, rotR = t * .4;
    c.save(); c.translate(960, 540);
    c.strokeStyle = col('ice', .85); c.lineWidth = 1.5;
    c.beginPath(); c.arc(0, 0, rr, 0, TAU); c.stroke();
    for (let k = 0; k < 4; k++) { const a = rotR + k * TAU / 4; c.beginPath(); c.moveTo(Math.cos(a) * (rr - 18), Math.sin(a) * (rr - 18)); c.lineTo(Math.cos(a) * (rr + 18), Math.sin(a) * (rr + 18)); c.stroke(); }
    for (let i = 0; i < 64; i++) {
      const a = -Math.PI / 2 + i / 64 * TAU, v = Math.pow(clamp(au.mel(t, i < 32 ? i * 2 : (63 - i) * 2)), 1.5);
      c.strokeStyle = col(v > .8 ? 'yellow' : 'violet', .5 + .5 * v); c.lineWidth = 4;
      c.beginPath(); c.moveTo(Math.cos(a) * (rr + 8), Math.sin(a) * (rr + 8)); c.lineTo(Math.cos(a) * (rr + 12 + v * 50), Math.sin(a) * (rr + 12 + v * 50)); c.stroke();
    }
    c.restore();
    // readouts
    const vel = clamp(.91 + .08 * f.a.rms + .01 * s.impact, 0, .999);
    data(c, 'VELOCITY  C', 96, 214, 13, { color: col('violet'), track: 2 });
    dotText(c, vel.toFixed(3), 96, 226, 10, col('ice'), col('violet', .07));
    const gates = Math.max(0, Math.floor(f.beat - au.beatAt(start) + 1e-6));
    data(c, 'GATES PASSED', 1824, 214, 13, { color: col('violet'), track: 2, align: 'right' });
    dotText(c, String(gates).padStart(4, '0'), 1824, 226, 10, col('ice'), col('violet', .07), { align: 'right' });
    const bar = Math.floor(au.songBarAt(t) - au.songBarAt(start) + 1e-6) + 1, bars = Math.max(1, Math.round(au.songBarAt(end) - au.songBarAt(start)));
    data(c, 'CORRIDOR', 96, 870, 13, { color: col('violet'), track: 2 });
    say(c, `Bar ${String(bar).padStart(2, '0')} / ${String(bars).padStart(2, '0')}`, 96, 904, 22, { color: col('ice') });
    const kAge = t - lastOnset(au, 'kick', t, .5);
    data(c, 'FIELD', 1824, 870, 13, { color: col('violet'), track: 2, align: 'right' });
    say(c, `${(9.8 + .6 * Math.exp(-kAge * 6)).toFixed(2)} T`, 1824, 904, 22, { color: col('ice'), align: 'right' });
    tag(c, 'Transit', 960 - 70, 880, 20, 'violet', { solid: .7 + .3 * pass });
    c.globalAlpha = 1;
  }
}
