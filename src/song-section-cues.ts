import type { StructureMap } from './transition-structure.ts';
import { confidentStructure } from './transition-structure.ts';
import type { SceneClock } from './mpc-scene-clock.ts';
export const SECTION_CUES_KEY='aaavs.song.sectionCues';
export function sectionCueSetting():boolean {try{return localStorage.getItem(SECTION_CUES_KEY)==='1';}catch{return false;}}
export function setSectionCueSetting(on:boolean):void {try{localStorage.setItem(SECTION_CUES_KEY,on?'1':'0');}catch{}window.dispatchEvent(new Event('aaavs-section-cues'));}
const empty:readonly number[]=Object.freeze([]);
const cache=new WeakMap<object,WeakMap<object,readonly number[]>>();
/** Quantized candidates only. The scene clock enforces the current pattern's minimum span. */
export function songSectionCues(map:StructureMap|null,clock:SceneClock,on:boolean):readonly number[]{
  if(!on||!map||!confidentStructure(map))return empty;
  let clocks=cache.get(map);if(!clocks){clocks=new WeakMap();cache.set(map,clocks);}
  const known=clocks.get(clock);if(known)return known;
  const bpb=clock.clockGrid.beatsPerBar??4;
  const cues=[...new Set(map.sections.map(s=>clock.grid.timeAt(Math.round(clock.grid.beatAt(s.start)/bpb)*bpb)).filter(t=>Number.isFinite(t)&&t>clock.timing.offsetSeconds))].sort((a,b)=>a-b).slice(0,10000);
  clocks.set(clock,cues);return cues;
}
