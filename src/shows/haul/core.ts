// 05 CORE — "DRIVE CORE" (build). The jump drive spools up across the window. Centre: the core column inside eight
// wireframe torus coils; the coils spin faster as the charge climbs, field helices multiply around the column, the kick
// throws the coils outward and the snare lights one coil yellow in turn. Left: the charge, a 24-block column filling to
// 100 % on the window's last beat, and six coil temperatures (bands). Right: the countdown in big dot-matrix bars to the
// cut, switching to beats on the last bar, landing on 00 on the final beat and holding it, with JUMP lit (the zero
// event); exact seconds to the cut beneath it. If a drop follows, the console collapses to a line on that last beat.
import type * as THREE from 'three';
import { clamp, ease, pulse, TAU } from '../../show/util.ts';
import { blocks, col, data, dotText, frame, lin, rot, say, seg3, tag, type P3 } from './kit.ts';
import { HaulPlate, type Draw } from './plate.ts';
import { countOnsets, lastOnset } from './util.ts';

export default class Core extends HaulPlate {
  charge = 0;
  info() { return { no: '05', name: 'Drive Core', sub: 'JUMP DRIVE  //  SPOOL SEQUENCE  //  FIELD COILS 1-8  //  CONTAINMENT NOMINAL', log: 'SPOOL SEQUENCE ACTIVE  //  COIL SYNC LOCKED TO CLOCK  //  CONTAINMENT HOLDING  //  NAV SOLUTION LOADED  //  CREW SECURED  //  ' }; }
  override groundUniforms(): Record<string, THREE.IUniform> { return { uCh: { value: 0 } }; }
  chargeAt(t: number) {
    const au = this.ctx.audio, b0 = au.songBarAt(this.ctx.start), bars = Math.max(1, au.songBarAt(this.ctx.end) - b0);
    return this.hot ? 1 : clamp((au.songBarAt(t) - b0) / Math.max(.5, bars - 1 / (au.beatsPerBar || 4)));
  }
  override groundFrame(d: Draw, u: Record<string, THREE.IUniform>) { this.charge = this.chargeAt(d.f.t); u.uCh!.value = this.charge; }
  override groundGlsl() {
    return /* glsl */ `
      uniform float uCh;
      vec3 plate(vec2 p) {
        float dx = abs(p.x - 960.0), dy = abs(p.y - 560.0);
        float beam = exp(-dx / (6.0 + 22.0 * uCh)) * (1.0 - smoothstep(330.0, 420.0, dy));
        float glow = exp(-length(vec2(dx, dy * 0.7)) / (90.0 + 160.0 * uCh));
        float flick = 0.85 + 0.15 * sin(t * 40.0 + p.y * 0.05);
        return (H_CYAN * beam * (0.25 + 0.9 * uCh) * flick + H_BLUE * glow * (0.15 + 0.4 * uCh)) * (1.0 + 0.6 * uThump);
      }`;
  }

  draw(d: Draw) {
    const { f, lb, c, th } = d, au = this.ctx.audio, t = f.t, { start, end } = this.ctx, cam = this.cam;
    const on = d.on(2);
    const b0 = au.songBarAt(start), b1 = au.songBarAt(end), bars = Math.max(1, b1 - b0), el = au.songBarAt(t) - b0;
    const beatsLeft = Math.max(0, au.beatAt(end) - f.beat), barsLeft = Math.max(0, b1 - au.songBarAt(t));
    const ch = this.charge, chE = ease.inOutCubic(ch);
    const zero = beatsLeft <= 1 + 1e-6;
    cam.dist = 25 - 3 * chE; cam.focal = 1100; cam.cx = 960; cam.cy = 560; cam.near = .5; cam.fogNear = 20; cam.fogFar = 45;
    cam.yaw = t * .12; cam.pitch = .32; cam.target = [0, 0, 0];
    const kAge = t - lastOnset(au, 'kick', t, .5), kick = kAge < .5 ? Math.exp(-kAge * 8) : 0;
    const sn = countOnsets(au, 'snare', start, t), sAge = t - lastOnset(au, 'snare', t, .4);
    // core column
    for (let k = 0; k < 12; k++) { const a = k / 12 * TAU, r = .55; seg3(lb, cam, [Math.cos(a) * r, -5.4, Math.sin(a) * r], [Math.cos(a) * r, 5.4, Math.sin(a) * r], 1.2, lin('ice', 1 + 1.5 * ch + th), on * .8); }
    for (let y = -5.4; y <= 5.41; y += .9) for (let k = 0; k < 12; k++) { const a0 = k / 12 * TAU, a1 = (k + 1) / 12 * TAU; seg3(lb, cam, [Math.cos(a0) * .55, y, Math.sin(a0) * .55], [Math.cos(a1) * .55, y, Math.sin(a1) * .55], 1, lin('cyan', 1.2), on * .7); }
    // eight coils
    for (let i = 0; i < 8; i++) {
      const y = -4.2 + i * 1.2, R = 3.1 + .35 * Math.sin(i * 1.7) + .25 * kick, w = (.4 + 4.5 * chE) * (i % 2 ? -1 : 1);
      const spin = t * w + i, tilt = .12 * (i % 2 ? 1 : -1), lit = sAge < .35 && sn % 8 === i;
      const k = lin(lit ? 'yellow' : i / 8 < ch ? 'cyan' : 'dim', (lit ? 2.6 : 1.2) * (1 + .5 * th));
      const pt = (a: number, rr: number, h: number): P3 => { const q = rot([Math.cos(a) * rr, h, Math.sin(a) * rr], spin, tilt); return [q[0], q[1] + y, q[2]]; };
      for (const [rr, h] of [[R - .3, 0], [R + .3, 0], [R, .22], [R, -.22]] as const) { let prev = pt(0, rr, h); for (let s = 1; s <= 48; s++) { const p = pt(s / 48 * TAU, rr, h); seg3(lb, cam, prev, p, rr === R ? 1 : 1.6, k, on); prev = p; } }
      for (let s = 0; s < 16; s++) { const a = s / 16 * TAU; seg3(lb, cam, pt(a, R - .3, 0), pt(a, R, .22), 1, k, on * .8); seg3(lb, cam, pt(a, R, .22), pt(a, R + .3, 0), 1, k, on * .8); seg3(lb, cam, pt(a, R + .3, 0), pt(a, R, -.22), 1, k, on * .8); seg3(lb, cam, pt(a, R, -.22), pt(a, R - .3, 0), 1, k, on * .8); }
    }
    // field helices: more of them as the charge climbs
    const nh = 2 + Math.floor(ch * 6);
    for (let h = 0; h < nh; h++) {
      let prev: P3 | null = null;
      for (let s = 0; s <= 90; s++) {
        const u = s / 90, y = -5 + u * 10, a = u * TAU * 3 + t * (1 + 6 * chE) + h / nh * TAU, r = 1.3 + .4 * Math.sin(u * 9 + t);
        const p: P3 = [Math.cos(a) * r, y, Math.sin(a) * r];
        if (prev) seg3(lb, cam, prev, p, 1.4, lin(h % 2 ? 'teal' : 'cyan', 1.2 + 1.2 * ch), on * (.4 + .6 * ch));
        prev = p;
      }
    }
    // the zero flash: a ring out from the core
    const zt = au.timeOfBeat(Math.ceil(au.beatAt(end) - 1 - 1e-6)), zp = pulse(t, zt, .25);
    if (zero && zp > .02) for (let s = 0; s < 64; s++) { const a0 = s / 64 * TAU, a1 = (s + 1) / 64 * TAU, r = 3 + (t - zt) * 30; seg3(lb, cam, [Math.cos(a0) * r, 0, Math.sin(a0) * r], [Math.cos(a1) * r, 0, Math.sin(a1) * r], 4, lin('ice', 3 * zp), zp); }

    // ------------------------------------------------ panels
    c.globalAlpha = on;
    frame(c, 56, 150, 360, 800, { name: 'Charge', no: 'A' });
    blocks(c, 96, 196, 120, 600, 24, ch, { vertical: true, gap: 4, hot: .84 });
    data(c, 'SPOOL', 236, 214, 13, { color: col('cyan', .75), track: 2 });
    dotText(c, `${String(Math.round(ch * 100)).padStart(3, '0')}`, 236, 226, 7, col(ch >= 1 ? 'yellow' : 'ice'), col('cyan', .05));
    data(c, '%', 236 + 3 * 42, 270, 14, { color: col('cyan') });
    data(c, 'COIL TEMPS', 236, 330, 13, { color: col('cyan', .75), track: 2 });
    for (let i = 0; i < 6; i++) { blocks(c, 236 + i * 26, 344, 18, 220, 12, clamp(au.mel(t, 6 + i * 9) * (.4 + .6 * ch)), { vertical: true, gap: 2, k: 'teal' }); data(c, String(i + 1), 241 + i * 26, 584, 12, { color: col('cyan', .7) }); }
    data(c, 'CONTAINMENT', 236, 640, 13, { color: col('cyan', .75), track: 2 });
    say(c, 'Holding', 236, 668, 16, { color: col('teal') });
    data(c, 'FIELD', 236, 720, 13, { color: col('cyan', .75), track: 2 });
    say(c, `${(1.2 + 8.6 * chE + .3 * f.a.rms).toFixed(2)} T`, 236, 748, 16, { color: col('ice') });
    data(c, 'COILS SYNCED', 236, 800, 13, { color: col('cyan', .75), track: 2 });
    say(c, `${Math.min(8, Math.floor(ch * 8 + 1e-6))} / 8`, 236, 828, 16, { color: col('ice') });
    // countdown
    frame(c, 1424, 150, 440, 800, { name: zero ? 'Jump' : 'Jump In', no: 'B', k: zero ? 'yellow' : 'cyan' });
    const lastBar = barsLeft <= 1 + 1e-6;
    const n = zero ? 0 : lastBar ? Math.ceil(beatsLeft - 1 - 1e-6) : Math.ceil(barsLeft - 1e-6);
    data(c, zero ? 'DRIVE ENGAGED' : lastBar ? 'BEATS' : 'BARS', 1460, 210, 15, { color: col(zero ? 'yellow' : 'cyan', .85), track: 3 });
    dotText(c, String(n).padStart(2, '0'), 1460, 236, 26, col(zero ? 'yellow' : lastBar ? 'ice' : 'cyan'), col('cyan', .05), { glow: zero ? 18 : 0 });
    data(c, 'T-MINUS', 1460, 470, 13, { color: col('cyan', .75), track: 2 });
    say(c, `${Math.max(0, end - t).toFixed(2)} S`, 1460, 504, 26, { color: col('ice') });
    data(c, 'TEMPO', 1460, 560, 13, { color: col('cyan', .75), track: 2 });
    say(c, `${au.bpm.toFixed(1)} BPM`, 1460, 590, 18, { color: col('ice') });
    for (let i = 0; i < 16; i++) {
      const done = i < Math.floor(el * (au.beatsPerBar || 4) / (bars * (au.beatsPerBar || 4)) * 16 + 1e-6);
      c.fillStyle = col(done ? 'yellow' : 'cyan', done ? .9 : .12); c.fillRect(1460 + (i % 8) * 46, 630 + Math.floor(i / 8) * 34, 40, 26);
    }
    if (zero) tag(c, 'Jump', 1460, 740, 34, 'yellow', { solid: Math.floor(f.beat * 4) % 2 ? 1 : .6 });
    else data(c, `SEQUENCE ${String(Math.floor(el) + 1).padStart(2, '0')} / ${String(Math.round(bars)).padStart(2, '0')}`, 1460, 760, 15, { color: col('cyan'), track: 2 });
    say(c, 'Augur drive', 1840, 930, 12, { color: col('cyan', .6), align: 'right' });
    c.globalAlpha = 1;
  }
}
