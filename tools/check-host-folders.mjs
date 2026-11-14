import {build} from 'esbuild';
import assert from 'node:assert/strict';
// Host-level folder playback and persistence assertions (CONTRACT 3.6: each stream's host checks live in its own check-host-<stream>.mjs).
// Written before the host is wired (Wave 1). It bundles the real src/mpc-host.ts against fake transport/worker surfaces, and never starts a
// WebView, a GPU, a server or audio. AAAVS_HOST_ENTRY may point at a scratch copy of the host for a wiring rehearsal (CPU only).
const entry=process.env.AAAVS_HOST_ENTRY||'src/mpc-host.ts';
const {compileSceneClock,defaultSceneTiming}=await load('src/mpc-scene-clock.ts');
const {pickFade,planFade,defaultFadeSpec}=await load('src/mpc-transition-timing.ts');
const {canonicalSettings,parseSetups,freshSettings}=await load('src/mpc-setups.ts');
const {STARTUP_FOLDER_KEY}=await load('src/mpc-folder-play.ts');
const {FADE_FROM_BEATS}=await load('src/mpc-contract.ts');
async function load(path){const r=await build({entryPoints:[path],bundle:true,format:'esm',write:false});return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);}

const scenes=['boot','magi','psycho','radar','harmonics','seele','battery','atfield','alert','plug','target','city','sync','berserk','impact','end'];
const catalog=scenes.map((scene,i)=>({kind:'nerv',scene,name:`NERV ${scene}`,sha256:i.toString(16).padStart(64,'0'),autoEligible:true}));
const result=await build({entryPoints:[entry],bundle:true,format:'esm',write:false,define:{'import.meta.url':'"https://aaavs.invalid/dist/mpc-host.js"'},plugins:[{name:'fixture',setup(b){
 b.onResolve({filter:/(local-collection|mpc-management|mpc-bitmap-dependencies)\.ts$/},args=>({path:args.path,namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path.includes('local-collection')?`export async function fetchLocalTitles(){return null;} export async function fetchLocalAvsCatalog(){return globalThis.catalog;} export function fetchLocalAvsPreset(p){return globalThis.fetchPreset(p);} export const isSceneKind=p=>p?.kind==='nerv'||p?.kind==='hud'; export async function fetchLocalAvsSources(){return new Map();} export function parseLocalAvsSources(){return new Map();}`:args.path.includes('management')?`export class PresetManagement {open=false; constructor(a){globalThis.actions=a;} refresh(){} show(){} receive(...a){(globalThis.managementMessages ||= []).push(a);} noteCommit(...a){(globalThis.managementCommits ||= []).push(a);} playLastFolder(){globalThis.lastFolderCalls=(globalThis.lastFolderCalls||0)+1;}}`:`export async function loadPresetBitmaps(){throw Error('NERV must not fetch historical bitmap packages');}`}));
}}]});
const hostCode=result.outputFiles[0].text;

let instance=0;
/** A fresh host on fake surfaces. `random` replaces Math.random for the session seed of live Random picks. */
async function boot({random=()=>.5,hold=false}={}){
 const nodes=new Map(),posted=[],workers=[],fetches=[],timingWrites=[];
 const env={nodes,posted,workers,fetches,timingWrites,now:0,draws:0,listener:null,raf:null,pagehide:null,hidden:false,actions:null};
 const ctx={globalAlpha:1,drawImage(){env.draws++;},getImageData(){return {data:new Uint8ClampedArray(256*144*4)};},save(){},restore(){},beginPath(){},rect(){},clip(){},fillRect(){},createPattern(){return {};},clearRect(){},setTransform(){},scale(){},translate(){}};
 const canvas=()=>({width:640,height:360,clientWidth:640,clientHeight:360,style:{},getContext(){return {...ctx,canvas:this};}});
 globalThis.catalog=catalog;
 globalThis.fetch=async()=>{throw Error('offline fixture')};globalThis.fetchPreset=p=>new Promise(resolve=>fetches.push({p,resolve:()=>resolve(new Uint8Array(4))}));
 globalThis.OffscreenCanvas=class {constructor(){Object.assign(this,canvas());}};
 const bodyClasses=new Set();
 globalThis.document={get hidden(){return env.hidden;},baseURI:'https://aaavs.invalid/mpc.html',body:{append(){},classList:{add:c=>bodyClasses.add(c),remove:c=>bodyClasses.delete(c),toggle:(c,on)=>on===false?bodyClasses.delete(c):bodyClasses.add(c),contains:c=>bodyClasses.has(c)}},createElement:canvas,
  querySelector(id){if(!nodes.has(id)){
   if(id==='#visualizer')nodes.set(id,canvas());
   else if(id==='#timing'){let text='';nodes.set(id,{get textContent(){return text;},set textContent(value){text=String(value);timingWrites.push(text);}});}
   else nodes.set(id,{textContent:''});
  }return nodes.get(id);},addEventListener(){}};
 env.bodyClasses=bodyClasses;
 // The webview fake also plays the standalone bridge and library server: `emit` is the bridge's host-to-page channel (it keeps the page's settings
 // snapshot and reaches the host's listener, as StandaloneBridge.emit does), host `configure` requests are persisted and echoed on `pump()`, and
 // `option(patch)` is the Options dialog: the page persists its snapshot merged with the change (bridge.configure) and the echo reaches the host.
 env.persisted=null;env.queue=[];env.bridgeSettings={};env.shown=[];
 const emit=data=>{if(data.type==='settings'){env.bridgeSettings={...env.bridgeSettings,...data};env.shown.push(data);}env.listener({data});};
 env.emit=emit;
 env.pump=()=>{while(env.queue.length){const settings=env.queue.shift();env.persisted=settings;emit({type:'settings',...settings});}};
 env.option=patch=>{const {type,...rest}=env.bridgeSettings;const payload={...rest,...patch};env.persisted=payload;emit({type:'settings',...payload});env.pump();};
 env.loadSettings=settings=>{env.persisted={...settings};emit({type:'settings',...settings});};
 globalThis.window={chrome:{webview:{postMessage(m){posted.push(m);if(typeof m==='string'&&m.startsWith('library:')){const v=JSON.parse(m.slice(8));if(v.op==='configure')env.queue.push(v.settings);}},addEventListener(_,fn){env.listener=fn;},emit}},setTimeout(){return 1;},addEventListener(t,fn){if(t==='pagehide')env.pagehide=fn;}};
 globalThis.clearTimeout=()=>{};
 Object.defineProperty(globalThis,'performance',{value:{now:()=>env.now},configurable:true});
 globalThis.requestAnimationFrame=fn=>env.raf=fn;globalThis.devicePixelRatio=1;
 delete globalThis.matchMedia;delete globalThis.ResizeObserver;
 globalThis.Worker=class {
  // NERV presets load the show engine's worker by default (same load/render protocol as nerv-render.worker.js)
  constructor(url){assert.ok(new URL(String(url)).pathname.endsWith('/show-render.worker.js'));this.requests=[];this.dead=false;workers.push(this);}
  postMessage(m){this.requests.push(m);}terminate(){this.dead=true;}
  send(type){const bitmap={width:640,height:360,closed:false,close(){this.closed=true;}};this.onmessage({data:{type,bitmap}});return bitmap;}
 };
 const originalRandom=Math.random;Math.random=random;
 try{await import(`data:text/javascript;base64,${Buffer.from(`${hostCode}\n// instance ${++instance}`).toString('base64')}`);}finally{Math.random=originalRandom;}
 env.actions=globalThis.actions;
 env.flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
 env.msg=data=>env.listener({data});
 env.audio=(position,playing=false,extra={})=>env.msg({type:'audio',playing,position,epoch:1,pcm:Array(1152).fill(0),...extra});
 env.tick=(dt=16)=>{env.now+=dt;env.raf(env.now);};
 env.lastRender=w=>w.requests.filter(r=>r.type==='render').at(-1);
 env.count=w=>w.requests.filter(r=>r.type==='render').length;
 env.load=async()=>{fetches.at(-1).resolve();await env.flush();const w=workers.at(-1);w.send('ready');w.send('frame');return w;};
 env.timing=()=>nodes.get('#timing').textContent;
 env.configures=()=>posted.filter(m=>typeof m==='string'&&m.startsWith('library:')).map(m=>JSON.parse(m.slice(8))).filter(m=>m.op==='configure');
 await env.flush();
 if(hold)return env;
 env.active=await env.load();
 return env;
}

// A real host with fake transport: folder activation is atomic and follows its own ordered pool.
const env=await boot();
assert.equal(env.actions.source().kind,'library');
const makePlan=(patch={})=>({ok:true,key:'nerv',label:'Fixture folder',order:[4,2,8],total:3,skipped:{unavailable:0,missing:0,partial:0},startAt:null,settings:null,timing:null,options:'live',note:'',...patch});
let response=env.actions.playFolder(makePlan());
assert.deepEqual(response,{ok:true,eligible:3});
await env.flush();await env.load();
assert.equal(env.fetches.at(-1).p,catalog[4]);
assert.deepEqual(env.actions.source(),{kind:'folder',key:'nerv',label:'Fixture folder',total:3});
env.msg({type:'next'});await env.flush();await env.load();assert.equal(env.fetches.at(-1).p,catalog[2]);
const source=structuredClone(env.actions.source()),before=env.fetches.length;
for(const order of [[],[9999],['bad'],null]){
 response=env.actions.playFolder(makePlan({order}));assert.equal(response.ok,false);assert.deepEqual(env.actions.source(),source);assert.equal(env.fetches.length,before);
}
response=env.actions.playFolder(makePlan({startAt:8}));assert.equal(response.ok,true);await env.flush();await env.load();assert.equal(env.fetches.at(-1).p,catalog[8]);
assert.equal(env.actions.timing().enabled,false);
env.actions.stopFolder();assert.equal(env.actions.source().kind,'library');
const setup=env.actions.nervSetup();env.actions.activate(setup);assert.equal(env.actions.source().kind,'setup');
await env.flush();await env.load();env.actions.activate(null);assert.equal(env.actions.source().kind,'library');
const routed=[{type:'state-loaded',name:'folders',data:null},{type:'state-saved',name:'stats'},{type:'library-error',operation:'load-state',name:'folders',message:'Unknown library request'}];
const posted=env.posted.length;
for(const m of routed)env.msg(m);
assert.equal(globalThis.managementMessages.length,3);assert.equal(env.posted.length,posted,'state errors do not issue unsolicited host commands');
env.msg({type:'play-folder'});assert.equal(globalThis.lastFolderCalls,1);
assert.ok(globalThis.managementCommits.length>0,'commits reach play statistics');
assert.ok(typeof env.actions.sources==='function'&&typeof env.actions.taxa==='function');
env.pagehide();

// ---- Owner settings and the folder/setup overlay: only the owner's controls change or persist settings ----
{
 const e=await boot();
 const OWNER=['enabled','bars','shuffle','minimumRating','transition','durationMs','keepOld','manualFade','autoFade'];
 const pick=(o,keys=OWNER)=>Object.fromEntries(keys.map(k=>[k,o[k]]));
 e.loadSettings(freshSettings);
 const owner=pick(e.actions.settings());
 assert.deepEqual(owner,pick(freshSettings),'the saved settings are live at start');
 const folderOptions={enabled:true,bars:4,shuffle:false,minimumRating:0,transition:5,beats:0,durationMs:1500,keepOld:false,manualFade:false,autoFade:true,fadeTiming:5,fadeRandomSet:31,fadeAnchor:0,queueQuantize:1};
 const clock={...defaultSceneTiming,enabled:true,bpm:120};
 const withOptions=(patch={})=>makePlan({settings:folderOptions,timing:clock,options:'saved',...patch});
 const persistedOwner=()=>pick(e.persisted);
 const noOverlay=label=>{assert.deepEqual(pick(e.actions.settings()),owner,`${label}: the owner settings are live`);assert.equal(e.actions.timing().enabled,false,`${label}: no scene clock`);};
 const settle=async()=>{await e.flush();e.active=await e.load();};
 const configureCount=()=>e.configures().length;

 // (1)(2) A folder with options: they are live while it plays, nothing is sent to the library, the page is shown them.
 let n=configureCount();
 assert.equal(e.actions.playFolder(withOptions()).ok,true);await settle();
 assert.equal(configureCount(),n,'folder options are never sent as configure');
 let live=e.actions.settings();
 assert.deepEqual([live.bars,live.shuffle,live.transition,live.keepOld,live.manualFade,live.fadeTiming,live.queueQuantize,live.durationMs],[4,false,5,false,false,5,1,1500],'the folder options are live');
 assert.deepEqual(pick(e.shown.at(-1)),pick(live),'the Options dialog is shown the live settings');
 assert.equal(e.shown.at(-1).fadeTiming,5);
 assert.deepEqual(persistedOwner(),owner,'the saved settings file is untouched');
 assert.equal(e.actions.timing().enabled,true,'the folder scene clock is on');
 // (3)(5) A folder without options: the owner settings return and the scene clock goes.
 assert.equal(e.actions.playFolder(makePlan()).ok,true);await settle();
 noOverlay('folder without options');assert.equal(configureCount(),n);
 assert.deepEqual(pick(e.shown.at(-1)),owner,'the page is shown the owner settings again');
 assert.deepEqual(persistedOwner(),owner);
 // Stop folder play restores them too.
 e.actions.playFolder(withOptions());await settle();assert.equal(e.actions.settings().bars,4);
 e.actions.stopFolder();noOverlay('Stop folder play');assert.equal(e.actions.source().kind,'library');assert.equal(configureCount(),n);
 assert.deepEqual(pick(e.shown.at(-1)),owner);
 // The start-up REMASTERED folder (no options) leaves the owner settings alone.
 assert.equal(e.actions.playFolder(makePlan({key:STARTUP_FOLDER_KEY,label:'REMASTERED'})).ok,true);await settle();
 noOverlay('start-up folder');assert.equal(configureCount(),n);assert.deepEqual(persistedOwner(),owner);
 // A second folder with options replaces the first overlay whole.
 e.actions.playFolder(withOptions());e.actions.playFolder(withOptions({settings:{...folderOptions,bars:8,transition:7,keepOld:true}}));await settle();
 assert.deepEqual([e.actions.settings().bars,e.actions.settings().transition,e.actions.settings().keepOld],[8,7,true]);
 e.actions.stopFolder();noOverlay('after replacing overlays');

 // (4) An owner change during an overlay is the owner's: applied at once, persisted into the owner settings, kept afterwards; the rest of the overlay goes.
 e.actions.playFolder(withOptions());await settle();
 e.option({shuffle:true});            // the Options dialog: the page sends its snapshot (the live settings) with Shuffle on
 live=e.actions.settings();
 assert.equal(live.shuffle,true,'applied at once');assert.deepEqual([live.bars,live.transition,live.keepOld],[4,5,false],'the other overlay values stay while the overlay lasts');
 assert.deepEqual(persistedOwner(),{...owner,shuffle:true},'persisted into the owner settings, not into a copy of the overlay');
 assert.ok(e.configures().slice(n).every(c=>c.settings.bars===owner.bars&&c.settings.transition===owner.transition),'no configure ever carries an overlay value');
 assert.deepEqual(pick(e.shown.at(-1)),pick(live),'the dialog shows the live settings again after the correction');
 e.option({bars:12});                 // a second owner change while the overlay still plays
 assert.deepEqual(persistedOwner(),{...owner,shuffle:true,bars:12});assert.equal(e.actions.settings().bars,12);assert.equal(e.actions.settings().transition,5);
 e.actions.playFolder(makePlan());await settle();
 owner.shuffle=true;owner.bars=12;
 noOverlay('the owner changes survive the overlay');
 // A change to a setting the overlay does not override persists the same way.
 e.actions.playFolder(withOptions({settings:{...folderOptions,shuffle:true,bars:12}}));await settle();
 e.option({transition:9});assert.equal(persistedOwner().transition,9);assert.equal(e.actions.settings().keepOld,false);
 e.actions.stopFolder();owner.transition=9;noOverlay('after an owner transition change');
 // Without an overlay an owner change is simply live; the host persists nothing itself (the page does).
 n=configureCount();e.option({keepOld:false});assert.equal(configureCount(),n);assert.equal(e.actions.settings().keepOld,false);owner.keepOld=false;
 assert.deepEqual(persistedOwner(),owner);

 // (2)(3)(4) A setup: the same overlay rules; deactivating it restores the owner settings.
 const setupWith=patch=>{const setup=e.actions.nervSetup();Object.assign(setup.settings,{beats:0,durationMs:2000,keepOld:true,...patch});setup.timing={...clock};return setup;};
 n=configureCount();
 e.actions.activate(setupWith({bars:2,transition:3,shuffle:false}));await settle();
 assert.equal(configureCount(),n,'a setup is not persisted as configure');
 live=e.actions.settings();assert.deepEqual([live.bars,live.transition,live.shuffle,live.keepOld],[2,3,false,true]);assert.equal(e.shown.at(-1).bars,2);assert.equal(e.actions.timing().enabled,true);
 assert.deepEqual(persistedOwner(),owner);
 e.actions.activate(null);noOverlay('setup deactivated');assert.equal(configureCount(),n);assert.deepEqual(persistedOwner(),owner);
 e.actions.activate(setupWith({bars:2,transition:3,shuffle:false}));await settle();
 e.option({transition:11});
 assert.deepEqual([e.actions.settings().transition,e.actions.settings().bars],[11,2]);assert.equal(persistedOwner().transition,11);assert.equal(persistedOwner().bars,owner.bars);
 e.actions.activate(null);owner.transition=11;noOverlay('setup deactivated after an owner change');assert.deepEqual(persistedOwner(),owner);
 // A setup followed by a folder without options also returns the owner settings.
 e.actions.activate(setupWith({bars:2}));await settle();e.actions.playFolder(makePlan());await settle();noOverlay('folder after setup');

 // The Preset Manager's shuffle threshold is an owner control too: persisted as owner settings while an overlay plays, and kept afterwards.
 e.actions.playFolder(withOptions({settings:{...folderOptions,shuffle:owner.shuffle}}));await settle();
 e.actions.setMinimumRating(2);e.pump();
 assert.equal(e.persisted.minimumRating,2);assert.equal(e.persisted.bars,owner.bars,'the persisted owner settings carry no overlay value');
 assert.equal(e.actions.settings().minimumRating,2);
 e.actions.stopFolder();assert.equal(e.actions.settings().minimumRating,2);assert.equal(e.actions.settings().bars,owner.bars);
}
// A seek that arrives before any preset is on screen (a track starting right after start-up or after Play folder) keeps the
// folder's pending preset. It used to load the library's first preset, outside the folder.
{
 const e=await boot({hold:true});
 assert.equal(e.actions.playFolder(makePlan()).ok,true);await e.flush();
 assert.equal(e.fetches.at(-1).p,catalog[4],'the folder\'s first preset is loading');
 e.audio(0,false);await e.flush();   // the first audio message only sets the epoch
 e.audio(0,true,{epoch:2});await e.flush();   // a new epoch is a seek
 assert.equal(e.fetches.at(-1).p,catalog[4],'a seek before the first frame reloads the folder\'s preset, not the library\'s first');
 assert.ok(e.fetches.every(f=>[catalog[4],catalog[2],catalog[8]].includes(f.p)||f===e.fetches[0]),'nothing outside the folder was requested after Play folder');
 assert.equal(e.actions.source().kind,'folder');
}
console.log('Host folders PASS: real host ordered playback, start-at, invalid plan atomicity, Stop/library/setup source, clock reset, persisted-state routing, old-host errors, last-folder command, commit statistics, and owner settings versus folder/setup overlays (never persisted, restored, owner changes kept)');
