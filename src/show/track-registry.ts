/** The show worker's current track (docs/TRACK-INFO.md): the latest `show-track` message (src/show/protocol.ts), held in memory only.
 *
 *  The worker reads a snapshot when a plate window starts (`showTrack()`), so a plate on screen never changes its texts or lyrics
 *  mid-animation. Revisions only move forward: an older message than the one held is ignored. Lines are normalised again with
 *  track-info, and lines without word timing get words spread over the line, so the engine's karaoke queries (Lyrics) work on any
 *  source. Nothing here logs or persists track data. */
import { normalizeTimedLines, type TimedLine } from '../track-info.ts';
import type { ShowTrackMessage } from './protocol.ts';
import { Lyrics } from './lyrics.ts';
import type { TimelineEntry } from './engine.ts';

export interface ShowTrack {
  /** Host track revision; -1 before any message. */
  readonly revision: number;
  /** Card texts (src/track-info.ts trackShowParams). Empty before any message. */
  readonly params: Readonly<Record<string, string>>;
  readonly lines: readonly TimedLine[] | null;
  readonly cover: { readonly mime: string; readonly bytes: Uint8Array } | null;
}

const NONE: ShowTrack = { revision: -1, params: {}, lines: null, cover: null };
let current: ShowTrack = NONE;
let lyricsCache: { revision: number; lyrics: Lyrics } | null = null;

/** Store a validated `show-track` message. Returns whether it replaced the held track. */
export function receiveShowTrack(m: ShowTrackMessage): 'applied' | 'stale' {
  if (m.generation <= current.revision) return 'stale';
  const lines = normalizeTimedLines(m.lyrics ?? null);
  current = { revision: m.generation, params: Object.freeze({ ...m.params }), lines, cover: m.cover ? { mime: m.cover.mime, bytes: new Uint8Array(m.cover.bytes) } : null };
  return 'applied';
}

/** The latest track (a snapshot: hold it for a plate window). */
export const showTrack = (): ShowTrack => current;

/** Forget the track (checks). */
export function resetShowTrack() { current = NONE; lyricsCache = null; }

/** Word timing for a line that has none: its words spread over the line in proportion to their length. */
function spreadWords(l: TimedLine): { w: string; start: number; end: number }[] {
  const tokens = l.text.split(/\s+/).filter(Boolean);
  const total = tokens.reduce((n, w) => n + w.length + 1, 0) || 1, span = Math.max(0, l.end - l.start);
  let at = l.start;
  return tokens.map((w) => { const d = (span * (w.length + 1)) / total, word = { w, start: at, end: at + d }; at += d; return word; });
}

/** The Lyrics data (src/show/lyrics.ts) of timed lines: every line has words. */
export function lyricsData(lines: readonly TimedLine[] | null): { lines: { text: string; start: number; end: number; words: { w: string; start: number; end: number }[] }[] } {
  return { lines: (lines ?? []).map((l) => ({ text: l.text, start: l.start, end: l.end, words: l.words?.length ? l.words.map((w) => ({ ...w })) : spreadWords(l) })) };
}

/** The engine Lyrics of a track (one object per revision: scenes built in the same window share it). */
export function trackLyrics(t: ShowTrack = current): Lyrics {
  if (lyricsCache?.revision !== t.revision) lyricsCache = { revision: t.revision, lyrics: new Lyrics(lyricsData(t.lines)) };
  return lyricsCache.lyrics;
}

/** A timeline entry with the track's params under its own (the entry's params win: a still renderer's explicit title, a pack).
 *  `rekey`: the track revision joins the key, so an engine holding the entry's scene builds a fresh one (the show dialect's plan;
 *  the preset dialect rebuilds its window anyway and renders by the window's key). */
export function withTrack(e: TimelineEntry, t: ShowTrack = current, rekey = false): TimelineEntry {
  if (t.revision < 0) return e;
  return { ...e, ...(rekey ? { key: `${e.key ?? e.id}#t${t.revision}` } : {}), params: { ...t.params, ...(e.params ?? {}) } };
}

/** The show dialect's timeline after a newer track arrived, at song time `t`: every planned plate gets the track (rekeyed, so it is
 *  rebuilt) except one on screen (within a second of `t`) that is still showing an older track: it keeps its scene until it is off
 *  screen, so nothing changes mid-animation. `complete` is false while such a plate remains (call again on a later frame). */
export function retrackEntries(planned: readonly TimelineEntry[], current: readonly TimelineEntry[], next: ShowTrack, t: number): { entries: TimelineEntry[]; complete: boolean } {
  let complete = true;
  const entries = planned.map((e, i) => {
    const want = withTrack(e, next, true), have = current[i];
    if (have && have.key !== want.key && t + 1 >= e.start && t - 1 < e.end) { complete = false; return have; }
    return have && have.key === want.key ? have : want;
  });
  return { entries, complete };
}
