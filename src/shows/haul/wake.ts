// 01 WAKE — "COLD START" (intro). The flight computer boots. Left: the boot log types out one line per beat in the
// computer's own voice (VT323), hats advance the characters, the cursor blinks on the beat; the log reads the signal it
// woke up for (the track title and artist). Right: the freighter assembles in wireframe, one module group per beat across
// the first part of the window, a fresh group flashing hot as it lands; every kick sends a power pulse down the spine
// from the engines to the bridge, and the eight power buses (the mel bands) fill as the ship comes up. The payoff: on the
// last bar the log closes with SYSTEMS NOMINAL and the ship rings once with full power.
import { showTrack } from '../../show/track-registry.ts';
import { clamp, ease, pulse } from '../../show/util.ts';
import { blocks, col, data, frame, lin, rot, say, seg3, tag, term, voice, type P3 } from './kit.ts';
import { freighter, type Model } from './models.ts';
import { HaulPlate, type Draw } from './plate.ts';
import { lastOnset } from './util.ts';

const SHIP: Model = freighter();

export default class Wake extends HaulPlate {
  lines: string[] = [];
  info() { return { no: '01', name: 'Cold Start', sub: 'AUGUR FLIGHT COMPUTER  //  REV 9.04  //  BOOT SEQUENCE', log: 'AUGUR ONLINE  //  CREW IN CRYO  //  ORE 48,200 T  //  ROUTE KESTREL DEPOT TO HOME  //  REACTOR COLD  //  LISTENING ON ALL BANDS  //  ' }; }
  override setup() {
    const p = { ...showTrack().params, ...this.ctx.params } as Record<string, string>;
    const title = (p.title || 'UNKNOWN SIGNAL').toUpperCase(), artist = (p.artist || 'SOURCE UNRESOLVED').toUpperCase();
    this.lines = [
      'AUGUR FLIGHT COMPUTER  REV 9.04', 'MEMORY CHECK ........... 65536K OK', 'BUS A-H .............. CONTINUITY OK', 'REACTOR ............... COLD / SAFE',
      'NAV GYROS ............. SPIN-UP', 'COMMS ARRAY ........... LISTENING', 'CREW .................. 6 IN CRYO', 'CARGO ................ 48,200 T ORE',
      'SIGNAL DETECTED ON BAND 7', `> DECODE: ${title}`, `> SOURCE: ${artist}`, 'ROUTE ................. HOME', 'DRIVE ................. STANDBY',
    ];
  }

  draw(d: Draw) {
    const { f, lb, c, th } = d, au = this.ctx.audio, { start, end } = this.ctx, t = f.t;
    const beat = d.s.beat, bars = Math.max(1, au.songBarAt(end) - au.songBarAt(start));
    const q = clamp((au.songBarAt(t) - au.songBarAt(start)) / Math.max(1.5, bars * .6));
    const last = au.songBarAt(end) - au.songBarAt(t) <= 1, ring = last ? pulse(t, au.songBarTime(Math.floor(au.songBarAt(end) - 1)), .4) : 0;

    // ------------------------------------------------ the boot log
    const L = d.on(2);
    c.globalAlpha = L;
    frame(c, 56, 150, 700, 800, { name: 'System Log', no: 'A', fill: 'rgba(2,8,11,.6)' });
    const nBeats = (t - start) / beat, hats = au.events('hat', start, t).length;
    const shown: { s: string; k: number }[] = [];
    const total = this.hot ? this.lines.length + Math.floor(nBeats) : Math.floor(nBeats) + 1;
    for (let i = 0; i < total; i++) {
      const s = i < this.lines.length ? this.lines[i]! : `HEARTBEAT ${String(i - this.lines.length + 1).padStart(4, '0')} ........ OK`;
      const age = nBeats - i;
      const k = this.hot ? 1 : clamp(age / .6 + Math.min(.4, hats * .02));
      shown.push({ s, k });
    }
    const rows = shown.slice(-21);
    rows.forEach((r, i) => {
      const n = Math.floor(r.s.length * r.k), s = r.s.slice(0, n), y = 212 + i * 34;
      const hi = r.s.startsWith('>') || r.s.startsWith('SIGNAL');
      voice(c, s, 84, y, 30, { color: col(hi ? 'yellow' : 'cyan', hi ? 1 : .92) });
      if (i === rows.length - 1 && r.k < 1 || i === rows.length - 1 && Math.floor(f.beat) % 2 === 0) {
        c.font = term(30);
        c.fillStyle = col('ice', .9);
        c.fillRect(84 + c.measureText(s).width + 2, y - 22, 13, 26);
      }
    });
    if (q >= 1) {
      const k = this.hot ? 1 : clamp(au.songBarAt(t) - au.songBarAt(start) - bars * .6);
      c.globalAlpha = L;
      tag(c, 'Systems nominal', 84, 896, 18, 'yellow', { solid: .55 + .45 * Math.max(ring, 1 - k * .5) });
    }
    c.globalAlpha = 1;

    // ------------------------------------------------ the freighter
    const cam = this.cam;
    cam.dist = 31 - 3 * ease.outCubic(q); cam.focal = 1150; cam.cx = 1460; cam.cy = 440; cam.near = .5; cam.fogNear = 24; cam.fogFar = 50;
    cam.yaw = .5 + t * .1; cam.pitch = .3 + .04 * Math.sin(t * .4); cam.target = [0, 0, 0];
    const groupsOn = this.hot ? SHIP.groups : q * SHIP.groups;
    const k0 = lastOnset(au, 'kick', t, .5), kAge = t - k0;
    for (let i = 0; i < SHIP.edges.length; i++) {
      const g = SHIP.group[i]!;
      if (g >= groupsOn) continue;
      const fresh = this.hot ? 0 : clamp(1 - (groupsOn - g) / 1.2);
      const [a, b] = SHIP.edges[i]!;
      const glow = 1 + .9 * th + 1.8 * fresh + 1.6 * ring;
      seg3(lb, cam, a, b, 1.6 + fresh, fresh > .5 ? lin('ice', glow) : lin('cyan', glow * .8), d.on(3) * (.55 + .45 * (1 - fresh * .3)));
    }
    // kick power pulse: a bright packet down the spine, engine to bridge
    if (kAge < 1.2 && groupsOn > 1) {
      const x = -10 + kAge * 22;
      if (x < 10) for (const z of [-.24, .24]) seg3(lb, cam, [x - 1.4, .24, z], [x, .24, z], 3, lin('yellow', 2.4 * (1 - kAge / 1.2)), 1);
    }
    // engine glow cones scale with the bass
    if (groupsOn > 7) {
      const bass = clamp(au.env('bass', t) * 1.2);
      for (const y of [-.62, .62]) for (const z of [-.62, .62]) {
        const tip: P3 = [-10.7 - 1.2 - 2.4 * bass, y * 1.3, z * 1.3];
        for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2; seg3(lb, cam, [-10.7, y + Math.cos(a) * .58, z + Math.sin(a) * .58], tip, 1.2, lin('violet', .7 + 1.4 * bass), .6 * bass); }
      }
    }
    // the ship's ground track: a level reference ring under it
    for (let k = 0; k < 64; k++) {
      const a0 = k / 64 * Math.PI * 2, a1 = (k + 1) / 64 * Math.PI * 2;
      seg3(lb, cam, rot([Math.cos(a0) * 7.5, -2.4, Math.sin(a0) * 7.5], 0), [Math.cos(a1) * 7.5, -2.4, Math.sin(a1) * 7.5], 1, lin('dim', 1.4), d.on(3) * .6);
    }

    // ------------------------------------------------ assembly status + power buses
    c.globalAlpha = d.on(4);
    frame(c, 800, 150, 1064, 600, { name: 'Vessel Assembly', no: 'B' });
    const names = ['SPINE', 'BRIDGE', 'CARGO 1', 'CARGO 2', 'CARGO 3', 'CARGO 4', 'ENGINE', 'NOZZLES', 'RADIATORS', 'COMMS'];
    names.forEach((n, i) => {
      const ok = i < groupsOn, y = 196 + i * 26;
      data(c, n, 828, y, 13, { color: col(ok ? 'cyan' : 'dim', ok ? 1 : .8), track: 2 });
      data(c, ok ? 'ONLINE' : '------', 990, y, 13, { color: col(ok ? (i === Math.floor(groupsOn) - 1 && !this.hot ? 'yellow' : 'teal') : 'dim'), track: 2 });
    });
    data(c, `ASSEMBLY ${String(Math.round(Math.min(groupsOn, SHIP.groups) / SHIP.groups * 100)).padStart(3, '0')}%`, 828, 470, 15, { color: col('yellow'), track: 3 });
    frame(c, 800, 790, 1064, 160, { name: 'Power Buses', no: 'C' });
    for (let i = 0; i < 8; i++) {
      const v = clamp(Math.pow(au.mel(t, 3 + i * 7), 1.6) * (.3 + .7 * Math.min(1, groupsOn / SHIP.groups)) + ring * .4);
      const x = 830 + i * 128;
      blocks(c, x, 812, 100, 104, 10, v, { vertical: true, gap: 3 });
      data(c, `BUS ${'ABCDEFGH'[i]}`, x, 936, 12, { color: col('cyan', .8), track: 2 });
    }
    say(c, 'Long Haul', 1840, 724, 22, { color: col('ice', .85), align: 'right' });
    c.globalAlpha = 1;
  }
}
