/** Ogg Vorbis, Ogg Opus and Ogg FLAC comment headers (docs/TRACK-INFO.md). */
import type { TrackCover, TrackFields } from '../track-info.ts';
import { TAG_LIMITS, ascii, fourcc, u16be, u16le, u32le, u8, view, type Issues, type RangeSource } from './bytes.ts';
import { chooseCover, parseFlacPicture, readVorbisComment, type VorbisResult } from './vorbis.ts';
import { streamInfoDuration } from './flac.ts';

/** Bytes fetched per ranged read while walking pages. */
const CHUNK = 64 * 1024;
/** Bytes of the identification packet kept (Vorbis 30, OpusHead 19, Ogg FLAC mapping header 51). */
const IDENT_BYTES = 64;
/** Header packets looked at in an Ogg FLAC stream. */
const FLAC_HEADERS = 64;

type Codec = 'vorbis' | 'opus' | 'flac';
interface Ident { codec: Codec; rate: number; preSkip: number; headers: number; duration?: number }

/** The identification header packet, or null for a codec this reader does not know. */
function parseIdent(p: Uint8Array): Ident | null {
  if (u8(p, 0) === 1 && ascii(p, 1, 6) === 'vorbis') return { codec: 'vorbis', rate: u32le(p, 12), preSkip: 0, headers: 0 };
  if (ascii(p, 0, 8) === 'OpusHead') return { codec: 'opus', rate: 48000, preSkip: u16le(p, 10), headers: 0 };
  if (u8(p, 0) === 0x7f && ascii(p, 1, 4) === 'FLAC') {
    // mapping header: type, "FLAC", major, minor, header packet count, "fLaC", then the STREAMINFO block header and body
    return { codec: 'flac', rate: (u8(p, 27) << 12) | (u8(p, 28) << 4) | (u8(p, 29) >> 4), preSkip: 0, headers: u16be(p, 7), duration: streamInfoDuration(view(p, 17, 35)) };
  }
  return null;
}

/** Granule position of the last page of stream `serial` in the last 64 KiB of the file, or null. */
async function lastGranule(src: RangeSource, offset: number, serial: number): Promise<number | null> {
  const from = Math.max(offset, src.size - CHUNK);
  const tail = await src.read(from, src.size - from);
  for (let i = tail.length - 27; i >= 0; i--) {
    if (tail[i] !== 0x4f || fourcc(tail, i) !== 'OggS' || tail[i + 4] !== 0 || u32le(tail, i + 14) !== serial) continue;
    const nseg = tail[i + 26]!;
    let body = 0;
    for (let s = 0; s < nseg; s++) body += u8(tail, i + 27 + s);
    if (i + 27 + nseg + body > tail.length) continue; // a page that does not fit is cut or a false match
    const lo = u32le(tail, i + 6), hi = u32le(tail, i + 10);
    if (hi >= 0x200000) continue; // granule -1: no packet ends on this page (or absurd)
    return hi * 0x100000000 + lo;
  }
  return null;
}

/** Fields of an Ogg stream whose first page ("OggS") is at `offset`. Null when it has no readable comment header. Never throws.
 *  Packets of the first logical stream are reassembled across pages; other streams' pages are skipped without being read. */
export async function readOgg(src: RangeSource, offset: number, issues: Issues): Promise<TrackFields | null> {
  let buf: Uint8Array = new Uint8Array(0), bufStart = 0;
  /** `need` bytes at `pos` out of a 64 KiB read-ahead buffer, or null when the file is shorter. */
  const get = async (pos: number, need: number): Promise<Uint8Array | null> => {
    if (pos >= bufStart && pos + need <= bufStart + buf.length) return buf.subarray(pos - bufStart, pos - bufStart + need);
    buf = await src.read(pos, Math.max(need, CHUNK)); bufStart = pos;
    return buf.length >= need ? buf.subarray(0, need) : null;
  };

  let ident: Ident | null = null, comment: VorbisResult | null = null;
  const pictures: { type: number; cover: TrackCover }[] = [];
  let serial = -1, pos = offset, done = false;
  // packet being assembled
  let parts: Uint8Array[] = [], length = 0, index = 0, mid = false, dropping = false;

  /** A whole packet arrived. Returns true when nothing more is needed. */
  const packet = (data: Uint8Array): boolean => {
    if (index === 0) {
      ident = parseIdent(data);
      if (!ident) { issues.add('ogg: unsupported codec'); return true; }
      return false;
    }
    if (ident!.codec === 'vorbis' || ident!.codec === 'opus') {
      const vorbis = ident!.codec === 'vorbis';
      if (vorbis ? !(u8(data, 0) === 3 && ascii(data, 1, 6) === 'vorbis') : ascii(data, 0, 8) !== 'OpusTags') { issues.add('ogg: second packet is not a comment header'); return true; }
      comment = readVorbisComment(data.subarray(vorbis ? 7 : 8), issues);
      return true;
    }
    // Ogg FLAC: each header packet is a FLAC metadata block (4-byte header, then the body)
    const type = u8(data, 0) & 0x7f, last = (u8(data, 0) & 0x80) !== 0;
    if (type === 4 && !comment) comment = readVorbisComment(data.subarray(4), issues);
    else if (type === 6 && pictures.length < 8) { const pic = parseFlacPicture(data.subarray(4)); if (pic) pictures.push(pic); }
    return last || type === 127 || (ident!.headers > 0 && index >= ident!.headers) || index >= FLAC_HEADERS;
  };

  for (let page = 0; page < TAG_LIMITS.walk && !done; page++) {
    const head = await get(pos, 27);
    if (!head || fourcc(head, 0) !== 'OggS' || head[4] !== 0) { issues.add('ogg: page header missing or truncated'); break; }
    const nseg = head[26]!;
    const lacing = await get(pos, 27 + nseg);
    if (!lacing) { issues.add('ogg: page header truncated'); break; }
    let bodyLen = 0;
    for (let s = 0; s < nseg; s++) bodyLen += lacing[27 + s]!;
    const total = 27 + nseg + bodyLen;
    const thisSerial = u32le(head, 14);
    if (serial < 0) serial = thisSerial;
    if (thisSerial !== serial) { pos += total; continue; } // another logical stream: skip it unread
    const data = await get(pos, total);
    if (!data) { issues.add('ogg: page body truncated'); break; }
    pos += total;
    // lacing: a segment shorter than 255 ends a packet; a continued packet's first bytes arrived on the previous page
    const continued = (head[5]! & 1) !== 0;
    if (!continued && mid) { parts = []; length = 0; mid = false; } // the previous packet never finished
    if (continued && !mid) dropping = true; // its start is missing: skip to the next packet boundary
    let at = 27 + nseg;
    for (let s = 0; s < nseg && !done; s++) {
      const len = lacing[27 + s]!;
      const seg = data.subarray(at, at + len);
      at += len;
      if (dropping) { if (len < 255) dropping = false; continue; }
      if (index === 0 ? length < IDENT_BYTES : true) {
        if (index > 0 && length + len > TAG_LIMITS.tagBytes) { issues.add('ogg: header packet over the size limit'); done = true; break; }
        parts.push((index === 0 ? seg.subarray(0, IDENT_BYTES - length) : seg).slice());
      }
      length += len;
      mid = true;
      if (len < 255) {
        let whole = parts[0]!;
        if (parts.length > 1) { whole = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { whole.set(p, o); o += p.length; } }
        parts = []; length = 0; mid = false;
        done = packet(whole);
        index++;
      }
    }
  }
  if (!comment && pictures.length === 0) { issues.add('ogg: no comment header found'); return null; }

  const fields: TrackFields = { ...((comment as VorbisResult | null)?.fields ?? {}) };
  const cover = chooseCover(pictures, comment);
  if (cover) fields.cover = cover; else delete fields.cover;
  const id = ident as Ident | null;
  if (id) {
    // duration from the last page's granule position (Opus counts from the pre-skip)
    let duration = id.duration;
    if (duration === undefined && id.rate > 0) {
      const granule = await lastGranule(src, offset, serial).catch(() => null);
      if (granule !== null) { const seconds = (granule - id.preSkip) / id.rate; if (seconds > 0) duration = seconds; }
    }
    if (duration !== undefined) fields.duration = duration;
  }
  return fields;
}
