import type {HostTrackStore} from './show/track-host.ts';
export interface NowPlaying {id:string;title:string;artist:string;album:string;duration:number;progress:number;playing:boolean;observedAt:number}
const record=(v:unknown):Record<string,unknown>|null=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
const text=(v:unknown)=>typeof v==='string'?v.slice(0,200):'';
export function parseNowPlaying(value:unknown,now=Date.now()):NowPlaying|null {
 const body=record(value),item=record(body?.item),album=record(item?.album);
 if(!body||!item||item.type!=='track'||typeof item.id!=='string'||!item.id||!Number.isFinite(item.duration_ms)||!Number.isFinite(body.progress_ms))return null;
 const duration=Number(item.duration_ms)/1000;if(duration<=0||duration>86400)return null;
 return {id:text(item.id),title:text(item.name),artist:(Array.isArray(item.artists)?item.artists.map(a=>text(record(a)?.name)).filter(Boolean).join(', '):'').slice(0,200),album:text(album?.name),duration,progress:Math.max(0,Math.min(duration,Number(body.progress_ms)/1000)),playing:body.is_playing===true,observedAt:now};
}
/** Local helper returns an allowlisted record, independent of Spotify OAuth. */
export function parseLocalNowPlaying(value:unknown):NowPlaying|null {
 const v=record(value);if(!v||typeof v.id!=='string'||!v.id.startsWith('windows:spotify:')||!text(v.title)||!text(v.artist)
   ||!Number.isFinite(v.duration)||Number(v.duration)<=0||Number(v.duration)>86400||!Number.isFinite(v.progress)||!Number.isFinite(v.observedAt))return null;
 return {id:text(v.id),title:text(v.title),artist:text(v.artist),album:text(v.album),duration:Number(v.duration),progress:Math.max(0,Math.min(Number(v.duration),Number(v.progress))),playing:v.playing===true,observedAt:Number(v.observedAt)};
}
/** Metadata publishes only when it changes; progress lives in the same store without revision churn. */
export class NowPlayingPublisher {
 private key='';private identity='';token=0;
 constructor(private tracks:HostTrackStore){}
 publish(track:NowPlaying|null,captureTime:number,latencyMs:number,offsetMs:number):boolean {
   if(!track){if(this.identity){this.tracks.clear();this.identity='';this.key='';}return false;}
   const changed=this.identity!==track.id;
   const start=changed?captureTime:this.tracks.playback?.trackStart??captureTime;
   if(changed){this.token=this.tracks.open(null);this.identity=track.id;this.key='';}
   const key=JSON.stringify([track.title,track.artist,track.album,track.duration]);
   if(key!==this.key){this.tracks.setBridge({title:track.title,artist:track.artist,album:track.album,duration:track.duration});this.key=key;}
   this.tracks.setPlayback({progress:track.progress,duration:track.duration,playing:track.playing,at:captureTime,trackStart:start,offset:(offsetMs-latencyMs)/1000});
   return changed;
 }
 reset():void{this.identity='';this.key='';this.token=0;}
}
