import { fontFor, prepareFontVariations } from './show/font-library.ts';
import type { TrackInfo, TimedLine } from './track-info.ts';
import type { SongMapJSON, SongMapBinary } from './song-map/types.ts';
import { lyricOption, OVERLAY_LYRICS_KEY, readLyricOffset } from './lyrics-online.ts';
import { drawLyricOverlay, lyricLayout, prepareLyricScore, type LyricScore, type LyricEnvironment } from './show/lyric-overlay.ts';
import { setAssetBase } from './show/canvas.ts';
/** Preserve word timings once a line has appeared, across analysis revisions. */
export function freezeLyricTiming(previous:readonly TimedLine[]|undefined,next:readonly TimedLine[],time:number):readonly TimedLine[]{
  const old=new Map(previous?.filter(line=>line.start<=time).map(line=>[`${line.start}:${line.text}`,line]));
  return next.map(line=>old.get(`${line.start}:${line.text}`)??line);
}
/** Shared Player/MPC overlay adapter. The host composites its result BEFORE FlashGate. */
export class HostLyricsOverlay {
  enabled=lyricOption(OVERLAY_LYRICS_KEY);
  private fontIdentity='';private fontsReady=true;private fontTicket=0;
  private lines:readonly TimedLine[]|null=null;private map:SongMapJSON|null=null;private score:LyricScore|null=null;
  constructor(){setAssetBase(new URL('show-assets/',document.baseURI).href);}
  refresh():void {this.enabled=lyricOption(OVERLAY_LYRICS_KEY);}
  draw(ctx:CanvasRenderingContext2D,track:TrackInfo,map:SongMapJSON|null,binary:SongMapBinary|null,env:Omit<LyricEnvironment,'binary'>,w:number,h:number):void{
    if(!this.enabled||!track.syncedLyrics)return;
    env={...env,time:Math.max(0,env.time+readLyricOffset()/1000)};
    const fontPrefix=`${env.seed}:${env.show??''}:${env.sprite??false}:`;
    if(this.lines!==track.syncedLyrics||this.map!==map||(typeof FontFace!=='undefined'&&!this.fontIdentity.startsWith(fontPrefix))){const previous=this.lines===track.syncedLyrics?this.score?.lines:undefined;this.lines=track.syncedLyrics;this.map=map;const next=prepareLyricScore(this.lines,map);this.score={...next,lines:freezeLyricTiming(previous,next.lines,env.time)};
      const fontIdentity=`${fontPrefix}${this.lines.map(l=>l.text).join('|')}`;
      if(typeof FontFace!=='undefined'&&this.fontIdentity!==fontIdentity){this.fontIdentity=fontIdentity;this.fontsReady=false;const ticket=++this.fontTicket;const ids=new Set(['climatecrisis','archivoblack','anton','rubikmonoone','sixtyfour']);for(let i=0;i<this.lines.length;i++)for(const mood of ['serif','display','pixel'])ids.add(fontFor(mood,(env.seed+i*17)>>>0));void prepareFontVariations([...ids]).then(()=>{if(ticket===this.fontTicket)this.fontsReady=true;});}}
    if(typeof FontFace!=='undefined'&&!this.fontsReady)return;
    drawLyricOverlay(ctx,this.score!,lyricLayout(this.score!,{...env,binary}),w,h);
  }
}
