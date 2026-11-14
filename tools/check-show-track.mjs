// CPU checks for the host-wide `show-track` message (docs/TRACK-INFO.md):
//  - protocol validation (src/show/protocol.ts): accepted shapes, rejected keys, sizes, lyrics and covers;
//  - the host store (src/show/track-host.ts): revisions, file tokens, sources, the native bridge message, attach and fan-out, copies;
//  - the worker registry (src/show/track-registry.ts): revision ordering (latest wins, never dropped by a show generation), lyrics
//    data with words, params precedence, and the "next plate window" rule of the show dialect (retrackEntries);
//  - the hook lines in the worker, the hosts and the Player (the message is handled before the show-generation gate, both dialects
//    pass track params, workers are attached where packs are).
// No browser, GPU or audio: this proves the plumbing; stills prove the cards (tools/render-show-stills.mjs).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const bundle = await build({
  stdin: {
    contents: `export { validateShowRequest, TRACK_PARAM_KEYS } from './src/show/protocol.ts';
      export * from './src/show/track-host.ts';
      export * from './src/show/track-registry.ts';
      export { buildTrackInfo, trackShowParams, TRACK_LIMITS } from './src/track-info.ts';`,
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
  // the registry builds engine Lyrics (src/show/lyrics.ts -> type.ts -> canvas/opentype): stub the font stack, keep smart()
  plugins: [{ name: 'stub-type', setup(b) {
    b.onResolve({ filter: /^\.\/type\.ts$/ }, () => ({ path: 'type-stub', namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const smart = (s) => s;', loader: 'js' }));
  } }],
});
const S = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const throws = (f, m) => { assert.throws(f, m); checks++; };

const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
const msg = (over = {}) => ({ type: 'show-track', generation: 1, params: { episode: '01' }, ...over });

// ---------------------------------------------------------------- protocol
eq(S.validateShowRequest(msg()).type, 'show-track');
S.validateShowRequest(msg({ params: { title: 'T', artist: 'A', album: 'L', albumArtist: 'AA', year: '1999', genre: 'G', composer: 'C', subtitle: 'S', trackNumber: '4', trackTotal: '9', episode: '04', bpm:'120',key:'D minor' }, lyrics: [{ start: 1, end: 2, text: 'hi', words: [{ w: 'hi', start: 1, end: 1.5 }] }], cover: { mime: 'image/jpeg', bytes: jpg.slice().buffer } }));
checks++;
for (const [bad, why] of [
  [msg({ generation: -1 }), 'negative revision'], [msg({ generation: 1.5 }), 'fractional revision'],
  [msg({ params: null }), 'no params'], [msg({ params: [] }), 'array params'], [msg({ params: { pack: 'x' } }), 'pack is not a track param'],
  [msg({ params: { unit: 'x' } }), 'unknown key'], [msg({ params: { title: 7 } }), 'non-string'], [msg({ params: { title: 'x'.repeat(401) } }), 'oversized text'],
  [msg({ params: Object.create({ title: 'inherited' }) }), 'non-plain params'],
  [msg({ lyrics: 'la la' }), 'lyrics not an array'], [msg({ lyrics: Array.from({ length: 2001 }, (_, i) => ({ start: i, end: i + 1, text: 'x' })) }), 'too many lines'],
  [msg({ lyrics: [{ start: -1, end: 2, text: 'x' }] }), 'negative start'], [msg({ lyrics: [{ start: 1, end: NaN, text: 'x' }] }), 'NaN end'],
  [msg({ lyrics: [{ start: 1, end: 2, text: 'x'.repeat(601) }] }), 'oversized line'], [msg({ lyrics: [{ start: 1, end: 2, text: 'x', words: [{ w: 1 }] }] }), 'bad word'],
  [msg({ cover: { mime: 'text/html', bytes: jpg.slice().buffer } }), 'non-image cover'], [msg({ cover: { mime: 'image/jpeg', bytes: new ArrayBuffer(4) } }), 'tiny cover'],
  [msg({ cover: { mime: 'image/jpeg', bytes: new ArrayBuffer(S.TRACK_LIMITS.coverBytes + 1) } }), 'oversized cover'], [msg({ cover: { mime: 'image/jpeg', bytes: [1, 2] } }), 'cover not a buffer'],
]) throws(() => S.validateShowRequest(bad), why);
ok([...S.TRACK_PARAM_KEYS].sort().join() === Object.keys(S.trackShowParams(S.buildTrackInfo({ tags: { title: 't', artist: 'a', album: 'l', albumArtist: 'aa', year: 1999, genre: 'g', composer: 'c', subtitle: 's', trackNumber: 1, trackTotal: 2,bpm:120,key:'D minor' } }, 1))).sort().join(), 'the protocol accepts exactly the params track-info produces');

// ---------------------------------------------------------------- host store
{
  const store = S.createHostTrackStore();
  const posted = [];
  const target = { postMessage: (m, transfer) => posted.push({ m, transfer }) };
  store.attach(target);
  eq(posted.length, 0, 'nothing is posted before anything is known');
  const token = store.open('03 Artist - Song.flac');
  eq([posted.length, posted[0].m.generation, posted[0].m.params], [1, 1, { episode: '03', title: 'Song', artist: 'Artist', trackNumber: '3' }], 'the file name is the first guess');
  store.setTags(token, { title: 'Real Title', artist: 'Real Artist', album: 'LP', year: 2001, cover: { mime: 'image/jpeg', bytes: jpg }, syncedLyrics: [{ start: 1, end: 3, text: 'first line' }] });
  const last = posted.at(-1);
  eq([last.m.generation, last.m.params.title, last.m.params.artist, last.m.params.year, last.m.params.episode], [2, 'Real Title', 'Real Artist', '2001', '03']);
  eq(last.m.lyrics, [{ start: 1, end: 5, text: 'first line' }], 'synced lyrics travel (closed by track-info)');
  ok(last.m.cover.mime === 'image/jpeg' && last.transfer.length === 0, 'broadcast cover is cloned without detaching its shared payload');
  ok(store.track.cover.bytes.byteLength === jpg.length, 'transferring never detaches the store copy');
  store.detach(target);const detachedCount=posted.length;store.setSidecar(token,{lyrics:'detach probe'});eq(posted.length,detachedCount,'detached worker receives no cover copies');store.attach(target);
  store.setSidecar(token, { syncedLyrics: [{ start: 5, end: 9, text: 'sidecar line' }] });
  eq(posted.at(-1).m.lyrics[0].text, 'sidecar line', 'a sidecar wins over embedded lyrics');
  const next = store.open('Other.mp3');
  store.setTags(token, { title: 'Late tags of the previous file' });
  eq([posted.at(-1).m.params.title, store.track.title], ['Other', 'Other'], 'tags of a superseded file are ignored');
  ok(next === token + 1 && posted.at(-1).m.lyrics === null && posted.at(-1).m.cover === null, 'a new file forgets lyrics and cover');
  const late = { postMessage: (m) => posted.push({ m, late: true }) };
  store.attach(late);
  ok(posted.at(-1).late && posted.at(-1).m.generation === store.track.revision, 'a worker attached later gets the current track at once');
  const before = posted.length;
  store.setTags(next, { title: 'Fan' });
  eq(posted.length - before, 2, 'every attached worker gets each change');
  const revs = posted.map((p) => p.m.generation);
  ok(revs.every((r, i) => i === 0 || r >= revs[i - 1]), 'revisions never go back');
  store.clear();
  eq([posted.at(-1).m.params, store.track.title], [{ episode: '01' }, null], 'clear sends the placeholder state');
  const dead = { postMessage: () => { throw new Error('gone'); } };
  store.attach(dead); store.open('x.mp3'); store.open('y.mp3');
  ok(true, 'a throwing worker is dropped, publishing continues'); checks++;
  let seen = null; const off = store.onChange((t) => { seen = t.title; });
  store.open('Listened.mp3'); off(); store.open('Ignored.mp3');
  eq(seen, 'Listened', 'listeners and unsubscribe');
}

// ---------------------------------------------------------------- native bridge message
{
  const store = S.createHostTrackStore(), posted = [];
  store.attach({ postMessage: (m) => posted.push(m) });
  eq(store.setBridge({ type: 'track', id: 'a'.repeat(64) }), false, 'the legacy id-only message changes nothing');
  eq(posted.length, 0);
  const cover = `data:image/jpeg;base64,${Buffer.from(jpg).toString('base64')}`;
  ok(store.setBridge({ type: 'track', id: 'a'.repeat(64), title: 'Bridge', artist: 'Native', year: 1987, track: '7/12', 'path-basename': 'D:\\Music\\07 Bridge.mp3', cover }), 'the richer message applies');
  eq([posted.at(-1).params.title, posted.at(-1).params.episode, posted.at(-1).params.trackTotal, posted.at(-1).cover.mime, store.track.basename], ['Bridge', '07', '12', 'image/jpeg', '07 Bridge.mp3']);
  store.setBridge({ type: 'track', album: 'Album only' });
  eq([store.track.title, store.track.album], ['Bridge', 'Album only'], 'a subset for the same file replaces the host fields; the file name stays');
  store.setBridge({ type: 'track', 'path-basename': 'Next Artist - Next.mp3' });
  eq([store.track.title, store.track.artist, store.track.sources.title], ['Next', 'Next Artist', 'filename'], 'a new basename is a new file');
  ok(posted.every((m) => !JSON.stringify(m.params).includes('D:') && !JSON.stringify(m.params).includes('Music')), 'no path ever reaches a worker');
}

// ---------------------------------------------------------------- worker registry: ordering and lyrics
{
  S.resetShowTrack();
  eq(S.showTrack().revision, -1);
  eq(S.receiveShowTrack(S.validateShowRequest(msg({ generation: 5, params: { episode: '05', title: 'Five' } }))), 'applied');
  eq(S.receiveShowTrack(S.validateShowRequest(msg({ generation: 3, params: { episode: '03', title: 'Three' } }))), 'stale', 'an older revision is ignored');
  eq(S.receiveShowTrack(S.validateShowRequest(msg({ generation: 5, params: { episode: '05', title: 'Again' } }))), 'stale', 'the same revision is ignored');
  eq(S.showTrack().params.title, 'Five', 'latest wins');
  eq(S.receiveShowTrack(S.validateShowRequest(msg({ generation: 0 }))), 'stale', 'a restarted host counter cannot roll a worker back');
  // a show generation never gates the message: its `generation` is the track revision
  eq(S.receiveShowTrack(S.validateShowRequest(msg({ generation: 6, params: { episode: '06' }, lyrics: [{ start: 2, end: 6, text: 'one two  three' }, { start: 1, end: 2, text: 'zero', words: [{ w: 'zero', start: 1.1, end: 1.9 }] }] }))), 'applied');
  const lines = S.showTrack().lines;
  eq(lines.map((l) => l.text), ['zero', 'one two three'], 'lines normalised again in the worker');
  const data = S.lyricsData(lines);
  eq(data.lines[0].words, [{ w: 'zero', start: 1.1, end: 1.9 }], 'word timing kept');
  const spread = data.lines[1].words;
  ok(spread.length === 3 && spread[0].start === 2 && Math.abs(spread[2].end - 6) < 1e-9 && spread.every((w, i) => i === 0 || w.start === spread[i - 1].end), 'words spread over a line without timing');
  const L = S.trackLyrics();
  ok(L === S.trackLyrics() && L.lines.length === 2 && L.lineAt(3).text === 'one two three' && L.wordAt(1.5).w === 'zero', 'one Lyrics per revision, queries work');
  S.receiveShowTrack(S.validateShowRequest(msg({ generation: 7 })));
  ok(S.trackLyrics() !== L && S.trackLyrics().lines.length === 0, 'a new revision gets new Lyrics; scenes built earlier keep theirs');
}

// ---------------------------------------------------------------- params precedence and the next-plate-window rule
{
  S.resetShowTrack();
  const e = { id: 'boot', key: 'boot@0-10', start: 0, end: 10, params: { pack: 'p', title: 'Explicit' }, load: () => null };
  eq(S.withTrack(e), e, 'no track: the entry is untouched');
  S.receiveShowTrack(S.validateShowRequest(msg({ generation: 2, params: { episode: '02', title: 'Track', artist: 'Band' } })));
  const t = S.withTrack(e);
  eq([t.key, t.params], ['boot@0-10', { episode: '02', title: 'Explicit', artist: 'Band', pack: 'p' }], 'entry params win; the preset dialect keeps its key');
  eq(S.withTrack(e, S.showTrack(), true).key, 'boot@0-10#t2', 'the show dialect rekeys');
  const plan = [0, 10, 20, 30].map((s) => ({ id: `p${s}`, key: `p${s}@${s}`, start: s, end: s + 10, params: {}, load: () => null }));
  const old = plan.map((p) => S.withTrack(p, S.showTrack(), true));
  S.receiveShowTrack(S.validateShowRequest(msg({ generation: 3, params: { episode: '03', title: 'New' } })));
  const r = S.retrackEntries(plan, old, S.showTrack(), 15);
  eq(r.entries.map((x) => x.key), ['p0@0#t3', 'p10@10#t2', 'p20@20#t3', 'p30@30#t3'], 'the plate on screen keeps its scene; the others take the new track');
  eq(r.complete, false);
  const near = S.retrackEntries(plan, old, S.showTrack(), 19.5);
  eq(near.entries[2].key, 'p20@20#t2', 'a plate about to start (within a second) is not swapped under its preroll');
  const later = S.retrackEntries(plan, r.entries, S.showTrack(), 25);
  eq([later.entries.map((x) => x.key), later.complete], [['p0@0#t3', 'p10@10#t3', 'p20@20#t3', 'p30@30#t3'], true], 'once off screen it is rebuilt');
  eq(later.entries[1].params.title, 'New');
}

// ---------------------------------------------------------------- hook lines
{
  const worker = readFileSync(new URL('../src/show-render.worker.ts', import.meta.url), 'utf8');
  const host = readFileSync(new URL('../src/mpc-host.ts', import.meta.url), 'utf8');
  const player = readFileSync(new URL('../src/standalone-player.ts', import.meta.url), 'utf8');
  const gate = worker.indexOf('if (m.generation !== generation) return;'), hook = worker.indexOf("if (m.type === 'show-track') {");
  ok(hook > 0 && gate > hook, 'the worker handles show-track before the show-generation gate');
  ok(/function presetEntry\(e: ShowPresetEntry\): TimelineEntry \{ return withTrack\(showPresetEntry\(e, presetSelection\), windowTrack\); \}/.test(worker), 'the preset dialect passes track params');
  eq((worker.match(/startWindow\(\);\n\s+presetEntries = \[presetEntry\(w\.current\)/g) ?? []).length, 2, 'both preset window builders take the track at a window start');
  ok(/entries = planned\.map\(\(e\) => withTrack\(e, track, true\)\)/.test(worker) && /await retrack\(m\.time\);/.test(worker), 'the show dialect passes track params and retracks per frame');
  ok(/if \(!reused && isShowWorkerLocation\(workerUrl\)\) tracks\.attach\(worker\);/.test(host), 'mpc-host attaches the track store to show workers');
  ok(/sceneWorker:\(kind,size\)=>\{[^\n]*if\(isShowWorkerLocation\(url\)\)\{tracks\.attach\(worker\);/.test(host), 'Multiview lanes on the show engine get the track');
  ok(/message\.type==='track'\) \{\n[^\n]*\n\s+if \(typeof message\.id === 'string'\) void songMap\?\.openTrack\(\{ id: message\.id, source: null \}\);\n[^\n]*\n\s+tracks\.setBridge\(message\);/.test(host), 'the bridge track message keeps the song-map id and feeds the store');
  ok(/aaavsTracks=tracks/.test(player) && /tracks\.open\(src\.fileName\)/.test(player) && /fileName:selected\.name/.test(player), 'the Player publishes its store and opens each file (from disk and from the music queue)');
  for (const [name, src] of [['worker', worker], ['host', host], ['player', player]]) ok(!/console\.\w+\([^)]*(?:track\.(?:title|artist|lyrics)|fields|syncedLyrics)/.test(src), `${name} never logs track fields`);
  for (const file of ['src/show/track-host.ts', 'src/show/track-registry.ts', 'src/track-tags/client.ts']) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    ok(!/localStorage|indexedDB|sessionStorage|caches\.|document\.cookie/.test(src), `${file} never persists track data`);
  }
}

console.log(`show-track checks passed (${checks})`);
