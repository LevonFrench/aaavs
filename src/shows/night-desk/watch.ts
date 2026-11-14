// 08 WATCH — "STREET WATCH" (break / breakdown / outro). The quiet hours: a two-by-four wall of small tubes in a dark
// room, pale blue on black. Each tube is a camera on the sound: the waveform, the bands, the stereo field, the tone wheel,
// the envelopes, the bar grid, the band history, the level. One tube is live at a time and moves on with the snare (in a
// break with no snare, on the bar); the others hold a picture that only refreshes once per beat, like slow-scan. Every
// tube carries its own timecode. Below: the feed log (a check per feed across the window), the big desk clock, and the
// shift counter. Payoff: ALL FEEDS CLEAR on the last bar. If the window ends the song, the tubes switch off one by one.
import type { AudioData } from '../../show/audio.ts';
import type { LineBatch } from '../../show/lines.ts';
import { clamp, TAU } from '../../show/util.ts';
import { col, countOnsets, data, frame, head, jpn, led, lin, timecode, tube, wave } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const NAMES = ['WAVE', 'BANDS', 'FIELD', 'TONE', 'ENVELOPE', 'BAR GRID', 'HISTORY', 'LEVEL'];
const TW = 408, THH = 252;

export default class Watch extends DeskPlate {
  info() { return { no: '08', name: 'Street Watch', jp: '市内監視', tube: 'ice' as const, log: 'QUIET HOURS  //  EIGHT FEEDS ON THE WALL  //  ONE LIVE, SEVEN HELD  //  NOTHING TO REPORT  //  TAPE ROLLING  //  ' }; }

  /** One camera picture inside [x, y, w, h] at picture time tt. */
  private picture(i: number, au: AudioData, lb: LineBatch, c: CanvasRenderingContext2D, tt: number, x: number, y: number, w: number, h: number, a: number, bpb: number) {
    const ice = lin('ice', 1.25), cy = y + h / 2;
    if (i === 0) wave(lb, au, tt, x, cy, w, h * .36, 1.6, ice, a, 0, .05, 120);
    else if (i === 1) for (let k = 0; k < 24; k++) { const v = Math.pow(au.mel(tt, k * 2.6), 1.4); c.fillStyle = col('ice', (.35 + .65 * v) * a); c.fillRect(x + 6 + k * (w - 12) / 24, y + h - 10 - (h - 30) * v, (w - 12) / 24 - 3, (h - 30) * v + 2); }
    else if (i === 2) { let px = 0, py = 0; for (let k = 0; k <= 110; k++) { const wv = au.waveAt(tt - .03 + k * .00027), xx = x + w / 2 + (wv[0] - wv[1]) * w * .45 + (wv[0] + wv[1]) * 26, yy = cy - (wv[0] + wv[1]) * h * .26; if (k) lb.seg2(px, py, xx, yy, 1.3, ice, a * .9); px = xx; py = yy; } }
    else if (i === 3) { const ch = au.chroma(tt); for (let k = 0; k < 12; k++) { const an = k / 12 * TAU - Math.PI / 2, v = clamp(ch[k] ?? 0); lb.seg2(x + w / 2 + Math.cos(an) * 16, cy + Math.sin(an) * 16, x + w / 2 + Math.cos(an) * (16 + (h * .4) * v), cy + Math.sin(an) * (16 + (h * .4) * v), 3, ice, a); } }
    else if (i === 4) (['bass', 'mid', 'high'] as const).forEach((n, r) => { let px = 0, py = 0; for (let k = 0; k <= 80; k++) { const v = clamp(au.env(n, tt - 3 + k * 3 / 80)), xx = x + k * w / 80, yy = y + (r + 1) * h / 3 - 8 - v * (h / 3 - 14); if (k) lb.seg2(px, py, xx, yy, 1.4, ice, a); px = xx; py = yy; } });
    else if (i === 5) { const sb = au.songBarAt(tt), ph = sb - Math.floor(sb), n = bpb * 4; for (let k = 0; k < n; k++) { const on = k === Math.floor(ph * n); c.fillStyle = col(on ? 'white' : 'ice', (on ? 1 : k % 4 === 0 ? .5 : .2) * a); c.fillRect(x + 8 + k * (w - 16) / n, y + h * .3, (w - 16) / n - 4, h * .4); } }
    else if (i === 6) for (let r = 0; r < 9; r++) for (let k = 0; k < 20; k++) { const v = Math.pow(au.mel(tt - r * .16, k * 3.1), 1.6); c.fillStyle = col('ice', v * a); c.fillRect(x + 6 + k * (w - 12) / 20, y + 8 + r * (h - 16) / 9, (w - 12) / 20 - 2, (h - 16) / 9 - 2); }
    else { const v = clamp(au.env('rms', tt) * 1.3), an = Math.PI * 1.15 + v * Math.PI * .7, ox = x + w / 2, oy = y + h - 16, R = h * .72;
      for (let k = 0; k <= 10; k++) { const q = Math.PI * 1.15 + k / 10 * Math.PI * .7; lb.seg2(ox + Math.cos(q) * R, oy + Math.sin(q) * R, ox + Math.cos(q) * (R - (k % 5 ? 8 : 16)), oy + Math.sin(q) * (R - (k % 5 ? 8 : 16)), 1.2, ice, a * .8); }
      lb.seg2(ox, oy, ox + Math.cos(an) * (R - 6), oy + Math.sin(an) * (R - 6), 2.4, lin('white', 1.5), a); }
  }

  draw(d: Draw) {
    const { f, s, lb, c, au, t } = d, { start, end } = this.ctx;
    const snares = countOnsets(au, 'snare', start, t), live = (snares > 0 ? snares : Math.floor(d.el)) % 8;
    const held = au.timeOfBeat(Math.floor(f.beat + 1e-6)); // the held tubes refresh once per beat
    const ending = Math.abs(au.duration - end) < 1, left = au.duration - t;
    const nChk = d.last ? 8 : Math.min(7, Math.floor(d.prog * 8));
    for (let i = 0; i < 8; i++) {
      const x = 96 + (i % 4) * 436, y = 126 + Math.floor(i / 4) * 300, on = i === live;
      const dead = ending && left < .3 + i * .28; // sign-off: the tubes go out one by one
      tube(c, x, y, TW, THH, on ? 'white' : 'ice', '', dead ? 'rgba(8,12,18,0.96)' : 'rgba(3,8,16,0.94)');
      data(c, `CAM 0${i + 1}  //  ${NAMES[i]}`, x + 4, y + THH + 19, 13, { color: col(on ? 'white' : 'ice', on ? 1 : .7), track: 1.5 });
      if (dead) { c.fillStyle = col('slate', .9); c.fillRect(x + TW / 2 - 40, y + THH / 2 - 1, 80, 2); continue; }
      const tt = on ? t : held;
      this.picture(i, au, lb, c, tt, x + 20, y + 22, TW - 40, THH - 60, on ? 1 : .5, d.bpb);
      data(c, timecode(tt), x + TW - 18, y + THH - 16, 15, { color: col(on ? 'white' : 'ice', on ? 1 : .6), align: 'right' });
      if (on) { if (f.beatPhase < .5) { c.fillStyle = col('red'); c.beginPath(); c.arc(x + 26, y + THH - 21, 6, 0, TAU); c.fill(); } data(c, 'LIVE', x + 40, y + THH - 16, 14, { color: col('red') }); }
      else data(c, 'HOLD', x + 20, y + THH - 16, 13, { color: col('ice', .5) });
    }
    // ------------------------------------------------ the feed log
    frame(c, 96, 746, 620, 240, { k: 'ice', title: 'Feed log', jp: '記録' });
    for (let i = 0; i < 8; i++) {
      const x = 122 + (i % 2) * 300, y = 800 + Math.floor(i / 2) * 44, ok = i < nChk;
      c.strokeStyle = col('ice', .9); c.lineWidth = 1.5; c.strokeRect(x + .75, y - 15.25, 15.5, 15.5);
      if (ok) { c.fillStyle = col('white'); c.fillRect(x + 4, y - 12, 9, 9); }
      data(c, `CAM 0${i + 1}`, x + 30, y, 18, { color: col(i === live ? 'white' : 'ice', ok || i === live ? 1 : .6) });
      data(c, ok ? 'CLEAR' : i === live ? 'LIVE' : 'HOLD', x + 130, y, 15, { color: col(ok ? 'white' : i === live ? 'red' : 'ice', ok || i === live ? .95 : .5) });
    }
    // ------------------------------------------------ the desk clock
    data(c, 'DESK CLOCK', 780, 782, 14, { color: col('amber', .85), track: 3 }); jpn(c, '時間', 900, 782, 15, { color: col('amber', .8) });
    led(c, timecode(t), 780, 800, 84);
    data(c, `BAR ${String(Math.max(0, Math.floor(au.songBarAt(t)))).padStart(3, '0')}   BEAT ${d.bib + 1}   ${s.phase}`, 780, 930, 17, { color: col('ice', .85), track: 2 });
    if (d.last && !ending) { c.fillStyle = col('white', .95); c.fillRect(780, 944, 330, 42); head(c, 'All feeds clear', 945, 974, 22, { color: col('void'), align: 'center' }); }
    else if (ending && left < 2.6) head(c, 'Sign off', 780, 976, 24, { color: col('amber') });
    // ------------------------------------------------ the shift counter
    frame(c, 1404, 746, 420, 240, { k: 'ice', title: 'Shift', jp: '監視' });
    data(c, 'FEEDS CLEAR', 1430, 800, 13, { color: col('ice', .8), track: 2 }); led(c, `${nChk}`, 1640, 776, 40); data(c, '/ 8', 1672, 812, 18, { color: col('ice', .8) });
    data(c, 'BARS LEFT', 1430, 866, 13, { color: col('ice', .8), track: 2 }); led(c, String(Math.min(99, Math.ceil(d.barsLeft - 1e-6))).padStart(2, '0'), 1640, 842, 40);
    data(c, 'SWITCHES', 1430, 932, 13, { color: col('ice', .8), track: 2 }); led(c, String(Math.min(999, snares)).padStart(3, '0'), 1640, 908, 40);
  }
}
