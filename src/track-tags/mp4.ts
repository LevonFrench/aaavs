/** MP4 / M4A metadata (moov.udta.meta.ilst; docs/TRACK-INFO.md).
 *
 *  The top level is walked with ranged header reads (32-bit size, 1 = 64-bit largesize, 0 = to the end of the file), so a `moov` after
 *  a huge `mdat` costs a handful of reads. `moov` itself is never read whole: its child headers are walked by ranged reads and only
 *  `mvhd` (duration) and the `udta` / `meta` boxes are read into memory (one over TAG_LIMITS.moovBytes is skipped with an issue),
 *  so the multi-MiB sample tables of a long file cost nothing. Everything below `udta` is parsed in memory, bounded by nesting depth,
 *  a box budget and TAG_LIMITS.items. */
import { parseBpm, parseOrdinal, parseYear, sniffImage, type TrackFields } from '../track-info.ts';
import { TAG_LIMITS, fourcc, setText, u16be, u32be, u64be, u8, utf16, utf8, view, type Issues, type RangeSource } from './bytes.ts';
import { ID3_GENRES } from './id3v1.ts';
import { lyricsFields } from './lrc.ts';

interface BoxHead { type: string; hdr: number; size: number }
/** A box found in memory: its type and body range (header excluded). */
interface Box { type: string; start: number; end: number }
/** One `data` atom: the type indicator (1 UTF-8, 2 UTF-16BE, 13 JPEG, 14 PNG, 21 signed int, 27 BMP, 0 implicit) and its payload. */
interface Data { type: number; payload: Uint8Array }
interface Walk { boxes: number; ilsts: number }

/** Header of the box at `at`; `avail` is the byte count left in the enclosing range. Null when truncated or the size is impossible
 *  (below its header, or a 64-bit size beyond 2^53). Size 0 means "to the end". */
function boxHead(b: Uint8Array, at: number, avail: number): BoxHead | null {
  if (avail < 8) return null;
  let size = u32be(b, at), hdr = 8;
  const type = fourcc(b, at + 4);
  if (size === 1) { size = u64be(b, at + 8); hdr = 16; } else if (size === 0) size = avail;
  return Number.isFinite(size) && size >= hdr ? { type, hdr, size } : null;
}

/** Child boxes of [start, end) in memory, at most TAG_LIMITS.walk of them. A child running past its parent is clamped. */
function* children(b: Uint8Array, start: number, end: number, issues: Issues): Generator<Box> {
  let at = start;
  for (let n = 0; n < TAG_LIMITS.walk && at + 8 <= end; n++) {
    const h = boxHead(b, at, end - at);
    if (!h) { issues.add('mp4: bad box size'); return; }
    if (h.size > end - at) issues.add('mp4: box runs past its parent');
    yield { type: h.type, start: at + h.hdr, end: Math.min(end, at + h.size) };
    at += h.size;
  }
}

/** Duration in seconds from an `mvhd` body (version 0: 32-bit timescale at 12, duration at 16; version 1: 20 and a 64-bit one at 24). */
function mvhdSeconds(b: Uint8Array): number | undefined {
  const v1 = u8(b, 0) === 1;
  const scale = u32be(b, v1 ? 20 : 12), seconds = (v1 ? u64be(b, 24) : u32be(b, 16)) / scale;
  return scale > 0 && Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

export async function readMp4(src: RangeSource, issues: Issues): Promise<TrackFields | null> {
  const size = src.size, f: TrackFields = {};
  let pos = 0, n = 0;
  for (; n < TAG_LIMITS.walk && pos + 8 <= size; n++) {
    const h = boxHead(await src.read(pos, 16), 0, size - pos);
    if (!h) { issues.add('mp4: bad box size'); break; }
    if (h.size > size - pos) { issues.add('mp4: box runs past the end of the file'); break; }
    if (h.type === 'moov') { await readMoov(src, pos + h.hdr, pos + h.size, f, issues); break; }
    pos += h.size;
  }
  if (n >= TAG_LIMITS.walk) issues.add('mp4: top-level box limit');
  return Object.keys(f).length ? f : null;
}

/** Walk the child headers of `moov` with ranged reads; read only mvhd and udta / meta. */
async function readMoov(src: RangeSource, start: number, end: number, f: TrackFields, issues: Issues) {
  const walk: Walk = { boxes: 0, ilsts: 0 };
  let pos = start;
  for (let n = 0; n < TAG_LIMITS.walk && pos + 8 <= end; n++) {
    const h = boxHead(await src.read(pos, 16), 0, end - pos);
    if (!h || h.size > end - pos) { issues.add('mp4: bad box in moov'); return; }
    if (h.type === 'mvhd' && f.duration === undefined) {
      const d = mvhdSeconds(await src.read(pos + h.hdr, 32));
      if (d !== undefined) f.duration = d;
    } else if (h.type === 'udta' || h.type === 'meta') {
      if (h.size > TAG_LIMITS.moovBytes) issues.add('mp4: metadata box over the size limit, skipped');
      else { const b = await src.read(pos, h.size); findIlst(b, 0, b.length, 0, walk, f, issues); }
    }
    pos += h.size;
  }
}

/** A `meta` box is a full box (4 bytes of version/flags before its children) except in QuickTime files, where a child box starts
 *  right away: then the first u32 is that child's size and the four bytes after it are a printable box type such as `hdlr`. */
const metaChildren = (b: Uint8Array, box: Box) => (u32be(b, box.start) !== 0 && /^[\x20-\x7e\xa9]{4}$/.test(fourcc(b, box.start + 4)) ? box.start : box.start + 4);

/** Find `ilst` inside udta / meta containers (nesting bounded by TAG_LIMITS.depth, all boxes by a shared budget). */
function findIlst(b: Uint8Array, start: number, end: number, depth: number, walk: Walk, f: TrackFields, issues: Issues) {
  if (depth > TAG_LIMITS.depth) { issues.add('mp4: boxes nested too deep'); return; }
  for (const box of children(b, start, end, issues)) {
    if (++walk.boxes > TAG_LIMITS.walk) { issues.add('mp4: box limit'); return; }
    if (box.type === 'ilst') { if (walk.ilsts++ < 4) readIlst(b, box, f, issues); }
    else if (box.type === 'udta') findIlst(b, box.start, box.end, depth + 1, walk, f, issues);
    else if (box.type === 'meta') findIlst(b, metaChildren(b, box), box.end, depth + 1, walk, f, issues);
  }
}

function readIlst(b: Uint8Array, ilst: Box, f: TrackFields, issues: Issues) {
  let n = 0;
  for (const item of children(b, ilst.start, ilst.end, issues)) {
    if (n++ >= TAG_LIMITS.items) { issues.add('mp4: ilst item limit'); break; }
    readItem(b, item, f, issues);
  }
}

/** The `data` atom a box holds, or null when it is shorter than its own header (type + locale). */
function dataOf(b: Uint8Array, box: Box): Data | null {
  return box.type === 'data' && box.end - box.start >= 8 ? { type: u32be(b, box.start) & 0xffffff, payload: view(b, box.start + 8, box.end) } : null;
}

const textOf = (d: Data) => { const p = view(d.payload, 0, TAG_LIMITS.textBytes); return d.type === 2 ? utf16(p, true) : utf8(p); };

/** A number from a data atom: text ("128") or a big-endian integer of 1..4 bytes. */
function numberOf(d: Data): number {
  if (d.type === 1 || d.type === 2) return Number.parseFloat(textOf(d));
  let n = 0;
  for (let i = Math.max(0, d.payload.length - 4); i < d.payload.length; i++) n = n * 256 + d.payload[i]!;
  return n;
}

/** "n of total" of trkn / disk: 2 pad bytes, u16 number, u16 total (or text "3/12"). */
function ordinalOf(d: Data): [number | undefined, number | undefined] {
  if (d.type === 1 || d.type === 2) return parseOrdinal(textOf(d));
  const ok = (n: number) => (n >= 1 && n <= 9999 ? n : undefined);
  return [ok(u16be(d.payload, 2)), ok(u16be(d.payload, 4))];
}

function setLyrics(f: TrackFields, text: string) {
  const l = lyricsFields(text);
  if (l.syncedLyrics && !f.syncedLyrics) f.syncedLyrics = l.syncedLyrics;
  setText(f, 'lyrics', l.lyrics);
}

function setCover(f: TrackFields, d: Data, issues: Issues) {
  if (f.cover) return;
  if (d.payload.length > TAG_LIMITS.coverBytes) { issues.add('mp4: cover over the size limit, skipped'); return; }
  const mime = sniffImage(d.payload) ?? (d.type === 13 ? 'image/jpeg' : d.type === 14 ? 'image/png' : d.type === 27 ? 'image/bmp' : null);
  if (mime && d.payload.length >= 8) f.cover = { mime, bytes: d.payload };
}

/** One ilst item: a typed atom (©nam, trkn, covr...) or a `----` freeform item (mean, name, data). */
function readItem(b: Uint8Array, item: Box, f: TrackFields, issues: Issues) {
  const data: Data[] = [];
  let name = '';
  for (const c of children(b, item.start, item.end, issues)) {
    if (c.type === 'name') name = utf8(view(b, c.start + 4, c.end)).replace(/\u0000+$/, '').trim().toLowerCase();
    const d = dataOf(b, c);
    if (d && data.push(d) >= 16) break;
  }
  const d = data[0];
  if (!d) return;
  const joined = () => data.map(textOf).filter(Boolean).join('; ');
  if (item.type === '----') {
    const t = textOf(d);
    switch (name) {
      case 'subtitle': setText(f, 'subtitle', t); break;
      case 'initialkey': case 'key': setText(f, 'key', t); break;
      case 'bpm': { const v = parseBpm(t); if (v !== undefined && f.bpm === undefined) f.bpm = v; break; }
      case 'lyrics': setLyrics(f, t); break;
      case 'albumartist': case 'album artist': setText(f, 'albumArtist', t); break;
    }
    return;
  }
  switch (item.type) {
    case '©nam': setText(f, 'title', textOf(d)); break;
    case '©ART': setText(f, 'artist', joined()); break;
    case '©alb': setText(f, 'album', textOf(d)); break;
    case 'aART': setText(f, 'albumArtist', textOf(d)); break;
    case '©gen': setText(f, 'genre', joined()); break;
    case 'gnre': setText(f, 'genre', ID3_GENRES[u16be(d.payload, 0) - 1]); break; // ID3v1 index + 1
    case '©wrt': setText(f, 'composer', joined()); break;
    case '©day': { const y = parseYear(textOf(d)); if (y !== undefined && f.year === undefined) f.year = y; break; }
    case 'trkn': case 'disk': {
      const [n, total] = ordinalOf(d);
      if (item.type === 'trkn') {
        if (n !== undefined && f.trackNumber === undefined) f.trackNumber = n;
        if (total !== undefined && f.trackTotal === undefined) f.trackTotal = total;
      } else if (n !== undefined && f.discNumber === undefined) f.discNumber = n;
      break;
    }
    case 'tmpo': { const v = parseBpm(numberOf(d)); if (v !== undefined && f.bpm === undefined) f.bpm = v; break; }
    case '©cmt': setText(f, 'comment', textOf(d)); break;
    case '©lyr': setLyrics(f, textOf(d)); break;
    case '©st3': setText(f, 'subtitle', textOf(d)); break;
    case 'covr': setCover(f, d, issues); break;
  }
}
