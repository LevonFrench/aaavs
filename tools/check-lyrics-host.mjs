import assert from 'node:assert/strict';import {boot} from './host-harness.mjs';
let checks=0;const eq=(a,b)=>{assert.deepStrictEqual(a,b);checks++;},ok=c=>{assert.ok(c);checks++;};
const map={version:1,duration:20,bpm:120,fps:20,beats:Array.from({length:40},(_,i)=>i*.5),downbeats:Array.from({length:10},(_,i)=>i*2),sections:[{name:'verse',role:'groove',start:0,end:8,energy:.3},{name:'drop',role:'drop',start:8,end:20,energy:.8}],features:Object.fromEntries(['rms','vocal','low','mid','high','drums','bass','other'].map(k=>[k,Array(400).fill(.6)])),onsets:{vocal:[[1.03,1],[9.03,1]],kick:[],snare:[],hat:[]},confidence:{tempo:1,downbeat:1,sections:1},approximations:[]};
const lyric=[{text:'Paper satellites rise',start:1,end:4},{text:'Paper satellites rise',start:9,end:12}];
const previousStorage=globalThis.localStorage;
try{
 for(const name of ['avs 0','NERV magi','stage select']){
  globalThis.localStorage={getItem:key=>key==='aaavs.lyrics.overlay'?'1':null};const env=await boot([name],{transition:0},{songMap:map});
  const tracks=globalThis.window.aaavsTracks,token=tracks.open('Paper Satellites.flac');tracks.setSidecar(token,{syncedLyrics:lyric});
  await env.audio(1.5,false);ok(env.lyrics.length>0);const first=env.lyrics.at(-1);eq(first.layout.role,'verse');eq(first.text,lyric[0].text);
  await env.audio(9.5,false);eq(env.lyrics.at(-1).layout.role,'drop');eq(env.lyrics.at(-1).layout.repeat,1);
  await env.audio(1.5,false);eq(env.lyrics.at(-1),first);
 }
 globalThis.localStorage={getItem:()=>null};const off=await boot(['avs 0'],{transition:0},{songMap:map});const tracks=globalThis.window.aaavsTracks,token=tracks.open('Paper Satellites.flac');tracks.setSidecar(token,{syncedLyrics:lyric});await off.audio(1.5,false);eq(off.lyrics.length,0);
}finally{if(previousStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=previousStorage;}
console.log(`lyrics shared host: ${checks} assertions (AVS/NERV/show, off default, paused seeks)`);
