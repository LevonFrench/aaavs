import assert from 'node:assert/strict';import {boot} from './host-harness.mjs';
const saved=globalThis.localStorage;globalThis.localStorage={getItem:key=>key==='aaavs.lyrics.overlay'?'1':null};
try{
 for(const preset of ['avs 0','NERV magi','stage select']){
  const env=await boot([preset],{transition:1},{noSetup:true});const tracks=window.aaavsTracks;
  const token=tracks.open(null);tracks.setBridge({title:'Paper Satellites',artist:'Fixture',album:'Album',duration:120});
  tracks.setSidecar(token,{syncedLyrics:[{text:'Paper satellites rise',start:10,end:14}]});tracks.setPlayback({progress:10,duration:120,playing:true,at:50,trackStart:50,offset:-.042});
  for(let position=50;position<52.0;position+=.1){env.msg({type:'audio',live:true,playing:true,position,epoch:2,frames:[],pcm:new Float32Array(1152)});await env.flush();await env.tick(2);}
  assert.ok(env.lyrics.some(l=>l.text==='Paper satellites rise'),'Spotify lyric position is independent of capture time for '+preset);
  assert.ok(globalThis.titleLog.some(c=>c.title==='Paper Satellites'&&c.opacity>0),'live title card with fixed transition for '+preset);
  tracks.open(null);tracks.setBridge({title:'Second Track',artist:'Fixture'});tracks.setPlayback({progress:0,duration:120,playing:true,at:53,trackStart:53,offset:0});
  env.msg({type:'audio',live:true,playing:true,position:55.5,epoch:2,frames:[],pcm:new Float32Array(1152)});await env.flush();await env.tick(2);
  assert.ok(globalThis.titleLog.some(c=>c.title==='Second Track'&&c.opacity>0),'track change fires at its capture-time anchor');
 }
}finally{if(saved===undefined)delete globalThis.localStorage;else globalThis.localStorage=saved;}
console.log('Live shared-host CPU checks PASS: Spotify lyric clock and repeat title cards across AVS/NERV/show presets. No GPU.');
