// Private-only visual proof with an original generated song, never downloaded lyrics.
// node tools/render-lyrics-stills.mjs --chromium <installed Edge/Chrome> [--out <directory>]
import {build} from 'esbuild';import {chromium} from 'playwright-core';import {createServer} from 'node:http';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';import {resolve,join,sep,extname} from 'node:path';import {createHash} from 'node:crypto';import assert from 'node:assert/strict';
const ROOT=resolve(import.meta.dirname,'..'),TMP=join(ROOT,'.tmp/lyrics-stills');
const outIndex=process.argv.indexOf('--out');if(outIndex>=0&&!process.argv[outIndex+1])throw new Error('--out requires a directory');
const OUT=resolve(process.cwd(),outIndex>=0?process.argv[outIndex+1]:'.tmp/lyrics-stills');
mkdirSync(TMP,{recursive:true});mkdirSync(OUT,{recursive:true});mkdirSync(join(OUT,'layers'),{recursive:true});
const frames=480,fps=20,duration=24,roles=['groove','build','drop','breakdown','groove','drop'];
const map={version:1,duration,bpm:120,fps,beats:Array.from({length:48},(_,i)=>i*.5),downbeats:Array.from({length:12},(_,i)=>i*2),sections:roles.map((role,i)=>({name:role,role,start:i*4,end:i*4+4,energy:i===0?.3:.8})),
 features:Object.fromEntries(['rms','low','mid','high','vocal','drums','bass','other'].map(k=>[k,Array.from({length:frames},(_,i)=>.25+.25*(1+Math.sin(i/fps*4+k.length)))])),
 onsets:{kick:Array.from({length:48},(_,i)=>[i*.5,.85]),snare:Array.from({length:24},(_,i)=>[i+.5,.75]),hat:Array.from({length:96},(_,i)=>[i*.25,.35]),vocal:Array.from({length:24},(_,i)=>[i+.03,.8])},bass_midi:Array(frames).fill(45),spectrum:{frames,mel:32,chroma:12,fmin:40,fmax:8000},confidence:{tempo:1,downbeat:1,sections:1},approximations:['Original invented fixture; synthesized vocal-like pulses, not sung vocals']};
const lines=['Paper satellites rise','We carry little lights','Lift the signal higher','Quiet orbits hold','Paper satellites rise','Lift the signal higher'].map((text,i)=>({text,start:i*4,end:i*4+4}));
const spec=new Uint8Array(frames*44);for(let i=0;i<frames;i++){for(let k=0;k<32;k++)spec[i*44+k]=Math.round(150*(.5+.5*Math.sin(k*.3+i*.1)));for(let k=0;k<12;k++)spec[i*44+32+k]=[0,4,7].includes(k)?180:12;}
await build({entryPoints:[join(ROOT,'src/show-render.worker.ts'),join(ROOT,'src/avs-render.worker.ts')],bundle:true,format:'esm',target:'es2022',outdir:TMP,loader:{'.bmp':'file','.wgsl':'text'},logLevel:'warning'});
await build({stdin:{contents:"export * from './src/show/lyric-overlay.ts';export * from './src/show/font-library.ts';export {setAssetBase} from './src/show/canvas.ts';export {synthesizeWave} from './src/song-map/synth-wave.ts';export {AvsAudioAnalyser} from './src/avs/audio.ts';export {FlashGate,canvasProbeSampler} from './src/flash-gate.ts';",resolveDir:ROOT,loader:'ts'},bundle:true,format:'esm',target:'es2022',outfile:join(TMP,'overlay.js'),logLevel:'warning'});
const server=createServer((req,res)=>{try{const p=new URL(req.url,'http://local').pathname;if(p==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta charset="utf-8"><canvas id="plate" width="1920" height="1080"></canvas>');return;}const file=resolve(ROOT,'.'+decodeURIComponent(p));if(!file.startsWith(ROOT+sep))throw Error();res.setHeader('Content-Type',({'.js':'text/javascript','.ttf':'font/ttf','.json':'application/json'})[extname(file)]??'application/octet-stream');res.end(readFileSync(file));}catch{res.writeHead(404).end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;const report={original:true,map:'song-map.json',song:'paper-satellites.wav',stills:[],errors:[]};
try{
 const i=process.argv.indexOf('--chromium');browser=await chromium.launch({executablePath:i>=0?process.argv[i+1]:process.env.SHOW_CHROMIUM,headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']});
 const page=await browser.newPage({viewport:{width:1920,height:1080}});page.on('pageerror',e=>report.errors.push(e.message));await page.goto(`http://127.0.0.1:${server.address().port}`);
 const wave=await page.evaluate(async({map,lines,spec})=>{
  const M=await import('/.tmp/lyrics-stills/overlay.js');window.M=M;M.setAssetBase('/show-assets/');window.map=map;window.bin={spec:new Uint8Array(spec),wave:new Float32Array()};window.score=M.prepareLyricScore(lines,map);window.wave=M.synthesizeWave(map,window.bin);return {rate:window.wave.rate,data:Array.from(window.wave.wave)};
 },{map,lines,spec:Array.from(spec)});
 // PCM16 stereo WAV in the PRIVATE report directory.
 const pcm=Buffer.alloc(wave.data.length*2);wave.data.forEach((v,i)=>pcm.writeInt16LE(Math.round(Math.max(-1,Math.min(1,v))*32767),i*2));const header=Buffer.alloc(44);header.write('RIFF');header.writeUInt32LE(pcm.length+36,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(2,22);header.writeUInt32LE(wave.rate,24);header.writeUInt32LE(wave.rate*4,28);header.writeUInt16LE(4,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(pcm.length,40);writeFileSync(join(OUT,'paper-satellites.wav'),Buffer.concat([header,pcm]));
 writeFileSync(join(OUT,'song-map.json'),JSON.stringify(map,null,2));writeFileSync(join(OUT,'original-lyrics.lrc'),lines.map(l=>`[00:${l.start.toFixed(2).padStart(5,'0')}]${l.text}`).join('\n'));
 await page.evaluate(async()=>{
  window.workers={};window.send=(kind,msg)=>new Promise((resolve,reject)=>{const w=window.workers[kind];const timeout=setTimeout(()=>reject(Error('Worker timeout '+kind)),60000);w.onmessage=({data})=>{if(['ready','frame','show-ready','show-frame','error','show-error'].includes(data.type)){clearTimeout(timeout);if(data.type.includes('error'))reject(Error(data.message));else resolve(data);}};w.onerror=e=>{clearTimeout(timeout);reject(Error(e.message));};w.postMessage(msg);});
  window.workers.avs=new Worker('/.tmp/lyrics-stills/avs-render.worker.js',{type:'module'});
  const bytes=await fetch('/assets/avs-presets/winamp-5-picks/UnConeD -Retrosquares.avs').then(r=>{if(!r.ok)throw Error('AVS file missing');return r.arrayBuffer();});await window.send('avs',{type:'load',generation:1,preset:bytes,width:960,height:540,gpuLane:'cpu'});
  window.workers.nerv=new Worker('/.tmp/lyrics-stills/show-render.worker.js?assets=/show-assets/',{type:'module'});
  const preset=new TextEncoder().encode(JSON.stringify({format:'mpcaaavs-nerv',version:1,scene:'magi'})).buffer;await window.send('nerv',{type:'load',generation:1,preset,width:1920,height:1080,gpuLane:'cpu'});
  window.an=new window.M.AvsAudioAnalyser();
 });
 const samples=[['verse',1.1],['build',6.6],['drop',8.08],['break',13.2],['chorus',17.1],['repeat-drop',20.08]];
 const cases=[...['avs','nerv'].flatMap(kind=>samples.map(([role,t])=>({kind,role,t}))),...[["verse",2.1],["build",5.2],["drop",9.1]].map(([role,t])=>({kind:'avs',role,t,extra:true}))];
 for(const {kind,role,t,extra} of cases){
  const data=await page.evaluate(async({kind,t})=>{
   const M=window.M,score=window.score,env={time:t,seed:7,limitFlashing:true,binary:window.bin,band:kind==='nerv'?'lower':undefined};const layout=M.lyricLayout(score,env);await M.loadFont(layout.font,t,layout.drive);
   const rate=window.wave.rate,left=new Float32Array(576),right=new Float32Array(576);for(let i=0;i<576;i++){const at=Math.max(0,Math.floor((t-(576-i)/44100)*rate))*2;left[i]=window.wave.wave[at]??0;right[i]=window.wave.wave[at+1]??0;}const audio=window.an.analyse({left,right});
   let frame;const steps=kind==='avs'?36:1;for(let i=0;i<steps;i++)frame=await window.send(kind,{type:'render',generation:1,sequence:i,pcm:new ArrayBuffer(4608),audio,width:kind==='avs'?960:1920,height:kind==='avs'?540:1080,nerv:{time:t,localTime:t,progress:t/24,bpm:120,seed:7,sceneStart:0,sceneEnd:24,lyricRead:layout.opacity===1}});
   const cv=document.getElementById('plate'),ctx=cv.getContext('2d',{willReadFrequently:true}),raw=new OffscreenCanvas(1920,1080),c=raw.getContext('2d',{willReadFrequently:true});c.drawImage(frame.bitmap,0,0,1920,1080);frame.bitmap.close();
   const background=c.getImageData(0,0,1920,1080).data;
   const support=new OffscreenCanvas(1920,1080),sc=support.getContext('2d',{willReadFrequently:true});sc.drawImage(raw,0,0);M.drawLyricOverlay(sc,score,layout,1920,1080,'support');const supportPixels=sc.getImageData(0,0,1920,1080).data;
   const mask=new OffscreenCanvas(1920,1080),mc=mask.getContext('2d',{willReadFrequently:true});const words=M.drawLyricOverlay(mc,score,layout,1920,1080,'mask');const maskPixels=mc.getImageData(0,0,1920,1080).data;
   const overlay=new OffscreenCanvas(1920,1080),o=overlay.getContext('2d',{willReadFrequently:true});M.drawLyricOverlay(o,score,layout,1920,1080);const pixels=o.getImageData(0,0,1920,1080).data;let hash=2166136261,lit=0;for(let i=0;i<pixels.length;i+=4){hash=Math.imul(hash^pixels[i],16777619)>>>0;if(pixels[i+3])lit++;}
   // Replay from another media position produces identical overlay glyph pixels with loaded fonts.
   M.lyricLayout(score,{...env,time:2});o.clearRect(0,0,1920,1080);M.drawLyricOverlay(o,score,M.lyricLayout(score,env),1920,1080);const replay=o.getImageData(0,0,1920,1080).data;let hash2=2166136261;for(let i=0;i<replay.length;i+=4)hash2=Math.imul(hash2^replay[i],16777619)>>>0;
   c.drawImage(overlay,0,0);const gate=new M.FlashGate('limit',M.canvasProbeSampler());const decision=gate.present(ctx,raw,0,()=>ctx.drawImage(raw,0,0));
   const final=ctx.getImageData(0,0,1920,1080).data;
   const linear=Array.from({length:256},(_,i)=>{const c=i/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;});
   const luminance=(p,i)=>.2126*linear[p[i]]+.7152*linear[p[i+1]]+.0722*linear[p[i+2]];
   const contrast=words.map(word=>{let inkMin=1,supportMax=0,rawMax=0,core=0;
    const b=word.box;for(let y=Math.max(0,Math.floor(b.y));y<Math.min(1080,Math.ceil(b.y+b.h));y++)for(let x=Math.max(0,Math.floor(b.x));x<Math.min(1920,Math.ceil(b.x+b.w));x++){const i=(y*1920+x)*4;supportMax=Math.max(supportMax,luminance(supportPixels,i));rawMax=Math.max(rawMax,luminance(background,i));if(maskPixels[i+3]===255){inkMin=Math.min(inkMin,luminance(final,i));core++;}}
    return {text:word.text,box:b,size:word.size,corePixels:core,inkMin,supportMax,rawMax,ratio:(inkMin+.05)/(supportMax+.05),required:word.size>=24?3:4.5,titleSafe:b.x-5.4>=192&&b.y-5.4>=108&&b.x+b.w+5.4<=1728.01&&b.y+b.h+5.4<=972.01};});
   let brightPixels=0,maxLuminance=0;for(let i=0;i<background.length;i+=4){const l=luminance(background,i);if(l>=.5)brightPixels++;maxLuminance=Math.max(maxLuminance,l);}
   const dataUrl=async canvas=>{const blob=await canvas.convertToBlob({type:'image/png'});return await new Promise(r=>{const reader=new FileReader();reader.onload=()=>r(reader.result.split(',')[1]);reader.readAsDataURL(blob);});};
   return {png:cv.toDataURL('image/png').split(',')[1],supportPng:await dataUrl(support),maskPng:await dataUrl(mask),contrast,background:{maxLuminance,brightFraction:brightPixels/(1920*1080)},opacity:layout.opacity,hold:layout.hold,stateStart:layout.stateStart,font:layout.font,role:layout.role,repeat:layout.repeat,hash,replayHash:hash2,lit,blend:decision.blend};
  },{kind,t});
  assert.equal(data.hash,data.replayHash,`${kind}-${role} overlay replay`);assert(data.lit>100);const png=Buffer.from(data.png,'base64');delete data.png;const file=`${extra?'bright':kind}-${role}.png`;writeFileSync(join(OUT,'layers',file.replace('.png','-support.png')),Buffer.from(data.supportPng,'base64'));writeFileSync(join(OUT,'layers',file.replace('.png','-mask.png')),Buffer.from(data.maskPng,'base64'));delete data.supportPng;delete data.maskPng;assert.equal(data.opacity,1);for(const word of data.contrast){assert(word.corePixels>0);assert(word.ratio>=4.5,`${file} ${word.text}: ${word.ratio}`);assert(word.titleSafe,`${file} ${word.text} outside title safe`);}if(extra)assert(data.background.maxLuminance>.9,'Extra AVS sample must have a bright region');writeFileSync(join(OUT,file),png);report.stills.push({file,time:t,preset:kind==='avs'?'UnConeD -Retrosquares.avs':'NERV MAGI',extra:!!extra,...data,sha256:createHash('sha256').update(png).digest('hex')});
 }
 assert.equal(report.errors.length,0);writeFileSync(join(OUT,'render-receipt.json'),JSON.stringify(report,null,2));console.log(`15 private 1080p stills, original synthesized song, overlay replay hashes matched: ${OUT}`);
}finally{await browser?.close();await new Promise(r=>server.close(r));}
