// 11 ARCHIVE — "DEEP ARCHIVE" (break / breakdown). The records vault, amber on black. Left: a column of outlined cards
// stacked above a dotted floor, turning slowly; each card's width is one band of the spectrum, so the stack is the
// spectrum standing on end, and the card at a band's peak flashes white. The floor's dots swell on the kick. Around it
// strings of characters float at several depths and drift; the hats change what they say. Upper right: concentric broken
// rings round a single card, one ring per group of pitch classes. Bottom: a row of tall narrow index cells, a mark in
// each at its band's level; a round lens steps along the row one cell per beat and enlarges the cell under it. Right:
// the search: records read (true beats), percent, bars to go. Payoff: RECORD FOUND.
import { clamp, hash, mod, TAU } from '../../show/util.ts';
import { col, countOnsets, data, frame, head, led, lin, micro, ring, rot, seg3, type P3 } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const NB = 14, NCELL = 34, GLY = 'ABCDEFGHKLMNPRSTUVWXYZ0123456789';

export default class Archive extends DeskPlate {
  info() { return { no: '11', name: 'Deep Archive', jp: '記録解析', tube: 'amber' as const, log: 'ARCHIVE OPEN  //  READING ONE RECORD PER BEAT  //  INDEX INTACT  //  NO RESTRICTIONS ON THIS SHELF  //  ' }; }
  override post() { return { bloom: .95 }; }
  override groundGlsl() {
    return /* glsl */ `
      vec3 plate(vec2 p) { return N_AMBER * 0.03 * exp(-length((p - vec2(620.0, 520.0)) / vec2(560.0, 420.0)) * 1.6) * (1.0 + uThump); }`;
  }

  draw(d: Draw) {
    const { f, lb, c, au, t, th } = d, cam = this.cam, { start } = this.ctx;
    const hats = countOnsets(au, 'hat', start, t);
    cam.cx = 600; cam.cy = 486; cam.dist = 13.5; cam.focal = 1000; cam.pitch = .3; cam.yaw = .45 + .2 * Math.sin(t * .2); cam.near = .3; cam.fogNear = 8; cam.fogFar = 26; cam.target = [0, 3.4, 0];
    // ------------------------------------------------ the dotted floor
    for (let i = -7; i <= 7; i++) for (let j = -7; j <= 7; j++) {
      const q = cam.project([i * .85, 0, j * .85]); if (!q) continue;
      const s = (2 + 2.5 * th) * (9 / q[2]); c.fillStyle = col('amber', cam.fog(q[2]) * .7); c.fillRect(q[0] - s / 2, q[1] - s / 2, s, s);
    }
    // ------------------------------------------------ the stack of cards: the spectrum on end
    const ca = t * .22;
    for (let i = 0; i < NB; i++) {
      const band = 3 + i * 4.3, v = Math.pow(au.mel(t, band), 1.3), w = .55 + 1.9 * v, y = .5 + i * .5; let pk = 0;
      for (let k = 1; k <= 5; k++) pk = Math.max(pk, au.mel(t - k * .08, band));
      const hotCard = v >= pk && v > .5, rgb = hotCard ? lin('white', 1.5) : lin('amber', 1.05 + .5 * th);
      const q: P3[] = [[-w, y - .19, 0], [w, y - .19, 0], [w, y + .19, 0], [-w, y + .19, 0]].map(p => rot(p as P3, ca));
      for (let k = 0; k < 4; k++) seg3(lb, cam, q[k]!, q[(k + 1) % 4]!, hotCard ? 2.2 : 1.4, rgb, .95);
      seg3(lb, cam, rot([-w * .8, y + .05, 0], ca), rot([w * .5, y + .05, 0], ca), 1, lin('amber', .8), .7);
      seg3(lb, cam, rot([-w * .8, y - .07, 0], ca), rot([w * .2, y - .07, 0], ca), 1, lin('amber', .8), .7);
    }
    seg3(lb, cam, [0, 0, 0], [0, .5 + NB * .5, 0], 1, lin('amber', .7), .6);
    // ------------------------------------------------ floating strings (the hats change what they say)
    for (let i = 0; i < 10; i++) {
      const px = 13 + 15 * hash(i, 1), dir = i % 2 ? 1 : -1, x = mod(hash(i, 2) * 1300 + dir * t * (14 + 22 * hash(i, 3)), 1300) + 20, y = 150 + hash(i, 4) * 560;
      let s = ''; const n = 6 + Math.floor(hash(i, 5) * 9), step = Math.floor(hats / (1 + i % 3));
      for (let k = 0; k < n; k++) s += GLY[Math.floor(hash(i, k, step) * GLY.length)]!;
      data(c, s, x, y, px, { color: col(i % 4 === 0 ? 'red' : 'amber', .25 + .5 * hash(i, 6)) });
    }
    // ------------------------------------------------ rings round a card
    const RX = 1180, RY = 330, ch = au.chroma(t);
    for (let j = 0; j < 6; j++) {
      const v = clamp(((ch[j * 2] ?? 0) + (ch[j * 2 + 1] ?? 0)) / 2), r = 62 + j * 26, dir = j % 2 ? -1 : 1;
      for (let m = 0; m < 3; m++) { const a0 = dir * t * (.2 + j * .05) + m * TAU / 3; ring(lb, RX, RY, r, a0, a0 + TAU / 3 * (.45 + .5 * v), 1.5 + 2.5 * v, lin('amber', .9 + 1.1 * v), .95, 16); }
    }
    c.strokeStyle = col('amber'); c.lineWidth = 2; c.strokeRect(RX - 34, RY - 44, 68, 88); micro(c, RX - 26, RY - 34, 52, 9, 7, { k: 'amber', lh: 8, step: hats });
    data(c, 'TONE RINGS', RX, RY + 232, 13, { color: col('amber', .8), align: 'center', track: 2 });
    // ------------------------------------------------ the index row and the lens
    const IX = 96, IY = 800, IW = 1250 / NCELL, lens = d.nb % NCELL;
    for (let i = 0; i < NCELL; i++) {
      const v = Math.pow(au.mel(t, i * 1.85), 1.4), x = IX + i * IW, big = i === lens, hh = big ? 170 : 130, yy = IY + (big ? -20 : 0);
      c.strokeStyle = col(big ? 'white' : 'amber', big ? 1 : .55); c.lineWidth = big ? 2.5 : 1.2; c.strokeRect(x + 2, yy, IW - 6, hh);
      c.fillStyle = col(big ? 'white' : 'amber', .95); c.fillRect(x + 7, yy + hh - 14 - (hh - 30) * v, IW - 16, 10);
    }
    ring(lb, IX + (lens + .5) * IW, IY + 65, 96, 0, TAU, 2, lin('white', 1.4), .9, 40);
    data(c, `INDEX ${String(lens + 1).padStart(2, '0')} / ${NCELL}`, IX, IY + 172, 14, { color: col('amber', .85), track: 2 });

    // ------------------------------------------------ right: the search
    frame(c, 1420, 520, 452, 466, { k: 'amber', title: 'Search', jp: '照会' });
    data(c, 'RECORDS READ', 1446, 574, 13, { color: col('amber', .85), track: 2 });
    led(c, String(d.nb % 10000).padStart(4, '0'), 1446, 588, 72);
    data(c, 'MATCH', 1446, 712, 13, { color: col('amber', .85), track: 2 });
    const m = d.last ? 1 : d.prog * .96;
    c.strokeStyle = col('amber'); c.lineWidth = 1.5; c.strokeRect(1446.75, 724.75, 398.5, 28.5); c.fillStyle = col('amber', .6); c.fillRect(1450, 728, 392 * m, 22);
    data(c, `${String(Math.floor(m * 100)).padStart(3, '0')} %`, 1846, 712, 16, { color: col('amber'), align: 'right' });
    data(c, 'BARS TO GO', 1446, 800, 13, { color: col('amber', .85), track: 2 });
    led(c, String(Math.min(99, Math.ceil(d.barsLeft - 1e-6))).padStart(2, '0'), 1600, 776, 40);
    micro(c, 1446, 846, 400, 5, 23, { k: 'amber', lh: 9, step: hats });
    if (d.last) { c.fillStyle = col('white', .95); c.fillRect(1446, 906, 400, 52); head(c, 'Record found', 1646, 942, 26, { color: col('void'), align: 'center' }); }
    else if (f.beatPhase < .6) data(c, 'READING', 1446, 942, 18, { color: col('amber'), track: 3 });
  }
}
