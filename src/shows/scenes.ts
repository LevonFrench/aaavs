// Scene classes by show id and plate id (GL): the show worker's registry.
import type { SceneClass } from '../show/scene.ts';
import type { ShowId } from './defs.ts';
import { NERV_SCENE_CLASSES } from './nerv/index.ts';
import { PIXEL_STAGE_SCENE_CLASSES } from './pixel-stage/index.ts';
import { CINEMA_SCENE_CLASSES } from './cinema/plates.ts';
import { VJ_SCENE_CLASSES } from './vj/plates.ts';
import { HAUL_SCENE_CLASSES } from './haul/plates.ts';
import { TYPE_WALL_SCENES } from './type-wall/plates.ts';
import { DESK_SCENE_CLASSES } from './night-desk/plates.ts';
export const SHOW_SCENES: Readonly<Record<ShowId, Readonly<Record<string, SceneClass>>>> = { nerv: NERV_SCENE_CLASSES, 'pixel-stage': PIXEL_STAGE_SCENE_CLASSES, cinema: CINEMA_SCENE_CLASSES, vj: VJ_SCENE_CLASSES, 'type-wall': TYPE_WALL_SCENES, haul: HAUL_SCENE_CLASSES, 'night-desk': DESK_SCENE_CLASSES };
