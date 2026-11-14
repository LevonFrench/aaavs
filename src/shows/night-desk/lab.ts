// 07 LAB — "PATTERN LAB" (build). A research room lit red; the tubes are the only other colour in the frame. Centre:
// the circular pattern display. One ring is laid down per beat, and each ring is the spectrum of the beat it was laid on
// (mirrored round the circle, crude and bright), so the pattern grows outward across the window until it reaches the
// dashed threshold on the last beat. The ring that is forming is white and rides the live spectrum; the kick makes the
// whole pattern surge. Left: a waveform tube, a bass tube, a keypad the hats play, the unit lamp. Right: the stereo
// figure tube, a spectrum tube, and a lamp bank lit by the chroma. Bottom: the countdown in bars, then beats on the last
// bar, landing on 00 and holding it with PATTERN STABLE.
import { clamp, hash, TAU } from '../../show/util.ts';
import { col, countOnsets, data, head, jpn, lamps, led, lin, ring, tube, wave } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const CX = 960, CY = 520, R0 = 44, R1 = 322, STEPS = 96;

export default class Lab extends DeskPlate {
  info() { return { no: '07', name: 'Pattern Lab', jp: '波形解析室', tube: 'red' as const, log: 'PATTERN ACCUMULATING  //  ONE RING PER BEAT  //  THRESHOLD AT WINDOW END  //  CHAMBER PRESSURE STEADY  //  OBSERVERS AT STATIONS  //  ' }; }
  override post() { return { bloom: 1, halation: .09 }; }
  override groundGlsl() {
    return /* glsl */ `
      vec3 plate(vec2 p) {
        float dd = length((p - vec2(960.0, 520.0)) / vec2(1.0, 1.0));
        float room = 0.07 + 0.09 * exp(-dd / 620.0);
        float dish = smoothstep(350.0, 338.0, dd) * 0.045;
        float ripple = 0.012 * (0.5 + 0.5 * cos(dd * 0.09 - t * 1.5)) * step(dd, 338.0);
        return N_RED * (room + dish * (1.0 + uThump)) + N_AMBER * ripple;
      }`;
  }

  draw(d: Draw) {
    const { f, lb, c, au, t, th } = d, { start, end } = this.ctx;
    const b0 = Math.floor(au.beatAt(start) + 1e-3), tb = Math.max(8, Math.round(au.beatAt(end) - au.beatAt(start))), dr = (R1 - R0) / tb, skip = tb > 140 ? 2 : 1;
    const hats = countOnsets(au, 'hat', start, t);
    // ------------------------------------------------ the pattern: one ring per beat
    const ringAt = (j: number, tt: number, w: number, rgb: [number, number, number], a: number) => {
      const r = R0 + j * dr, amp = Math.max(7, dr * 2.4), off = j * .013;
      let px = 0, py = 0;
      for (let i = 0; i <= STEPS; i++) {
        const u = i / STEPS, band = Math.abs(u * 2 - 1) * 60 + 1, rr = r + amp * Math.pow(au.mel(tt, band), 1.5), an = u * TAU + off - Math.PI / 2;
        const x = CX + Math.cos(an) * rr, y = CY + Math.sin(an) * rr;
        if (i) lb.seg2(px, py, x, y, w, rgb, a);
        px = x; py = y;
      }
    };
    const n = Math.min(d.nb, tb);
    for (let j = 0; j < n; j += skip) { const age = (n - j) / tb; ringAt(j, au.timeOfBeat(b0 + j), 1.2, lin(age < .04 ? 'white' : 'amber', (age < .04 ? 1.5 : 1.05 - .5 * age) * (1 + .5 * th)), .9); }
    ringAt(n, t, 2.4, lin('white', 1.5 + th), 1);
    for (let k = 0; k < 60; k += 2) ring(lb, CX, CY, R1 + 10, k / 60 * TAU, (k + 1) / 60 * TAU, 1.5, lin('pea', 1.2), d.zero ? 1 : .6, 3);
    lb.seg2(CX - 20, CY, CX + 20, CY, 1, lin('amber', 1.2), .8); lb.seg2(CX, CY - 20, CX, CY + 20, 1, lin('amber', 1.2), .8);
    c.fillStyle = col('amber', .25 + .3 * f.a.bass); c.beginPath(); c.arc(CX, CY, 10 + 22 * f.a.bass, 0, TAU); c.fill();
    head(c, 'Pattern', CX - 330, 136, 22, { color: col('amber') });
    jpn(c, '波形', CX - 208, 135, 16, { color: col('amber', .8) });
    data(c, `RINGS ${String(n).padStart(3, '0')} / ${String(tb).padStart(3, '0')}`, CX + 330, 136, 17, { color: col('amber'), align: 'right' });

    // ------------------------------------------------ left: two tubes, the keypad, the unit lamp
    tube(c, 96, 130, 320, 200, 'red', 'TRACE A  //  WAVE');
    wave(lb, au, t, 112, 230, 288, 70, 1.8, lin('magenta', 1.4), 1, 0, .05);
    tube(c, 96, 372, 320, 200, 'red', 'TRACE B  //  BASS');
    { let px = 0, py = 0; for (let i = 0; i <= 120; i++) { const v = clamp(au.env('bass', t - 3 + i / 40)), x = 112 + i * 2.4, y = 552 - v * 150; if (i) lb.seg2(px, py, x, y, 1.8, lin('amber', 1.3 + (i > 114 ? 1 : 0)), 1); px = x; py = y; } }
    for (let i = 0; i < 20; i++) {
      const x = 96 + (i % 5) * 64, y = 632 + Math.floor(i / 5) * 50, on = hash(hats, i, 2) < .16;
      c.fillStyle = on ? col('amber', .95) : 'rgba(40,4,4,0.9)'; c.fillRect(x, y, 56, 42);
      c.strokeStyle = col('red', .6); c.lineWidth = 1.5; c.strokeRect(x + .75, y + .75, 54.5, 40.5);
    }
    c.fillStyle = col('red', f.beatPhase < .35 ? 1 : .22); c.beginPath(); c.arc(116, 890, 16, 0, TAU); c.fill();
    data(c, 'UNIT 07', 146, 886, 17, { color: col('red') }); jpn(c, '装置', 146, 908, 14, { color: col('red', .8) });
    data(c, `KEYS ${String(hats).padStart(4, '0')}`, 416, 886, 14, { color: col('red', .8), align: 'right' });

    // ------------------------------------------------ right: two tubes and the lamp bank
    tube(c, 1504, 130, 320, 200, 'red', 'TRACE C  //  FIELD');
    { let px = 0, py = 0; for (let i = 0; i <= 150; i++) { const w = au.waveAt(t - .03 + i * .0002), x = 1664 + (w[0] - w[1]) * 150 + (w[0] + w[1]) * 30, y = 230 - (w[0] + w[1]) * 55; if (i) lb.seg2(px, py, x, y, 1.4, lin('cyan', 1.2), .85); px = x; py = y; } }
    tube(c, 1504, 372, 320, 200, 'red', 'TRACE D  //  BANDS');
    for (let i = 0; i < 24; i++) { const v = Math.pow(au.mel(t, i * 2.6), 1.4); c.fillStyle = col('amber', .4 + .6 * v); c.fillRect(1522 + i * 11.8, 552 - 150 * v, 8, 150 * v + 2); }
    const ch = au.chroma(t);
    lamps(c, 1524, 646, 72, 12, 25.5, 9, i => (ch[i % 12] ?? 0) > (5 - Math.floor(i / 12)) / 6 + .04 ? 1 : 0, i => (Math.floor(i / 12) < 2 ? 'amber' : 'red'));
    data(c, 'C     D     E  F     G     A     B', 1516, 810, 12, { color: col('red', .8) });
    data(c, 'TONE LAMPS', 1516, 832, 12, { color: col('red', .8), track: 2 }); jpn(c, '音階表示', 1640, 832, 13, { color: col('red', .8) });

    // ------------------------------------------------ the countdown
    const val = d.zero ? 0 : d.last ? Math.ceil(d.beatsLeft - 1 - 1e-6) : Math.ceil(d.barsLeft - 1e-6);
    data(c, d.last ? 'BEATS TO THRESHOLD' : 'BARS TO THRESHOLD', CX, 896, 14, { color: col('amber', .9), align: 'center', track: 3 });
    led(c, String(Math.min(99, val)).padStart(2, '0'), CX - 62, 906, 76, d.zero ? 'white' : 'amber');
    if (d.zero) { c.fillStyle = col('white', .95); c.fillRect(CX + 84, 922, 330, 46); head(c, 'Pattern stable', CX + 249, 955, 24, { color: col('void'), align: 'center' }); }
    else data(c, `${d.beatsLeft.toFixed(1)} BEATS`, CX + 84, 952, 16, { color: col('amber', .8) });
    data(c, `${Math.round(clamp(d.el / d.bars) * 100)} %`, CX - 84, 952, 16, { color: col('amber', .8), align: 'right' });
  }
}
