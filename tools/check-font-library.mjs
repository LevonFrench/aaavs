// CPU contract + lazy-load checks. Browser/worker pixels: tools/render-font-library-stills.mjs.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIB = join(ROOT, 'show-assets/fonts/library');
let assertions = 0;
const ok = (v, label) => { assertions++; assert.ok(v, label); };
const eq = (a, b, label) => { assertions++; assert.deepEqual(a, b, label); };
const raw = JSON.parse(readFileSync(join(LIB, 'fonts.json'), 'utf8'));
const ids = new Set();
for (const f of raw) {
  ok(/^[a-z0-9]+$/.test(f.id) && !ids.has(f.id), 'unique safe ID'); ids.add(f.id);
  eq(f.license, 'OFL-1.1', `${f.id}: license`);
  eq(f.source, `https://github.com/google/fonts/tree/main/ofl/${f.id}`, `${f.id}: source`);
  ok(f.family && f.mood.length && f.files.length, `${f.id}: usable family`);
  const dir = join(LIB, f.id);
  for (const name of ['OFL.txt', 'METADATA.pb', ...f.files]) {
    ok(!/[\\/]/.test(name) && statSync(join(dir, name)).isFile() && statSync(join(dir, name)).size > 0, `${f.id}/${name}: present`);
  }
  const bytes = f.files.reduce((n, name) => n + statSync(join(dir, name)).size, 0);
  eq(bytes, f.bytes, `${f.id}: byte count`);
  ok(bytes <= 2 * 1024 * 1024 || ['climatecrisis', 'honk'].includes(f.id), `${f.id}: family cap`);
  const pb = readFileSync(join(dir, 'METADATA.pb'), 'utf8');
  const axes = [...pb.matchAll(/axes \{\s*tag: "(\w+)"\s*min_value: (-?[\d.]+)\s*max_value: (-?[\d.]+)/g)]
    .map(([, tag, lo, hi]) => ({ tag, min: +lo, max: +hi }));
  eq(f.axes, axes, `${f.id}: every metadata axis, including negative bounds`);
}
const { outputFiles } = await build({ stdin: { contents: "export * from './src/show/font-library.ts'", resolveDir: ROOT, loader: 'ts' }, bundle: true, write: false, format: 'esm', logLevel: 'silent' });
let requests = [], added = [], constructed = [];
let release;
let gate = new Promise(r => { release = r; });
globalThis.fetch = async url => { requests.push(url); await gate; return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) }; };
globalThis.document = { fonts: { add: face => added.push(face), get ready() { throw Error('must not wait for fonts.ready'); } } };
globalThis.FontFace = class {
  constructor(family, buffer, desc) { Object.assign(this, { family, buffer, variationSettings: 'normal', ...desc }); constructed.push(this); }
  async load() { return this; }
};
const importRealm = suffix => import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text + '\n//' + suffix).toString('base64')}`);
const F = await importRealm('page');
eq(requests, [], 'import is lazy'); eq(constructed, [], 'import registers nothing');
eq(F.FONT_LIBRARY.length, 64, 'all curated families');
for (const mood of F.FONT_MOODS) {
  const seen = new Set();
  for (const seed of [0, 1, 17, 65535, 4294967295, -1]) {
    const id = F.fontFor(mood, seed);
    eq(F.fontFor(mood, seed), id, `${mood}: deterministic pick`);
    ok(F.libraryFont(id).mood.includes(mood), `${mood}: pick belongs to mood`);
  }
  for (let seed = 0; seed < 4096; seed++) seen.add(F.fontFor(mood, seed));
  eq(seen.size, raw.filter(f => f.mood.includes(mood)).length, `${mood}: every candidate reachable`);
}
for (const f of raw) {
  for (const t of [0, 17.3, 60]) for (const drive of [0, .5, 1]) {
    const v = F.variationFor(f.id, t, drive);
    F.variationFor(f.id, 900, 1); // seek away
    eq(F.variationFor(f.id, t, drive), v, `${f.id}: seek is pure`);
    for (const a of f.axes) ok(v[a.tag] >= a.min && v[a.tag] <= a.max, `${f.id}/${a.tag}: bounded`);
  }
  eq(F.variationFor(f.id, 0, -2), F.variationFor(f.id, 0, 0), 'negative drive clamps');
  eq(F.variationFor(f.id, 0, 5), F.variationFor(f.id, 0, 1), 'large drive clamps');
}
assert.throws(() => F.fontFor('missing', 0)); assert.throws(() => F.fontFor('tech', NaN));
assert.throws(() => F.variationFor('honk', NaN, .5)); assert.throws(() => F.variationFor('honk', 0, Infinity));
eq(F.fontStatus('honk'), 'idle', 'first use not started');
eq(F.fontFamily('honk'), F.FONT_FALLBACK, 'first frame falls back synchronously');
const waiting = F.loadFont('honk');
eq(waiting, F.loadFont('honk'), 'concurrent callers share promise');
for (let i = 0; i < 100; i++) eq(F.fontFamily('honk'), F.FONT_FALLBACK, 'loading never blocks a frame');
await Promise.resolve();
eq(requests.length, 1, 'first file fetched only once');
release(); await waiting;
eq(F.fontFamily('honk', 17.3, .5), 'ShowLibrary-honk-v16', 'later frame swaps in');
eq(added.length, 1, 'page registers loaded face');
for (const d of [0, .5, 1]) {
  await F.loadFont('honk', 17.3, d);
  const family = F.fontFamily('honk', 17.3, d);
  const face = added.find(f => f.family === family);
  eq(face.variationSettings, F.variationSettings(F.variationFor('honk', 17.3, d)), 'custom axis descriptors reach constructed face');
}
await F.loadFont('chakrapetch');
eq(added.filter(f => f.family === 'ShowLibrary-chakrapetch').map(f => f.weight), ['700', '200', '300', '500', '400', '600'], 'static weights retained');
await F.loadFont('instrumentserif');
eq(added.slice(-2).map(f => f.style), ['italic', 'normal'], 'italic retained');
const before = requests.length;
for (let i = 0; i < 100; i++) F.fontFamily('honk', i / 60, i / 100);
await Promise.all(Array.from({ length: 101 }, (_, i) => F.loadFont('honk', 0, i / 100)));
eq(constructed.filter(f => f.family.startsWith('ShowLibrary-honk')).length, 33, 'bounded drive instances, no per-frame growth');
eq(requests.length, before, 'animation never fetches more bytes');
// Fresh module = worker realm, same helper uses self.fonts, with an independent cache.
delete globalThis.document;
added = []; globalThis.fonts = { add: face => added.push(face) };
const W = await importRealm('worker');
eq(W.fontStatus('honk'), 'idle', 'worker cache independent');
await W.loadFont('honk'); eq(added.length, 1, 'worker FontFaceSet.add');
await W.loadFont('honk'); eq(requests.length, before + 1, 'worker fetches its file exactly once');
// Failure is sticky and safe on a frame; preparation still reports the reason.
globalThis.fetch = async url => { requests.push(url); return { ok: false, status: 404 }; };
const failed = W.loadFont('anton');
await assert.rejects(failed, /show asset missing/);
eq(W.fontStatus('anton'), 'error', 'failure visible');
const failureCount = requests.length;
for (let i = 0; i < 100; i++) eq(W.fontFamily('anton'), W.FONT_FALLBACK, 'failed family falls back');
eq(requests.length, failureCount, 'no frame retry storm');
await W.prepareFontVariations(['honk']);
for(let step=0;step<=32;step++)eq(W.fontStatus('honk',0,step/32),'loaded','prepared variation ready before frame');
console.log(`font library: ${assertions} CPU assertions passed, ${raw.length} families, ${F.FONT_MOODS.length} moods`);
