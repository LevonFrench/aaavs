// Byte builders for the container tag checks (MP4 / APE / WAV / AIFF; src/track-tags/). Everything is synthesised in code: no audio
// is ever committed. The checks and the fuzz check reuse these. Strings given where bytes are expected are Latin-1 (so the (c)
// character of MP4 types is 0xA9); use `utf8()` for text values.

const enc = new TextEncoder();

/** Concatenate Uint8Arrays, number arrays and Latin-1 strings (nested arrays of parts are flattened). */
export function concat(...parts) {
  const flat = [];
  const push = (p) => {
    if (p === undefined || p === null) return;
    if (typeof p === 'string') flat.push(latin(p));
    else if (p instanceof Uint8Array) flat.push(p);
    else if (Array.isArray(p) && p.every((x) => typeof x === 'number')) flat.push(Uint8Array.from(p));
    else if (Array.isArray(p)) p.forEach(push);
    else throw new TypeError('bad byte part');
  };
  parts.forEach(push);
  const out = new Uint8Array(flat.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of flat) { out.set(p, at); at += p.length; }
  return out;
}

export const latin = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
export const utf8 = (s) => enc.encode(s);
export const utf16be = (s) => { const out = new Uint8Array(s.length * 2); for (let i = 0; i < s.length; i++) { out[i * 2] = s.charCodeAt(i) >> 8; out[i * 2 + 1] = s.charCodeAt(i) & 0xff; } return out; };
export const u16be = (n) => [(n >> 8) & 0xff, n & 0xff];
export const u32be = (n) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
export const u32le = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
export const u64be = (n) => { const b = BigInt(n); return [...u32be(Number(b >> 32n)), ...u32be(Number(b & 0xffffffffn))]; };
export const zeros = (n) => new Uint8Array(n);
/** Deterministic filler bytes (a stand-in for audio). */
export function filler(n, seed = 1) {
  const out = new Uint8Array(n);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; out[i] = x & 0xff; }
  return out;
}

/** Fake image bytes with correct magic numbers (not decodable, 16+ bytes). */
export const JPEG = concat([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10], 'JFIF\u0000', [1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
export const PNG = concat([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0, 13], 'IHDR', zeros(13), [0, 0, 0, 0]);

// ---------------------------------------------------------------- MP4

/** An ISO-BMFF box: 32-bit size, 4-char type (Latin-1), children / bytes. */
export function box(type, ...children) {
  const body = concat(children);
  return concat(u32be(8 + body.length), type, body);
}
/** A box with a 64-bit largesize (size field 1). */
export function box64(type, ...children) {
  const body = concat(children);
  return concat(u32be(1), type, u64be(16 + body.length), body);
}
/** A full box: version byte, 3 flag bytes, then children. */
export const fullBox = (type, version, flags, ...children) => box(type, [version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff], ...children);

/** A `data` atom: type indicator (1 UTF-8, 2 UTF-16BE, 13 JPEG, 14 PNG, 21 BE int, 27 BMP, 0 implicit), locale, payload. */
export function dataBox(dataType, payload) {
  const p = typeof payload === 'string' ? (dataType === 2 ? utf16be(payload) : utf8(payload)) : payload;
  return box('data', u32be(dataType), u32be(0), p);
}
/** One ilst item with one data atom. */
export const ilstItem = (type, dataType, payload) => box(type, dataBox(dataType, payload));
/** One ilst item with several data atoms ([[dataType, payload]...]). */
export const ilstMulti = (type, datas) => box(type, ...datas.map(([t, p]) => dataBox(t, p)));
/** trkn / disk payload: 2 pad bytes, number, total, 2 pad bytes. */
export const ordinalPayload = (n, total = 0) => concat([0, 0], u16be(n), u16be(total), [0, 0]);
/** A `----` freeform item. */
export const freeform = (mean, name, value, dataType = 1) => box('----', fullBox('mean', 0, 0, utf8(mean)), fullBox('name', 0, 0, utf8(name)), dataBox(dataType, value));
/** A movie header. version 1 has 64-bit time fields. */
export function mvhd({ timescale = 1000, duration = 0, version = 0 } = {}) {
  const times = version === 1 ? [zeros(16), u32be(timescale), u64be(duration)] : [zeros(8), u32be(timescale), u32be(duration)];
  return box('mvhd', [version, 0, 0, 0], ...times, zeros(80));
}
export const hdlr = () => fullBox('hdlr', 0, 0, u32be(0), 'mdir', 'appl', zeros(9));
/** meta > hdlr + ilst; `qt` writes the QuickTime form without the 4 version/flag bytes. */
export const meta = (items, { qt = false } = {}) => (qt ? box('meta', hdlr(), box('ilst', ...items)) : fullBox('meta', 0, 0, hdlr(), box('ilst', ...items)));
export const udta = (...children) => box('udta', ...children);
export const ftyp = () => box('ftyp', 'M4A ', u32be(0), 'M4A ', 'mp42', 'isom');
/** ftyp followed by the given top-level boxes. */
export const mp4File = ({ boxes = [], head = true } = {}) => concat(head ? ftyp() : null, boxes);
/** A convenient M4A: ftyp, moov (mvhd, fake trak, udta > meta > ilst), a fake mdat; `moovAtEnd` puts moov after mdat. */
export function m4aFile({ items = [], mvhd: mv = { timescale: 44100, duration: 44100 * 3 }, moovAtEnd = false, qt = false, mdatBytes = 64, extraMoov = [] } = {}) {
  const moov = box('moov', mvhd(mv), box('trak', zeros(40)), ...extraMoov, udta(meta(items, { qt })));
  const mdat = box('mdat', filler(mdatBytes));
  return mp4File({ boxes: moovAtEnd ? [mdat, moov] : [moov, mdat] });
}

// ---------------------------------------------------------------- APE / ID3v1

/** An APE tag. items: [{ key, value (string | string[] | Uint8Array), binary? , flags? }]; `count` / `size` override the footer. */
export function apeTag({ items = [], version = 2000, header = false, count, size } = {}) {
  const parts = items.map(({ key, value, binary = false, flags }) => {
    const v = value instanceof Uint8Array ? value : Array.isArray(value) ? utf8(value.join('\u0000')) : utf8(value);
    return concat(u32le(v.length), u32le(flags ?? (binary ? 2 : 0)), latin(key), [0], v);
  });
  const body = concat(parts);
  const fixed = (flags) => concat('APETAGEX', u32le(version), u32le(size ?? body.length + 32), u32le(count ?? items.length), u32le(flags), zeros(8));
  return concat(header ? fixed(0xa0000000) : null, body, fixed(header ? 0x80000000 : 0));
}

/** The 128-byte ID3v1(.1) tag. */
export function id3v1Tag({ title = '', artist = '', album = '', year = '', comment = '', track = 0, genre = 255 } = {}) {
  const pad = (s, n) => { const b = new Uint8Array(n); b.set(latin(s).subarray(0, n)); return b; };
  const cm = pad(comment, 30);
  if (track) { cm[28] = 0; cm[29] = track; }
  return concat('TAG', pad(title, 30), pad(artist, 30), pad(album, 30), pad(year, 4), cm, [genre]);
}

/** Fake MPEG audio + an APE tag + an optional ID3v1 tag. */
export function apeFile({ mpegBytes = 600, id3v1, ...tag } = {}) {
  return concat([0xff, 0xfb, 0x90, 0x00], filler(mpegBytes, 7), apeTag(tag), id3v1 ? id3v1Tag(id3v1) : null);
}

// ---------------------------------------------------------------- ID3v2 (minimal, for the RIFF / AIFF id3 chunk)

/** A minimal ID3v2.3 tag of UTF-8 text frames ({ TIT2: 'x', TPE1: 'y' }). */
export function id3v23Tag(frames = { TIT2: 'ID3 Title' }) {
  const body = concat(Object.entries(frames).map(([id, text]) => { const t = concat([3], utf8(text)); return concat(id, u32be(t.length), [0, 0], t); }));
  const n = body.length;
  return concat('ID3', [3, 0, 0], [(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f], body);
}

// ---------------------------------------------------------------- RIFF / IFF

/** One chunk (id, size in the byte order given, body, pad byte for odd sizes). */
export function chunk(id, body, { be = false, size } = {}) {
  const b = concat(body);
  return concat(id, be ? u32be(size ?? b.length) : u32le(size ?? b.length), b, b.length & 1 ? [0] : null);
}
const riffForm = (magic, form, chunks, be) => { const body = concat(form, chunks); return concat(magic, be ? u32be(body.length) : u32le(body.length), body); };

/** LIST INFO chunk: { INAM: 'x' } with NUL-terminated text (strings are UTF-8, Uint8Array values are raw bytes). */
export function listInfo(info) {
  return chunk('LIST', concat('INFO', Object.entries(info).map(([id, v]) => chunk(id, concat(v instanceof Uint8Array ? v : utf8(v), [0])))));
}
export const fmtChunk = ({ channels = 2, sampleRate = 44100, bits = 16, byteRate } = {}) =>
  chunk('fmt ', concat([1, 0], [channels & 0xff, 0], u32le(sampleRate), u32le(byteRate ?? (sampleRate * channels * bits) / 8), [(channels * bits) / 8, 0], [bits & 0xff, 0]));

/** A WAVE file: fmt, data (`dataBytes` zeros), then LIST INFO and an id3 chunk. `rf64` writes RF64 + ds64 with 0xFFFFFFFF sizes. */
export function wavFile({ info, id3, fmt = {}, dataBytes = 1000, infoFirst = false, rf64 = false, id3Id = 'id3 ' } = {}) {
  const fmtc = fmtChunk(fmt), audio = zeros(dataBytes);
  const infoc = info ? listInfo(info) : null, id3c = id3 ? chunk(id3Id, id3) : null;
  if (rf64) {
    const ds64 = chunk('ds64', concat(u32le(0), u32le(0), u32le(dataBytes), u32le(0), u32le(0), u32le(0), u32le(0)));
    return riffForm('RF64', 'WAVE', [ds64, fmtc, concat('data', u32le(0xffffffff), audio, dataBytes & 1 ? [0] : null), infoc, id3c], false);
  }
  const data = chunk('data', audio);
  return riffForm('RIFF', 'WAVE', infoFirst ? [infoc, fmtc, data, id3c] : [fmtc, data, infoc, id3c], false);
}

/** 80-bit IEEE extended encoding of a positive integer sample rate. */
export function extended80(rate) {
  const exp = Math.floor(Math.log2(rate));
  const mant = BigInt(rate) << BigInt(63 - exp);
  return concat(u16be(16383 + exp), u64be(mant));
}

/** An AIFF (or AIFC) file: COMM, SSND (`ssndBytes` zeros), NAME / AUTH / ANNO text chunks and an ID3 chunk. */
export function aiffFile({ name, auth, anno, id3, comm = {}, ssndBytes = 1000, aifc = false, text = {} } = {}) {
  const { channels = 2, frames = 44100 * 2, bits = 16, rate = 44100 } = comm;
  const commc = chunk('COMM', concat(u16be(channels), u32be(frames), u16be(bits), extended80(rate), aifc ? ['NONE', [4], 'none'] : null), { be: true });
  const ssnd = chunk('SSND', concat(u32be(0), u32be(0), zeros(ssndBytes)), { be: true });
  const t = (id, v) => (v === undefined ? null : chunk(id, v instanceof Uint8Array ? v : utf8(v), { be: true }));
  return riffForm('FORM', aifc ? 'AIFC' : 'AIFF', [commc, t('NAME', name ?? text.NAME), t('AUTH', auth ?? text.AUTH), t('ANNO', anno ?? text.ANNO), ssnd, id3 ? chunk('ID3 ', id3, { be: true }) : null], true);
}
