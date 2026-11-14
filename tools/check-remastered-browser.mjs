import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFileSync,writeFileSync,mkdirSync,existsSync,statSync } from 'node:fs';
import { resolve,join,sep } from 'node:path';
import { createHash } from 'node:crypto';
const root=resolve(import.meta.dirname,'..'),out=resolve(process.argv[2]??join(root,'.local/remastered/browser-comparison'));
let selectionPath=join(root,'.local/remastered/candidates/selection.json'),baseline=join(root,'.local/remastered/gpu-baseline');
let resize=false;
const comparisonOptions={};
for(let i=3;i<process.argv.length;i++){
  if(process.argv[i]==='--selection'&&process.argv[i+1])selectionPath=resolve(process.argv[++i]);
  else if(process.argv[i]==='--baseline'&&process.argv[i+1])baseline=resolve(process.argv[++i]);
  else if(process.argv[i]==='--resize')resize=true;
  // Diagnostic: drop these original component paths from both the classic and the resident render.
  else if(process.argv[i]==='--drop'&&process.argv[i+1])comparisonOptions.dropPaths=process.argv[++i].split(',');
  else if(['--frames','--width','--height','--hz'].includes(process.argv[i])&&process.argv[i+1]){
    const key=process.argv[i].slice(2),value=Number(process.argv[++i]);
    if(!Number.isInteger(value)||value<1||value>4096)throw Error('Invalid '+key);
    comparisonOptions[key]=value;
  }
  else if(process.argv[i]==='--audio'&&process.argv[i+1]){
    const value=process.argv[++i];if(!['fixture','benchmark'].includes(value))throw Error('Invalid audio fixture');
    comparisonOptions.audioSource=value;
  }
  else throw Error('Unknown comparison option '+process.argv[i]);
}
mkdirSync(out,{recursive:true});
const selection=JSON.parse(readFileSync(selectionPath,'utf8'));
const bundle=await build({entryPoints:[join(root,'tools/remastered-browser-check.ts')],bundle:true,format:'esm',write:false,metafile:true,alias:{'@viz':join(root,'src')},loader:{'.wgsl':'text','.bmp':'dataurl'}});
const sourceHashes=Object.fromEntries(Object.keys(bundle.metafile.inputs).map(p=>[resolve(p),createHash('sha256').update(readFileSync(resolve(p))).digest('hex')]));
const server=createServer((req,res)=>{
  if(req.url==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><script type="module" src="/check.js"></script>');}
  else if(req.url==='/check.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].contents);}
  // Texer images: the catalogue's dependency records and files, read by the page the way the application reads them.
  else if(req.url.startsWith('/avs%20presets/')){
    const url=decodeURIComponent(new URL(req.url,'http://local').pathname),file=resolve(root,'.'+url);
    const served=url.startsWith('/avs presets/dependencies/unique/')||['/avs presets/catalog/presets.json','/avs presets/catalog/dependencies.json'].includes(url);
    if(!served||!file.startsWith(join(root,'avs presets')+sep)||!existsSync(file)||!statSync(file).isFile()){res.writeHead(404);res.end();return;}
    res.setHeader('Cache-Control','no-store');res.end(readFileSync(file));
  }
  else{const entry=selection.find(p=>req.url==='/'+p.remastered.sourceSha256+'.avs');if(!entry){res.writeHead(404);res.end();return;}res.end(readFileSync(join(baseline,'presets',entry.remastered.sourceSha256+'.avs')));}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
const results={created:new Date().toISOString(),sourceHashes,presets:[],errors:[]};
try{
  browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,args:['--use-angle=d3d11']});
  const page=await browser.newPage();page.on('pageerror',e=>results.errors.push(e.message));await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>window.remasteredCheck);
  for(const p of selection){
    const result=await page.evaluate(options=>window.remasteredCheck(options),{url:'/'+p.remastered.sourceSha256+'.avs',presetHash:p.remastered.sourceSha256,resize,exactDynamicMovementPaths:p.remastered.exactDynamicMovementPaths,gridDynamicMovementPaths:p.remastered.gridDynamicMovementPaths,exactMovementPaths:p.remastered.exactMovementPaths,...comparisonOptions});
    for(const capture of result.captures)for(const side of['source','candidate']){
      const name=p.remastered.sourceSha256.slice(0,16)+'-'+capture.frame+'-'+side+'.png';
      writeFileSync(join(out,name),Buffer.from(capture[side].split(',')[1],'base64'));capture[side]=join(out,name);
    }
    results.presets.push({name:p.display_name,sha256:p.remastered.sourceSha256,...result});
    writeFileSync(join(out,'receipt.json'),JSON.stringify(results,null,2)+'\n');
    console.log(JSON.stringify({name:p.display_name,last:result.metrics.at(-1),errors:result.errors}));
    if(result.errors.length)throw Error('Rendered comparison reported GPU errors for '+p.display_name);
  }
}catch(e){results.errors.push(String(e.stack??e));throw e;}
finally{writeFileSync(join(out,'receipt.json'),JSON.stringify(results,null,2)+'\n');await browser?.close();await new Promise(r=>server.close(r));}
