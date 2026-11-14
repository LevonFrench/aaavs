// Show definitions by id (pure data, no GL): what planShow() needs to plan a show on any song map. The still renderer plans with these in
// Node; the show worker pairs them with the scene classes (src/shows/scenes.ts).
import type { ShowDef } from '../show/plan.ts';
import { NERV_SHOW } from './nerv/show-def.ts';
import { PIXEL_STAGE_SHOW } from './pixel-stage/show-def.ts';
import { CINEMA_SHOW } from './cinema/show-def.ts';
import { VJ_SHOW } from './vj/show-def.ts';
import { HAUL_SHOW } from './haul/show-def.ts';
import { TYPE_WALL_SHOW } from './type-wall/show-def.ts';
import { DESK_SHOW } from './night-desk/show-def.ts';
export const SHOW_IDS = ['nerv', 'pixel-stage', 'cinema', 'vj', 'type-wall', 'haul', 'night-desk'] as const;
export type ShowId = typeof SHOW_IDS[number];
export const SHOW_DEFS: Readonly<Record<ShowId, ShowDef>> = { nerv: NERV_SHOW, 'pixel-stage': PIXEL_STAGE_SHOW, cinema: CINEMA_SHOW, vj: VJ_SHOW, 'type-wall': TYPE_WALL_SHOW, haul: HAUL_SHOW, 'night-desk': DESK_SHOW };
export const isShowId = (x: unknown): x is ShowId => typeof x === 'string' && (SHOW_IDS as readonly string[]).includes(x);
