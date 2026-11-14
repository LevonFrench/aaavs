/** ID3v2.2 / 2.3 / 2.4 reader (docs/TRACK-INFO.md). Frames are walked in order with every size checked against the tag; a bad frame
 *  costs only itself and the walk is bounded by TAG_LIMITS.items. Compressed and encrypted frames are skipped (no zlib here). */
import { parseBpm, parseOrdinal, parseYear, sniffImage, type TimedLine, type TrackFields } from '../track-info.ts';
import { TAG_LIMITS, ascii, decodeId3Text, fourcc, latin1, setText, synchsafe, terminator, terminatorWidth, u16be, u24be, u32be, u8, view, type Issues } from './bytes.ts';
import { ID3_GENRES } from './id3v1.ts';
import { lyricsFields } from './lrc.ts';

/** Total bytes of the ID3v2 tag whose 10-byte header is `header` (header, body and footer), or 0 when it is not an ID3v2 header. */
export function id3v2Size(header: Uint8Array): number {
  if (header.length < 10 || header[0] !== 0x49 || header[1] !== 0x44 || header[2] !== 0x33) return 0;
  const major = header[3]!;
  if (major < 2 || major > 4 || header[4] === 0xff) return 0;
  const size = synchsafe(header, 6);
  if (size < 0) return 0;
  return 10 + size + (major === 4 && header[5]! & 0x10 ? 10 : 0);
}

const FRAME_ID = /^[A-Z0-9]{3,4}$/;
/** v2.2 frame ids by their v2.3 names (the ones this reader uses). */
const V22: Record<string, string> = {
  TT2: 'TIT2', TP1: 'TPE1', TAL: 'TALB', TP2: 'TPE2', TT3: 'TIT3', TCO: 'TCON', TCM: 'TCOM', TKE: 'TKEY', TBP: 'TBPM', TRK: 'TRCK',
  TPA: 'TPOS', TYE: 'TYER', TOR: 'TORY', TLE: 'TLEN', TXX: 'TXXX', COM: 'COMM', ULT: 'USLT', SLT: 'SYLT', PIC: 'PIC',
};
/** Most SYLT entries read (each is a syllable or a line). */
const SYLT_MAX = 8192;

/** Undo unsynchronisation: 0xFF 0x00 -> 0xFF. */
function unsync(b: Uint8Array): Uint8Array {
  let at = -1;
  for (let i = 0; i + 1 < b.length; i++) if (b[i] === 0xff && b[i + 1] === 0) { at = i; break; }
  if (at < 0) return b;
  const out = new Uint8Array(b.length);
  let n = 0;
  for (let i = 0; i < b.length; i++) { out[n++] = b[i]!; if (b[i] === 0xff && b[i + 1] === 0) i++; }
  return out.subarray(0, n);
}

/** Decoded text with a stray BOM and trailing NULs removed. */
const tidy = (s: string) => s.replace(/^\ufeff/, '').replace(/\u0000+$/, '');
const decode = (enc: number, b: Uint8Array) => tidy(decodeId3Text(enc, b));

/** Every NUL-terminated string of `b` from `from` (v2.4 multi-values, "description\0value"); at most 64. */
function strings(enc: number, b: Uint8Array, from: number): string[] {
  const out: string[] = [];
  for (let p = from; p < b.length && out.length < 64; ) {
    const t = terminator(b, p, enc);
    out.push(decode(enc, view(b, p, t)));
    p = t + terminatorWidth(enc);
  }
  return out;
}

/** A genre value to names: "(17)", "17", "(17)Rock", "(RX)", "(CR)", "((escaped)". A refinement text replaces a single reference. */
function genreNames(raw: string): string[] {
  let s = raw.trim();
  const refs: string[] = [];
  for (let m: RegExpExecArray | null; !s.startsWith('((') && (m = /^\((\d{1,3}|RX|CR)\)/.exec(s)); s = s.slice(m[0].length)) {
    const r = m[1]!, name = r === 'RX' ? 'Remix' : r === 'CR' ? 'Cover' : ID3_GENRES[Number(r)];
    if (name) refs.push(name);
  }
  if (s.startsWith('((')) s = s.slice(1);
  s = s.trim();
  if (/^\d{1,3}$/.test(s)) { const n = ID3_GENRES[Number(s)]; return n ? [...refs, n] : refs; }
  if (!s) return refs;
  return refs.length <= 1 ? [s] : [...refs, s];
}

/** Whether a frame could start at `p`, the tag body ends there, or padding (zeros to the end) starts. */
function validNext(body: Uint8Array, p: number): boolean {
  if (p === body.length) return true;
  if (p > body.length) return false;
  if (body[p] !== 0) {
    // a plausible id whose own size (synchsafe or plain) also fits the tag: random bytes rarely pass both
    const syn = synchsafe(body, p + 4);
    return FRAME_ID.test(fourcc(body, p)) && (p + 10 + (syn >= 0 ? syn : u32be(body, p + 4)) <= body.length || p + 10 + u32be(body, p + 4) <= body.length);
  }
  for (let i = p; i < body.length; i++) if (body[i] !== 0) return false;
  return true;
}

/** Everything gathered from the frames; folded into TrackFields at the end so frame order never changes the winner. */
interface Gathered {
  f: TrackFields;
  /** Lower-priority values (TXXX, original year): used only when the real frame is absent. */
  fb: TrackFields;
  fbYear?: number;
  commEmpty?: string; commOther?: string;
  uslt?: { lyrics?: string; syncedLyrics?: readonly TimedLine[] };
  txxxLyrics?: { lyrics?: string; syncedLyrics?: readonly TimedLine[] };
  sylt?: readonly TimedLine[];
  front?: TrackFields['cover']; firstPic?: TrackFields['cover'];
}

/** SYLT pieces to lines: per-syllable pieces (a newline inside or at the edge of a piece breaks the line, several pieces per line)
 *  become lines with `words`; otherwise each entry is its own line. */
function syltLines(pieces: { text: string; ms: number }[]): TimedLine[] {
  const withNl = pieces.filter((p) => p.text.includes('\n')).length;
  const notEnding = pieces.filter((p) => !p.text.endsWith('\n')).length;
  const words = withNl > 0 && notEnding * 2 >= pieces.length && pieces.length >= 2 * withNl;
  const out: TimedLine[] = [];
  if (!words) {
    for (const p of pieces) { const text = p.text.replace(/\n/g, ' ').replace(/\s+/g, ' ').trim(); if (text) out.push({ start: p.ms / 1000, end: p.ms / 1000, text }); }
    return out;
  }
  let cur: { start: number; text: string; words: { w: string; start: number; end: number }[] } | null = null;
  const flush = () => { if (cur && cur.text.trim()) { const t = cur.text.replace(/\s+/g, ' ').trim(); out.push({ start: cur.start, end: cur.words.length ? cur.words[cur.words.length - 1]!.end : cur.start, text: t, words: cur.words }); } cur = null; };
  pieces.forEach((p, i) => {
    const start = p.ms / 1000, end = i + 1 < pieces.length ? Math.max(start, pieces[i + 1]!.ms / 1000) : start + 0.5;
    p.text.split('\n').forEach((part, k) => {
      if (k > 0) flush();
      if (!part) return;
      cur ??= { start, text: '', words: [] };
      cur.text += part;
      const w = part.trim();
      if (w) cur.words.push({ w, start, end });
    });
  });
  flush();
  return out;
}

/** One frame (id already in its v2.3 spelling, `d` its unsynchronised data). */
function frame(id: string, d: Uint8Array, g: Gathered, issues: Issues) {
  const f = g.f;
  if (id === 'APIC' || id === 'PIC') {
    const enc = u8(d, 0);
    let p: number, mime: string;
    if (id === 'PIC') { mime = ascii(d, 1, 3).toLowerCase(); p = 4; }
    else { const t = d.indexOf(0, 1); mime = latin1(view(d, 1, t < 0 ? d.length : t)).trim().toLowerCase(); p = t < 0 ? d.length : t + 1; }
    const type = u8(d, p);
    const t = terminator(d, p + 1, enc);
    const data = view(d, t + terminatorWidth(enc), d.length);
    if (mime === '-->' || !data.length) return; // a linked picture carries a URL, not bytes
    if (data.length > TAG_LIMITS.coverBytes) { issues.add('id3v2: cover over the size limit skipped'); return; }
    if (mime === 'jpg') mime = 'image/jpeg';
    else if (mime && !mime.includes('/')) mime = `image/${mime}`;
    const cover = { mime: sniffImage(data) ?? (mime || 'image/jpeg'), bytes: data };
    if (type === 3) g.front ??= cover; else g.firstPic ??= cover;
    return;
  }
  const enc = u8(d, 0);
  if (enc > 3) { issues.add('id3v2: unknown text encoding'); return; }
  if (id === 'TXXX') {
    const [desc = '', value = ''] = strings(enc, d, 1);
    const key = desc.trim().toUpperCase();
    switch (key) {
      case 'SUBTITLE': setText(g.fb, 'subtitle', value); break;
      case 'ALBUMARTIST': case 'ALBUM ARTIST': setText(g.fb, 'albumArtist', value); break;
      case 'INITIALKEY': case 'KEY': setText(g.fb, 'key', value); break;
      case 'BPM': g.fb.bpm ??= parseBpm(value); break;
      case 'LYRICS': case 'UNSYNCEDLYRICS': g.txxxLyrics ??= nonEmpty(lyricsFields(value)); break;
      case 'DATE': case 'YEAR': case 'ORIGINALYEAR': g.fbYear ??= parseYear(value); break;
      case 'TOTALTRACKS': case 'TRACKTOTAL': g.fb.trackTotal ??= parseOrdinal(value)[0]; break;
    }
    return;
  }
  if (id === 'COMM' || id === 'USLT') {
    const t = terminator(d, 4, enc);
    const desc = decode(enc, view(d, 4, t)), text = decode(enc, view(d, t + terminatorWidth(enc), d.length));
    if (!text.trim()) return;
    if (id === 'USLT') { g.uslt ??= nonEmpty(lyricsFields(text)); return; }
    if (/^iTun/i.test(desc)) return;
    if (!desc.trim()) g.commEmpty ??= text; else g.commOther ??= text;
    return;
  }
  if (id === 'SYLT') {
    if (u8(d, 4) !== 2) { issues.add('id3v2: SYLT in MPEG frames skipped'); return; }
    const pieces: { text: string; ms: number }[] = [];
    let p = terminator(d, 6, enc) + terminatorWidth(enc);
    while (p < d.length && pieces.length < SYLT_MAX) {
      const t = terminator(d, p, enc), at = t + terminatorWidth(enc);
      if (at + 4 > d.length) break;
      pieces.push({ text: decode(enc, view(d, p, t)), ms: u32be(d, at) });
      p = at + 4;
    }
    const lines = syltLines(pieces);
    if (lines.length) g.sylt ??= lines;
    return;
  }
  const vals = strings(enc, d, 1).filter((s) => s.trim());
  if (!vals.length) return;
  const all = vals.join('; '), first = vals[0]!;
  switch (id) {
    case 'TIT2': setText(f, 'title', all); break;
    case 'TPE1': setText(f, 'artist', all); break;
    case 'TALB': setText(f, 'album', first); break;
    case 'TPE2': setText(f, 'albumArtist', all); break;
    case 'TIT3': setText(f, 'subtitle', first); break;
    case 'TCON': setText(f, 'genre', vals.flatMap(genreNames).join('; ')); break;
    case 'TCOM': setText(f, 'composer', all); break;
    case 'TKEY': setText(f, 'key', first); break;
    case 'TBPM': f.bpm ??= parseBpm(first); break;
    case 'TRCK': { const [n, total] = parseOrdinal(first); f.trackNumber ??= n; f.trackTotal ??= total; break; }
    case 'TPOS': f.discNumber ??= parseOrdinal(first)[0]; break;
    case 'TYER': case 'TDRC': f.year ??= parseYear(first); break;
    case 'TDOR': case 'TORY': g.fbYear ??= parseYear(first); break;
    case 'TLEN': { const ms = Number(first.trim()); if (Number.isFinite(ms) && ms > 0) f.duration ??= ms / 1000; break; }
  }
}

const nonEmpty = <T extends object>(o: T): T | undefined => (Object.keys(o).length ? o : undefined);

/** Fields of a whole ID3v2 tag (`tag` starts at "ID3"; it may be truncated). Null when it is not a usable tag. Never throws. */
export function parseId3v2(tag: Uint8Array, issues: Issues): { version: number; fields: TrackFields } | null {
  try {
    const declared = id3v2Size(view(tag, 0, 10));
    if (!declared) return null;
    const version = tag[3]!, flags = tag[5]!;
    const footer = version === 4 && flags & 0x10 ? 10 : 0;
    const bodyEnd = 10 + (declared - 10 - footer);
    if (tag.length < bodyEnd) issues.add('id3v2: tag truncated');
    let body = view(tag, 10, bodyEnd);
    const g: Gathered = { f: {}, fb: {} };
    if (version === 2 && flags & 0x40) { issues.add('id3v2: compressed v2.2 tag skipped'); return { version, fields: {} }; }
    const tagUnsync = !!(flags & 0x80);
    if (tagUnsync && version < 4) body = unsync(body);
    let pos = 0;
    if (version > 2 && flags & 0x40) {
      // extended header: v2.3 size excludes itself, v2.4 (synchsafe) includes itself
      const size = version === 3 ? u32be(body, 0) + 4 : synchsafe(body, 0);
      if (size < 4 || size > body.length) { issues.add('id3v2: bad extended header'); return { version, fields: {} }; }
      pos = size;
    }
    const head = version === 2 ? 6 : 10;
    for (let n = 0; n < TAG_LIMITS.items && pos + head <= body.length && body[pos] !== 0; n++) {
      const id = version === 2 ? ascii(body, pos, 3) : fourcc(body, pos);
      if (!FRAME_ID.test(id)) { issues.add('id3v2: invalid frame id, stopped'); break; }
      let size: number;
      if (version === 2) size = u24be(body, pos + 3);
      else if (version === 3) size = u32be(body, pos + 4);
      else {
        // v2.4 sizes are synchsafe; some writers (iTunes) wrote plain sizes: take the one that lands on a frame, padding or the end
        const syn = synchsafe(body, pos + 4), plain = u32be(body, pos + 4);
        size = syn < 0 || (syn !== plain && !validNext(body, pos + 10 + syn) && validNext(body, pos + 10 + plain)) ? plain : syn;
      }
      const at = pos, start = at + head, end = start + size;
      if (end > body.length) { issues.add('id3v2: frame past the tag end, stopped'); break; }
      pos = end;
      if (!size) continue;
      try {
        let skip = '', from = start, un = false;
        if (version === 3) {
          const fl = u16be(body, at + 8);
          if (fl & 0x00c0) skip = 'compressed or encrypted';
          if (fl & 0x0020) from++;
        } else if (version === 4) {
          const fl = u8(body, at + 9);
          if (fl & 0x0c) skip = 'compressed or encrypted';
          if (fl & 0x40) from++;
          if (fl & 0x01) from += 4;
          un = tagUnsync || !!(fl & 0x02);
        }
        if (skip) { issues.add(`id3v2: ${skip} frame skipped`); continue; }
        const data = view(body, from, end);
        frame(version === 2 ? V22[id] ?? id : id, un ? unsync(data) : data, g, issues);
      } catch { issues.add('id3v2: frame error'); }
    }
    return { version, fields: fold(g) };
  } catch {
    issues.add('id3v2: error');
    return null;
  }
}

/** Gathered frames to fields: real frames first, fallbacks (TXXX, original year) fill gaps. */
function fold(g: Gathered): TrackFields {
  const out: Record<string, unknown> = {};
  const put = (k: string, v: unknown) => { if (v !== undefined && v !== null && v !== '' && out[k] === undefined) out[k] = v; };
  for (const [k, v] of Object.entries(g.f)) put(k, v);
  put('year', g.fbYear);
  put('comment', g.commEmpty ?? g.commOther);
  put('lyrics', g.uslt?.lyrics ?? g.txxxLyrics?.lyrics);
  // SYLT is exact timing; LRC text inside USLT (or a TXXX) is the fallback
  put('syncedLyrics', g.sylt ?? g.uslt?.syncedLyrics ?? g.txxxLyrics?.syncedLyrics);
  put('cover', g.front ?? g.firstPic);
  for (const [k, v] of Object.entries(g.fb)) put(k, v);
  return out as TrackFields;
}
