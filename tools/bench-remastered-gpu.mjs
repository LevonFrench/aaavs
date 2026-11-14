// Hardware diagnostic for the real shared AVS worker. Explicit --gpu required.
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { resolve, join, extname, sep } from 'node:path';
import { createHash } from 'node:crypto';
import os from 'node:os';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2), opts = new Map();
for (let i = 0; i < args.length; i++) {
  const key = args[i];
  if (['--gpu', '--reuse-build', '--headed'].includes(key)) opts.set(key, true);
  else if (['--out','--selection','--filter','--seconds','--warmup','--repeats','--width','--height','--lane','--pacing','--rating'].includes(key)) {
    const value = args[++i]; if (!value || value.startsWith('--')) throw Error('Missing value for '+key); opts.set(key,value);
  } else throw Error('Unknown option '+key);
}
if (!opts.get('--gpu')) throw Error('Pass --gpu only with owner permission for this run.');
const number = (key, fallback, lo, hi) => { const n=Number(opts.get(key)??fallback); if(!Number.isFinite(n)||n<lo||n>hi)throw Error('Invalid '+key);return n; };
const seconds=number('--seconds',3,1,30),warmup=number('--warmup',1,0.5,10),repeats=number('--repeats',1,1,5);
const width=number('--width',1920,64,3840),height=number('--height',1080,64,2160);
const rating=number('--rating',3,3,5);if(!Number.isInteger(rating))throw Error('Rating must be 3, 4 or 5');
if (![repeats,width,height].every(Number.isInteger)) throw Error('Repeats and dimensions must be integers');
const lane=opts.get('--lane')??'exact',pacing=opts.get('--pacing')??'raf';
if(!['exact','120'].includes(lane)||!['raf','timer'].includes(pacing))throw Error('Invalid lane/pacing');
const hash=b=>createHash('sha256').update(b).digest('hex');
const out=resolve(opts.get('--out')??join(root,'.local/remastered/gpu-baseline'));
mkdirSync(out,{recursive:true});
const catalog=JSON.parse(readFileSync(join(root,'avs presets/catalog/presets.json'),'utf8'));
const all=opts.get('--selection')?JSON.parse(readFileSync(resolve(opts.get('--selection')),'utf8')):
  catalog.presets.filter(p=>p.rating===rating && !p.remastered && p.canonical_path.toLowerCase().endsWith('.avs')).map(p=>({...p,source:join(root,'avs presets',p.canonical_path),mtimeMs:statSync(join(root,'avs presets',p.canonical_path)).mtimeMs}))
    .sort((a,b)=>b.mtimeMs-a.mtimeMs || a.canonical_path.localeCompare(b.canonical_path));
const filter=String(opts.get('--filter')??'').split(',').filter(Boolean);
const selected=all.filter(p=>!filter.length||filter.some(f=>p.sha256.startsWith(f)||p.display_name.toLowerCase().includes(f.toLowerCase())));
if(!selected.length)throw Error('No presets selected');
mkdirSync(join(out,'presets'),{recursive:true});
for(const p of selected){const b=readFileSync(p.source);if(hash(b)!==p.sha256)throw Error('Source hash changed: '+p.source);writeFileSync(join(out,'presets',p.sha256+'.avs'),b);}
writeFileSync(join(out,'selection.json'),JSON.stringify(selected,null,2)+'\n');
const dist=join(out,'build');
if(!opts.get('--reuse-build')){
  mkdirSync(dist,{recursive:true});
  const b=await build({entryPoints:{slots:join(root,'tools/bench-shows-page.ts'),'avs-render.worker':join(root,'src/avs-render.worker.ts')},outdir:dist,bundle:true,format:'esm',target:'es2022',alias:{'@viz':join(root,'src')},loader:{'.wgsl':'text','.bmp':'file'},assetNames:'bitmaps/[name]-[hash]',metafile:true,logLevel:'warning'});
  writeFileSync(join(out,'source-hashes.json'),JSON.stringify(Object.fromEntries(Object.keys(b.metafile.inputs).map(p=>[resolve(p),hash(readFileSync(resolve(p)))])),null,2)+'\n');
}
if(!existsSync(join(dist,'slots.js')))throw Error('No frozen build');
const mime={'.js':'text/javascript','.json':'application/json','.avs':'application/octet-stream','.bmp':'image/bmp'};
const server=createServer((req,res)=>{
  try{
    const url=decodeURIComponent(new URL(req.url,'http://local').pathname);
    if(url==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>AAAVS REMASTERED benchmark</title><style>body{margin:0;background:black}</style><script type="module" src="/slots.js"></script>');return;}
    let base=dist,sub=url;
    if(url.startsWith('/presets/'))base=out;
    else if(url.startsWith('/avs presets/catalog/')) { if(!['presets.json','dependencies.json'].includes(url.split('/').at(-1)))throw Error('Not served');base=root; }
    else if(url.startsWith('/avs presets/dependencies/unique/'))base=root;
    const file=resolve(base,'.'+sub);
    if(!file.startsWith(base+sep)||!existsSync(file)||!statSync(file).isFile()){res.writeHead(404);res.end('Not found');return;}
    res.setHeader('Content-Type',mime[extname(file)]??'application/octet-stream');res.setHeader('Cache-Control','no-store');res.end(readFileSync(file));
  }catch{res.writeHead(400);res.end('Bad request');}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const report={created:new Date().toISOString(),headless:!opts.get('--headed'),machine:{cpu:os.cpus()[0]?.model},width,height,seconds,warmup,repeats,lane,pacing,
  metric:pacing==='raf'?'fresh returned and drawn frames paced by display rAF':'fresh returned and drawn frames with 240Hz timer; throughput diagnostic, not display FPS',
  sourceHashes:JSON.parse(readFileSync(join(out,'source-hashes.json'),'utf8')),rows:[],errors:[]};
const persist=()=>writeFileSync(join(out,'report.json'),JSON.stringify(report,null,2)+'\n');
const summary=a=>{a=[...a].sort((a,b)=>a-b);return{p50:a[Math.floor(a.length/2)]??0,p95:a[Math.min(a.length-1,Math.ceil(a.length*.95)-1)]??0,max:a.at(-1)??0};};
let browser;
try{
  browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:!opts.get('--headed'),args:['--use-angle=d3d11','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
  report.browser=browser.version();
  const page=await browser.newPage({viewport:{width:1920,height:1080},deviceScaleFactor:1});
  page.on('pageerror',e=>report.errors.push(e.message));
  await page.goto('http://127.0.0.1:'+server.address().port+'/');await page.waitForFunction(()=>window.bench);
  report.gpu=await page.evaluate(()=>window.bench.gpuInfo());
  report.adapter=await page.evaluate(async()=>{const a=await navigator.gpu?.requestAdapter({powerPreference:'high-performance'});return a?{vendor:a.info.vendor,architecture:a.info.architecture,device:a.info.device,description:a.info.description}:null;});
  if(!report.adapter||/swiftshader|software|warp/i.test(report.gpu?.renderer??''))throw Error('Hardware GPU unavailable');
  for(let repeat=0;repeat<repeats;repeat++)for(const p of repeat%2?[...selected].reverse():selected){
    console.log(`${repeat+1}/${repeats} ${p.display_name}`);
    const result=await Promise.race([page.evaluate(o=>window.bench.runSlots(o),{seconds,warmup,minFrames:10,pacing,fps:240,complete:false,slots:[{root:'',file:'avs-render.worker.js',kind:'avs',plate:p.display_name,presetHash:p.remastered?.sourceSha256??p.sha256,presetUrl:'/presets/'+p.sha256+'.avs',width,height,gpuLane:lane,rect:{x:0,y:0,w:1920,h:1080}}]}),new Promise((_,rej)=>{const t=setTimeout(()=>rej(Error('Benchmark deadline exceeded')),90000);t.unref();})]);
    const w=result.workers[0];
    if(!w.frames.length||w.error)throw Error('Empty or failed worker: '+w.error);
    const row={name:p.display_name,sha256:p.sha256,repeat,fps:w.frames.length/result.seconds,frames:w.frames.length,wallSeconds:result.seconds,frameMs:summary(w.frames.map(f=>f.rtt)),effectMs:summary(w.frames.map(f=>f.fx??0)),gpuComponents:[...new Set(w.frames.map(f=>f.gpuEffectComponents))],plan:[...new Set(w.frames.map(f=>f.gpuEffectPlan))],unsupported:Math.max(w.readyUnsupported??0,...w.frames.map(f=>f.unsupported??0)),gpuErrors:[...new Set(w.frames.map(f=>f.gpuError).filter(Boolean))],presenters:[...new Set(w.frames.map(f=>f.presenter))],lit:w.lit,raw:result};
    report.rows.push(row);persist();
    await page.locator('#present').screenshot({path:join(out,`${p.sha256.slice(0,16)}-${repeat}.png`)});
    console.log(JSON.stringify({fps:row.fps,p50:row.frameMs.p50,p95:row.frameMs.p95,gpuComponents:row.gpuComponents,unsupported:row.unsupported}));
  }
}catch(e){report.errors.push(String(e.stack??e));throw e;}
finally{persist();await browser?.close();await new Promise(r=>server.close(r));}
console.log(join(out,'report.json'));
