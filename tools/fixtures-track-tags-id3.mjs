// Synthetic ID3 tag bytes for the tag-reader checks (tools/check-track-tags-id3.mjs and the fuzzing checks). Everything is built in
// code: no audio file is ever committed. Frame ids are written in their v2.3/v2.4 spelling and mapped to v2.2 ids on output.

/** Text encodings: 0 Latin-1, 1 UTF-16 with a little-endian BOM, '1be' UTF-16 with a big-endian BOM, 2 UTF-16BE, 3 UTF-8. */
export const ENC = { latin1: 0, utf16: 1, utf16bom: '1be', utf16be: 2, utf8: 3 };
const encByte = (enc) => (enc === '1be' ? 1 : enc);

const V22_IDS = { TIT2: 'TT2', TPE1: 'TP1', TALB: 'TAL', TPE2: 'TP2', TIT3: 'TT3', TCON: 'TCO', TCOM: 'TCM', TKEY: 'TKE', TBPM: 'TBP', TRCK: 'TRK', TPOS: 'TPA', TYER: 'TYE', TORY: 'TOR', TLEN: 'TLE', TXXX: 'TXX', COMM: 'COM', USLT: 'ULT', SYLT: 'SLT', APIC: 'PIC' };

export const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const bytes = (...n) => Uint8Array.from(n);
const be32 = (n) => bytes((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const be24 = (n) => bytes((n >>> 16) & 255, (n >>> 8) & 255, n & 255);
export const synchsafe = (n) => bytes((n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127);
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);

/** `text` in an encoding, with its BOM when the encoding has one and no terminator. */
export function encodeText(text, enc = 0) {
  const e = encByte(enc);
  if (e === 0) return Uint8Array.from(text, (c) => (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 63));
  if (e === 3) return new TextEncoder().encode(text);
  const big = e === 2 || enc === '1be';
  const out = [];
  if (e === 1) out.push(...(big ? [0xfe, 0xff] : [0xff, 0xfe]));
  for (let i = 0; i < text.length; i++) { const u = text.charCodeAt(i); out.push(...(big ? [u >> 8, u & 255] : [u & 255, u >> 8])); }
  return Uint8Array.from(out);
}
/** A terminated string (one zero byte, or two for UTF-16). */
export const cstr = (text, enc = 0) => concat(encodeText(text, enc), new Uint8Array(encByte(enc) === 1 || encByte(enc) === 2 ? 2 : 1));

/** Unsynchronise: insert 0x00 after 0xFF when the next byte is 0x00, >= 0xE0, or the data ends. */
export function unsyncEncode(b) {
  const out = [];
  for (let i = 0; i < b.length; i++) { out.push(b[i]); if (b[i] === 0xff && (i + 1 === b.length || b[i + 1] === 0 || b[i + 1] >= 0xe0)) out.push(0); }
  return Uint8Array.from(out);
}

/** A frame description: `data` is bytes or `(version) => bytes`. Flags: unsync, dli (v2.4 data length indicator), compressed,
 *  encrypted, group (a grouping byte). `declaredSize` overrides the written size (hostile tags). */
export const frame = (id, data, flags = {}) => ({ id, data, ...flags });

/** Text frame; `text` may be an array (v2.4 multi-values, NUL-separated). */
export function textFrame(id, text, enc = 0, flags = {}) {
  const e = encByte(enc);
  const parts = Array.isArray(text) ? text : [text];
  const body = concat(...parts.map((p, i) => (i + 1 < parts.length ? cstr(p, enc) : encodeText(p, enc))));
  return frame(id, concat(bytes(e), body), flags);
}
/** TXXX user text. */
export const txxx = (description, value, enc = 0, flags = {}) => frame('TXXX', concat(bytes(encByte(enc)), cstr(description, enc), encodeText(value, enc)), flags);
/** COMM comment (3-letter language, short description, text). */
export const comm = (description, text, enc = 0, lang = 'eng', flags = {}) => frame('COMM', concat(bytes(encByte(enc)), ascii(lang), cstr(description, enc), encodeText(text, enc)), flags);
/** USLT unsynchronised lyrics. */
export const uslt = (text, enc = 0, descriptor = '', lang = 'eng', flags = {}) => frame('USLT', concat(bytes(encByte(enc)), ascii(lang), cstr(descriptor, enc), encodeText(text, enc)), flags);
/** SYLT synchronised lyrics: `entries` are [text, milliseconds]; `format` 2 = milliseconds, 1 = MPEG frames. */
export const sylt = (entries, enc = 0, { format = 2, contentType = 1, descriptor = '', lang = 'eng' } = {}, flags = {}) =>
  frame('SYLT', concat(bytes(encByte(enc)), ascii(lang), bytes(format, contentType), cstr(descriptor, enc), ...entries.map(([t, ms]) => concat(cstr(t, enc), be32(ms)))), flags);

const filler = (n, seed) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + seed) & 255);
/** A tiny fake JPEG (correct magic, JFIF header), `n` bytes, at least 16. */
export const jpeg = (n = 32, seed = 1) => { const h = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1); return concat(h, filler(Math.max(0, n - h.length - 2), seed), bytes(0xff, 0xd9)); };
/** A tiny fake PNG (signature + IHDR length/type), `n` bytes, at least 16. */
export const png = (n = 32, seed = 2) => { const h = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52); return concat(h, filler(Math.max(0, n - h.length), seed)); };

/** APIC (v2.2 files get the PIC layout automatically). */
export const apic = ({ mime = 'image/jpeg', type = 3, description = '', data = jpeg(), enc = 0 } = {}, flags = {}) =>
  frame('APIC', (version) => {
    const head = version === 2 ? ascii((mime.split('/')[1] ?? 'JPG').replace('jpeg', 'jpg').toUpperCase().slice(0, 3).padEnd(3, ' ')) : concat(ascii(mime), bytes(0));
    return concat(bytes(encByte(enc)), head, bytes(type), cstr(description, enc), data);
  }, flags);
/** A v2.2 PIC frame spelled out ("JPG"/"PNG"), whatever the tag version. */
export const pic22 = ({ format = 'JPG', type = 3, description = '', data = jpeg(), enc = 0 } = {}) => frame('PIC', concat(bytes(encByte(enc)), ascii(format), bytes(type), cstr(description, enc), data));

/**
 * One ID3v2 tag. Options: `version` 2|3|4, `frames`, `unsync` (v2/v3: whole body; v4: every frame, header bit set too), `extended`,
 * `footer` (v4), `padding` (zero bytes after the frames), `plainSizeV24` (v2.4 frames with plain 32-bit sizes: the iTunes bug).
 */
export function id3v2({ version = 3, frames = [], unsync = false, extended = false, footer = false, padding = 0, plainSizeV24 = false } = {}) {
  const parts = frames.map((fr) => {
    let data = typeof fr.data === 'function' ? fr.data(version) : fr.data;
    const id = version === 2 ? (V22_IDS[fr.id] ?? fr.id) : fr.id;
    if (version === 2) return concat(ascii(id), be24(data.length), data);
    let fl = 0;
    const pre = [];
    if (version === 3) {
      if (fr.compressed) fl |= 0x80;
      if (fr.encrypted) fl |= 0x40;
      if (fr.group) { fl |= 0x20; pre.push(0x55); }
      return v3(id, fl, concat(bytes(...pre), data), fr.declaredSize);
    }
    if (fr.group) { fl |= 0x40; pre.push(0x55); }
    if (fr.compressed) fl |= 0x08;
    if (fr.encrypted) fl |= 0x04;
    const un = fr.unsync || unsync;
    if (un) fl |= 0x02;
    if (fr.dli) { fl |= 0x01; }
    const original = data.length;
    if (un) data = unsyncEncode(data);
    const payload = concat(bytes(...pre), fr.dli ? synchsafe(original) : new Uint8Array(0), data);
    const size = fr.declaredSize ?? payload.length;
    return concat(ascii(id), plainSizeV24 ? be32(size) : synchsafe(size), bytes(0, fl), payload);
  });
  let body = concat(...parts);
  if (extended) body = concat(version === 3 ? bytes(0, 0, 0, 6, 0, 0, 0, 0, 0, 0) : bytes(0, 0, 0, 6, 1, 0), body);
  if (padding) body = concat(body, new Uint8Array(padding));
  let flags = 0;
  if (unsync && version < 4) { body = unsyncEncode(body); flags |= 0x80; }
  if (unsync && version === 4) flags |= 0x80;
  if (extended) flags |= 0x40;
  if (footer && version === 4) flags |= 0x10;
  const header = concat(ascii('ID3'), bytes(version, 0, flags), synchsafe(body.length));
  const tail = footer && version === 4 ? concat(ascii('3DI'), bytes(version, 0, flags), synchsafe(body.length)) : new Uint8Array(0);
  return concat(header, body, tail);
}
/** A v2.3 frame: id, size, flags (high byte then low byte), data. */
function v3(id, fl, data, size) { return concat(ascii(id), be32(size ?? data.length), bytes((fl >> 8) & 255, fl & 255), data); }

/** A 128-byte ID3v1 / v1.1 tag (`track` set: v1.1; `genre` 255 = none). */
export function id3v1({ title = '', artist = '', album = '', year = '', comment = '', track = 0, genre = 255 } = {}) {
  const out = new Uint8Array(128);
  const put = (s, at, n) => out.set(ascii(s).subarray(0, n), at);
  put('TAG', 0, 3); put(title, 3, 30); put(artist, 33, 30); put(album, 63, 30); put(String(year), 93, 4);
  if (track) { put(comment, 97, 28); out[125] = 0; out[126] = track; } else put(comment, 97, 30);
  out[127] = genre;
  return out;
}

/** A fake MP3: optional ID3v2 tag, some 0xFF 0xFB frame-ish bytes, optional ID3v1 tag. */
export function fakeMp3({ tag = new Uint8Array(0), v1 = null, frames = 8 } = {}) {
  const audio = concat(...Array.from({ length: frames }, (_, i) => bytes(0xff, 0xfb, 0x90, 0x00, i, i, i, i)));
  return concat(tag, audio, v1 ?? new Uint8Array(0));
}
