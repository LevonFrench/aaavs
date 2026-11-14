// 12 TAP — "LINE TAP" (groove). The desk listens in on a line. Left and right: two narrow strips of dense cyan print
// with a wide dark channel between them; the print scrolls on the hats. The right strip carries a tick scale down its
// edge, four turning ellipse diagrams (the bass tilts them) and a circuit whose nodes light with the bands. In the
// channel: the carrier, the waveform drawn top to bottom with phosphor ghosts, between two decode columns of byte pairs
// that churn on the hats and lock one row at a time across the window (the newest lock flashes on the snare). Below: a
// white grid with flat target discs, a small source and a large target whose rings are low, mid and high; a pulse runs
// from source to target on the kick. Payoff: decode 100 % and LINE CLEAN.
import { clamp, hash, TAU } from '../../show/util.ts';
import { col, countOnsets, data, head, jpn, lastOnset, led, lin, micro, ticks } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const HEX = '0123456789ABCDEF';

export default class Tap extends DeskPlate {
  info() { return { no: '12', name: 'Line Tap', jp: '回線監視', tube: 'cyan' as const, log: 'LINE 7 UNDER WATCH  //  CARRIER CLEAN  //  DECODE RUNNING  //  NOTHING HELD BACK  //  LOGGED TO THE SHIFT RECORD  //  ' }; }

  draw(d: Draw) {
    const { f, lb, c, au, t, th } = d, { start } = this.ctx;
    const hats = countOnsets(au, 'hat', start, t), sn = Math.exp(-(t - lastOnset(au, 'snare', t)) * 5), kick = Math.exp(-d.bph * 4) * clamp(f.a.drums * 1.6);
    // ------------------------------------------------ the two strips of print
    c.fillStyle = col('cyan'); c.fillRect(72, 112, 300, 34); head(c, 'Line 7', 86, 137, 20, { color: col('void') });
    micro(c, 72, 164, 300, 112, 11, { step: hats, lh: 7 });
    c.fillStyle = col('cyan'); c.fillRect(1548, 112, 300, 34); head(c, 'Trunk', 1562, 137, 20, { color: col('void') }); jpn(c, '解析', 1650, 136, 16, { color: col('void') });
    ticks(c, 1540, 164, 784, 56, { vertical: true, k: 'cyan', side: -1, major: 7 });
    micro(c, 1548, 164, 300, 34, 12, { step: hats, lh: 7 });
    for (let i = 0; i < 4; i++) {
      const cx = 1622 + (i % 2) * 150, cy = 468 + Math.floor(i / 2) * 96, an = (i % 2 ? -1 : 1) * (t * .3 + f.a.bass * .9) + i;
      c.strokeStyle = col('cyan', .9); c.lineWidth = 1.5; c.beginPath(); c.ellipse(cx, cy, 46, 22 + 10 * f.a.bass, an, 0, TAU); c.stroke();
      c.beginPath(); c.moveTo(cx - Math.cos(an) * 56, cy - Math.sin(an) * 56); c.lineTo(cx + Math.cos(an) * 56, cy + Math.sin(an) * 56); c.stroke();
    }
    for (let i = 0; i < 7; i++) {
      const y = 660 + i * 42, jog = 1600 + hash(i, 1) * 200, v = Math.pow(au.mel(t, 4 + i * 8.5), 1.4);
      lb.seg2(1556, y, jog, y, 1.3, lin('cyan', 1.1), .9); lb.seg2(jog, y, jog, y + 21, 1.3, lin('cyan', 1.1), .9); lb.seg2(jog, y + 21, 1840, y + 21, 1.3, lin('cyan', 1.1), .9);
      c.fillStyle = col(v > .55 ? 'white' : 'cyan', .3 + .7 * v); c.fillRect(jog - 7, y - 7, 14, 14); c.fillRect(1556 + hash(i, 2) * 30, y - 5, 10, 10);
    }
    // ------------------------------------------------ the carrier in the channel
    for (let g = 3; g >= 0; g--) {
      const tg = t - g / 60, a = g ? .2 / g : 1; let px = 0, py = 0;
      for (let i = 0; i <= 240; i++) { const v = au.waveAt(tg - .06 + i / 240 * .06)[0], x = 960 + v * 210, y = 128 + i * 2.4; if (i) lb.seg2(px, py, x, y, g ? 1.2 : 2, lin(g ? 'cyan' : 'white', 1.3 + (g ? 0 : th)), a); px = x; py = y; }
    }
    for (let k = 0; k < 24; k++) lb.seg2(960, 128 + k * 24, 960, 140 + k * 24, 1, lin('cyan', .8), .5);
    data(c, 'CARRIER', 960, 122, 13, { color: col('cyan', .8), align: 'center', track: 3 });
    // the decode columns: rows lock across the window
    const nLock = d.last ? 28 : Math.min(27, Math.floor(d.prog * 28));
    for (let idx = 0; idx < 28; idx++) {
      const side = idx % 2, row = idx >> 1, x = side ? 1290 : 440, y = 170 + row * 39, locked = idx < nLock, fresh = locked && idx === nLock - 1 ? sn : 0;
      let s = ''; for (let k = 0; k < 4; k++) { const h0 = locked ? hash(idx, k, 77) : hash(hats, idx, k); s += `${HEX[Math.floor(h0 * 16)]}${HEX[Math.floor(hash(h0, k) * 16)]} `; }
      data(c, s, x, y, 19, { color: col(fresh > .4 ? 'amber' : locked ? 'white' : 'cyan', locked ? 1 : .5) });
    }
    // ------------------------------------------------ the grid and the discs
    c.strokeStyle = col('white', .28); c.lineWidth = 1; c.beginPath();
    for (let x = 420; x <= 1500; x += 54) { c.moveTo(x, 730); c.lineTo(x, 984); }
    for (let y = 730; y <= 984; y += 54) { c.moveTo(420, y); c.lineTo(1500, y); }
    c.stroke();
    const disc = (x: number, y: number, r: number, style: string) => { c.fillStyle = style; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
    disc(1190, 858, 66 + 56 * f.a.low, col('pea', .42)); disc(1190, 858, 44 + 38 * f.a.mid, col('ice', .6)); disc(1190, 858, 14 + 26 * f.a.high, col('red', .92));
    disc(650, 858, 30 + 22 * clamp(f.a.rms * 1.3), col('green', .5)); disc(650, 858, 11, col('red', .92));
    lb.seg2(700, 858, 1100, 858, 1.5, lin('white', 1.2), .9); lb.seg2(1100, 858, 1082, 848, 1.5, lin('white', 1.2), .9); lb.seg2(1100, 858, 1082, 868, 1.5, lin('white', 1.2), .9);
    { const x = 700 + 400 * clamp(d.bph * 1.6); lb.seg2(x - 26, 858, x, 858, 5, lin('white', 1.8), kick); }
    for (const [s, x] of [['SOURCE', 594], ['TARGET', 1134]] as const) { c.strokeStyle = col('white', .9); c.lineWidth = 1.5; c.strokeRect(x + .75, 744.75, 112, 28); data(c, s, x + 57, 765, 16, { color: col('white'), align: 'center' }); }
    micro(c, 432, 916, 150, 7, 31, { k: 'white', a: .6, lh: 8, step: hats }); micro(c, 1340, 916, 150, 7, 32, { k: 'white', a: .6, lh: 8, step: hats });
    data(c, 'DECODE', 820, 772, 13, { color: col('amber', .85), track: 2 });
    led(c, String(d.last ? 100 : Math.floor(nLock / 28 * 100)).padStart(3, ' '), 892, 746, 44); data(c, '%', 978, 788, 18, { color: col('amber') });
    if (d.last) { c.fillStyle = col('white', .95); c.fillRect(800, 904, 270, 50); head(c, 'Line clean', 935, 939, 24, { color: col('void'), align: 'center' }); }
    else data(c, `ROWS ${String(nLock).padStart(2, '0')} / 28`, 935, 938, 16, { color: col('cyan'), align: 'center' });
  }
}
