import assert from 'node:assert/strict';import {build} from 'esbuild';
const b=await build({stdin:{contents:`export {compileSceneClock} from './src/mpc-scene-clock.ts';export {songSectionCues,sectionCueSetting} from './src/song-section-cues.ts';export {structureStyle,dropBoundary} from './src/transition-structure.ts';export {planShow} from './src/show/plan.ts';export {HAUL_SHOW} from './src/shows/haul/show-def.ts';export {analyzeSections} from './src/song-map/sections.ts';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,format:'esm',write:false});
const {compileSceneClock,songSectionCues,sectionCueSetting,structureStyle,dropBoundary,planShow,HAUL_SHOW,analyzeSections}=await import(`data:text/javascript;base64,${Buffer.from(b.outputFiles[0].text).toString('base64')}`);
assert.equal(sectionCueSetting(),false);
const timing={version:1,enabled:true,bpm:120,offsetSeconds:0,barsPerScene:8,seed:2},clock=compileSceneClock(timing),order=[0,1,2];
const map={bpm:120,duration:80,beats:[],downbeats:Array.from({length:41},(_,i)=>i*2),confidence:{tempo:.9,downbeat:.9,sections:.9},sections:[{role:'groove',start:0,end:20.1},{role:'build',start:20.1,end:42},{role:'drop',start:42,end:80}]};
const cues=songSectionCues(map,clock,true);assert.deepEqual(cues,[20,42]);
for(let t=0;t<120;t+=.125){assert.deepEqual(clock.at(t,order,false,[],undefined,{sectionCues:songSectionCues(map,clock,false)}),clock.at(t,order,false));}
assert.equal(clock.at(20,order,false,[],undefined,{sectionCues:cues}).start,20);
assert.equal(clock.at(42,order,false,[],undefined,{sectionCues:cues}).start,42);
const hooks={sectionCues:[8,20,24,42]};
for(let t=0;t<120;t+=.125){const f=clock.at(t,order,false,[],{timing:4,anchor:0},hooks);assert(f.duration>=16-1e-8);assert.equal(f.start%2,0);const again=clock.at(t,order,false,[],{timing:4,anchor:0},hooks);assert.deepEqual(f,again);}
const low={...map,confidence:{tempo:.9,downbeat:.9,sections:.2}};assert.deepEqual(songSectionCues(low,clock,true),[]);assert(!dropBoundary(low,42));assert.notEqual(structureStyle(low,32,2,42).reason,'drop-cut');
assert(planShow(low,HAUL_SHOW).every(p=>p.role!=='drop'&&!p.params.enterFull));
console.log('PASS song-section cues: OFF exact, ON quantized and spaced, seeks replay, low confidence skips cues/drops');

// Absolute floors: silence and drumless material cannot promote tiny relative steps to drops.
for(const kind of ['silence','drumless','quiet-steps']){
 const duration=64,fps=4,n=duration*fps;
 const features=Object.fromEntries(['rms','low','mid','high','vocal','drums','bass','other'].map(k=>[k,new Float32Array(n)]));
 if(kind!=='silence')for(let f=0;f<n;f++){
   const level=kind==='quiet-steps'?.08+.1*(Math.floor(f/(16*fps))%2):.12;
   for(const k of ['rms','low','mid','high','other'])features[k][f]=level;
   features.drums[f]=kind==='drumless'?.01:.1;features.bass[f]=.1;
 }
 const result=analyzeSections({fps,duration,islands:[[0,n]],downbeats:Array.from({length:33},(_,i)=>i*2),features,kicks:[],snares:[],hats:[],spec:new Uint8Array(n*76),specStride:76,chromaOffset:64,downbeatConfidence:1,trackFrames:n});
 assert(result.sections.length>0,'default role covers the island');
 assert(result.sections.every(s=>typeof s.role==='string'&&s.role!=='drop'),'absolute energy floor prevents quiet drops');
 if(kind==='drumless'||kind==='silence')assert(result.sections.every(s=>s.role!=='build'&&s.role!=='groove'),'drumless relative peak is not drum-driven');
}
console.log('PASS section role floors: silence, drumless and quiet 0.1 energy steps');
