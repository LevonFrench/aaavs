/** RIFF/WAVE (LIST INFO, id3 chunk) and AIFF/AIFC (ID3 chunk, NAME/AUTH) metadata (docs/TRACK-INFO.md).
 *
 *  Chunks are walked with 8-byte ranged header reads; the audio (`data` / `SSND`) is skipped without being read. WAVE chunk sizes
 *  are little-endian and AIFF (IFF "FORM") sizes big-endian; both are word aligned (an odd size has a pad byte). RF64 is read like
 *  RIFF: a `data` size of 0xFFFFFFFF comes from `ds64` when present, else it runs to the end of the file. The declared form size is
 *  ignored (writers often leave it 0 or 0xFFFFFFFF); the file size bounds the walk. */
import { parseOrdinal, parseYear, type TrackFields } from '../track-info.ts';
import { TAG_LIMITS, fourcc, latin1, mergeFields, setText, u16be, u32be, u32le, view, type Issues, type RangeSource } from './bytes.ts';
import { parseId3v2 } from './id3v2.ts';

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

/** A NUL-terminated chunk text: UTF-8 when valid, else Latin-1 (old WAV tools write the ANSI code page). */
function text(b: Uint8Array): string {
  const nul = b.indexOf(0), s = view(b, 0, Math.min(nul < 0 ? b.length : nul, TAG_LIMITS.textBytes));
  try { return strictUtf8.decode(s); } catch { return latin1(s); }
}

/** Fields of a `LIST` body of form type INFO (sub-chunks are little-endian and word aligned). */
function listInfo(b: Uint8Array, issues: Issues): TrackFields {
  const f: TrackFields = {};
  if (fourcc(b, 0) !== 'INFO') return f;
  let pos = 4;
  for (let n = 0; n < TAG_LIMITS.items && pos + 8 <= b.length; n++) {
    const id = fourcc(b, pos), len = u32le(b, pos + 4), start = pos + 8;
    if (len > b.length - start) { issues.add('riff: INFO item runs past its list'); break; }
    const t = text(b.subarray(start, start + len));
    switch (id) {
      case 'INAM': setText(f, 'title', t); break;
      case 'IART': setText(f, 'artist', t); break;
      case 'IPRD': setText(f, 'album', t); break;
      case 'IGNR': setText(f, 'genre', t); break;
      case 'ICMT': setText(f, 'comment', t); break;
      case 'IMUS': setText(f, 'composer', t); break;
      case 'ICRD': { const y = parseYear(t); if (y !== undefined && f.year === undefined) f.year = y; break; }
      case 'ITRK': case 'IPRT': { const [n, total] = parseOrdinal(t); if (n !== undefined && f.trackNumber === undefined) f.trackNumber = n; if (total !== undefined && f.trackTotal === undefined) f.trackTotal = total; break; }
    }
    pos = start + len + (len & 1);
  }
  return f;
}

/** Seconds of an AIFF `COMM` body: sample frames / the 80-bit IEEE extended sample rate (15-bit exponent, 64-bit mantissa). */
function commSeconds(c: Uint8Array): number | undefined {
  const frames = u32be(c, 2), exponent = u16be(c, 8) & 0x7fff;
  const rate = (u32be(c, 10) * 4294967296 + u32be(c, 14)) * 2 ** (exponent - 16383 - 63);
  const seconds = frames / rate;
  return frames > 0 && rate > 0 && Number.isFinite(seconds) ? seconds : undefined;
}

/** Fields of a RIFF ("RIFF"/"RF64") or IFF ("FORM") file starting at `offset`. Null when it has none. Never throws. */
export async function readRiff(src: RangeSource, offset: number, issues: Issues): Promise<TrackFields | null> {
  const head = await src.read(offset, 12);
  const magic = fourcc(head, 0), form = fourcc(head, 8);
  const be = magic === 'FORM';
  if (!(be ? form === 'AIFF' || form === 'AIFC' : (magic === 'RIFF' || magic === 'RF64') && form === 'WAVE')) return null;
  const u32 = be ? u32be : u32le, size = src.size;
  let id3: TrackFields | null = null, list: TrackFields = {};
  let byteRate = 0, dataSize: number | undefined, ds64Data: number | undefined, comm: number | undefined;
  /** A chunk body read into memory, or null over the limit. */
  const body = async (at: number, len: number) => (len > TAG_LIMITS.tagBytes ? (issues.add('riff: chunk over the size limit, skipped'), null) : src.read(at, len));

  let pos = offset + 12, n = 0;
  for (; n < TAG_LIMITS.walk && pos + 8 <= size; n++) {
    const h = await src.read(pos, 8);
    const id = fourcc(h, 0), at = pos + 8;
    let len = u32(h, 4);
    if (id === 'data' && len === 0xffffffff) len = ds64Data ?? size - at; // RF64 or a streamed WAV
    if (id === 'data') dataSize = len;
    if (len > size - at) { issues.add('riff: chunk runs past the end of the file'); break; }
    if (id === 'fmt ' && !be) byteRate = u32le(await src.read(at, Math.min(len, 16)), 8);
    else if (id === 'ds64' && magic === 'RF64') { const d = await src.read(at, Math.min(len, 28)); ds64Data = u32le(d, 8) + u32le(d, 12) * 4294967296; }
    else if (id === 'LIST' && !be) { const b = await body(at, len); if (b) list = mergeFields([list, listInfo(b, issues)]); }
    else if (id === 'COMM' && be) comm = commSeconds(await src.read(at, Math.min(len, 18)));
    else if (be && (id === 'NAME' || id === 'AUTH' || id === 'ANNO')) {
      const t = text(await src.read(at, Math.min(len, TAG_LIMITS.textBytes)));
      setText(list, id === 'NAME' ? 'title' : id === 'AUTH' ? 'artist' : 'comment', t);
    } else if ((id === 'id3 ' || id === 'ID3 ') && !id3) {
      const b = await body(at, len);
      try { id3 = (b && parseId3v2(b, issues)?.fields) || null; } catch { issues.add('riff: id3 chunk unreadable'); }
    }
    pos = at + len + (len & 1);
  }
  if (n >= TAG_LIMITS.walk && pos + 8 <= size) issues.add('riff: chunk limit');
  const wave = !be && dataSize !== undefined && byteRate > 0 ? dataSize / byteRate : undefined;
  const duration = be ? comm : wave;
  const out = mergeFields([id3, list, duration !== undefined ? { duration } : null]);
  return Object.keys(out).length ? out : null;
}
