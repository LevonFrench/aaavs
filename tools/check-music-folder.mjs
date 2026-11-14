// CPU checks for the standalone Player's music folders (AAAVS): the server side (tools/music-folder.mjs: listing, natural order, labelled
// folders, saved folders added and removed from the page, traversal and extension refusal, HTTP ranges) and the Music browser's pure
// helpers (src/music-browser.ts: folder tree, search, sort, shuffle). No browser, no audio decoding.
//
//   node tools/check-music-folder.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createMusicFolders, createMusicHandler, listMusic, musicFolderFrom, musicFoldersFrom } from './music-folder.mjs';

const VIS = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bundle = await build({ stdin: { contents: `export { folderTree, visibleTracks, shuffled } from './src/music-browser.ts';`, resolveDir: VIS, loader: 'ts' }, bundle: true, format: 'esm', write: false, logLevel: 'error', platform: 'neutral' });
const { folderTree, visibleTracks, shuffled } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
let n = 0;
const eq = (a, b, m) => { n++; assert.deepEqual(a, b, m); };
const ok = (c, m) => { n++; assert.ok(c, m); };

const tmp = mkdtempSync(join(tmpdir(), 'aaavs-music-'));
const dir = join(tmp, 'mp3'), extra = join(tmp, 'electro'), twin = join(tmp, 'other', 'electro'), saved = join(tmp, 'music-folders.json');
try {
  for (const d of ['Album A', 'Album B/Disc 2', '.hidden']) mkdirSync(join(dir, d), { recursive: true });
  const files = { 'intro.mp3': 10, 'Album A/02 b.flac': 20, 'Album A/10 c.mp3': 30, 'Album A/2 a.ogg': 40, 'Album B/Disc 2/1 x.m4a': 50, 'Album A/cover.jpg': 5, 'notes.txt': 5, '.hidden/secret.mp3': 5 };
  for (const [f, size] of Object.entries(files)) writeFileSync(join(dir, f), Buffer.alloc(size, 7));
  mkdirSync(join(extra, 'Set 1'), { recursive: true }); writeFileSync(join(extra, 'Set 1', 'track.mp3'), Buffer.alloc(12, 1));
  mkdirSync(twin, { recursive: true }); writeFileSync(join(twin, 'same name.mp3'), Buffer.alloc(8, 1));

  // ---- listing
  const list = listMusic(dir);
  eq(list.map((t) => t.path), ['Album A/2 a.ogg', 'Album A/02 b.flac', 'Album A/10 c.mp3', 'Album B/Disc 2/1 x.m4a', 'intro.mp3'], 'audio only, hidden skipped, natural path order (2 and 02 tie on the number; the rest decides)');
  eq(list[3], { name: '1 x', path: 'Album B/Disc 2/1 x.m4a', folder: 'Album B/Disc 2', format: 'm4a', url: '/mp3/Album%20B/Disc%202/1%20x.m4a', bytes: 50 }, 'one entry: relative path, folder, format, url, size');
  eq(listMusic(dir, 'mp3')[3].url, '/mp3/mp3/Album%20B/Disc%202/1%20x.m4a', 'a label prefixes path, folder and url');
  ok(!list.some((t) => /[A-Z]:|\\/.test(t.path + t.url)), 'no absolute path or backslash in a track');
  eq(musicFolderFrom(['node', 'serve.mjs', '--music', dir], {}, VIS), resolve(dir), '--music wins');
  eq(musicFoldersFrom(['node', 'serve.mjs', '--music', dir, '--music', extra], { AAAVS_MUSIC: `${dir};${twin}` }, tmp), [dir, extra, twin].map((p) => resolve(p)), 'every --music, AAAVS_MUSIC, then mp3/, deduplicated');
  eq(musicFolderFrom(['node', 'serve.mjs'], {}, join(tmp, 'nowhere')), null, 'no conventional mp3/ folder: none');

  // ---- folder set: fixed + saved, unique labels, add/remove
  const set = createMusicFolders([dir], saved);
  eq(set.add(extra), null, 'add an existing folder');
  eq(set.add(twin), null, 'add a second folder with the same name');
  eq(set.add(extra), null, 'adding twice is a no-op');
  eq(set.all().map((f) => [f.label, f.removable]), [['mp3', false], ['electro', true], ['electro (2)', true]], 'labels unique; fixed folders not removable');
  eq(JSON.parse(readFileSync(saved, 'utf8')), [resolve(extra), resolve(twin)], 'saved beside the page');
  eq(createMusicFolders([dir], saved).all().length, 3, 'a restarted server reads the saved folders');
  ok(/Not a folder/.test(set.add(join(tmp, 'missing'))), 'a missing folder is refused');
  ok(/Only folders added here/.test(set.remove(dir)), 'a built-in folder cannot be removed');

  // ---- HTTP: list, file, ranges, refusals, add/remove
  const handle = createMusicHandler(set);
  const server = createServer(async (req, res) => { if (!(await handle(req, res))) { res.writeHead(418); res.end(); } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const body = await (await fetch(`${base}/api/aaavs/music`)).json();
    eq([body.type, body.files.length, body.folders.map((f) => [f.label, f.count])], ['music', 7, [['mp3', 5], ['electro', 1], ['electro (2)', 1]]], 'list endpoint: every folder, labelled');
    const [first, intro, electro] = [body.files[0], body.files.find((t) => t.name === 'intro'), body.files.find((t) => t.path === 'electro/Set 1/track.mp3')];
    eq([first.path, body.files[5].path], ['mp3/Album A/2 a.ogg', 'electro/Set 1/track.mp3'], 'folders in order (built-in first), each sorted');
    const full = await fetch(`${base}${intro.url}`);
    eq([full.status, full.headers.get('accept-ranges'), (await full.arrayBuffer()).byteLength], [200, 'bytes', 10], 'whole file with Accept-Ranges');
    eq((await (await fetch(`${base}${electro.url}`)).arrayBuffer()).byteLength, 12, 'a file of an added folder');
    const a = body.files.find((t) => t.name === '2 a');
    const part = await fetch(`${base}${a.url}`, { headers: { Range: 'bytes=5-9' } });
    eq([part.status, part.headers.get('content-range'), (await part.arrayBuffer()).byteLength], [206, 'bytes 5-9/40', 5], 'range');
    const tail = await fetch(`${base}${a.url}`, { headers: { Range: 'bytes=-4' } });
    eq([tail.status, tail.headers.get('content-range')], [206, 'bytes 36-39/40'], 'suffix range');
    eq((await fetch(`${base}${a.url}`, { headers: { Range: 'bytes=99-' } })).status, 416, 'unsatisfiable range');
    for (const path of ['/mp3/mp3/..%2F..%2Fescape.mp3', '/mp3/mp3/Album%20A/cover.jpg', '/mp3/mp3/notes.txt', '/mp3/mp3/missing.mp3', '/mp3/nolabel/intro.mp3', '/mp3/mp3'])
      eq((await fetch(base + path)).status, 404, `refused: ${path}`);
    eq((await fetch(`${base}/elsewhere`)).status, 418, 'other paths are not handled');
    const post = (change, headers = {}) => fetch(`${base}/api/aaavs/music/folders`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(change) });
    eq((await post({ remove: twin })).status, 200, 'remove through the page');
    eq((await (await fetch(`${base}/api/aaavs/music`)).json()).folders.length, 2, 'removed from the list');
    const refused = await post({ add: join(tmp, 'missing') });
    ok(refused.status === 400 && /Not a folder/.test((await refused.json()).error), 'a bad path answers 400 with the reason');
    eq((await post({ add: twin }, { Origin: 'http://evil.example' })).status, 403, 'a foreign Origin is refused');
    eq((await fetch(`${base}/api/aaavs/music/folders`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ add: twin }) })).status, 403, 'a non-JSON post (a plain form) is refused');
    eq((await fetch(`${base}/api/aaavs/music/folders`)).status, 403, 'GET does not change folders');
    const none = createMusicHandler(null), res = { code: 0, writeHead(c) { this.code = c; }, end() {} };
    await none({ url: '/mp3/x/x.mp3', headers: {} }, res);
    eq(res.code, 404, 'no folder: files refused');
  } finally { server.close(); }

  // ---- browser helpers
  const tree = folderTree(list);
  eq([tree.get('').count, tree.get('Album A').count, tree.get('Album B').count, tree.get('Album B/Disc 2').count], [5, 3, 1, 1], 'counts include subfolders');
  eq(tree.get('').children, ['Album A', 'Album B'], 'root children in natural order');
  eq(visibleTracks(list, 'Album B', '', 'path').map((t) => t.name), ['1 x'], 'a folder shows its subfolders');
  eq(visibleTracks(list, '', 'album a', 'name').map((t) => t.name), ['2 a', '02 b', '10 c'], 'search over paths, name sort natural');
  eq(visibleTracks(list, '', '', 'size')[0].name, '1 x', 'size sort: largest first');
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const sh = shuffled(list, rnd);
  eq([sh.length, new Set(sh).size], [5, 5], 'shuffle keeps every track once');
  eq(list.map((t) => t.path)[0], 'Album A/2 a.ogg', 'shuffle does not touch its input');
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log(`music-folder check: PASS (${n} assertions)`);
