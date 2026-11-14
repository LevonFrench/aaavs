// Transitions v3, item 1 (docs/design/TRANSITIONS-V3.md section 1): every absolute-clock fade has exactly one owner, for every scene kind.
// A review found clocked changes between show presets losing their fade: the show dispatch dropped the previous plate
// and the host suppressed its own fade for a show row, so neither side composed it. This check pins, without a browser or GPU:
//  - the pure owner rule (src/transition-owner.ts) for every pair of kinds, show engine on and off;
//  - the worker side: show plates of any show crossfade inside the show engine (src/show/preset-dispatch.ts), the wire fields validate;
//  - the real host (src/mpc-host.ts, bundled with fakes for DOM, canvases and workers; the fake workers answer every load and render):
//    for worker-owned pairs the incoming render request carries the previous plate and the clock's blend, and the host composites nothing;
//    for host-owned pairs the host keeps the outgoing preset, draws the transition at the clock's fade progress (midpoint 0.5) with a seed and
//    style that are a function of the boundary, and after a seek into the fade (paused and playing) reloads the previous preset and draws
//    the same transition at the same progress. Cut and an Auto fade turned off compose nothing on either side.
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {boot, CATALOG, index} from './host-harness.mjs';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const near = (a, b, m, eps = 1e-6) => { assert.ok(Math.abs(a - b) <= eps, `${m}: ${a} vs ${b}`); checks++; };

// ---------------------------------------------------------------- 1. the owner rule
const pure = await build({stdin: {contents: `export * from './src/transition-owner.ts'; export { showPresetWindow, showPresetEntry, previousPlateOf } from './src/show/preset-dispatch.ts'; export { validateNervClock } from './src/nerv-legacy-render.ts';`,
  resolveDir: resolve('.'), loader: 'ts'}, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
  // scene classes need GL: the dispatch only needs their identity
  plugins: [{name: 'scenes', setup(b) { b.onResolve({filter: /shows\/scenes\.ts$/}, () => ({path: 'scenes', namespace: 'stub'})); b.onLoad({filter: /.*/, namespace: 'stub'}, () => ({contents: `
    const cls = (show) => new Proxy({}, { get: (_, id) => typeof id === 'string' ? { show, id } : undefined });
    export const SHOW_SCENES = { nerv: cls('nerv'), 'pixel-stage': cls('pixel-stage') };`, loader: 'js'})); }}]});
const P = await import(`data:text/javascript;base64,${Buffer.from(pure.outputFiles[0].text).toString('base64')}`);
const side = {avs: {kind: 'avs'}, nerv: {kind: 'nerv', scene: 'magi'}, show: {kind: 'show', show: 'pixel-stage', plate: 'duel'}};
const expected = {
  // [previous][next] with the show engine on / off
  on: {avs: {avs: 'host', nerv: 'host', show: 'host'}, nerv: {avs: 'host', nerv: 'worker', show: 'worker'}, show: {avs: 'host', nerv: 'worker', show: 'worker'}},
  off: {avs: {avs: 'host', nerv: 'host', show: 'host'}, nerv: {avs: 'host', nerv: 'worker', show: 'worker'}, show: {avs: 'host', nerv: 'host', show: 'worker'}},
};
for (const engine of ['on', 'off']) for (const p of Object.keys(side)) for (const n of Object.keys(side)) {
  // a show preset always runs on the show engine; only NERV follows the device choice
  const onEngine = n === 'show' || (n === 'nerv' && engine === 'on');
  eq(P.clockFadeOwner(side[p], side[n], onEngine), expected[engine][p][n], `owner ${p} -> ${n} (show engine ${engine})`);
}
eq(P.clockFadeOwner({kind: 'nerv'}, side.nerv, true), 'host', 'a NERV row without a scene cannot be rendered by a worker');
eq(P.clockFadeOwner({kind: 'show', show: 'pixel-stage'}, side.show, true), 'host', 'a show row without a plate cannot either');
eq([P.previousPlateFields(side.nerv), P.previousPlateFields(side.show), P.previousPlateFields(side.avs), P.previousPlateFields({kind: 'hud'})],
  [{previousScene: 'magi'}, {previousShow: 'pixel-stage', previousPlate: 'duel'}, {}, {}], 'the wire names the previous plate');

// ---------------------------------------------------------------- 2. the worker side: show plates crossfade in the show engine
{
  const base = {time: 10.5, localTime: .5, progress: .1, bpm: 120, seed: 1, sceneStart: 10, sceneEnd: 14, previousSceneStart: 6, previousSceneEnd: 10, previousTime: 10, previousLocalTime: 4, fadeSeconds: 1};
  const stage = {show: 'pixel-stage', plate: 'select', pack: 'stage-night'};
  const w = P.showPresetWindow({...base, blend: .5, previousShow: 'pixel-stage', previousPlate: 'duel'}, stage);
  ok(w.previous && w.previous.id === 'duel' && w.previous.show === 'pixel-stage', 'stage from stage: the previous plate is in the window');
  ok(w.previous.end >= 11, 'the previous plate stays on screen through the fade');
  eq(P.showPresetEntry(w.previous, stage).params, {pack: 'stage-night'}, 'a previous plate of the same show shares the pack');
  eq(P.showPresetEntry(w.previous, stage).load().default, {show: 'pixel-stage', id: 'duel'}, 'and is built from its own show');
  const nervFromStage = P.showPresetWindow({...base, blend: .5, previousShow: 'pixel-stage', previousPlate: 'charge'}, {show: 'nerv', plate: 'magi'});
  ok(nervFromStage.previous?.show === 'pixel-stage' && P.showPresetEntry(nervFromStage.previous, {show: 'nerv', plate: 'magi'}).load().default.show === 'pixel-stage', 'NERV from stage');
  eq(P.showPresetEntry(nervFromStage.previous, {show: 'nerv', plate: 'magi'}).params, {}, 'another show\'s plate gets no pack');
  const stageFromNerv = P.showPresetWindow({...base, blend: .5, previousScene: 'radar'}, stage);
  ok(stageFromNerv.previous?.show === 'nerv' && stageFromNerv.previous.id === 'radar', 'stage from NERV');
  const done = P.showPresetWindow({...base, blend: 1, previousShow: 'pixel-stage', previousPlate: 'duel'}, stage);
  eq(done.previous, null, 'no previous plate once the fade is over'); ok(done.key !== w.key, 'and the window key changes');
  const plain = P.showPresetWindow({...base}, stage); eq(plain.previous, null, 'no fade: no previous plate');
  for (const bad of [{previousShow: 'pixel-stage'}, {previousPlate: 'duel'}, {previousShow: 'nope', previousPlate: 'duel'}, {previousShow: 'pixel-stage', previousPlate: 'nope'}, {previousShow: 'pixel-stage', previousPlate: 'duel', previousScene: 'magi'}, {previousShow: 7, previousPlate: 'duel'}])
    assert.throws(() => P.validateNervClock({...base, blend: .5, ...bad}), /Invalid previous scene/, JSON.stringify(bad)), checks++;
  P.validateNervClock({...base, blend: .5, previousShow: 'pixel-stage', previousPlate: 'duel'}); checks++;   // a valid show plate passes
}

// ---------------------------------------------------------------- 3. the real host
// 2 bars at 120 BPM = 4 s scenes; a 2-beat fade lasts 1 s; the boundary into scene n is at 4n, its fade midpoint at 4n + 0.5.

/** The last nerv/show render request of the worker that loaded catalog row `name`. */
const lastNerv = (env, name) => env.renders().filter(({w, r}) => r.nerv && w.loaded === name).at(-1)?.r.nerv;
const track = env => { for (const w of env.workers) if (!w.loaded) { const load = w.requests.find(r => r.type === 'load'); if (load) w.loaded = load.name; } };

// worker-owned pairs: the incoming worker gets the previous plate; the host composes nothing
for (const [from, to, fields] of [['stage select', 'stage duel', {previousShow: 'pixel-stage', previousPlate: 'select'}], ['NERV magi', 'stage duel', {previousScene: 'magi'}], ['stage select', 'NERV radar', {previousShow: 'pixel-stage', previousPlate: 'select'}]]) {
  const env = await boot([from, to]);
  await env.play(3.5, 4.5);
  const frame = env.renders().map(x => x.r.nerv).filter(Boolean).at(-1);
  ok(frame, `${from} -> ${to}: a scene frame was requested`);
  for (const [k, v] of Object.entries(fields)) eq(frame[k], v, `${from} -> ${to}: ${k}`);
  near(frame.blend, .5, `${from} -> ${to}: blend at the fade midpoint`, .03);
  eq(env.log.filter(e => e.draws.length).length, 0, `${from} -> ${to}: the host composites nothing (one owner)`);
  // a paused seek into the same fade from elsewhere replays the same wire frame
  await env.audio(9.5, false); await env.audio(4.5, false);
  const again = env.renders().map(x => x.r.nerv).filter(Boolean).at(-1);
  for (const [k, v] of Object.entries(fields)) eq(again[k], v, `${from} -> ${to}: ${k} after a paused seek`);
  near(again.blend, .5, `${from} -> ${to}: blend after a paused seek`);
  // playing seek
  await env.audio(13.2, true); await env.audio(4.5, true);
  near(env.renders().map(x => x.r.nerv).filter(Boolean).at(-1).blend, .5, `${from} -> ${to}: blend after a playing seek`);
}

// host-owned pairs: the host keeps the outgoing preset and composes at the clock's progress
async function hostPair(from, to, settings = {}) {
  const env = await boot([from, to], settings);
  await env.play(3.5, 4.5);
  return env;
}
const drawsOf = env => env.log.filter(e => e.draws.length);
for (const [from, to] of [['avs 0', 'avs 1'], ['avs 0', 'stage duel'], ['stage select', 'avs 1'], ['NERV magi', 'avs 1']]) {
  const env = await hostPair(from, to);
  const runs = drawsOf(env);
  ok(runs.length === 1, `${from} -> ${to}: one host transition (${runs.length})`);
  const run = runs[0], last = run.draws.at(-1);
  near(last.progress, .5, `${from} -> ${to}: drawn at the fade midpoint`, .03);
  ok(run.draws.every((d, i) => i === 0 || d.progress >= run.draws[i - 1].progress), `${from} -> ${to}: progress is monotone while playing`);
  ok(run.draws[0].progress < .1, `${from} -> ${to}: the fade starts at the boundary (${run.draws[0].progress})`);
  const nerv = env.renders().map(x => x.r.nerv).filter(Boolean).at(-1);
  ok(!nerv || (nerv.previousScene === undefined && nerv.previousShow === undefined), `${from} -> ${to}: no worker is asked to compose it`);
  const {seed, context} = run.options, mode = run.instance.mode;
  ok(Number.isInteger(seed) && seed >= 0, 'a boundary seed'); eq(context.beatsTotal, 2, 'the clock fade length in beats');
  // the fade finishes on the clock and the outgoing preset is released
  const fromWorker = env.workers.find(w => w.requests.some(r => r.type === 'load') && !w.dead && env.workers.indexOf(w) === 0) ?? env.workers[0];
  await env.play(4.55, 5.2);
  ok(drawsOf(env)[0].draws.at(-1).progress >= .9, `${from} -> ${to}: runs to the end of the window (${drawsOf(env)[0].draws.at(-1).progress})`);
  ok(fromWorker.dead || env.live().length <= 2, `${from} -> ${to}: the outgoing preset is released after the fade`);
  // seek away (scene 3, after its fade) and back into this fade, paused then playing: the previous preset is reloaded and the same frame drawn
  for (const playing of [false, true]) {
    const before = env.log.length;
    await env.audio(14.5, playing); await env.audio(4.5, playing); await env.tick(3);
    const runs2 = env.log.slice(before).filter(e => e.draws.length);
    ok(runs2.length >= 1, `${from} -> ${to}: a seek into the fade (${playing ? 'playing' : 'paused'}) composes it again`);
    near(runs2.at(-1).draws.at(-1).progress, .5, `${from} -> ${to}: at the same progress after the ${playing ? 'playing' : 'paused'} seek`, .03);
  }
  // determinism: the same boundary seen by a session that played into it and one that seeked into it
  const played = await hostPair(from, to); await env.audio(20, false);
  const seekEnv = await boot([from, to]); await seekEnv.audio(14.5, false); await seekEnv.audio(4.5, false); await seekEnv.tick(3);
  const a = drawsOf(played)[0], b = drawsOf(seekEnv).at(-1);
  ok(b, `${from} -> ${to}: a cold paused seek into the fade composes it`);
  eq([b.options.seed, b.instance.mode, b.options.context], [a.options.seed, a.instance.mode, a.options.context], `${from} -> ${to}: seed, style and context replay after a seek`);
  near(b.draws.at(-1).progress, .5, `${from} -> ${to}: cold seek progress`, .03);
  void mode;
}

// Cut and Auto fade off compose nothing anywhere
for (const settings of [{transition: 15}, {autoFade: false}]) for (const [from, to] of [['avs 0', 'avs 1'], ['stage select', 'stage duel']]) {
  const env = await boot([from, to], settings);
  await env.play(3.5, 4.5);
  eq(drawsOf(env).length, 0, `${JSON.stringify(settings)} ${from} -> ${to}: no host transition`);
  const nerv = env.renders().map(x => x.r.nerv).filter(Boolean).at(-1);
  ok(!nerv || nerv.previousShow === undefined, `${JSON.stringify(settings)} ${from} -> ${to}: no worker fade`);
}
void track; void lastNerv;
console.log(`Transition owner checks passed (${checks}): owner rule for every kind pair, show plates crossfade in the show engine, worker-owned and host-owned clocked fades at the midpoint, seeks into a fade (paused and playing), replayed seed and style, Cut and Auto fade off.`);
