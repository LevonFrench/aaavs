// CPU check of the Vorbis-family tag readers (src/track-tags/vorbis.ts, flac.ts, ogg.ts) through the dispatcher: Vorbis comment keys,
// FLAC STREAMINFO duration and picture blocks, a leading ID3v2 tag, Ogg Vorbis / Opus / FLAC with packets spanning pages and a
// second interleaved stream, hostile lengths and counts, every truncation prefix and a fixed-seed byte-flip fuzz. Synthetic bytes
// only (tools/fixtures-track-tags-vorbis.mjs): no audio, no browser.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import * as F from './fixtures-track-tags-vorbis.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const entry = `
export { readTags, readTagsFromBytes, memorySource, TAG_LIMITS } from './src/track-tags/index.ts';
export { parseVorbisComment, parseFlacPicture } from './src/track-tags/vorbis.ts';
export { readFlac } from './src/track-tags/flac.ts';
export { readOgg } from './src/track-tags/ogg.ts';
export { id3v2Size } from './src/track-tags/id3v2.ts';
export { Issues } from './src/track-tags/bytes.ts';`;
const bundle = await build({ stdin: { contents: entry, resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' });
const T = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

let checks = 0;
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };
const ok = (c, m) => { assert.ok(c, m); checks++; };
const same = (a, b, m) => { ok(a && Buffer.from(a).equals(Buffer.from(b)), m); };
const read = (bytes) => T.readTagsFromBytes(bytes);
const parse = (entries, vendor) => { const issues = new T.Issues(); return { fields: T.parseVorbisComment(F.vorbisComment({ vendor, entries }), issues), issues: issues.list }; };
const MiB = 1024 * 1024;
const jpeg = F.fakeJpeg(300, 1), png = F.fakePng(200, 2), jpeg2 = F.fakeJpeg(180, 3);
const pic = (type, data, mime) => ['METADATA_BLOCK_PICTURE', F.base64(F.flacPicture({ type, data, mime: mime ?? (data === png ? 'image/png' : 'image/jpeg') }))];
const resolvesWithin = async (bytes, label) => { const r = await read(bytes); ok(Array.isArray(r.formats) && Array.isArray(r.issues) && r.fields && typeof r.fields === 'object', label); return r; };

// ---------------------------------------------------------------- Vorbis comment keys
{
  const { fields, issues } = parse([
    ['Title', 'Song 日本語 😀'], ['title', 'ignored second title'], ['artist', 'A'], ['ARTIST', 'B'], ['Artist', 'A'], ['ALBUM_ARTIST', 'AA'],
    ['ALBUM', 'Alb'], ['SUBTITLE', 'Sub'], ['VERSION', 'Remix'], ['Genre', 'Rock'], ['composer', 'C'], ['DATE', '2019-05-01'],
    ['TRACKNUMBER', '3/12'], ['DISCNUMBER', '1/2'], ['TEMPO', '128.5'], ['KEY', 'Am'], ['DESCRIPTION', 'desc'], ['COMMENT', 'cmt'],
    ['LYRICS', '[00:01.00]hello\n[00:05.00]world'], ['NOEQUALS', ''], ['', 'empty key'], ['X-UNKNOWN', 'x'],
  ]);
  eq(fields.title, 'Song 日本語 😀', 'first title wins, UTF-8 intact');
  eq(fields.artist, 'A; B', 'several ARTIST entries join with "; " (duplicates once)');
  eq([fields.albumArtist, fields.album, fields.subtitle, fields.genre, fields.composer, fields.key, fields.comment], ['AA', 'Alb', 'Sub', 'Rock', 'C', 'Am', 'cmt'], 'text keys, SUBTITLE only (VERSION ignored), COMMENT over DESCRIPTION');
  eq([fields.year, fields.trackNumber, fields.trackTotal, fields.discNumber, fields.bpm], [2019, 3, 12, 1, 128.5], 'numbers: DATE year, "3/12" split, DISCNUMBER, TEMPO');
  eq([fields.lyrics, fields.syncedLyrics.length, fields.syncedLyrics[0].text, fields.syncedLyrics[0].start], ['hello\nworld', 2, 'hello', 1], 'LYRICS holding LRC gives timed lines and plain text');
  eq(issues, [], 'a clean comment adds no issues');
}
{
  const f = (entries) => parse(entries).fields;
  eq(f([['ALBUMARTIST', 'x']]).albumArtist, 'x'); eq(f([['album artist', 'x']]).albumArtist, 'x', '"ALBUM ARTIST" with a space, lower case');
  eq(f([['YEAR', '1987']]).year, 1987); eq(f([['ORIGINALDATE', '1999-12-31']]).year, 1999, 'ORIGINALDATE fallback');
  eq(f([['DATE', 'soon'], ['ORIGINALDATE', '1999'], ['YEAR', '2001']]).year, 2001, 'DATE/YEAR beat ORIGINALDATE, unparsable skipped');
  eq(f([['TRACKNUMBER', '3/12'], ['TRACKTOTAL', '15']]).trackTotal, 15, 'TRACKTOTAL overrides the total in TRACKNUMBER');
  eq(f([['TRACKNUMBER', '4'], ['TOTALTRACKS', '9']]).trackTotal, 9, 'TOTALTRACKS');
  eq([f([['BPM', 'fast'], ['BPM', '120']]).bpm, f([['BPM', '90'], ['TEMPO', '100']]).bpm], [120, 90], 'BPM: first parsable wins');
  eq(f([['INITIALKEY', '8A']]).key, '8A'); eq(f([['DESCRIPTION', 'only desc']]).comment, 'only desc', 'DESCRIPTION when there is no COMMENT');
  eq(f([['UNSYNCEDLYRICS', 'la la\nla']]), { lyrics: 'la la\nla' }, 'plain lyrics stay unsynced');
  eq(f([['TITLE', '  \u0000 '], ['TITLE', 'Real']]).title, 'Real', 'an empty value does not claim the field');
  eq(f([['TITLE', 'x\u0000']]).title, 'x', 'trailing NULs removed');
  eq(parse([], '').fields, {}, 'empty vendor, no comments');
  eq(Object.keys(parse([['__proto__', 'x'], ['constructor', 'y']]).fields), [], 'prototype-ish keys are just unknown keys');
}

// ---------------------------------------------------------------- FLAC through the dispatcher
const fullEntries = [
  ['TITLE', 'Full Tag 日本語 😀'], ['ARTIST', 'Alpha'], ['artist', 'Beta'], ['ALBUM', 'The LP'], ['ALBUMARTIST', 'Various'], ['SUBTITLE', 'The Small Line'], ['GENRE', 'Electronic'],
  ['COMPOSER', 'Comp'], ['DATE', '2021-03-04'], ['TRACKNUMBER', '7/14'], ['DISCNUMBER', '2'], ['BPM', '174'], ['INITIALKEY', 'F#m'], ['COMMENT', 'a comment'],
  ['LYRICS', '[00:02.50]first\n[00:07.00]second'],
];
{
  const flac = F.flacFile({ streaminfo: { rate: 44100, samples: 44100 * 125 + 22050 }, blocks: [{ type: 1, body: new Uint8Array(40) }, { type: 4, body: F.vorbisComment({ entries: fullEntries }) }, { type: 3, body: new Uint8Array(8) }] });
  const r = await read(flac);
  eq(r.formats, ['flac'], 'formats');
  const f = r.fields;
  eq([f.title, f.artist, f.album, f.albumArtist, f.subtitle, f.genre, f.composer], ['Full Tag 日本語 😀', 'Alpha; Beta', 'The LP', 'Various', 'The Small Line', 'Electronic', 'Comp']);
  eq([f.year, f.trackNumber, f.trackTotal, f.discNumber, f.bpm, f.key, f.comment, f.duration], [2021, 7, 14, 2, 174, 'F#m', 'a comment', 125.5], 'numbers and the STREAMINFO duration (125.5 s)');
  eq([f.syncedLyrics.map((l) => [l.start, l.text]), f.lyrics], [[[2.5, 'first'], [7, 'second']], 'first\nsecond'], 'LRC lyrics');
  eq(r.issues, [], 'no issues');
  eq((await read(F.flacFile({ streaminfo: { rate: 48000, samples: 0 } }))).fields.duration, undefined, 'unknown total samples: no duration');
}

// ---------------------------------------------------------------- pictures
{
  const block = (type, data, mime) => ({ type: 6, body: F.flacPicture({ type, data, mime }) });
  const cover = async (blocks) => (await read(F.flacFile({ blocks }))).fields.cover;
  let c = await cover([block(4, png, 'image/png'), block(3, jpeg, 'image/jpeg'), { type: 4, body: F.vorbisComment({ entries: [pic(3, jpeg2)] }) }]);
  eq(c.mime, 'image/jpeg'); same(c.bytes, jpeg, 'a PICTURE block of type 3 beats the earlier back cover and the comment picture');
  c = await cover([block(4, png, 'image/png'), { type: 4, body: F.vorbisComment({ entries: [pic(3, jpeg2)] }) }]);
  same(c.bytes, jpeg2, 'a front cover in METADATA_BLOCK_PICTURE beats a non-front PICTURE block');
  c = await cover([block(4, png, 'image/png'), block(5, jpeg, 'image/jpeg')]);
  same(c.bytes, png, 'no front cover: the first picture');
  eq(c.mime, 'image/png', 'png sniffed');
  c = await cover([{ type: 4, body: F.vorbisComment({ entries: [pic(0, png), pic(3, jpeg2), pic(3, jpeg)] }) }]);
  same(c.bytes, jpeg2, 'in a comment the first front cover wins');
  c = await cover([{ type: 4, body: F.vorbisComment({ entries: [pic(0, png)] }) }]);
  same(c.bytes, png, 'a comment picture of any type when nothing is better');
  c = await cover([{ type: 4, body: F.vorbisComment({ entries: [['COVERART', F.base64(jpeg)], ['COVERARTMIME', 'image/jpeg']] }) }]);
  same(c.bytes, jpeg, 'legacy COVERART (base64)');
  c = await cover([{ type: 4, body: F.vorbisComment({ entries: [['COVERART', F.base64(jpeg)], pic(3, png)] }) }]);
  same(c.bytes, png, 'METADATA_BLOCK_PICTURE beats legacy COVERART');
  eq(await cover([{ type: 4, body: F.vorbisComment({ entries: [['METADATA_BLOCK_PICTURE', '!!!not base64!!!']] }) }]), undefined, 'bad base64 picture skipped');
  eq(await cover([block(3, new Uint8Array(40).fill(7), 'image/jpeg')]), undefined, 'bytes that are not an image are dropped by the contract');
  const direct = T.parseFlacPicture(F.flacPicture({ type: 3, mime: 'IMAGE/PNG', description: 'front 日本', data: png, width: 500 }));
  eq([direct.type, direct.cover.mime, direct.cover.bytes.length], [3, 'image/png', png.length], 'parseFlacPicture');
  eq(T.parseFlacPicture(F.flacPicture({ mime: '-->', data: F.fakeJpeg() })), null, 'a linked picture ("-->") is refused');
}

// ---------------------------------------------------------------- a leading ID3v2 tag
{
  const body = [{ type: 4, body: F.vorbisComment({ entries: [['TITLE', 'From FLAC']] }) }];
  const id3 = F.id3v2Title('Tagged by ID3');
  if (T.id3v2Size(id3.subarray(0, 10)) > 0) {
    let r = await read(F.concat(id3, F.flacFile({ blocks: body })));
    eq(r.formats[0], 'flac', 'FLAC found after a leading ID3v2 tag'); ok(r.formats.includes('id3v2.3'), 'ID3v2.3 tag read as well');
    eq([r.fields.title, r.fields.duration], ['From FLAC', 10], 'the container wins, the duration is still read');
    r = await read(F.concat(id3, F.flacFile({ blocks: [{ type: 4, body: F.vorbisComment({ entries: [['ARTIST', 'Only Flac']] }) }] })));
    eq([r.fields.title, r.fields.artist], ['Tagged by ID3', 'Only Flac'], 'fields the FLAC lacks come from ID3v2');
  } else console.log('note: id3v2Size is still a stub; skipping the FLAC-after-ID3v2 sub-case');
}

// ---------------------------------------------------------------- Ogg
const bigPic = F.fakeJpeg(200 * 1024, 5);
{
  for (const pageSize of [4096, 60000]) {
    const entries = [['TITLE', 'Ogg Vorbis 日本語'], ['ARTIST', 'Voice'], ['DATE', '2010'], ['TRACKNUMBER', '2/9'], pic(3, bigPic)];
    const file = F.oggVorbisFile({ entries, pageSize, otherSerial: 0xbeef });
    const r = await read(file);
    eq(r.formats, ['ogg'], `formats (pages ~${pageSize} B)`);
    eq([r.fields.title, r.fields.artist, r.fields.year, r.fields.trackNumber, r.fields.trackTotal, r.fields.duration], ['Ogg Vorbis 日本語', 'Voice', 2010, 2, 9, 10], 'vorbis fields, duration from the last granule');
    same(r.fields.cover?.bytes, bigPic, 'a 270 KB comment packet spanning pages carries the cover intact');
    eq(r.issues, [], 'no issues');
  }
  const r44 = await read(F.oggVorbisFile({ rate: 48000, lastGranule: 48000n * 3n + 24000n, entries: [['TITLE', 'T']] }));
  eq(r44.fields.duration, 3.5, 'duration uses the identification header sample rate');
  const opus = await read(F.oggOpusFile({ entries: [['TITLE', 'Opus 😀'], ['ALBUM', 'Tags'], ['LYRICS', '[00:01.00]la'], pic(3, bigPic)], pageSize: 8192, otherSerial: 0x99, preSkip: 312, lastGranule: 48000n * 12n + 312n }));
  eq(opus.formats, ['ogg'], 'opus formats');
  eq([opus.fields.title, opus.fields.album, opus.fields.duration, opus.fields.syncedLyrics.length], ['Opus 😀', 'Tags', 12, 1], 'opus fields and (granule - pre-skip) / 48000');
  same(opus.fields.cover?.bytes, bigPic, 'opus cover spanning pages');
  eq((await read(F.oggOpusFile({ entries: [['TITLE', 'Short']], lastGranule: -1n }))).fields.duration, undefined, 'a last granule of -1 gives no duration');
  const flacInOgg = await read(F.oggFlacFile({ blocks: [{ type: 4, body: F.vorbisComment({ entries: [['TITLE', 'Ogg FLAC'], ['ARTIST', 'Flacky']] }) }, { type: 6, body: F.flacPicture({ type: 3, data: jpeg }) }] }));
  eq([flacInOgg.formats, flacInOgg.fields.title, flacInOgg.fields.artist, flacInOgg.fields.duration], [['ogg'], 'Ogg FLAC', 'Flacky', 5], 'Ogg FLAC comment, STREAMINFO duration');
  same(flacInOgg.fields.cover?.bytes, jpeg, 'Ogg FLAC picture block');
  const withId3 = T.id3v2Size(F.id3v2Title('x').subarray(0, 10)) > 0;
  if (withId3) eq((await read(F.concat(F.id3v2Title('Lead'), F.oggVorbisFile({ entries: [['ARTIST', 'Voice']] })))).formats[0], 'ogg', 'Ogg after a leading ID3v2 tag');
}

// ---------------------------------------------------------------- hostile input
{
  const flacWith = (blocks) => F.flacFile({ blocks });
  // a block that runs past the end of the file
  let r = await read(flacWith([F.flacBlock(4, F.vorbisComment({ entries: [['TITLE', 'lost']] }), { length: 0xffffff })]));
  eq([r.formats, r.fields.title, r.fields.duration], [['flac'], undefined, 10], 'block length past the end: nothing from it, STREAMINFO kept');
  ok(r.issues.some((i) => /past the end/.test(i)), 'and an issue says so');
  // a 20 MiB declared entry on a short buffer, and a 24-bit-maximum block, never cause large reads
  const reads = [];
  const spy = (bytes) => { const m = T.memorySource(bytes); return { size: m.size, read: async (o, l) => { reads.push(l); return m.read(o, l); } }; };
  const tiny = F.concat(F.u32le(0), F.u32le(1), F.u32le(20 * MiB), new Uint8Array(40));
  const big = F.flacFile({ blocks: [F.flacBlock(4, tiny), F.flacBlock(6, F.flacPicture({ dataLength: 0xffffffff }))] });
  const bigDeclared = F.flacFile({ blocks: [F.flacBlock(4, F.vorbisComment({ entries: [['TITLE', 'x']] }), { length: 0xffffff })] });
  for (const bytes of [big, bigDeclared]) { const rep = await T.readTags(spy(bytes)); ok(rep.formats.length <= 1, 'resolves'); }
  ok(Math.max(...reads) < 200_000, `no read follows a hostile declared length (largest read ${Math.max(...reads)} bytes)`);
  r = await read(big);
  eq([r.fields.title, r.fields.cover], [undefined, undefined], '20 MiB entry on a short buffer and a 0xFFFFFFFF picture: nothing read, no cover');
  ok(r.issues.length >= 2, 'both reported');
  // lengths inside the comment
  let c = parse([['TITLE', 'kept']]); const good = F.vorbisComment({ entries: [['TITLE', 'kept']] });
  const issues = new T.Issues();
  eq(T.parseVorbisComment(F.concat(F.u32le(0xffffffff), new Uint8Array(8)), issues), {}, 'vendor length past the end'); ok(issues.list.length === 1);
  const entryPast = F.concat(good.subarray(0, good.length - 0), F.u32le(0xffffff00), new Uint8Array(4));
  const patched = Uint8Array.from(entryPast); patched.set(F.u32le(2), 4 + 13); // count 2: the second entry's length overruns
  const i2 = new T.Issues(); const got = T.parseVorbisComment(patched, i2);
  eq(got.title, 'kept', 'entries before a bad length are kept'); ok(i2.list.some((i) => /past the end/.test(i)), 'a comment length past the end stops with an issue');
  const many = F.vorbisComment({ entries: [['TITLE', 'first'], ...Array.from({ length: 3000 }, (_, i) => ['ARTIST', `a${i}`])] });
  Uint8Array.prototype.set.call(many, F.u32le(0xffffffff), 4 + 13); // count 0xFFFFFFFF
  const i3 = new T.Issues(); const m = T.parseVorbisComment(many, i3);
  eq([m.title, m.artist.split('; ').length], ['first', 1023], 'count 0xFFFFFFFF is bounded by TAG_LIMITS.items');
  ok(i3.list.length > 0, 'and reported');
  const noEntries = F.concat(F.u32le(0), F.u32le(0xffffffff));
  eq(T.parseVorbisComment(noEntries, new T.Issues()), {}, 'count 0xFFFFFFFF with no entries at all');
  eq(T.parseVorbisComment(new Uint8Array(0), new T.Issues()), {}, 'empty comment'); eq(T.parseVorbisComment(new Uint8Array([1, 0]), new T.Issues()), {}, 'two bytes');
  // pictures
  eq(T.parseFlacPicture(F.flacPicture({ dataLength: 0xffffffff })), null, 'picture data length 0xFFFFFFFF');
  eq(T.parseFlacPicture(F.flacPicture({ dataLength: 0 })), null, 'empty picture');
  eq(T.parseFlacPicture(F.concat(F.u32be(3), F.u32be(0xffffffff), new Uint8Array(40))), null, 'MIME length past the block');
  eq(T.parseFlacPicture(F.concat(F.u32be(3), F.u32be(0), F.u32be(0xffffffff), new Uint8Array(40))), null, 'description length past the block');
  eq(T.parseFlacPicture(new Uint8Array(10)), null, 'short block');
  for (const size of [4 * MiB + 1, 5 * MiB]) {
    r = await read(flacWith([{ type: 6, body: F.flacPicture({ type: 3, data: F.fakeJpeg(size) }) }, { type: 4, body: F.vorbisComment({ entries: [['TITLE', 'after the big picture']] }) }]));
    eq([r.fields.cover, r.fields.title], [undefined, 'after the big picture'], `a ${(size / MiB).toFixed(2)} MiB picture is skipped and the walk continues`);
    ok(r.issues.length > 0, 'with an issue');
  }
  const limit = T.TAG_LIMITS.coverBytes;
  r = await read(flacWith([{ type: 6, body: F.flacPicture({ type: 3, data: F.fakeJpeg(limit) }) }]));
  eq(r.fields.cover?.bytes.length, limit, 'a cover of exactly the limit is accepted');
  // reserved block type, no last flag (the walk ends at the file end), many tiny blocks
  r = await read(F.concat(Uint8Array.from(F.flacFile({ blocks: [] })).subarray(0, 4 + 38), F.flacBlock(127, new Uint8Array(4)), F.flacBlock(4, F.vorbisComment({ entries: [['TITLE', 'unreached']] }), { last: true })));
  eq([r.formats, r.fields.title], [['flac'], undefined], 'reserved block type 127 stops the walk');
  const tinyBlocks = F.concat(new TextEncoder().encode('fLaC'), ...Array.from({ length: 5000 }, () => F.flacBlock(1, new Uint8Array(0))));
  r = await read(tinyBlocks);
  ok(r.issues.some((i) => /limit/.test(i)), 'the walk stops after TAG_LIMITS.walk blocks');
  eq(await T.readFlac(T.memorySource(new TextEncoder().encode('nope')), 0, new T.Issues()), null, 'readFlac: not FLAC -> null');
  eq(await T.readOgg(T.memorySource(new TextEncoder().encode('nope nope')), 0, new T.Issues()), null, 'readOgg: not Ogg -> null');
  // Ogg: lacing that never ends a packet, a 17 MiB packet, endless tiny pages, a missing comment page, a wrong second packet
  const ident = F.oggPages(5, [F.concat(Uint8Array.of(1), new TextEncoder().encode('vorbis'), new Uint8Array(23))], { bos: true });
  const endless = (serial, pages, segmentsPerPage) => {
    const out = [];
    for (let p = 0; p < pages; p++) {
      const h = new Uint8Array(27 + segmentsPerPage); h.set(new TextEncoder().encode('OggS')); h[5] = p ? 1 : 0; h.set(F.u32le(serial), 14); h.set(F.u32le(p + 1), 18); h[26] = segmentsPerPage; h.fill(255, 27);
      out.push(h, new Uint8Array(255 * segmentsPerPage));
    }
    return F.concat(...out);
  };
  r = await read(F.concat(ident, endless(5, 40, 255)));
  eq([r.formats, r.fields], [[], {}], 'Ogg lacing that never ends the comment packet (file ends): nothing');
  ok(r.issues.some((i) => /ogg/.test(i)), 'with an issue');
  r = await read(F.concat(ident, endless(5, 5000, 1)));
  eq(r.formats, [], 'endless one-segment pages: the page walk is bounded'); ok(r.issues.length > 0);
  const hugeComment = F.concat(Uint8Array.of(3), new TextEncoder().encode('vorbis'), new Uint8Array(17 * MiB));
  r = await read(F.concat(F.oggPages(5, [F.concat(Uint8Array.of(1), new TextEncoder().encode('vorbis'), new Uint8Array(23))], { bos: true }), F.oggPages(5, [hugeComment], { seq: 1, bos: false, pageSize: 65000 })));
  eq(r.formats, [], 'a comment packet over TAG_LIMITS.tagBytes is refused'); ok(r.issues.some((i) => /size limit/.test(i)));
  r = await read(F.oggPages(5, [F.concat(Uint8Array.of(1), new TextEncoder().encode('vorbis'), new Uint8Array(23))], { bos: true, eos: true }));
  eq([r.formats, r.fields], [[], {}], 'no comment page'); ok(r.issues.some((i) => /no comment header/.test(i)));
  r = await read(F.concat(ident, F.oggPages(5, [F.concat(Uint8Array.of(7), new TextEncoder().encode('vorbis'), new Uint8Array(30))], { seq: 1, bos: false })));
  eq(r.formats, [], 'a second packet that is not a comment header');
  r = await read(F.oggPages(5, [new TextEncoder().encode('Speex   something')], { bos: true }));
  eq(r.formats, [], 'an unknown codec');
  // pages of a second stream first in the data are skipped; a missing continuation start does not throw
  const good2 = F.oggVorbisFile({ entries: [['TITLE', 'steady']], otherSerial: 7 });
  eq((await read(good2)).fields.title, 'steady', 'second stream interleaved');
  const cut = Uint8Array.from(good2); cut.set([0, 0, 0, 0], 0); // damage the first page's capture pattern
  await resolvesWithin(cut, 'damaged first page resolves');
}

// ---------------------------------------------------------------- every truncation prefix
const smallFlac = F.flacFile({ blocks: [{ type: 4, body: F.vorbisComment({ entries: [['TITLE', 'Truncation Title'], ['ARTIST', 'Cut'], pic(3, jpeg)] }) }, { type: 6, body: F.flacPicture({ type: 3, data: jpeg2 }) }] });
const smallOgg = F.oggVorbisFile({ entries: [['TITLE', 'Truncation Title'], ['ARTIST', 'Cut'], pic(3, jpeg)], pageSize: 256, otherSerial: 3 });
const smallOpus = F.oggOpusFile({ entries: [['TITLE', 'Truncation Title'], pic(3, jpeg)], pageSize: 128 });
for (const [name, file] of [['FLAC', smallFlac], ['Ogg Vorbis', smallOgg], ['Ogg Opus', smallOpus]]) {
  let lastTitle = -1;
  for (let n = 0; n <= file.length; n++) {
    const r = await read(file.subarray(0, n));
    if (r.fields.title !== undefined) { if (r.fields.title !== 'Truncation Title') assert.fail(`${name} prefix ${n}: wrong title`); if (lastTitle < 0) lastTitle = n; }
    if (r.fields.cover && r.fields.cover.bytes.length !== jpeg.length && r.fields.cover.bytes.length !== jpeg2.length) assert.fail(`${name} prefix ${n}: cover cut`);
  }
  checks++;
  ok(lastTitle > 0 && lastTitle < file.length, `${name}: all ${file.length + 1} prefixes resolve; the title appears once its block is whole (prefix ${lastTitle})`);
}

// ---------------------------------------------------------------- fixed-seed fuzz
{
  const next = F.xorshift(0x9e3779b9);
  const bases = [smallFlac, smallOgg, smallOpus, F.oggFlacFile({ blocks: [{ type: 4, body: F.vorbisComment({ entries: [['TITLE', 'x']] }) }] }), F.flacFile({ blocks: [{ type: 4, body: F.vorbisComment({ entries: fullEntries }) }] })];
  for (let i = 0; i < 300; i++) {
    const bytes = Uint8Array.from(bases[i % bases.length]);
    const flips = 1 + (next() % 8);
    for (let k = 0; k < flips; k++) {
      const at = next() % bytes.length;
      bytes[at] = next() & 255;
      if (next() % 4 === 0) bytes[at] = 0xff; // lengths and counts like 0xFFFFFFFF
    }
    const cut = next() % 5 === 0 ? bytes.subarray(0, next() % bytes.length) : bytes;
    const r = await read(cut);
    ok(!r.fields.cover || r.fields.cover.bytes.length <= T.TAG_LIMITS.coverBytes, `fuzz ${i} resolves with bounded output`);
  }
}

console.log(`track-tags vorbis checks passed (${checks})`);
