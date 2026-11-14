// Transitions v3, item 2 (docs/design/TRANSITIONS-V3.md section 2): song-structure-aware transitions. Pins, without a browser or GPU:
//  - the pure planner (src/transition-structure.ts): hard cuts on drop downbeats, tension fades that grow with the build and end by the drop,
//    Cross dissolve in breaks and breakdowns, Smart random weighted by section role, and the fallback (no map, a fixed style, classic Random)
//    returning exactly what the stored style resolves to today;
//  - the scene-clock hook (src/mpc-scene-clock.ts adjustFade): the fade window takes the planned length, a cut removes it, scenes cap it,
//    and the window replays after evaluating other positions;
//  - the real host (tools/host-harness.mjs) with a complete song map: the NERV wire (worker-owned) and the host compositor (host-owned)
//    cut, dissolve, stretch and pick by role at the right boundaries, replay after seeks, and keep sending the stored selector without a map.
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {boot} from './host-harness.mjs';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const near = (a, b, m, eps = 1e-6) => { assert.ok(Math.abs(a - b) <= eps, `${m}: ${a} vs ${b}`); checks++; };

const bundle = await build({stdin: {contents: `export * from './src/transition-structure.ts'; export { resolveTransitionMode, TRANSITION_META } from './src/mpc-transition.ts'; export { compileSceneClock } from './src/mpc-scene-clock.ts';`,
  resolveDir: resolve('.'), loader: 'ts'}, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error'});
const S = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

// 120 BPM, a downbeat every 2 s; one section of each role
const SECTIONS = [['intro', 0, 8], ['groove', 8, 24], ['build', 24, 40], ['drop', 40, 56], ['break', 56, 64], ['breakdown', 64, 72], ['outro', 72, 80]];
const MAP = {version: 1, duration: 80, bpm: 120, confidence:{tempo:1,downbeat:1,sections:1}, fps: 100, beats: Array.from({length: 160}, (_, i) => i * .5), downbeats: Array.from({length: 40}, (_, i) => i * 2), bar0: 0,
  sections: SECTIONS.map(([role, start, end]) => ({name: role, role, start, end, energy: .5})), features: {}, onsets: {}, spectrum: {frames: 0}, confidence: {tempo: .9, downbeat: .9, sections: .9}, approximations: []};

// ---------------------------------------------------------------- 1. the planner
{
  const L = (requested, at, seconds = 1, beats = 2, map = MAP) => S.structureLength(map, requested, at, seconds, beats);
  for (const requested of [0, 1, 17, 24]) for (const at of [8, 24, 40, 44, 56]) eq(L(requested, at), {seconds: 1, beats: 2, reason: 'none'}, `style ${requested} at ${at}: length unchanged`);
  eq(L(32, 40, 1, 2, null), {seconds: 1, beats: 2, reason: 'none'}, 'no map: unchanged');
  for (const requested of [31, 32]) {
    eq(L(requested, 40).reason, 'drop-cut', 'drop start downbeat: cut'); eq(L(requested, 44).seconds, 0, 'a downbeat inside the drop: cut');
    eq(L(requested, 41).reason, 'none', 'off the downbeat inside a drop: no cut'); near(L(requested, 40.05).seconds, 0, 'within the downbeat tolerance');
    eq(L(requested, 8).reason, 'none', 'groove: unchanged');
    const t = L(requested, 24); eq(t.reason, 'build-tension'); near(t.seconds, 4, 'a 16 s build: a quarter of 32 beats is 8 beats = 4 s'); near(t.beats, 8, 'in beats');
    near(L(requested, 38).seconds, 2, 'a tension fade always ends by the drop');
    eq(L(requested, 24, 6, 12).seconds, 6, 'never shorter than the plan');
  }
  // longer builds give longer fades (up to 16 beats)
  const lengths = [4, 8, 16, 32, 64, 128].map(bars => { const end = 24 + bars * 2; const m = {...MAP, sections: [{role: 'build', start: 24, end}, {role: 'drop', start: end, end: end + 16}]}; return S.structureLength(m, 32, 24, .5, 1).seconds; });
  ok(lengths.every((x, i) => i === 0 || x >= lengths[i - 1]), `tension grows with the build (${lengths})`); near(Math.max(...lengths), 8, 'at most 16 beats');

  const St = (requested, at, seed = 1, cx = {}) => S.structureStyle(MAP, requested, seed, at, {beatsTotal: 4, boundary: 2, nervPair: false, reducedMotion: false, ...cx});
  for (const requested of [0, 1, 17, 22, 24, 15]) for (const at of [0, 24, 40, 56]) for (const seed of [1, 99]) {
    const got = St(requested, at, seed); eq(got.mode, S.resolveTransitionMode(requested, seed, {beatsTotal: 4, boundary: 2, nervPair: false, reducedMotion: false}), `style ${requested}: resolves as today`); eq(got.reason, 'none');
  }
  for (const seed of [1, 2, 3]) eq(S.structureStyle(null, 32, seed, 40, {beatsTotal: 4}).mode, S.resolveTransitionMode(32, seed, {beatsTotal: 4}), 'no map: Smart random as today');
  for (const requested of [31, 32]) {
    eq(St(requested, 40), {mode: 15, reason: 'drop-cut', role: 'drop'}, 'drop downbeat: Cut');
    for (const at of [56, 60, 64, 70]) eq(St(requested, at).mode, 1, `${at}: a dissolve in breaks and breakdowns`);
  }
  eq(St(31, 8).reason, 'none', 'Random · all styles keeps its uniform pick outside the structural moments');
  // Smart random by role: deterministic per seed, the role shows in the distribution
  const counts = role => { const at = {intro: 2, groove: 10, build: 26, drop: 41, outro: 74}[role], c = new Map(); for (let seed = 0; seed < 2000; seed++) { const m = St(32, at, seed).mode; c.set(m, (c.get(m) ?? 0) + 1); } return c; };
  const intro = counts('intro'), outro = counts('outro'), build = counts('build'), drop = counts('drop'), groove = counts('groove');
  ok((intro.get(23) ?? 0) > (outro.get(23) ?? 0) * 2, `intro prefers CRT On (${intro.get(23)} vs ${outro.get(23)})`);
  ok((outro.get(22) ?? 0) > (intro.get(22) ?? 0) * 2, `outro prefers CRT Off (${outro.get(22)} vs ${intro.get(22)})`);
  const family = (c, f) => [...c].filter(([m]) => S.TRANSITION_META[m].family === f).reduce((a, [, n]) => a + n, 0);
  ok(family(build, 'build') > family(groove, 'build') * 2, `builds prefer build styles (${family(build, 'build')} vs ${family(groove, 'build')})`);
  ok(family(drop, 'glitch') > family(groove, 'glitch'), `drops prefer glitch styles (${family(drop, 'glitch')} vs ${family(groove, 'glitch')})`);
  ok(family(groove, 'push') + family(groove, 'wipe') > family(intro, 'push') + family(intro, 'wipe'), 'grooves prefer pushes and wipes');
  for (let seed = 0; seed < 200; seed++) { eq(St(32, 10, seed), St(32, 10, seed), 'deterministic'); const m = St(32, 10, seed, {reducedMotion: true}).mode; ok(S.TRANSITION_META[m].calm, `reduced motion never picks ${m}`); ok(m !== 0 && m !== 15 && m < 31, 'a concrete style'); }
  for (let seed = 0; seed < 200; seed++) { const m = St(32, 10, seed, {beatsTotal: 1}).mode; ok(S.TRANSITION_META[m].minBeats <= 1, `fits a 1-beat fade (${m})`); }
  ok(S.onDownbeat(MAP, 2.1) && !S.onDownbeat(MAP, 2.2) && S.onDownbeat(MAP, 0), 'downbeat tolerance: a quarter beat, at most 120 ms');
  eq([S.roleAt(MAP, 0), S.roleAt(MAP, 24), S.roleAt(MAP, 39.99), S.roleAt(MAP, 40), S.roleAt(null, 3)], ['intro', 'build', 'build', 'drop', null], 'role at a boundary belongs to the section that starts there');
}

// ---------------------------------------------------------------- 2. the scene-clock hook
{
  const clock = S.compileSceneClock({enabled: true, bpm: 120, confidence:{tempo:1,downbeat:1,sections:1}, offsetSeconds: 0, barsPerScene: 2, seed: 5});
  const spec = {timing: 2 + 1, randomSet: 31, anchor: 0, fixedMs: 2000};   // 2 beats = 1 s
  const order = [0, 1, 2];
  const hooks = {adjustFade: (n, at, seconds, beats) => S.structureLength(MAP, 32, at, seconds, beats)};
  const at = t => clock.at(t, order, false, [], spec, hooks);
  eq(at(40.5).fade, null, 'drop downbeat: no fade window (a cut)'); ok(at(8.5).fade && near(at(8.5).fade.seconds, 1, 'groove: the plan') === undefined, 'groove keeps its window');
  const w = at(24.5).fade; near(w.seconds, 4, 'build: the window takes the tension length'); near(w.progress, .125, 'progress over the longer window');
  near(at(27.9).fade.progress, .975, 'still inside the longer window'); eq([at(28.2).fade.ordinal, at(28.2).fade.start], [7, 28], 'the next boundary (still in the build) opens its own tension window');
  const capped = {adjustFade: () => ({seconds: 99, beats: 198})}; near(clock.at(24.5, order, false, [], spec, capped).fade.seconds, 4, 'a scene caps any length');
  const plain = clock.at(24.5, order, false, [], spec); near(plain.fade.seconds, 1, 'without the hook: the plan');
  at(60); at(3); eq(at(24.5), at(24.5), 'the window replays after evaluating other positions');
}

// ---------------------------------------------------------------- 3. the real host
const wire = async (env, t) => { await env.audio(t + 7.3, false); await env.audio(t, false); await env.tick(3); return env.renders().map(x => x.r.nerv).filter(Boolean).at(-1); };
{
  // worker-owned: two NERV presets, Smart random, 2-beat fades
  const env = await boot(['NERV magi', 'NERV radar'], {transition: 32}, {songMap: MAP});
  const drop = await wire(env, 40.5); eq(drop.previousScene, undefined, 'drop downbeat: no outgoing plate (a hard cut)');
  const inDrop = await wire(env, 44.5); eq(inDrop.previousScene, undefined, 'a downbeat inside the drop: cut');
  const brk = await wire(env, 56.5); ok(brk.previousScene, 'break: a fade'); eq(brk.transitionMode, 1, 'break: Cross dissolve on the wire');
  eq((await wire(env, 64.5)).transitionMode, 1, 'breakdown: Cross dissolve');
  const bld = await wire(env, 24.5); near(bld.fadeSeconds, 4, 'build: the tension length on the wire'); near(bld.blend, .125, 'build: blend over the longer fade');
  const groove = await wire(env, 12.5); ok(groove.transitionMode !== 32 && groove.transitionMode !== 15 && groove.transitionMode < 31, `groove: Smart random resolved by role (${groove.transitionMode})`);
  eq(await wire(env, 12.5), groove, 'replays after seeking away and back');
  // Random · all styles: structural moments only
  const r31 = await boot(['NERV magi', 'NERV radar'], {transition: 31}, {songMap: MAP});
  eq((await wire(r31, 12.5)).transitionMode, 31, 'Random · all styles travels as stored outside structural moments');
  eq((await wire(r31, 56.5)).transitionMode, 1, 'and dissolves in a break'); eq((await wire(r31, 40.5)).previousScene, undefined, 'and cuts on a drop downbeat');
  // a fixed style ignores the song
  const fixed = await boot(['NERV magi', 'NERV radar'], {transition: 17}, {songMap: MAP});
  for (const t of [40.5, 56.5, 24.5]) { const f = await wire(fixed, t); eq(f.transitionMode, 17, `fixed style at ${t}`); ok(f.previousScene, `fixed style fades at ${t}`); near(f.fadeSeconds, 1, `fixed style length at ${t}`); }
  // no map: the stored selector as today
  const none = await boot(['NERV magi', 'NERV radar'], {transition: 32});
  for (const t of [40.5, 56.5, 24.5]) { const f = await wire(none, t); eq(f.transitionMode, 32, `no map at ${t}: Smart random travels as stored`); near(f.fadeSeconds, 1, `no map at ${t}: plan length`); }
}
{
  // host-owned: two AVS presets
  const env = await boot(['avs 0', 'avs 1'], {transition: 32}, {songMap: MAP});
  const runAt = async t => { const before = env.log.length; await env.audio(t + 7.3, false); await env.audio(t, false); await env.tick(4); return env.log.slice(before).filter(e => e.draws.length).at(-1) ?? null; };
  eq(await runAt(40.5), null, 'host-owned drop downbeat: no transition');
  const brk = await runAt(56.5); ok(brk, 'host-owned break: a transition'); eq(brk.instance.mode, 1, 'host-owned break: Cross dissolve');
  const bld = await runAt(24.5); near(bld.draws.at(-1).progress, .125, 'host-owned build: progress over the tension length');
  const g1 = await runAt(12.5), g2 = await runAt(12.5); eq([g2.instance.mode, g2.options.seed], [g1.instance.mode, g1.options.seed], 'host-owned role pick replays');
  ok(g1.instance.mode !== 32 && g1.instance.mode < 31, 'host-owned groove: a concrete style');
}
console.log(`Transition structure checks passed (${checks}): drop cuts, build tension, break dissolves, role-weighted Smart random, fallback without a map, scene-clock hook, worker- and host-owned paths with seeks.`);
