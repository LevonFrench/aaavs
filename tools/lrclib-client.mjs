// LRCLIB's documented anonymous get/search API. No API calls in checks: inject fetch.
// https://lrclib.net/docs; bounded, sequential, no query/response logging.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';


const packageFile = fileURLToPath(new URL('../package.json', import.meta.url));
let version = '0.1.0';
try { version = JSON.parse(readFileSync(packageFile, 'utf8')).version || version; } catch { /* a standalone copied server may not include package.json */ }
export const LRCLIB_AGENT = `AAAVS/${version} (https://github.com/LevonFrench/aaavs)`;
const clean = v => typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,200) : '';
const norm = s => clean(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
export function lyricQuery(fields) {
  const title=clean(fields.title), artist=clean(fields.artist), album=clean(fields.album);
  if(!title) throw Error('Lyrics need a track title');
  const p=new URLSearchParams({track_name:title});
  if(artist)p.set('artist_name',artist); if(album)p.set('album_name',album);
  if(Number.isFinite(fields.duration)&&fields.duration>=1&&fields.duration<=3600)p.set('duration',String(Math.round(fields.duration)));
  return p;
}
export function createLrclibClient({fetchImpl=globalThis.fetch,now=Date.now,sleep=(ms,signal)=>new Promise((yes,no)=>{
  const timer=setTimeout(done,ms);function done(){signal?.removeEventListener('abort',abort);yes();}
  function abort(){clearTimeout(timer);no(Error('Lyrics request cancelled'));}signal?.addEventListener('abort',abort,{once:true});
}),spacing=350,timeout=10000}={}) {
  let queue=Promise.resolve(),next=0;
  async function request(path,p,signal){
    for(let attempt=0;attempt<3;attempt++){
      signal?.throwIfAborted(); const wait=Math.max(0,next-now());
      if(wait>30000)throw Error('Lyrics service cooling down');
      if(wait)await sleep(wait,signal); signal?.throwIfAborted();
      const response=await fetchImpl(`https://lrclib.net/api/${path}?${p}`,{headers:{'User-Agent':LRCLIB_AGENT,'Accept':'application/json'},redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeout)]):AbortSignal.timeout(timeout)});
      next=now()+spacing;
      if(response.status===429||response.status>=500){
        const raw=response.headers.get('retry-after');const seconds=raw&&/^\d+(?:\.\d+)?$/.test(raw)?Number(raw)*1000:raw?Math.max(0,Date.parse(raw)-now()):0;
        next=now()+Math.max(spacing,Number.isFinite(seconds)?seconds:0,1000*2**attempt);
        await response.body?.cancel();if(attempt===2)throw Error('Lyrics service temporarily unavailable');continue;
      }
      if(response.status===404){await response.body?.cancel();return null;}
      if(!response.ok||!response.headers.get('content-type')?.includes('application/json')){await response.body?.cancel();throw Error('Lyrics service returned an invalid response');}
      const reader=response.body.getReader();let size=0;const blocks=[];
      try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>512*1024)throw Error('Lyrics response too large');blocks.push(value);}}
      finally{await reader.cancel().catch(()=>{});}
      try{return JSON.parse(Buffer.concat(blocks).toString('utf8'));}catch{throw Error('Lyrics service returned invalid JSON');}
    }
  }
  async function lookup(fields,signal){
    const p=lyricQuery(fields);let record=p.has('artist_name')?await request('get',p,signal):null;
    if(!record){
      const q=new URLSearchParams(p);q.delete('duration');const list=await request('search',q,signal);
      if(!Array.isArray(list))throw Error('Lyrics search returned an invalid response');
      record=list.filter(v=>v&&norm(v.trackName)===norm(fields.title)&&(!fields.artist||norm(v.artistName)===norm(fields.artist))&&(!Number.isFinite(fields.duration)||!Number.isFinite(v.duration)||Math.abs(v.duration-fields.duration)<=2))
        .sort((a,b)=>Number(norm(b.albumName)===norm(fields.album))-Number(norm(a.albumName)===norm(fields.album))||Number(Boolean(b.syncedLyrics))-Number(Boolean(a.syncedLyrics))||Number(a.id)-Number(b.id))[0];
    }
    if(!record||record.instrumental===true)return null;
    const text=typeof record.syncedLyrics==='string'&&record.syncedLyrics.trim()?record.syncedLyrics:typeof record.plainLyrics==='string'?record.plainLyrics:null;
    if(!text?.trim())return null;if(Buffer.byteLength(text)>512*1024)throw Error('Lyrics too large');return text;
  }
  return {lookup(fields,signal){const task=queue.then(()=>lookup(fields,signal));queue=task.catch(()=>{});return task;}};
}
