import type { SceneClass } from '../../show/scene.ts';
import Wake from './wake.ts';
import Orbit from './orbit.ts';
import Scope from './scope.ts';
import Survey from './survey.ts';
import Core from './core.ts';
import Jump from './jump.ts';
import Dock from './dock.ts';
import Cryo from './cryo.ts';
import Home from './home.ts';

export const HAUL_SCENE_CLASSES: Readonly<Record<string, SceneClass>> = { wake: Wake, orbit: Orbit, scope: Scope, survey: Survey, core: Core, jump: Jump, dock: Dock, cryo: Cryo, home: Home };
