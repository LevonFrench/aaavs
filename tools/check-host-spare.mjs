import {build} from 'esbuild';
import assert from 'node:assert/strict';

// The warm show worker (src/mpc-host.ts spare, performance phase 2): the real host with fake transport and workers; no browser or GPU.
// A finished show-engine worker is parked instead of terminated, the next NERV preset is loaded into it, never more than two show
// workers are alive in single view, late replies of the old slot are dropped, and pagehide / TTL / ?showopt=-spare / a Canvas2D
// fallback worker all end in terminate().
const scenes=['boot','magi','psycho','radar','harmonics','seele','battery','atfield','alert','plug','target','city','sync','berserk','impact','end'];
const catalog=scenes.map((scene,i)=>({kind:'nerv',scene,name:`NERV ${scene}`,sha256:i.toString(16).padStart(64,'0'),autoEligible:true}));
const result=await build({entryPoints:['src/mpc-host.ts'],bundle:true,format:'esm',write:false,define:{'import.meta.url':'"https://aaavs.invalid/dist/mpc-host.js"'},plugins:[{name:'fixture',setup(b){
 b.onResolve({filter:/(local-collection|mpc-management|mpc-bitmap-dependencies)\.ts$/},args=>({path:args.path,namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path.includes('local-collection')?`export async function fetchLocalTitles(){return null;} export async function fetchLocalAvsCatalog(){return globalThis.catalog;} export function fetchLocalAvsPreset(p){return globalThis.fetchPreset(p);} export function isSceneKind(p){return p?.kind==='nerv'||p?.kind==='hud'} export async function fetchLocalAvsSources(){return new Map()}`:args.path.includes('management')?`export class PresetManagement {open=false; constructor(a){globalThis.actions=a;} refresh(){} show(){} receive(){}}`:`export async function loadPresetBitmaps(){throw Error('NERV must not fetch historical bitmap packages');}`}));
}}]});
const source=result.outputFiles[0].text;
let n=0;
const ok=(v,m)=>{assert.ok(v,m);n++;};
const eq=(a,b,m)=>{assert.deepEqual(a,b,m);n++;};

async function session(search='',renderer='show'){
 const nodes=new Map(),workers=[],fetches=[],timers=[];
 let now=0,listener,raf,pagehide;
 const ctx={clearRect(){},setTransform(){},globalAlpha:1,drawImage(){},getImageData(){return {data:new Uint8ClampedArray(256*144*4)};},save(){},restore(){},beginPath(){},rect(){},clip(){},fillRect(){},createPattern(){return {};}};
 const canvas=()=>({width:640,height:360,clientWidth:640,clientHeight:360,getContext(){return {...ctx,canvas:this};}});
 globalThis.catalog=catalog;
 globalThis.fetch=async()=>{throw Error('offline fixture')};globalThis.fetchPreset=p=>new Promise(resolve=>fetches.push({p,resolve:()=>resolve(new Uint8Array(4))}));
 globalThis.OffscreenCanvas=class {constructor(){Object.assign(this,canvas());}};
 globalThis.document={hidden:false,baseURI:'https://aaavs.invalid/mpc.html',body:{append(){},classList:{add(){},remove(){}}},createElement:canvas,querySelector(id){if(!nodes.has(id))nodes.set(id,id==='#visualizer'?canvas():{textContent:''});return nodes.get(id);},addEventListener(){}};
 globalThis.location={search};
 globalThis.localStorage={getItem:()=>null,setItem(){}};
 globalThis.window={chrome:{webview:{postMessage(){},addEventListener(_,fn){listener=fn;}}},setTimeout(fn,ms){timers.push({fn,ms});return timers.length;},addEventListener(t,fn){if(t==='pagehide')pagehide=fn;}};
 globalThis.clearTimeout=id=>{if(timers[id-1])timers[id-1].fn=null;};
 Object.defineProperty(globalThis,'performance',{value:{now:()=>now},configurable:true});
 globalThis.requestAnimationFrame=fn=>raf=fn;globalThis.devicePixelRatio=1;
 globalThis.Worker=class {
  constructor(url){this.url=new URL(String(url));assert.equal(this.url.pathname,'/dist/show-render.worker.js');this.requests=[];this.dead=false;workers.push(this);}
  postMessage(m){assert.equal(this.dead,false,'no message to a terminated worker');this.requests.push(m);}terminate(){this.dead=true;}
  get gen(){return this.requests.filter(r=>r.type==='load').at(-1)?.generation;}
  get parked(){return this.requests.at(-1)?.type==='park';}
  send(type,generation=this.gen){const bitmap={width:640,height:360,closed:false,close(){this.closed=true;}};this.onmessage({data:{type,generation,bitmap,engineScale:1,...(type==='ready'?{renderer}:{})}});return bitmap;}
 };
 const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
 const audio=(position,playing=false)=>listener({data:{type:'audio',playing,position,epoch:1,pcm:Array(1152).fill(0)}});
 // the worker that received the pending load (a fresh one or the parked spare)
 const load=async()=>{fetches.at(-1).resolve();await flush();const w=workers.findLast(x=>!x.dead&&x.requests.at(-1)?.type==='load');w.send('ready');w.send('frame');return w;};
 const alive=()=>workers.filter(w=>!w.dead);
 await import(`data:text/javascript;base64,${Buffer.from(`${source}\n//${search}${renderer}`).toString('base64')}`);
 await flush();
 return {workers,fetches,timers,audio,load,alive,flush,tick:()=>{now+=16;raf(now);},hide:()=>pagehide()};
}

// clocked NERV scene set: 1 bar a scene at 120 BPM, the new plate crossfades inside its own worker, the old one is done at the commit
{
 const s=await session();
 const first=await s.load();
 const setup=actions.nervSetup();setup.timing={enabled:true,bpm:120,offsetSeconds:0,barsPerScene:1,seed:89};setup.settings.beats=1;
 actions.activate(setup);await s.flush();
 const second=await s.load();
 ok(second!==first,'an unready or different spare is never forced: the first scene set load is a fresh worker');
 ok(first.parked&&!first.dead,'the committed-over show worker is parked, not terminated');
 eq(s.alive().length,2,'active + spare');
 const before=s.workers.length;
 s.audio(4.25);await s.flush();eq(s.fetches.at(-1).p.scene,'psycho','next scene');
 s.fetches.at(-1).resolve();await s.flush();
 eq(s.workers.length,before,'the next NERV preset takes the spare: no new Worker');
 const load=first.requests.at(-1);
 eq(load.type,'load','the spare receives the new load');
 ok(load.generation>first.requests.at(-2).generation,'with a new generation');
 ok(s.alive().length<=2,'never more than two show workers');
 // a late reply of the slot the worker served before must not reach the new slot
 const stale=first.send('frame',first.requests.at(-2).generation);
 ok(stale.closed,'a stale frame of the old generation is closed');
 first.send('ready');const fresh=first.send('frame');
 ok(!fresh.closed,'the new generation frame is taken');
 ok(second.parked&&!second.dead,'the scene before is parked in turn');
 eq(s.alive().length,2,'active + spare after the second change');
 // the spare expires
 const ttl=s.timers.filter(t=>t.ms===60000&&t.fn).at(-1);ok(!!ttl,'a parked worker has a time to live');ttl.fn();
 ok(second.dead,'an expired spare is terminated');
 eq(s.alive().length,1,'active only');
 s.audio(6.25);await s.flush();const third=await s.load();
 ok(third!==first&&third!==second,'without a spare the next preset starts a fresh worker');
 ok(first.parked&&!first.dead,'and the one before is parked');
 s.hide();
 ok(s.workers.every(w=>w.dead),'pagehide terminates every worker, the spare included');
}

// ?showopt=-spare: the phase 1 lifecycle
{
 const s=await session('?showopt=-spare');
 const first=await s.load();
 const setup=actions.nervSetup();setup.timing={enabled:true,bpm:120,offsetSeconds:0,barsPerScene:1,seed:89};
 actions.activate(setup);await s.flush();await s.load();
 ok(first.dead&&!first.requests.some(r=>r.type==='park'),'with the spare off the old worker is terminated');
 s.hide();
}

// a worker that fell back to the Canvas2D renderer is never reused
{
 const s=await session('','canvas2d');
 const first=await s.load();
 const setup=actions.nervSetup();setup.timing={enabled:true,bpm:120,offsetSeconds:0,barsPerScene:1,seed:89};
 actions.activate(setup);await s.flush();await s.load();
 ok(first.dead&&!first.requests.some(r=>r.type==='park'),'a Canvas2D fallback worker is terminated');
 s.hide();
}

// A lost active context is terminated and remains eligible for recovery.
{
 const s=await session('?context-loss=1');const first=await s.load();
 const gen=first.requests.find(r=>r.type==='load').generation;
 first.onmessage({data:{type:'error',generation:gen,fatal:true,code:'context-lost',message:'WebGL context lost'}});
 ok(first.dead&&!first.requests.some(r=>r.type==='park'),'lost context is never parked');
 ok(actions.failedIndices().size===0,'context loss does not mark the preset failed');
 actions.load(0);await s.flush();const recovered=await s.load();
 ok(!recovered.dead&&recovered!==first,'recovery creates a fresh healthy worker');
 s.hide();
}

console.log(`Host warm spare CPU checks PASS (${n} assertions): park instead of terminate, reuse with a new generation, stale replies dropped, at most two show workers, TTL, pagehide, ?showopt=-spare, Canvas2D fallback.`);
