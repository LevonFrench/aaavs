// 10 GLOBE — "POSITIONING" (groove). The positioning net. Centre: a pale wireframe globe on black that turns slowly and
// breathes with the bass; its far side is dimmed. Twelve stations sit on it as dots, each sized by one band of the
// spectrum, so the globe is a spectrum you can turn. A ring of pea ticks round it is the full spectrum. Small white
// triangles gather round the rim, one per snare. Vocals send uplink rings out from the selected station. In the last
// third of the window the view turns the selected station to the front and closes on it. Readouts: the station's
// latitude, longitude and altitude (the hats churn the last digits), the mode list with one mode boxed. Right: the
// station list with a level per station, and the fix: percent, bars to go. Payoff: FIX ACQUIRED.
import { clamp, hash, smoothstep, TAU } from '../../show/util.ts';
import { col, countOnsets, data, frame, head, jpn, lastOnset, led, lin, poly3, ring, rot, tri, type P3 } from './kit.ts';
import { DeskPlate, type Draw } from './plate.ts';

const R = 3, NS = 12;

export default class Globe extends DeskPlate {
  st: [number, number][] = [];
  info() { return { no: '10', name: 'Positioning', jp: '全域地図', tube: 'green' as const, log: 'POSITIONING NET UP  //  TWELVE STATIONS IN VIEW  //  CLOCKS DISCIPLINED TO THE BAR  //  SOLUTION CONVERGING  //  ' }; }
  override setup() { this.st = Array.from({ length: NS }, (_, i) => [(hash(i, 1) - .5) * 2.2, hash(i, 2) * TAU] as [number, number]); this.st[0] = [.35, 1.1]; }

  draw(d: Draw) {
    const { f, lb, c, au, t, th } = d, cam = this.cam, { start } = this.ctx;
    const zoom = smoothstep(.66, 1, d.zero ? 1 : d.prog), hats = countOnsets(au, 'hat', start, t), snares = countOnsets(au, 'snare', start, t);
    cam.cx = 760; cam.cy = 556; cam.focal = 1000; cam.dist = 10.4 - 2.6 * zoom; cam.pitch = .26; cam.yaw = 0; cam.near = .3; cam.fogNear = 30; cam.fogFar = 60; cam.target = [0, 0, 0];
    const free = t * .17 + .12 * f.a.bass, sel = this.st[0]!, focus = sel[1] + Math.PI / 2, ry = free + (focus - free) * zoom, sw = 1 + .035 * f.a.bass;
    const P = (lat: number, lon: number): P3 => rot([R * sw * Math.cos(lat) * Math.cos(lon), R * sw * Math.sin(lat), R * sw * Math.cos(lat) * Math.sin(lon)], ry);
    const front = (_u: number, p: P3) => (cam.view(p)[2] < cam.dist ? 1 : .22);
    const rgb = lin('ice', 1 + .7 * th);
    for (let m = 0; m < 12; m++) poly3(lb, cam, 36, u => P((u - .5) * Math.PI, m / 12 * TAU), 1.2, rgb, .9, front);
    for (let k = -3; k <= 3; k++) poly3(lb, cam, 48, u => P(k * .37, u * TAU), 1.2, rgb, .9, front);
    const rp = cam.focal * R * sw / Math.sqrt(cam.dist * cam.dist - R * R);
    for (let k = 0; k < 64; k++) {
      const an = k / 64 * TAU - Math.PI / 2, v = Math.pow(au.mel(t, Math.abs(k - 32) / 32 * 62), 1.4);
      lb.seg2(cam.cx + Math.cos(an) * (rp + 54), cam.cy + Math.sin(an) * (rp + 54), cam.cx + Math.cos(an) * (rp + 62 + 44 * v), cam.cy + Math.sin(an) * (rp + 62 + 44 * v), 2, lin('pea', 1.2), .9);
    }
    // the rim triangles: one per snare
    const nTri = Math.min(16, snares > 0 ? snares : Math.floor(d.el * 2));
    for (let k = 0; k < nTri; k++) { const an = k / 16 * TAU - Math.PI / 2; tri(c, cam.cx + Math.cos(an) * (rp + 26), cam.cy + Math.sin(an) * (rp + 26), 12, an + Math.PI, col('white', .95)); }
    // ------------------------------------------------ the stations
    let sx = 0, sy = 0, vis = false;
    this.st.forEach(([lat, lon], i) => {
      const p = P(lat, lon), v3 = cam.view(p); if (v3[2] >= cam.dist) return;
      const [x, y] = cam.screen(v3), v = Math.pow(au.mel(t, 3 + i * 5), 1.4);
      c.fillStyle = col(i === 0 ? 'amber' : 'white', .55 + .45 * v); c.beginPath(); c.arc(x, y, 4 + 15 * v, 0, TAU); c.fill();
      if (i === 0) { sx = x; sy = y; vis = true; } else data(c, `ST-${String(i + 1).padStart(2, '0')}`, x + 14, y - 10, 12, { color: col('white', .7) });
    });
    if (vis) {
      const age = t - lastOnset(au, 'vocal', t, .3);
      if (age < .7) for (let j = 0; j < 3; j++) ring(lb, sx, sy, 14 + 110 * age + j * 16, 0, TAU, 1.5, lin('amber', 1.6), (1 - age / .7) * (1 - j * .3), 28);
      const b = 30 + 20 * zoom; c.strokeStyle = col('amber'); c.lineWidth = 2; c.strokeRect(sx - b, sy - b, b * 2, b * 2);
      data(c, 'ST-01', sx + b + 10, sy - b + 12, 16, { color: col('amber') });
    }
    // ------------------------------------------------ header and readouts
    data(c, 'Positioning Net', 96, 150, 24, { color: col('pea') }); data(c, 'Rev 4.12', 150, 178, 18, { color: col('pea', .85) });
    const churn = (i: number) => String(Math.floor(hash(hats, i, 4) * 100)).padStart(2, '0');
    ([['LAT', `${(sel[0] * 57.3).toFixed(2)}${churn(1)}`], ['LON', `${(((ry - sel[1]) * 57.3 % 360 + 360) % 360).toFixed(2)}${churn(2)}`], ['ALT', `${(412 + 60 * f.a.rms).toFixed(1)}${churn(3)}`]] as const).forEach(([n, v], i) => {
      data(c, n, 96, 232 + i * 30, 15, { color: col('ice', .8), track: 2 }); data(c, v, 330, 232 + i * 30, 20, { color: col('ice'), align: 'right' });
    });
    ['Search', 'Navigate', 'Auto'].forEach((m, i) => {
      const y = 852 + i * 42, on = i === (zoom > .05 ? 1 : 0);
      if (on) { c.fillStyle = col('green', .34 + .2 * th); c.fillRect(1090, y - 26, 250, 34); }
      head(c, m, 1106, y, 20, { color: col(on ? 'white' : 'ice', on ? 1 : .6), weight: 600 });
    });
    jpn(c, 'モード', 1090, 806, 14, { color: col('ice', .7) });

    // ------------------------------------------------ right: the station list and the fix
    frame(c, 1420, 112, 452, 560, { k: 'white', title: 'Stations', jp: '監視所' });
    this.st.forEach(([lat, lon], i) => {
      const y = 166 + i * 41, v = Math.pow(au.mel(t, 3 + i * 5), 1.4), on = i === 0;
      if (on) { c.fillStyle = col('amber', .16); c.fillRect(1436, y - 24, 420, 34); }
      data(c, `ST-${String(i + 1).padStart(2, '0')}`, 1446, y, 18, { color: col(on ? 'amber' : 'white') });
      data(c, `${String(Math.round(lat * 57.3)).padStart(3, ' ')} ${String(Math.round(lon * 57.3)).padStart(3, '0')}`, 1540, y, 15, { color: col('white', .7) });
      c.fillStyle = col('white', .14); c.fillRect(1660, y - 12, 190, 8); c.fillStyle = col(on ? 'amber' : 'white', .9); c.fillRect(1660, y - 12, 190 * v, 8);
    });
    frame(c, 1420, 702, 452, 284, { title: 'Fix', jp: '測距' });
    led(c, String(d.last ? 100 : Math.floor(d.prog * 99)).padStart(3, ' '), 1446, 738, 70); data(c, '%', 1584, 806, 26, { color: col('amber') });
    data(c, 'BARS TO GO', 1846, 762, 13, { color: col('green', .8), align: 'right', track: 2 });
    led(c, String(Math.min(99, Math.ceil(d.barsLeft - 1e-6))).padStart(2, '0'), 1790, 772, 36);
    data(c, `MARKS ${String(nTri).padStart(2, '0')} / 16`, 1446, 868, 16, { color: col('green', .85) });
    if (d.last) { c.fillStyle = col('green', .92); c.fillRect(1446, 900, 400, 50); head(c, 'Fix acquired', 1646, 935, 26, { color: col('void'), align: 'center' }); }
    else if (f.beatPhase < .6) data(c, 'SOLVING', 1446, 936, 18, { color: col('green'), track: 3 });
    void clamp;
  }
}
