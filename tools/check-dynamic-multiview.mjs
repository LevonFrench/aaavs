// CPU decisions/lifetime/flash checks, not a claim of visual or owner acceptance.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
await import('./check-show-scale-shaders.mjs');
const load = async path => { const b = await build({entryPoints:[path],bundle:true,format:'esm',write:false}); return import(`data:text/javascript;base64,${Buffer.from(b.outputFiles[0].text).toString('base64')}`); };
const [M,C,D,S,B,R,F] = await Promise.all(['multi-view-model','multi-view-clock','multi-view-director','song-map/clock','multi-view-budget','multi-view-runtime','flash-limiter'].map(p=>load(`src/${p}.ts`)));
let checks=0;
const ok=(x,m)=>{checks++;assert.ok(x,m);}, equal=(a,b,m)=>{checks++;assert.deepEqual(a,b,m);};
const catalog=Array.from({length:64},(_,i)=>({sha256:(i+1).toString(16).padStart(64,'0'),name:`Procedural ${i}`,autoEligible:true,rating:i%6}));
const roles=['intro','groove','build','drop','breakdown','break','outro'];
function mapOf(meter=4,off=.17) {
  const beats=Array.from({length:600},(_,i)=>off+(i<128?i*.5:64+(i-128)*.4));
  return new S.SongMapClock({version:1,duration:beats.at(-1),bpm:120,beatsPerBar:meter,fps:1,beats,downbeats:beats.filter((_,i)=>i%meter===0),
    sections:roles.map((role,i)=>({role,name:role,start:i?beats[i*8*meter]:0,end:beats[(i+1)*8*meter],energy:role==='build'?.8:role==='drop'?1:.4})),
    features:{},onsets:{kick:beats.map(t=>[t,1]),snare:beats.filter((_,i)=>i%2).map(t=>[t,.8]),hat:[],vocal:[]},confidence:{tempo:1,downbeat:1,sections:1},approximations:[]});
}
const make=(extra={},map=mapOf(),cat=catalog)=>{
  const plan=M.parseMultiViewPlan({count:4,timing:{enabled:true,bpm:120,offsetSeconds:.17,barsPerScene:8,seed:13},dynamic:{enabled:true,intensity:'wild',maxTiles:16,...extra}});
  return new D.MultiViewDirector(new C.MultiViewClock(D.dynamicPoolPlan(plan),cat,[]),map,plan);
};
const snapshot=(d,t)=>({shot:d.layoutAt(t),frames:d.at(t).map(f=>f&&{pane:f.pane,phase:f.phase,next:f.next,dynamic:f.dynamic,order:f.order})});
equal(M.parseMultiViewPlan({version:1,count:4,layout:'grid'}).dynamic.enabled,false,'old plans remain static');
equal(M.defaultMultiViewPlan().dynamic.enabled,true,'a first-run plan is Dynamic (owner default, 2026-10-01)');
const parsed=M.parseMultiViewPlan({dynamic:{enabled:true,intensity:'oops',maxTiles:999,patterns:['wave','bad','wave'],path:'private'}});
equal(parsed.dynamic,{enabled:true,intensity:'normal',maxTiles:16,patterns:['wave'],holdLayout:false},'new fields parsed and private unknown fields dropped');
const randomized=M.randomizeMultiViewPlan(parsed,()=>.3); equal({...randomized,timing:parsed.timing},parsed,'dynamic Randomize changes seed only');
ok(randomized.timing.seed!==parsed.timing.seed);
for(const meter of [3,4,7]) {
  const map=mapOf(meter), d=make({},map), times=[];
  for(let b=0;b<55;b++) for(const fraction of [0,.01,.2,.499,.75,.999]) times.push(map.timeOfBar(b+fraction));
  const continuous=times.map(t=>snapshot(d,t));
  for(let i=times.length-1;i>=0;i--) equal(snapshot(make({},map),times[i]),continuous[i],`cold seek equality meter=${meter}`);
  for(let b=1;b<55;b++) { const before=d.layoutAt(map.timeOfBar(b-.001)), after=d.layoutAt(map.timeOfBar(b+.001)); equal(before.bar,b-1);equal(after.bar,b); }
  for(let b=0;b<55;b++) { const a=d.layoutAt(map.timeOfBar(b+.001));for(const f of [.1,.4,.8,.999]) { const z=d.layoutAt(map.timeOfBar(b+f));equal([z.layout,z.count],[a.layout,a.count],'layout stays fixed inside bar'); } }
}
for(const pattern of M.MULTI_VIEW_PATTERNS) for(const intensity of ['calm','normal','wild']) {
  const d=make({patterns:[pattern],intensity}), map=d.map;
  for(let b=8;b<32;b++) {
    let prev=d.at(map.timeOfBar(b)-1e-5), changes=0;
    for(let eighth=0;eighth<8;eighth++) {
      if(eighth%2===0) changes=0;
      const t=map.timeOfBar(b+eighth/8)+1e-6, frames=d.at(t);
      changes+=frames.filter((f,i)=>f&&prev[i]&&f.phase.index!==prev[i].phase.index).length;
      ok(changes<=d.layoutAt(t).changeCap,`per-beat cap ${pattern}/${intensity}: ${changes}`);
      if(!['mirror','canon','seeds'].includes(pattern)) { const ids=frames.filter(Boolean).map(f=>f.phase.index);equal(new Set(ids).size,ids.length,'unique independent content'); }
      if(pattern==='mirror') { equal(new Set(frames.filter(Boolean).map(f=>f.phase.index)).size,1);ok(frames.slice(1).every(f=>f.dynamic.mirrorPane===0)); }
      if(pattern==='canon') frames.forEach((f,i)=>equal(f.dynamic.effect.delayBeats,i/16));
      prev=frames;
    }
  }
}
const covered=new Set(); for(let seed=0;seed<20;seed++) {const d=make();for(let b=0;b<56;b++)covered.add(d.layoutAt(d.timeOfBar(b)).pattern);}
equal([...covered].sort(),[...M.MULTI_VIEW_PATTERNS].sort(),'section preference coverage');
const d=make(); const buildStart=d.map.map.sections[2].start; equal([0,1,2,3,4].map(i=>d.layoutAt(buildStart+i*2+.01).count),[1,2,4,8,16],'build multiplies every bar');
const onlyChase=make({patterns:['chase'],holdLayout:true,maxTiles:4});
for(let beat=4;beat<128;beat++){const t=onlyChase.timeOfBeat(beat),a=onlyChase.at(t-1e-5),b=onlyChase.at(t+1e-5);ok(b.filter((f,i)=>f.phase.index!==a[i].phase.index).length<=1,'chase changes one tile even across bar boundaries');}
// A tile held across a bar retains its scene window and advances progress continuously.
for(let beat=5;beat<128;beat+=4){const t=onlyChase.timeOfBeat(beat),a=onlyChase.at(t-.01),b=onlyChase.at(t+.01);for(let i=0;i<a.length;i++)if(a[i].phase.index===b[i].phase.index&&a[i].phase.start===b[i].phase.start){equal(a[i].phase.end,b[i].phase.end,'held scene endpoint stays stable');ok(b[i].phase.progress>=a[i].phase.progress,'held progress never reverses');}}
const locked=make({holdLayout:true});for(let t=0;t<100;t+=.7)equal([locked.layoutAt(t).layout,locked.layoutAt(t).count],['columns',4],'hold layout');
const empty=make({},null,[]);equal(empty.at(120).filter(Boolean),[],'empty pool stays valid');
const tiny=make({patterns:['chase']},mapOf(),catalog.slice(0,2));ok(tiny.layoutAt(50).count<=2,'small pool reduces visible tiles');
const budget=new B.MultiViewBudget();budget.reset(16);for(let i=0;i<400;i++)budget.record(25,i*100,16);equal([budget.tiles,budget.resolutionScale],[1,.5],'overload reduces resolution and workers');
for(let i=0;i<1500;i++)budget.record(3,40000+i*100,16);equal([budget.tiles,budget.resolutionScale],[16,1],'sustained headroom restores budget');

// Closed loop uses recorded 4/9/16 request-to-bitmap costs (PERFORMANCE.md); 1/2 are conservative interpolations.
for(const max of [4,9,16]){
  const governor=new B.MultiViewBudget();governor.reset(max);const changes=[];
  const costs={1:3.6,2:7.2,4:14.4,9:29.1,16:63.4};
  for(let ms=0;ms<180000;ms+=100){const cost=costs[governor.tiles]*governor.resolutionScale**2;if(governor.record(cost,ms,max))changes.push(ms);}
  ok(changes.filter(ms=>ms>=30000).length<=2,'closed loop holds a stable ceiling, without 14-second oscillation');
}
const cacheDirector=make({patterns:['wave'],maxTiles:4});cacheDirector.layoutAt(400);ok(cacheDirector.cache.size<=128,'bar cache bounded');
equal(cacheDirector.layoutAt(NaN),cacheDirector.layoutAt(0),'NaN layout is safe');equal(JSON.parse(JSON.stringify(cacheDirector.at(20))),JSON.parse(JSON.stringify(make({patterns:['wave'],maxTiles:4}).at(20))),'evicted cold seek decisions replay');

// Runtime: mirror uses one worker; seeks close stale images; hidden view dispatches none; cold seeks reconstruct outgoing content.
const flush=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
let live=0,maxLive=0,closed=0,created=0;
const host={create:async(index,pane)=>{created++;live++;maxLive=Math.max(maxLive,live);return{render:async()=>({width:64,height:36,close(){closed++;}}),dispose(){live--;}};},changed(){},failed(i,p,m){throw Error(m);}};
const mirror=make({patterns:['mirror'],holdLayout:true}), runtime=new R.MultiViewRuntime(mirror,host);
for(let i=0;i<30;i++){runtime.tick(20,1000+i*16,true);await flush();}
equal(runtime.lanes.filter(l=>l.current).length,1,'one shared current mirror worker');ok(runtime.workerCount<=2,'mirror plus one preload');ok(runtime.images(20).every(i=>i.current),'all mirrors draw that bitmap');
const before=created;runtime.tick(70,2000,true,false);await flush();equal(created,before,'hidden starts no workers');runtime.close();equal(live,0);
const chase=make({patterns:['chase'],holdLayout:true,maxTiles:4}), replay=new R.MultiViewRuntime(chase,host);
const time=chase.timeOfBar(12)+.01;
for(let i=0;i<50;i++){replay.tick(time,3000+i*16,false);await flush();}
ok(replay.images(time).some(i=>i.outgoing),'cold seek loads previous side of active fade');ok(maxLive<=5,'one incoming renderer ceiling');replay.close();equal(live,0);ok(closed>0);
const canon=make({patterns:['canon'],holdLayout:true,maxTiles:4}),echo=new R.MultiViewRuntime(canon,host);
for(let i=0;i<90;i++){echo.tick(20+i/120,5000+i*16,true);await flush();}
equal(echo.lanes.filter(l=>l.current).length,1,'canon shares one current renderer');
ok(echo.lanes[0].current.history.length>0,'canon retains actual frames including their delayed audio');
ok(echo.images(20+89/120)[0].current.image!==echo.images(20+89/120)[3].current.image,'canon faces show different ages');
echo.seek();equal(echo.lanes[0].current.history.length,0,'seek clears echo history');echo.close();equal(live,0);

// Shared Player integration, with fake workers/DOM: controls -> persistence -> director -> real wire frames.
const Session=await load('src/multi-view-session.ts');
class Element {
  constructor(tag){this.tag=tag;this.children=[];this.style={};this.hidden=false;this.width=300;this.height=150;}
  append(...items){this.children.push(...items);}prepend(...items){this.children.unshift(...items);}replaceChildren(...items){this.children=items;}
  setAttribute(k,v){this[k]=String(v);}getAttribute(k){return this[k]??null;}focus(){document.activeElement=this;}remove(){}
  all(){return[this,...this.children.flatMap(c=>c.all())];}
  getContext(){return new Proxy({globalAlpha:1},{get:(t,k)=>k in t?t[k]:()=>{},set:(t,k,v)=>(t[k]=v,true)});}
}
globalThis.document={body:new Element('body'),createElement:t=>new Element(t),activeElement:null};
let position=20,stamp=0;const requests=[],store=new Map(),workers=[],map=mapOf();
const silence={waveform:[new Uint8Array(576),new Uint8Array(576)],spectrum:[new Uint8Array(576),new Uint8Array(576)],beat:false,beatLevel:0};
const player=new Session.MultiViewSession({catalog:()=>catalog.map(p=>({...p,kind:'nerv',scene:'radar'})),presets:async()=>new Uint8Array([1]),bitmaps:async()=>[],
  view:()=>({width:1280,height:720,dpr:1}),display:()=>({quality:'balanced',avsResolution:'classic'}),audio:()=>silence,pcm:()=>new Float32Array(1152),
  position:()=>position,duration:()=>300,playing:()=>true,visible:()=>true,reducedMotion:()=>false,songMap:()=>map,mode(){},announce(){},failed(){},failures:()=>new Set(),present(){},now:()=>stamp,
  storage:()=>({getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)}),worker(){const w={dead:false,postMessage(m){requests.push(m);queueMicrotask(()=>{if(w.dead)return;w.onmessage({data:m.type==='load'?{type:'ready',generation:m.generation}:{type:'frame',generation:m.generation,sequence:m.sequence,bitmap:{width:64,height:36,close(){}}}});});},terminate(){w.dead=true;}};workers.push(w);return w;}});
player.apply(M.parseMultiViewPlan({count:4,dynamic:{enabled:true,maxTiles:9,intensity:'normal',patterns:['wave']},timing:{enabled:true,bpm:120,offsetSeconds:0,barsPerScene:8,seed:4}}));player.enable(true);player.showControls(document.body);
let sawSplit=false;const draw=player.compositor.draw.bind(player.compositor);
player.compositor.draw=(context,composition)=>{const raw=player.runtime.images(position);if(raw.some(i=>i.current)&&raw.some(i=>!i.current)){sawSplit=true;ok(composition.images.every(i=>i.current),'loading split faces remain filled');}return draw(context,composition);};
const control=name=>document.body.all().find(n=>n['aria-label']===name);
ok(control('Dynamic').checked&&control('Intensity')&&control('Max tiles')&&control('Pattern: wave'),'dynamic controls exist');
const tick=async()=>{stamp+=16;player.frame(stamp);await flush();};for(let i=0;i<40;i++)await tick();
ok(sawSplit,'integration exercised a split waiting for its first frame');
ok(requests.some(r=>r.nerv?.seed!==undefined),'dynamic seed reaches shared worker wire');
const heldIndex=player.runtime.currentIndex(0),panes=player.plan.panes.map((p,i)=>i? p:{...p,auto:false});player.apply({...player.plan,panes});
position=27;for(let i=0;i<35;i++)await tick();equal(player.runtime.currentIndex(0),heldIndex,'dynamic Auto off holds what was actually displayed');
const layout=player.activePlan();const lock=control('Hold layout');lock.checked=true;lock.onchange();position=50;for(let i=0;i<35;i++)await tick();
equal([player.activePlan().layout,player.activePlan().count],[layout.layout,layout.count],'Hold layout captures currently displayed shot');
ok(JSON.parse(store.get('aaavs.multiView.v1')).dynamic.holdLayout,'device plan persists dynamic settings');
player.apply({...player.plan,layout:'rows',gutter:13});for(let i=0;i<5;i++)await tick();
equal([player.activePlan().layout,player.activePlan().gutter],['rows',13],'locked layout edits and gutter changes reach the director');
const beforeStep=player.runtime.currentIndex(0),order=player.director.at(position)[0].order;player.selectPane(0);player.step(1);
for(let i=0;i<35;i++)await tick();equal(player.runtime.currentIndex(0),order[(order.indexOf(beforeStep)+1)%order.length],'Next steps from the displayed dynamic tile');
player.close();ok(workers.every(w=>w.dead),'session teardown closes all workers');

// Whole-composite worst cases: simultaneous white/red/alternating tile flashes, at 4/9/16 tiles, every supported layout.
const W=64,H=36,stats=F.createFrameStats();
for(const count of [4,9,16])for(const color of [[255,255,255],[255,0,0]])for(const layout of ['grid','strips','letterbox-stack']) {
  const limiter=new F.FlashLimiter('limit'), prev=new Uint8ClampedArray(W*H*4);let limited=0;
  const boxes=M.multiViewPixelRects(layout,count,W,H,0);
  for(let frame=0;frame<240;frame++) {
    const rgba=new Uint8ClampedArray(W*H*4);
    boxes.forEach((b,i)=>{const light=(Math.floor(frame/3)+(frame<120?0:i))%2===0;for(let y=Math.ceil(b.y);y<b.y+b.height;y++)for(let x=Math.ceil(b.x);x<b.x+b.width;x++){const p=(y*W+x)*4;rgba[p]=light?color[0]:0;rgba[p+1]=light?color[1]:0;rgba[p+2]=light?color[2]:0;rgba[p+3]=255;}});
    const decision=F.limitRgbaFrame(limiter,stats,rgba,prev,W,H,frame/60);
    if(decision.limited)limited++;ok(decision.flashRate<=3&&decision.redFlashRate<=3,'composite limiter rates');prev.set(rgba);
  }
  ok(limited>0,'composite flash challenge actually limited');
}
// Optional hidden-lane parking: same identities resume without construction; every worker is released on close.
let parkingCreates=0,parkingLive=0;
const parkingClock=make({patterns:['wave'],maxTiles:4}),fullFrames=parkingClock.at(20).map(f=>f?{...f,dynamic:undefined,next:f.phase}:null);
let shownFrames=fullFrames;
const parking=new R.MultiViewRuntime({plan:parkingClock.plan,at:()=>shownFrames},{parkHidden:true,create:async()=>{parkingCreates++;parkingLive++;return {render:async()=>({width:1,height:1,close(){}}),dispose(){parkingLive--;}};},changed(){},failed(){}});
for(let i=0;i<30;i++){parking.tick(20,1000+i*16,false,true,20,false);await flush();}
const warmCreates=parkingCreates;shownFrames=fullFrames.slice(0,1);parking.tick(20,2000,false,true,20,false);await flush();
ok(parking.workerCount<=parkingClock.plan.dynamic.maxTiles,'parking bounded by maxTiles');equal(parking.images(20).length,1,'hidden lanes excluded from composition');
shownFrames=fullFrames;for(let i=0;i<20;i++){parking.tick(20,2100+i*16,false,true,20,false);await flush();}
equal(parkingCreates,warmCreates,'hidden identities resume existing workers');parking.close();equal(parkingLive,0,'parking close releases every renderer');
console.log(`Dynamic Multiview CPU checks passed (${checks} assertions); visual acceptance is separate.`);
