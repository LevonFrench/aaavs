// CPU checks for the ID3 readers (src/track-tags/id3v2.ts, id3v1.ts, docs/TRACK-INFO.md): every text frame in v2.2/2.3/2.4 and all
// four encodings, TXXX/COMM/USLT/SYLT/APIC/PIC, unsynchronisation, extended header, footer, the v2.4 plain-size bug, ID3v1, the
// merge order through readTagsFromBytes, and hostile input (truncation at every offset, huge sizes, fake covers, mutation fuzz).
// Tag bytes are synthesised in code (tools/fixtures-track-tags-id3.mjs); no audio file is read.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import * as F from './fixtures-track-tags-id3.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const contents = `export * from './src/track-tags/index.ts'; export * from './src/track-tags/id3v2.ts'; export * from './src/track-tags/id3v1.ts'; export { Issues, TAG_LIMITS } from './src/track-tags/bytes.ts';`;
const bundle = await build({ stdin: { contents, resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' });
const T = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

let checks = 0;
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const ok = (c, m) => { assert.ok(c, m); checks++; };
const parse = (bytes) => { const issues = new T.Issues(); const r = T.parseId3v2(bytes, issues); return { r, f: r?.fields, issues: issues.list }; };
const arr = (b) => Array.from(b);

// ---------------------------------------------------------------- the genre table and ID3v1
eq(T.ID3_GENRES.length, 192, '192 genres');
eq([T.ID3_GENRES[0], T.ID3_GENRES[17], T.ID3_GENRES[79], T.ID3_GENRES[80], T.ID3_GENRES[191]], ['Blues', 'Rock', 'Hard Rock', 'Folk', 'Psybient']);
eq(new Set(T.ID3_GENRES).size, 192, 'genre names are unique');
{
  const v1 = T.parseId3v1(F.id3v1({ title: 'Song', artist: 'Band', album: 'LP', year: 1999, comment: 'hello', genre: 17 }));
  eq(v1, { title: 'Song', artist: 'Band', album: 'LP', year: 1999, comment: 'hello', genre: 'Rock' }, 'ID3v1');
  const v11 = T.parseId3v1(F.id3v1({ title: 'Song', comment: 'c', track: 7, genre: 255 }));
  eq(v11, { title: 'Song', comment: 'c', trackNumber: 7 }, 'ID3v1.1 track, genre 255 = none');
  eq(T.parseId3v1(F.id3v1({ title: 'Padded   ' })).title, 'Padded', 'trailing spaces trimmed');
  eq(T.parseId3v1(F.id3v1({})), null, 'every field empty: null');
  eq(T.parseId3v1(new Uint8Array(128)), null, 'not "TAG"');
  eq(T.parseId3v1(new Uint8Array(50)), null, 'too short');
  const longer = F.concat(new Uint8Array(40).fill(0x41), F.id3v1({ title: 'Tail' }));
  eq(T.parseId3v1(longer).title, 'Tail', 'the last 128 bytes of a longer buffer');
  const caf = F.id3v1({ title: 'x' }); caf[3] = 0xe9; eq(T.parseId3v1(caf).title, 'é', 'Latin-1');
}

// ---------------------------------------------------------------- header size
{
  const h = F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'x')] });
  eq(T.id3v2Size(h.subarray(0, 10)), h.length, 'size = header + body');
  eq(T.id3v2Size(F.id3v2({ version: 4, footer: true, frames: [F.textFrame('TIT2', 'x')] }).subarray(0, 10)), h.length + 0 + 10 + (F.id3v2({ version: 4, frames: [F.textFrame('TIT2', 'x')] }).length - h.length), 'v2.4 footer adds 10');
  const bad = (mut) => { const c = h.slice(0, 10); mut(c); return T.id3v2Size(c); };
  eq([bad((c) => { c[0] = 0x58; }), bad((c) => { c[3] = 5; }), bad((c) => { c[3] = 1; }), bad((c) => { c[4] = 0xff; }), bad((c) => { c[7] = 0x80; })], [0, 0, 0, 0, 0], 'not ID3, version out of range, revision ff, not synchsafe');
  eq(T.id3v2Size(h.subarray(0, 9)), 0, 'short header');
  eq(T.id3v2Size(F.id3v2({ version: 3, footer: true, frames: [] }).subarray(0, 10)), 10, 'the footer flag is v2.4 only');
  eq(T.parseId3v2(new Uint8Array(20), new T.Issues()), null, 'not ID3v2');
}

// ---------------------------------------------------------------- text frames: every version x every encoding
const SAMPLES = [
  [0, 'Café Straße'], [1, 'Café Straße 日本語 😀'], ['1be', 'Café Straße 日本語 😀'], [2, 'Café Straße 日本語 😀'], [3, 'Café Straße 日本語 😀'],
];
const YEAR_ID = { 2: 'TYER', 3: 'TYER', 4: 'TDRC' };
for (const version of [2, 3, 4]) {
  for (const [enc, s] of SAMPLES) {
    const tag = F.id3v2({ version, frames: [
      F.textFrame('TIT2', `T ${s}`, enc), F.textFrame('TPE1', `A ${s}`, enc), F.textFrame('TALB', `L ${s}`, enc), F.textFrame('TPE2', `AA ${s}`, enc),
      F.textFrame('TIT3', `S ${s}`, enc), F.textFrame('TCON', '(17)', enc), F.textFrame('TCOM', `C ${s}`, enc), F.textFrame('TKEY', 'F#m', enc),
      F.textFrame('TBPM', '128.5', enc), F.textFrame('TRCK', '3/12', enc), F.textFrame('TPOS', '1/2', enc), F.textFrame(YEAR_ID[version], '1999-04-01', enc),
      F.textFrame('TLEN', '215500', enc),
    ] });
    const { r, f } = parse(tag);
    const name = `v2.${version} enc ${enc}`;
    eq(r.version, version, `${name}: version`);
    eq(f, { title: `T ${s}`, artist: `A ${s}`, album: `L ${s}`, albumArtist: `AA ${s}`, subtitle: `S ${s}`, genre: 'Rock', composer: `C ${s}`, key: 'F#m', bpm: 128.5, trackNumber: 3, trackTotal: 12, discNumber: 1, year: 1999, duration: 215.5 }, `${name}: all text frames`);
  }
}

// ---------------------------------------------------------------- v2.4 multi-values, genres, years, BOM and NUL clean-up
{
  const f = parse(F.id3v2({ version: 4, frames: [F.textFrame('TPE1', ['A', 'B 日本'], 3), F.textFrame('TIT2', ['T1', 'T2'], 1), F.textFrame('TCON', ['Rock', 'Jazz'], 3), F.textFrame('TRCK', ['4/9', '7'], 3), F.textFrame('TALB', ['Al1', 'Al2'], 0)] })).f;
  eq([f.artist, f.title, f.genre, f.trackNumber, f.trackTotal, f.album], ['A; B 日本', 'T1; T2', 'Rock; Jazz', 4, 9, 'Al1'], 'multi-values join with "; " (numbers and album take the first)');
}
{
  const genre = (text, version = 3) => parse(F.id3v2({ version, frames: [F.textFrame('TCON', text)] })).f.genre;
  eq([genre('(17)'), genre('17'), genre('(17)Rock'), genre('(RX)'), genre('(CR)'), genre('Metal'), genre('(17)(18)'), genre('((literal)'), genre('(999)'), genre('(79)Hard Rock Redux')], ['Rock', 'Rock', 'Rock', 'Remix', 'Cover', 'Metal', 'Rock; Techno', '(literal)', undefined, 'Hard Rock Redux'], 'genre references');
  eq(genre('17', 4), 'Rock', 'v2.4 plain number');
}
{
  const year = (frames, version = 4) => parse(F.id3v2({ version, frames })).f.year;
  eq(year([F.textFrame('TDOR', '1975-01-01'), F.textFrame('TDRC', '2001')]), 2001, 'TDRC beats TDOR whatever the order');
  eq(year([F.textFrame('TDOR', '1975-01-01')]), 1975, 'TDOR fallback');
  eq(year([F.textFrame('TORY', '1980')], 3), 1980, 'TORY fallback');
  eq(year([F.textFrame('TXXX', 'x')]), undefined);
  eq(year([F.txxx('DATE', '1992-05-05')]), 1992, 'TXXX DATE fallback');
  eq(year([F.txxx('originalyear', '1971'), F.textFrame('TYER', '2010')], 3), 2010, 'TYER beats a TXXX year');
  eq(year([F.textFrame('TYER', 'unknown')], 3), undefined, 'a non-year');
  eq(parse(F.id3v2({ version: 3, frames: [F.textFrame('TIT2', '\ufeffBOM title\u0000', 3)] })).f.title, 'BOM title', 'stray BOM and trailing NUL stripped');
  eq(parse(F.id3v2({ version: 3, frames: [F.textFrame('TIT2', ''), F.textFrame('TIT2', 'Second')] })).f.title, 'Second', 'an empty frame does not win');
  eq(parse(F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'First'), F.textFrame('TIT2', 'Second')] })).f.title, 'First', 'first frame wins');
}

// ---------------------------------------------------------------- TXXX
{
  const f = parse(F.id3v2({ version: 3, frames: [
    F.txxx('subtitle', 'Sub', 3), F.txxx('Album Artist', 'AA', 1), F.txxx('INITIALKEY', '8A'), F.txxx('Bpm', '140', 2), F.txxx('TotalTracks', '15'),
    F.txxx('lyrics', 'la la\nla', 3), F.txxx('ORIGINALYEAR', '1988'), F.txxx('NOTHING', 'ignored'),
  ] })).f;
  eq(f, { subtitle: 'Sub', albumArtist: 'AA', key: '8A', bpm: 140, trackTotal: 15, lyrics: 'la la\nla', year: 1988 }, 'TXXX keys');
  const g = parse(F.id3v2({ version: 4, frames: [F.txxx('ALBUMARTIST', 'From TXXX'), F.textFrame('TPE2', 'Real'), F.textFrame('TRCK', '2/8'), F.txxx('TRACKTOTAL', '99'), F.textFrame('TBPM', '100'), F.txxx('BPM', '150'), F.txxx('KEY', 'Dm')] })).f;
  eq([g.albumArtist, g.trackTotal, g.bpm, g.key], ['Real', 8, 100, 'Dm'], 'TXXX only fills gaps');
  eq(parse(F.id3v2({ version: 2, frames: [F.txxx('SUBTITLE', 'v22 sub')] })).f.subtitle, 'v22 sub', 'v2.2 TXX');
  eq(parse(F.id3v2({ version: 3, frames: [F.txxx('UNSYNCEDLYRICS', '[00:01.00]one\n[00:02.00]two')] })).f.syncedLyrics.map((l) => l.text), ['one', 'two'], 'LRC in a TXXX');
}

// ---------------------------------------------------------------- COMM
for (const version of [2, 3, 4]) {
  const c = (frames) => parse(F.id3v2({ version, frames })).f.comment;
  eq(c([F.comm('', 'plain 日本', 3)]), 'plain 日本', `v2.${version} COMM`);
  eq(c([F.comm('other', 'described'), F.comm('', 'empty desc')]), 'empty desc', 'the empty description wins');
  eq(c([F.comm('other', 'described')]), 'described', 'a described comment when nothing else');
  eq(c([F.comm('iTunNORM', ' 00000000 00000000'), F.comm('iTunSMPB', 'x')]), undefined, 'iTunes bookkeeping ignored');
  eq(c([F.comm('', 'utf16 café', 1), F.comm('', 'second')]), 'utf16 café', 'UTF-16 COMM (BOM in the empty description too)');
  eq(c([F.comm('', 'two\nlines', 2)]), 'two\nlines', 'multi-line comment');
}

// ---------------------------------------------------------------- USLT and LRC
for (const [enc] of SAMPLES) {
  const text = enc === 0 ? 'Line one\nCafé' : 'Line one\n日本語\n😀';
  const f = parse(F.id3v2({ version: 3, frames: [F.uslt(text, enc)] })).f;
  eq(f, { lyrics: text }, `plain USLT, encoding ${enc}`);
}
{
  const lrc = '[00:10.00]First line\n[00:14.50]Second line\n[00:20.00]Third';
  const f = parse(F.id3v2({ version: 4, frames: [F.uslt(lrc, 3, 'desc')] })).f;
  eq(f.syncedLyrics.map((l) => [l.start, l.text]), [[10, 'First line'], [14.5, 'Second line'], [20, 'Third']], 'USLT holding LRC gives syncedLyrics');
  eq(f.lyrics, 'First line\nSecond line\nThird', 'and the plain text without stamps');
  eq(parse(F.id3v2({ version: 3, frames: [F.uslt('', 0), F.uslt('second', 0)] })).f.lyrics, 'second', 'first non-empty USLT wins');
  eq(parse(F.id3v2({ version: 2, frames: [F.uslt('v22 lyrics', 1)] })).f.lyrics, 'v22 lyrics', 'v2.2 ULT');
}

// ---------------------------------------------------------------- SYLT
{
  const lines = parse(F.id3v2({ version: 3, frames: [F.sylt([['One\n', 1000], ['Two\n', 2500], ['Three', 4000]], 0)] })).f.syncedLyrics;
  eq(lines.map((l) => [l.start, l.text, l.words]), [[1, 'One', undefined], [2.5, 'Two', undefined], [4, 'Three', undefined]], 'SYLT milliseconds, one line per entry');
  const u = parse(F.id3v2({ version: 4, frames: [F.sylt([['日本語', 500], ['😀', 1500]], 3)] })).f.syncedLyrics;
  eq(u.map((l) => [l.start, l.text]), [[0.5, '日本語'], [1.5, '😀']], 'SYLT UTF-8');
  const w = parse(F.id3v2({ version: 3, frames: [F.sylt([['Hel', 1000], ['lo ', 1300], ['world', 1600], ['\nSe', 3000], ['cond', 3300], [' line', 3600], ['\nThird', 5000]], 0)] })).f.syncedLyrics;
  eq(w.length, 3, 'word-grouped SYLT makes lines');
  eq(w.map((l) => l.text), ['Hello world', 'Second line', 'Third']);
  eq(w[0].words, [{ w: 'Hel', start: 1, end: 1.3 }, { w: 'lo', start: 1.3, end: 1.6 }, { w: 'world', start: 1.6, end: 3 }], 'words end at the next piece');
  eq(w[1].words.map((x) => x.w), ['Se', 'cond', 'line'], 'a leading newline starts a line');
  eq([w[0].start, w[1].start, w[2].start], [1, 3, 5]);
  const t = parse(F.id3v2({ version: 3, frames: [F.sylt([['Hel', 1000], ['lo\n', 1300], ['Wor', 2000], ['ld\n', 2300]], 3)] })).f.syncedLyrics;
  eq(t.map((l) => l.text), ['Hello', 'World'], 'trailing newlines end a line too');
  eq(parse(F.id3v2({ version: 3, frames: [F.sylt([['x', 1]], 0, { format: 1 })] })).f.syncedLyrics, undefined, 'MPEG-frame timestamps skipped');
  eq(parse(F.id3v2({ version: 3, frames: [F.sylt([['[00:01.00]a', 1]], 0, { format: 1 })] })).issues.some((m) => /SYLT/.test(m)), true, 'with an issue');
  const both = parse(F.id3v2({ version: 4, frames: [F.uslt('[00:01.00]from lrc\n[00:02.00]second', 3), F.sylt([['from sylt\n', 7000], ['two', 9000]], 3)] })).f;
  eq(both.syncedLyrics.map((l) => l.text), ['from sylt', 'two'], 'SYLT wins over LRC in USLT');
  eq(both.lyrics, 'from lrc\nsecond', 'USLT text stays');
  eq(parse(F.id3v2({ version: 2, frames: [F.sylt([['v22', 1000]], 0)] })).f.syncedLyrics.length, 1, 'v2.2 SLT');
  eq(parse(F.id3v2({ version: 3, frames: [F.sylt([['a', 1000], ['b', 2000]], 1)] })).f.syncedLyrics.length, 2, 'UTF-16 SYLT');
}

// ---------------------------------------------------------------- APIC / PIC
{
  const front = F.png(40, 5), other = F.jpeg(40, 9);
  for (const version of [2, 3, 4]) {
    const f = parse(F.id3v2({ version, frames: [F.apic({ mime: 'image/jpeg', type: 0, data: other }), F.apic({ mime: 'image/png', type: 3, description: 'Front 日本', data: front, enc: 1 })] })).f;
    eq([f.cover.mime, arr(f.cover.bytes)], ['image/png', arr(front)], `v2.${version}: the front cover wins over an earlier picture`);
    const g = parse(F.id3v2({ version, frames: [F.apic({ mime: 'image/jpeg', type: 4, data: other }), F.apic({ mime: 'image/png', type: 0, data: front })] })).f;
    eq([g.cover.mime, arr(g.cover.bytes)], ['image/jpeg', arr(other)], `v2.${version}: no front cover: the first picture`);
  }
  eq(parse(F.id3v2({ version: 2, frames: [F.pic22({ format: 'PNG', data: front, enc: 0 })] })).f.cover.mime, 'image/png', 'PIC "PNG"');
  eq(parse(F.id3v2({ version: 2, frames: [F.pic22({ format: 'JPG', data: other, description: 'x', enc: 2 })] })).f.cover.mime, 'image/jpeg', 'PIC "JPG" with a UTF-16BE description');
  eq(parse(F.id3v2({ version: 3, frames: [F.apic({ mime: 'image/png', data: other })] })).f.cover.mime, 'image/jpeg', 'the mime comes from the magic bytes');
  eq(parse(F.id3v2({ version: 3, frames: [F.apic({ mime: '', data: other })] })).f.cover.mime, 'image/jpeg', 'an empty mime');
  eq(parse(F.id3v2({ version: 3, frames: [F.apic({ mime: '-->', data: new TextEncoder().encode('http://example.invalid/a.jpg') })] })).f.cover, undefined, 'a linked picture has no bytes');
  eq(arr(parse(F.id3v2({ version: 3, frames: [F.apic({ data: other, description: 'é', enc: 0 })] })).f.cover.bytes), arr(other), 'Latin-1 description');
  eq(arr(parse(F.id3v2({ version: 4, frames: [F.apic({ data: other, description: '日本語', enc: 3 })] })).f.cover.bytes), arr(other), 'UTF-8 description');
  const whole = F.id3v2({ version: 3, frames: [F.apic({ data: other })] });
  const { f } = parse(whole);
  ok(f.cover.bytes.buffer === whole.buffer || f.cover.bytes.length === other.length, 'cover is a view of the tag (copied later by sanitizeFields)');
}

// ---------------------------------------------------------------- unsynchronisation, data length, extended header, footer, padding
{
  const cover = F.concat(F.jpeg(24, 3), Uint8Array.of(0xff, 0x00, 0xff, 0xff, 0xe1, 0xff));
  const frames = (c) => [F.textFrame('TIT2', 'Unsynced é', 0), F.apic({ data: c, type: 3 }), F.textFrame('TPE1', 'After', 3)];
  for (const version of [2, 3]) {
    const tag = F.id3v2({ version, unsync: true, frames: frames(cover) });
    ok(tag.some((b, i) => b === 0xff && tag[i + 1] === 0 && i > 10), `v2.${version}: the writer really unsynchronised`);
    const { f } = parse(tag);
    eq([f.title, f.artist, arr(f.cover.bytes)], ['Unsynced é', 'After', arr(cover)], `v2.${version} tag-level unsync`);
  }
  const f4 = parse(F.id3v2({ version: 4, frames: [F.textFrame('TIT2', 'T'), F.apic({ data: cover }, { unsync: true }), F.textFrame('TPE1', 'After')] })).f;
  eq([f4.title, f4.artist, arr(f4.cover.bytes)], ['T', 'After', arr(cover)], 'v2.4 per-frame unsync');
  const dli = parse(F.id3v2({ version: 4, frames: [F.textFrame('TIT2', 'DLI title', 3, { dli: true }), F.apic({ data: cover }, { dli: true, unsync: true }), F.textFrame('TPE1', 'Grouped', 3, { group: true })] })).f;
  eq([dli.title, dli.artist, arr(dli.cover.bytes)], ['DLI title', 'Grouped', arr(cover)], 'v2.4 data length indicator (with unsync) and grouping byte');
  const t4 = parse(F.id3v2({ version: 4, unsync: true, frames: frames(cover) })).f;
  eq([t4.title, arr(t4.cover.bytes)], ['Unsynced é', arr(cover)], 'v2.4 tag-level unsync flag');
  eq(parse(F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'Grouped v3', 0, { group: true }), F.textFrame('TPE1', 'x')] })).f.title, 'Grouped v3', 'v2.3 grouping byte');
  for (const version of [3, 4]) {
    const g = parse(F.id3v2({ version, extended: true, frames: [F.textFrame('TIT2', 'After ext')] })).f;
    eq(g, { title: 'After ext' }, `v2.${version} extended header skipped`);
    const p = parse(F.id3v2({ version, padding: 200, frames: [F.textFrame('TIT2', 'Padded'), F.textFrame('TPE1', 'Artist')] }));
    eq(p.f, { title: 'Padded', artist: 'Artist' }, `v2.${version} padding ends the walk`);
    eq(p.issues, [], 'padding is not an issue');
  }
  const foot = F.id3v2({ version: 4, footer: true, frames: [F.textFrame('TIT2', 'Footer')] });
  eq(parse(foot).f, { title: 'Footer' }, 'v2.4 footer is not parsed as frames');
  eq(parse(foot).issues, []);
  eq(T.id3v2Size(foot.subarray(0, 10)), foot.length, 'footer counted in the size');
  eq(parse(F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'Packed', 0, { compressed: true }), F.textFrame('TPE1', 'Next')] })).f, { artist: 'Next' }, 'compressed v2.3 frame skipped');
  eq(parse(F.id3v2({ version: 4, frames: [F.textFrame('TIT2', 'Secret', 0, { encrypted: true }), F.textFrame('TPE1', 'Next')] })).issues.length, 1, 'encrypted frame skipped with an issue');
}

// ---------------------------------------------------------------- v2.4 plain sizes (the iTunes bug)
{
  const frames = [F.textFrame('TIT2', 'x'.repeat(200), 3), F.textFrame('TPE1', 'Artist after a long frame', 3), F.apic({ data: F.jpeg(300) }), F.textFrame('TALB', 'Album', 3)];
  const f = parse(F.id3v2({ version: 4, plainSizeV24: true, frames })).f;
  eq([f.title.length, f.artist, f.album, f.cover.bytes.length], [200, 'Artist after a long frame', 'Album', 300], 'plain sizes in a v2.4 tag are tolerated');
  const g = parse(F.id3v2({ version: 4, plainSizeV24: true, frames: [F.textFrame('TIT2', 'short'), F.textFrame('TPE1', 'Also short')] })).f;
  eq(g, { title: 'short', artist: 'Also short' }, 'small plain sizes equal synchsafe ones');
  const h = parse(F.id3v2({ version: 4, frames })).f;
  eq([h.artist, h.album], ['Artist after a long frame', 'Album'], 'proper synchsafe sizes still work');
}

// ---------------------------------------------------------------- merge through readTagsFromBytes
{
  const tag = F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'From v2'), F.textFrame('TALB', 'Album v2'), F.apic({ data: F.png(32) })] });
  const file = F.fakeMp3({ tag, v1: F.id3v1({ title: 'From v1', artist: 'Artist v1', album: 'Album v1', year: 1984, track: 5, genre: 17, comment: 'v1 note' }) });
  const r = await T.readTagsFromBytes(file);
  eq(r.formats, ['id3v2.3', 'id3v1'], 'formats');
  eq([r.fields.title, r.fields.album, r.fields.artist, r.fields.year, r.fields.trackNumber, r.fields.genre, r.fields.comment], ['From v2', 'Album v2', 'Artist v1', 1984, 5, 'Rock', 'v1 note'], 'ID3v2 wins per field, ID3v1 fills the gaps');
  eq(r.fields.cover.mime, 'image/png', 'cover through the merge');
  eq(r.fields.cover.bytes.buffer.byteLength, 32, 'and copied out of the file buffer');
  const only2 = await T.readTagsFromBytes(F.fakeMp3({ tag: F.id3v2({ version: 4, frames: [F.textFrame('TIT2', 'Only', 3)] }) }));
  eq([only2.formats, only2.fields], [['id3v2.4'], { title: 'Only' }]);
  const only1 = await T.readTagsFromBytes(F.fakeMp3({ v1: F.id3v1({ title: 'Old' }) }));
  eq([only1.formats, only1.fields], [['id3v1'], { title: 'Old' }]);
  const none = await T.readTagsFromBytes(F.fakeMp3({}));
  eq([none.formats, none.fields], [[], {}], 'no tags');
  const two = await T.readTagsFromBytes(F.concat(F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'First')] }), F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'Second'), F.textFrame('TPE1', 'Only second')] }), F.fakeMp3({})));
  eq([two.formats, two.fields.title, two.fields.artist], [['id3v2.3'], 'First', undefined], 'a second leading tag is skipped, not merged');
  const rich = await T.readTagsFromBytes(F.fakeMp3({ tag: F.id3v2({ version: 3, frames: [F.textFrame('TIT2', '  Spaced title  \u0000', 0), F.textFrame('TYER', '2003'), F.textFrame('TRCK', '9')] }) }));
  eq([rich.fields.title, rich.fields.year, rich.fields.trackNumber], ['Spaced title', 2003, 9], 'sanitised by track-info');
}

// ---------------------------------------------------------------- hostile input
{
  const base = F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'Title'), F.textFrame('TPE1', 'Artist')] });
  // a frame size running past the tag end: dropped with an issue, earlier frames kept
  const big = base.slice(); big.set([0x7f, 0xff, 0xff, 0xff], 10 + 10 + 6 + 4); // second frame's size field
  const a = parse(big);
  eq(a.f, { title: 'Title' }, 'frame size past the end: the rest is dropped');
  ok(a.issues.length > 0, 'with an issue');
  // huge declared tag size, tiny buffer
  const huge = F.concat(Uint8Array.of(0x49, 0x44, 0x33, 3, 0, 0, 0x7f, 0x7f, 0x7f, 0x7f), Uint8Array.of(0x54, 0x49, 0x54, 0x32, 0, 0, 0, 3, 0, 0, 0, 0x41, 0x42));
  eq(T.id3v2Size(huge), 10 + 0x0fffffff, 'huge synchsafe size');
  eq(parse(huge).f, { title: 'AB' }, 'huge size, short buffer: frames before the cut survive');
  const r = await T.readTagsFromBytes(huge);
  ok(r.formats.length <= 1 && Array.isArray(r.issues), 'readTagsFromBytes resolves');
  eq(parse(F.id3v2({ version: 3, frames: [F.frame('TIT2', new Uint8Array(0)), F.textFrame('TPE1', 'After zero size')] })).f, { artist: 'After zero size' }, 'zero-size frames skipped');
  const badId = F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'Good'), F.frame('tpe1', Uint8Array.of(0, 0x41)), F.textFrame('TALB', 'Lost')] });
  const bi = parse(badId);
  eq(bi.f, { title: 'Good' }, 'invalid frame id stops the walk');
  ok(bi.issues.length > 0);
  eq(parse(F.id3v2({ version: 3, frames: [F.frame('TIT2', Uint8Array.of(9, 0x41, 0x42)), F.textFrame('TPE1', 'Next')] })).f, { artist: 'Next' }, 'encoding byte 9');
  eq(parse(F.id3v2({ version: 3, frames: [F.frame('TIT2', Uint8Array.of(1, 0xff, 0xfe, 0x41))] })).f.title !== null, true, 'odd UTF-16 length');
  eq(parse(F.id3v2({ version: 2, frames: [] })).f, {}, 'an empty tag is a tag with no fields');
  eq(parse(Uint8Array.of(0x49, 0x44, 0x33, 3, 0)), { r: null, f: undefined, issues: [] }, 'truncated header');
  const v22c = F.id3v2({ version: 2, frames: [F.textFrame('TIT2', 'x')] }); v22c[5] = 0x40;
  eq(parse(v22c).f, {}, 'compressed v2.2 tag skipped');
  const ext = F.id3v2({ version: 3, extended: true, frames: [F.textFrame('TIT2', 'x')] }); ext.set([0x7f, 0x7f, 0x7f, 0x7f], 10);
  eq(parse(ext).f, {}, 'a hostile extended header size');
}
{
  // a fake 5 MiB picture is skipped, a smaller second picture still counts
  const huge = F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'Has big cover'), F.apic({ data: F.jpeg(5 * 1024 * 1024), type: 3 })] });
  const a = parse(huge);
  eq([a.f.title, a.f.cover], ['Has big cover', undefined], 'a cover over the limit is skipped');
  ok(a.issues.some((m) => /cover/.test(m)), 'with an issue');
  const b = parse(F.id3v2({ version: 4, frames: [F.apic({ data: F.jpeg(5 * 1024 * 1024), type: 3 }), F.apic({ data: F.png(64), type: 0 })] }));
  eq(b.f.cover.mime, 'image/png', 'the next picture is used instead');
  const r = await T.readTagsFromBytes(F.fakeMp3({ tag: huge }));
  eq([r.formats, r.fields.title, r.fields.cover], [['id3v2.3'], 'Has big cover', undefined], 'through readTagsFromBytes');
}
{
  // 100000 tiny frames: bounded by TAG_LIMITS.items, fast
  const many = F.id3v2({ version: 3, frames: [...Array.from({ length: 100000 }, () => F.frame('XFIL', Uint8Array.of(0))), F.textFrame('TIT2', 'Far too late')] });
  const t0 = performance.now();
  const r = parse(many);
  const ms = performance.now() - t0;
  eq(r.f, {}, 'frames past TAG_LIMITS.items are never read');
  ok(ms < 1500, `100000 frames take ${ms.toFixed(0)} ms`);
  const early = F.id3v2({ version: 3, frames: [F.textFrame('TIT2', 'Early'), ...Array.from({ length: 5000 }, () => F.frame('XFIL', Uint8Array.of(0)))] });
  eq(parse(early).f, { title: 'Early' });
  const t1 = performance.now();
  await T.readTagsFromBytes(F.fakeMp3({ tag: many }));
  ok(performance.now() - t1 < 3000, 'readTagsFromBytes of the same');
  eq(T.TAG_LIMITS.items, 1024);
}

// ---------------------------------------------------------------- truncation at every offset
{
  const mk = (version) => F.id3v2({ version, frames: [
    F.textFrame('TIT2', 'Tïtle 日本', version === 4 ? 3 : 1), F.textFrame('TPE1', ['A', 'B'], 3), F.textFrame('TCON', '(17)Rock'), F.textFrame('TRCK', '2/9'), F.comm('', 'note'),
    F.txxx('SUBTITLE', 'sub'), F.uslt('[00:01.00]x\n[00:02.00]y', 3), F.sylt([['a\n', 1000], ['b', 2000]], 3), F.apic({ data: F.jpeg(48), description: 'd' }),
  ] });
  let n = 0;
  for (const version of [2, 3, 4]) {
    const tag = F.fakeMp3({ tag: mk(version), v1: F.id3v1({ title: 'v1' }) });
    for (let len = 0; len <= tag.length; len++) {
      const cut = tag.subarray(0, len);
      assert.doesNotThrow(() => parse(cut), `parse of a ${len}-byte prefix of v2.${version}`);
      const r = await T.readTagsFromBytes(cut);
      assert.ok(r && Array.isArray(r.formats) && typeof r.fields === 'object', 'resolves');
      n++;
    }
  }
  ok(n > 600, `${n} prefixes`);
  // a prefix of the tag area only (the file ends inside the tag)
  const whole = mk(3);
  const r = await T.readTagsFromBytes(whole.subarray(0, whole.length - 20));
  ok(r.issues.some((m) => /truncated|past/.test(m)) || r.fields.title !== undefined, 'a truncated tag still yields what fits');
}

// ---------------------------------------------------------------- random-mutation fuzz (xorshift32, fixed seed)
{
  let s = 0x2545f491;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
  const bases = [2, 3, 4].map((version) => F.fakeMp3({ tag: F.id3v2({ version, frames: [
    F.textFrame('TIT2', 'Fuzz 日本', 3), F.textFrame('TPE1', ['A', 'B'], 3), F.textFrame('TCON', '(17)'), F.textFrame('TRCK', '2/9'), F.comm('', 'c'), F.txxx('BPM', '120'),
    F.uslt('[00:01.00]x', 3), F.sylt([['a\n', 1000], ['b', 2000]], 3), F.apic({ data: F.png(64) }),
  ] }), v1: F.id3v1({ title: 'v1' }) }));
  for (let i = 0; i < 300; i++) {
    const b = bases[i % 3].slice();
    for (let k = 1 + (rnd() % 8); k > 0; k--) b[rnd() % Math.min(b.length, 400)] = rnd() & 255;
    assert.doesNotThrow(() => parse(b), `fuzz ${i}`);
    const r = await T.readTagsFromBytes(b);
    assert.ok(r && typeof r.fields === 'object', `fuzz ${i} resolves`);
  }
  checks++;
}

console.log(`track-tags ID3 checks passed (${checks})`);
