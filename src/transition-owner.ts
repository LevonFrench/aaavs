/** Who composes a clocked fade (transitions v3, docs/design/TRANSITIONS-V3.md section 1).
 *
 * A scene-clock boundary fades from the previous preset to the next one on the absolute clock, so a seek into the fade (playing or
 * paused) must show the same frame. Exactly one side composes each fade:
 *  - the incoming WORKER, when it can render the previous plate itself from media time: the show engine renders NERV and show plates
 *    of any show (src/show/preset-dispatch.ts), the Canvas2D NERV worker renders NERV plates;
 *  - the HOST compositor (src/mpc-host.ts) for every other pair (anything with an AVS preset):
 *    it keeps the outgoing preset's worker, draws the transition at the clock's fade progress and, after a seek into the fade, reloads
 *    the previous preset as the outgoing plate.
 * Pure: the host and the checks share it, so the worker message and the host compositor never both decline (a clocked change between show presets once lost its fade). */

import type { NervSceneId } from './nerv-scenes.ts';

/** The catalog fields this rule reads (src/avs/local-collection.ts LocalAvsPreset). */
export interface FadeSide { readonly kind?: string; readonly scene?: NervSceneId; readonly show?: string; readonly plate?: string }
export type FadeOwner = 'worker' | 'host';

const kindOf = (side: FadeSide | null | undefined): 'avs' | 'nerv' | 'show' => side?.kind === 'nerv' || side?.kind === 'show' ? side.kind : 'avs';

/** The owner of a clocked fade from `previous` to `next`. `nextOnShowEngine`: the incoming preset runs on the show engine
 *  (always for show presets; for NERV unless the device chose the Canvas2D renderer). */
export function clockFadeOwner(previous: FadeSide | null | undefined, next: FadeSide | null | undefined, nextOnShowEngine: boolean): FadeOwner {
  const p = kindOf(previous), n = kindOf(next);
  const nervPlate = p === 'nerv' && typeof previous?.scene === 'string', showPlate = p === 'show' && typeof previous?.show === 'string' && typeof previous?.plate === 'string';
  if (n === 'show' || (n === 'nerv' && nextOnShowEngine)) return nervPlate || showPlate ? 'worker' : 'host';
  if (n === 'nerv') return nervPlate ? 'worker' : 'host';
  return 'host';
}

/** The wire fields naming the previous plate for a worker-owned fade into a NERV or show preset (src/avs-worker-protocol.ts). */
export function previousPlateFields(previous: FadeSide | null | undefined): { previousScene?: NervSceneId; previousShow?: string; previousPlate?: string } {
  if (previous?.kind === 'nerv' && typeof previous.scene === 'string') return { previousScene: previous.scene };
  if (previous?.kind === 'show' && typeof previous.show === 'string' && typeof previous.plate === 'string') return { previousShow: previous.show, previousPlate: previous.plate };
  return {};
}
