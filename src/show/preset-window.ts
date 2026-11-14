// NERV presets on the show engine (AAAVS): from the host's NERV playback clock (src/avs-worker-protocol.ts
// NervPlaybackFrame) to the live analysis window and timeline entries the show worker renders.
//
// A .nerv preset names one plate. The host plays it for a scene window [sceneStart, sceneEnd) on its own beat grid
// (the saved clock grid, else the legacy tempo counted from the scene start) and may be crossfading from the previous
// plate. There is no song map in this path yet, so the analysis is the live fallback (live.ts) over a window around the
// scene, and each plate's home bars are mapped onto its scene window (bar-map.ts) so its story resolves on the
// scene's last bar, exactly as planShow() does for a whole song.
//
// presetWindow() is pure; the worker rebuilds the engine's analysis and timeline only when the returned key changes
// (a new scene, a new grid, a new previous plate, or playback running past the scene end by another bar).
import type { NervPlaybackFrame } from '../avs-worker-protocol.ts';
import { compileClockGrid } from '../mpc-beat-grid.ts';
import { beatsPerBarOf } from '../song-map/meter.ts';
import { NERV_SHOW, type NervPlateId } from '../shows/nerv/show-def.ts';
import type { BarMap } from './bar-map.ts';
import { liveSongMap, type LiveClock } from './live.ts';
import { barIndexAt } from './plan.ts';

export interface PresetEntry {
  readonly id: NervPlateId;
  /** AAAVS (transitions v3): the show of this plate when it is not the window's own show (a previous plate from another show). */
  readonly show?: string;
  readonly key: string;
  readonly start: number;
  readonly end: number;
  readonly storyEnd?: number;
  readonly enterFull?: boolean;
  readonly barMap: BarMap;
}

export interface PresetWindow {
  /** Changes whenever the analysis window or the timeline must be rebuilt. */
  readonly key: string;
  readonly live: LiveClock;
  readonly current: PresetEntry;
  /** The plate being crossfaded from, while clock.blend < 1. */
  readonly previous: PresetEntry | null;
  readonly bpm: number;
}

const clampBpm = (b: number) => Math.min(400, Math.max(20, Number.isFinite(b) ? b : 120));
const fix = (x: number) => x.toFixed(4);

/** The plates of a show as the window needs them (src/show/plan.ts ShowDef, or NERV_SHOW). */
export interface WindowShow { readonly barOff: number; readonly plates: Readonly<Record<string, { readonly home: readonly [number, number] } | undefined>> }
/** A plate of a show: what a window renders, or crossfades from. `show` is set only when it differs from the window's show. */
export interface WindowPlate { readonly def: WindowShow; readonly plate: string; readonly show?: string }

function entry(def: WindowShow, id: string, start: number, end: number, downbeats: readonly number[], tag: string, show?: string): PresetEntry {
  const plate = def.plates[id];
  if (!plate) throw new Error(`unknown plate ${id}`);
  const a = Math.round(barIndexAt(downbeats, start));
  const b = Math.max(a + 1, Math.round(barIndexAt(downbeats, end)));
  return {
    id: id as NervPlateId, start, end, key: `${tag}:${show ? `${show}:` : ''}${id}@${fix(start)}-${fix(end)}`, ...(show ? { show } : {}),
    barMap: { barOff: def.barOff, homeStart: plate.home[0], homeEnd: plate.home[1], songStart: a, songEnd: b },
  };
}

/** A NERV preset's window: the previous plate is `clock.previousScene` (a NERV plate) while it fades. */
export function presetWindow(clock: NervPlaybackFrame, plate: NervPlateId): PresetWindow {
  const blending = clock.previousScene !== undefined && clock.blend !== undefined && clock.blend < 1;
  return presetWindowFor(clock, { def: NERV_SHOW, plate }, blending ? { def: NERV_SHOW, plate: clock.previousScene as string } : null);
}

/** AAAVS (transitions v3): the window of any show's plate, crossfading from `previous` (any show's plate, or null) while
 *  clock.blend < 1. presetWindow() is this function for NERV; its keys and entries are unchanged. */
export function presetWindowFor(clock: NervPlaybackFrame, current: WindowPlate, previous: WindowPlate | null): PresetWindow {
  const plate = current.plate;
  const grid = compileClockGrid(clock.grid ?? null);
  const start = clock.sceneStart ?? clock.time - clock.localTime;
  const bpm = clampBpm(grid ? grid.bpmAt(start) : clock.bpm);
  const perBar = grid && clock.grid ? beatsPerBarOf(clock.grid.beatsPerBar) : 4; // the host clock grid's meter (song-map/meter.ts)
  const bar = (perBar * 60) / bpm;
  // the beat phase: the saved grid's offset, else the legacy derivation (beats counted from the scene start)
  const firstBeat = grid && clock.grid ? clock.grid.offset : start;
  const home = current.def.plates[plate]!.home, homeBars = home[1] - home[0];
  let end = clock.sceneEnd ?? start + homeBars * bar;
  if (!(end > start + 0.25)) end = start + homeBars * bar;
  const storyEnd = end;
  // Hold coverage extends while scene identity and its authored path span stay fixed.
  if (clock.time >= end) end += (Math.floor((clock.time - end) / bar) + 1) * bar;

  const blending = !!previous && clock.blend !== undefined && clock.blend < 1;
  let pStart = start, pEnd = start;
  const prevId = blending ? previous!.plate : null;
  if (prevId) {
    const ph = previous!.def.plates[prevId]!.home;
    pEnd = clock.previousSceneEnd ?? start;
    pStart = clock.previousSceneStart ?? pEnd - (ph[1] - ph[0]) * bar;
    if (!(pEnd > pStart + 0.25)) pStart = pEnd - (ph[1] - ph[0]) * bar;
  }
  // the previous plate keeps rendering through the fade (its clock may run past its own end)
  const fade = clock.fadeSeconds ?? (clock.transitionBeats ?? 4) * (60 / bpm);
  const pEntryEnd = Math.max(pEnd, start) + fade + bar;

  const origin = Math.max(0, Math.min(start, prevId ? pStart : start) - 2 * bar);
  const duration = Math.max(end, prevId ? pEntryEnd : end) + 4 * bar;
  const live: LiveClock = { duration, bpm, firstBeat, origin, maxSeconds: duration - origin, beatsPerBar: perBar };
  const d = liveSongMap(live).downbeats;
  const original = entry(current.def, plate, start, storyEnd, d, 'cur', current.show);
  const cur = {...original,end,storyEnd,...(clock.enterFull?{enterFull:true,key:`${original.key}:full`}:{})};
  const prev = prevId ? entry(previous!.def, prevId, pStart, pEnd, d, 'prev', previous!.show) : null;
  // the previous entry's window is its scene; its timeline entry stays on screen through the fade
  const back = prev ? { ...prev, end: pEntryEnd } : null;
  const key = [cur.key, back?.key ?? '-', fix(bpm), fix(firstBeat), fix(origin), perBar].join('|');
  return { key, live, current: cur, previous: back, bpm };
}
