import type { TrackInfo } from './track-info.ts';
export const FETCH_LYRICS_KEY='aaavs.lyrics.online';
export const OVERLAY_LYRICS_KEY='aaavs.lyrics.overlay';
export function lyricOption(key:string):boolean {try{return localStorage.getItem(key)==='1';}catch{return false;}}
export function setLyricOption(key:string,on:boolean):void {try{localStorage.setItem(key,on?'1':'0');}catch{/* private mode */}window.dispatchEvent(new Event('aaavs-lyrics-options'));}
/** Metadata only, to the loopback adapter. OFF never calls this transport. */
export async function lookupTrackLyrics(track:TrackInfo,on:boolean,signal:AbortSignal,fetchImpl:typeof fetch=globalThis.fetch.bind(globalThis),live=false):Promise<string|null>{
  if(!on||(!track.basename&&!live)||signal.aborted)return null;
  const response=await fetchImpl('/api/aaavs/library',{method:'POST',headers:{'Content-Type':'application/json'},signal,body:JSON.stringify({op:live?'lookup-live-lyrics':'lookup-lyrics',name:track.basename,online:true,fields:{title:track.title,artist:track.artist,album:track.album,duration:track.duration}})});
    if(response.status===404)return null;if(!response.ok)throw Error(`Lyrics lookup failed (${response.status})`);const body=await response.json() as {type?:string;text?:unknown};if(body.type==='lyrics'&&typeof body.text==='string')return body.text;if(body.type==='lyrics-missing')return null;throw Error('Invalid lyrics lookup response');
}

export const LYRIC_OFFSET_KEY='aaavs.lyrics.offsetMs';
export const lyricOffset=(value:number):number=>Number.isFinite(value)?Math.max(-5000,Math.min(5000,value)):0;
export function readLyricOffset():number {try{return lyricOffset(Number(localStorage.getItem(LYRIC_OFFSET_KEY)??0));}catch{return 0;}}
export function setLyricOffset(value:number):void {try{localStorage.setItem(LYRIC_OFFSET_KEY,String(lyricOffset(value)));}catch{}window.dispatchEvent(new Event('aaavs-lyrics-options'));}
