import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
// CPU check of how a REMASTERED preset that runs on the resident WebGPU path is sized (kind `avs-resident` in src/render-resolution.ts),
// and of the hint/report helpers in src/remaster-resident.ts. No DOM, GPU, worker or timer: resolveRender is pure and the sizer runs on a
// fake clock. The host wiring (first request, the worker's report, fallback, overlay text) is checked in tools/check-host-resolution.mjs
// section F. What it pins:
//  - a resident remaster follows Render quality exactly like a scene (device size within the hard caps; Performance/Balanced/High/Native
//    tier caps; Auto = the governor's tier, never above High), on a canvas of the render size, presented 1:1 with smoothing, and the
//    AVS resolution mode (Classic/Crisp/High and its scale) changes nothing about it;
//  - originals (kind `avs`) are unchanged in all three AVS modes, including the 1920-wide view the owner measured;
//  - the Auto governor steps a resident remaster down under slow frames and back up with headroom, never faster than its dwell, and a
//    CPU-bound remaster (frame cost independent of size) cannot make it flap: every step down that bought nothing is undone and banned;
//  - the overlay text distinguishes "AVS remaster WxH - tier" from "AVS WxH - xN.NN";
//  - the marker scan agrees with src/avs/remastered-preset.ts and never throws; the plan test matches the worker's report only.
async function load(path){const r=await build({entryPoints:[path],bundle:true,format:'esm',write:false});return import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString('base64')}`);}
const R=await load('src/render-resolution.ts'),S=await load('src/render-sizer.ts'),H=await load('src/remaster-resident.ts');
let assertions=0;const ok=(c,l)=>{assertions++;assert.ok(c,l);};const same=(a,b,l)=>{assertions++;assert.deepStrictEqual(a,b,l);};
const wh=s=>[s.width,s.height];
const view=(cssWidth,cssHeight,dpr=1,extra={})=>({cssWidth,cssHeight,dpr,...extra});

// ================================================================ resolveRender: resident = scene sizing
{
 const views=[view(1920,1021,1),view(1920,1080,2),view(2560,1440,1.5),view(1366,768,1),view(800,1600,2),view(300,200,3),view(9000,8000,4),view(1920,1080,1,{deviceWidth:1919,deviceHeight:1079})];
 for(const v of views)for(const tier of ['auto','performance','balanced','high','native'])for(const autoTier of [undefined,'performance','balanced','high','native']){
  const input={...v,tier,...(autoTier?{autoTier}:{})};
  const a=R.resolveRender({kind:'avs-resident',...input}),scene=R.resolveRender({kind:'nerv',...input});
  same(wh(a.render),wh(scene.render),`resident render equals a scene's at ${JSON.stringify(input)}`);
  same(wh(a.canvas),wh(a.render),'canvas is the render size (1:1)');
  same({...a.box},{x:0,y:0,...a.render},'drawn over the whole canvas');
  same([a.kind,a.smoothing,a.cssImageRendering,a.integerScale,a.prescale,a.metrics],['avs-resident','bilinear','auto',null,1,null],'smoothed, not pixelated, no design canvas');
  ok(a.render.width*a.render.height<=3840*2160&&Math.max(a.render.width,a.render.height)<=4096,'hard caps');
  for(const mode of ['classic','crisp','high'])for(const scale of [undefined,1,1.5,2])
   same(R.resolveRender({kind:'avs-resident',...input,avs:{mode,...(scale?{scale}:{})}}),a,`the AVS resolution mode ${mode} does not apply to a resident remaster`);
 }
 // the tier table, at the owner's 1920-wide window and at 4K
 const table=(v,rows)=>{for(const [tier,want,autoTier] of rows)same(wh(R.resolveRender({kind:'avs-resident',...v,tier,...(autoTier?{autoTier}:{})}).render),want,`${tier}${autoTier?'/'+autoTier:''} at ${v.cssWidth}x${v.cssHeight}@${v.dpr}`);};
 table(view(1920,1021,1),[['native',[1920,1021]],['high',[1920,1021]],['balanced',[1920,1021]],['performance',[1280,680]],['auto',[1920,1021]],['auto',[1280,680],'performance']]);
 table(view(1920,1080,2),[['native',[3840,2160]],['high',[2560,1440]],['balanced',[1920,1080]],['performance',[1280,720]],['auto',[2560,1440]],['auto',[2560,1440],'native'],['auto',[1920,1080],'balanced']]);
 // what the owner measured with an original preset in the same 1920-wide window: unchanged, whatever the quality
 for(const tier of ['auto','performance','balanced','high','native']){
  same(wh(R.resolveRender({kind:'avs',...view(1920,1021,1),tier}).render),[640,340],`classic original at ${tier}`);
  same(wh(R.resolveRender({kind:'avs',...view(1920,1021,1),tier,avs:{mode:'classic'}}).canvas),[1920,1021],'classic canvas');
  same(wh(R.resolveRender({kind:'avs',...view(1920,1021,1),tier,avs:{mode:'crisp'}}).render),[640,341],`crisp original at ${tier}`);
  same(wh(R.resolveRender({kind:'avs',...view(1920,1021,1),tier,avs:{mode:'high'}}).render),[1280,681],`high original at ${tier} (default scale 2)`);
  same(wh(R.resolveRender({kind:'avs',...view(1920,1021,1),tier,avs:{mode:'high',scale:1}}).render),[640,340],`high original at ${tier} (the governor's 1x step: what the owner measured)`);
 }
 // a garbage kind is still an original; garbage input never throws for the new kind
 same(R.resolveRender({kind:'bogus',...view(1920,1021,1),tier:'native'}).kind,'avs');
 for(const bad of [null,undefined,{},{kind:'avs-resident'},{kind:'avs-resident',cssWidth:NaN,cssHeight:-1,dpr:0,tier:'x'},{kind:'avs-resident',cssWidth:1e300,cssHeight:1e300,dpr:1e9,tier:'native'}]){
  const r=R.resolveRender(bad);ok(Number.isFinite(r.render.width)&&Number.isFinite(r.render.height)&&r.render.width>=1&&r.render.height>=1,`finite size for ${JSON.stringify(bad)}`);
 }
}

// ================================================================ overlay text and the transition surface
{
 const rem=R.resolveRender({kind:'avs-resident',...view(1920,1021,1),tier:'auto'}),orig=R.resolveRender({kind:'avs',...view(1920,1021,1),tier:'auto'});
 same(R.describeResolved(rem),'AVS remaster 1920x1021 - high','a resident remaster shows its real size and tier');
 same(R.describeResolved(orig),'AVS 640x340 - x3.00','an original keeps its classic text');
 ok(R.describeResolved(rem)!==R.describeResolved(orig)&&!/remaster/.test(R.describeResolved(orig)));
 same(R.describeResolved(R.resolveRender({kind:'avs-resident',...view(1920,1080,2),tier:'native'})),'AVS remaster 3840x2160 - native');
 const t=(a,b)=>R.transitionSurface({render:a.render,kind:a.kind},{render:b.render,kind:b.kind});
 same(t(orig,orig).smooth,false,'two originals keep the nearest transition');
 same(t(orig,rem).smooth,true,'an original and a remaster blend smoothed');same(t(rem,orig).smooth,true);same(t(rem,rem).smooth,true);
 same(wh(t(orig,rem).size),wh(rem.render),'the larger plate wins');same(wh(t(rem,orig).size),wh(rem.render));
}

// ================================================================ sizer: debounce, signature, tiers, governor
function makeSizer(css={width:1920,height:1080},dpr=2,prefs){
 const host={t:0,css,ratio:dpr};
 return {host,sizer:new S.RenderSizer({cssSize:()=>host.css,dpr:()=>host.ratio,now:()=>host.t},prefs)};
}
{
 // resident sizes settle for 250 ms (a resize rebuilds the retained feedback state); an original keeps its own entry
 const {host,sizer}=makeSizer({width:1920,height:1080},1);
 const first=sizer.resolve('avs-resident');same(wh(first.render),[1920,1080]);
 host.css={width:1280,height:720};host.t+=10;same(wh(sizer.resolve('avs-resident').render),[1920,1080],'held at first (the change was first seen at t=10)');
 host.t+=100;same(wh(sizer.resolve('avs-resident').render),[1920,1080],'held 110 ms');
 host.t+=139;same(wh(sizer.resolve('avs-resident').render),[1920,1080],'held 249 ms');
 host.t+=11;same(wh(sizer.resolve('avs-resident').render),[1280,720],'adopted 250 ms after the first differing resolve (the AVS settle, not the 120 ms vector one)');
 // a quality change commits at once; an AVS resolution change does not touch a remaster at all
 sizer.setPrefs({...sizer.prefs,quality:'performance'});same(wh(sizer.resolve('avs-resident').render),[1280,720]);
 sizer.setPrefs({...sizer.prefs,quality:'native'});host.css={width:1920,height:1080};
 const before=sizer.resolve('avs-resident');host.t+=300;sizer.resolve('avs-resident');
 for(const avsResolution of ['crisp','high','classic']){sizer.setPrefs({...sizer.prefs,avsResolution});const r=sizer.resolve('avs-resident');same(r.key,before.key,`AVS mode ${avsResolution} leaves the remaster's surfaces alone`);}
 same(wh(sizer.resolve('avs').render),[640,360],'and an original in the same sizer is still classic');
 // fixed tiers: a resident frame feeds nothing (only Auto drives), and an original feeds nothing either way
 sizer.setPrefs({...sizer.prefs,quality:'high'});
 for(let i=0;i<400;i++){host.t+=17;ok(!sizer.recordFrame('avs-resident',60),'a fixed tier never changes');}
 sizer.setPrefs({...sizer.prefs,quality:'auto',avsResolution:'classic'});
 for(let i=0;i<400;i++){host.t+=17;ok(!sizer.recordFrame('avs',60),'an original never feeds the governor in classic mode');}
}
{
 // Auto: the governor steps a remaster down under slow frames, and the surface follows at once
 const {host,sizer}=makeSizer({width:1920,height:1080},2);
 same(wh(sizer.resolve('avs-resident').render),[2560,1440],'Auto starts at High');
 let steps=0,at=0;
 for(let i=1;i<=200&&!steps;i++){host.t+=16.7;if(sizer.recordFrame('avs-resident',30)){steps++;at=i;}}
 ok(at>=12&&at<=60,`stepped down after ${at} slow frames`);
 same(wh(sizer.resolve('avs-resident').render),[1920,1080],'the next resolve is the Balanced size');
 same(sizer.resolve('avs-resident').tier,'balanced');
 // the work ladder: on a display where two tiers render the same pixels the governor skips to a cheaper one (never a step that changes nothing)
 const small=makeSizer({width:1920,height:1080},1);
 same(wh(small.sizer.resolve('avs-resident').render),[1920,1080]);
 let moved=0;for(let i=1;i<=400;i++){small.host.t+=16.7;const r=small.sizer.resolve('avs-resident');if(small.sizer.recordFrame('avs-resident',r.render.width*r.render.height/1e6*12))moved++;}
 same(wh(small.sizer.resolve('avs-resident').render),[1280,720],'High and Balanced draw the same pixels at 1080p, so the step goes straight to Performance');
 ok(moved<=2,`and stops there (${moved} changes)`);
}
/** Run `seconds` of 60 Hz frames whose cost is `cost(render)`; the list of {t, size} for every size change. */
function simulate(sizer,host,seconds,cost,jitter=0){
 const changes=[];let seed=12345,last=wh(sizer.resolve('avs-resident').render).join('x');
 for(let i=0;i<seconds*60;i++){
  host.t+=1000/60;
  const r=sizer.resolve('avs-resident');seed=(Math.imul(seed,1103515245)+12345)>>>0;
  const noise=jitter?1+jitter*(((seed>>>8)/16777216)*2-1):1;
  sizer.recordFrame('avs-resident',cost(r.render)*noise);
  const key=wh(sizer.resolve('avs-resident').render).join('x');
  if(key!==last){changes.push({t:host.t,size:key});last=key;}
 }
 return changes;
}
const minGap=c=>c.length<2?Infinity:Math.min(...c.slice(1).map((x,i)=>x.t-c[i].t));
{
 // a GPU-bound remaster: cost follows the pixels. Overloaded at High, comfortable at Balanced: one step down and no more.
 const {host,sizer}=makeSizer({width:1920,height:1080},2);
 const c=simulate(sizer,host,300,r=>r.width*r.height/1e6*5.5);
 same(c.map(x=>x.size),['1920x1080'],'a GPU-bound remaster steps down once and stays there for five minutes');
 ok(c[0].t<3000,`and does it within seconds (${Math.round(c[0].t)} ms)`);
}
{
 // load drops (a lighter preset, a quiet passage): headroom steps it back up, after the ban, and it then stays
 const {host,sizer}=makeSizer({width:1920,height:1080},2);
 const heavy=r=>r.width*r.height/1e6*5.5,light=r=>r.width*r.height/1e6*0.9;
 let c=simulate(sizer,host,20,heavy);same(c.map(x=>x.size),['1920x1080']);const left=c[0].t;
 c=simulate(sizer,host,200,light);
 same(c.map(x=>x.size),['2560x1440'],'with headroom Auto raises the size again, once');
 ok(c[0].t-left>=60000,`not before the one-minute ban on the tier it left (${Math.round(c[0].t-left)} ms)`);
}
{
 // a CPU-bound remaster: frame cost does not depend on the size. A step down buys nothing, so it is undone and the lower tier banned; the
 // governor must not walk the resolution back and forth every few seconds (every change restarts the retained feedback state).
 for(const flat of [30,22,18]){
  const {host,sizer}=makeSizer({width:1920,height:1080},2);
  const c=simulate(sizer,host,600,()=>flat);
  ok(c.length<=2*Math.ceil(600/60)+2,`cost ${flat} ms flat: ${c.length} changes in ten minutes`);
  // The existing governor undoes a fruitless step right after its judging window (30 warm-up + 60 judged frames = 1.5 s), then leaves that
  // tier alone for GOVERNOR_BAN_MS: at most one down/undo pair a minute, never a walk back and forth.
  ok(minGap(c)>=1400,`a step is judged before it is undone (min gap ${Math.round(minGap(c))} ms)`);
  for(let k=2;k<c.length;k+=2)ok(c[k].t-c[k-1].t>=R.GOVERNOR_BAN_MS-1,`the fruitless tier waits out the ban before another try (${Math.round(c[k].t-c[k-1].t)} ms)`);
 }
 // noisy cost near the budget, GPU-bound: bounded, and never faster than the dwell
 for(const jitter of [0.15,0.4]){
  const {host,sizer}=makeSizer({width:3840,height:2160},1);
  const c=simulate(sizer,host,600,r=>r.width*r.height/1e6*4.4,jitter);
  ok(c.length<=24,`noisy (${jitter}) near-budget cost: ${c.length} changes in ten minutes`);
  ok(minGap(c)>=1400,`min gap ${Math.round(minGap(c))} ms`);
 }
}

// ================================================================ marker hint and the worker's report
{
 const text=readFileSync('src/avs/remastered-preset.ts','utf8');
 const prefix=/const PREFIX = '([^']+)';/.exec(text)?.[1];
 ok(prefix,'remastered-preset.ts still declares its PREFIX');
 const enc=new TextEncoder(),marker=n=>enc.encode(prefix.replace(/\\n/g,'\n')+'a'.repeat(64)+'\0'+n);
 const withTail=(tail,pad=40)=>{const b=new Uint8Array(pad+tail.length);b.set(tail,pad);return b;};
 ok(H.hasRemasteredMarker(withTail(marker(''))),'the marker text of remastered-preset.ts is recognised');
 ok(H.hasRemasteredMarker(withTail(marker(''),0)),'at offset 0');
 ok(H.hasRemasteredMarker(withTail(enc.encode(prefix.replace(/\\n/g,'\n')+'a'.repeat(64)+'\nexact-dm=2.7\0'))),'with a lane line');
 ok(!H.hasRemasteredMarker(new Uint8Array(4)),'the fixture preset is not marked');
 ok(!H.hasRemasteredMarker(new Uint8Array(0)));
 ok(!H.hasRemasteredMarker(enc.encode('AAAVS REMASTERED resident-v2\nsource-sha256='+'a'.repeat(64))),'another profile is not the resident-v1 marker');
 ok(!H.hasRemasteredMarker(enc.encode('AAAVS REMASTERED resident-v1 source-sha256=')),'text without the line break');
 ok(!H.hasRemasteredMarker(enc.encode('AAAVS REMASTERED resident-v1\nsource-sha256').slice(0,-3)),'a truncated marker');
 for(const bad of [null,undefined,'AAAVS REMASTERED resident-v1\nsource-sha256=',42,{},[1,2,3],new ArrayBuffer(100)])ok(!H.hasRemasteredMarker(bad),`not bytes: ${typeof bad}`);
 ok(!H.hasRemasteredMarker(new Uint8Array(2e6)),'a large unmarked preset is scanned without trouble');
 ok(H.planIsResident('REMASTERED resident-v1: retained feedback, lists and pixel effects on GPU; enhanced movement'),'the worker\'s resident plan text');
 for(const bad of ['REMASTERED CPU fallback: component controls require the exact CPU graph','exact CPU fallback','',undefined,null,7,'remastered resident-v1','x REMASTERED resident-v1'])ok(!H.planIsResident(bad),`not a resident plan: ${String(bad)}`);
 // the worker really sends both signals this host relies on
 const worker=readFileSync('src/avs-render.worker.ts','utf8');
 ok(/type: 'ready'[^;]*renderer: 'avs-resident'/.test(worker),'the worker\'s resident ready message carries renderer: avs-resident');
 ok(worker.includes("gpuEffectPlan: 'REMASTERED resident-v1"),'and its resident frames report a plan beginning "REMASTERED resident-v1"');
 ok((worker.match(/preset: originalPreset, renderer: 'avs-resident'/g)??[]).length===1,'only the resident path claims it');
}
console.log(`Remaster resolution: resident remasters sized by Render quality like scenes (tiers, device size, caps, AVS mode ignored), originals unchanged in classic/crisp/high, 250 ms settle, Auto governor steps down and up, bounded and judged (GPU-bound, CPU-bound, noisy), overlay text, transition smoothing, marker hint and plan report PASS (${assertions} assertions)`);
