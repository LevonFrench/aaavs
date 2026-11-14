// Long Haul: CPU checks for the show definition, the presets, the installer names and the song grammar (the drop never
// lands on an empty plate: the last beat before a drop collapses, the drop downbeat is the impact, bars-left counts to 0).
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const b = await build({ stdin: { contents: `export { HAUL_PLATES, HAUL_SHOW } from './src/shows/haul/show-def.ts'; export { songState, haulPost, startsHot } from './src/shows/haul/grammar.ts';
  export { AudioData } from './src/show/audio.ts'; export { planShow } from './src/show/plan.ts'; export { parseShowPreset } from './src/show-preset.ts'; export { SHOW_IDS, SHOW_DEFS } from './src/shows/defs.ts';`,
  resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
mkdirSync(join(root, '.tmp'), { recursive: true });
const file = join(root, '.tmp', 'haul-check.mjs'); writeFileSync(file, b.outputFiles[0].text);
const { HAUL_PLATES, HAUL_SHOW, songState, haulPost, startsHot, AudioData, planShow, parseShowPreset, SHOW_IDS, SHOW_DEFS } = await import(pathToFileURL(file).href);

// registration: the show id, every role's plates exist, every plate has a scene class and a preset
assert(SHOW_IDS.includes('haul') && SHOW_DEFS.haul === HAUL_SHOW, 'haul is registered');
for (const [role, ids] of Object.entries(HAUL_SHOW.roles)) for (const id of ids) assert(HAUL_PLATES.includes(id), `${role}: ${id} is a plate`);
const scenes = readFileSync(join(root, 'src/shows/haul/plates.ts'), 'utf8');
for (const id of HAUL_PLATES) {
  assert(scenes.includes(` ${id}: `), `${id} has a scene class`);
  const bytes = readFileSync(join(root, 'show-presets/haul', `${id}.show`));
  assert.deepEqual(parseShowPreset(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), { show: 'haul', plate: id });
}
const installer = readFileSync(join(root, 'tools/install-show-presets.mjs'), 'utf8');
for (const name of ['Cold Start', 'Navigation', 'Long-Range Comms', 'Terrain Survey', 'Drive Core', 'Transit', 'Docking', 'Crew Bay', 'Approach']) assert(installer.includes(`'${name}'`), `installer names ${name}`);
assert(!/castlevania|nostromo|weyland|evangelion|nerv/i.test(installer.slice(installer.indexOf('haul:'), installer.indexOf('vj:'))), 'public names stay neutral');

// the planner can plan the show on the reference map
const map = JSON.parse(readFileSync(join(root, 'tools/fixtures/nerv-reference/song-map.json')));
const au = new AudioData(map, { spec: new Uint8Array(readFileSync(join(root, 'tools/fixtures/nerv-reference/spectrum.bin'))) });
const plan = planShow(map, HAUL_SHOW, {});
const used = new Set(plan.map(e => e.id));
for (const must of ['wake', 'core', 'jump', 'home']) assert(used.has(must), `the plan uses ${must}`);

assert.equal(startsHot(true, { transit: false, collapse: 0 }, 0), true, 'enterFull opens a live preset hot');
assert.equal(startsHot(false, { transit: false, collapse: 0 }, 0), false, 'ordinary groove still reveals');
assert.equal(startsHot('true', { transit: false, collapse: 0 }, 0), false, 'only boolean enterFull applies');
assert.equal(startsHot(false, { transit: true, collapse: 0 }, 0), true, 'drop role opens hot');
assert.equal(startsHot(false, { transit: false, collapse: .5 }, 0), true, 'collapse opens hot');
assert.equal(startsHot(false, { transit: false, collapse: 0 }, .5), true, 'approaching impact opens hot');
// the grammar
const drops = au.sections.map((s, i) => [s, i]).filter(([s, i]) => s.role === 'drop' && i > 0 && au.sections[i - 1].role !== 'drop');
assert(drops.length > 0, 'the fixture has drops');
for (const [d] of drops) {
  const beat = 60 / au.bpm;
  assert.equal(songState(au, d.start - beat * 1.5).collapse, 0, 'no collapse before the last beat');
  const mid = songState(au, d.start - beat * .5).collapse; assert(mid > .4 && mid < .6, `collapse ramps over the last beat (${mid})`);
  const imp = songState(au, d.start + 1e-3); assert(imp.transit && imp.impact > .95 && imp.collapse === 0, 'the drop downbeat is the impact');
  assert(songState(au, d.start + 1).impact < .02, 'the impact decays within a second');
  const post = haulPost({ t: d.start + 1e-3, a: { kick: 0 } }, imp);
  assert(post.flash > .3 && post.zoom > 1.04 && Math.hypot(...post.shake) >= 0, 'the impact flashes and punches in');
}
for (const s of au.sections) {
  assert.equal(songState(au, s.end - 1e-3).barsLeft, 1, `${s.name}: one bar left on its last bar`);
  assert.equal(songState(au, s.start + 1e-3).barsLeft, Math.ceil(au.songBarAt(s.end) - au.songBarAt(s.start + 1e-3) - 1e-6), `${s.name}: bars left at the start`);
}
for (let t = 0; t < au.duration; t += 0.37) { const s = songState(au, t); for (const v of [s.collapse, s.impact, s.barsLeftF]) assert(Number.isFinite(v)); }
console.log(`Long Haul PASS: ${HAUL_PLATES.length} plates registered with presets and neutral names, planned on the reference map (${plan.length} plates), ${drops.length} drops collapse on the last beat and land as impacts, bar counters reach 1 on every section's last bar`);
