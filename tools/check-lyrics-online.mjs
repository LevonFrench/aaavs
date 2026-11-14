import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {resolve,join} from 'node:path';
import {mkdtemp,mkdir,readFile,readdir,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {createLibraryHandler} from './standalone-library.mjs';
import {createLrclibClient,lyricQuery,LRCLIB_AGENT} from './lrclib-client.mjs';
import {createLyricsService} from './lyrics-sidecar-server.mjs';
let checks=0;const eq=(a,b)=>{assert.deepStrictEqual(a,b);checks++;};
const bundle=await build({stdin:{contents:"export * from './src/show/lyric-timing.ts';export * from './src/lyrics-online.ts';export * from './src/track-info.ts';export {freezeLyricTiming} from './src/lyrics-host.ts';",resolveDir:resolve('.'),loader:'ts'},bundle:true,format:'esm',platform:'node',write:false});
const T=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
const fields={title:'Paper Satellites',artist:'Fixture Choir',album:'Invented',duration:24};
eq(Object.fromEntries(lyricQuery(fields)),{track_name:fields.title,artist_name:fields.artist,album_name:fields.album,duration:'24'});
eq(Object.fromEntries(lyricQuery({title:' A & B ',duration:9999})),{track_name:'A & B'});
const synced='[00:01.00]Paper satellites rise\n[00:04.00]We carry little lights'; // original test lyric
const reply=(body,status=200,headers={})=>new Response(body===null?null:JSON.stringify(body),{status,headers:{'Content-Type':'application/json',...headers}});
let urls=[];let time=0,sleeps=[];
const client=(responses)=>createLrclibClient({now:()=>time,sleep:async ms=>{sleeps.push(ms);time+=ms;},fetchImpl:async(url,opts)=>{urls.push(url);eq(opts.headers['User-Agent'],LRCLIB_AGENT);return responses.shift();}});
eq(await client([reply({syncedLyrics:synced,plainLyrics:'unused'})]).lookup(fields),synced);
eq(await client([reply({plainLyrics:'Original plain words'})]).lookup(fields),'Original plain words');
eq(await client([reply({instrumental:true})]).lookup(fields),null);
eq(await client([reply(null,404),reply([])]).lookup(fields),null);assert(urls.at(-1).includes('/search?'));
eq(await client([reply(null,404),reply([{...{trackName:fields.title,artistName:fields.artist,albumName:fields.album,duration:24,id:1},syncedLyrics:synced}])]).lookup(fields),synced);
eq(await client([reply(null,404),reply([{trackName:'Other Song',artistName:fields.artist,plainLyrics:'wrong'}])]).lookup(fields),null);
sleeps=[];eq(await client([reply(null,429,{'Retry-After':'2'}),reply(null,503),reply({plainLyrics:'Retry words'})]).lookup(fields),'Retry words');assert(sleeps[0]>=2000&&sleeps[1]>=2000);checks++;
await assert.rejects(client([reply(null,429,{'Retry-After':'3600'})]).lookup(fields),/cooling down/);checks++;
await assert.rejects(createLrclibClient({fetchImpl:async()=>new Response('invalid remote body',{headers:{'Content-Type':'application/json'}})}).lookup(fields),{message:'Lyrics service returned invalid JSON'});checks++;
let simultaneous=0,max=0;const serial=createLrclibClient({spacing:0,fetchImpl:async()=>{max=Math.max(max,++simultaneous);await new Promise(r=>setTimeout(r,3));simultaneous--;return reply({instrumental:true});}});
await Promise.all([serial.lookup(fields),serial.lookup(fields),serial.lookup(fields)]);eq(max,1);
const scratch=await mkdtemp(join(tmpdir(),'aaavs-lyric-check-'));
try{
 let calls=0;const dir=join(scratch,'lyrics');const service=createLyricsService(dir,{client:{lookup:async()=>{calls++;return null;}}});
 eq((await service.read({name:'Song.flac',online:false,fields})).cached,false);eq(calls,0);eq(await readdir(scratch),[]);
 eq((await service.read({name:'Song.flac',online:true,fields})).cached,true);eq(calls,1);eq(JSON.parse(await readFile(join(dir,'Song.nolyrics'),'utf8')).key.length,64);
 await service.read({name:'Song.flac',online:true,fields});eq(calls,1);
 const marker=join(dir,'Song.nolyrics');const miss=JSON.parse(await readFile(marker,'utf8'));miss.expires=0;await writeFile(marker,JSON.stringify(miss));
 await service.read({name:'Song.flac',online:true,fields});eq(calls,2);
 await service.read({name:'Song.flac',online:true,fields:{...fields,artist:'Different artist'}});eq(calls,3);calls=1;
 const found=createLyricsService(dir,{client:{lookup:async()=>{calls++;return synced;}}});
 eq((await found.read({name:'Found.mp3',online:true,fields})).text,synced);eq(calls,2);
 eq((await found.read({name:'Found.mp3',online:false,fields})).text,synced);eq(calls,2);
 await writeFile(join(dir,'Owner.lrc'),'Owner supplied words');eq((await found.read({name:'Owner.mp3',online:true,fields})).text,'Owner supplied words');eq(calls,2);
 await assert.rejects(found.read({name:'../bad.mp3',online:true,fields}));checks++;
 const aborted=new AbortController();aborted.abort();await assert.rejects(found.read({name:'Cancelled.mp3',online:true,fields},aborted.signal));eq(calls,2);
 const transient=createLyricsService(dir,{client:{lookup:async()=>{throw Error('temporary');}}});await assert.rejects(transient.read({name:'Retry.mp3',online:true,fields}));eq((await readdir(dir)).some(n=>n.startsWith('Retry')),false);
}catch(e){throw e;}finally{await rm(scratch,{recursive:true,force:true});}
let transport=0;const track=T.buildTrackInfo({basename:'Fixture Choir - Paper Satellites.mp3'},1);
eq(await T.lookupTrackLyrics(track,false,new AbortController().signal,async()=>{transport++;}),null);eq(transport,0);
eq(await T.lookupTrackLyrics(track,true,new AbortController().signal,async(url,opts)=>{transport++;const q=JSON.parse(opts.body);eq(q.fields.title,'Paper Satellites');eq(q.fields.artist,'Fixture Choir');eq(q.online,true);return reply({type:'lyrics',text:synced});}),synced);eq(transport,1);
eq(T.syllables('café'),2);eq(T.syllables('©'),1);eq(T.lyricOffset(9000),5000);eq(T.lyricOffset(-9000),-5000);
const beforeTiming=[{text:'past',start:1,end:4,words:[{w:'past',start:1.05,end:4}]}];const afterTiming=[{...beforeTiming[0],words:[{w:'past',start:1.08,end:4}]},{text:'future',start:10,end:14}];eq(T.freezeLyricTiming(beforeTiming,afterTiming,2)[0],beforeTiming[0]);eq(T.freezeLyricTiming(beforeTiming,afterTiming,2)[1],afterTiming[1]);
const long=T.timeLyricWords([{text:'Paper satellites rise',start:1,end:20}],null)[0];assert(long.words.at(-1).start<4);checks++;
const lines=[{text:'Paper satellites rise',start:1,end:4},{text:'We carry little lights',start:4,end:8}];
const map={onsets:{vocal:[[1.04,1],[3.93,1]]}};const timed=T.timeLyricWords(lines,map);
eq(timed[0].words[0].start,1.04);eq(T.timeLyricWords(lines,map),timed);
for(const line of timed){let end=line.start;for(const word of line.words){assert(word.start>=end&&word.end>=word.start&&word.end<=line.end);end=word.end;checks++;}}
const enhanced=[{text:'Paper satellites',start:1,end:4,words:[{w:'Paper',start:1.11,end:2.3},{w:'satellites',start:2.3,end:3.9}]}];eq(T.timeLyricWords(enhanced,map),enhanced);
eq(T.timeLyricWords([{text:'',start:1,end:2}],map)[0].words,[]);
// Nearest onset, not a chain of successive 80 ms nudges.
eq(T.timeLyricWords([{text:'rise',start:1,end:2}],{onsets:{vocal:[[1.06,1],[1.12,1]]}})[0].words[0].start,1.06);
const httpRoot=await mkdtemp(join(tmpdir(),'aaavs-lyrics-http-'));let remoteCalls=0;
const handler=createLibraryHandler(httpRoot,{lyricClient:{lookup:async()=>{remoteCalls++;return synced;}}});
const server=createServer(async(req,res)=>{if(await handler(req,res))return;res.writeHead(418).end();});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
try{
 const call=async(body,extra={})=>{const res=await fetch(origin+'/api/aaavs/library',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...extra},body:JSON.stringify(body)});return {status:res.status,body:await res.json()};};
 eq((await call({op:'lookup-lyrics',name:'Original.mp3',online:false,fields})).body.type,'lyrics-missing');eq(remoteCalls,0);eq(await readdir(httpRoot),[]);
 eq((await call({op:'lookup-lyrics',name:'Original.mp3',online:true,fields})).body.text,synced);eq(remoteCalls,1);
 eq((await call({op:'read-lyrics',name:'Original.mp3'})).body.text,synced);eq(remoteCalls,1);
 eq((await fetch(origin+'/lyrics/Original.lrc')).status,404);
 const beforeLive=await readdir(join(httpRoot,'lyrics'));
 eq((await call({op:'lookup-live-lyrics',name:null,online:true,fields})).body.text,synced);
 eq(await readdir(join(httpRoot,'lyrics')),beforeLive);
 eq((await call({op:'lookup-live-lyrics',online:false,fields})).status,400);
 eq((await call({op:'lookup-lyrics',name:'Other.mp3',online:true,fields},{Origin:'https://foreign.invalid'})).status,403);eq(remoteCalls,2);
 eq((await call({op:'lookup-lyrics',name:'Other.mp3',online:true,fields,path:'../private'})).status,400);eq(remoteCalls,2);
}finally{await new Promise(r=>server.close(r));await rm(httpRoot,{recursive:true,force:true});}
console.log(`lyrics lookup/cache/timing: ${checks} checks (mocked LRCLIB only)`);
