/** What is playing (AAAVS, docs/TRACK-INFO.md): the shared contract between hosts, the tag reader and the shows.
 *
 * A host learns about the current track from up to three places: tags read from the file itself (the standalone Player's tag
 * reader, src/track-tags/), what the host player already knows (MPC-HC's IAMMediaContent, sent over the native `track` bridge
 * message) and the file name. `buildTrackInfo` merges them field by field in that order of trust and records where each field
 * came from. Everything here is pure: no DOM, no workers, no I/O, so checks, hosts and the show worker share it.
 *
 * Privacy: track info (cover art and lyrics included) lives in memory only. It is never persisted with presets or setups, never
 * logged in full (use `describeTrack`) and never written into release packages. A host passes a file's basename, never its path. */

export const TRACK_LIMITS = {
  /** Characters of any one text field after cleanup. */
  text: 200,
  /** Characters of unsynced lyrics or a comment. */
  lyrics: 64 * 1024,
  /** Timed lyric lines. */
  lines: 2000,
  /** Characters of one timed line. */
  lineText: 300,
  /** Bytes of cover art (encoded). */
  coverBytes: 4 * 1024 * 1024,
  /** Characters of a data URL carrying cover art over the native bridge (base64 of coverBytes plus the header). */
  coverUrl: Math.ceil((4 * 1024 * 1024) / 3) * 4 + 64,
  /** Media length the contract accepts, seconds (src/mpc-contract.ts AUDIO_DURATION_MAX). */
  duration: 86400,
} as const;

/** Where a field came from. `unknown` fields are null. */
export type TrackSource = 'tags' | 'host' | 'filename' | 'unknown';

export const TRACK_TEXT_FIELDS = ['title', 'artist', 'album', 'albumArtist', 'subtitle', 'genre', 'composer', 'key'] as const;
export const TRACK_NUMBER_FIELDS = ['year', 'trackNumber', 'trackTotal', 'discNumber', 'duration', 'bpm'] as const;
export type TrackTextField = typeof TRACK_TEXT_FIELDS[number];
export type TrackNumberField = typeof TRACK_NUMBER_FIELDS[number];
export type TrackField = TrackTextField | TrackNumberField | 'comment' | 'cover' | 'lyrics' | 'syncedLyrics';

export interface TrackCover {
  /** image/jpeg, image/png, image/gif, image/webp or image/bmp. */
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/** One timed lyric line (seconds of media time). `end` is the next line's start, or start + 4 s for the last line. */
export interface TimedLine {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** Word timing when the source had it (enhanced LRC `<mm:ss.xx>`, SYLT per-syllable entries). */
  readonly words?: readonly { readonly w: string; readonly start: number; readonly end: number }[];
}

/** Raw fields from one source (the tag reader, the native bridge, the file name). Every field optional; nothing validated yet. */
export interface TrackFields {
  title?: string; artist?: string; album?: string; albumArtist?: string;
  /** A subtitle line (ID3 TIT3, Vorbis SUBTITLE); the NERV title card's small line under the title uses it when present. */
  subtitle?: string;
  genre?: string; composer?: string; comment?: string;
  /** Musical key as tagged (TKEY / INITIALKEY, e.g. "Am", "F#m", "8A"). */
  key?: string;
  year?: number; trackNumber?: number; trackTotal?: number; discNumber?: number;
  /** Seconds. */
  duration?: number;
  /** Tagged tempo (TBPM / BPM / tmpo). A hint only: it never overrides a confident analysis. */
  bpm?: number;
  cover?: TrackCover;
  lyrics?: string;
  syncedLyrics?: readonly TimedLine[];
}

export interface TrackInfo {
  /** Increases on every change a host publishes (the show worker ignores older revisions). */
  readonly revision: number;
  readonly title: string | null;
  readonly artist: string | null;
  readonly album: string | null;
  readonly albumArtist: string | null;
  readonly subtitle: string | null;
  readonly genre: string | null;
  readonly composer: string | null;
  readonly comment: string | null;
  readonly key: string | null;
  readonly year: number | null;
  readonly trackNumber: number | null;
  readonly trackTotal: number | null;
  readonly discNumber: number | null;
  readonly duration: number | null;
  readonly bpm: number | null;
  readonly cover: TrackCover | null;
  readonly lyrics: string | null;
  readonly syncedLyrics: readonly TimedLine[] | null;
  /** The file's basename (no directory), when the host knows it. */
  readonly basename: string | null;
  readonly sources: Readonly<Record<TrackField, TrackSource>>;
}

// ------------------------------------------------------------------------------------------------ text cleanup

/** Noise suffixes of video-site titles ("(Official Video)", "[Lyrics]", "(HD)"...), removed by `cleanTitle` with `noise: true`. */
const NOISE = /\s*[([](?:official\s+)?(?:music\s+|lyric\s+|audio\s+)?(?:video|audio|visuali[sz]er|lyrics?|mv|m\/v|hd|hq|4k|1080p|720p|full\s+album|explicit|clean|remastered(?:\s+\d{4})?|\d{4}\s+remaster(?:ed)?)[)\]]/gi;

/** Code points of `s` capped at `limit` (never splits a surrogate pair). */
function capChars(s: string, limit: number): string {
  if (s.length <= limit) return s;
  const chars = Array.from(s);
  return chars.length > limit ? chars.slice(0, limit).join('') : s;
}

/** Trim, drop control, bidi-override and invisible characters, collapse runs of whitespace, cap the length (by code points).
 *  ZWNJ and ZWJ (U+200C, U+200D) stay: emoji sequences and several scripts need them. Input longer than 16 times the limit is cut
 *  before normalising, so a hostile tag costs bounded work. */
export function cleanText(value: unknown, limit: number = TRACK_LIMITS.text): string {
  if (typeof value !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = value.slice(0, limit * 16).normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2064\ufeff\ufffd]/g, ' ').replace(/\s+/g, ' ').trim();
  return capChars(s, limit).trim();
}

/** Multi-line text (lyrics, comments): per-line cleanup, CR/LF normalised, blank-line runs collapsed. */
export function cleanLines(value: unknown, limit: number = TRACK_LIMITS.lyrics): string {
  if (typeof value !== 'string') return '';
  const lines = value.slice(0, limit * 4).replace(/\r\n?/g, '\n').split('\n').map((l) => cleanText(l, TRACK_LIMITS.lineText));
  return capChars(lines.join('\n').replace(/\n{3,}/g, '\n\n').trim(), limit).trim();
}

/** A title for display: `cleanText`, and with `noise` the video-site suffixes stripped (never down to nothing). */
export function cleanTitle(value: unknown, options: { noise?: boolean } = {}): string {
  const s = cleanText(value);
  if (!options.noise) return s;
  const stripped = s.replace(NOISE, '').replace(/\s+-\s*$/, '').trim();
  return stripped || s;
}

/** Upper case for cards (locale-independent; ß stays ß-free as SS by the standard mapping). */
export const upper = (s: string) => s.toUpperCase();

/** Typographic quotes and ellipsis (display text; the same rules as src/show/type.ts `smart`). */
export function smartQuotes(s: string): string {
  return s
    .replace(/\.\.\./g, '…')
    .replace(/(^|[\s([{—–-])'(?=(?:cause|cos|til|em|round|n|tis|twas|\d0s)\b)/gi, '$1’')
    .replace(/(^|[\s([{—–-])'/g, '$1‘')
    .replace(/'/g, '’')
    .replace(/(^|[\s([{—–-])"/g, '$1“')
    .replace(/"/g, '”');
}

// ------------------------------------------------------------------------------------------------ file name fallback

const AUDIO_EXT = /\.(?:mp3|mp2|mpga|m4a|m4b|mp4|aac|alac|flac|fla|ogg|oga|opus|spx|wav|wave|aif|aiff|aifc|ape|mpc|wv|wma|tta|dsf|dff|mka|webm|mid|midi|mod|xm|it|s3m)$/i;

/** The last path segment of a path or URL, with no directory (hosts should already send only this). Only a URL (`scheme://` or
 *  `file:`) loses its query and fragment and is percent-decoded: "Track #1.mp3" and "100% Pure.flac" are ordinary file names. */
export function basenameOf(value: string): string {
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^file:/i.test(value);
  const s = url ? value.replace(/[?#].*$/, '') : value;
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  let base = i >= 0 ? s.slice(i + 1) : s;
  if (url) try { base = decodeURIComponent(base); } catch { /* keep as is */ }
  return base;
}

/**
 * Fields guessed from a file name: "Artist - Title", "01 Title", "01. Title", "01 - Title", "01. Artist - Title",
 * "01 - Artist - Title", "Artist - 01 - Title", "Title". Underscores read as spaces when the name has none. A leading number
 * is a track number only when it has one to three digits and something follows it (a year-like "1999" is part of the title, "1.5"
 * is a number). A bare number and a space before "Artist - Title" ("50 Cent - In Da Club") is part of the artist unless it is
 * zero-padded ("01 Artist - Title").
 */
export function parseFilename(name: string): Pick<TrackFields, 'title' | 'artist' | 'trackNumber'> {
  let s = basenameOf(name).replace(AUDIO_EXT, '');
  if (!/\s/.test(s) && /_/.test(s)) s = s.replace(/_+/g, ' ');
  s = cleanText(s);
  if (!s) return {};
  const out: Pick<TrackFields, 'title' | 'artist' | 'trackNumber'> = {};
  // leading track number: "01 ", "01. ", "01 - ", "1-", "(01) ", "[01] "
  const lead = /^[([]?(\d{1,3})(?![.,]\d)([)\]]?)(\s*[.\-–—_:)]\s*|\s+)(?=\S)/.exec(s);
  const bare = lead && !lead[2] && !/^[([]/.test(s) && !lead[3]!.trim() && !lead[1]!.startsWith('0');
  if (lead && !(bare && /\s[-–—]\s/.test(s.slice(lead[0].length)))) { out.trackNumber = Number(lead[1]); s = s.slice(lead[0].length); }
  const parts = s.split(/\s+[-–—]\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3 && /^\d{1,3}$/.test(parts[1]!)) {
    // "Artist - 01 - Title"
    out.artist = parts[0]; if (out.trackNumber === undefined) out.trackNumber = Number(parts[1]); out.title = parts.slice(2).join(' - ');
  } else if (parts.length >= 2) {
    out.artist = parts[0]; out.title = parts.slice(1).join(' - ');
  } else out.title = s;
  if (out.trackNumber !== undefined && !(out.trackNumber >= 1)) delete out.trackNumber;
  return out;
}

// ------------------------------------------------------------------------------------------------ numbers

/** "2019", "2019-04-01", "04/01/2019" -> 2019 (1000..9999), else undefined. */
export function parseYear(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 1000 && value <= 9999 ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const m = /(?:^|\D)(\d{4})(?:\D|$)/.exec(value.trim());
  return m ? parseYear(Number(m[1])) : undefined;
}

/** "3", "3/12", "03 of 12" -> [3, 12]; numbers outside 1..9999 are dropped. */
export function parseOrdinal(value: unknown): [number | undefined, number | undefined] {
  if (typeof value === 'number') return [value >= 1 && value <= 9999 && Number.isInteger(value) ? value : undefined, undefined];
  if (typeof value !== 'string') return [undefined, undefined];
  const m = /^\s*(\d{1,4})(?!\d)\s*(?:(?:\/|of)\s*(\d{1,4})(?!\d))?/i.exec(value);
  if (!m) return [undefined, undefined];
  const ok = (n: number) => (n >= 1 && n <= 9999 ? n : undefined);
  return [ok(Number(m[1])), m[2] ? ok(Number(m[2])) : undefined];
}

/** Tagged tempo "128", "128.00", "128 BPM" -> 128 within 20..400, else undefined. */
export function parseBpm(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number.parseFloat(value.replace(',', '.')) : NaN;
  return Number.isFinite(n) && n >= 20 && n <= 400 ? Math.round(n * 1000) / 1000 : undefined;
}

// ------------------------------------------------------------------------------------------------ merge

const ALL_FIELDS: readonly TrackField[] = [...TRACK_TEXT_FIELDS, ...TRACK_NUMBER_FIELDS, 'comment', 'cover', 'lyrics', 'syncedLyrics'];
const IMAGE_MIME = /^image\/(?:jpeg|png|gif|webp|bmp)$/;

/** Cover mime from its magic bytes (the declared mime of tags is often wrong or missing), or null for anything else. */
export function sniffImage(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b.length >= 2 && b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  return null;
}

function validCover(c: unknown): TrackCover | null {
  if (!c || typeof c !== 'object') return null;
  const bytes = (c as TrackCover).bytes;
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 8 || bytes.byteLength > TRACK_LIMITS.coverBytes) return null;
  const mime = sniffImage(bytes);
  if (!mime || !IMAGE_MIME.test(mime)) return null;
  // a view into a larger buffer (a tag reader's whole file) is copied, so posting the cover never carries the file with it
  return { mime, bytes: bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice() };
}

/** Timed lines sorted, bounded and closed (each ends at the next start; the last at start + 4 s). Empty text lines are gaps. */
export function normalizeTimedLines(lines: unknown): TimedLine[] | null {
  if (!Array.isArray(lines)) return null;
  const raw: { start: number; text: string; words?: TimedLine['words'] }[] = [];
  for (const l of lines.slice(0, TRACK_LIMITS.lines * 2)) {
    if (!l || typeof l !== 'object') continue;
    const start = (l as TimedLine).start;
    if (typeof start !== 'number' || !Number.isFinite(start) || start < 0 || start > TRACK_LIMITS.duration) continue;
    const words = Array.isArray((l as TimedLine).words) ? (l as TimedLine).words!.filter((w) => w && typeof w.w === 'string' && Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start).slice(0, 200).map((w) => ({ w: cleanText(w.w, 64), start: w.start, end: w.end })).filter((w) => w.w).sort((a, b) => a.start - b.start) : undefined;
    raw.push({ start, text: cleanText((l as TimedLine).text, TRACK_LIMITS.lineText), ...(words?.length ? { words } : {}) });
  }
  raw.sort((a, b) => a.start - b.start);
  const out: TimedLine[] = [];
  for (let i = 0; i < raw.length && out.length < TRACK_LIMITS.lines; i++) {
    const r = raw[i]!;
    if (!r.text) continue; // a blank line only closes the previous one
    const next = raw[i + 1]?.start;
    const end = next !== undefined && next > r.start ? Math.min(next, r.start + 30) : r.start + 4;
    out.push({ start: r.start, end, text: r.text, ...(r.words ? { words: r.words } : {}) });
  }
  return out.length ? out : null;
}

/** Validated fields of one source: strings cleaned, numbers range-checked, cover sniffed, lines normalised. Unknown keys dropped. */
export function sanitizeFields(input: unknown): TrackFields {
  const x = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const out: TrackFields = {};
  for (const k of TRACK_TEXT_FIELDS) { const s = k === 'title' ? cleanTitle(x[k]) : cleanText(x[k]); if (s) out[k] = s; }
  const comment = cleanLines(x.comment, 2000); if (comment) out.comment = comment;
  const year = parseYear(x.year); if (year !== undefined) out.year = year;
  for (const k of ['trackNumber', 'trackTotal', 'discNumber'] as const) { const [n] = parseOrdinal(typeof x[k] === 'string' || typeof x[k] === 'number' ? x[k] : undefined); if (n !== undefined) out[k] = n; }
  const d = x.duration; if (typeof d === 'number' && Number.isFinite(d) && d > 0 && d <= TRACK_LIMITS.duration) out.duration = d;
  const bpm = parseBpm(x.bpm); if (bpm !== undefined) out.bpm = bpm;
  const cover = validCover(x.cover); if (cover) out.cover = cover;
  const lyrics = cleanLines(x.lyrics); if (lyrics) out.lyrics = lyrics;
  const synced = normalizeTimedLines(x.syncedLyrics); if (synced) out.syncedLyrics = synced;
  return out;
}

export interface TrackSources {
  /** Tags read from the file itself (most trusted). */
  readonly tags?: TrackFields | null;
  /** What the host player reports (MPC-HC IAMMediaContent...). */
  readonly host?: TrackFields | null;
  /** The file's basename; its parsed fields are the last resort (title, artist, track number). */
  readonly basename?: string | null;
  /** Strip video-site noise ("(Official Video)") from the title. Default true for file-name titles only. */
  readonly noise?: boolean;
}

/** Merge the sources field by field (tags, then host, then file name) into a TrackInfo with a source per field. */
export function buildTrackInfo(sources: TrackSources, revision: number): TrackInfo {
  const basename = typeof sources.basename === 'string' && sources.basename ? cleanText(basenameOf(sources.basename), 255) || null : null;
  const fromName = basename ? sanitizeFields(parseFilename(basename)) : {};
  if (fromName.title) fromName.title = cleanTitle(fromName.title, { noise: sources.noise ?? true });
  const layers: [TrackSource, TrackFields][] = [
    ['tags', sanitizeFields(sources.tags)],
    ['host', sanitizeFields(sources.host)],
    ['filename', fromName],
  ];
  if (sources.noise) for (const [, f] of layers) if (f.title) f.title = cleanTitle(f.title, { noise: true });
  const value: Record<string, unknown> = {}, from: Record<string, TrackSource> = {};
  for (const field of ALL_FIELDS) {
    value[field] = null; from[field] = 'unknown';
    for (const [source, fields] of layers) {
      const v = (fields as Record<string, unknown>)[field];
      if (v !== undefined && v !== null && v !== '') { value[field] = v; from[field] = source; break; }
    }
  }
  // A file name "Artist - Title" is one guess: never pair a tagged title with a file-name artist that is really the title.
  if (from.title !== 'filename' && from.artist === 'filename') { value.artist = null; from.artist = 'unknown'; }
  if (value.trackTotal !== null && value.trackNumber !== null && (value.trackTotal as number) < (value.trackNumber as number)) { value.trackTotal = null; from.trackTotal = 'unknown'; }
  return { revision: Number.isInteger(revision) && revision >= 0 ? revision : 0, ...(value as object), basename, sources: from as TrackInfo['sources'] } as TrackInfo;
}

/** The empty track (nothing known): every field null, every source unknown. */
export const unknownTrack = (revision = 0): TrackInfo => buildTrackInfo({}, revision);

/** Whether anything identifying is known (title or artist). Shows keep their neutral placeholders otherwise. */
export const isKnownTrack = (t: TrackInfo | null | undefined): t is TrackInfo => !!t && (t.title !== null || t.artist !== null);

// ------------------------------------------------------------------------------------------------ show helpers

/** FNV-1a 32-bit of a string (UTF-16 code units): deterministic across hosts and runs. */
export function hashText(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}

/**
 * The show's "episode number", 1..99: the track number when it is known (101 -> 2, so a disc-side numbering still reads), else
 * a number derived from the track's identity (artist + title, else the basename) so the same track always gets the same episode.
 * Nothing known: 1.
 */
export function episodeNumber(t: TrackInfo | null | undefined): number {
  if (!t) return 1;
  if (t.trackNumber !== null && t.trackNumber >= 1) return ((t.trackNumber - 1) % 99) + 1;
  const id = t.title !== null || t.artist !== null ? `${(t.artist ?? '').toLowerCase()}\u0000${(t.title ?? '').toLowerCase()}` : (t.basename ?? '').toLowerCase();
  return id ? (hashText(id) % 99) + 1 : 1;
}

/** Two-digit form of `episodeNumber` ("07"). */
export const episodeLabel = (t: TrackInfo | null | undefined) => String(episodeNumber(t)).padStart(2, '0');

/** "artist — title" style one-line description with no lyrics, comment or cover bytes (safe for diagnostics). */
export function describeTrack(t: TrackInfo | null | undefined): string {
  if (!t) return 'no track';
  const bits = [t.artist, t.title].filter(Boolean).join(' - ') || 'unknown track';
  const extra = [t.cover ? `cover ${t.cover.mime} ${t.cover.bytes.byteLength} B` : '', t.syncedLyrics ? `${t.syncedLyrics.length} timed lines` : '', t.lyrics ? 'lyrics' : ''].filter(Boolean).join(', ');
  return `r${t.revision} ${bits.slice(0, 80)}${extra ? ` (${extra})` : ''}`;
}

/** Tagged tempo for seeding an analysis: only a hint, and only when the analysis is not confident (`confidence` below 0.5). */
export function tempoHint(t: TrackInfo | null | undefined, analysisConfidence: number | null | undefined): number | null {
  if (!t || t.bpm === null) return null;
  return typeof analysisConfidence === 'number' && analysisConfidence >= 0.5 ? null : t.bpm;
}

// ------------------------------------------------------------------------------------------------ show params

/** Text params every show reads (src/show/protocol.ts ShowParams): the track as the cards print it. */
export interface TrackShowParams {
  bpm?: string; key?: string;
  title?: string; artist?: string; album?: string; albumArtist?: string; year?: string; genre?: string; composer?: string;
  /** Episode number, two digits. Always present. */
  episode: string;
  /** The subtitle tag; shows keep their own fixed subtitle line when it is absent. */
  subtitle?: string;
  trackNumber?: string; trackTotal?: string;
}

/** The show params of a track (absent fields stay absent so shows keep their neutral placeholders). */
export function trackShowParams(t: TrackInfo | null | undefined): TrackShowParams {
  const out: TrackShowParams = { episode: episodeLabel(t) };
  if (!t) return out;
  for (const k of ['title', 'artist', 'album', 'albumArtist', 'genre', 'composer', 'subtitle'] as const) { const v = t[k]; if (v) out[k] = v; }
  if (t.year !== null) out.year = String(t.year);
  if (t.trackNumber !== null) out.trackNumber = String(t.trackNumber);
  if (t.trackTotal !== null) out.trackTotal = String(t.trackTotal);
  if (t.bpm !== null) out.bpm = String(t.bpm);
  if (t.key) out.key = t.key;
  return out;
}

// ------------------------------------------------------------------------------------------------ native bridge

/**
 * The fields of a native `track` bridge message (docs/TRACK-INFO.md): `{"type":"track","title","artist","album","year","track",
 * "genre","duration","basename","cover":"data:image/...;base64,..."}`, any subset. The legacy `id` (song-map cache identity) is
 * handled by the host separately. A full path in `basename` is reduced to its last segment. Returns the host-layer fields and the
 * basename; cover data URLs are decoded here (bounded), anything else is ignored.
 */
export function parseBridgeTrack(message: Record<string, unknown>): { host: TrackFields; basename: string | null } {
  const host: TrackFields = {};
  const str = (k: string) => (typeof message[k] === 'string' ? (message[k] as string).slice(0, TRACK_LIMITS.lyrics) : undefined);
  for (const k of ['title', 'artist', 'album', 'albumArtist', 'subtitle', 'genre', 'composer', 'key', 'comment', 'lyrics'] as const) { const v = str(k); if (v !== undefined) (host as Record<string, unknown>)[k] = v; }
  if (message.year !== undefined) host.year = parseYear(message.year);
  const [n, total] = parseOrdinal(message.track ?? message.trackNumber);
  if (n !== undefined) host.trackNumber = n;
  if (total !== undefined) host.trackTotal = total;
  if (message.trackTotal !== undefined) { const [t] = parseOrdinal(message.trackTotal); if (t !== undefined) host.trackTotal = t; }
  if (typeof message.duration === 'number') host.duration = message.duration;
  if (message.bpm !== undefined) host.bpm = parseBpm(message.bpm);
  if (typeof message.cover === 'string') { const c = decodeDataUrl(message.cover); if (c) host.cover = c; }
  const raw = str('basename') ?? str('path-basename');
  return { host, basename: raw ? basenameOf(raw) : null };
}

/** An image data URL (base64) as cover bytes, or null. Bounded before decoding. */
export function decodeDataUrl(url: string): TrackCover | null {
  if (url.length > TRACK_LIMITS.coverUrl) return null;
  const m = /^data:(image\/[a-z+.-]{1,32});base64,([A-Za-z0-9+/=\s]+)$/i.exec(url);
  if (!m) return null;
  let bin: string;
  try { bin = atob(m[2]!.replace(/\s+/g, '')); } catch { return null; }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return validCover({ mime: m[1]!.toLowerCase(), bytes });
}
