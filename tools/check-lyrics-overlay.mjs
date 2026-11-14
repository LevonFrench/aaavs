import assert from 'node:assert/strict';
import {build} from 'esbuild';import {resolve} from 'node:path';import {readFileSync} from 'node:fs';
let checks=0;const eq=(a,b)=>{assert.deepStrictEqual(a,b);checks++;},ok=(c)=>{assert.ok(c);checks++;};
const bundle=await build({stdin:{contents:"export * from './src/show/lyric-overlay.ts';export * from './src/flash-limiter.ts';",resolveDir:resolve('.'),loader:'ts'},bundle:true,format:'esm',platform:'node',write:false});
const T=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const roles=['groove','build','drop','breakdown','groove'],duration=20;
const map={duration,fps:20,sections:roles.map((role,i)=>({role,name:role,start:i*4,end:i*4+4,energy:.7})),features:{vocal:Array(400).fill(.65),rms:Array(400).fill(.7)},onsets:{vocal:[],kick:Array.from({length:40},(_,i)=>[i*.5,1])},downbeats:[0,2,4,6,8,10,12,14,16,18]};
const lines=roles.map((_,i)=>({text:i===4?'Paper satellites rise!':i===0?'Paper satellites rise':'We carry little lights',start:i*4,end:i*4+4}));
const score=T.prepareLyricScore(lines,map),env=t=>({time:t,seed:7,limitFlashing:true});
eq(score.repeats,[0,0,1,2,1]);eq(T.chorusKey(' PAPER  Satellites rise! '),T.chorusKey(lines[0].text));
eq([1,5,9,13].map(t=>T.lyricLayout(score,env(t)).role),['verse','build','drop','break']);
eq([1,5,9,13].map(t=>T.lyricLayout(score,env(t)).fullScreen),[false,false,true,false]);
eq(T.lyricLayout(score,env(5)).font,'climatecrisis');
ok(T.lyricLayout(score,env(7)).axes.YEAR>T.lyricLayout(score,env(5)).axes.YEAR);
eq(T.lyricLayout(score,{...env(9),seed:8}).font,'rubikmonoone');
ok('SCAN' in T.lyricLayout(score,{...env(1),sprite:true}).axes);
ok(T.lyricLayout(score,env(17)).scale>T.lyricLayout(score,env(1)).scale);
ok(T.lyricLayout(score,env(17)).trail>T.lyricLayout(score,env(1)).trail);
eq(T.lyricLayout(score,{...env(1),sprite:true}).font,'sixtyfour');
eq(T.lyricLayout(score,{...env(1),palette:['#12ab34']}).color,'#12ab34');
for(const t of [-1,NaN,20,100])eq(T.lyricLayout(score,env(t)),null);
// Repeated random seeks reproduce layouts, including chorus history and variation axes.
const ordered=[];for(let i=1;i<600;i++){const t=i/30;ordered.push(T.lyricLayout(score,env(t)));}
for(let i=ordered.length-1;i>=0;i-=7)eq(T.lyricLayout(score,env((i+1)/30)),ordered[i]);
for(const l of ordered.filter(Boolean)){ok(l.jitter<=2);ok(l.trail<=2);ok(l.opacity>=0&&l.opacity<=1);}
const dense=T.prepareLyricScore([{text:'a b c d e f g h',start:8,end:10,words:Array.from({length:8},(_,i)=>({w:String(i),start:8+i*.1,end:8+(i+1)*.1}))}],map);
let previous=-1,cut=-Infinity;for(let t=8.001;t<10;t+=1/120){const l=T.lyricLayout(dense,env(t));if(l&&l.word!==previous){ok(t-cut>=.999);cut=t;previous=l.word;}}
function record(){const ops=[],state={};const ctx=new Proxy(state,{get:(o,k)=>k==='createLinearGradient'?()=>({addColorStop(){}}):k==='measureText'?text=>({width:String(text).length*Number(/([\d.]+)px/.exec(o.font)?.[1]??12)*.5}):k in o?o[k]:(...args)=>{ok(args.every(x=>typeof x!=='number'||Number.isFinite(x)));ops.push([k,...args]);},set:(o,k,v)=>{o[k]=v;return true;}});return {ctx,ops};}
for(const t of [1,5,9,13,17]){const a=record(),b=record(),layout=T.lyricLayout(score,env(t));T.drawLyricOverlay(a.ctx,score,layout,1920,1080);T.drawLyricOverlay(b.ctx,score,layout,1920,1080);eq(a.ops,b.ops);eq(a.ops[0][0],'save');eq(a.ops.at(-1)[0],'restore');ok(a.ops.some(o=>o[0]==='fillRect'));ok(!a.ops.some(o=>o[0]==='fillRect'&&o[3]>=1920&&o[4]>=1080));}
eq(T.lyricLayout(score,env(8)).opacity,1);eq(T.lyricLayout(score,env(8)).word,0);
for(const band of [undefined,'upper','lower'])for(const t of [1,5,9,13,17]){const a=record(),l=T.lyricLayout(score,{...env(t),band});const items=T.drawLyricOverlay(a.ctx,score,l,1920,1080);for(const i of items){ok(i.box.x>=192);ok(i.box.y>=108);ok(i.box.x+i.box.w<=1728.001);ok(i.box.y+i.box.h<=972.001);}}
// Gate sweep: maximal opposing full-screen text/background flashes, including red, are limited.
const limiter=new T.FlashLimiter('limit'),pixels=new Uint8ClampedArray(64*36*4),previousPixels=new Uint8ClampedArray(pixels.length),stats=T.createFrameStats();let held=0;
for(let i=0;i<360;i++){const bright=i%2===0;for(let p=0;p<pixels.length;p+=4){pixels[p]=bright?255:0;pixels[p+1]=bright&&i%3?255:0;pixels[p+2]=bright&&i%3?255:0;pixels[p+3]=255;}
 const decision=T.limitRgbaFrame(limiter,stats,pixels,previousPixels,64,36,i/60);ok(decision.blend>=0&&decision.blend<=1);if(decision.blend<1)held++;}ok(held>0);
const host=readFileSync('src/mpc-host.ts','utf8');
ok(host.indexOf('drawHostLyrics(cardContext,sw,sh)') < host.indexOf('flash.present(context, source'));
ok(host.includes('flash.present(context,source,now/1000'));
ok(host.includes('lyricOverlay.enabled'));
console.log(`lyrics overlay: ${checks} checks (layout, chorus, axes, seek, cuts, drawing, flash sweep)`);
