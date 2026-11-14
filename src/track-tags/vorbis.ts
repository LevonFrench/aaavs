/** Vorbis comments and FLAC picture blocks (FLAC, Ogg Vorbis, Ogg Opus; docs/TRACK-INFO.md). */
import { parseBpm, parseOrdinal, parseYear, type TrackCover, type TrackFields } from '../track-info.ts';
import { TAG_LIMITS, ascii, base64Bytes, setText, u32be, u32le, utf8, view, type Issues } from './bytes.ts';
import { lyricsFields } from './lrc.ts';

/** Longest tag key looked at; a longer one is not a field we know. */
const KEY_BYTES = 40;
/** Bytes of a base64 picture value (cover limit plus the picture block's own fields, as base64). */
const PICTURE_VALUE = Math.ceil((TAG_LIMITS.coverBytes + 65536) / 3) * 4 + 8;
/** Picture blocks decoded from one comment (each is bounded, but a hostile tag could carry a thousand). */
const PICTURES = 8;

/** Upper-case Vorbis key -> field. Case-insensitive on purpose (taggers write Title, TITLE and title). */
const KEYS = new Map<string, string>([
  ['TITLE', 'title'], ['ARTIST', 'artist'], ['ALBUM', 'album'], ['SUBTITLE', 'subtitle'], ['GENRE', 'genre'], ['COMPOSER', 'composer'],
  ['ALBUMARTIST', 'albumArtist'], ['ALBUM ARTIST', 'albumArtist'], ['ALBUM_ARTIST', 'albumArtist'],
  ['DATE', 'date'], ['YEAR', 'date'], ['ORIGINALDATE', 'origdate'],
  ['TRACKNUMBER', 'track'], ['TRACKTOTAL', 'total'], ['TOTALTRACKS', 'total'], ['DISCNUMBER', 'disc'],
  ['BPM', 'bpm'], ['TEMPO', 'bpm'], ['INITIALKEY', 'key'], ['KEY', 'key'],
  ['COMMENT', 'comment'], ['DESCRIPTION', 'description'], ['LYRICS', 'lyrics'], ['UNSYNCEDLYRICS', 'lyrics'],
  ['METADATA_BLOCK_PICTURE', 'picture'], ['COVERART', 'coverart'], ['COVERARTMIME', 'coverartmime'],
]);

/** Picture type of a cover found in a comment (3 = front cover; legacy COVERART has no type: 0), -1 when there is none. */
export interface VorbisResult { fields: TrackFields; coverType: number }

/** A FLAC METADATA_BLOCK_PICTURE body (also base64 in Vorbis comments): picture type and cover, or null. */
export function parseFlacPicture(block: Uint8Array): { type: number; cover: TrackCover } | null {
  const n = block.length;
  if (n < 32) return null;
  const mimeLen = u32be(block, 4);
  if (mimeLen > 256 || 12 + mimeLen > n) return null;
  const mime = ascii(block, 8, mimeLen).toLowerCase();
  if (mime === '-->') return null; // a link, not image bytes
  let p = 8 + mimeLen;
  const descLen = u32be(block, p);
  p += 4;
  if (descLen > n - p) return null;
  p += descLen + 16; // description, then width, height, depth and colour count
  if (p + 4 > n) return null;
  const dataLen = u32be(block, p);
  p += 4;
  if (dataLen === 0 || dataLen > TAG_LIMITS.coverBytes || dataLen > n - p) return null;
  return { type: u32be(block, 0), cover: { mime, bytes: view(block, p, p + dataLen) } };
}

/** Fields of a Vorbis comment structure plus the type of its cover. `body` has the vendor string, the count and the
 *  `KEY=value` entries (no packet-type prefix, no framing bit). Counts and lengths are bounded by the bytes that remain. */
export function readVorbisComment(body: Uint8Array, issues: Issues): VorbisResult {
  const fields: TrackFields = {};
  const result: VorbisResult = { fields, coverType: -1 };
  const vendor = u32le(body, 0);
  if (body.length < 8 || vendor > body.length - 8) { issues.add('vorbis: vendor string runs past the comment'); return result; }
  let pos = 4 + vendor;
  let count = u32le(body, pos);
  pos += 4;
  if (count > TAG_LIMITS.items) { issues.add('vorbis: comment count over the limit, extra entries ignored'); count = TAG_LIMITS.items; }
  const values = new Map<string, string[]>();
  const pictures: { type: number; cover: TrackCover }[] = [];
  for (let i = 0; i < count; i++) {
    if (pos + 4 > body.length) { issues.add('vorbis: comment list ends early'); break; }
    const len = u32le(body, pos);
    pos += 4;
    if (len > body.length - pos) { issues.add('vorbis: comment runs past the end'); break; }
    const entry = view(body, pos, pos + len);
    pos += len;
    const eq = entry.subarray(0, KEY_BYTES + 1).indexOf(0x3d);
    if (eq < 1) continue;
    const name = KEYS.get(ascii(entry, 0, eq).toUpperCase());
    if (!name) continue;
    if (name === 'picture') {
      if (pictures.length >= PICTURES) continue;
      const raw = base64Bytes(utf8(view(entry, eq + 1, eq + 1 + PICTURE_VALUE)), TAG_LIMITS.coverBytes + 65536);
      const pic = raw && parseFlacPicture(raw);
      if (pic) pictures.push(pic); else issues.add('vorbis: picture skipped (malformed or over the cover limit)');
      continue;
    }
    const value = utf8(view(entry, eq + 1, eq + 1 + (name === 'coverart' ? PICTURE_VALUE : TAG_LIMITS.textBytes))).replace(/\u0000/g, '');
    const list = values.get(name);
    if (list) list.push(value); else values.set(name, [value]);
  }
  const first = (name: string) => values.get(name)?.find((v) => v.trim());

  for (const k of ['title', 'album', 'albumArtist', 'subtitle', 'genre', 'composer', 'key'] as const) setText(fields, k, first(k));
  const artists = [...new Set((values.get('artist') ?? []).map((v) => v.replace(/\u0000+$/g, '').trim()).filter(Boolean))];
  if (artists.length) setText(fields, 'artist', artists.join('; '));
  setText(fields, 'comment', first('comment') ?? first('description'));

  for (const v of [...(values.get('date') ?? []), ...(values.get('origdate') ?? [])]) {
    const year = parseYear(v);
    if (year !== undefined) { fields.year = year; break; }
  }
  for (const v of values.get('track') ?? []) {
    const [n, total] = parseOrdinal(v);
    if (n !== undefined) { fields.trackNumber = n; if (total !== undefined) fields.trackTotal = total; break; }
  }
  for (const v of values.get('total') ?? []) {
    const [n] = parseOrdinal(v);
    if (n !== undefined) { fields.trackTotal = n; break; }
  }
  for (const v of values.get('disc') ?? []) {
    const [n] = parseOrdinal(v);
    if (n !== undefined) { fields.discNumber = n; break; }
  }
  for (const v of values.get('bpm') ?? []) {
    const bpm = parseBpm(v);
    if (bpm !== undefined) { fields.bpm = bpm; break; }
  }
  const lyrics = lyricsFields(first('lyrics'));
  if (lyrics.syncedLyrics) fields.syncedLyrics = lyrics.syncedLyrics;
  if (lyrics.lyrics) fields.lyrics = lyrics.lyrics;

  // cover: the front cover of METADATA_BLOCK_PICTURE, else its first picture, else the legacy COVERART field
  const pic = pictures.find((p) => p.type === 3) ?? pictures[0];
  if (pic) { fields.cover = pic.cover; result.coverType = pic.type; }
  else {
    const art = first('coverart');
    const bytes = art ? base64Bytes(art, TAG_LIMITS.coverBytes) : null;
    if (bytes && bytes.length) { fields.cover = { mime: first('coverartmime')?.trim().toLowerCase() || 'image/jpeg', bytes }; result.coverType = 0; }
  }
  return result;
}

/** Fields of a Vorbis comment structure (vendor string, count, `KEY=value` entries; no packet-type prefix, no framing bit). */
export function parseVorbisComment(body: Uint8Array, issues: Issues): TrackFields { return readVorbisComment(body, issues).fields; }

/** The cover of a stream's metadata: a front-cover (type 3) picture block first, then a front cover found in the comments,
 *  else the first picture block, else whatever the comments carry. `pictures` are in file order. */
export function chooseCover(pictures: readonly { type: number; cover: TrackCover }[], comment: VorbisResult | null): TrackCover | undefined {
  const all = [...pictures];
  if (comment?.fields.cover) all.push({ type: comment.coverType, cover: comment.fields.cover });
  return (all.find((p) => p.type === 3) ?? all[0])?.cover;
}
