/** Byte helpers of the tag reader (src/track-tags/, docs/TRACK-INFO.md). Every read is bounds-checked: out of range returns 0 or an
 *  empty view, never throws, so a truncated or hostile tag only loses fields. */
import { TRACK_LIMITS, type TrackFields } from '../track-info.ts';

export const TAG_LIMITS = {
  /** Bytes of one tag block read into memory (an ID3v2 tag, a FLAC metadata block, an Ogg comment packet, an APEv2 tag). */
  tagBytes: 16 * 1024 * 1024,
  /** Bytes of an MP4 `moov` box (sample tables of long files can be several MiB). */
  moovBytes: 32 * 1024 * 1024,
  /** Frames / items / comments / atoms looked at in one tag. */
  items: 1024,
  /** Bytes of one text value (a lyrics frame may be long; titles are cut far shorter by track-info's cleanup). */
  textBytes: 512 * 1024,
  /** Boxes, chunks or pages walked in one container before giving up. */
  walk: 4096,
  /** Nesting depth of MP4 boxes. */
  depth: 12,
  /** Bytes of cover art (encoded), as the contract. */
  coverBytes: TRACK_LIMITS.coverBytes,
} as const;

/** Random access to a file: the worker reads a Blob in ranges; checks read memory. `read` may return fewer bytes at the end. */
export interface RangeSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export function memorySource(bytes: Uint8Array): RangeSource {
  return { size: bytes.byteLength, read: async (offset, length) => bytes.subarray(Math.max(0, offset), Math.max(0, Math.min(bytes.byteLength, offset + length))) };
}

export function blobSource(blob: Blob): RangeSource {
  return { size: blob.size, read: async (offset, length) => new Uint8Array(await blob.slice(Math.max(0, offset), Math.max(0, Math.min(blob.size, offset + length))).arrayBuffer()) };
}

/** Problems a reader met (dropped frames, truncation). Bounded; never contains tag text. */
export class Issues {
  readonly list: string[] = [];
  add(message: string) { if (this.list.length < 64) this.list.push(message.slice(0, 120)); }
}

export const u8 = (b: Uint8Array, o: number) => (o >= 0 && o < b.length ? b[o]! : 0);
export const u16be = (b: Uint8Array, o: number) => (u8(b, o) << 8) | u8(b, o + 1);
export const u16le = (b: Uint8Array, o: number) => u8(b, o) | (u8(b, o + 1) << 8);
export const u24be = (b: Uint8Array, o: number) => (u8(b, o) << 16) | (u8(b, o + 1) << 8) | u8(b, o + 2);
export const u32be = (b: Uint8Array, o: number) => ((u8(b, o) << 24) | (u8(b, o + 1) << 16) | (u8(b, o + 2) << 8) | u8(b, o + 3)) >>> 0;
export const u32le = (b: Uint8Array, o: number) => (u8(b, o) | (u8(b, o + 1) << 8) | (u8(b, o + 2) << 16) | (u8(b, o + 3) << 24)) >>> 0;
/** 64-bit big-endian as a number (exact below 2^53; larger values come back as Infinity so size checks reject them). */
export const u64be = (b: Uint8Array, o: number) => { const hi = u32be(b, o); return hi >= 0x200000 ? Infinity : hi * 0x100000000 + u32be(b, o + 4); };
/** ID3v2 28-bit synchsafe integer, or -1 when a byte has its top bit set. */
export const synchsafe = (b: Uint8Array, o: number) => ((u8(b, o) | u8(b, o + 1) | u8(b, o + 2) | u8(b, o + 3)) & 0x80 ? -1 : (u8(b, o) << 21) | (u8(b, o + 1) << 14) | (u8(b, o + 2) << 7) | u8(b, o + 3));
/** Four ASCII characters at `o` ("" when out of range). */
export const fourcc = (b: Uint8Array, o: number) => (o >= 0 && o + 4 <= b.length ? String.fromCharCode(b[o]!, b[o + 1]!, b[o + 2]!, b[o + 3]!) : '');
export const ascii = (b: Uint8Array, o: number, n: number) => { let s = ''; for (let i = o; i < o + n && i < b.length; i++) s += String.fromCharCode(b[i]!); return s; };
/** A view clamped to the array (never throws). */
export const view = (b: Uint8Array, start: number, end: number) => b.subarray(Math.max(0, Math.min(b.length, start)), Math.max(0, Math.min(b.length, end)));

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const utf16le = new TextDecoder('utf-16le', { fatal: false });
const utf16be = new TextDecoder('utf-16be', { fatal: false });

export function latin1(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}
export const utf8 = (b: Uint8Array) => utf8Decoder.decode(b.subarray(b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0));
/** UTF-16 with an optional BOM (none: `bigEndian` decides). */
export function utf16(b: Uint8Array, bigEndian = false): string {
  if (b[0] === 0xff && b[1] === 0xfe) return utf16le.decode(b.subarray(2, 2 + ((b.length - 2) & ~1)));
  if (b[0] === 0xfe && b[1] === 0xff) return utf16be.decode(b.subarray(2, 2 + ((b.length - 2) & ~1)));
  return (bigEndian ? utf16be : utf16le).decode(b.subarray(0, b.length & ~1));
}

/** ID3v2 text encodings: 0 ISO-8859-1, 1 UTF-16 with BOM, 2 UTF-16BE, 3 UTF-8. */
export function decodeId3Text(encoding: number, b: Uint8Array): string {
  const bytes = b.subarray(0, Math.min(b.length, TAG_LIMITS.textBytes));
  switch (encoding) {
    case 0: return latin1(bytes);
    case 1: return utf16(bytes);
    case 2: return utf16(bytes, true);
    case 3: return utf8(bytes);
    default: return '';
  }
}

/** Index of the terminator of an ID3 string starting at `from` (one zero byte, or an aligned zero pair for UTF-16), or b.length. */
export function terminator(b: Uint8Array, from: number, encoding: number): number {
  if (encoding === 1 || encoding === 2) {
    for (let i = from; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return i;
    return b.length;
  }
  const i = b.indexOf(0, from);
  return i < 0 ? b.length : i;
}
/** Width of the terminator for an encoding. */
export const terminatorWidth = (encoding: number) => (encoding === 1 || encoding === 2 ? 2 : 1);

/** Base64 (standard or URL alphabet, whitespace ignored) to bytes, or null when malformed or longer than `maxBytes`. */
export function base64Bytes(text: string, maxBytes: number): Uint8Array | null {
  const s = text.replace(/[\s]+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!s || s.length > Math.ceil(maxBytes / 3) * 4 + 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return null;
  try {
    const bin = atob(s.length % 4 ? s + '='.repeat(4 - (s.length % 4)) : s);
    if (bin.length > maxBytes) return null;
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

/** Fields of several tags of one file merged field by field, first non-empty wins (callers order them by trust). */
export function mergeFields(layers: readonly (TrackFields | null | undefined)[]): TrackFields {
  const out: Record<string, unknown> = {};
  for (const layer of layers) {
    if (!layer) continue;
    for (const [k, v] of Object.entries(layer)) if (out[k] === undefined && v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)) out[k] = v;
  }
  return out as TrackFields;
}

/** Set a text field once (first value wins); NULs and byte-order marks are removed and the value trimmed (track-info cleans the rest),
 *  so a value of only NULs never claims the field. */
export function setText(fields: TrackFields, key: 'title' | 'artist' | 'album' | 'albumArtist' | 'subtitle' | 'genre' | 'composer' | 'key' | 'comment' | 'lyrics', value: string | undefined | null) {
  if (typeof value !== 'string') return;
  const v = value.replace(/[\u0000\ufeff]/g, '').trim();
  if (v && fields[key] === undefined) fields[key] = v;
}
