import type { ShowDef } from '../../show/plan.ts';
export const TYPE_WALL_PLATES=['pulse-wall','drift','horizons','flow-network'] as const;
/** Preset-only variants: the effects and layouts the four plates never use. Not in the director's roles. */
export const TYPE_WALL_VARIANTS=['vortex-tunnel','glitch-broadcast','plasma-tunnel','horizon-glitch'] as const;
export const TYPE_WALL_ALL=[...TYPE_WALL_PLATES,...TYPE_WALL_VARIANTS] as const;
export const TYPE_WALL_SHOW:ShowDef={barOff:0,plates:Object.fromEntries(TYPE_WALL_ALL.map(id=>[id,{home:[0,8] as [number,number]}])),roles:{intro:['pulse-wall'],groove:['drift','horizons','flow-network'],build:['pulse-wall','drift'],drop:['pulse-wall','flow-network'],break:['horizons','flow-network'],breakdown:['horizons','flow-network'],outro:['horizons']},intro:'pulse-wall',outro:'horizons',maxBars:{drop:8}};
