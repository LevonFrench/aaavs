// CPU check for the container tag readers (src/track-tags/mp4.ts, ape.ts, riff.ts; docs/TRACK-INFO.md): M4A (moov first and last,
// 64-bit boxes, every ilst key, freeform items, QuickTime meta, mvhd versions), APEv2 (header or not, multi-values, binary cover,
// ID3v1 after it), WAV (LIST INFO, odd sizes, duration, RF64, id3 chunk) and AIFF (NAME/AUTH/ANNO, 80-bit rate, ID3 chunk), then
// hostile input (impossible sizes, deep nesting, 1e5 items, endless chunk chains, every truncation prefix, a seeded byte-flip fuzz).
// Synthetic bytes only (tools/fixtures-track-tags-containers.mjs). Sub-cases that need the ID3v2 / ID3v1 readers skip with a note
// while those are stubs.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const bundle = await build({
  stdin: {
    contents: `export * from './src/track-tags/index.ts';
export { readMp4 } from './src/track-tags/mp4.ts';
export { readApe } from './src/track-tags/ape.ts';
export { readRiff } from './src/track-tags/riff.ts';
export { id3v2Size } from './src/track-tags/id3v2.ts';
export { parseId3v1, ID3_GENRES } from './src/track-tags/id3v1.ts';
export { Issues } from './src/track-tags/bytes.ts';`,
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
});
const T = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const F = await import(pathToFileURL(fileURLToPath(new URL('./fixtures-track-tags-containers.mjs', import.meta.url))).href);

let checks = 0;
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const ok = (c, m) => { assert.ok(c, m); checks++; };
const notes = [];
const skip = (what) => notes.push(what);

const id3Live = T.id3v2Size(F.id3v23Tag().subarray(0, 10)) > 0;
const v1Live = T.parseId3v1(F.id3v1Tag({ title: 'x' })) !== null;
const genresLive = T.ID3_GENRES.length > 0;

const read = (bytes) => T.readTagsFromBytes(bytes);
/** Fields of a report restricted to the keys of `want`, compared exactly. */
const expectFields = (report, want, m) => eq(Object.fromEntries(Object.keys(want).map((k) => [k, report.fields[k]])), want, m);
const isError = (issue) => /: \w*Error$/.test(issue);
const noThrown = (report, m) => ok(!report.issues.some(isError), `${m}: a stage threw (${report.issues.filter(isError)})`);
const hasIssue = (report, re, m) => ok(report.issues.some((i) => re.test(i)), `${m}: issue ${re} in [${report.issues}]`);
const timed = async (fn) => { const t = performance.now(); const r = await fn(); return [r, performance.now() - t]; };
/** A source over `bytes` that counts the bytes it hands out. */
function counting(bytes) {
  const mem = T.memorySource(bytes), s = { size: mem.size, bytes: 0, reads: 0, read: async (o, l) => { const r = await mem.read(o, l); s.bytes += r.length; s.reads++; return r; } };
  return s;
}
/** A huge file that is mostly zeros: only `segments` ([offset, bytes]) hold data. */
function sparse(size, segments) {
  const s = { size, bytes: 0, reads: 0, read: async (o, l) => {
    const out = new Uint8Array(Math.max(0, Math.min(l, size - o)));
    for (const [at, b] of segments) { const from = Math.max(o, at), to = Math.min(o + out.length, at + b.length); if (from < to) out.set(b.subarray(from - at, to - at), from - o); }
    s.bytes += out.length; s.reads++;
    return out;
  } };
  return s;
}

// ================================================================ M4A
const item = F.ilstItem;
const allItems = [
  item('©nam', 1, 'Song Title'), item('©ART', 1, 'Some Artist'), item('©alb', 1, 'Album Name'), item('aART', 1, 'Album Artist'),
  item('©gen', 1, 'Electronic'), item('©wrt', 1, 'Composer Name'), item('©day', 1, '2019-04-01T07:00:00Z'),
  item('trkn', 0, F.ordinalPayload(3, 12)), item('disk', 0, F.ordinalPayload(1, 2)), item('tmpo', 21, [0, 128]),
  item('©cmt', 1, 'A comment'), item('©st3', 1, 'Sub Line'), item('desc', 1, 'a long description that must be skipped'),
  item('covr', 13, F.JPEG),
];
const m4a = await read(F.m4aFile({ items: allItems }));
eq(m4a.formats, ['mp4'], 'm4a formats');
expectFields(m4a, { title: 'Song Title', artist: 'Some Artist', album: 'Album Name', albumArtist: 'Album Artist', genre: 'Electronic', composer: 'Composer Name', year: 2019, trackNumber: 3, trackTotal: 12, discNumber: 1, bpm: 128, comment: 'A comment', subtitle: 'Sub Line', duration: 3 }, 'm4a ilst keys');
eq(m4a.fields.cover?.mime, 'image/jpeg', 'covr jpeg mime');
eq(Array.from(m4a.fields.cover.bytes), Array.from(F.JPEG), 'covr jpeg bytes');
eq(m4a.issues, [], 'a clean m4a has no issues');
ok(m4a.fields.lyrics === undefined && m4a.fields.key === undefined, 'desc is not the lyrics or anything else');

const png = await read(F.m4aFile({ items: [item('covr', 14, F.PNG)] }));
eq(png.fields.cover?.mime, 'image/png', 'covr png');
const bmpLike = await read(F.m4aFile({ items: [item('covr', 0, F.JPEG)] }));
eq(bmpLike.fields.cover?.mime, 'image/jpeg', 'covr with an implicit type is sniffed');
const twoCovers = await read(F.m4aFile({ items: [F.ilstMulti('covr', [[14, F.PNG], [13, F.JPEG]])] }));
eq(twoCovers.fields.cover?.mime, 'image/png', 'covr: the first data atom');
eq((await read(F.m4aFile({ items: [item('covr', 13, F.zeros(32))] }))).fields.cover, undefined, 'covr that is not an image is dropped');

// text types and several data atoms
eq((await read(F.m4aFile({ items: [item('©nam', 2, 'Ünï Çode'), item('©ART', 2, 'Zoë')] }))).fields.title, 'Ünï Çode', 'UTF-16BE data');
eq((await read(F.m4aFile({ items: [item('©nam', 1, 'Café ☕')] }))).fields.title, 'Café ☕', 'UTF-8 data');
eq((await read(F.m4aFile({ items: [F.ilstMulti('©ART', [[1, 'One'], [1, 'Two']]), F.ilstMulti('©nam', [[1, 'First'], [1, 'Second']])] }))).fields, { artist: 'One; Two', title: 'First', duration: 3 }, 'several data atoms: artists join, others take the first');
eq((await read(F.m4aFile({ items: [item('tmpo', 1, '121.5')] }))).fields.bpm, 121.5, 'tmpo as text');
eq((await read(F.m4aFile({ items: [item('trkn', 1, '4/9')] }))).fields.trackNumber, 4, 'trkn as text');
eq((await read(F.m4aFile({ items: [item('tmpo', 21, [128])] }))).fields.bpm, 128, 'tmpo as one byte');
eq((await read(F.m4aFile({ items: [item('©nam', 1, 'First'), item('©nam', 1, 'Second')] }))).fields.title, 'First', 'first item wins');

// gnre: ID3v1 index + 1
if (genresLive) eq((await read(F.m4aFile({ items: [item('gnre', 0, [0, 18])] }))).fields.genre, T.ID3_GENRES[17], 'gnre index 18 -> ID3 genre 17');
else skip('gnre genre name (ID3_GENRES is a stub)');
eq((await read(F.m4aFile({ items: [item('gnre', 0, [0, 18])] }))).issues.filter(isError), [], 'gnre never throws');
eq((await read(F.m4aFile({ items: [item('gnre', 0, [0, 18]), item('©gen', 1, 'Trance')] }))).fields.genre ?? 'Trance', genresLive ? T.ID3_GENRES[17] : 'Trance', 'gnre before ©gen: the first wins');

// lyrics: plain, LRC
const lrcText = '[00:01.00]Hello there\n[00:03.50]General Kenobi';
const lrc = await read(F.m4aFile({ items: [item('©lyr', 1, lrcText)] }));
eq(lrc.fields.syncedLyrics?.map((l) => [l.start, l.text]), [[1, 'Hello there'], [3.5, 'General Kenobi']], '©lyr LRC -> syncedLyrics');
eq(lrc.fields.lyrics, 'Hello there\nGeneral Kenobi', '©lyr LRC -> plain lyrics');
const plain = await read(F.m4aFile({ items: [item('©lyr', 1, 'just words\nmore words')] }));
eq([plain.fields.lyrics, plain.fields.syncedLyrics], ['just words\nmore words', undefined], '©lyr plain');

// freeform
const free = await read(F.m4aFile({ items: [
  F.freeform('com.apple.iTunes', 'SUBTITLE', 'Free Sub'), F.freeform('com.apple.iTunes', 'initialkey', 'Am'), F.freeform('com.apple.iTunes', 'BPM', '126'),
  F.freeform('com.apple.iTunes', 'LYRICS', 'free lyrics'), F.freeform('com.apple.iTunes', 'Albumartist', 'Free AA'), F.freeform('com.apple.iTunes', 'UNKNOWN', 'x'),
] }));
expectFields(free, { subtitle: 'Free Sub', key: 'Am', bpm: 126, lyrics: 'free lyrics', albumArtist: 'Free AA' }, 'freeform keys');
eq((await read(F.m4aFile({ items: [F.freeform('com.apple.iTunes', 'KEY', 'F#m')] }))).fields.key, 'F#m', 'freeform KEY');
eq((await read(F.m4aFile({ items: [F.freeform('com.apple.iTunes', 'LYRICS', lrcText, 1)] }))).fields.syncedLyrics?.length, 2, 'freeform LRC lyrics');
eq((await read(F.m4aFile({ items: [item('©st3', 1, 'typed'), F.freeform('x', 'SUBTITLE', 'free')] }))).fields.subtitle, 'typed', 'first subtitle wins');

// mvhd durations
eq((await read(F.m4aFile({ mvhd: { timescale: 44100, duration: 44100 * 3 } }))).fields.duration, 3, 'mvhd v0 duration');
eq((await read(F.m4aFile({ mvhd: { timescale: 1000, duration: 90000, version: 1 } }))).fields.duration, 90, 'mvhd v1 duration');
eq((await read(F.m4aFile({ mvhd: { timescale: 600, duration: 2 ** 33, version: 1 } }))).fields.duration, undefined, 'mvhd v1 duration beyond the contract limit is dropped');
eq((await read(F.m4aFile({ mvhd: { timescale: 0, duration: 1000 } }))).fields.duration, undefined, 'mvhd timescale 0');

// moov first / last, big mdat, ranged reads
const first = F.m4aFile({ items: allItems, mdatBytes: 4_000_000 });
const last = F.m4aFile({ items: allItems, mdatBytes: 4_000_000, moovAtEnd: true });
const srcFirst = counting(first), srcLast = counting(last);
const rFirst = await T.readTags(srcFirst), rLast = await T.readTags(srcLast);
eq(rLast.fields.title, 'Song Title', 'moov after a big mdat');
eq(rLast.fields, rFirst.fields, 'moov first and last give the same fields');
ok(srcLast.bytes < 100_000 && srcFirst.bytes < 100_000, `mdat is never read (read ${srcFirst.bytes} / ${srcLast.bytes} bytes of 4 MB)`);

// 64-bit largesize boxes (mdat, a free box and moov itself)
const big = F.mp4File({ boxes: [F.box64('free', F.zeros(20)), F.box64('mdat', F.filler(100)), F.box64('moov', F.mvhd({ timescale: 1000, duration: 5000 }), F.udta(F.meta([item('©nam', 1, 'Large Size')])))] });
expectFields(await read(big), { title: 'Large Size', duration: 5 }, 'largesize boxes');
// size 0: a moov that runs to the end of the file
const size0 = F.concat(F.ftyp(), F.box('mdat', F.filler(40)), [0, 0, 0, 0], 'moov', F.mvhd({ timescale: 1000, duration: 7000 }), F.udta(F.meta([item('©nam', 1, 'To The End')])));
expectFields(await read(size0), { title: 'To The End', duration: 7 }, 'moov with size 0');

// QuickTime meta without version/flags; full meta
eq((await read(F.m4aFile({ items: allItems, qt: true }))).fields.title, 'Song Title', 'QuickTime-style meta');
eq((await read(F.m4aFile({ items: allItems, qt: false }))).fields.title, 'Song Title', 'full-box meta');
eq((await read(F.mp4File({ boxes: [F.box('moov', F.mvhd(), F.box('meta', F.fullBox('hdlr', 0, 0, F.zeros(20)), F.box('ilst', item('©nam', 1, 'Moov Meta'))))] }))).fields.title, 'Moov Meta', 'meta directly under moov');
eq((await read(F.mp4File({ boxes: [F.box('moov', F.mvhd(), F.udta(F.fullBox('meta', 0, 0, F.box('ilst', item('©nam', 1, 'No Hdlr')))))] }))).fields.title, 'No Hdlr', 'full meta without hdlr');

// moov bigger than TAG_LIMITS.moovBytes: only its child headers are walked
{
  const MiB = 1024 * 1024, trak = 40 * MiB;
  const mvhd = F.mvhd({ timescale: 1000, duration: 4000 });
  const udta = F.udta(F.meta([item('©nam', 1, 'Huge Moov')]));
  const ftyp = F.ftyp();
  const moovHead = F.concat(F.u32be(8 + mvhd.length + 8 + trak + udta.length), 'moov');
  const trakAt = ftyp.length + moovHead.length + mvhd.length;
  const src = sparse(trakAt + 8 + trak + udta.length, [[0, F.concat(ftyp, moovHead, mvhd, F.u32be(8 + trak), 'trak')], [trakAt + 8 + trak, udta]]);
  const r = await T.readTags(src);
  expectFields(r, { title: 'Huge Moov', duration: 4 }, 'moov over the size limit');
  ok(src.bytes < 4096 && src.reads < 40, `huge moov: header reads only (${src.bytes} bytes, ${src.reads} reads)`);
  // a udta over the limit is skipped with an issue
  const bigUdta = 40 * MiB;
  const head2 = F.concat(ftyp, F.u32be(8 + mvhd.length + 8 + bigUdta), 'moov', mvhd, F.u32be(8 + bigUdta), 'udta');
  const r2 = await T.readTags(sparse(head2.length + bigUdta, [[0, head2]]));
  hasIssue(r2, /over the size limit/, 'udta over the limit');
  eq(r2.fields.duration, 4, 'duration survives a skipped udta');
}

// nothing at all
eq((await read(F.mp4File({ boxes: [F.box('mdat', F.filler(10))] }))).formats, [], 'an mp4 without moov has no tags');
eq((await read(F.mp4File({ boxes: [F.box('moov', F.box('trak', F.zeros(10)))] }))).formats, [], 'an empty moov has no tags');

// ================================================================ APEv2
const apeItems = [
  { key: 'Title', value: 'Ape Title' }, { key: 'Artist', value: ['Ape One', 'Ape Two'] }, { key: 'Album', value: 'Ape Album' },
  { key: 'Album Artist', value: 'Ape Band' }, { key: 'Subtitle', value: 'Ape Sub' }, { key: 'Genre', value: ['Rock', 'Pop'] }, { key: 'Composer', value: 'Ape Composer' },
  { key: 'Year', value: '2018-06-01' }, { key: 'Track', value: '3/12' }, { key: 'Disc', value: '1/2' }, { key: 'BPM', value: '120' },
  { key: 'Comment', value: 'ape comment' }, { key: 'Lyrics', value: lrcText }, { key: 'Key', value: 'Dm' },
  { key: 'Cover Art (Front)', value: F.concat('cover.jpg', [0], F.JPEG), binary: true },
];
const wantApe = { title: 'Ape Title', artist: 'Ape One; Ape Two', album: 'Ape Album', albumArtist: 'Ape Band', subtitle: 'Ape Sub', genre: 'Rock; Pop', composer: 'Ape Composer', year: 2018, trackNumber: 3, trackTotal: 12, discNumber: 1, bpm: 120, comment: 'ape comment', key: 'Dm' };
for (const header of [false, true]) {
  const r = await read(F.apeFile({ items: apeItems, header }));
  eq(r.formats, ['apev2'], `ape formats (header ${header})`);
  expectFields(r, wantApe, `ape fields (header ${header})`);
  eq(r.fields.syncedLyrics?.length, 2, 'ape LRC lyrics');
  eq(r.fields.cover?.mime, 'image/jpeg', 'ape cover');
  eq(Array.from(r.fields.cover.bytes), Array.from(F.JPEG), 'ape cover bytes (file name stripped)');
}
eq((await read(F.apeFile({ items: apeItems, version: 1000 }))).fields.title, 'Ape Title', 'APEv1 footer');
expectFields(await read(F.apeFile({ items: [{ key: 'TITLE', value: 'Upper' }, { key: 'aLbUm ArTiSt', value: 'Mixed' }, { key: 'INITIALKEY', value: '8A' }] })), { title: 'Upper', albumArtist: 'Mixed', key: '8A' }, 'ape keys are case-insensitive');
eq((await read(F.apeFile({ items: [{ key: 'Cover Art (Other)', value: F.concat('o.png', [0], F.PNG), binary: true }] }))).fields.cover?.mime, 'image/png', 'cover (other) as fallback');
eq((await read(F.apeFile({ items: [{ key: 'Cover Art (Other)', value: F.concat('o.png', [0], F.PNG), binary: true }, { key: 'Cover Art (Front)', value: F.concat('f.jpg', [0], F.JPEG), binary: true }] }))).fields.cover?.mime, 'image/jpeg', 'cover (front) wins over other');
eq((await read(F.apeFile({ items: [{ key: 'Cover Art (Front)', value: F.JPEG, binary: true }] }))).fields.cover?.mime, 'image/jpeg', 'cover without a file name');
eq((await read(F.apeFile({ items: [{ key: 'Title', value: 'External', flags: 4 }, { key: 'Artist', value: 'Fine' }] }))).fields.title, undefined, 'external-link items are ignored');
eq((await read(F.apeFile({ items: [{ key: 'Track', value: '07' }, { key: 'Year', value: '1999' }, { key: 'Title', value: ['First', 'Second'] }] }))).fields.title, 'First', 'first of several values');

// APE direct, followed by ID3v1
{
  const bytes = F.apeFile({ items: [{ key: 'Title', value: 'Ape Wins' }, { key: 'Artist', value: 'Ape Artist' }], id3v1: { title: 'V1 Title', artist: 'V1 Artist', album: 'V1 Album', year: '1999', track: 5 } });
  const issues = new T.Issues();
  const direct = await T.readApe(T.memorySource(bytes), bytes.length - 128, issues);
  eq([direct?.title, direct?.artist, issues.list], ['Ape Wins', 'Ape Artist', []], 'readApe before an ID3v1 tag');
  eq(await T.readApe(T.memorySource(bytes), bytes.length, new T.Issues()), null, 'the footer is not at the end when ID3v1 follows');
  const r = await read(bytes);
  if (v1Live) {
    eq(r.formats, ['apev2', 'id3v1'], 'ape then id3v1 formats');
    expectFields(r, { title: 'Ape Wins', artist: 'Ape Artist', album: 'V1 Album', year: 1999, trackNumber: 5 }, 'APE wins over ID3v1 per field');
  } else skip('APE over ID3v1 ordering (id3v1 is a stub)');
}
eq(await T.readApe(T.memorySource(new Uint8Array(10)), 10, new T.Issues()), null, 'a short file has no APE tag');
eq(await T.readApe(T.memorySource(F.filler(500)), 500, new T.Issues()), null, 'random bytes have no APE tag');

// ================================================================ WAV
const info = { INAM: 'Wav Title', IART: 'Wav Artist', IPRD: 'Wav Album', ICRD: '2015-03-02', IGNR: 'Jazz', ICMT: 'wav comment', ITRK: '4/10', IMUS: 'Wav Composer' };
const wav = await read(F.wavFile({ info, dataBytes: 352800 }));
eq(wav.formats, ['riff'], 'wav formats');
expectFields(wav, { title: 'Wav Title', artist: 'Wav Artist', album: 'Wav Album', year: 2015, genre: 'Jazz', comment: 'wav comment', trackNumber: 4, trackTotal: 10, composer: 'Wav Composer', duration: 2 }, 'wav LIST INFO');
eq((await read(F.wavFile({ info, infoFirst: true, dataBytes: 176400 }))).fields.title, 'Wav Title', 'INFO before the data chunk');
eq((await read(F.wavFile({ dataBytes: 441000, fmt: { sampleRate: 22050, channels: 1, bits: 16 } }))).fields.duration, 10, 'duration from fmt byte rate and data size');
eq((await read(F.wavFile({ dataBytes: 441000, fmt: { sampleRate: 22050, channels: 1, bits: 16 } }))).formats, ['riff'], 'duration alone is reported');
eq((await read(F.wavFile({ info: { IPRT: '7' }, dataBytes: 8 }))).fields.trackNumber, 7, 'IPRT track');
// encodings and padding
eq((await read(F.wavFile({ info: { INAM: F.latin('Café über') } }))).fields.title, 'Café über', 'INFO Latin-1 fallback');
eq((await read(F.wavFile({ info: { INAM: 'Café ☕' } }))).fields.title, 'Café ☕', 'INFO UTF-8');
{
  // 'ABCD' + NUL is 5 bytes: the pad byte must be skipped for the next item
  const odd = await read(F.wavFile({ info: { INAM: 'ABCD', IART: 'Next', IPRD: 'Odd', ICMT: 'XY' } }));
  expectFields(odd, { title: 'ABCD', artist: 'Next', album: 'Odd', comment: 'XY' }, 'odd INFO sizes keep their pad byte');
  // an odd data chunk before the LIST
  const oddData = await read(F.wavFile({ info: { INAM: 'After Odd Data' }, dataBytes: 1001 }));
  eq(oddData.fields.title, 'After Odd Data', 'odd data chunk size');
}
{
  const r = await read(F.wavFile({ info, rf64: true, dataBytes: 176400 * 3 }));
  expectFields(r, { title: 'Wav Title', duration: 3 }, 'RF64 with ds64');
}
// id3 chunk: ID3 wins over INFO field by field
{
  const id3 = F.id3v23Tag({ TIT2: 'ID3 Title' });
  const r = await read(F.wavFile({ info, id3 }));
  noThrown(r, 'wav id3');
  if (id3Live) {
    expectFields(r, { title: 'ID3 Title', artist: 'Wav Artist' }, 'ID3 chunk wins over INFO, INFO fills the rest');
    eq((await read(F.wavFile({ info, id3, id3Id: 'ID3 ' }))).fields.title, 'ID3 Title', 'uppercase ID3 chunk id');
  } else { skip('WAV id3 chunk (id3v2 is a stub)'); eq(r.fields.title, 'Wav Title', 'INFO still read while id3v2 is a stub'); }
}

// ================================================================ AIFF
const aiff = await read(F.aiffFile({ name: 'Aiff Title', auth: 'Aiff Artist', anno: 'aiff note' }));
eq(aiff.formats, ['aiff'], 'aiff formats');
expectFields(aiff, { title: 'Aiff Title', artist: 'Aiff Artist', comment: 'aiff note', duration: 2 }, 'AIFF NAME / AUTH / ANNO and COMM duration');
for (const [rate, frames, want] of [[44100, 44100 * 5, 5], [48000, 48000 * 3, 3], [96000, 96000 * 7, 7], [8000, 4000, 0.5], [22050, 22050 * 10, 10]]) {
  eq((await read(F.aiffFile({ comm: { rate, frames } }))).fields.duration, want, `COMM 80-bit rate ${rate}`);
}
expectFields(await read(F.aiffFile({ name: 'Odd', auth: 'Odds', anno: 'x', aifc: true })), { title: 'Odd', artist: 'Odds', comment: 'x', duration: 2 }, 'AIFC with odd text sizes');
{
  const id3 = F.id3v23Tag({ TIT2: 'Aiff ID3' });
  const r = await read(F.aiffFile({ name: 'Aiff Title', auth: 'Aiff Artist', id3 }));
  noThrown(r, 'aiff id3');
  if (id3Live) expectFields(r, { title: 'Aiff ID3', artist: 'Aiff Artist' }, 'AIFF ID3 chunk wins over NAME');
  else { skip('AIFF ID3 chunk (id3v2 is a stub)'); eq(r.fields.title, 'Aiff Title', 'NAME still read while id3v2 is a stub'); }
}
eq((await read(F.concat('FORM', F.u32be(12), 'AIFX', F.zeros(40)))).formats, [], 'unknown IFF form');
eq((await read(F.concat('RIFF', F.u32le(12), 'AVI ', F.zeros(40)))).formats, [], 'RIFF that is not WAVE');

// ================================================================ hostile
// MP4
{
  const ftyp = F.ftyp(), title = F.udta(F.meta([item('©nam', 1, 'Late')])), moov = F.box('moov', F.mvhd(), title);
  let r = await read(F.concat(ftyp, F.u32be(0), 'free', F.filler(50), moov));
  eq(r.fields.title, undefined, 'size 0 in the middle runs to the end: nothing after it is read');
  noThrown(r, 'size 0 in the middle');
  r = await read(F.concat(ftyp, F.u32be(4), 'abcd', moov));
  hasIssue(r, /bad box size/, 'size < 8'); eq(r.fields.title, undefined, 'size < 8 stops the walk');
  r = await read(F.concat(ftyp, F.u32be(7), 'abcd', moov));
  hasIssue(r, /bad box size/, 'size 7');
  r = await read(F.concat(ftyp, F.u32be(1), 'mdat', F.u64be(2n ** 60n), moov));
  hasIssue(r, /bad box size/, '64-bit size beyond 2^53'); noThrown(r, 'huge 64-bit size');
  r = await read(F.concat(ftyp, F.u32be(1), 'mdat', F.u64be(2n ** 40n), moov));
  hasIssue(r, /past the end/, '64-bit size past the file'); noThrown(r, '2^40 size');
  r = await read(F.concat(ftyp, F.u32be(1), 'mdat', F.u32be(0), F.u32be(8), moov));
  hasIssue(r, /bad box size/, '64-bit size below its own header');
  r = await read(F.concat(ftyp, F.u32be(0xffffffff), 'mdat', moov));
  hasIssue(r, /past the end/, '32-bit size past the file');
  // a child bigger than its parent is clamped, not trusted
  r = await read(F.mp4File({ boxes: [F.box('moov', F.mvhd(), F.box('udta', F.concat(F.u32be(0x7fffffff), 'meta', F.zeros(30))))] }));
  noThrown(r, 'child past its parent');
  // nesting: 100 udta in a chain, the title at the bottom
  let deep = F.udta(F.meta([item('©nam', 1, 'Too Deep')]));
  for (let i = 0; i < 100; i++) deep = F.udta(deep);
  r = await read(F.mp4File({ boxes: [F.box('moov', F.mvhd({ timescale: 1000, duration: 2000 }), deep)] }));
  hasIssue(r, /nested too deep/, 'deep udta chain'); eq(r.fields.title, undefined, 'deep nesting is cut'); eq(r.fields.duration, 2, 'duration survives deep nesting');
  noThrown(r, 'deep udta chain');
  let ok12 = F.udta(F.meta([item('©nam', 1, 'Deep Enough')]));
  for (let i = 0; i < 6; i++) ok12 = F.udta(ok12);
  eq((await read(F.mp4File({ boxes: [F.box('moov', F.mvhd(), ok12)] }))).fields.title, 'Deep Enough', 'moderate nesting is read');
  // wide: thousands of empty udta boxes, then the title (bounded budget)
  const wide = F.mp4File({ boxes: [F.box('moov', F.mvhd(), F.udta(F.concat(Array.from({ length: 6000 }, () => F.box('udta')), F.meta([item('©nam', 1, 'Past The Budget')]))))] });
  const [rw, ms] = await timed(() => read(wide));
  hasIssue(rw, /box limit|bad box size/, 'wide udta'); ok(ms < 1000, `wide udta bounded (${ms.toFixed(0)} ms)`); noThrown(rw, 'wide udta');
  // 1e5 tiny ilst items
  const tiny = F.m4aFile({ items: Array.from({ length: 100_000 }, () => F.box('©nam')) });
  const [rt, tms] = await timed(() => read(tiny));
  noThrown(rt, '1e5 tiny items'); hasIssue(rt, /ilst item limit|box limit/, '1e5 tiny items'); ok(tms < 1500, `1e5 tiny ilst items bounded (${tms.toFixed(0)} ms)`);
  const many = F.m4aFile({ items: Array.from({ length: 100_000 }, (_, i) => item('©cmt', 1, `c${i}`)) });
  const [rm, mms] = await timed(() => read(many));
  eq(rm.fields.comment, 'c0', '1e5 data items: the first one is read'); ok(mms < 1500, `1e5 data items bounded (${mms.toFixed(0)} ms)`);
  // data boxes shorter than their header, odd payloads
  r = await read(F.m4aFile({ items: [F.box('©nam', F.box('data', [0, 0, 0])), F.box('©ART', F.box('data', [0, 0, 0, 1, 0, 0, 0, 0])), item('trkn', 0, [0, 0]), item('tmpo', 21, []), item('covr', 13, [0xff, 0xd8]), item('©alb', 1, 'Survivor')] }));
  eq(r.fields.title, undefined, 'data box shorter than its header'); eq(r.fields.artist, undefined, 'data box with an empty payload');
  eq([r.fields.trackNumber, r.fields.bpm, r.fields.cover, r.fields.album], [undefined, undefined, undefined, 'Survivor'], 'short payloads are skipped, later items still read');
  noThrown(r, 'short data boxes');
  r = await read(F.m4aFile({ items: [F.box('----', F.box('data', F.zeros(12))), F.box('----', F.fullBox('name', 0, 0, 'BPM')), item('©alb', 1, 'Still Here')] }));
  eq(r.fields.album, 'Still Here', 'freeform without mean / name / data');
}
// APE
{
  const t = (o) => F.concat(F.filler(100, 3), F.apeTag(o));
  let r = await read(t({ items: [{ key: 'Title', value: 'Counted' }], count: 0xffffffff }));
  eq(r.fields.title, 'Counted', 'huge item count with a short tag keeps the items it has'); hasIssue(r, /fewer items/, 'huge count');
  const many = F.apeTag({ items: Array.from({ length: 5000 }, (_, i) => ({ key: `K${i}`, value: 'v' })) });
  r = await read(F.concat(F.filler(50), many)); hasIssue(r, /item limit/, '5000 items');
  r = await read(t({ items: [{ key: 'Title', value: 'x' }], size: 100_000 })); hasIssue(r, /past the start/, 'tag size past the file'); eq(r.formats, [], 'tag size past the file: no tag');
  r = await read(t({ items: [{ key: 'Title', value: 'x' }], size: 10 })); hasIssue(r, /below its footer/, 'tag size < 32');
  r = await read(t({ items: [{ key: 'Title', value: 'x' }], version: 3000 })); hasIssue(r, /version/, 'bad version');
  r = await read(t({ items: [{ key: 'Ti\u0001tle', value: 'bad' }, { key: 'Artist', value: 'after' }] })); hasIssue(r, /bad item key/, 'control bytes in a key');
  eq(r.fields.title, undefined, 'a key with control bytes is not accepted'); eq(r.fields.artist, undefined, 'the walk stops at a bad key');
  r = await read(t({ items: [{ key: 'T', value: 'short key' }] })); hasIssue(r, /bad item key/, 'one-character key');
  r = await read(t({ items: [{ key: 'K'.repeat(300), value: 'long key' }] })); hasIssue(r, /bad item key/, '300-character key');
  r = await read(t({ items: [{ key: 'Tiétle', value: 'x' }] })); hasIssue(r, /bad item key/, 'non-ASCII key');
  // an item whose value size runs past the tag
  const good = F.apeTag({ items: [{ key: 'Title', value: 'abc' }] });
  const bent = good.slice(); bent.set(F.u32le(1_000_000), 0);
  r = await read(F.concat(F.filler(50), bent)); hasIssue(r, /runs past the tag/, 'value past the tag'); eq(r.fields.title, undefined, 'value past the tag is dropped');
  r = await read(F.concat(F.filler(50), F.apeTag({ items: [{ key: 'Title', value: 'x' }], header: true, size: 40 }))); noThrown(r, 'header and a wrong size');
  // only a header and nothing else
  r = await read(F.concat(F.filler(100), F.apeTag({ items: [], header: true })));
  eq(r.formats, [], 'an empty APE tag has no fields');
}
// RIFF / AIFF
{
  const wav = (...chunks) => F.concat('RIFF', F.u32le(4 + F.concat(chunks).length), 'WAVE', chunks);
  let r = await read(wav(F.fmtChunk(), F.chunk('data', F.zeros(100), { size: 0x7fffffff }), F.listInfo({ INAM: 'Never' })));
  hasIssue(r, /past the end/, 'data size past the end'); eq(r.fields.title, undefined, 'nothing after an impossible chunk');
  r = await read(wav(F.fmtChunk(), F.chunk('LIST', F.concat('INFO', F.chunk('INAM', 'abc'), F.chunk('IART', 'x'), F.chunk('IPRD', 'y')), { size: 1_000_000 })));
  hasIssue(r, /past the end/, 'LIST size past the end'); noThrown(r, 'LIST past the end');
  r = await read(wav(F.fmtChunk(), F.chunk('LIST', F.concat('INFO', F.chunk('IART', 'kept'), F.concat('INAM', F.u32le(5000), 'abc')))));
  eq(r.fields.artist, 'kept', 'INFO items before a bad one are kept'); hasIssue(r, /INFO item runs past/, 'INFO item past its list');
  // odd sizes everywhere
  r = await read(wav(F.fmtChunk(), F.chunk('JUNK', F.zeros(3)), F.chunk('odd ', F.zeros(1)), F.chunk('LIST', F.concat('INFO', F.chunk('INAM', 'abcde'))), F.chunk('junk', F.zeros(5))));
  eq(r.fields.title, 'abcde', 'odd chunk sizes with pad bytes'); noThrown(r, 'odd sizes');
  // the last chunk without its pad byte
  const unpadded = wav(F.fmtChunk(), F.concat('LIST', F.u32le(4 + 8 + 3), 'INFO', 'INAM', F.u32le(3), 'abc'));
  eq((await read(unpadded)).fields.title, 'abc', 'a final odd chunk without its pad byte');
  // an endless chain of tiny chunks: bounded, the LIST behind them is out of reach
  const endless = wav(F.fmtChunk(), Array.from({ length: 10_000 }, () => F.chunk('JUNK', [])), F.listInfo({ INAM: 'Unreachable' }));
  const [re, ems] = await timed(() => read(endless));
  hasIssue(re, /chunk limit/, 'endless chunk chain'); eq(re.fields.title, undefined, 'chunks past the walk limit are not read'); ok(ems < 1500, `endless WAV chain bounded (${ems.toFixed(0)} ms)`);
  const endlessAiff = F.concat('FORM', F.u32be(0), 'AIFF', Array.from({ length: 10_000 }, () => F.chunk('JUNK', [], { be: true })), F.chunk('NAME', 'Unreachable', { be: true }));
  const [ra, ams] = await timed(() => read(endlessAiff));
  hasIssue(ra, /chunk limit/, 'endless AIFF chain'); ok(ams < 1500, `endless AIFF chain bounded (${ams.toFixed(0)} ms)`);
  // streamed WAV (data size 0xFFFFFFFF, no ds64): runs to the end
  const streamed = F.concat('RIFF', F.u32le(0xffffffff), 'WAVE', F.fmtChunk(), 'data', F.u32le(0xffffffff), F.zeros(176400 * 2));
  eq((await read(streamed)).fields.duration, 2, 'streamed WAV duration');
  // a zero byte rate / absurd COMM
  eq((await read(F.wavFile({ fmt: { byteRate: 0 }, dataBytes: 100 }))).fields.duration, undefined, 'zero byte rate');
  eq((await read(F.aiffFile({ comm: { frames: 0 } }))).fields.duration, undefined, 'zero frames');
  noThrown(await read(F.concat('FORM', F.u32be(100), 'AIFF', 'COMM', F.u32be(18), F.zeros(8), [0x7f, 0xff], F.zeros(8))), 'COMM with a huge exponent');
  noThrown(await read(F.concat('RIFF', F.u32le(100), 'WAVE', 'fmt ', F.u32le(2), [1, 0])), 'a short fmt chunk');
  // a form header alone
  eq((await read(F.concat('RIFF', F.u32le(4), 'WAVE'))).formats, [], 'RIFF header only');
}

// ---------------------------------------------------------------- every truncation prefix of valid files
const sampleFiles = {
  m4a: F.m4aFile({ items: [...allItems, F.freeform('com.apple.iTunes', 'SUBTITLE', 'Free Sub'), item('©lyr', 1, lrcText)], mdatBytes: 80 }),
  m4aLast: F.m4aFile({ items: allItems, mdatBytes: 80, moovAtEnd: true, qt: true }),
  ape: F.apeFile({ items: apeItems, header: true, mpegBytes: 300, id3v1: { title: 'V1', artist: 'V1 Artist' } }),
  wav: F.wavFile({ info, id3: F.id3v23Tag({ TIT2: 'ID3 Title' }), dataBytes: 300 }),
  aiff: F.aiffFile({ name: 'Aiff Title', auth: 'Aiff Artist', anno: 'x', id3: F.id3v23Tag({ TIT2: 'ID3 Title' }), ssndBytes: 300 }),
};
let prefixes = 0;
for (const [name, bytes] of Object.entries(sampleFiles)) {
  for (let n = 0; n <= bytes.length; n++) {
    const r = await read(bytes.subarray(0, n));
    prefixes++;
    if (!r || typeof r.fields !== 'object' || !Array.isArray(r.formats)) assert.fail(`${name} prefix ${n}: no report`);
    if (r.issues.some(isError)) assert.fail(`${name} prefix ${n}: a stage threw (${r.issues.filter(isError)})`);
  }
  checks++;
}
ok(prefixes > 2000, 'truncation prefixes were exercised');

// ---------------------------------------------------------------- seeded byte-flip fuzz (xorshift32; no Math.random)
function prng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; }; }
const direct = {
  m4a: (bytes) => T.readMp4(T.memorySource(bytes), new T.Issues()),
  ape: (bytes) => T.readApe(T.memorySource(bytes), bytes.length, new T.Issues()),
  wav: (bytes) => T.readRiff(T.memorySource(bytes), 0, new T.Issues()),
  aiff: (bytes) => T.readRiff(T.memorySource(bytes), 0, new T.Issues()),
};
const noID3v1 = { ape: F.apeFile({ items: apeItems, header: true, mpegBytes: 300 }) };
let fuzzRuns = 0;
for (const [name, base] of Object.entries({ ...sampleFiles, ...noID3v1, apeNoHeader: F.apeFile({ items: apeItems, mpegBytes: 100 }) })) {
  const rand = prng(0x9e3779b9 ^ name.length * 7919);
  const kind = name.startsWith('m4a') ? 'm4a' : name.startsWith('ape') ? 'ape' : name;
  for (let i = 0; i < 300; i++) {
    const bytes = base.slice();
    const flips = 1 + (rand() % 6);
    for (let k = 0; k < flips; k++) {
      // bias flips towards headers (sizes, counts) where they hurt most
      const at = rand() % 3 === 0 ? rand() % Math.min(bytes.length, 160) : rand() % bytes.length;
      bytes[at] = rand() & 0xff;
    }
    const cut = rand() % 5 === 0 ? bytes.subarray(0, rand() % bytes.length) : bytes;
    const r = await read(cut);
    if (r.issues.some(isError)) assert.fail(`fuzz ${name} #${i}: ${r.issues.filter(isError)}`);
    const d = await direct[kind](cut); // direct call: a throw here would be hidden by the dispatcher's stage guard
    ok(d === null || typeof d === 'object', `fuzz ${name} #${i}`);
    fuzzRuns++;
  }
}

console.log(`track-tags containers: ${checks} checks passed (m4a, ape, wav, aiff, hostile; ${prefixes} truncation prefixes, ${fuzzRuns} fuzz runs)${notes.length ? `; skipped while stubbed: ${notes.join('; ')}` : ''}`);
