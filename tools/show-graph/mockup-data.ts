// Show graph engine phase 0: real data for the magi and battery mockups (docs/design/show-graph/).
//
// Loads the NERV reference fixture exactly as the show worker does (src/show-render.worker.ts: AudioData over the song map and
// its spectrum, planShow with the stills tool's params), resolves each plate's story, event lists and signal values at the
// mockup's still time, and embeds them next to the draft plate graphs in docs/design/show-graph/data.js.
//
// The graph runtime does not exist yet (phase 1), so the values are computed with the port's own formulas: the helpers are
// imported from src/shows/nerv/, and the few lines of plate logic that are private to a Scene class are repeated here with
// their source lines. In phase 1 this tool is replaced by evaluating the compiled plate graph at the same time.
// Not part of any check or build. Run: node tools/show-graph/mockup-data.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AudioData } from '../../src/show/audio.ts';
import { planShow } from '../../src/show/plan.ts';
import { SHOW_DEFS } from '../../src/shows/defs.ts';
import { clamp, ease, frameIdx, hash, prog, pulse, smoothstep } from '../../src/show/util.ts';
import { barTime, duck, songBar } from '../../src/shows/nerv/_eva.ts';
import { lastIdx, vocalChops } from '../../src/shows/nerv/battery-kit.ts';
import { nervText } from '../../src/shows/nerv/show-text.ts';
import type { Frame } from '../../src/show/scene.ts';
import type { SongMapJSON } from '../../src/song-map/types.ts';

const ROOT = process.argv[2]!;
const OUT = join(ROOT, 'docs/design/show-graph');
const FIX = join(ROOT, 'tools/fixtures/nerv-reference');
// the stills tool's params (tools/render-show-stills.mjs PARAMS)
const PARAMS = { title: 'NEON OVERDRIVE', artist: 'mroneilovealot', titleJp: 'ネオン・オーバードライブ', unit: '', unitJp: '' };
const MAGI_T = 15.5, BATTERY_T = 63.4;

const map = JSON.parse(readFileSync(join(FIX, 'song-map.json'), 'utf8')) as SongMapJSON;
const spec = new Uint8Array(readFileSync(join(FIX, 'spectrum.bin')));
const song = new AudioData(map, { spec });
const plan = planShow(map, SHOW_DEFS.nerv, PARAMS);
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const r2 = (x: number) => Math.round(x * 100) / 100;

function plate(id: string) {
  const p = plan.find((x) => x.id === id)!;
  return { p, au: song.withBarMap(p.barMap) };
}
/** The Frame fields the helpers read (engine.ts frameFor). */
function frameAt(au: AudioData, t: number, s: number, e: number): Frame {
  const beat = au.beatAt(t), bar = au.barAt(t);
  return { t, dt: 1 / 60, lt: t - s, p: (t - s) / (e - s), start: s, end: e, seeked: false, preroll: false, beat, bar, beatPhase: beat - Math.floor(beat), barPhase: bar - Math.floor(bar), a: au.sample(t), under: null, tin: 1, tout: 0 };
}
function clockValues(au: AudioData, f: Frame) {
  const hb = songBar(au, f.t), bi = Math.floor(hb);
  return { t: r2(f.t), lt: r2(f.lt), p: r3(f.p), frame: frameIdx(f.t), homeBar: r2(hb), beatInBar: Math.floor((hb - bi) * au.beatsPerBar) + 1, bpm: r2(au.bpm) };
}

// ------------------------------------------------------------------ magi
function magi() {
  const { p, au } = plate('magi');
  const s = p.start, e = p.end, t = MAGI_T;
  // magi.ts:56-78 (init): the votes and the system log
  const uni = barTime(au, 6);
  const snares = au.events('snare', s - 0.1, e).map((x) => x[0]);
  const kicks = au.events('kick', s - 0.02, e).filter((k) => k[1] > 0.35);
  const votes: { t: number; u: number; ok: boolean; all?: boolean; clap?: boolean }[] = [];
  let n = 0, excluded = 0;
  for (const [kt] of kicks) {
    if (kt >= uni - 0.03 && kt < uni + 0.03) { excluded++; continue; }
    const clap = snares.some((st) => Math.abs(st - kt) < 0.05);
    votes.push({ t: kt, u: n % 3, ok: kt >= uni ? true : !clap, clap });
    n++;
  }
  for (let u = 0; u < 3; u++) votes.push({ t: uni, u, ok: true, all: true });
  votes.sort((a, b) => a.t - b.t);
  const hats = au.events('hat', s - 2, e).map((h) => h[0]);
  // magi.ts:87-111, 294-306, 326-331 (render) at t
  const f = frameAt(au, t, s, e);
  const dk = duck(f, au);
  const clapHit = au.hit('snare', t, 0.1);
  const state = (u: number) => { let v: (typeof votes)[number] | null = null; for (const x of votes) { if (x.t > t) break; if (x.u === u) v = x; } return v; };
  const states = [0, 1, 2].map(state);
  const nOk = states.filter((x) => x?.ok).length, nNo = states.filter((x) => x && !x.ok).length;
  const past = votes.filter((v) => v.t <= t);
  const nA = past.filter((v) => v.ok).length;
  const unanimous = t >= uni;
  const mel = au.melFrame(t);
  const bands: [number, number][] = [[0, 20], [21, 42], [43, 63]];
  const load = bands.map(([b0, b1]) => { let sum = 0; for (let b = b0; b <= b1; b++) sum += mel[b]!; return clamp(smoothstep(0.25, 0.95, sum / (b1 - b0 + 1)) * (0.85 + 0.25 * dk)); });
  const k0 = f.lt;
  const post = {
    ca: 0.8 + 2.2 * clapHit + 3 * Math.exp(-k0 / 0.12) + (unanimous ? 2.5 * pulse(t, uni, 0.12) : 0),
    flash: 0.45 * Math.exp(-k0 / 0.09) + (unanimous ? 0.3 * pulse(t, uni, 0.08) : 0),
    zoom: 1 + 0.035 * Math.exp(-k0 / 0.15) + 0.004 * dk,
  };
  const on = (g: number) => { const q = (f.lt - g * 0.05) / 0.22; return q >= 1 ? 1 : q <= 0 ? 0 : hash(frameIdx(t), g) < q ? 1 : 0.15; };
  const lastVote = past[past.length - 1];
  const res = unanimous ? 3 : nOk >= 2 ? 1 : nNo >= 2 ? 2 : 0;
  return {
    t, window: [r3(s), r3(e)], home: p.barMap, role: p.role,
    bars: [2, 3, 4, 5, 6, 7].map((k) => [k, r3(barTime(au, k))]),
    story: { beats: [['deliberating', r3(s)], ['unanimous', r3(uni)]], state: unanimous ? 1 : 0, timeTo: r3(Math.max(0, uni - t)), progress: r3(clamp((t - s) / (uni - s))) },
    counts: { kicks: kicks.length, claps: snares.length, excluded, votes: votes.length, hats: hats.length, rows: hats.length + votes.length + 30 },
    votes: votes.map((v) => ({ t: r3(v.t), u: v.u, ok: v.ok, all: !!v.all, clap: !!v.clap })),
    values: {
      clock: clockValues(au, f), rms: r3(f.a.rms), drums: r3(f.a.drums), kick: r3(f.a.kick), clapHit: r3(clapHit), duck: r3(dk),
      hatN: hats.filter((h) => h <= t).length, groundK: r3(dk * 0.6 + f.a.kick * 0.4),
      tally: { u: states.map((x) => (x ? (x.ok ? 1 : -1) : 0)), approve: nA, reject: past.length - nA, majority: res, lastVote: lastVote ? r3(lastVote.t) : null, query: past.length },
      resolution: ['審議中 DELIBERATING', '承認 APPROVED 2/3', '否決 REJECTED 2/3', '可決 PASSED UNANIMOUS'][res],
      load: load.map(r3), power: [0, 1, 2, 3, 4, 5, 6].map(on), post: { ca: r3(post.ca), flash: r3(post.flash), zoom: r3(post.zoom) },
    },
  };
}

// ------------------------------------------------------------------ battery
function battery() {
  const { p, au } = plate('battery');
  const s = p.start, e = p.end, t = BATTERY_T;
  // battery.ts:53-76 (init)
  const T = { s, e, cut: 0, b30: barTime(au, 30), b31: barTime(au, 31), b32: barTime(au, 32), b33: barTime(au, 33), b34: barTime(au, 34), hit: 0 };
  T.cut = au.events('kick', s, s + 1.2).find((k) => k[1] > 0.5)?.[0] ?? s + 0.45;
  T.hit = au.events('kick', T.b34 + 0.6, e - 0.15).find((k) => k[1] > 0.8)?.[0] ?? T.b34 + 1.2;
  const kicks = au.events('kick', T.cut + 0.01, T.b34 - 0.08).filter((k) => k[1] > 0.3);
  const kTot = kicks.reduce((a, k) => a + k[1], 0) || 1;
  const chops = vocalChops(au, T.b31 - 0.25, T.b34 - 0.05);
  const snares = au.events('snare', s, e).filter((x) => x[1] > 0.3).map((x) => x[0]);
  const hats = au.events('hat', s - 6, e).map((x) => x[0]);
  // battery.ts:79-88: drain(t), remain(t)
  const drain = (x: number) => {
    if (x <= T.cut) return 0;
    if (x >= T.b34) return 1;
    const q = (x - T.cut) / (T.b34 - T.cut);
    let k = 0;
    for (const [kt, w] of kicks) { if (kt > x) break; k += w * ease.outCubic(clamp((x - kt) / 0.07)); }
    return clamp(0.72 * Math.pow(q, 1.9) + 0.28 * (k / kTot));
  };
  const remain = (x: number) => 300 * (1 - drain(x));
  const CHOP_EN = ['ANGEL SIGNAL', 'VOLTAGE DROP', 'VOICE INTERFERENCE', 'OUTPUT UNSTABLE', 'PATTERN BLUE', 'POWER FAULT', 'SYNC NOISE', 'CHARGE WARNING'];
  let t60 = T.b33; for (let tt = T.cut; tt < T.b34; tt += 0.01) if (remain(tt) <= 60) { t60 = tt; break; }
  const evs = [[T.cut, 'EXTERNAL POWER CUT'], [T.cut + 0.45, 'INTERNAL BATTERY ON'], [T.cut + 0.9, 'NO S² ENGINE'], [T.b30, 'DRAIN RATE RISING'], [T.b30 + 0.9, 'RESERVE STANDBY'], [t60, 'ONE MINUTE LEFT'], [T.b34, 'ACTIVITY LIMIT'],
    ...chops.map((c, i) => [c, CHOP_EN[i % CHOP_EN.length]!] as [number, string])].sort((a, b) => (a[0] as number) - (b[0] as number)) as [number, string][];
  // battery.ts:90-110, 159-179 (render) at t
  const f = frameAt(au, t, s, e);
  const dk = duck(f, au), kick = au.hit('kick', t, 0.08), snHit = au.hit('snare', t, 0.06);
  const zero = t >= T.b34, hitOn = t >= T.hit, racing = t >= T.b31 && !zero;
  const roll = smoothstep(T.b32, T.b34, t);
  const alarm = zero ? 0.3 + 0.4 * ((t - T.b34) * 2.222 % 1 < 0.5 ? 1 : 0) : clamp(roll * 0.4 + snHit * roll * 0.8);
  const ci = lastIdx(chops, t), chopP = pulse(t, ci >= 0 ? chops[ci]! : -9, 0.07);
  const heat = zero ? 1 : smoothstep(T.b33 - 0.2, T.b34, t) * 0.55;
  const R = remain(t), d = drain(t);
  const riser = zero && !hitOn ? smoothstep(T.b34 + 0.75, T.hit, t) : 0, hitP = hitOn ? pulse(t, T.hit, 0.1) : 0;
  const glitch = clamp(chopP * 0.9 + riser * 0.8 * (hash(frameIdx(t), 5) < 0.5 ? 1 : 0.3) + hitP * 0.7 + 0.5 * pulse(t, T.cut, 0.08) + 0.6 * pulse(t, T.b34, 0.07));
  const cells = ([[0, 0.45], [0.45, 0.8], [0.8, 1]] as [number, number][]).map(([a, b]) => r3(1 - clamp((d - a) / (b - a))));
  const bm = au.bassMidi(t);
  const fmt = (r: number) => { const cs = Math.max(0, Math.floor(r * 100)); return `${String(Math.floor(cs / 6000)).padStart(2, '0')}:${String(Math.floor((cs % 6000) / 100)).padStart(2, '0')}:${String(cs % 100).padStart(2, '0')}`; };
  const curve = Array.from({ length: 241 }, (_, i) => { const x = s + ((e - s) * i) / 240; return [r3(x), r3(drain(x))]; });
  const rms = Array.from({ length: 121 }, (_, i) => { const x = s + ((e - s) * (i + 0.5)) / 121; return r3(Math.pow(clamp(au.env('rms', x)), 1.3)); });
  const post = {
    ca: 0.8 + 1.6 * snHit * roll + 3 * chopP + 3.5 * Math.exp(-f.lt / 0.1) + 3 * pulse(t, T.cut, 0.12) + 4 * hitP,
    flash: 0.35 * pulse(t, T.cut, 0.07) + 0.25 * pulse(t, T.b34, 0.08) + 0.18 * pulse(t, T.hit, 0.04),
    zoom: 1 + 0.004 * dk + 0.02 * pulse(t, T.cut, 0.12) + 0.03 * hitP + 0.012 * riser,
  };
  return {
    t, window: [r3(s), r3(e)], home: p.barMap, role: p.role,
    bars: [29, 30, 31, 32, 33, 34, 35].map((k) => [k, r3(barTime(au, k))]),
    story: { beats: [['external', r3(s)], ['cut', r3(T.cut)], ['racing', r3(T.b31)], ['roll', r3(T.b32)], ['heat', r3(T.b33 - 0.2)], ['zero', r3(T.b34)], ['hit', r3(T.hit)], ['off', r3(e - 0.17)]], state: t >= T.b34 ? 5 : t >= T.b33 - 0.2 ? 4 : t >= T.b32 ? 3 : t >= T.b31 ? 2 : t >= T.cut ? 1 : 0 },
    counts: { kicks: kicks.length, kTot: r3(kTot), chops: chops.length, snares: snares.length, hats: hats.length, warnings: evs.length },
    kicks: kicks.map(([kt, w]) => [r3(kt), r3(w)]), chops: chops.map(r3), curve, rms,
    warnings: evs.map(([et, en]) => [r3(et), en, fmt(remain(et))]),
    values: {
      clock: clockValues(au, f), duck: r3(dk), kick: r3(kick), snHit: r3(snHit), bass: r3(au.env('bass', t)), bassHz: bm > 0 ? r2(440 * Math.pow(2, (bm - 69) / 12)) : 0,
      kw: Math.round(clamp(au.env('rms', t)) * 1850), drain: r3(d), remain: r2(R), remainText: fmt(R), rate: r2((remain(t - 0.06) - remain(t + 0.06)) / 0.12),
      alarm: r3(alarm), heat: r3(heat), chopP: r3(chopP), snN: lastIdx(snares, t) + 1, hatN: lastIdx(hats, t) + 1, racing, zero, cells, glitch: r3(glitch),
      uKick: r3(zero ? 0 : dk * 0.6 + kick * 0.4), post: { ca: r3(post.ca), flash: r3(post.flash), zoom: r3(post.zoom) },
    },
  };
}

// the draft plate graphs are embedded when present (docs/design/show-graph/graphs/, not written yet: see node-engine-handoff.md)
const graphs = Object.fromEntries(['magi', 'battery'].filter((id) => existsSync(join(OUT, 'graphs', `${id}.plate.json`))).map((id) => [id, JSON.parse(readFileSync(join(OUT, 'graphs', `${id}.plate.json`), 'utf8'))]));
const data = {
  note: 'Generated by tools/show-graph/mockup-data.mjs from the NERV reference fixture (tools/fixtures/nerv-reference). Do not hand-edit.',
  fixture: { duration: r2(map.duration), bpm: r2(map.bpm), sections: map.sections.map((x) => ({ name: x.name, role: x.role, start: r3(x.start), end: r3(x.end) })) },
  text: nervText(PARAMS),
  plan: plan.map((x) => ({ id: x.id, role: x.role, start: r3(x.start), end: r3(x.end), bars: [x.startBar, x.endBar] })),
  magi: magi(), battery: battery(), graphs,
};
writeFileSync(join(OUT, 'data.js'), `// Generated by tools/show-graph/mockup-data.mjs. Do not hand-edit.\nwindow.SHOW_GRAPH_DATA = ${JSON.stringify(data, null, 1)};\n`);
console.log(`data.js: magi ${data.magi.votes.length} votes, battery ${data.battery.kicks.length} kicks, ${data.battery.chops.length} chops, plan ${plan.length} plates`);
