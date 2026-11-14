// Night Desk: CPU checks for the show definition, the presets, the installer names, neutral and original in-frame text,
// the bundled Japanese subset, the eight-bar rotation and the song grammar (the last beat before a drop collapses, the drop
// downbeat is the impact, bars-left counts down to the section end).
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const b = await build({ stdin: { contents: `export { DESK_PLATES, DESK_NAMES, DESK_SHOW } from './src/shows/night-desk/show-def.ts'; export { songState, deskPost, startsHot } from './src/shows/night-desk/grammar.ts';
  export { AudioData } from './src/show/audio.ts'; export { planShow } from './src/show/plan.ts'; export { parseShowPreset } from './src/show-preset.ts'; export { SHOW_IDS, SHOW_DEFS } from './src/shows/defs.ts';`,
  resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
mkdirSync(join(root, '.tmp'), { recursive: true });
const file = join(root, '.tmp', 'night-desk-check.mjs'); writeFileSync(file, b.outputFiles[0].text);
const { DESK_PLATES, DESK_NAMES, DESK_SHOW, songState, deskPost, startsHot, AudioData, planShow, parseShowPreset, SHOW_IDS, SHOW_DEFS } = await import(pathToFileURL(file).href);

// registration: the show id, every role's plates exist, every plate has a scene class, a preset and an installer name
assert(SHOW_IDS.includes('night-desk') && SHOW_DEFS['night-desk'] === DESK_SHOW, 'night-desk is registered');
assert(DESK_PLATES.length >= 6, 'at least six plates');
for (const [role, ids] of Object.entries(DESK_SHOW.roles)) { assert(ids.length > 0, `${role} has a plate`); for (const id of ids) assert(DESK_PLATES.includes(id), `${role}: ${id} is a plate`); }
for (const id of DESK_PLATES) assert(Object.values(DESK_SHOW.roles).some(ids => ids.includes(id)), `${id} is used by a role`);
const dir = join(root, 'src/shows/night-desk'), scenes = readFileSync(join(dir, 'plates.ts'), 'utf8');
const installer = readFileSync(join(root, 'tools/install-show-presets.mjs'), 'utf8');
const entry = installer.slice(installer.indexOf("'night-desk':"), installer.indexOf('vj:'));
for (const id of DESK_PLATES) {
  assert(scenes.includes(` ${id}: `), `${id} has a scene class`);
  const bytes = readFileSync(join(root, 'show-presets/night-desk', `${id}.show`));
  assert.deepEqual(parseShowPreset(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), { show: 'night-desk', plate: id });
  assert(entry.includes(`${id}: '${DESK_NAMES[id]}'`), `installer names ${id} as ${DESK_NAMES[id]}`);
}

// neutral names and original text: no franchise, title, studio or creator name anywhere in the show's code, presets or installer entry
const sources = readdirSync(dir).filter(n => n.endsWith('.ts')).map(n => [n, readFileSync(join(dir, n), 'utf8')]);
const BANNED = /ghost in the shell|\bgits\b|akira|patlabor|appleseed|dominion|avalon|innocence|oedo|kusanagi|batou|tachikoma|fuchikoma|section 9|shirow|otomo|oshii|kawajiri|evangelion|\bnerv\b|magi\b|babel|neo.?tokyo/i;
// (module paths are not text on screen: the shared CRT pass and seven-segment digits are imported from the Command Center kit)
for (const [n, s] of [...sources, ['installer entry', entry]]) { const m = BANNED.exec(s.replace(/^(?:import|export).*from.*$/gm, '')); assert(!m, `${n}: "${m?.[0]}" is not a neutral name`); }
// in-frame Japanese stays inside the bundled subset
const cmap = new Set(JSON.parse(readFileSync(join(root, 'tools/jp-cmap.json'), 'utf8')));
const isJp = (c) => (c >= 0x3000 && c <= 0x30ff) || (c >= 0x3400 && c <= 0x9fff) || (c >= 0xff00 && c <= 0xffef) || (c >= 0xf900 && c <= 0xfaff);
for (const [n, s] of sources) { const miss = [...new Set([...s].filter(ch => isJp(ch.codePointAt(0)) && !cmap.has(ch.codePointAt(0))))]; assert(!miss.length, `${n}: Japanese glyphs outside the bundled subset: ${miss.join('')}`); }
// determinism: no wall clock or uncontrolled randomness in the show
for (const [n, s] of sources) assert(!/Math\.random|Date\.now|performance\.now/.test(s), `${n} uses a wall clock or Math.random`);

// the planner can plan the show on the reference map, and the channel changes at least every eight bars
const map = JSON.parse(readFileSync(join(root, 'tools/fixtures/nerv-reference/song-map.json')));
const au = new AudioData(map, { spec: new Uint8Array(readFileSync(join(root, 'tools/fixtures/nerv-reference/spectrum.bin'))) });
const plan = planShow(map, DESK_SHOW, {});
const used = new Set(plan.map(e => e.id));
for (const must of ['scan', 'watch']) assert(used.has(must), `the plan uses ${must}`);
assert(used.size >= 6, `the plan shows at least six different plates (${[...used].join(', ')})`);
for (const e of plan) assert(e.endBar - e.startBar <= 8, `${e.id} holds for ${e.endBar - e.startBar} bars (more than eight)`);
for (let i = 1; i < plan.length; i++) assert(plan[i].id !== plan[i - 1].id || DESK_SHOW.roles[plan[i].role]?.length === 1, `${plan[i].id} repeats back to back`);

assert.equal(startsHot(true, { transit: false, collapse: 0 }, 0), true, 'enterFull opens a live preset hot');
assert.equal(startsHot(false, { transit: false, collapse: 0 }, 0), false, 'an ordinary groove wipes in');
assert.equal(startsHot('true', { transit: false, collapse: 0 }, 0), false, 'only boolean enterFull applies');
assert.equal(startsHot(false, { transit: true, collapse: 0 }, 0), true, 'a drop opens hot');
assert.equal(startsHot(false, { transit: false, collapse: .5 }, 0), true, 'a collapse opens hot');
assert.equal(startsHot(false, { transit: false, collapse: 0 }, .5), true, 'an approaching impact opens hot');
// the grammar
const drops = au.sections.map((s, i) => [s, i]).filter(([s, i]) => s.role === 'drop' && i > 0 && au.sections[i - 1].role !== 'drop');
assert(drops.length > 0, 'the fixture has drops');
for (const [d] of drops) {
  const beat = 60 / au.bpm;
  assert.equal(songState(au, d.start - beat * 1.5).collapse, 0, 'no collapse before the last beat');
  const mid = songState(au, d.start - beat * .5).collapse; assert(mid > .4 && mid < .6, `the collapse ramps over the last beat (${mid})`);
  const imp = songState(au, d.start + 1e-3); assert(imp.transit && imp.impact > .95 && imp.collapse === 0 && imp.phase === 'PURSUIT', 'the drop downbeat is the impact');
  assert(songState(au, d.start + 1).impact < .02, 'the impact decays within a second');
  const post = deskPost({ t: d.start + 1e-3, a: { kick: 0 } }, imp);
  assert(post.flash > .3 && post.zoom > 1.04 && Math.hypot(...post.shake) >= 0, 'the impact flashes and punches in');
}
for (const s of au.sections) {
  assert.equal(songState(au, s.end - 1e-3).barsLeft, 1, `${s.name}: one bar left on its last bar`);
  assert.equal(songState(au, s.start + 1e-3).barsLeft, Math.ceil(au.songBarAt(s.end) - au.songBarAt(s.start + 1e-3) - 1e-6), `${s.name}: bars left at the start`);
}
for (let t = 0; t < au.duration; t += 0.37) { const s = songState(au, t); for (const v of [s.collapse, s.impact, s.barsLeftF]) assert(Number.isFinite(v)); }
console.log(`Night Desk PASS: ${DESK_PLATES.length} plates registered with presets and neutral names, original text inside the bundled Japanese subset, planned on the reference map (${plan.length} windows, ${used.size} plates, none longer than eight bars), ${drops.length} drops collapse on the last beat and land as impacts, bar counters reach 1 on every section's last bar`);
