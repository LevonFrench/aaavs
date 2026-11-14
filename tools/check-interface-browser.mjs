// Isolated GUI checks: current UI code, copied catalogue, synthetic audio only.
// Never writes ratings, setups, folders or music into the owner's live library.
import {chromium} from 'playwright-core';
import {createServer} from 'node:http';
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync,mkdtempSync} from 'node:fs';
import {resolve,join,extname,sep} from 'node:path';
import {createLibraryHandler} from './standalone-library.mjs';
import {createMusicFolders,createMusicHandler} from './music-folder.mjs';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const root=resolve(import.meta.dirname,'..');
const out=resolve(process.env.AAAVS_GUI_REVIEW_DIR??join(root,'.local/reviews/gui-agency'));
const baseline=process.argv.includes('--baseline');
const label=process.env.AAAVS_GUI_LABEL??(baseline?'baseline':'candidate');
const fixture=mkdtempSync(join(root,'.local/gui-review-fixture-'));
const beforeDist=join(root,'.local/gui-review-baseline-dist');
if(baseline) {
  const originals={name:'gui-originals',setup(builder){
    builder.onLoad({filter:/\.(?:ts|css)$/},args=>{
      const relative=args.path.slice(root.length+1);const saved=join(out,'baseline-source',relative);
      if(existsSync(saved))return {contents:readFileSync(saved,'utf8'),loader:extname(saved)==='.css'?'css':'ts'};
    });
    builder.onResolve({filter:/(^|\/)bundled-bitmaps\.ts$/},()=>({path:'empty-local-bitmaps',namespace:'gui-baseline'}));
    builder.onLoad({filter:/.*/,namespace:'gui-baseline'},()=>({contents:'export async function loadBundledAvsBitmapResolver(){return()=>null;}',loader:'js'}));
  }};
  const options={bundle:true,format:'esm',target:'es2022',loader:{'.wgsl':'text','.avs':'file','.bmp':'file'},plugins:[originals],logLevel:'error'};
  await build({...options,entryPoints:{main:join(root,'src/main.ts'),'studio-next':join(root,'src/studio-next/index.ts')},outdir:beforeDist});
  await build({...options,entryPoints:['standalone-player','mpc-host'].map(name=>join(root,'src',name+'.ts')),splitting:true,outdir:join(beforeDist,'player')});
}
mkdirSync(join(fixture,'avs presets/catalog'),{recursive:true});mkdirSync(join(fixture,'audio'),{recursive:true});
copyFileSync(join(root,'avs presets/catalog/presets.json'),join(fixture,'avs presets/catalog/presets.json'));
const wav=Buffer.alloc(44+44100*2*20);
wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(44100,24);wav.writeUInt32LE(88200,28);
wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
for(let i=0;i<(wav.length-44)/2;i++)wav.writeInt16LE(Math.round(Math.sin(i/44100*Math.PI*440)*2000),44+i*2);
const tone=join(fixture,'audio/Signal study.wav');writeFileSync(tone,wav);
writeFileSync(join(out,'audio-fixture.txt'),tone);
const library=createLibraryHandler(fixture);
const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cache-Control':'no-store'};
const music=createMusicHandler(createMusicFolders([join(fixture,'audio')]),headers);
const cssBaseline={'/dist/studio-next.css':'src/studio-next/style.css','/dist/ui.css':'src/ui.css','/dist/avs-editor.css':'src/avs-editor.css','/dist/offline-studio.css':'src/offline-studio.css','/dist/input.css':'src/input/input.css','/dist/sequencer.css':'src/sequencer/sequencer.css'};
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.woff2':'font/woff2','.wav':'audio/wav'};
const server=createServer(async(req,res)=>{
  try {
    const path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if(path==='/api/aaavs/library') {await library(req,res);return;}
    if(path.startsWith('/api/aaavs/music')||path.startsWith('/music/')) {if(await music(req,res))return;}
    if(path.startsWith('/api/')) {res.writeHead(404);res.end('{}');return;}
    const relative=path==='/'?'standalone.html':path.slice(1);
    let file=baseline&&existsSync(join(out,'baseline-source',relative))?join(out,'baseline-source',relative):join(root,relative);
    if(baseline&&path.startsWith('/dist/')&&existsSync(join(beforeDist,path.slice('/dist/'.length))))file=join(beforeDist,path.slice('/dist/'.length));
    if(baseline&&cssBaseline[path])file=join(out,'baseline-source',cssBaseline[path]);
    if(!resolve(file).startsWith(root+sep)||relative.split(/[\\/]/).some(p=>p.startsWith('.'))||!existsSync(file)) {res.writeHead(404);res.end('Not found');return;}
    res.writeHead(200,{'Content-Type':types[extname(file)]??'application/octet-stream',...headers});res.end(readFileSync(file));
  }catch(error){res.writeHead(500);res.end(String(error));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,args:['--enable-unsafe-webgpu','--autoplay-policy=no-user-gesture-required']});
const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'});
const page=await context.newPage();const errors=[];const measurements=[];let captures=0;
let compactBrowser=null;
let tabletBrowser=null,compactMusic=null;
page.on('pageerror',error=>errors.push({url:page.url().replace(origin,''),error:String(error)}));
const prepare=async path=>{
  console.log('Opening '+path);
  await page.goto(origin+path,{waitUntil:'domcontentloaded',timeout:30000});
  await page.waitForTimeout(500);
  if(baseline&&!existsSync(join(out,'baseline-source/src/interface-theme.ts')))await page.locator('#aaavs-interface-theme').evaluateAll(elements=>elements.forEach(e=>e.remove()));
};
const shot=async name=>{
  await page.screenshot({path:join(out,`${label}-${name}.png`),fullPage:true});captures++;
  const size=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,height:innerHeight,bodyScroll:document.body.scrollHeight}));
  measurements.push({name,...size});
};
try {
  await prepare('/');
  await page.waitForFunction(()=>window.aaavsBridge?.ready&&!document.querySelector('#preset')?.textContent?.includes('Starting'),{},{timeout:20000});
  await shot('player');
  await page.locator('#player-options-button').click();await shot('options');
  await page.locator('#player-options').evaluate(e=>{e.scrollTop=e.scrollHeight;});await shot('options-lower');
  await page.keyboard.press('Escape');assert.equal(await page.locator('#player-options').evaluate(e=>e.open),false);
  await page.locator('#player-manager').click();await page.locator('#management .ab-row').first().waitFor();await shot('manager');
  if(await page.locator('.management-display').count()) {
    await page.locator('.management-display summary').click();await shot('manager-display');
    await page.locator('.management-display summary').click();
  }
  const search=page.locator('#management input[type=search]');await search.fill('zzzz-no-preset');
  await page.waitForTimeout(180);assert.equal(await page.locator('#management .ab-row').count(),0);
  await search.fill('');await page.locator('#management .ab-row').first().waitFor();await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  if(!await page.locator('#management').evaluate(e=>e.hidden))await page.locator('#player-manager').click();
  await page.locator('#player-setups').click();await page.locator('#management').filter({visible:true}).waitFor();
  await page.getByRole('button',{name:'Add to setup',exact:true}).click();
  await page.getByRole('textbox',{name:'Setup name',exact:true}).fill('Signal study');
  await page.getByRole('button',{name:'Save setup',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#management>footer')?.textContent?.includes('Setup saved to disk'));
  await page.locator('#management .ab-detail').evaluate(e=>{e.scrollTop=0;});await shot('builder');
  await page.locator('#management .ab-detail').evaluate(e=>{e.scrollTop=e.scrollHeight;});await shot('builder-settings');
  await page.locator('#management>header button').filter({hasText:'Close'}).click();await page.locator('#player-music').click();
  await page.locator('#music .ab-row').first().waitFor();await shot('music');
  await page.keyboard.press('Escape');
  await page.locator('#player-file').setInputFiles(tone);await page.waitForTimeout(700);
  await page.locator('#player-play').click();
  await page.locator('#player-play').filter({hasText:'Pause'}).waitFor({timeout:15000});
  await page.locator('#player-play').click();await shot('player-loaded');
  await page.locator('#player-multiview-slot button').click();await shot('multiview');
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:768,height:900});await shot('player-768');
  await page.locator('#player-manager').click();await shot('manager-768');
  tabletBrowser=await page.locator('#management').evaluate(root=>{
    const detail=root.querySelector('.ab-detail').getBoundingClientRect(),foot=root.querySelector('footer').getBoundingClientRect();
    return {footerOverlap:Math.max(0,Math.min(detail.bottom,foot.bottom)-Math.max(detail.top,foot.top)),listHeight:root.querySelector('.ab-list').getBoundingClientRect().height};
  });
  await page.setViewportSize({width:375,height:812});await shot('manager-375');
  compactBrowser=await page.locator('#management').evaluate(root=>{
    const panel=root.getBoundingClientRect(),search=root.querySelector('input[type=search]').getBoundingClientRect();
    return {visibleSearchHeight:Math.max(0,Math.min(panel.bottom,search.bottom,innerHeight)-Math.max(panel.top,search.top,0))};
  });
  if(await page.locator('#management .ab-back').isVisible()) {
    await page.locator('#management .ab-back').click();await shot('manager-folders-375');
    await page.locator('#management .ab-node').first().click();await shot('manager-list-375');
  }
  if(!baseline) {
    await page.locator('#management .ab-details-toggle').click();await page.locator('#management .ab-detail-close').waitFor();await shot('preset-details-375');
    await page.keyboard.press('Escape');assert.equal(await page.locator('#management .aaavs-browser').getAttribute('data-details'),'closed');
    assert.equal(await page.locator('#management').evaluate(e=>e.hidden),false);
    await page.locator('#management>header button').filter({hasText:'Setup Builder'}).click();
    await page.locator('#management .ab-details-toggle').click();await shot('builder-375');
    const setupHeight=await page.locator('#management .ab-detail').evaluate(e=>({height:e.getBoundingClientRect().height,viewport:innerHeight,maxHeight:getComputedStyle(e).maxHeight}));
    writeFileSync(join(out,`${label}-compact-setup.json`),JSON.stringify(setupHeight,null,2));
    assert.ok(setupHeight.height>=setupHeight.viewport-2,'Compact setup details use the full editing viewport');
    const lastSetting=page.locator('#management .setup-content input[type=number]').last();
    await lastSetting.scrollIntoViewIfNeeded();await lastSetting.focus();
    const settingBox=await lastSetting.boundingBox(),saveBox=await page.locator('#management .setup-save-actions').boundingBox();
    assert.ok(settingBox&&saveBox&&settingBox.y>=saveBox.y+saveBox.height-1,'Sticky setup actions do not cover focused settings');
    await shot('builder-settings-375');
    await page.locator('#management .ab-detail-close').click();
  }
  await page.locator('#management>header button').filter({hasText:'Close'}).click();await shot('player-375');
  await page.locator('#player-options-button').click();await shot('options-375');await page.keyboard.press('Escape');
  await page.locator('#player-music').click();await shot('music-375');
  compactMusic=await page.locator('#music').evaluate(root=>{
    const panel=root.getBoundingClientRect(),search=root.querySelector('input[type=search]').getBoundingClientRect(),row=root.querySelector('.ab-row');
    const list=root.querySelector('.ab-list').getBoundingClientRect();
    return {visibleSearchHeight:Math.max(0,Math.min(panel.bottom,search.bottom,innerHeight)-Math.max(panel.top,search.top,0)),rowClipping:Math.max(0,row.scrollHeight-row.clientHeight),listHeight:list.height,trackCount:root.querySelectorAll('.ab-row').length};
  });
  if(!baseline) {
    const listStress=await page.locator('#music .ab-list').evaluate(list=>{
      const first=list.querySelector('.ab-row');
      for(let i=0;i<30;i++)list.append(first.cloneNode(true));
      list.scrollTop=list.scrollHeight;
      const rect=list.getBoundingClientRect(),last=list.lastElementChild.getBoundingClientRect();
      return {height:rect.height,viewport:innerHeight,scrolls:list.scrollHeight>list.clientHeight,lastVisible:last.bottom<=rect.bottom+1};
    });
    assert.ok(listStress.height<=listStress.viewport*.5&&listStress.scrolls&&listStress.lastVisible,'Long compact music lists remain bounded and scroll to the last row');
  }
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1440,height:900});
  await prepare('/studio-next.html');await page.locator('#studio-header button').first().waitFor();await shot('node-studio');
  if(!baseline)assert.ok(parseFloat(await page.locator('#canvas-zoom').innerText())>=90,'Initial desktop graph zoom keeps working node text readable');
  await page.setViewportSize({width:375,height:812});await shot('node-studio-375');
  if(await page.locator('#workspace-tabs').isVisible()) {
    const world=page.locator('#canvas .world');
    const box=await page.locator('#canvas').boundingBox();assert.ok(box&&box.height>=280,'Compact canvas has a usable working viewport');
    const before=await world.evaluate(e=>e.style.transform);
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down({button:'middle'});await page.mouse.move(box.x+box.width/2+30,box.y+box.height/2+20);await page.mouse.up({button:'middle'});
    await page.waitForFunction(value=>document.querySelector('#canvas .world')?.style.transform!==value,before,{timeout:3000});
    await page.getByRole('button',{name:'Canvas zoom; reset to 100 percent',exact:true}).click();
    assert.equal(await page.locator('#canvas-zoom').innerText(),'100%');
    await page.locator('#workspace-library').click();assert.equal(await page.locator('#library').evaluate(e=>e.hidden),false);
    const library=await page.locator('#library').evaluate(e=>{const r=e.getBoundingClientRect();return {height:r.height,pageHeight:document.documentElement.scrollHeight};});
    assert.ok(library.height>=280&&library.height<=812,'Compact Library has a bounded useful workspace');
    assert.ok(library.pageHeight<=1300,'Compact Library scrolls within its workspace instead of making an exceptionally tall document');
    const libraryScroll=await page.locator('#library .pscroll').evaluate(e=>{e.scrollTop=e.scrollHeight;return {overflow:e.scrollHeight>e.clientHeight,scrolled:e.scrollTop>0};});
    assert.ok(libraryScroll.overflow&&libraryScroll.scrolled,'Compact Library items scroll independently');
    await page.locator('#library .pscroll').evaluate(e=>{e.scrollTop=0;});
    await shot('node-library-375');
    await page.keyboard.press('ArrowRight');assert.equal(await page.locator('#workspace-canvas').getAttribute('aria-selected'),'true');
    await page.keyboard.press('ArrowRight');assert.equal(await page.locator('#workspace-inspector').getAttribute('aria-selected'),'true');
    assert.equal(await page.locator('#library').evaluate(e=>e.hidden&&e.inert),true);await shot('node-inspector-375');
    await page.locator('#workspace-canvas').click();
    await page.locator('#transport').scrollIntoViewIfNeeded();
    const transport=await page.locator('#transport').boundingBox();assert.ok(transport&&transport.y>=-1&&transport.y+transport.height<=813,'Compact transport is reachable by scrolling');
    await shot('node-transport-375');
    await page.setViewportSize({width:768,height:900});await shot('node-studio-768');
    await page.setViewportSize({width:1440,height:900});
    await page.waitForFunction(()=>document.querySelector('#workspace-tabs').hidden&&!document.querySelector('#library').hidden&&!document.querySelector('#properties').hidden);
  }
  await page.setViewportSize({width:1440,height:900});await prepare('/index.html');
  await page.waitForTimeout(700);await shot('studio-guide');
  if(await page.locator('#guideClose').isVisible())await page.locator('#guideClose').click();
  const panelToggle=page.locator('#aaavs-ui .ui-head button');
  if(await panelToggle.getAttribute('aria-expanded')==='false')await panelToggle.click();
  await page.waitForTimeout(400);await shot('studio-editor');
  await page.keyboard.press('i');await page.locator('#aaavs-input:not([hidden])').waitFor();await shot('live-input');
  await page.keyboard.press('i');await page.keyboard.press('s');await page.locator('#aaavs-seq:not([hidden])').waitFor();await shot('sequencer');
  await page.keyboard.press('s');
  await page.keyboard.press('r');await page.waitForTimeout(400);await shot('offline');
  await page.setViewportSize({width:375,height:812});await shot('offline-375');
  const overflow=measurements.filter(m=>m.scroll>m.width+1);
  writeFileSync(join(out,`${label}-checks.json`),JSON.stringify({label,baseline,captures,measurements,errors,overflow,compactBrowser,tabletBrowser,compactMusic},null,2));
  console.log(JSON.stringify({label,captures,errors,overflow,compactBrowser,tabletBrowser,compactMusic}));
  if(!baseline)assert.equal(overflow.length,0,'Horizontal viewport overflow');
  if(!baseline)assert.equal(errors.length,0,'No uncaught GUI page errors');
  if(!baseline&&compactMusic.trackCount===1)assert.ok(compactMusic.listHeight<140,'A single compact music track does not reserve an empty list viewport');
  if(!baseline)assert.ok(compactBrowser.visibleSearchHeight>=24,'Preset search is visible on opening the 375px manager');
  if(!baseline)assert.equal(tabletBrowser.footerOverlap,0,'Tablet preset details do not overlap the footer');
  if(!baseline)assert.ok(tabletBrowser.listHeight>=120,'Tablet preset list retains usable height');
  if(!baseline)assert.ok(tabletBrowser.listHeight<=900,'Tablet virtual list retains a bounded viewport');
  if(!baseline)assert.ok(compactMusic.visibleSearchHeight>=24,'Music search is visible on opening the 375px browser');
  if(!baseline)assert.ok(compactMusic.rowClipping<=1,'Compact music rows fit their secondary text');
}catch(error){
  const diagnostics=join(out,'diagnostics');mkdirSync(diagnostics,{recursive:true});
  await page.screenshot({path:join(diagnostics,`${label}-failure.png`),fullPage:true}).catch(()=>{});
  writeFileSync(join(diagnostics,`${label}-failure.json`),JSON.stringify({error:String(error).slice(0,1500),path:new URL(page.url()).pathname,visibleText:(await page.locator('body').innerText().catch(()=>'' )).slice(0,6000)},null,2));
  throw error;
}finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
