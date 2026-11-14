// Transitions v3, items 3 and 4 (docs/design/TRANSITIONS-V3.md sections 3 and 4): show-owned transitions and the channel change, wired.
// The drawings themselves are checked by tools/check-scene-transitions.mjs; this pins, without a browser or GPU:
//  - the rule (src/scene-transition-choice.ts): same show -> that show's transition (NERV crt, pixel stage scroll), two shows ->
//    the static channel change (at most 0.75 s), anything else or a fixed style -> nothing;
//  - the wire (transitionStyle, validated) for worker-owned fades, the host compositor for host-owned ones (Canvas2D NERV), the live path,
//    seeks replaying them, and a drop-downbeat cut still winning.
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {boot, CATALOG, index} from './host-harness.mjs';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const near = (a, b, m, eps = 1e-6) => { assert.ok(Math.abs(a - b) <= eps, `${m}: ${a} vs ${b}`); checks++; };

const bundle = await build({stdin: {contents: `export * from './src/scene-transition-choice.ts'; export { validateNervClock } from './src/nerv-legacy-render.ts';`, resolveDir: resolve('.'), loader: 'ts'},
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error'});
const C = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

// ---------------------------------------------------------------- 1. the rule
const row = name => CATALOG[index(name)];
eq([C.showOfRow(row('NERV magi')), C.showOfRow(row('stage duel')), C.showOfRow(row('avs 0')), C.showOfRow(row('avs 1')), C.showOfRow(null)], ['nerv', 'pixel-stage', null, null, null], 'the show of a row');
for (const requested of [31, 32]) {
  eq(C.sceneTransitionFor(row('NERV magi'), row('NERV radar'), requested), 'crt', 'NERV to NERV: the CRT power cycle');
  eq(C.sceneTransitionFor(row('stage select'), row('stage duel'), requested), 'scroll', 'pixel stage to pixel stage: the scroll');
  eq(C.sceneTransitionFor({kind: 'show', show: 'pixel-stage'}, {kind: 'show', show: 'pixel-stage'}, requested), 'scroll', 'pixel stage: the scroll');
  eq(C.sceneTransitionFor(row('NERV magi'), row('stage duel'), requested), 'static', 'NERV to pixel stage: channel change');
  eq(C.sceneTransitionFor(row('stage duel'), row('NERV radar'), requested), 'static', 'pixel stage to NERV: channel change');
  for (const [a, b] of [['avs 0', 'stage duel'], ['avs 0', 'avs 1']]) eq(C.sceneTransitionFor(row(a), row(b), requested), null, `${a} -> ${b}: no show-owned transition`);
}
for (const requested of [0, 1, 15, 17, 24]) eq(C.sceneTransitionFor(row('NERV magi'), row('NERV radar'), requested), null, `style ${requested} keeps its own geometry`);
eq(C.channelLength(row('NERV magi'), row('stage duel'), 32, 2, 4), {seconds: .75, beats: 1.5}, 'a channel change is short');
eq(C.channelLength(row('NERV magi'), row('stage duel'), 32, .5, 1), {seconds: .5, beats: 1}, 'never longer than planned');
eq(C.channelLength(row('NERV magi'), row('NERV radar'), 32, 2, 4), {seconds: 2, beats: 4}, 'same show: the plan');
eq(C.channelLength(row('NERV magi'), row('stage duel'), 17, 2, 4), {seconds: 2, beats: 4}, 'a fixed style: the plan');
{
  const base = {time: 4.5, localTime: .5, progress: .1, bpm: 120, seed: 1, previousScene: 'magi', blend: .5};
  for (const style of ['crt', 'iris', 'scroll', 'static']) { C.validateNervClock({...base, transitionStyle: style}); checks++; }
  for (const bad of ['', 'CRT', 'fade', 7, null]) { assert.throws(() => C.validateNervClock({...base, transitionStyle: bad}), /Invalid scene transition/, String(bad)); checks++; }
}

// ---------------------------------------------------------------- 2. worker-owned fades: the style travels on the wire
const wire = async (env, t) => { await env.audio(t + 7.3, false); await env.audio(t, false); await env.tick(3); return env.renders().map(x => x.r.nerv).filter(Boolean).at(-1); };
for (const [from, to, style, seconds] of [['NERV magi', 'NERV radar', 'crt', 1], ['stage select', 'stage duel', 'scroll', 1], ['NERV magi', 'stage duel', 'static', .75], ['stage select', 'NERV radar', 'static', .75]]) {
  const env = await boot([from, to], {transition: 32});
  const f = await wire(env, 4.25);
  ok(f.previousScene || f.previousShow, `${from} -> ${to}: worker-owned fade`); eq(f.transitionStyle, style, `${from} -> ${to}: ${style}`);
  near(f.fadeSeconds, seconds, `${from} -> ${to}: length`); near(f.blend, .25 / seconds, `${from} -> ${to}: blend`);
  eq(await wire(env, 4.25), f, `${from} -> ${to}: replays after a seek`);
  const fixed = await boot([from, to], {transition: 17}); const g = await wire(fixed, 4.25);
  eq(g.transitionStyle, undefined, `${from} -> ${to}: a fixed style sends no show-owned transition`); eq(g.transitionMode, 17); near(g.fadeSeconds, 1, 'fixed: plan length');
}
{
  // a drop downbeat still cuts a show pair
  const MAP = {version: 1, duration: 40, bpm: 120, fps: 100, beats: Array.from({length: 80}, (_, i) => i * .5), downbeats: Array.from({length: 20}, (_, i) => i * 2), bar0: 0,
    sections: [{name: 'build', role: 'build', start: 0, end: 4, energy: .5}, {name: 'drop', role: 'drop', start: 4, end: 40, energy: 1}], features: {}, onsets: {}, spectrum: {frames: 0}, confidence: {tempo:1,downbeat:1,sections:1}, approximations: []};
  const env = await boot(['NERV magi', 'NERV radar'], {transition: 32}, {songMap: MAP});
  const f = await wire(env, 4.25); eq([f.previousScene, f.transitionStyle], [undefined, undefined], 'a confident drop downbeat is a hard cut even between two plates of one show');
  eq(f.enterFull,true,'confident drop opens at full intensity');
  const weak=await boot(['NERV magi','NERV radar'],{transition:32},{songMap:{...MAP,confidence:{}}});
  const g=await wire(weak,4.25);eq([g.previousScene,g.transitionStyle],['magi','crt'],'unconfident drop label preserves the ordinary show fade');
}

// ---------------------------------------------------------------- 3. host-owned fades: the host draws the show-owned transition
{
  const env = await boot(['stage select', 'NERV radar'], {transition: 32}, {nervLegacy: true});
  await env.play(3.5, 4.4);
  const run = env.log.filter(e => e.draws.length).at(-1);
  ok(run && run.scene === 'static', `pixel stage -> Canvas2D NERV: the host draws the channel change (${run?.scene})`);
  near(run.draws.at(-1).progress, .4 / .75, 'at the clock progress of the short channel change', .05);
  const before = env.log.length; await env.audio(14.5, false); await env.audio(4.4, false); await env.tick(3);
  const again = env.log.slice(before).filter(e => e.draws.length).at(-1);
  ok(again && again.scene === 'static', 'a paused seek into it draws it again'); eq(again.options.seed, run.options.seed, 'with the same seed');
  near(again.draws.at(-1).progress, .4 / .75, 'at the same progress', .03);
}

// ---------------------------------------------------------------- 4. the live path
{
  const env = await boot([], {}, {noSetup: true});
  env.msg({type: 'settings', enabled: false, shuffle: false, transition: 32, beats: 0, durationMs: 2000, manualFade: true});
  await env.audio(1, true);
  env.actions.load(index('NERV magi')); await env.flush(); await env.tick(2); await env.audio(1.1, true);
  env.actions.load(index('NERV radar')); await env.flush(); await env.tick(2); await env.audio(1.2, true); await env.tick(2);
  const crt = env.log.filter(e => e.draws.length).at(-1); eq(crt?.scene, 'crt', 'live Next between two NERV presets: the CRT power cycle');
  env.actions.load(index('stage duel')); await env.flush(); await env.tick(2); await env.audio(1.3, true); await env.tick(2);
  const stat = env.log.filter(e => e.draws.length).at(-1); eq(stat?.scene, 'static', 'live Next from NERV to the pixel stage: channel change');
  env.msg({type: 'settings', enabled: false, shuffle: false, transition: 1, beats: 0, durationMs: 2000, manualFade: true});
  env.actions.load(index('stage select')); await env.flush(); await env.tick(2); await env.audio(1.4, true); await env.tick(2);
  const plain = env.log.filter(e => e.draws.length).at(-1); eq([plain?.scene, plain?.instance.mode], [undefined, 1], 'a fixed style keeps its geometry live');
}
console.log(`Scene transition choice checks passed (${checks}): show-owned (crt, scroll) and channel-change rule, wire field, worker- and host-owned paths, live path, seeks, drop cut precedence.`);
