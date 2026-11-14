/** Which show-owned transition a boundary uses (transitions v3, docs/design/TRANSITIONS-V3.md sections 3 and 4). Pure.
 *
 *  - Show-owned (diegetic): when both sides belong to the same show and that show supplies a transition (NERV: a CRT power-down and
 *    power-up; the pixel stage: a screen scroll).
 *  - Channel change: when the two sides belong to different shows, a short static/tuning interstitial (at most CHANNEL_SECONDS_MAX).
 * Like the song-structure rules they follow the selectors Random · all styles (31) and Smart random (32); a fixed style and the classic
 * Random keep exactly what they draw today. A hard cut on a drop downbeat (src/transition-structure.ts) still wins: it has no fade. */
import type { SceneTransitionId } from './scene-transitions.ts';
import { STRUCTURE_SELECTORS } from './transition-structure.ts';

/** The transition each show supplies (kept here rather than in the shows' own definitions, which other work owns). */
export const SHOW_TRANSITIONS: Readonly<Record<string, SceneTransitionId>> = Object.freeze({ nerv: 'crt', 'pixel-stage': 'scroll' });
/** Longest channel-change interstitial, seconds: a tuning flicker, not a scene of its own. */
export const CHANNEL_SECONDS_MAX = .75;

/** Catalog fields the rule reads (src/avs/local-collection.ts LocalAvsPreset). */
export interface ShowSide { readonly kind?: string; readonly show?: string }
/** The show a catalog row belongs to: NERV presets are the NERV show, show presets name theirs; AVS presets belong to none. */
export function showOfRow(row: ShowSide | null | undefined): string | null {
  if (row?.kind === 'nerv') return 'nerv';
  if (row?.kind === 'show' && typeof row.show === 'string') return row.show;
  return null;
}
/** Whether a change goes from one show to another. */
export function isChannelChange(previous: ShowSide | null | undefined, next: ShowSide | null | undefined): boolean {
  const a = showOfRow(previous), b = showOfRow(next);
  return a !== null && b !== null && a !== b;
}
/** The show-owned transition of a change, or null (the stored style then applies). */
export function sceneTransitionFor(previous: ShowSide | null | undefined, next: ShowSide | null | undefined, requested: number): SceneTransitionId | null {
  if (!STRUCTURE_SELECTORS.has(requested)) return null;
  const a = showOfRow(previous), b = showOfRow(next);
  if (a === null || b === null) return null;
  if (a !== b) return 'static';
  return SHOW_TRANSITIONS[a] ?? null;
}
/** A fade length limited for a channel change (beats scale with it). */
export function channelLength(previous: ShowSide | null | undefined, next: ShowSide | null | undefined, requested: number, seconds: number, beats: number): { seconds: number; beats: number } {
  if (!STRUCTURE_SELECTORS.has(requested) || !isChannelChange(previous, next) || !(seconds > CHANNEL_SECONDS_MAX)) return { seconds, beats };
  return { seconds: CHANNEL_SECONDS_MAX, beats: beats * CHANNEL_SECONDS_MAX / seconds };
}
