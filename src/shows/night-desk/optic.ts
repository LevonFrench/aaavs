// 09 OPTIC — "OPTIC FEED" (build). A long lens on a tripod, patched to the desk. Left: the feed, a grainy green view of
// a hall with pillars sliding past (cold blue in a break). Over it the large reticle is a set of broken white arcs: one
// arc at first, another for every eighth of the window, each thicker and steadier than the last, turning against each
// other with the bass; the newest arc flickers on the hats until the next one arrives. A ring of pea ticks round the
// reticle is the spectrum. A small tracking reticle wanders and converges on the centre as confidence climbs; the snare
// snaps its brackets. The feed carries its own REC mark and timecode. Right: confidence, the gyro (a spiral that spins
// with the level, left and right tapes), and the count to lock in bars, then beats. Payoff: the hold dot and LOCK HELD on
// the last beat.
import type * as THREE from 'three';
import { clamp, hash, noise1, TAU } from '../../show/util.ts';
import { col, countOnsets, data, frame, head, lastOnset, led, lin, ring, timecode } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const FX = 72, FY = 112, FW = 1308, FH = 874, CX = FX + FW / 2, CY = FY + FH / 2;

export default class Optic extends DeskPlate {
  info() { return { no: '09', name: 'Optic Feed', jp: '映像', tube: 'green' as const, log: 'LONG LENS ON STATION  //  STABILISER RUNNING  //  SUBJECT IN FRAME  //  HOLD FOR CONFIRMATION  //  TAPE ROLLING  //  ' }; }
  override groundUniforms(): Record<string, THREE.IUniform> { return { uBlue: { value: 0 } }; }
  override groundFrame(d: Draw, u: Record<string, THREE.IUniform>) { u.uBlue!.value = d.s.role === 'break' || d.s.role === 'breakdown' ? 1 : 0; }
  override groundGlsl() {
    return /* glsl */ `
      uniform float uBlue;
      vec3 plate(vec2 p) {
        vec2 q = (p - vec2(${FX}.0, ${FY}.0)) / vec2(${FW}.0, ${FH}.0);
        if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) return vec3(0.0);
        vec2 g = q - 0.5;
        float depth = 1.0 / (abs(g.y) * 2.2 + 0.22);
        float pill = smoothstep(0.30, 0.34, abs(fract(g.x * depth * 1.5 + t * 0.03) - 0.5)) * smoothstep(0.03, 0.12, abs(g.y));
        float grain = hash12(floor(p / 3.0) + floor(t * 24.0) * 7.0);
        float v = 0.035 + 0.12 * pill * (0.3 + abs(g.y) * 1.6) + 0.05 * grain;
        v *= smoothstep(0.78, 0.25, length(g * vec2(1.0, 1.4))) * (0.75 + 0.25 * step(1.5, mod(p.y, 3.0)));
        return mix(N_GREEN, N_BLUE * 1.3, uBlue) * v * (1.0 + 0.45 * uThump);
      }`;
  }

  draw(d: Draw) {
    const { f, lb, c, au, t, th } = d, { start } = this.ctx;
    const conf = d.zero ? 1 : d.prog * .96, nArcs = 1 + Math.min(7, Math.floor(conf * 8));
    const hats = countOnsets(au, 'hat', start, t), sn = Math.exp(-(t - lastOnset(au, 'snare', t)) * 5), spin = t * .35 + .6 * f.a.bass;
    // ------------------------------------------------ the reticle: arcs multiply with confidence
    for (let j = 0; j < nArcs; j++) {
      const r = 92 + j * 34, newest = j === nArcs - 1 && !d.zero, a = newest ? (hash(hats, j) < .5 ? .3 : .9) : .95;
      const w = 1.4 + 2.4 * conf * (1 - j / 12), dir = j % 2 ? -1 : 1, span = TAU / 3 * (.3 + .55 * conf);
      for (let m = 0; m < 3; m++) { const a0 = dir * spin * (1 + j * .12) + m * TAU / 3 + j * .5; ring(lb, CX, CY, r, a0, a0 + span, w, lin('white', 1.15 + .7 * th), a, 14); }
    }
    for (let k = 0; k < 72; k++) {
      const an = k / 72 * TAU - Math.PI / 2, v = Math.pow(au.mel(t, Math.abs(k - 36) / 36 * 62), 1.4);
      lb.seg2(CX + Math.cos(an) * 372, CY + Math.sin(an) * 372, CX + Math.cos(an) * (380 + 46 * v), CY + Math.sin(an) * (380 + 46 * v), 2, lin('pea', 1.2), .9);
    }
    lb.seg2(CX - 60, CY, CX - 16, CY, 1.5, lin('white', 1.3), .9); lb.seg2(CX + 16, CY, CX + 60, CY, 1.5, lin('white', 1.3), .9);
    lb.seg2(CX, CY - 60, CX, CY - 16, 1.5, lin('white', 1.3), .9); lb.seg2(CX, CY + 16, CX, CY + 60, 1.5, lin('white', 1.3), .9);
    // the tracking reticle: wanders, then converges
    const tx = CX + 300 * noise1(t * .45, 3) * (1 - conf), ty = CY + 190 * noise1(t * .45, 9) * (1 - conf);
    for (let m = 0; m < 4; m++) ring(lb, tx, ty, 36, m * TAU / 4 + .25 - t, m * TAU / 4 + 1.2 - t, 2, lin('green', 1.5), 1, 8);
    { const b = 52 + 22 * sn; c.strokeStyle = col('white', .5 + .5 * sn); c.lineWidth = 2.5; c.beginPath();
      for (const [ux, uy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) { c.moveTo(tx + ux * b, ty + uy * (b - 16)); c.lineTo(tx + ux * b, ty + uy * b); c.lineTo(tx + ux * (b - 16), ty + uy * b); }
      c.stroke(); }
    data(c, `TRK ${String(Math.round(Math.hypot(tx - CX, ty - CY))).padStart(3, '0')}`, tx + 64, ty - 44, 14, { color: col('green') });
    if (d.zero) { c.fillStyle = col('red'); c.beginPath(); c.arc(CX, CY, 10, 0, TAU); c.fill(); }
    // ------------------------------------------------ the feed's own marks
    if (f.beatPhase < .5) { c.fillStyle = col('red'); c.beginPath(); c.arc(FX + 38, FY + 44, 8, 0, TAU); c.fill(); }
    data(c, 'REC', FX + 56, FY + 51, 20, { color: col('white') });
    data(c, `ZOOM x${(1 + 3 * conf).toFixed(1)}`, FX + FW - 28, FY + 51, 18, { color: col('white'), align: 'right' });
    data(c, timecode(t), FX + FW - 28, FY + FH - 28, 26, { color: col('white'), align: 'right' });
    data(c, `ARCS ${nArcs}   HOLD ${d.zero ? 'ON' : 'OFF'}`, FX + 28, FY + FH - 28, 18, { color: col('white', .9) });
    frame(c, FX, FY, FW, FH, { title: 'Optic', jp: '映像' });

    // ------------------------------------------------ right: confidence, gyro, the count to lock
    frame(c, 1420, 112, 452, 250, { title: 'Confidence', jp: '確認' });
    led(c, String(d.zero ? 100 : Math.floor(conf * 100)).padStart(3, ' '), 1446, 148, 70);
    data(c, '%', 1584, 216, 26, { color: col('amber') });
    data(c, `ARCS 0${nArcs} / 08`, 1846, 176, 16, { color: col('green'), align: 'right' });
    for (let i = 0; i < 8; i++) { c.fillStyle = col(i < nArcs ? (i === nArcs - 1 ? 'white' : 'green') : 'dim', i < nArcs ? .95 : .6); c.fillRect(1446 + i * 51, 262, 43, 70); }

    frame(c, 1420, 392, 452, 300, { title: 'Gyro', jp: '計器' });
    { const lv = clamp(f.a.rms * 1.3); let px = 0, py = 0;
      for (let i = 0; i <= 96; i++) { const u = i / 96, an = u * 5 * TAU + t * (1 + 4 * lv), r = 8 + 112 * u, x = 1646 + Math.cos(an) * r, y = 548 + Math.sin(an) * r; if (i) lb.seg2(px, py, x, y, 1.6, lin('green', 1.3), .3 + .7 * u); px = x; py = y; } }
    let l = 0, r = 0; for (let i = 0; i < 24; i++) { const wv = au.waveAt(t - i * .002); l += Math.abs(wv[0]); r += Math.abs(wv[1]); }
    ([['L', l / 24, 1450], ['R', r / 24, 1826]] as const).forEach(([n, lv, x]) => {
      for (let k = 0; k < 14; k++) { c.fillStyle = col(k / 14 < clamp(lv * 3) ? 'pea' : 'dim', .9); c.fillRect(x, 656 - k * 16, 20, 12); }
      data(c, n, x + 10, 680, 12, { color: col('green', .8), align: 'center' });
    });

    frame(c, 1420, 722, 452, 264, { title: 'To lock', jp: '目標' });
    const val = d.zero ? 0 : d.last ? Math.ceil(d.beatsLeft - 1 - 1e-6) : Math.ceil(d.barsLeft - 1e-6);
    data(c, d.last ? 'BEATS' : 'BARS', 1446, 772, 14, { color: col('amber', .9), track: 3 });
    led(c, String(Math.min(99, val)).padStart(2, '0'), 1446, 786, 84, d.zero ? 'white' : 'amber');
    if (d.zero) { c.fillStyle = col('white', .95); c.fillRect(1446, 908, 400, 50); head(c, 'Lock held', 1646, 943, 26, { color: col('void'), align: 'center' }); }
    else data(c, `${d.beatsLeft.toFixed(1)} BEATS TO LOCK`, 1446, 942, 16, { color: col('green', .85) });
  }
}
