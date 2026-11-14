import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const text=value=>typeof value==='string'?value.trim().slice(0,200):'';
/** Convert the published SMTC timeline to a progress sample at receipt time. */
export function normalizeWindowsTrack(raw,now=Date.now()){
  if(!raw||raw.available!==true||!/^Spotify/i.test(text(raw.source))||!text(raw.title)||!text(raw.artist)
    ||!Number.isFinite(raw.duration)||raw.duration<=0||raw.duration>86400||!Number.isFinite(raw.progress)
    ||!Number.isFinite(raw.updatedAt)||!Number.isFinite(raw.sampledAt)||Math.abs(now-raw.sampledAt)>5000)return null;
  const title=text(raw.title),artist=text(raw.artist),album=text(raw.album),duration=raw.duration,playing=raw.playing===true;
  const id='windows:spotify:'+createHash('sha256').update(JSON.stringify([title,artist,album,duration])).digest('hex');
  const elapsed=playing?Math.max(0,(now-raw.updatedAt)/1000):0;
  return {id,title,artist,album,duration,progress:Math.max(0,Math.min(duration,raw.progress+elapsed)),playing,observedAt:now};
}
/** Lazy, read-only helper. A live page leases it; idle/closed pages release it. */
export function createWindowsNowPlayingHandler({origin,platform=process.platform,launch=spawn,now=Date.now}={}){
  let child=null,buffer='',latest=null,received=0,lease=0,closed=false,retryAfter=0;
  const close=()=>{const old=child;child=null;latest=null;buffer='';old?.kill();};
  const watchdog=setInterval(()=>{if(child&&now()-lease>10000)close();},2000);watchdog.unref();
  function start(){
    if(child||closed||platform!=='win32'||now()<retryAfter)return;
    let processHandle;try{processHandle=launch(join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
      ['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',fileURLToPath(new URL('./windows-now-playing.ps1',import.meta.url))],{windowsHide:true,stdio:['ignore','pipe','ignore']});}catch{retryAfter=now()+30000;return;}
    child=processHandle;processHandle.stdout.setEncoding('utf8');
    processHandle.stdout.on('data',chunk=>{
      if(child!==processHandle)return;buffer+=chunk;if(buffer.length>16384){close();return;}
      let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);try{latest=JSON.parse(line);received=now();}catch{latest=null;}}
    });
    const exited=()=>{if(child===processHandle){child=null;latest=null;buffer='';retryAfter=now()+30000;}};
    processHandle.on('error',exited);processHandle.on('exit',exited);
  }
  const handler=async(req,res)=>{
    const url=new URL(req.url??'/',origin());if(url.pathname!=='/api/aaavs/local-now-playing')return false;
    const expected=origin();
    if(req.headers['sec-fetch-site']==='cross-site'||req.headers.host!==new URL(expected).host||(req.headers.origin&&req.headers.origin!==expected)){res.writeHead(403);res.end();return true;}
    if(req.method!=='GET'){res.writeHead(405);res.end();return true;}
    const live=url.searchParams.get('live')==='1';
    if(live){lease=now();start();}else close();
    const track=live&&now()-received<=5000?normalizeWindowsTrack(latest,now()):null;
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({supported:platform==='win32',source:'windows-smtc',track}));return true;
  };
  handler.close=()=>{closed=true;clearInterval(watchdog);close();};return handler;
}
