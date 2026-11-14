import { BEATS_FROM_FADE, FADE_FROM_BEATS, TRANSITION_CUT } from './mpc-contract.ts';
import type { SetupSettings } from './mpc-setups.ts';
/**
 * Built-in playback defaults for the Command Center scene folder and for scene presets in general (docs/design/CONTRACT.md, owner directive B).
 * Static public data keyed by folder label: no titles, no counts, nothing derived from any private file. "Play folder" uses the row
 * when the user has no saved playback bundle for that folder. (The HUD pack rows left with the HUD engine, 2026-11-14.)
 *
 * A row names a preferred transition and a classic fallback. The preferred style may be one of the newer styles (16..32), which
 * a build only has when its transition list is long enough; `builtinDefault(label, styles)` picks the fallback otherwise, so a
 * default never selects a style that has no name or drawing code yet.
 */

/** Label of the sibling NERV root, which also ships a default (the same values as the NERV scene-set template). */
export const NERV_PUBLIC_LABEL = 'Command Center';
export const NERV_FOLDER_LABEL = NERV_PUBLIC_LABEL;
/** The catalog folder hint of the set the Player starts on. The browser lists it first under AVS > By source. */
export const STARTUP_FOLDER = 'REMASTERED';
/** Number of named transition styles a build ships today; the newer styles 16..32 arrive with the transition stream. */
export const CLASSIC_STYLES = 16;

// Fade timing indices of the contract: 0 seconds, 1 instant, 2 one beat, 3 two beats, 4 one bar, 5 two bars, 6 random.
type Fade = 0 | 1 | 2 | 3 | 4 | 5 | 6;
interface Row {
  readonly character: string;
  readonly sceneBars: number;          // bars per scene when the song clock is on
  readonly bars: 0 | 2 | 4 | 8 | 12;  // live Auto phrase when the clock is off
  readonly fade: Fade;
  readonly randomSet?: number;         // bit mask of the random fade choices (default all)
  readonly transition: number;         // preferred style
  readonly fallback: number;           // classic style used when the preferred one is not available yet
  readonly durationMs: number;         // seconds mode and no-tempo fallback
  readonly shuffle: boolean;
  readonly queue?: 0 | 1 | 2 | 3;      // manual queue quantization
}

/** Label of the default for a selection made only of scene presets that is not all NERV (for example a folder of shows). */
export const SCENE_SET_LABEL = 'Scene presets';
/** A selection of scene presets other than a pure NERV one: unhurried, shuffled crossfades (the values the all-HUD default had). */
const SCENE_SET_ROW: Row = { character: 'Every scene preset: shuffled one-bar crossfades on an eight-bar cycle.', sceneBars: 8, bars: 8, fade: 4, transition: 1, fallback: 1, durationMs: 2000, shuffle: true };
/** The Command Center scene folder: the same values as the scene-set template offered in the Setup Builder. */
const NERV_ROW: Row = { character: 'A curated scene set: eight-bar scenes with two-beat crossfades, in order.', sceneBars: 8, bars: 8, fade: 3, transition: 1, fallback: 1, durationMs: 1000, shuffle: false };

export interface BuiltinFolderDefault {
  readonly label: string;
  /** Neutral one-line description of the folder's character, shown in the folder detail pane. */
  readonly character: string;
  /** Bars per scene when the song clock is on. */
  readonly barsPerScene: number;
  /** A full playback bundle accepted by `parseSettings`. */
  readonly settings: SetupSettings;
}

/** The v2 fade fields are written only when they differ from their defaults (contract C-04), so a bundle stays valid for older parsers. */
function bundle(row: Row, styles: number): SetupSettings {
  const beats = BEATS_FROM_FADE[row.fade] ?? 0;
  const s: SetupSettings = {
    enabled: true, bars: row.bars, shuffle: row.shuffle, minimumRating: 0,
    transition: row.transition < styles ? row.transition : row.fallback,
    beats, durationMs: row.durationMs, keepOld: true, manualFade: true, autoFade: true,
  };
  if (row.fade !== FADE_FROM_BEATS[beats]) s.fadeTiming = row.fade;
  if (row.randomSet !== undefined && row.randomSet !== 31) s.fadeRandomSet = row.randomSet;
  if (row.queue) s.queueQuantize = row.queue;
  return Object.freeze(s);
}

/**
 * The built-in default for the NERV folder label or the scene-set label, or `null` for anything else. `styles` is the number of
 * named transition styles the build ships (`TRANSITIONS.length`); a preferred newer style falls back to a classic one below it.
 */
export function builtinDefault(label: string, styles: number = CLASSIC_STYLES): BuiltinFolderDefault | null {
  const row = label === NERV_FOLDER_LABEL ? NERV_ROW : label === SCENE_SET_LABEL ? SCENE_SET_ROW : null;
  if (!row) return null;
  const available = Number.isInteger(styles) && styles >= 1 ? styles : CLASSIC_STYLES;
  return Object.freeze({ label, character: row.character, barsPerScene: row.sceneBars, settings: bundle(row, available) });
}

/** Every label that has a built-in default, in browser order. */
export function builtinLabels(): readonly string[] { return [SCENE_SET_LABEL, NERV_FOLDER_LABEL]; }
