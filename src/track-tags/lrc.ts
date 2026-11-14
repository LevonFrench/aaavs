/** LRC lyrics (AAAVS, docs/TRACK-INFO.md): `[mm:ss.xx]text` lines, several stamps per line, `[offset:±ms]`, the ID tags
 *  `[ti:] [ar:] [al:] [length:]`, and enhanced LRC word timing `<mm:ss.xx>word <mm:ss.xx>word`. Pure and bounded: at most
 *  TRACK_LIMITS.lines * 2 stamped lines are read, text is cleaned by track-info's normalizeTimedLines. */
import { normalizeTimedLines, TRACK_LIMITS, type TimedLine } from '../track-info.ts';

export interface LrcResult {
  /** Normalised timed lines (sorted, closed, bounded), with `words` when the file had word stamps. */
  readonly lines: readonly TimedLine[];
  /** Plain text of the lyrics (stamps removed), one line per sung line. */
  readonly text: string;
  readonly title?: string;
  readonly artist?: string;
  readonly album?: string;
  /** `[offset:]` in milliseconds, already applied to every stamp (positive = lyrics earlier, as the format defines). */
  readonly offsetMs: number;
}

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/y;
const WORD = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const ID_TAG = /^\[(ti|ar|al|offset|length|by|re|ve|au|#):([^\]]*)\]\s*$/i;

/** Seconds of an `mm:ss.xx` stamp (`xx` read as a decimal fraction: .5 = 500 ms, .05 = 50 ms, .005 = 5 ms), or NaN. */
function seconds(mm: string, ss: string, frac: string | undefined): number {
  const s = Number(ss);
  if (s >= 60) return NaN;
  return Number(mm) * 60 + s + (frac ? Number(frac) / 10 ** frac.length : 0);
}

/** Whether a text is LRC: at least one `[mm:ss.xx]` stamp at the start of a line. */
export function isLrc(text: string): boolean {
  return /(?:^|\n)\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(text.slice(0, 64 * 1024));
}

/** Parse LRC text, or null when it has no timed line. Never throws. */
export function parseLrc(input: string): LrcResult | null {
  if (typeof input !== 'string') return null;
  const src = input.slice(0, TRACK_LIMITS.lyrics * 4).replace(/^\ufeff/, '');
  let offsetMs = 0;
  const meta: { title?: string; artist?: string; album?: string } = {};
  const raw: { start: number; text: string; words?: { w: string; start: number; end: number }[] }[] = [];
  const plain: string[] = [];
  for (const line of src.split(/\r\n?|\n/)) {
    if (raw.length >= TRACK_LIMITS.lines * 2) break;
    const t = line.trim();
    if (!t) continue;
    const id = ID_TAG.exec(t);
    if (id) {
      const k = id[1]!.toLowerCase(), v = id[2]!.trim();
      if (k === 'offset') { const n = Number.parseInt(v, 10); if (Number.isFinite(n) && Math.abs(n) <= 600000) offsetMs = n; }
      else if (k === 'ti' && v) meta.title = v; else if (k === 'ar' && v) meta.artist = v; else if (k === 'al' && v) meta.album = v;
      continue;
    }
    // one or more leading stamps: [00:12.00][01:30.50]text
    const starts: number[] = [];
    STAMP.lastIndex = 0;
    let at = 0, m: RegExpExecArray | null;
    while ((m = STAMP.exec(t))) { const s = seconds(m[1]!, m[2]!, m[3]); if (Number.isFinite(s)) starts.push(s); at = STAMP.lastIndex; }
    if (!starts.length) continue;
    const body = t.slice(at);
    // enhanced LRC: <mm:ss.xx>word <mm:ss.xx>word ... (a trailing stamp closes the last word)
    let words: { w: string; start: number; end: number }[] | undefined;
    const stamps = [...body.matchAll(WORD)];
    if (stamps.length) {
      words = [];
      for (let i = 0; i < stamps.length && words.length < 200; i++) {
        const s = stamps[i]!, start = seconds(s[1]!, s[2]!, s[3]);
        const next = stamps[i + 1];
        const text = body.slice(s.index! + s[0].length, next ? next.index : body.length).trim();
        const end = next ? seconds(next[1]!, next[2]!, next[3]) : NaN;
        if (text && Number.isFinite(start)) words.push({ w: text, start, end: Number.isFinite(end) && end >= start ? end : start + 0.5 });
      }
    }
    const text = body.replace(WORD, '').replace(/\s+/g, ' ').trim();
    plain.push(text);
    for (const s of starts) {
      // words belong to the first stamp of a line; repeated stamps (a chorus) shift them by the difference
      const shift = s - starts[0]!;
      raw.push({ start: s, text, ...(words?.length ? { words: words.map((w) => ({ w: w.w, start: w.start + shift, end: w.end + shift })) } : {}) });
    }
  }
  if (!raw.length) return null;
  const off = offsetMs / 1000;
  const shifted = raw.map((r) => ({ ...r, start: r.start - off, ...(r.words ? { words: r.words.map((w) => ({ ...w, start: w.start - off, end: w.end - off })) } : {}) }))
    .map((r) => (r.start < 0 ? { ...r, start: 0 } : r));
  const lines = normalizeTimedLines(shifted);
  if (!lines) return null;
  return { lines, text: plain.filter(Boolean).join('\n'), offsetMs, ...meta };
}

/** Fields of a lyrics value from a tag (ID3 USLT, Vorbis LYRICS, MP4 ©lyr, APE Lyrics): LRC text gives synced lines and its
 *  plain text; anything else is unsynced lyrics. */
export function lyricsFields(text: string | null | undefined): { lyrics?: string; syncedLyrics?: readonly TimedLine[] } {
  if (typeof text !== 'string' || !text.trim()) return {};
  if (isLrc(text)) { const lrc = parseLrc(text); if (lrc) return { syncedLyrics: lrc.lines, ...(lrc.text ? { lyrics: lrc.text } : {}) }; }
  return { lyrics: text };
}
