/** Shared Type FX track transition. Canvas adapters use the same shaped sources, beat envelopes and safety as show passes. */
import { episodeLabel,isKnownTrack,type TrackInfo } from './track-info.ts';
import { setAssetBase } from './show/canvas.ts';
import { cardEnvelope,paintTitleCard,loadCardFonts,selectTitleStyle,titleStyleSetting,trackSeed,type CardFrame,type TitleStyleId } from './type-fx/cards.ts';
import { typePhase } from './type-fx/envelope.ts';
/** Compatibility defaults at 120 BPM / 4 beats and short metadata; runtime duration comes from cardEnvelope. */
export const TITLE_CARD_SECONDS=6,TITLE_CARD_IN=1.5,TITLE_CARD_OUT=.25,TITLE_CARD_KEY='mpcaaavs.titleCard',TITLE_CARD_FAMILY='TypeFX';
export type TitleCardSetting='auto'|'on'|'off';
export function titleCardSetting():TitleCardSetting{try{const v=new URLSearchParams(typeof location==='undefined'?'':location.search).get('titlecard')??localStorage.getItem(TITLE_CARD_KEY);return v==='on'||v==='off'?v:'auto';}catch{return 'auto';}}
export function titleCardOpacity(track:TrackInfo|null|undefined,position:number,_requested:number,setting:TitleCardSetting='auto',overOwnTitle=false,bpm=120,meter=4):number{
 if(setting==='off'||overOwnTitle||!isKnownTrack(track))return 0;
 return typePhase(position,cardEnvelope(track!,bpm,meter)).alpha;
}
/** Text data retained for host integrations; visible styles choose their own hierarchy. */
export function titleCardText(track:TrackInfo){return {episode:`EPISODE:${episodeLabel(track)}`,title:(track.title??track.artist??'').toUpperCase(),artist:track.title?(track.artist??''):'',credit:[track.album?`“${track.album}”`:'',track.year!==null?String(track.year):''].filter(Boolean).join('  ')};}
let previous:TitleStyleId|undefined,lastKey='',chosen:TitleStyleId|undefined;
export function drawTitleInterstitial(ctx:CanvasRenderingContext2D,track:TrackInfo,opacity:number,w:number,h:number,frame?:CardFrame):void {
 if(!(opacity>0)||!(w>0)||!(h>0))return;
 const seed=frame?.seed??trackSeed(track),setting=titleStyleSetting(),key=JSON.stringify([seed,setting]);
 if(key!==lastKey){chosen=selectTitleStyle(setting,frame?.show,seed,frame?.energy??.5,previous);previous=chosen;lastKey=key;}
 const time=frame?.time??cardEnvelope(track).read*.5;
 ctx.save();if(!frame)ctx.globalAlpha=opacity;
 paintTitleCard(ctx,track,{...frame,time,seed,style:frame?.style??chosen,protect:!!frame},w,h);ctx.restore();
}
let loading:Promise<void>|null=null;
export function loadTitleCardFont(base:string):Promise<void>{setAssetBase(new URL('show-assets/',base).href);return loading??=loadCardFonts().catch(()=>{});}
