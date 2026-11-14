// CPU checks for the track-metadata contract (src/track-info.ts, docs/TRACK-INFO.md): text cleanup and limits, the file-name
// fallback, number parsing, cover sniffing, timed-line normalisation, the field-by-field merge and its sources, episode-number
// determinism, the show params, describeTrack's privacy and the native bridge message. Pure functions only: no audio, no browser.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const bundle = await build({ stdin: { contents: `export * from './src/track-info.ts';`, resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' });
const T = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

let checks = 0;
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const ok = (c, m) => { assert.ok(c, m); checks++; };

// ---------------------------------------------------------------- text cleanup
eq(T.cleanText('  a\u0000b\tc\u200bd\u202ee\ufeff  '), 'a b c d e', 'controls, zero-width and bidi overrides become spaces');
eq(T.cleanText('👨\u200d👩\u200d👧 fam'), '👨\u200d👩\u200d👧 fam', 'ZWJ sequences survive');
eq(T.cleanText('e\u0301'), 'é', 'NFC');
eq(T.cleanText(42), '', 'non-strings are empty');
eq(Array.from(T.cleanText('😀'.repeat(300))).length, T.TRACK_LIMITS.text, 'cap counts code points');
ok(!/[\ud800-\udbff]$/.test(T.cleanText('a' + '😀'.repeat(300), 10)), 'cap never splits a surrogate pair');
eq(T.cleanText('x'.repeat(10_000_000)).length, T.TRACK_LIMITS.text, 'huge input is bounded');
eq(T.cleanLines('one\r\ntwo\r\r\n\n\n\nthree'), 'one\ntwo\n\nthree', 'line endings and blank runs');
ok(T.cleanLines('😀'.repeat(70000)).length <= T.TRACK_LIMITS.lyrics * 2 && !/[\ud800-\udbff]$/.test(T.cleanLines('😀\n'.repeat(70000))), 'lyrics cap');
eq(T.cleanTitle('Song (Official Music Video) [HD]', { noise: true }), 'Song', 'noise stripped');
eq(T.cleanTitle('Song (Official Music Video)'), 'Song (Official Music Video)', 'noise kept unless asked');
eq(T.cleanTitle('(Official Video)', { noise: true }), '(Official Video)', 'never stripped to nothing');
eq(T.cleanTitle('Live (2019 Remastered)', { noise: true }), 'Live', 'remaster noise');
eq(T.smartQuotes(`don't "stop" 'til...`), 'don’t “stop” ’til…', 'smart quotes');

// ---------------------------------------------------------------- file name fallback
const fn = (name, want, m) => eq(T.parseFilename(name), want, m ?? name);
fn('Artist - Title.mp3', { artist: 'Artist', title: 'Title' });
fn('01 Title.flac', { trackNumber: 1, title: 'Title' });
fn('01. Title.flac', { trackNumber: 1, title: 'Title' });
fn('01 - Title.flac', { trackNumber: 1, title: 'Title' });
fn('(03) Title.ogg', { trackNumber: 3, title: 'Title' });
fn('[12] Title.ogg', { trackNumber: 12, title: 'Title' });
fn('01. Artist - Title.m4a', { trackNumber: 1, artist: 'Artist', title: 'Title' });
fn('01 - Artist - Title.m4a', { trackNumber: 1, artist: 'Artist', title: 'Title' });
fn('01 Artist - Title.m4a', { trackNumber: 1, artist: 'Artist', title: 'Title' }, 'zero-padded number before Artist - Title');
fn('Artist - 07 - Title.wav', { artist: 'Artist', trackNumber: 7, title: 'Title' });
fn('Artist - Title - Remix.mp3', { artist: 'Artist', title: 'Title - Remix' });
fn('Title.mp3', { title: 'Title' });
fn('1999.mp3', { title: '1999' }, 'a year-like number is the title');
fn('1999 - Prince.mp3', { artist: '1999', title: 'Prince' }, 'four digits are never a track number');
fn('50 Cent - In Da Club.mp3', { artist: '50 Cent', title: 'In Da Club' }, 'a bare number before Artist - Title is the artist');
fn('3 Doors Down - Kryptonite.mp3', { artist: '3 Doors Down', title: 'Kryptonite' });
fn('1.5 Remix.mp3', { title: '1.5 Remix' }, 'a decimal is not a track number');
fn('2Pac - Changes.mp3', { artist: '2Pac', title: 'Changes' });
fn('01_artist_-_title.mp3', { trackNumber: 1, artist: 'artist', title: 'title' }, 'underscores read as spaces');
fn('Track #1.mp3', { title: 'Track #1' }, 'a hash is part of a file name');
fn('100% Pure.flac', { title: '100% Pure' });
fn('C:\\Music\\Album\\04 Song.mp3', { trackNumber: 4, title: 'Song' }, 'directories are dropped');
fn('/home/u/Music/04 Song.mp3', { trackNumber: 4, title: 'Song' });
fn('file:///C:/Music/My%20Song.mp3?x=1#t', { title: 'My Song' }, 'a URL is decoded and loses its query');
fn('00 Intro.mp3', { title: 'Intro' }, 'track number 0 is dropped (title kept)');
fn('.mp3', {}, 'nothing left');
fn('Song.unknownext', { title: 'Song.unknownext' }, 'unknown extensions stay');
eq(T.basenameOf('a/b\\c.mp3'), 'c.mp3');

// ---------------------------------------------------------------- numbers
eq([T.parseYear('2019'), T.parseYear('2019-04-01'), T.parseYear('04/01/2019'), T.parseYear(1987), T.parseYear('20190401'), T.parseYear(99), T.parseYear('soon')], [2019, 2019, 2019, 1987, undefined, undefined, undefined]);
eq([T.parseOrdinal('3'), T.parseOrdinal('3/12'), T.parseOrdinal('03 of 12'), T.parseOrdinal(5), T.parseOrdinal('0'), T.parseOrdinal('12345'), T.parseOrdinal('x')], [[3, undefined], [3, 12], [3, 12], [5, undefined], [undefined, undefined], [undefined, undefined], [undefined, undefined]]);
eq([T.parseBpm('128'), T.parseBpm('128.00 BPM'), T.parseBpm('99,5'), T.parseBpm(10), T.parseBpm('fast')], [128, 128, 99.5, undefined, undefined]);

// ---------------------------------------------------------------- covers
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
eq([T.sniffImage(png), T.sniffImage(jpg), T.sniffImage(new Uint8Array([1, 2, 3]))], ['image/png', 'image/jpeg', null]);
{
  const file = new Uint8Array(4096); file.set(jpg, 100);
  const f = T.sanitizeFields({ cover: { mime: 'image/png', bytes: file.subarray(100, 100 + jpg.length) } });
  eq(f.cover.mime, 'image/jpeg', 'mime from magic bytes, not the declaration');
  eq(f.cover.bytes.buffer.byteLength, jpg.length, 'a cover never carries its whole source buffer');
  eq(T.sanitizeFields({ cover: { mime: 'image/png', bytes: new Uint8Array(T.TRACK_LIMITS.coverBytes + 1).fill(0xff) } }).cover, undefined, 'oversized cover dropped');
  eq(T.sanitizeFields({ cover: { mime: 'image/png', bytes: new Uint8Array(64) } }).cover, undefined, 'non-image cover dropped');
}

// ---------------------------------------------------------------- timed lines
{
  const lines = T.normalizeTimedLines([{ start: 10, text: 'b' }, { start: 2, text: 'a', words: [{ w: 'a', start: 2.5, end: 3 }, { w: '', start: 2, end: 2.2 }, { w: 'x', start: 5, end: 4 }] }, { start: 12, text: '' }, { start: -1, text: 'neg' }, { start: NaN, text: 'nan' }, { start: 20, text: 'last' }, 'junk', null]);
  eq(lines, [{ start: 2, end: 10, text: 'a', words: [{ w: 'a', start: 2.5, end: 3 }] }, { start: 10, end: 12, text: 'b' }, { start: 20, end: 24, text: 'last' }], 'sorted, closed, gaps, junk dropped');
  eq(T.normalizeTimedLines([{ start: 0, text: 'a' }, { start: 100, text: 'b' }])[0].end, 30, 'a line lasts at most 30 s');
  eq(T.normalizeTimedLines([]), null);
  eq(T.normalizeTimedLines('nope'), null);
  const many = Array.from({ length: 10000 }, (_, i) => ({ start: i, text: `l${i}` }));
  eq(T.normalizeTimedLines(many).length, T.TRACK_LIMITS.lines, 'line count bounded');
}

// ---------------------------------------------------------------- sanitize and merge
eq(T.sanitizeFields({ title: '  T  ', year: '1999-01-01', trackNumber: '3/9', bpm: '500', duration: -1, evil: 'x', __proto__: { title: 'p' } }), { title: 'T', year: 1999, trackNumber: 3 }, 'sanitize');
eq(T.sanitizeFields(null), {});
{
  const t = T.buildTrackInfo({ tags: { title: 'Tagged', album: 'LP' }, host: { title: 'Host', artist: 'Host Artist', year: 2001 }, basename: '05 Name Artist - Name Title.mp3' }, 3);
  eq([t.title, t.artist, t.album, t.year, t.trackNumber, t.revision], ['Tagged', 'Host Artist', 'LP', 2001, 5, 3]);
  eq([t.sources.title, t.sources.artist, t.sources.album, t.sources.year, t.sources.trackNumber, t.sources.cover], ['tags', 'host', 'tags', 'host', 'filename', 'unknown']);
  const u = T.buildTrackInfo({ tags: { title: 'Tagged' }, basename: 'Guess Artist - Guess Title.mp3' }, 1);
  eq([u.title, u.artist, u.sources.artist], ['Tagged', null, 'unknown'], 'a file-name artist is never paired with a tagged title');
  const f = T.buildTrackInfo({ basename: 'Some Band - Song (Official Video).mp3' }, 1);
  eq([f.title, f.artist, f.sources.title], ['Song', 'Some Band', 'filename'], 'file-name fallback with noise stripped');
  const n = T.buildTrackInfo({ tags: { title: 'Song (Official Video)' } }, 1);
  eq(n.title, 'Song (Official Video)', 'tagged titles keep their words by default');
  eq(T.buildTrackInfo({ tags: { title: 'Song (Official Video)' }, noise: true }, 1).title, 'Song', 'noise: true strips every source');
  eq(T.buildTrackInfo({ tags: { trackNumber: 9, trackTotal: 4 } }, 1).trackTotal, null, 'a total below the number is dropped');
  eq(T.buildTrackInfo({}, -5).revision, 0);
  const z = T.unknownTrack(7);
  ok(Object.entries(z).every(([k, v]) => k === 'revision' || k === 'sources' || v === null) && Object.values(z.sources).every((s) => s === 'unknown'), 'unknownTrack');
  eq([T.isKnownTrack(z), T.isKnownTrack(t), T.isKnownTrack(null)], [false, true, false]);
}

// ---------------------------------------------------------------- episode number: deterministic, 1..99
{
  const ep = (sources) => T.episodeNumber(T.buildTrackInfo(sources, 1));
  eq([ep({ tags: { trackNumber: 7 } }), ep({ tags: { trackNumber: 99 } }), ep({ tags: { trackNumber: 100 } }), ep({ tags: { trackNumber: 101 } })], [7, 99, 1, 2]);
  eq(T.episodeNumber(null), 1); eq(T.episodeNumber(T.unknownTrack()), 1);
  const a = ep({ tags: { artist: 'Artist', title: 'Title' } });
  eq(a, ep({ host: { artist: 'ARTIST', title: 'title' } }), 'case-insensitive identity');
  eq(a, (T.hashText('artist\u0000title') % 99) + 1, 'the documented hash');
  eq(T.hashText(''), 0x811c9dc5, 'FNV-1a offset basis'); eq(T.hashText('a'), 0xe40c292c, 'FNV-1a of "a"');
  eq(ep({ basename: 'zzz.mp3' }), ep({ basename: 'ZZZ.mp3' }), 'file-name identity is case-insensitive');
  eq(ep({ basename: 'zzz.mp3' }), (T.hashText('\u0000zzz') % 99) + 1, 'file-name title hashes like a tagged one');
  const seen = new Set();
  for (let i = 0; i < 2000; i++) { const e = ep({ tags: { artist: `a${i}`, title: `t${i}` } }); ok(Number.isInteger(e) && e >= 1 && e <= 99, 'range'); seen.add(e); }
  ok(seen.size > 90, 'episodes spread over the range');
  eq(T.episodeLabel(T.buildTrackInfo({ tags: { trackNumber: 3 } }, 1)), '03');
}

// ---------------------------------------------------------------- show params, describe, tempo hint
{
  const t = T.buildTrackInfo({ tags: { title: 'T', artist: 'A', album: 'L', year: 1999, trackNumber: 4, trackTotal: 12, subtitle: 'S', lyrics: 'secret words', cover: { mime: 'image/jpeg', bytes: jpg } } }, 2);
  eq(T.trackShowParams(t), { episode: '04', title: 'T', artist: 'A', album: 'L', subtitle: 'S', year: '1999', trackNumber: '4', trackTotal: '12' });
  eq(T.trackShowParams(null), { episode: '01' }, 'nothing known: only the episode');
  const d = T.describeTrack(t);
  ok(d.includes('A - T') && !d.includes('secret') && d.includes('cover image/jpeg'), 'describeTrack never prints lyrics');
  ok(T.describeTrack(T.buildTrackInfo({ tags: { title: 'x'.repeat(200) } }, 1)).length < 140, 'describeTrack is bounded');
  eq([T.tempoHint(T.buildTrackInfo({ tags: { bpm: 128 } }, 1), 0.2), T.tempoHint(T.buildTrackInfo({ tags: { bpm: 128 } }, 1), 0.9), T.tempoHint(t, null)], [128, null, null]);
}

// ---------------------------------------------------------------- native bridge
{
  const dataUrl = `data:image/jpeg;base64,${Buffer.from(jpg).toString('base64')}`;
  const b = T.parseBridgeTrack({ type: 'track', id: 'f'.repeat(64), title: 'T', artist: 'A', album: 'L', year: '2004', track: '2/10', genre: 'G', duration: 245.5, 'path-basename': 'C:\\fixture\\Music\\02 T.mp3', cover: dataUrl });
  eq([b.host.title, b.host.year, b.host.trackNumber, b.host.trackTotal, b.host.duration, b.host.cover.mime, b.basename], ['T', 2004, 2, 10, 245.5, 'image/jpeg', '02 T.mp3']);
  const s = T.parseBridgeTrack({ type: 'track', id: 'x' });
  eq(s, { host: {}, basename: null }, 'the legacy id-only message has no fields');
  const bad = T.parseBridgeTrack({ title: 7, year: 'never', bpm: 'fast', cover: 'https://example.com/x.jpg', track: {}, duration: '12' });
  eq(T.sanitizeFields(bad.host), {}, 'wrong types are ignored');
  eq(T.decodeDataUrl(`data:image/png;base64,${'A'.repeat(T.TRACK_LIMITS.coverUrl)}`), null, 'oversized data URL refused before decoding');
  eq(T.decodeDataUrl('data:text/html;base64,PGI+'), null, 'non-image data URL refused');
  eq(T.decodeDataUrl('data:image/png;base64,!!!'), null, 'bad base64 refused');
  const merged = T.buildTrackInfo({ host: b.host, basename: b.basename }, 4);
  eq([merged.title, merged.sources.title, merged.trackNumber, merged.sources.trackNumber], ['T', 'host', 2, 'host']);
}

console.log(`track-info checks passed (${checks})`);
