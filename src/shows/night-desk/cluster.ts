// 06 CLUSTER — "FLIGHT DECK" (build / drop). The instrument cluster of the unit the desk is riding with, and every
// gauge is a real meter. Centre: the big dial, mint rings, an orange arc, a red wedge scale and a white needle: loudness,
// with a peak marker that hangs. Upper right: the tempo ring (the needle goes round once per bar, twelve o'clock is the
// downbeat). Right: the tone dial, twelve spokes of chroma and a needle on the strongest pitch class. Left: two slanted
// tape gauges (bass and treble). Lower left: the horizon, which rolls with the stereo balance and pitches with the mids.
// Lower centre: the kick, snare and hat lamps. Above: three amber LED boards with true counters (bars flown, beats,
// bars to go). Through a build the redline creeps down to meet the needle and the lamps strobe on the hats; on the last
// bar everything steadies and the deck reads CLEARED. No frames on this plate: it is hardware.
import { clamp, TAU } from '../../show/util.ts';
import { col, data, head, jpn, keyName, led, lin, ring } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const A0 = Math.PI * .75, A1 = Math.PI * 2.25; // a 270 degree dial sweep

export default class Cluster extends DeskPlate {
  info() { return { no: '06', name: 'Flight Deck', jp: '計器', tube: 'mint' as const, log: 'RIDING WITH AIR UNIT 3  //  ALL GAUGES LIVE FROM THE LINE  //  FUEL AND PRESSURE NOMINAL  //  DECK READY  //  ' }; }
  override groundGlsl() {
    return /* glsl */ `
      vec3 plate(vec2 p) {
        float d0 = length(p - vec2(900.0, 580.0));
        return vec3(0.01, 0.016, 0.03) * (1.0 - smoothstep(200.0, 1100.0, d0)) * 2.0 + N_AMBER * 0.012 * exp(-d0 / 260.0) * (1.0 + uThump);
      }`;
  }

  /** A needle from the hub to radius r at dial value v (0..1). */
  private needle(d: Draw, cx: number, cy: number, r: number, v: number, w = 3) {
    const a = A0 + (A1 - A0) * clamp(v);
    d.lb.seg2(cx - Math.cos(a) * r * .12, cy - Math.sin(a) * r * .12, cx + Math.cos(a) * r, cy + Math.sin(a) * r, w, lin('white', 1.7), 1);
    d.c.fillStyle = col('white'); d.c.beginPath(); d.c.arc(cx, cy, w * 2.2, 0, TAU); d.c.fill();
  }
  private scale(c: CanvasRenderingContext2D, cx: number, cy: number, r: number, n: number, k: 'mint' | 'amber', label: (i: number) => string | null) {
    for (let i = 0; i <= n; i++) {
      const a = A0 + (A1 - A0) * i / n, mj = i % 5 === 0, l = mj ? 20 : 10;
      c.strokeStyle = col(k, .9); c.lineWidth = mj ? 2.5 : 1.5; c.beginPath(); c.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); c.lineTo(cx + Math.cos(a) * (r - l), cy + Math.sin(a) * (r - l)); c.stroke();
      const s = label(i); if (s) data(c, s, cx + Math.cos(a) * (r - 38), cy + Math.sin(a) * (r - 38) + 6, 16, { color: col(k), align: 'center' });
    }
  }

  draw(d: Draw) {
    const { f, s, lb, c, au, t, th } = d, build = s.role === 'build' || s.transit;
    const steady = d.last && !s.transit, strobe = steady ? 1 : build ? (f.a.hat > .25 ? 1 : .35) : 1;
    // ------------------------------------------------ the big dial: loudness
    const CX = 900, CY = 580, R = 262, v = clamp(f.a.rms * 1.25 + (build ? .12 * d.prog : 0)), pk = clamp(au.envPeak('rms', t, .9) * 1.25 + (build ? .12 * d.prog : 0));
    ring(lb, CX, CY, R, A0, A1, 7, lin('mint', 1.15 + .5 * th), 1, 72);
    ring(lb, CX, CY, R - 24, A0, A0 + (A1 - A0) * v, 9, lin('amber', 1.4), 1, 60);
    ring(lb, CX, CY, R + 20, A0 + .2, A1 - .2, 1.5, lin('mint', .9), .7, 60);
    const red0 = build ? 1 - .28 * d.prog - .12 : .82; // the redline creeps down through a build
    c.fillStyle = col('red', .85);
    for (let i = 0; i < 9; i++) { const u = red0 + (1 - red0) * i / 9, a = A0 + (A1 - A0) * u, a2 = a + (A1 - A0) * (1 - red0) / 9 * .7; c.beginPath(); c.arc(CX, CY, R - 44, a, a2); c.arc(CX, CY, R - 86, a2, a, true); c.closePath(); c.fill(); }
    this.scale(c, CX, CY, R - 44, 50, 'mint', i => (i % 10 === 0 ? String(i / 5) : null));
    { const a = A0 + (A1 - A0) * pk; c.fillStyle = col('white'); c.beginPath(); c.arc(CX + Math.cos(a) * (R - 24), CY + Math.sin(a) * (R - 24), 6, 0, TAU); c.fill(); }
    this.needle(d, CX, CY, R - 60, v, 4);
    head(c, 'Line level', CX, CY + 96, 20, { color: col('mint'), align: 'center' }); jpn(c, '線路', CX, CY + 122, 15, { color: col('mint', .8), align: 'center' });
    data(c, String(Math.round(v * 100)).padStart(3, '0'), CX, CY + 176, 44, { color: col('white'), align: 'center' });
    data(c, 'x10', CX + 130, CY - 60, 14, { color: col('mint', .8) }); data(c, 'TEST', CX - 160, CY - 60, 14, { color: col('amber', .9) });
    // ------------------------------------------------ the tempo ring: once round per bar
    const TX = 1362, TY = 300, TR = 118;
    ring(lb, TX, TY, TR, 0, TAU, 5, lin('mint', 1.1), 1, 60); ring(lb, TX, TY, TR - 16, 0, TAU, 5, lin('amber', 1.2), .9, 60);
    for (let i = 0; i < d.bpb * 4; i++) { const a = i / (d.bpb * 4) * TAU - Math.PI / 2, mj = i % 4 === 0; c.strokeStyle = col(mj ? 'white' : 'mint', .9); c.lineWidth = mj ? 3 : 1.5; c.beginPath(); c.moveTo(TX + Math.cos(a) * (TR - 28), TY + Math.sin(a) * (TR - 28)); c.lineTo(TX + Math.cos(a) * (TR - (mj ? 52 : 40)), TY + Math.sin(a) * (TR - (mj ? 52 : 40))); c.stroke(); }
    { const a = d.barPh * TAU - Math.PI / 2; lb.seg2(TX, TY, TX + Math.cos(a) * (TR - 30), TY + Math.sin(a) * (TR - 30), 3, lin('white', 1.7), 1); }
    data(c, au.bpm.toFixed(0), TX, TY + 46, 26, { color: col('white'), align: 'center' }); data(c, 'BPM', TX, TY + 66, 12, { color: col('mint', .8), align: 'center', track: 2 });
    data(c, 'TEMPO', TX + TR + 16, TY - 80, 14, { color: col('mint'), track: 2 }); jpn(c, '拍', TX + TR + 16, TY - 56, 15, { color: col('mint', .8) });
    // ------------------------------------------------ the tone dial: chroma spokes
    const KX = 1470, KY = 690, KR = 170, ch = au.chroma(t), key = keyName(au, t);
    ring(lb, KX, KY, KR, 0, TAU, 5, lin('amber', 1.2), 1, 72); ring(lb, KX, KY, KR - 18, 0, TAU, 3, lin('mint', 1), .9, 72);
    const NN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * TAU - Math.PI / 2, cv = clamp(ch[i] ?? 0), on = NN[i] === key;
      lb.seg2(KX + Math.cos(a) * 34, KY + Math.sin(a) * 34, KX + Math.cos(a) * (34 + 96 * cv), KY + Math.sin(a) * (34 + 96 * cv), on ? 6 : 4, lin(on ? 'white' : 'mint', on ? 1.6 : 1.1), .95);
      data(c, NN[i]!, KX + Math.cos(a) * (KR - 40), KY + Math.sin(a) * (KR - 40) + 5, 14, { color: col(on ? 'white' : 'amber'), align: 'center' });
    }
    data(c, 'TONE', KX + KR + 14, KY - 130, 14, { color: col('mint'), track: 2 }); data(c, key, KX + KR + 14, KY - 100, 30, { color: col('white') });
    // ------------------------------------------------ the tape gauges (slanted): bass and treble
    c.save(); c.translate(250, 520); c.rotate(-.42);
    ([['BASS', f.a.low], ['TREB', f.a.high]] as const).forEach(([n, lv], i) => {
      const x = i * 96, hgt = 420, vv = clamp(lv * 1.15);
      c.strokeStyle = col('mint', .9); c.lineWidth = 2.5; c.strokeRect(x, -hgt / 2, 62, hgt);
      for (let k = 0; k < 20; k++) { const on = k / 20 < vv; c.fillStyle = on ? col(k > 16 ? 'red' : 'amber', .95) : col('amber', .12); c.fillRect(x + 8, hgt / 2 - 12 - k * 20, 46, 15); }
      for (let k = 0; k <= 4; k++) data(c, String(k * 25), x - 10, hgt / 2 - k * hgt / 4 + 5, 13, { color: col('mint', .85), align: 'right' });
      data(c, n, x + 31, hgt / 2 + 24, 14, { color: col('mint'), align: 'center', track: 2 });
    });
    c.restore();
    // ------------------------------------------------ the horizon: rolls with the stereo balance
    const HX0 = 380, HY0 = 850, HR = 108; let l = 0, r = 0;
    for (let i = 0; i < 24; i++) { const wv = au.waveAt(t - i * .002); l += Math.abs(wv[0]); r += Math.abs(wv[1]); }
    const roll = clamp((r - l) / Math.max(.02, r + l) * 2.2, -1, 1) * .5 + .06 * Math.sin(t * .7), pitch = (f.a.mid - .35) * 70;
    c.save(); c.beginPath(); c.arc(HX0, HY0, HR, 0, TAU); c.clip();
    c.translate(HX0, HY0); c.rotate(roll);
    c.fillStyle = col('amber', .85); c.fillRect(-HR * 2, -HR * 2 + pitch, HR * 4, HR * 2);
    c.fillStyle = col('mint', .8); c.fillRect(-HR * 2, pitch, HR * 4, HR * 2);
    c.fillStyle = col('void'); for (let k = -3; k <= 3; k++) if (k) c.fillRect(-(k % 2 ? 18 : 32), pitch + k * 22 - 1, (k % 2 ? 36 : 64), 2);
    c.restore();
    ring(lb, HX0, HY0, HR, 0, TAU, 5, lin('mint', 1.2), 1, 60);
    lb.seg2(HX0 - 70, HY0, HX0 - 22, HY0, 3, lin('white', 1.6), 1); lb.seg2(HX0 + 22, HY0, HX0 + 70, HY0, 3, lin('white', 1.6), 1);
    data(c, 'BALANCE', HX0 + HR + 16, HY0 - 70, 14, { color: col('mint'), track: 2 }); data(c, `${roll >= 0 ? 'R' : 'L'} ${String(Math.round(Math.abs(roll) * 200)).padStart(2, '0')}`, HX0 + HR + 16, HY0 - 44, 20, { color: col('white') });
    // ------------------------------------------------ the lamps: kick, snare, hat
    ([['KICK', f.a.kick, 'amber'], ['SNARE', f.a.snare, 'white'], ['HAT', f.a.hat, 'mint']] as const).forEach(([n, lv, k], i) => {
      const x = 800 + i * 100, y = 920, on = steady ? 1 : clamp(lv * 1.6) * strobe;
      c.fillStyle = col(k, .12 + .88 * on); c.beginPath(); c.arc(x, y, 22, 0, TAU); c.fill();
      c.strokeStyle = col(k, .9); c.lineWidth = 2; c.beginPath(); c.arc(x, y, 27, 0, TAU); c.stroke();
      data(c, n, x, y + 52, 13, { color: col('mint', .85), align: 'center', track: 2 });
    });
    if (steady) { c.fillStyle = col('white', .95); c.fillRect(1100, 896, 230, 50); head(c, 'Cleared', 1215, 931, 26, { color: col('void'), align: 'center' }); }
    else if (build && f.beatPhase < .5) head(c, 'Climb', 1100, 931, 26, { color: col('amber') });
    // ------------------------------------------------ the LED boards: true counters
    ([['FLOWN', Math.floor(d.el), 'BARS'], ['COUNT', d.nb % 1000, 'BEATS'], ['TO GO', Math.ceil(d.barsLeft - 1e-6), 'BARS']] as const).forEach(([n, val, unit], i) => {
      const x = 470 + i * 300, y = 118;
      c.fillStyle = 'rgba(10,8,2,0.95)'; c.fillRect(x, y, 250, 76); c.strokeStyle = col('amber', .5); c.lineWidth = 1.5; c.strokeRect(x + .75, y + .75, 248.5, 74.5);
      data(c, n, x + 14, y + 26, 13, { color: col('amber', .85), track: 2 }); data(c, unit, x + 14, y + 60, 11, { color: col('amber', .6), track: 2 });
      led(c, String(Math.min(999, val)).padStart(3, '0'), x + 118, y + 14, 48);
    });
  }
}
