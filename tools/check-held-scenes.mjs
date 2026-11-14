import assert from 'node:assert/strict';import {build} from 'esbuild';
const out=await build({stdin:{contents:"export {presetWindow,presetWindowFor} from './src/show/preset-window.ts';export {LiveAudioData} from './src/show/live.ts';export {Engine} from './src/show/engine.ts';export {retrackEntries} from './src/show/track-registry.ts';",resolveDir:process.cwd(),loader:'ts'},bundle:true,write:false,format:'esm',platform:'node'});
const {presetWindow,presetWindowFor,LiveAudioData,Engine,retrackEntries}=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].text).toString('base64'));
let key='',setAudio=0,releases=0,live,entry;
for(let time=0;time<=40;time+=.25){const w=presetWindow({time,localTime:time,progress:Math.min(1,time/8),sceneStart:0,sceneEnd:8,bpm:120,seed:1,grid:{bpm:120,offset:0,beatsPerBar:4}},'radar');if(key!==w.key){key=w.key;setAudio++;releases++;live=new LiveAudioData(w.live);entry={...w.current};}else{live.extend(w.live);entry.end=w.current.end;}assert.equal(entry.storyEnd,8);assert(entry.end>time);}
assert.equal(setAudio,1);assert.equal(releases,1);assert(live.duration>=40);
const unclockedKeys = new Set();
for (let time=0;time<=40;time+=.25) {
 const w=presetWindowFor({time,localTime:time,progress:(time%16)/16,bpm:120,seed:1}, {def:{barOff:0,plates:{fixture:{home:[0,8]}}},plate:'fixture'}, null);
 unclockedKeys.add(w.key);assert.equal(w.current.storyEnd,16);assert.ok(w.current.end>time);
}
assert.equal(unclockedKeys.size,1,'cyclic host progress never rebuilds an unclocked held plate');
const bounded = new LiveAudioData({duration:3600,bpm:120,firstBeat:0,maxSeconds:3600});
assert.ok(bounded.wave.length <= (1200*bounded.waveRate+1)*2,'initial live allocation respects the 20-minute cap');
const scene={dispose(){throw Error('stable scene released');}};const stable={id:'radar',key:'stable',start:0,end:100,load(){throw Error('stable scene rebuilt');}};
const fake={loaded:new Map([['stable',{entry:stable,scene,lastT:42}]]),timeline:[stable],lastT:42};
await Engine.prototype.setTimeline.call(fake,[{...stable,end:120}]);assert.equal(fake.lastT,42);assert.equal(fake.loaded.size,1);
const old={...stable,key:'stable#t1'},next={revision:2,params:{},lines:null};const r=retrackEntries([stable],[old],next,2);assert.equal(r.entries[0],old);assert.equal(r.complete,false);
console.log('held scenes: PASS (16-bar hold: one setAudio/release; stable path span and timeline clock)');
