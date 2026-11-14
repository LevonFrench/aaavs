/** APEv2 (and APEv1) tags at the end of a file (docs/TRACK-INFO.md).
 *
 *  Layout: [header 32] items... footer 32. The footer ("APETAGEX", version u32le 1000 or 2000, size u32le = items + footer, item
 *  count, flags, 8 reserved) is found at `end - 32`; the header, when present, is never needed. Each item is value size u32le, flags
 *  u32le (bits 1-2: 0 UTF-8 text, 1 binary, 2 external link), a printable ASCII key (2..255 chars) and a NUL, then the value. */
import { parseBpm, parseOrdinal, parseYear, sniffImage, type TrackFields } from '../track-info.ts';
import { TAG_LIMITS, ascii, setText, u32le, utf8, view, type Issues, type RangeSource } from './bytes.ts';
import { lyricsFields } from './lrc.ts';

/** Fields of an APE tag whose 32-byte footer ends at `end` (the file size, or the start of a trailing ID3v1 tag). Null when none. */
export async function readApe(src: RangeSource, end: number, issues: Issues): Promise<TrackFields | null> {
  if (!(end >= 32 && end <= src.size)) return null;
  const foot = await src.read(end - 32, 32);
  if (ascii(foot, 0, 8) !== 'APETAGEX') return null;
  const version = u32le(foot, 8), size = u32le(foot, 12), count = u32le(foot, 16), flags = u32le(foot, 20);
  if (version !== 1000 && version !== 2000) { issues.add('ape: unsupported version'); return null; }
  if (flags & 0x20000000) return null; // this is a header, not a footer
  if (size < 32) { issues.add('ape: tag size below its footer'); return null; }
  if (size > end) { issues.add('ape: tag size past the start of the file'); return null; }
  if (size - 32 > TAG_LIMITS.tagBytes) { issues.add('ape: tag over the size limit, skipped'); return null; }
  const body = await src.read(end - size, size - 32);

  const f: TrackFields = {};
  let front: Uint8Array | undefined, other: Uint8Array | undefined;
  let pos = 0, n = 0;
  for (; n < count && n < TAG_LIMITS.items; n++) {
    if (pos + 8 > body.length) { issues.add('ape: fewer items than declared'); break; }
    const length = u32le(body, pos), kind = (u32le(body, pos + 4) >> 1) & 3;
    const keyAt = pos + 8;
    let k = keyAt;
    while (k < body.length && k - keyAt <= 255 && body[k] !== 0) k++;
    const key = ascii(body, keyAt, k - keyAt);
    if (k >= body.length || body[k] !== 0 || key.length < 2 || key.length > 255 || !/^[\x20-\x7e]+$/.test(key)) { issues.add('ape: bad item key'); break; }
    const at = k + 1;
    if (length > body.length - at) { issues.add('ape: item runs past the tag'); break; }
    const value = body.subarray(at, at + length);
    pos = at + length;
    const name = key.toLowerCase();
    if (kind === 1) {
      // binary cover: "filename\0" then the image (some writers omit the file name)
      if (name !== 'cover art (front)' && name !== 'cover art (other)') continue;
      const image = [view(value, value.indexOf(0) + 1, value.length), value].find((v) => v.length >= 8 && v.length <= TAG_LIMITS.coverBytes && sniffImage(v));
      if (image) { if (name === 'cover art (front)') front ??= image; else other ??= image; }
    } else if (kind === 0) text(f, name, view(value, 0, TAG_LIMITS.textBytes));
  }
  if (count > TAG_LIMITS.items && n >= TAG_LIMITS.items) issues.add('ape: item limit');
  const cover = front ?? other;
  if (cover) f.cover = { mime: sniffImage(cover)!, bytes: cover };
  return Object.keys(f).length ? f : null;
}

/** A text item: values are NUL separated (the first counts for numbers; artist, genre and composer join them with "; "). */
function text(f: TrackFields, name: string, value: Uint8Array) {
  const parts = utf8(value).split('\u0000').map((s) => s.trim()).filter(Boolean);
  const first = parts[0] ?? '', joined = parts.join('; ');
  switch (name) {
    case 'title': setText(f, 'title', first); break;
    case 'artist': setText(f, 'artist', joined); break;
    case 'album': setText(f, 'album', first); break;
    case 'album artist': case 'albumartist': setText(f, 'albumArtist', joined); break;
    case 'subtitle': setText(f, 'subtitle', first); break;
    case 'genre': setText(f, 'genre', joined); break;
    case 'composer': setText(f, 'composer', joined); break;
    case 'comment': setText(f, 'comment', first); break;
    case 'key': case 'initialkey': setText(f, 'key', first); break;
    case 'year': { const y = parseYear(first); if (y !== undefined && f.year === undefined) f.year = y; break; }
    case 'track': { const [n, total] = parseOrdinal(first); if (n !== undefined && f.trackNumber === undefined) f.trackNumber = n; if (total !== undefined && f.trackTotal === undefined) f.trackTotal = total; break; }
    case 'disc': { const [n] = parseOrdinal(first); if (n !== undefined && f.discNumber === undefined) f.discNumber = n; break; }
    case 'bpm': { const v = parseBpm(first); if (v !== undefined && f.bpm === undefined) f.bpm = v; break; }
    case 'lyrics': {
      const l = lyricsFields(parts.join('\n'));
      if (l.syncedLyrics && !f.syncedLyrics) f.syncedLyrics = l.syncedLyrics;
      setText(f, 'lyrics', l.lyrics);
      break;
    }
  }
}
