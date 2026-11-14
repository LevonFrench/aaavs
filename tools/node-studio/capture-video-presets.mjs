// Real native graph evidence on the owner's installed Edge GPU.
// node tools/node-studio/capture-video-presets.mjs [--ids id,id] [--no-video] [--seconds 5]
// Optional --manifest, --output, --times 1.25,3.5,7.75,12.25, --headed, --width, --height, --skip-gallery.
// A full bank capture also verifies the local gallery; --ids previews omit the gallery pass.
// This tool never edits graphs, manifests, goldens, product source or renderer code.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const argv=process.argv.slice(2), flag=name=>argv.includes('--'+name), opt=(name,fallback)=>{const i=argv.indexOf('--'+name);return i>=0?argv[i+1]:fallback;};
const manifestFile=resolve(root,opt('manifest','presets/node-video/manifest.json'));
const output=resolve(root,opt('output','docs/design/node-studio/screenshots/video-presets'));
const inside=p=>p===root||p.startsWith(root+sep);
assert(inside(manifestFile)&&inside(output),'Manifest and output must remain inside this checkout');
const manifestBytes=readFileSync(manifestFile,'utf8'),manifest=JSON.parse(manifestBytes);
assert(manifest.format==='aaavs-node-video-bank'&&manifest.version===1,'Expected aaavs-node-video-bank manifest version 1');
const all=manifest.entries??manifest.presets;assert(Array.isArray(all)&&all.length,'Manifest must contain entries');
const ids=opt('ids','').split(',').filter(Boolean);
const entries=all.filter(e=>!ids.length||ids.includes(e.id));assert(entries.length,'No matching preset entries');
if(ids.length)assert(ids.every(id=>entries.some(e=>e.id===id)),'Unknown --ids value');
const times=String(opt('times','1.25,3.5,7.75,12.25')).split(',').map(Number);
assert(times.length&&times.every(t=>Number.isFinite(t)&&t>=0),'Capture times must be nonnegative numbers');
const seconds=Number(opt('seconds','5'));assert(seconds>0&&seconds<=30,'Footage seconds must be within (0,30]');
const viewport={width:Number(opt('width','1920')),height:Number(opt('height','1080'))};
const executable=String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`;
assert(existsSync(executable),'Installed Edge required');assert(existsSync(join(root,'dist/main.js'))&&existsSync(join(root,'dist/studio-next.js')),'Run npm run build before capture');
mkdirSync(output,{recursive:true});
const scratch=join(root,'.tmp/node-video-presets');mkdirSync(scratch,{recursive:true});
await build({entryPoints:[join(root,'tools/node-studio/video-presets-harness.ts')],outfile:join(scratch,'harness.js'),bundle:true,format:'iife',platform:'browser',target:'es2022',logLevel:'silent',loader:{'.wgsl':'text','.bmp':'dataurl','.avs':'dataurl'}});
const report={created:new Date().toISOString(),status:'running',scope:'Real native renderer with authored editable graphs; labelled procedural frame inputs at each entry capture BPM and deterministic drive hook; protected presentation uses the production FlashGate in limit mode. Silent motion footage is visual sync evidence, not a music-video acceptance.',manifest:manifestFile,manifestSha256:createHash('sha256').update(manifestBytes).digest('hex'),executable,browser:null,gpu:null,viewport,times,seconds,imageFormat:{format:'jpeg',quality:90,lossless:false,contactSheets:'Entry sheets JPEG90; overview PNG sheets are derived from the JPEG90 images',metrics:'Raw protected canvas RGBA before image compression; raw SHA equality is separate from JPEG bytes'},checks:[],entries:[],contactSheet:null,contactPages:[],gallery:null,bankRecovery:null,expectedFaults:[],pageErrors:[],consoleErrors:[],consoleWarnings:[],httpErrors:[],failedRequests:[],failure:null,ownerAcceptance:'pending'};
const reportFile=join(output,'capture.json');
const check=(condition,message)=>{assert(condition,message);report.checks.push(message);};
let server,browser,page,editor,origin,serverLog='';
async function startServer(){server=spawn(process.execPath,[join(root,'tools/serve.mjs')],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,PORT:'0',AAAVS_OSC_PORT:'0'}});return new Promise((done,reject)=>{const timer=setTimeout(()=>reject(new Error('Server startup timed out: '+serverLog.slice(-800))),15000);const receive=chunk=>{serverLog+=String(chunk);const match=/http:\/\/127\.0\.0\.1:\d+/.exec(serverLog);if(match){clearTimeout(timer);done(match[0]);}};server.stdout.on('data',receive);server.stderr.on('data',receive);server.once('error',e=>{clearTimeout(timer);reject(e);});server.once('exit',code=>{clearTimeout(timer);reject(new Error('Server exited '+code));});});}
function track(p,{injectedManifest503=false}={}){p.on('pageerror',e=>report.pageErrors.push(String(e)));p.on('console',m=>{if(m.type()==='error'&&!/favicon/.test(m.location().url)&&!/^Failed to load resource: the server responded with a status of 404/.test(m.text())&&!(injectedManifest503&&/^Failed to load resource: the server responded with a status of 503/.test(m.text())))report.consoleErrors.push(m.text());if(m.type()==='warning')report.consoleWarnings.push(m.text());});p.on('response',r=>{if(r.status()>=400&&!/favicon\.ico/.test(r.url())){const failure={status:r.status(),url:r.url().replace(origin??'','')};if(injectedManifest503&&r.status()===503&&r.headers()['x-aaavs-capture-fault']==='manifest-startup-503')report.expectedFaults.push({...failure,fixture:'Deliberately intercepted first bank request; recovery is checked'});else report.httpErrors.push(failure);}});p.on('requestfailed',r=>report.failedRequests.push({url:r.url().replace(origin??'',''),error:r.failure()?.errorText}));}
async function open(p,url){await p.goto(origin+url,{waitUntil:'domcontentloaded'});await p.waitForFunction(()=>Boolean(window.__aaavsEngine),null,{timeout:60000});await p.addScriptTag({url:origin+'/.tmp/node-video-presets/harness.js'});await p.waitForFunction(()=>window.__videoPresetHarness?.ready);await p.locator('#stage').click({position:{x:24,y:24}});await p.evaluate(()=>{window.__aaavsEngine.flash.set('limit');window.__aaavsEngine.transport.test(128);});await p.waitForFunction(()=>window.__aaavsEngine.readout().time>.35&&window.__aaavs.audio.ctx.state==='running',null,{timeout:20000});await pause(p);}
async function pause(p){await p.evaluate(async()=>{if(window.__aaavsEngine.readout().playing)await window.__aaavsEngine.transport.toggle();});await p.waitForFunction(()=>!window.__aaavsEngine.readout().playing);}
async function seek(p,t){await p.evaluate(t=>window.__aaavsEngine.transport.seek(t),t);await p.waitForFunction(t=>Math.abs(window.__videoPresetHarness.last?.t-t)<1e-6,t,{timeout:10000});await p.evaluate(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));await window.__aaavs.gpu.device.queue.onSubmittedWorkDone();});}
async function pixels(p){return p.evaluate(async()=>{const c=document.getElementById('native-stage'),x=c?.getContext('2d');if(!x)throw new Error('Protected native canvas unavailable');const rgba=x.getImageData(0,0,c.width,c.height).data;let nonblack=0,sum=0,peak=0,count=0;const colours=new Set(),stride=Math.max(1,Math.floor(c.width*c.height/20000));for(let i=0;i<rgba.length;i+=stride*4){count++;const v=rgba[i]+rgba[i+1]+rgba[i+2];sum+=v;peak=Math.max(peak,rgba[i],rgba[i+1],rgba[i+2]);if(v>18)nonblack++;colours.add(`${rgba[i]>>4},${rgba[i+1]>>4},${rgba[i+2]>>4}`);}const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',rgba));return {width:c.width,height:c.height,nonblackFraction:nonblack/count,meanRgbSum:sum/count,peak,colourBins:colours.size,sha256:Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join(''),flashMode:window.__aaavsEngine.flash.mode,flashAvailable:window.__aaavsEngine.readout().flashAvailable};});}
async function saveCanvas(p,path){const encoded=await p.evaluate(()=>document.getElementById('native-stage').toDataURL('image/jpeg',.9).split(',')[1]);writeFileSync(path,Buffer.from(encoded,'base64'));}
async function sheet(p,items,path,columns=4,tileWidth=384,tileHeight=216){const paths=items.map(i=>({src:origin+'/'+relative(root,i.path).split(sep).join('/'),label:i.label}));const encoded=await p.evaluate(async({items,columns,tileWidth,tileHeight,jpeg})=>{const labelHeight=30,pad=12,rows=Math.ceil(items.length/columns),canvas=document.createElement('canvas');canvas.width=columns*tileWidth+(columns+1)*pad;canvas.height=rows*(tileHeight+labelHeight)+(rows+1)*pad;const ctx=canvas.getContext('2d');ctx.fillStyle='#171717';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.font='13px Segoe UI, sans-serif';for(let i=0;i<items.length;i++){const im=new Image();im.src=items[i].src;await im.decode();const x=pad+(i%columns)*(tileWidth+pad),y=pad+Math.floor(i/columns)*(tileHeight+labelHeight+pad);ctx.drawImage(im,x,y,tileWidth,tileHeight);ctx.fillStyle='#e4e4e4';ctx.fillText(items[i].label,x,y+tileHeight+21,tileWidth);}return canvas.toDataURL(jpeg?'image/jpeg':'image/png',jpeg?.9:undefined).split(',')[1];},{items:paths,columns,tileWidth,tileHeight,jpeg:/\.jpe?g$/i.test(path)});writeFileSync(path,Buffer.from(encoded,'base64'));}

async function verifyEditor(p,entry,folder,t){
  if(entry.gaps?.length)check((await p.locator(`.item[data-entry="graph:${entry.id}"]`).getAttribute('title')).includes(entry.gaps[0]),entry.id+': bank tooltip includes the saved approximation note');
  await Promise.all([p.waitForResponse(r=>r.url().endsWith('/presets/node-video/manifest.json')&&r.status()===200),p.getByRole('button',{name:'Refresh bank',exact:true}).click()]);
  await p.waitForFunction(count=>window.__aaavsStudio.entries().filter(e=>e.id.startsWith('graph:')).length===count,all.length);
  const bankRows=await p.locator('#library .item[data-entry^="graph:"]').evaluateAll(es=>es.map(e=>e.dataset.entry));check(bankRows.length===all.length&&new Set(bankRows).size===all.length,'Refresh bank preserves exactly one visible row per saved graph');
  const before=await p.evaluate(()=>window.__videoPresetHarness.snapshotGraph());
  const fields=await p.locator('#properties input[type="number"][data-field]:visible').evaluateAll(es=>es.map(e=>({field:e.dataset.field,value:e.value,label:e.closest('.prow')?.textContent??'',disabled:e.disabled})));
  const chosen=fields.find(f=>!f.disabled&&f.value.trim()!==''&&Number.isFinite(Number(f.value)));assert(chosen,'Selected source has an editable numeric property');
  const next=Number((Number(chosen.value)*.96+.001).toPrecision(6));
  const field=p.locator(`#properties input[data-field="${chosen.field}"]`);await field.fill(String(next));await field.press('Tab');
  await p.waitForFunction(before=>window.__videoPresetHarness.snapshotGraph()!==before,before);
  check(await p.evaluate(()=>window.__aaavsStudio.model.compile.ok),entry.id+': a real Properties input edits and recompiles the graph');
  const edited=await p.evaluate(()=>window.__videoPresetHarness.snapshotGraph());
  await p.keyboard.press('Control+z');await p.waitForFunction(before=>window.__videoPresetHarness.snapshotGraph()===before,before);
  check(await p.evaluate(()=>window.__aaavsStudio.model.compile.ok),entry.id+': keyboard undo restores the exact graph snapshot');
  const fault=await p.evaluate(async()=>{
    const ui=window.__aaavsStudio,m=ui.model,id=m.focused,n=m.graph.nodes.find(n=>n.id===id);if(!n?.kind.startsWith('pass:'))throw new Error('Select a source pass for the refusal fixture');
    const lastGood=m.lastGood,lane=ui.engine.readout().lane,name=ui.engine.readout().name;
    m.patchNode(id,{props:{...n.props,family:'operator'}});
    await ui.refresh();return {id,lastGoodRetained:m.lastGood===lastGood,laneBefore:lane,nameBefore:name,errors:m.compile.ok?[]:m.compile.errors};
  });
  report.editorFixture=fault;
  check(fault.lastGoodRetained&&fault.errors.some(e=>e.node===fault.id),entry.id+': refusal remains on the offending source and retains the last good compile');
  const offending=p.locator(`.node[data-node="${fault.id}"].error .errmsg`);await offending.waitFor({state:'visible'});const diagnostic=await offending.textContent();
  await p.evaluate(()=>window.__aaavsEngine.transport.toggle());await p.waitForTimeout(300);await pause(p);
  const retained=await p.evaluate(()=>({readout:window.__aaavsEngine.readout(),drive:window.__videoPresetHarness.summary()}));
  const metrics=await pixels(p);
  check(retained.readout.lane===fault.laneBefore&&retained.readout.name===fault.nameBefore&&metrics.nonblackFraction>.001&&metrics.flashMode==='limit',entry.id+': last-good protected native picture continues during a compile refusal');
  const refusalPath=join(folder,'editor-refusal.jpg');await p.screenshot({path:refusalPath,animations:'disabled',type:'jpeg',quality:90});
  await p.keyboard.press('Control+z');await p.waitForFunction(before=>window.__aaavsStudio.model.compile.ok&&window.__videoPresetHarness.snapshotGraph()===before,before);await seek(p,t);
  return {librarySelection:'graph:'+entry.id,property:{...chosen,next,graphChanged:before!==edited},undoSnapshotExact:true,refusal:{fixture:'intentional source/operator family mismatch in session memory only',...fault,diagnostic,path:refusalPath,retained,metrics},restored:true};
}

async function verifyBankRecovery(){
  const p=await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:1});let intercepted=false;track(p,{injectedManifest503:true});
  await p.route('**/presets/node-video/manifest.json',async route=>{if(!intercepted){intercepted=true;await route.fulfill({status:503,contentType:'text/plain',headers:{'x-aaavs-capture-fault':'manifest-startup-503'},body:'Capture fixture: temporarily unavailable bank'});}else await route.continue();});
  await p.goto(origin+'/studio-next?notimer=1',{waitUntil:'domcontentloaded'});await p.waitForFunction(()=>window.__aaavsStudio?.ready&&/503/.test(document.getElementById('studio-notice').textContent));
  check(intercepted&&await p.evaluate(()=>window.__aaavsStudio.entries().filter(e=>e.id.startsWith('graph:')).length===0),'A controlled first bank HTTP503 leaves the editor usable with no partial graph rows');
  await p.locator('#library .ptabs button').filter({hasText:'VJ Bank'}).click();await p.getByRole('button',{name:'Refresh bank',exact:true}).click();
  await p.waitForFunction(count=>window.__aaavsStudio.entries().filter(e=>e.id.startsWith('graph:')).length===count,all.length);await p.waitForLoadState('networkidle');
  const rows=await p.locator('#library .item[data-entry^="graph:"]').evaluateAll(es=>es.map(e=>e.dataset.entry));check(rows.length===all.length&&new Set(rows).size===all.length,'Refresh bank recovers every unique graph after an injected initial HTTP503');
  report.bankRecovery={initialFault:503,editorUsable:true,refreshRecovered:true,uniqueRows:rows.length};await p.close();
}

async function verifyGallery(){
  const p=await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:1});track(p);
  await p.goto(origin+'/presets/node-video/gallery.html',{waitUntil:'domcontentloaded'});await p.waitForFunction(()=>document.querySelectorAll('#pairs .pair').length>0);await p.waitForLoadState('networkidle');
  const pairCount=new Set(all.map(e=>e.pairId)).size;
  check(await p.locator('#pairs .pair').count()===pairCount&&await p.locator('#pairs .entry').count()===all.length,'Gallery displays every saved study/original pair');
  await p.locator('#view').selectOption('reconstruction');await p.waitForLoadState('networkidle');check(await p.locator('#pairs .creative').count()===0&&await p.locator('#pairs .study').count()===all.filter(e=>e.variant==='reconstruction').length,'Gallery study filter is exact');
  await p.locator('#view').selectOption('creative');await p.waitForLoadState('networkidle');check(await p.locator('#pairs .study').count()===0&&await p.locator('#pairs .creative').count()===all.filter(e=>e.variant==='creative').length,'Gallery original filter is exact');
  await p.locator('#view').selectOption('both');await p.waitForLoadState('networkidle');
  const first=all.find(e=>e.variant==='reconstruction');assert(first,'Gallery requires a study');
  await p.locator('#search').fill(first.name);await p.waitForLoadState('networkidle');check(await p.locator('#pairs .pair').count()===1&&await p.locator('#pairs .entry').count()===2,'Gallery search retains the selected study and original as a pair');
  await p.locator('#search').fill('__capture_no_such_setup__');check(await p.locator('#pairs .pair').count()===0&&/No presets match/.test(await p.locator('#pairs').textContent()),'Gallery empty search state is visible');
  await p.locator('#search').fill('');await p.waitForLoadState('networkidle');
  const wide=join(output,'gallery.jpg');await p.screenshot({path:wide,animations:'disabled',type:'jpeg',quality:90});
  await p.setViewportSize({width:800,height:1080});await p.waitForTimeout(150);const narrow=join(output,'gallery-narrow.jpg');await p.screenshot({path:narrow,animations:'disabled',type:'jpeg',quality:90});
  check(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Gallery fits the 800 pixel viewport without horizontal overflow');
  await p.setViewportSize({width:1920,height:1080});await p.waitForLoadState('networkidle');
  await p.getByRole('button',{name:'Edit this graph',exact:true}).first().click();await p.waitForURL('**/studio-next#**');await p.waitForFunction(()=>window.__aaavsStudio?.ready);
  await p.addScriptTag({url:origin+'/.tmp/node-video-presets/harness.js'});
  const json=readFileSync(resolve(dirname(manifestFile),first.graphFile),'utf8');check(await p.evaluate(json=>window.__videoPresetHarness.loadedGraphMatches(json),json),'Gallery Edit this graph loads the identical canonical graph into Node Studio');
  check(await p.evaluate(()=>window.__aaavsStudio.model.compile.ok),'Graph opened by gallery compiles in the real editor');
  report.gallery={path:'/presets/node-video/gallery.html',pairCount,entries:all.length,wide,narrow,narrowViewport:{width:800,height:1080},openedEntry:first.id,canonicalGraphExact:true};await p.close();
}
try{
  origin=await startServer();
  browser=await chromium.launch({executablePath:executable,headless:!flag('headed'),args:['--ignore-gpu-blocklist','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});report.browser=browser.version();
  page=await browser.newPage({viewport,deviceScaleFactor:1});page.setDefaultTimeout(20000);track(page);await open(page,'/tools/node-studio/video-presets-harness.html?notimer=1');
  report.gpu=await page.evaluate(async()=>{const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'}),info=adapter?.info;const canvas=document.createElement('canvas'),gl=canvas.getContext('webgl2'),ext=gl?.getExtension('WEBGL_debug_renderer_info');return {adapter:info?{vendor:info.vendor,architecture:info.architecture,device:info.device,description:info.description,isFallbackAdapter:adapter.isFallbackAdapter??false}:null,webgl:ext?{vendor:gl.getParameter(ext.UNMASKED_VENDOR_WEBGL),renderer:gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)}:null,crossOriginIsolated};});
  check(Boolean(report.gpu.adapter)&&!report.gpu.adapter.isFallbackAdapter&&!/swiftshader|software|llvmpipe|lavapipe|microsoft basic render|warp/i.test(JSON.stringify(report.gpu)),'Installed Edge uses a real hardware WebGPU adapter');check(report.gpu.crossOriginIsolated,'Native engine runs in an isolated local worker environment');
  editor=await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:1});editor.setDefaultTimeout(20000);track(editor);await open(editor,'/studio-next?notimer=1');await editor.waitForFunction(()=>window.__aaavsStudio?.ready);
  const gallery=[];
  for(const entry of entries){
    assert(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(entry.id),'Entry id must be a safe file name');
    const graphPath=resolve(dirname(manifestFile),entry.graphFile??entry.file);assert(inside(graphPath),'Graph path leaves the checkout');const json=readFileSync(graphPath,'utf8');
    const folder=join(output,entry.id);mkdirSync(folder,{recursive:true});const bpm=entry.captureBpm??entry.bpm??manifest.defaults?.captureBpm??manifest.bpm??128;
    const compiled=await page.evaluate(({json,bpm})=>window.__videoPresetHarness.install(json,bpm),{json,bpm});check(compiled.targets.length>0,entry.id+': real graph compiles with active drivable wires');
    const result={editorInteractions:null,coldSeek:null,gpuWaveform:null,id:entry.id,name:entry.name??entry.title??entry.id,variant:entry.variant,pairId:entry.pairId,summary:entry.summary,sourceRefs:entry.sourceRefs,gaps:entry.gaps,tags:entry.tags,visualStatus:entry.visualStatus,fixtureBpm:bpm,graphPath,graphSha256:createHash('sha256').update(json).digest('hex'),compiled,captures:[],driverSeek:null,video:null,editor:null,editorDetail:null,contactSheet:null};report.entries.push(result);
    for(const t of times){await seek(page,t);const metrics=await pixels(page);check(metrics.flashMode==='limit'&&metrics.flashAvailable,`${entry.id} @ ${t}: production native FlashGate is available and limited`);check(metrics.nonblackFraction>.001&&metrics.colourBins>4,`${entry.id} @ ${t}: native picture is nonblank`);const path=join(folder,`t${t.toFixed(3).replace('.','-')}.jpg`);await saveCanvas(page,path);const drive=await page.evaluate(()=>window.__videoPresetHarness.summary());result.captures.push({time:t,path,metrics,drive});console.log(`saved ${entry.id} @ ${t}`);}
    const at=times[Math.min(1,times.length-1)];await seek(page,at);const before=await page.evaluate(()=>window.__videoPresetHarness.summary());await seek(page,times[times.length-1]);await seek(page,at);const after=await page.evaluate(()=>window.__videoPresetHarness.summary());
    check(JSON.stringify(before.last.values)===JSON.stringify(after.last.values),entry.id+': driven values repeat exactly after an out-of-order seek');
    const rawDirect=await page.evaluate(t=>window.__videoPresetHarness.direct(t),at);result.driverSeek={time:at,repeatExact:JSON.stringify(before.last.values)===JSON.stringify(after.last.values),directExact:JSON.stringify(rawDirect)===JSON.stringify(after.last.values),before:before.last,after:after.last,protectedPixelsNote:'Flash presentation history and feedback can change pixels; driver equality is the deterministic claim.'};check(result.driverSeek.directExact,entry.id+': direct deterministic signal evaluation matches runtime hook');
    const targetChange=compiled.targets.some((_,i)=>result.captures.some((c,j,a)=>j&&c.drive.last.values[i]!==a[0].drive.last.values[i]));check(targetChange,entry.id+': at least one wired destination changes across the captured media times');
    if(report.entries.length===1){result.gpuWaveform=await page.evaluate(()=>window.__videoPresetHarness.proveGpuWaveform());check(result.gpuWaveform.exact&&result.gpuWaveform.nonzero>0,entry.id+': fixture waveform exactly matches the actual renderer GPU audio buffer');}
    const writes=result.captures.flatMap(c=>c.drive.last.writes);
    check(writes.length>0&&writes.every(w=>w.applied!==undefined&&JSON.stringify(w.expectedApplied)===JSON.stringify(w.applied)),entry.id+': resolved parameter, gated/clamped opacity and post writes reach the real runtime destinations');
    if(report.entries.length===1){
      const cold=await browser.newPage({viewport,deviceScaleFactor:1});track(cold);await open(cold,'/tools/node-studio/video-presets-harness.html?notimer=1');
      await cold.evaluate(({json,bpm})=>window.__videoPresetHarness.install(json,bpm),{json,bpm});await seek(cold,at);
      const coldDrive=await cold.evaluate(()=>window.__videoPresetHarness.summary()),coldPixels=await pixels(cold),coldPath=join(folder,`cold-t${at.toFixed(3).replace('.','-')}.jpg`);await saveCanvas(cold,coldPath);
      const warmPixels=await pixels(page);const exact=JSON.stringify(coldDrive.last.values)===JSON.stringify(after.last.values);
      check(exact,entry.id+': fresh browser page and out-of-order seek produce identical driven values');
      result.coldSeek={time:at,driverExact:exact,drive:coldDrive.last,coldPixels,warmPixels,protectedPixelsExact:coldPixels.sha256===warmPixels.sha256,path:coldPath,note:'Signal equality and resolved destination writes are asserted. Opacity is normalized by production drivenLayers. Feedback and photosensitivity presentation retain frame history; protected picture equality is recorded without claiming it.'};await cold.close();
    }
    if(!flag('no-video')){await seek(page,Math.max(0,times[0]));const recording=await page.evaluate(()=>window.__videoPresetHarness.startRecording(30));await page.evaluate(()=>window.__aaavsEngine.transport.toggle());await page.waitForTimeout(seconds*1000);await pause(page);const data=await page.evaluate(()=>window.__videoPresetHarness.stopRecording());const path=join(folder,'motion.webm');writeFileSync(path,Buffer.from(data.base64,'base64'));const end=await page.evaluate(()=>window.__videoPresetHarness.summary());check(data.bytes>10000&&end.last.t-recording.mediaTimeStart>seconds*.5&&end.ticks-recording.ticksStart>5,entry.id+': short protected native motion footage advances the media clock and runtime frames');result.video={path,seconds,bytes:data.bytes,...recording,mediaTimeEnd:end.last.t,runtimeFrames:end.ticks-recording.ticksStart};}
    await editor.waitForFunction(id=>window.__aaavsStudio.entries().some(e=>e.id==='graph:'+id),entry.id,{timeout:30000});
    await editor.locator('#library .ptabs button').filter({hasText:'VJ Bank'}).click();
    await editor.locator(`.item[data-entry="graph:${entry.id}"]`).click();
    await editor.waitForFunction(id=>window.__aaavsStudio.status().liveEntryId==='graph:'+id&&window.__aaavsStudio.model.compile.ok,entry.id);
    check(await editor.evaluate(id=>window.__aaavsStudio.status().liveEntryId==='graph:'+id,entry.id),entry.id+': actual VJ Bank row loads its editable graph');
    check(await editor.evaluate(json=>window.__videoPresetHarness.loadedGraphMatches(json),json),entry.id+': actual library graph matches the captured saved snapshot');
    const selectedSource=await editor.evaluate(()=>window.__aaavsStudio.model.graph.nodes.find(n=>n.kind.startsWith('pass:')&&n.props.family==='source')?.id);
    if(selectedSource){await editor.locator(`.node[data-node="${selectedSource}"] .ttl`).click();const collapsed=await editor.evaluate(id=>window.__aaavsStudio.model.graph.nodes.find(n=>n.id===id)?.collapsed,selectedSource);if(collapsed)await editor.locator(`.node[data-node="${selectedSource}"] .head .toggle`).click();}
    await editor.evaluate(({json,bpm})=>window.__videoPresetHarness.install(json,bpm,'loaded'),{json,bpm});await seek(editor,at);
    await editor.waitForFunction(()=>document.getElementById('studio-notice').hidden,null,{timeout:7000});
    const editorPath=join(folder,'editor.jpg');await editor.screenshot({path:editorPath,animations:'disabled',type:'jpeg',quality:90});result.editor=editorPath;
    if(report.entries.length===1){result.editorInteractions=await verifyEditor(editor,entry,folder,at);await editor.evaluate(()=>window.__aaavsStudio.frameGraph(true));await editor.waitForTimeout(150);const detail=join(folder,'editor-detail.jpg');await editor.screenshot({path:detail,animations:'disabled',type:'jpeg',quality:90});result.editorDetail=detail;}
    result.contactSheet=join(folder,'contact-sheet.jpg');await sheet(page,result.captures.map(c=>({path:c.path,label:`${result.name} · ${c.time.toFixed(2)}s`})),result.contactSheet,2,640,360);
    gallery.push({path:result.captures[Math.min(1,result.captures.length-1)].path,label:`${result.name} · ${entry.variant??'draft'}`});
  }
  report.contactSheet=join(output,'contact-sheet.png');await sheet(page,gallery,report.contactSheet,4,384,216);
  for(let i=0;i<gallery.length;i+=16){const path=join(output,`contact-sheet-${String(i/16+1).padStart(2,'0')}.png`);await sheet(page,gallery.slice(i,i+16),path,4,384,216);report.contactPages.push(path);}
  if((!ids.length&&!flag('skip-gallery'))||flag('verify-recovery'))await verifyBankRecovery();
  if(!ids.length&&!flag('skip-gallery'))await verifyGallery();
  check(readFileSync(manifestFile,'utf8')===manifestBytes,'Bank manifest remains unchanged during this capture');for(const entry of report.entries)check(createHash('sha256').update(readFileSync(entry.graphPath)).digest('hex')===entry.graphSha256,entry.id+': saved graph remains unchanged during capture');
  check(report.pageErrors.length===0,'No page runtime exceptions');check(report.consoleErrors.length===0,'No browser console errors');check(report.failedRequests.length===0,'No failed resource requests');check(report.httpErrors.length===0,'No failed HTTP resource responses');report.status='passed';
}catch(error){report.status='failed';report.failure=String(error?.stack??error);throw error;}
finally{writeFileSync(reportFile,JSON.stringify(report,null,2)+'\n');if(browser)await browser.close();if(server&&server.exitCode===null){const exited=new Promise(r=>server.once('exit',r));server.kill();await Promise.race([exited,new Promise(r=>setTimeout(r,5000))]);}console.log(`${report.status}: ${reportFile}`);}
