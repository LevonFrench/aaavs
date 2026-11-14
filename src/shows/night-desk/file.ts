// 04 FILE — "CASE FILE" (groove / break). The records terminal pulls the file on whoever is playing. A magenta frame
// with a tab and a heading bar; a cyan number line; a blue-bordered panel whose white rows are the track (title, artist,
// album, the shift phase). Centre: a cyan wireframe figure, unarmed, turning slowly; white callouts on angled leaders
// measure the music (tempo, key, loudness, low, mid, high) and arrive on the vocals; the mesh swells with the bass and
// surges on the kick. Lower left: the spectrum profile with peak holds, the match bar and dense remarks that scroll on
// the hats. Right: the voice print. Payoff: the bar fills and the file is stamped MATCH on the last bar.
import { showTrack } from '../../show/track-registry.ts';
import { clamp, hash, TAU } from '../../show/util.ts';
import { callout, col, countOnsets, data, frame, head, jpn, keyName, lastOnset, lin, micro, rot, seg3, stamp, type P3 } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

// The figure: limbs as tapered tubes between two points [a, b, radius at a, radius at b, squash front-to-back].
type Limb = [P3, P3, number, number, number];
const LIMBS: Limb[] = [
  [[0, 2.62, 0], [0, 3.56, 0], .34, .3, .95], // head (bulged in draw)
  [[0, 2.3, 0], [0, 2.64, 0], .17, .17, 1],
  [[0, .55, 0], [0, 2.3, 0], .6, .86, .52], // torso
  [[0, -.15, 0], [0, .55, 0], .68, .6, .58], // pelvis
  [[-1.0, 2.12, 0], [-1.3, .92, 0], .21, .17, 1], [[-1.3, .92, 0], [-1.42, -.22, .16], .16, .12, 1], [[-1.42, -.22, .16], [-1.46, -.62, .22], .12, .1, .6],
  [[1.0, 2.12, 0], [1.3, .92, 0], .21, .17, 1], [[1.3, .92, 0], [1.42, -.22, .16], .16, .12, 1], [[1.42, -.22, .16], [1.46, -.62, .22], .12, .1, .6],
  [[-.38, -.15, 0], [-.45, -1.82, 0], .34, .23, 1], [[-.45, -1.82, 0], [-.48, -3.36, 0], .22, .13, 1], [[-.48, -3.42, -.1], [-.5, -3.5, .62], .15, .12, .7],
  [[.38, -.15, 0], [.45, -1.82, 0], .34, .23, 1], [[.45, -1.82, 0], [.48, -3.36, 0], .22, .13, 1], [[.48, -3.42, -.1], [.5, -3.5, .62], .15, .12, .7],
];
// Callouts: anchor on the figure, elbow on screen, side, Japanese label, what it measures.
const CALLS: [P3, number, number, boolean, string][] = [
  [[0, 3.3, .3], 1470, 232, true, '速度'], [[.6, 1.7, .4], 1470, 392, true, '音調'], [[1.42, -.3, .2], 1500, 540, true, '音量'],
  [[-.6, .2, .4], 930, 560, false, '低域'], [[-.45, -1.8, .2], 930, 742, false, '中域'], [[-.48, -3.3, .2], 930, 902, false, '高域'],
];

export default class CaseFile extends DeskPlate {
  rows: [string, string, string][] = [];
  serial = '';
  info() { return { no: '04', name: 'Case File', jp: '照会記録', tube: 'cyan' as const, log: 'RECORDS QUERY OPEN  //  SUBJECT ON AIR  //  PROFILE BUILDING FROM LIVE LINE  //  CROSS-CHECK AGAINST ARCHIVE  //  NO PRIOR ENTRIES  //  ' }; }
  override setup() {
    const p = { ...showTrack().params, ...this.ctx.params } as Record<string, string>, au = this.ctx.audio;
    const cut = (s: string) => (s.length > 24 ? `${s.slice(0, 23)}…` : s).toUpperCase();
    this.rows = [['目標', 'SUBJECT', cut(p.title || 'Unknown signal')], ['作者', 'ALIAS', cut(p.artist || 'Unregistered')], ['記録', 'RECORD', cut(p.album || 'Unfiled')]];
    this.serial = `${String(Math.round(au.duration * 1000)).padStart(8, '0').slice(0, 8)}-${String(Math.round(au.bpm)).padStart(3, '0')}`;
  }

  draw(d: Draw) {
    const { f, s, lb, c, au, t, th } = d, cam = this.cam, { start } = this.ctx;
    const hats = countOnsets(au, 'hat', start, t), vocals = countOnsets(au, 'vocal', start, t);
    // ------------------------------------------------ the figure
    cam.cx = 1200; cam.cy = 566; cam.dist = 12; cam.focal = 1230; cam.near = .3; cam.fogNear = 9; cam.fogFar = 17; cam.yaw = 0; cam.pitch = .04; cam.target = [0, 0, 0];
    const yaw = .55 * Math.sin(t * .33), sw = 1 + .09 * f.a.bass, rgb = lin('cyan', 1.05 + .95 * th);
    for (let li = 0; li < LIMBS.length; li++) {
      const [a, b, ra, rb, sq] = LIMBS[li]!, ax: P3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], len = Math.hypot(ax[0], ax[1], ax[2]);
      const dir: P3 = [ax[0] / len, ax[1] / len, ax[2] / len];
      // a basis across the limb: u towards screen-x, v front-to-back
      let u: P3 = [dir[1], -dir[0], 0]; const ul = Math.hypot(u[0], u[1]) || 1; u = [u[0] / ul, u[1] / ul, 0];
      const v: P3 = [dir[1] * u[2] - dir[2] * u[1], dir[2] * u[0] - dir[0] * u[2], dir[0] * u[1] - dir[1] * u[0]];
      const nr = li === 2 ? 9 : li === 0 ? 7 : 5, ns = 12;
      const pt = (q: number, an: number): P3 => {
        const r = (ra + (rb - ra) * q) * sw * (li === 0 ? .3 + 1.05 * Math.pow(Math.sin(Math.PI * clamp(q * .94 + .03)), .7) : 1), cs = Math.cos(an) * r, sn = Math.sin(an) * r * sq;
        return rot([a[0] + ax[0] * q + u[0] * cs + v[0] * sn, a[1] + ax[1] * q + u[1] * cs + v[1] * sn, a[2] + ax[2] * q + u[2] * cs + v[2] * sn], yaw);
      };
      for (let k = 0; k <= nr; k++) { let prev = pt(k / nr, 0); for (let j = 1; j <= ns; j++) { const p = pt(k / nr, j / ns * TAU); seg3(lb, cam, prev, p, 1.2, rgb, .9); prev = p; } }
      for (let j = 0; j < ns; j++) for (let k = 0; k < nr; k++) seg3(lb, cam, pt(k / nr, j / ns * TAU), pt((k + 1) / nr, j / ns * TAU), 1, rgb, .7);
    }
    // ------------------------------------------------ the frame, the number line, the subject panel
    frame(c, 72, 124, 1776, 862, { k: 'magenta', title: 'Case file', bar: true, tab: 300, lw: 2.5 });
    data(c, `No. ${this.serial}`, 120, 214, 22, { color: col('cyan') });
    c.fillStyle = col('cyan'); c.fillRect(440, 207, 150, 2);
    c.strokeStyle = col('blue'); c.lineWidth = 3; c.strokeRect(120, 236, 620, 228);
    const rows: [string, string, string][] = [...this.rows, ['種別', 'CLASS', s.phase]];
    rows.forEach(([jp, en, val], i) => {
      const y = 286 + i * 52, n = this.hot ? 99 : Math.floor(f.lt / s.beat * 14) - i * 6;
      jpn(c, jp, 142, y, 17, { color: col('cyan') });
      data(c, en, 190, y, 12, { color: col('cyan', .7), track: 1.5 });
      if (n > 0) head(c, val.slice(0, n), 286, y + 2, 26, { color: col('white'), weight: 600 });
      if (n > 0 && n < val.length) { c.fillStyle = col('white'); c.fillRect(290 + n * 17.5, y - 20, 12, 24); }
    });
    // ------------------------------------------------ callouts (the vocals raise them)
    const nCall = this.hot ? 6 : Math.min(6, 1 + Math.floor(d.el * 1.25 + vocals * .25));
    const vals = [`${au.bpm.toFixed(1)} BPM`, keyName(au, t), `${String(Math.round(clamp(f.a.rms * 1.4) * 100)).padStart(3, '0')} %`, String(Math.round(f.a.low * 100)).padStart(3, '0'), String(Math.round(f.a.mid * 100)).padStart(3, '0'), String(Math.round(f.a.high * 100)).padStart(3, '0')];
    CALLS.forEach(([p, ex, ey, right, jp], i) => {
      if (i >= nCall) return;
      const q = cam.project(rot(p, yaw)); if (!q) return;
      callout(c, q[0], q[1], ex, ey, jp, vals[i]!, { right, w: right ? 250 : 190 });
    });
    // ------------------------------------------------ the profile and the match bar
    frame(c, 120, 506, 620, 432, { k: 'cyan', title: 'Profile', jp: '分析' });
    for (let i = 0; i < 32; i++) {
      const v = Math.pow(au.mel(t, i * 2), 1.4), x = 150 + i * 17.6; let pk = 0;
      for (let k = 1; k <= 6; k++) pk = Math.max(pk, au.mel(t - k * .1, i * 2));
      c.fillStyle = col('cyan', .35 + .65 * v); c.fillRect(x, 742 - 180 * v, 11, 180 * v + 2);
      c.fillStyle = col('white', .9); c.fillRect(x, 742 - 180 * Math.pow(pk, 1.4) - 3, 11, 2);
    }
    data(c, '0.03', 150, 764, 11, { color: col('cyan', .7) }); data(c, '16.0 KHZ', 713, 764, 11, { color: col('cyan', .7), align: 'right' });
    const m = d.last ? 1 : d.prog * .96;
    c.strokeStyle = col('cyan'); c.lineWidth = 1.5; c.strokeRect(150.75, 784.75, 438.5, 30.5);
    c.fillStyle = col('cyan', .55); c.fillRect(154, 788, 432 * m, 24);
    data(c, `MATCH ${String(Math.floor(m * 100)).padStart(3, '0')} %`, 713, 807, 16, { color: col(d.last ? 'white' : 'cyan'), align: 'right' });
    micro(c, 150, 838, 564, 12, 41, { step: hats, lh: 8 });
    if (d.last) stamp(c, 'Match', 596, 424, 58, 'magenta', clamp(.55 + .45 * Math.exp(-(t - lastOnset(au, 'kick', t)) * 4)));
    // ------------------------------------------------ the voice print
    frame(c, 1560, 632, 250, 316, { k: 'cyan', title: 'Voice', jp: '声紋' });
    for (let j = 0; j < 44; j++) { const v = clamp(au.env('vocal', t - j * .045)); c.fillStyle = col(j === 0 ? 'white' : 'cyan', .25 + .75 * v); c.fillRect(1685 - 100 * v, 656 + j * 6.4, 200 * v + 2, 3.4); }
    data(c, `ONSETS ${String(vocals).padStart(4, '0')}`, 1576, 968, 12, { color: col('cyan', .7) });
  }
}
