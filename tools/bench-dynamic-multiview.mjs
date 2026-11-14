// Real session + workers + composite FlashGate. Synthetic original song with authored build/drop ground truth.
// node tools/bench-dynamic-multiview.mjs --gpu --chromium <edge.exe> --out <dir> [--capture] [--seconds 60]
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { mkdirSync,readFileSync,writeFileSync,existsSync,statSync } from 'node:fs';
import { resolve,join,extname,sep } from 'node:path';
const arg=(key,fallback)=>{const i=process.argv.indexOf(`--${key}`);return i<0?fallback:process.argv[i+1];}, flag=k=>process.argv.includes(`--${k}`);
if(flag('gpu')===flag('software'))throw Error('Choose --gpu or --software explicitly. This benchmark is never part of npm run check.');
const root=resolve(import.meta.dirname,'..'),out=resolve(arg('out',join(root,'.tmp','dynamic-multiview'))),dist=join(out,'build');mkdirSync(dist,{recursive:true});
await build({entryPoints:{'bench-dynamic-multiview-page':join(root,'tools/bench-dynamic-multiview-page.ts'),...Object.fromEntries(['show','nerv'].map(k=>[`${k}-render.worker`,join(root,`src/${k}-render.worker.ts`)]))},outdir:dist,bundle:true,format:'esm',target:'es2022',loader:{'.wgsl':'text'},logLevel:'warning'});
const mime={'.js':'text/javascript','.json':'application/json','.nerv':'application/json','.png':'image/png','.ttf':'font/ttf','.woff2':'font/woff2'};
const server=createServer((req,res)=>{let p;try{p=decodeURIComponent(new URL(req.url,'http://x').pathname);}catch{res.writeHead(400);res.end();return;}
  if(p==='/'){res.setHeader('content-type','text/html');res.end('<!doctype html><meta charset="utf-8"><title>Dynamic Multiview audition</title><body style="margin:0;background:black"><script type="module" src="/bench-dynamic-multiview-page.js"></script>');return;}
  const assets=p.startsWith('/show-assets/')||p.startsWith('/nerv-presets/'),base=assets?root:dist,f=resolve(base,'.'+p);
  if(!f.startsWith(base+sep)||!existsSync(f)||!statSync(f).isFile()){res.writeHead(404);res.end();return;}
  res.setHeader('content-type',mime[extname(f)]??'application/octet-stream');res.end(readFileSync(f));});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;const reports=[];
try{
  browser=await chromium.launch({executablePath:arg('chromium','C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'),headless:true,args:['--autoplay-policy=no-user-gesture-required','--disable-background-timer-throttling','--disable-renderer-backgrounding',...(flag('software')?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[])]});
  const jobs=flag('capture')?['normal','wild'].map(intensity=>({intensity,tiles:intensity==='normal'?9:16,seconds:+arg('seconds','60'),capture:true,quality:'auto',renderer:arg('renderer','show')})):
    [4,9,16].map(tiles=>({tiles,seconds:+arg('seconds','10'),fixed:true,quality:'high',renderer:arg('renderer','show')}));
  for(const job of jobs){const name=flag('capture')?job.intensity:`${job.tiles}-tiles`,page=await browser.newPage({viewport:{width:1280,height:720}}),errors=[];
    page.on('pageerror',e=>errors.push(e.message));await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.waitForFunction(()=>window.dynamicReady);
    console.log(`Running ${name} (${job.seconds}s, ${job.renderer})`);
    const result=await page.evaluate(o=>window.runDynamic(o),job);
    for(const [i,s]of result.stills.entries()){const file=`${name}-${String(i).padStart(2,'0')}-${s.shot?.role??'still'}.png`;writeFileSync(join(out,file),Buffer.from(s.png.split(',')[1],'base64'));s.file=join(out,file);delete s.png;}
    if(result.video){result.videoFile=join(out,`${name}.webm`);writeFileSync(result.videoFile,Buffer.from(result.video.split(',')[1],'base64'));delete result.video;}
    result.errors=errors;reports.push(result);writeFileSync(join(out,`${name}.json`),JSON.stringify(result,null,2));console.log(JSON.stringify({name,gpu:result.gpu,frameMs:result.frameMs,paneMs:result.paneMs,fps:result.presentFps,workers:result.peakWorkers,failures:result.failures,errors}));await page.close();
  }
  writeFileSync(join(out,'report.json'),JSON.stringify({browser:browser.version(),software:flag('software'),reports},null,2));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
