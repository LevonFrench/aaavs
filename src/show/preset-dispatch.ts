import type { NervPlaybackFrame } from '../avs-worker-protocol.ts';
import type { NervPlateId } from '../shows/nerv/show-def.ts';
import type { ShowPreset } from '../show-preset.ts';
import { SHOW_DEFS } from '../shows/defs.ts';
import { SHOW_SCENES } from '../shows/scenes.ts';
import { NERV_SHOW } from '../shows/nerv/show-def.ts';
import { isShowId } from '../shows/defs.ts';
import { presetWindow, presetWindowFor, type PresetEntry, type WindowPlate } from './preset-window.ts';
import type { TimelineEntry } from './engine.ts';
export type ShowPresetEntry = Omit<PresetEntry, 'id'> & { readonly id: string };

/** The plate a clocked fade comes from (transitions v3): a NERV `previousScene`, or a show preset's `previousShow`/`previousPlate`.
 *  `show` is always set, so the worker builds the previous plate from its own show whatever the current preset's show is. */
export function previousPlateOf(clock: NervPlaybackFrame): WindowPlate | null {
  if (!(clock.blend !== undefined && clock.blend < 1)) return null;
  if (clock.previousScene !== undefined) return { def: NERV_SHOW, plate: clock.previousScene, show: 'nerv' };
  const show = clock.previousShow, plate = clock.previousPlate;
  return isShowId(show) && typeof plate === 'string' && SHOW_DEFS[show].plates[plate] ? { def: SHOW_DEFS[show], plate, show } : null;
}

export function showPresetWindow(clock: NervPlaybackFrame, selection: ShowPreset) {
  const previous = previousPlateOf(clock);
  // NERV from NERV (or from nothing): the original NERV window, keys unchanged
  if (selection.show === 'nerv' && (!previous || clock.previousScene !== undefined)) return presetWindow(clock, selection.plate as NervPlateId);
  if (selection.show === 'nerv') return presetWindowFor(clock, { def: NERV_SHOW, plate: selection.plate }, previous);
  // Any other show shares the exact scene clock (the window is timed like NERV's boot plate, then given the plate's own home bars).
  // Transitions v3: the clocked fade from the previous plate (NERV or any show) is composed here, by the incoming worker,
  // like NERV's own fades (src/transition-owner.ts says which side owns each fade).
  const w = previous ? presetWindowFor(clock, { def: NERV_SHOW, plate: 'boot' }, previous) : presetWindow({ ...clock, previousScene: undefined, blend: undefined }, 'boot');
  const home = SHOW_DEFS[selection.show].plates[selection.plate]!.home;
  const current: ShowPresetEntry = { ...w.current, id: selection.plate,
    key: `${selection.show}:${selection.plate}:${w.current.key}`,
    barMap: { ...w.current.barMap, homeStart: home[0], homeEnd: home[1], barOff: SHOW_DEFS[selection.show].barOff } };
  return { ...w, key: `${selection.show}:${selection.plate}:${selection.pack ?? ''}:${w.key}`, current, previous: w.previous };
}

/** A window entry as an engine timeline entry. An entry of another show (a previous plate, `entry.show`) gets that show's scene class and
 *  no pack (the host does not know the pack of a preset it no longer plays; its plates fall back to their default pack); a previous plate
 *  of the same show shares the current preset's pack. */
export function showPresetEntry(entry: ShowPresetEntry, selection: ShowPreset): TimelineEntry {
  const show = entry.show !== undefined && isShowId(entry.show) ? entry.show : selection.show, own = show === selection.show;
  const cls = SHOW_SCENES[show][entry.id];
  if (!cls) throw Error(`Unknown ${show} plate ${entry.id}`);
  return { ...entry, load: () => ({ default: cls }), params: { ...(own && selection.pack ? { pack: selection.pack } : {}), ...(entry.enterFull ? {enterFull:true} : {}) } };
}
