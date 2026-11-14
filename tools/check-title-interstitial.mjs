// Actual shared host proof for the Type FX track transition. Pixel evidence is render-type-fx.mjs.
import assert from 'node:assert/strict';import {boot} from './host-harness.mjs';
const bridge={type:'track',title:'Night Signal',artist:'The Signal Choir',album:'Open Circuit',year:2026,track:'7'};
for(const preset of ['avs 0','stage select','NERV magi'])for(const transition of [1,32]){
 const env=await boot([preset],{transition});env.msg(bridge);await env.flush();await env.audio(2.4,false);await env.audio(2.5,false);await env.tick(2);
 assert.ok(env.titles.some(t=>t.title===bridge.title&&t.opacity===1),'read card over '+preset+' / '+transition);
 const count=env.titles.length;await env.audio(9,false);await env.tick(2);assert.equal(env.titles.length,count,'removed after bar-aligned exit');
 await env.audio(2.5,false);await env.tick(2);assert.ok(env.titles.length>count,'replayed after seek');
}
const unknown=await boot(['avs 0'],{transition:32});await unknown.audio(2.5,false);await unknown.tick(2);assert.equal(unknown.titles.length,0,'no metadata, no title');
console.log('Title interstitial shared-host CPU checks PASS: AVS/show/NERV, fixed/Random transition selectors, full read, exit removal, seek replay and unknown-track fallback.');
