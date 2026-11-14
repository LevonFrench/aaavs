// Synthetic Vorbis-family fixtures for the tag reader checks (src/track-tags/vorbis.ts, flac.ts, ogg.ts): FLAC metadata blocks,
// Vorbis comments, Ogg pages with real lacing and CRCs, and whole FLAC / Ogg Vorbis / Ogg Opus / Ogg FLAC files. Everything is
// built from bytes in code: no audio is ever committed. The "audio" is junk that no decoder would accept; the reader never looks.
const enc = new TextEncoder();

/** Concatenate byte arrays. */
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const bytes = (v) => (typeof v === 'string' ? enc.encode(v) : v);
export const u16le = (n) => Uint8Array.of(n & 255, (n >>> 8) & 255);
export const u16be = (n) => Uint8Array.of((n >>> 8) & 255, n & 255);
export const u24be = (n) => Uint8Array.of((n >>> 16) & 255, (n >>> 8) & 255, n & 255);
export const u32le = (n) => Uint8Array.of(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255);
export const u32be = (n) => Uint8Array.of((n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);

/** A fake JPEG (correct magic and JFIF header, junk body, EOI marker), at least 24 bytes. */
export function fakeJpeg(length = 64, seed = 1) {
  const out = new Uint8Array(Math.max(24, length));
  out.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  for (let i = 20; i < out.length - 2; i++) out[i] = (i * 31 + seed * 17) & 0xfe;
  out[out.length - 2] = 0xff; out[out.length - 1] = 0xd9;
  return out;
}

/** A fake PNG (correct signature and IHDR chunk header, junk body), at least 24 bytes. */
export function fakePng(length = 64, seed = 1) {
  const out = new Uint8Array(Math.max(24, length));
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1]);
  for (let i = 24; i < out.length; i++) out[i] = (i * 13 + seed * 29) & 0xff;
  return out;
}

/** A Vorbis comment structure: vendor string, count, entries. Entry values are strings (UTF-8) or raw bytes. */
export function vorbisComment({ vendor = 'aaavs fixture', entries = [] } = {}) {
  const v = enc.encode(vendor);
  const items = entries.map(([key, value]) => { const e = concat(enc.encode(`${key}=`), bytes(value)); return concat(u32le(e.length), e); });
  return concat(u32le(v.length), v, u32le(items.length), ...items);
}

/** A FLAC picture block body (METADATA_BLOCK_PICTURE). `dataLength` overrides the declared data length (hostile blocks). */
export function flacPicture({ type = 3, mime = 'image/jpeg', description = '', data = fakeJpeg(), width = 1, height = 1, depth = 24, colours = 0, dataLength } = {}) {
  const m = enc.encode(mime), d = enc.encode(description);
  return concat(u32be(type), u32be(m.length), m, u32be(d.length), d, u32be(width), u32be(height), u32be(depth), u32be(colours), u32be(dataLength ?? data.length), data);
}

/** Standard base64 of bytes (chunked: big pictures must not overflow the argument limit). */
export function base64(b) {
  return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64');
}

/** A FLAC metadata block: header byte (last flag, type) and 24-bit length, then the body. `length` overrides the declared length. */
export function flacBlock(type, body, { last = false, length } = {}) {
  return concat(Uint8Array.of((last ? 0x80 : 0) | type), u24be(length ?? body.length), body);
}

/** A STREAMINFO body (34 bytes) for a sample rate and a total sample count. */
export function streamInfoBody({ rate = 44100, samples = 44100 * 10, channels = 2, bits = 16 } = {}) {
  const packed = (BigInt(rate) << 44n) | (BigInt(channels - 1) << 41n) | (BigInt(bits - 1) << 36n) | BigInt(samples);
  const out = new Uint8Array(34);
  out.set([0x10, 0x00, 0x10, 0x00, 0, 0, 0, 0, 0, 0], 0); // block sizes 4096, frame sizes unknown
  for (let i = 0; i < 8; i++) out[10 + i] = Number((packed >> BigInt(56 - 8 * i)) & 0xffn);
  return out;
}

/** A FLAC file: "fLaC", STREAMINFO, `blocks` ([{ type, body }] or flacBlock bytes; the last gets the last-block flag), junk audio. */
export function flacFile({ streaminfo = { rate: 44100, samples: 441000 }, blocks = [], audio = new Uint8Array(512).fill(0xaa) } = {}) {
  const all = [flacBlock(0, streamInfoBody(streaminfo)), ...blocks.map((b) => (b instanceof Uint8Array ? b : flacBlock(b.type, b.body)))];
  all[all.length - 1] = Uint8Array.from(all[all.length - 1]); all[all.length - 1][0] |= 0x80;
  return concat(bytes('fLaC'), ...all, audio);
}

// ------------------------------------------------------------------------------------------------ Ogg

const CRC = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let r = i << 24; for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1; table[i] = r >>> 0; }
  return table;
})();
function crc(page) {
  let c = 0;
  for (const b of page) c = ((c << 8) ^ CRC[((c >>> 24) ^ b) & 255]) >>> 0;
  return c;
}

/**
 * Ogg pages for `packets` of one logical stream (a list of byte arrays, one per page). Packets are split into 255-byte lacing
 * segments (a packet whose length is a multiple of 255 gets a 0-length terminator) and spread over pages of about `pageSize`
 * body bytes (at most 255 segments); a packet that does not end on a page continues on the next with the continuation flag.
 * Granule 0 on pages where a packet ends, -1 where none does; `lastGranule` is the granule of the last page. `bos` / `eos`
 * flag the first / last page; `seq` is the first sequence number.
 */
export function oggPageList(serial, packets, { pageSize = 4096, seq = 0, bos = true, eos = false, lastGranule = 0n, continued = false } = {}) {
  const segs = [];
  for (const p of packets) {
    let o = 0;
    for (;;) {
      const n = Math.min(255, p.length - o);
      segs.push({ data: p.subarray(o, o + n), ends: n < 255 });
      o += n;
      if (n < 255) break;
    }
  }
  const pages = [];
  let i = 0;
  while (i < segs.length || pages.length === 0) {
    const take = [];
    let size = 0;
    while (i < segs.length && take.length < 255 && size < pageSize) { take.push(segs[i]); size += segs[i].data.length; i++; }
    const isLast = i >= segs.length;
    const endsPacket = take.some((s) => s.ends);
    const prev = pages.length ? pages[pages.length - 1] : null;
    const flags = (prev ? prev.open : continued ? true : false) ? 1 : 0;
    const granule = isLast ? lastGranule : endsPacket ? 0n : -1n;
    const header = new Uint8Array(27 + take.length);
    header.set(bytes('OggS'), 0);
    header[5] = flags | (bos && pages.length === 0 ? 2 : 0) | (eos && isLast ? 4 : 0);
    for (let b = 0; b < 8; b++) header[6 + b] = Number((BigInt.asUintN(64, granule) >> BigInt(8 * b)) & 0xffn);
    header.set(u32le(serial >>> 0), 14);
    header.set(u32le(seq + pages.length), 18);
    header[26] = take.length;
    take.forEach((s, k) => { header[27 + k] = s.data.length; });
    const page = concat(header, ...take.map((s) => s.data));
    page.set(u32le(crc(page)), 22);
    pages.push({ bytes: page, open: take.length > 0 && !take[take.length - 1].ends });
  }
  return pages.map((p) => p.bytes);
}

/** `oggPageList` as one byte array. */
export function oggPages(serial, packets, options) {
  return concat(...oggPageList(serial, packets, options));
}

const junk = (n, seed = 7) => { const a = new Uint8Array(n); for (let i = 0; i < n; i++) a[i] = (i * 53 + seed) & 0xff; return a; };

/**
 * An Ogg file of three header packets and some junk audio packets. `commentBytes` replaces the comment structure built from
 * `vendor` / `entries`. `lastGranule` is the granule of the last audio page. `otherSerial` interleaves pages of a second
 * logical stream (after each page of the first, and one with a huge granule at the end). `pageSize` splits big packets.
 */
function oggFile({ serial, ident, commentPacket, setup, lastGranule, pageSize, otherSerial }) {
  const first = oggPageList(serial, [ident], { pageSize, seq: 0, bos: true });
  const headers = oggPageList(serial, setup ? [commentPacket, setup] : [commentPacket], { pageSize, seq: 1, bos: false });
  const audio = oggPageList(serial, [junk(300), junk(280, 3)], { pageSize, seq: 1 + headers.length, bos: false, eos: true, lastGranule });
  const own = [...first, ...headers, ...audio];
  if (otherSerial === undefined) return concat(...own);
  const other = oggPageList(otherSerial, [junk(500, 9), junk(400, 11), junk(300, 13), junk(200, 15)], { pageSize: 64, seq: 0, bos: true, eos: true, lastGranule: 999999999n });
  const out = [own[0]];
  const rest = [...other];
  for (const page of own.slice(1)) { out.push(page); if (rest.length) out.push(rest.shift()); }
  return concat(...out, ...rest);
}

/** An Ogg Vorbis file (identification, comment and setup headers, junk audio). */
export function oggVorbisFile({ serial = 0x1234, rate = 44100, vendor, entries = [], commentBytes, lastGranule = 441000n, pageSize = 4096, otherSerial } = {}) {
  const ident = concat(Uint8Array.of(1), bytes('vorbis'), u32le(0), Uint8Array.of(2), u32le(rate), u32le(0), u32le(128000), u32le(0), Uint8Array.of(0xb8, 1));
  const comment = concat(Uint8Array.of(3), bytes('vorbis'), commentBytes ?? vorbisComment({ vendor, entries }), Uint8Array.of(1));
  const setup = concat(Uint8Array.of(5), bytes('vorbis'), junk(120));
  return oggFile({ serial, ident, commentPacket: comment, setup, lastGranule, pageSize, otherSerial });
}

/** An Ogg Opus file (OpusHead, OpusTags, junk audio). The last granule counts 48 kHz samples including `preSkip`. */
export function oggOpusFile({ serial = 0x4321, preSkip = 312, vendor, entries = [], commentBytes, lastGranule = 480312n, pageSize = 4096, otherSerial } = {}) {
  const ident = concat(bytes('OpusHead'), Uint8Array.of(1, 2), u16le(preSkip), u32le(44100), u16le(0), Uint8Array.of(0));
  const comment = concat(bytes('OpusTags'), commentBytes ?? vorbisComment({ vendor, entries }));
  return oggFile({ serial, ident, commentPacket: comment, setup: null, lastGranule, pageSize, otherSerial });
}

/** An Ogg FLAC file: the mapping header with STREAMINFO, then `blocks` ([{ type, body }]) as packets. */
export function oggFlacFile({ serial = 0x777, streaminfo = { rate: 48000, samples: 48000 * 5 }, blocks = [], lastGranule = 240000n, pageSize = 4096 } = {}) {
  const headerBlocks = blocks.map((b, i) => flacBlock(b.type, b.body, { last: i === blocks.length - 1 }));
  const ident = concat(Uint8Array.of(0x7f), bytes('FLAC'), Uint8Array.of(1, 0), u16be(headerBlocks.length), bytes('fLaC'), flacBlock(0, streamInfoBody(streaminfo)));
  const first = oggPageList(serial, [ident], { pageSize, seq: 0, bos: true });
  const rest = oggPageList(serial, [...headerBlocks, junk(300)], { pageSize, seq: 1, bos: false, eos: true, lastGranule });
  return concat(...first, ...rest);
}

/** A minimal ID3v2.3 tag with one TIT2 frame (UTF-8 text declared as encoding 3, as many taggers write it). */
export function id3v2Title(title) {
  const text = concat(Uint8Array.of(3), enc.encode(title));
  const frame = concat(bytes('TIT2'), u32be(text.length), Uint8Array.of(0, 0), text);
  const n = frame.length;
  return concat(bytes('ID3'), Uint8Array.of(3, 0, 0, (n >>> 21) & 127, (n >>> 14) & 127, (n >>> 7) & 127, n & 127), frame);
}

/** Tiny xorshift32 PRNG: a fixed seed gives the same sequence everywhere (checks never use Math.random). */
export function xorshift(seed = 0x2545f491) {
  let s = seed >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
}
