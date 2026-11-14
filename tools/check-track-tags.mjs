// CPU checks for the tag reader as a whole (src/track-tags/, docs/TRACK-INFO.md). The per-format readers have their own checks
// (check-track-tags-id3 / -vorbis / -containers); this one covers what joins them:
//  - the LRC parser (stamps, several per line, offset, ID tags, enhanced word timing, bounds) and lyricsFields;
//  - the dispatcher: format detection, merge order across tags of one file, the read budget (audio is never read), never throwing
//    on any input including a cross-format fuzz, and a source whose reads fail;
//  - the page client: reply routing, a timeout restarts the worker, a worker that cannot start, a closed reader;
//  - sidecar lyrics on the Player's library server (tools/lyrics-sidecar-server.mjs): name rules, unconfigured, missing, links,
//    sizes, encodings, and the `read-lyrics` operation over real HTTP.
// Every fixture is built in code; no audio is committed or decoded.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import * as ID3 from './fixtures-track-tags-id3.mjs';
import * as VB from './fixtures-track-tags-vorbis.mjs';
import * as CT from './fixtures-track-tags-containers.mjs';
import { createLyricsReader, sidecarName, LYRICS_SIDECAR_LIMITS } from './lyrics-sidecar-server.mjs';
import { createLibraryHandler } from './standalone-library.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const bundle = await build({
  stdin: { contents: `export * from './src/track-tags/index.ts'; export { createTagReader, fetchSidecarLyrics } from './src/track-tags/client.ts'; export { TRACK_LIMITS } from './src/track-info.ts';`, resolveDir: root, loader: 'ts' },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
});
const T = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const enc = (s) => new TextEncoder().encode(s);

// ---------------------------------------------------------------- LRC
{
  const r = T.parseLrc('\ufeff[ti:Song]\n[ar:Band]\n[al:LP]\n[by:someone]\n[00:01.00]first\n[00:03.50][01:00.00]chorus\n\n[00:05.5]half\n[00:07]bare\n[00:08.123]ms\nnot a lyric line\n[99:99.00]bad seconds');
  eq([r.title, r.artist, r.album, r.offsetMs], ['Song', 'Band', 'LP', 0]);
  eq(r.lines.map((l) => [l.start, l.text]), [[1, 'first'], [3.5, 'chorus'], [5.5, 'half'], [7, 'bare'], [8.123, 'ms'], [60, 'chorus']], 'stamps, repeats, fractions');
  eq(r.lines[0].end, 3.5, 'a line ends at the next one');
  eq(r.text, 'first\nchorus\nhalf\nbare\nms', 'plain text: one line per sung line');
  const off = T.parseLrc('[offset:+500]\n[00:01.00]a\n[00:00.20]b');
  eq(off.lines.map((l) => l.start), [0, 0.5], 'a positive offset makes lyrics earlier, clamped at 0');
  eq(T.parseLrc('[offset:-1000]\n[00:01.00]a').lines[0].start, 2);
  const w = T.parseLrc('[00:10.00]<00:10.00>Hel <00:10.50>lo <00:11.00>world <00:12.00>\n[00:20.00]<00:20.00>again');
  eq(w.lines[0].words, [{ w: 'Hel', start: 10, end: 10.5 }, { w: 'lo', start: 10.5, end: 11 }, { w: 'world', start: 11, end: 12 }], 'enhanced LRC word timing; a trailing stamp closes the last word');
  eq([w.lines[0].text, w.lines[1].words[0].end], ['Hel lo world', 20.5], 'stamps stripped from the text; an open last word gets half a second');
  const rep = T.parseLrc('[00:10.00][00:30.00]<00:10.00>la <00:10.40>la');
  eq(rep.lines[1].words.map((x) => x.start), [30, 30.4], 'a repeated line shifts its word timing');
  eq([T.parseLrc(''), T.parseLrc('no stamps here'), T.parseLrc('[ti:only tags]'), T.parseLrc(null)], [null, null, null, null]);
  ok(T.isLrc('x\n  [01:02.03] y') && !T.isLrc('[ti:x]') && !T.isLrc('plain'), 'isLrc');
  const huge = Array.from({ length: 50000 }, (_, i) => `[${String(Math.floor(i / 60) % 1000).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.00]line ${i}`).join('\n');
  const t0 = performance.now(), hr = T.parseLrc(huge);
  ok(hr.lines.length === T.TRACK_LIMITS.lines && performance.now() - t0 < 3000, 'a huge LRC is bounded and fast');
  eq(T.lyricsFields('[00:01.00]sung'), { syncedLyrics: [{ start: 1, end: 5, text: 'sung' }], lyrics: 'sung' });
  eq([T.lyricsFields('plain words'), T.lyricsFields('  '), T.lyricsFields(undefined)], [{ lyrics: 'plain words' }, {}, {}]);
}

// ---------------------------------------------------------------- dispatcher
/** A source over `bytes` that counts what is read. */
const spy = (bytes) => { const s = { size: bytes.length, bytes: 0, reads: 0, read: async (o, n) => { s.reads++; const v = bytes.subarray(Math.max(0, o), Math.min(bytes.length, o + n)); s.bytes += v.length; return v; } }; return s; };
/** A virtual file: `head` + `audio` zero bytes + `tail`, never allocated in full. */
const virtual = (head, audio, tail = new Uint8Array(0)) => {
  const size = head.length + audio + tail.length;
  const s = { size, bytes: 0, read: async (o, n) => {
    const end = Math.min(size, o + n), out = new Uint8Array(Math.max(0, end - o));
    for (let i = 0; i < out.length; i++) { const p = o + i; out[i] = p < head.length ? head[p] : p >= size - tail.length ? tail[p - (size - tail.length)] : 0; }
    s.bytes += out.length; return out;
  } };
  return s;
};
{
  const mp3 = ID3.fakeMp3({ tag: ID3.id3v2({ version: 3, frames: [ID3.textFrame('TIT2', 'V2 Title', 3), ID3.textFrame('TPE1', 'V2 Artist', 3)] }), v1: ID3.id3v1({ title: 'V1 Title', artist: 'V1 Artist', album: 'V1 Album', year: '1999' }) });
  {
    const r = await T.readTagsFromBytes(mp3);
    eq([r.formats, r.fields.title, r.fields.album, r.fields.year], [['id3v2.3', 'id3v1'], 'V2 Title', 'V1 Album', 1999], 'ID3v2 wins, ID3v1 fills gaps');
    const ape = await T.readTagsFromBytes(CT.concat(ID3.id3v2({ version: 4, frames: [ID3.textFrame('TALB', 'V2 Album', 3)] }), CT.apeFile({ items: [{ key: 'Title', value: 'Ape Title' }, { key: 'Album', value: 'Ape Album' }], id3v1: { title: 'V1', genre: 17 } })));
    eq([ape.formats, ape.fields.title, ape.fields.album, ape.fields.genre], [['id3v2.4', 'apev2', 'id3v1'], 'Ape Title', 'V2 Album', 'Rock'], 'one file, three tags: ID3v2, then APE, then ID3v1');
  }
  // the audio is never read: a 200 MB virtual MP3 costs its tag and the tail only
  const tag = ID3.id3v2({ version: 4, frames: [ID3.textFrame('TIT2', 'Big', 3)] });
  const big = virtual(tag, 200 * 1024 * 1024);
  const r = await T.readTags(big);
  ok(r.fields.title === 'Big' && big.bytes < 64 * 1024, `a 200 MB file is read in ${big.bytes} bytes`);
  // FLAC and M4A with a big audio body
  const flac = VB.flacFile({ streaminfo: { rate: 44100, samples: 44100 * 60 }, blocks: [{ type: 4, body: VB.vorbisComment({ vendor: 'v', entries: [['TITLE', 'Flac']] }) }], audio: new Uint8Array(0) });
  const vf = virtual(flac, 100 * 1024 * 1024);
  const rf = await T.readTags(vf);
  ok(rf.fields.title === 'Flac' && rf.formats[0] === 'flac' && vf.bytes < 64 * 1024, `FLAC metadata only (${vf.bytes} bytes)`);
  // old QuickTime files may start with a box other than ftyp
  const ilst = CT.ilstItem('©nam', 1, enc('QuickTime'));
  const moov = CT.box('moov', CT.mvhd({ timescale: 1000, duration: 5000 }), CT.udta(CT.meta([ilst])));
  const qt = await T.readTagsFromBytes(CT.concat(CT.box('wide'), moov));
  eq([qt.formats, qt.fields.title, qt.fields.duration], [['mp4'], 'QuickTime', 5], 'a QuickTime file without ftyp');
  // nothing recognisable
  for (const bytes of [new Uint8Array(0), new Uint8Array(3), enc('just some text that is not audio at all'), new Uint8Array(4096).fill(0xff)]) {
    const e = await T.readTagsFromBytes(bytes);
    ok(Array.isArray(e.formats) && e.formats.length === 0 && Object.keys(e.fields).length === 0, 'no tags: an empty report');
  }
  // a source whose reads fail: an issue, never a throw
  const failing = { size: 1 << 20, read: async () => { throw new Error('disk gone'); } };
  const fr = await T.readTags(failing);
  ok(fr.formats.length === 0 && fr.issues.length > 0, 'failing reads become issues');
  const nanSize = await T.readTags({ size: NaN, read: async () => new Uint8Array(0) });
  ok(nanSize.formats.length === 0, 'a bogus size reads nothing');
  // cross-format fuzz: splice pieces of every format together and flip bytes; the dispatcher never throws
  const samples = [mp3, flac, VB.oggVorbisFile({ entries: [['TITLE', 'Ogg']] }), CT.m4aFile({ items: [ilst] }), CT.wavFile({ info: { INAM: 'Wav' } }), CT.apeFile({ items: [{ key: 'Title', value: 'Ape' }] })];
  let x = 0x2545f491;
  const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; };
  for (let i = 0; i < 400; i++) {
    const a = samples[Math.floor(rnd() * samples.length)], b = samples[Math.floor(rnd() * samples.length)];
    const cut = Math.floor(rnd() * a.length), bytes = CT.concat(a.subarray(0, cut), b.subarray(Math.floor(rnd() * b.length)));
    for (let k = 0; k < 4; k++) if (bytes.length) bytes[Math.floor(rnd() * bytes.length)] = Math.floor(rnd() * 256);
    const s = spy(bytes);
    const out = await T.readTags(s);
    ok(out && typeof out.fields === 'object' && Array.isArray(out.issues) && out.issues.length <= 64, 'fuzz: a report');
  }
}

// ---------------------------------------------------------------- page client
{
  class FakeWorker {
    static mode = 'answer'; static started = 0; static terminated = 0;
    constructor() { FakeWorker.started++; }
    postMessage(m) {
      if (FakeWorker.mode === 'answer') setTimeout(() => this.onmessage?.({ data: { type: 'tags', id: m.id, formats: ['id3v1'], issues: [], fields: { title: 'Fake' } } }), 1);
      if (FakeWorker.mode === 'wrong-id') setTimeout(() => this.onmessage?.({ data: { type: 'tags', id: m.id + 100, formats: [], issues: [], fields: {} } }), 1);
    }
    terminate() { FakeWorker.terminated++; }
  }
  const reader = T.createTagReader(() => new FakeWorker());
  eq((await reader.read(new Blob(['x']))).fields.title, 'Fake', 'a reply is routed to its request');
  const [a, b] = await Promise.all([reader.read(new Blob(['a'])), reader.read(new Blob(['b']))]);
  ok(a && b && FakeWorker.started === 1, 'one worker serves every read');
  FakeWorker.mode = 'silent';
  eq(await reader.read(new Blob(['x']), 20), null, 'a timeout resolves null');
  ok(FakeWorker.terminated === 1, 'and terminates the stuck worker');
  FakeWorker.mode = 'answer';
  ok((await reader.read(new Blob(['x']))).fields.title === 'Fake' && FakeWorker.started === 2, 'the next read starts a fresh worker');
  FakeWorker.mode = 'wrong-id';
  eq(await reader.read(new Blob(['x']), 30), null, 'a reply for another request is ignored');
  const broken = T.createTagReader(() => { throw new Error('no workers here'); });
  eq(await broken.read(new Blob(['x'])), null, 'a worker that cannot start resolves null');
  FakeWorker.mode = 'silent';
  const pending = reader.read(new Blob(['x']), 10000);
  reader.close();
  eq(await pending, null, 'close settles pending reads');
}

// ---------------------------------------------------------------- sidecar lyrics on the library server
{
  eq([sidecarName('Song.flac'), sidecarName('01 - A.B.mp3'), sidecarName('noext'), sidecarName('Track #1.mp3')], ['Song.lrc', '01 - A.B.lrc', 'noext.lrc', 'Track #1.lrc']);
  for (const bad of ['../x.mp3', 'a/b.mp3', 'a\\b.mp3', 'C:x.mp3', '.hidden.mp3', 'x.mp3.', 'con.mp3', 'NUL.flac', 'a\u0000b.mp3', '', 'x'.repeat(256), 7, null, 'a .mp3'])
    eq(sidecarName(bad), null, `refused name ${JSON.stringify(String(bad)).slice(0, 30)}`);
  const scratch = mkdtempSync(path.join(tmpdir(), 'aaavs-lyrics-'));
  try {
    const dir = path.join(scratch, 'lyrics'); mkdirSync(dir);
    writeFileSync(path.join(dir, 'Song.lrc'), '\ufeff[00:01.00]utf8 ünïcode');
    writeFileSync(path.join(dir, 'Old.LRC'), Buffer.from([0x5b, 0x30, 0x30, 0x3a, 0x30, 0x31, 0x2e, 0x30, 0x30, 0x5d, 0x63, 0x61, 0x66, 0xe9])); // latin1 "café"
    writeFileSync(path.join(dir, 'Huge.lrc'), Buffer.alloc(LYRICS_SIDECAR_LIMITS.bytes + 1, 0x41));
    writeFileSync(path.join(scratch, 'secret.lrc'), 'private');
    mkdirSync(path.join(dir, 'Dir.lrc'));
    let links = true;
    try { symlinkSync(path.join(scratch, 'secret.lrc'), path.join(dir, 'Link.lrc')); } catch { links = false; }
    const reader = createLyricsReader(dir);
    eq((await reader.read('Song.mp3')).text, '[00:01.00]utf8 ünïcode', 'served by basename (the BOM is dropped)');
    eq((await reader.read('Old.wav')).text, '[00:01.00]café', 'upper-case extension, Latin-1 fallback');
    await assert.rejects(reader.read('Missing.mp3'), (e) => e.missing === true); checks++;
    await assert.rejects(reader.read('Huge.mp3'), /size limit/); checks++;
    await assert.rejects(reader.read('Dir.mp3'), /regular files/); checks++;
    await assert.rejects(reader.read('../secret.mp3'), /Invalid audio file name/); checks++;
    if (links) { await assert.rejects(reader.read('Link.mp3'), /regular files|Linked/); checks++; }
    await assert.rejects(createLyricsReader('').read('Song.mp3'), /not configured/); checks++;
    await assert.rejects(createLyricsReader(path.join(scratch, 'nope')).read('Song.mp3'), (e) => e.missing === true); checks++;
    // over HTTP, through the library handler and the page helper
    const app = path.join(scratch, 'app'); mkdirSync(app);
    const servers = [];
    const start = async (options) => {
      const handler = createLibraryHandler(app, options);
      const server = createServer(async (req, res) => { if (await handler(req, res)) return; res.writeHead(418); res.end(); });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      servers.push(server);
      const port = server.address().port;
      const call = (value) => new Promise((resolve, reject) => {
        const payload = JSON.stringify(value);
        const req = httpRequest({ hostname: '127.0.0.1', port, path: '/api/aaavs/library', method: 'POST', headers: { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } }, (res) => {
          const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString()) }));
        });
        req.on('error', reject); req.end(payload);
      });
      const fetchImpl = (url, init) => fetch(`http://127.0.0.1:${port}${url}`, { ...init, headers: { ...init.headers, Origin: `http://127.0.0.1:${port}` } });
      return { call, fetchImpl };
    };
    try {
      const { call, fetchImpl } = await start({ lyrics: dir });
      const got = await call({ op: 'read-lyrics', name: 'Song.flac' });
      eq([got.status, got.json.type, got.json.name], [200, 'lyrics', 'Song.lrc']);
      const miss = await call({ op: 'read-lyrics', name: 'Missing.flac' });
      eq([miss.status, miss.json.missing], [404, true]);
      eq((await call({ op: 'read-lyrics', name: '../../etc/passwd' })).status, 400);
      eq((await call({ op: 'read-lyrics', name: 'Song.flac', path: '/etc' })).status, 400, 'no extra keys');
      eq(await T.fetchSidecarLyrics('Song.mp3', '/api/aaavs/library', fetchImpl), '[00:01.00]utf8 ünïcode', 'the page helper reads it');
      eq(await T.fetchSidecarLyrics('Missing.mp3', '/api/aaavs/library', fetchImpl), null, 'and resolves null when absent');
      const prev = process.env.AAAVS_LYRICS; delete process.env.AAAVS_LYRICS;
      const off = await start({});
      if (prev !== undefined) process.env.AAAVS_LYRICS = prev;
      const refused = await off.call({ op: 'read-lyrics', name: 'Song.flac' });
      ok(refused.status === 404 && refused.json.missing && !refused.json.message.includes(scratch), 'default lyrics directory missing: local miss, no path leaked');
      eq(await T.fetchSidecarLyrics('Song.mp3', '/api/aaavs/library', off.fetchImpl), null);
    } finally { for (const s of servers) s.close(); }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

console.log(`track-tags checks passed (${checks})`);
