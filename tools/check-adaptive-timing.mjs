// CPU checks for Adaptive transition timing (src/transition-structure.ts adaptiveTiming) and the fresh-install defaults.
//   node tools/check-adaptive-timing.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const VIS = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bundle = await build({ stdin: { contents: `export { adaptiveTiming } from './src/transition-structure.ts'; export { freshSettings, defaultSettings } from './src/mpc-setups.ts';`, resolveDir: VIS, loader: 'ts' },
  bundle: true, format: 'esm', write: false, logLevel: 'error', platform: 'neutral' });
const { adaptiveTiming, freshSettings, defaultSettings } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
let n = 0;
const eq = (a, b, m) => { n++; assert.deepEqual(a, b, m); };
const ok = (c, m) => { n++; assert.ok(c, m); };

const roles = ['intro', 'groove', 'build', 'drop', 'breakdown', 'outro'];
const map = (bpm) => ({ bpm, confidence:{tempo:1,downbeat:1,sections:1}, downbeats: Array.from({ length: 200 }, (_, i) => i * 240 / bpm),
  sections: roles.map((role, i) => ({ role, start: i * 20, end: (i + 1) * 20 })) });
const ALL = 31;
const picks = (m, role, mask = ALL) => { const at = roles.indexOf(role) * 20 + 5; return Array.from({ length: 60 }, (_, k) => adaptiveTiming(m, at, mask, 1234, k)); };

eq(adaptiveTiming(null, 5, ALL, 1, 0), null, 'no song map: the plain seeded cycle');
eq(adaptiveTiming(map(120), 999, ALL, 1, 0), null, 'outside every section: the plain cycle');
const m = map(120);
ok(picks(m, 'drop').every(p => p === 1 || p === 2 || p === 3) && picks(m, 'drop').includes(1), 'drops cut or snap (instant, one or two beats)');
ok(picks(m, 'build').every(p => p >= 3) && picks(m, 'build').includes(5), 'builds take two beats to two bars');
ok(picks(m, 'breakdown').every(p => p === 4 || p === 5), 'breakdowns take a bar or two');
ok(picks(m, 'groove').every(p => p >= 2 && p <= 4), 'grooves take a beat to a bar');
const firstShare = (role) => picks(m, role).filter(p => p === picks(m, role).sort()[0]).length;
void firstShare;
const dropPicks = picks(m, 'drop'); ok(dropPicks.filter(p => p === 1).length > dropPicks.filter(p => p === 3).length, 'weighted towards the first preference');
eq(picks(m, 'drop'), picks(m, 'drop'), 'deterministic per seed and boundary (a seek replays it)');
ok(picks(m, 'drop').join() !== Array.from({ length: 60 }, (_, k) => adaptiveTiming(m, 65, ALL, 99, k)).join(), 'another seed gives another sequence');
ok(picks(m, 'drop', 0b00001).every(p => p === 1), 'the mask is respected (instant only)');
eq(adaptiveTiming(m, 85, 0b00001, 1, 0), null, 'nothing allowed in a breakdown with instant only: the plain cycle');
ok(picks(map(174), 'groove').every(p => p >= 3), 'fast songs one step longer (keeps a musical length in seconds)');
ok(picks(map(80), 'breakdown').every(p => p === 3 || p === 4), 'slow songs one step shorter');
ok(picks(map(80), 'drop').includes(1), 'an instant cut stays an instant cut at any tempo');

// fresh-install defaults: song-aware; the legacy fill for older settings files is unchanged
eq([freshSettings.transition, freshSettings.fadeTiming, freshSettings.fadeRandomSet, freshSettings.queueQuantize, freshSettings.shuffle, freshSettings.bars],
  [0, 6, 31, 0, true, 0], 'fresh install: Random classic, Adaptive timing over every length, immediate manual changes, shuffle, adaptive phrases');
eq([defaultSettings.transition, defaultSettings.shuffle, defaultSettings.fadeTiming], [1, false, undefined], 'legacy defaults unchanged');
const lib = readFileSync(resolve(VIS, 'tools/standalone-library.mjs'), 'utf8');
ok(/const fresh = \{ \.\.\.defaults, shuffle:true, transition:0, fadeTiming:6, fadeRandomSet:31, fadeAnchor:0, queueQuantize:0 \};/.test(lib)
  && /jsonFile\(join\(privateRoot,'settings\.json'\),fresh\)/.test(lib), 'the library server starts a fresh install with the same defaults');
ok(readFileSync(resolve(VIS, 'standalone.html'), 'utf8').includes('<option value="6">Adaptive (follows the song)</option>'), 'Options names the timing');
console.log(`adaptive-timing check: PASS (${n} assertions)`);
