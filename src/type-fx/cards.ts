import {sampleScreenPalette,screenTheme,type CardTheme} from './palette.ts';
import {canvasEntry,canvasExit} from './canvas-passes.ts';
import { TextSource, preparedFont, type TypeFields, type TextRun } from './source.ts';
import { clamp, typeEnvelope, typePhase, type TypePhase } from './envelope.ts';
import { TYPE_BACK, TypeFlashGuard } from './safety.ts';
export const TITLE_STYLE_KEY='mpcaaavs.titleCardStyle';
export const TITLE_STYLES=[
 {id:'strip-peel',subtitle:'saira',theme:{background:'#092441',panel:'#123750',side:'#071c30',accent:'#ff983e',second:'#52c6ec'},name:'Strip Peel',origin:'kb',font:'bebasneue',effect:'tiles',exit:'strips',family:'game'},
 {id:'phosphor-terminal',subtitle:'kodemono',theme:{background:'#071e0d',panel:'#0a2813',side:'#041608',accent:'#91f27e',second:'#eab663'},name:'Phosphor Terminal',origin:'kb',font:'sharetechmono',effect:'terminal',exit:'crt',family:'film'},
 {id:'tactical-hud',subtitle:'tektur',theme:{background:'#04252b',panel:'#073039',side:'#051b23',accent:'#63e0ee',second:'#ffa456'},name:'Tactical HUD',origin:'kb',font:'chakrapetch',effect:'glitch',exit:'glitch',family:'film'},
 {id:'data-plate',subtitle:'bigshoulders',theme:{background:'#2c3036',panel:'#141f2d',side:'#393b40',accent:'#ffa79b',second:'#adcdec'},name:'Data Plate',origin:'original',font:'michroma',effect:'terminal',exit:'cut',family:'examine'},
] as const;
export type TitleStyleId=typeof TITLE_STYLES[number]['id'];
export type TitleStyleSetting='auto'|'random'|TitleStyleId;
export function parseTitleStyle(value:unknown):TitleStyleSetting{return value==='random'||TITLE_STYLES.some(s=>s.id===value)?value as TitleStyleSetting:'auto';}
let sessionStyle:TitleStyleSetting|null=null;
export function setTitleStyle(value:unknown):void {sessionStyle=parseTitleStyle(value);try{localStorage.setItem(TITLE_STYLE_KEY,sessionStyle);}catch{/* Keep the current-session preference when storage is unavailable. */}globalThis.dispatchEvent?.(new Event('aaavs-title-style'));}
export function titleStyleSetting():TitleStyleSetting{try{return parseTitleStyle(new URLSearchParams(typeof location==='undefined'?'':location.search).get('titlecardstyle')??sessionStyle??localStorage.getItem(TITLE_STYLE_KEY));}catch{return 'auto';}}
export function trackSeed(track:TypeFields):number {let hash=2166136261;for(const c of JSON.stringify([track.title,track.artist,track.album,track.year]))hash=Math.imul(hash^c.charCodeAt(0),16777619);return hash>>>0;}
const EXTRA_FAMILIES:Readonly<Partial<Record<TitleStyleId,readonly string[]>>>={'strip-peel':['display','instrument'],'tactical-hud':['game','display'],'phosphor-terminal':['examine','analogue'],'data-plate':['analogue','instrument']};
export function cardFitsFamily(id:TitleStyleId,family:string):boolean{return TITLE_STYLES.find(s=>s.id===id)?.family===family||EXTRA_FAMILIES[id]?.includes(family)===true;}
export function selectTitleStyle(setting:TitleStyleSetting,show:string|undefined,seed:number,energy:number,previous?:TitleStyleId):TitleStyleId {
 if(setting!=='auto'&&setting!=='random')return setting;
 let pool:readonly typeof TITLE_STYLES[number][]=TITLE_STYLES;
 if(setting==='auto'){
  const family=show==='pixel-stage'?'game':show==='cinema'?'film':energy>.65?'display':energy<.25?'analogue':'instrument';
  pool=TITLE_STYLES.filter(s=>cardFitsFamily(s.id,family));
 }
 const allowed=pool.filter(s=>s.id!==previous);return (allowed.length?allowed:TITLE_STYLES.filter(s=>s.id!==previous))[seed%(allowed.length||TITLE_STYLES.length-1)]!.id;
}
export interface CardFrame { time:number;bpm?:number;beatsPerBar?:number;seed?:number;style?:TitleStyleId;show?:string;energy?:number;kick?:number;reducedMotion?:boolean;protect?:boolean }
const palettes=new WeakMap<object,{key:string;time:number;theme:CardTheme}>();
const source=new TextSource(),guards=new WeakMap<object,TypeFlashGuard>();
export async function loadCardFonts():Promise<void>{await Promise.all([...new Set([...TITLE_STYLES.flatMap(s=>[s.font,s.subtitle]),'spacemono','jetbrainsmono'])].map(id=>preparedFont(id)));}
const short=(s:string|null|undefined,n:number)=>s?Array.from(s).slice(0,n).join('')+(Array.from(s).length>n?'…':''):'';
export function cardEnvelope(track:TypeFields,bpm=120,meter=4){return typeEnvelope(bpm,meter,short(track.title,70).length+short(track.artist,40).length);}
function box(c:CanvasRenderingContext2D,x:number,y:number,w:number,h:number,fill=TYPE_BACK){c.fillStyle=fill;c.fillRect(x,y,w,h);}
function line(c:CanvasRenderingContext2D,x:number,y:number,x2:number,y2:number,color:string,width=2){c.strokeStyle=color;c.lineWidth=width;c.beginPath();c.moveTo(x,y);c.lineTo(x2,y2);c.stroke();}
function run(c:CanvasRenderingContext2D,text:string,font:string,size:number,x:number,y:number,maxWidth=1480){if(!text)return;const r=source.run(text,font,size,maxWidth);source.draw(c,r,x,y);}
/** Stacks shaped runs top to bottom. `gaps[i]` is the space between the line above's baseline and this line's capitals; the first capital top sits at `pad`. Returns each run's draw y, the widest text and the last baseline. A run's canvas has a fifth of its size as padding each side; its baseline is 1.05 sizes down and capitals are 0.72 tall. */
function stack(runs:readonly (Pick<TextRun,'size'|'width'>|null)[],gaps:readonly number[],pad:number){let base=0,first=true;const ys=runs.map((r,i)=>{if(!r)return 0;const y=(first?pad:base+gaps[i]!)-r.size*.33;first=false;base=y+r.size*1.05;return y;});return {ys,end:base,inner:Math.max(0,...runs.map(r=>r?r.width-r.size*.4:0))};}
const lit=(r:TextRun|null):r is TextRun=>r!==null;
/** Styles are pure geometry at absolute local time. Shared shaped runs and constant dark read backers. */
export function paintTitleCard(c:CanvasRenderingContext2D,track:TypeFields,f:CardFrame,w=1920,h=1080):void {
 const env=cardEnvelope(track,f.bpm,f.beatsPerBar),p=typePhase(f.time,env);if(p.phase==='idle'){if(f.protect!==false&&c.canvas){let guard=guards.get(c.canvas);if(!guard){guard=new TypeFlashGuard();guards.set(c.canvas,guard);}guard.apply(c,f.time);}return;}
 const id=f.style??selectTitleStyle(titleStyleSetting(),f.show,f.seed??trackSeed(track),f.energy??.5),style=TITLE_STYLES.find(s=>s.id===id)!;
 const title=short(track.title??track.artist,70).toUpperCase(),artist=short(track.title?track.artist:'',40),parts=[short(track.album,44),track.year==null?'':String(track.year),Number(track.bpm)>0?`${Math.round(Number(track.bpm))} BPM`:''].filter(Boolean);
 const paletteKey=JSON.stringify([id,trackSeed(track)]);let held=palettes.get(c.canvas);
 if(!held||held.key!==paletteKey||f.time<held.time-.001){held={key:paletteKey,time:f.time,theme:screenTheme(style.theme,sampleScreenPalette(c))};palettes.set(c.canvas,held);}
 held.time=f.time;
 const theme=held.theme,sub=style.subtitle,accent=theme.accent,second=theme.second,energy=clamp(f.energy??.3);
 // The 1920x1080 design is fitted whole and centred, never stretched: a wide window keeps the card's proportions. Type is
 // rasterised at the fitted scale (in quarter steps, so a resize does not reshape every run), which keeps it sharp at any size.
 const fit=Math.min(w/1920,h/1080);source.raster=Math.min(3,Math.max(.5,Math.ceil(fit*4)/4));source.outline=false;
 c.save();c.translate((w-1920*fit)/2,(h-1080*fit)/2);c.scale(fit,fit);c.globalAlpha=p.phase==='read'||style.exit==='cut'&&p.phase==='exit'?1:p.alpha;
 canvasEntry(c,style.effect,p,f.reducedMotion??false);canvasExit(c,style.exit,p,f.reducedMotion??false);
 const movement=(1-p.entry)*(f.reducedMotion?18:200);c.translate(0,movement);
 if(id==='data-plate'){
  // A compact plate sized to its text: the title, the artist, one line of the facts the track really has, and a level meter.
  const heading=source.run(title,style.font,96,1400),name=artist?source.run(artist,sub,50,1400):null;
  const facts=[short(track.album,44),track.year==null?'':String(track.year),Number(track.bpm)>0?`${Math.round(Number(track.bpm))} BPM`:''].filter(Boolean).join('   /   '),detail=facts?source.run(facts,sub,30,1400):null;
  // A run's canvas has a fifth of its size as padding on each side; its baseline is 1.05 sizes down and capitals are 0.72 sizes tall.
  const inner=Math.max(520,...[heading,name,detail].map(r=>r?r.width-r.size*.4:0)),wide=inner+96;
  const titleY=36-heading.size*.33;let base=titleY+heading.size*1.05;
  const nameY=base+26-(name?name.size*.33:0);if(name)base=nameY+name.size*1.05;
  const detailY=base+18-(detail?detail.size*.33:0);if(detail)base=detailY+detail.size*1.05;
  const meterY=base+30,tall=meterY+30,left=(1920-wide)/2,top=(1080-tall)/2;
  box(c,left,top,wide,tall,theme.panel);box(c,left,top,8,tall,accent);
  source.draw(c,heading,left+48-heading.size*.2,top+titleY);if(name)source.draw(c,name,left+48-name.size*.2,top+nameY);if(detail)source.draw(c,detail,left+48-detail.size*.2,top+detailY);
  line(c,left+48,top+meterY,left+wide-48,top+meterY,theme.side,6);line(c,left+48,top+meterY,left+48+(wide-96)*clamp(.06+energy*.94)*p.entry,top+meterY,second,6);
 }else if(id==='strip-peel'){
  // One strip per line the track has, each as tall and as wide as its own text, left edges aligned.
  const lines=[source.run(title,style.font,120,1400),artist?source.run(artist,sub,42,1400):null,parts.length?source.run(parts.join('   /   '),sub,28,1400):null].filter(lit),left=(1920-Math.max(480,...lines.map(r=>r.width-r.size*.4))-88)/2,total=lines.reduce((a,r)=>a+r.size*1.14+8,-8);let y=(1080-total)/2;
  lines.forEach((r,i)=>{const h=r.size*1.14,dx=(1-p.entry)*(f.reducedMotion?60:1800)*(i%2?-1:1);box(c,left+dx,y,r.width-r.size*.4+88,h,i%2?theme.background:theme.panel);box(c,left+dx,y,14,h,accent);source.draw(c,r,left+dx+44-r.size*.2,y-r.size*.16);y+=h+8;});
 }else{
  const terminal=id==='phosphor-terminal',heading=source.run(title,style.font,terminal?100:104,1400),lines=[heading,artist?source.run(artist,sub,40,1400):null,parts.length?source.run(parts.join('   /   '),sub,26,1400):null],s=stack(lines,[0,18,16],34);
  const wide=Math.max(460,s.inner)+96,tall=s.end+36,left=(1920-wide)/2,top=(1080-tall)/2;
  box(c,left,top,wide,tall,theme.background);
  if(terminal){
   // The text types in left to right behind a blinking block cursor that waits at the end of the last line.
   const reveal=p.phase==='entry'&&!f.reducedMotion?p.entry:1;c.save();c.beginPath();c.rect(left,top,wide*reveal,tall);c.clip();lines.forEach((r,i)=>{if(r)source.draw(c,r,left+48-r.size*.2,top+s.ys[i]!);});c.restore();
   const last=lines.filter(lit).pop()!,at=lines.indexOf(last),cx=reveal<1?left+wide*reveal:left+48+last.width-last.size*.4+10;if(reveal<1||Math.floor(p.beat*2)%2===0)box(c,cx,top+s.ys[reveal<1?0:at]!+(reveal<1?heading.size:last.size)*.33,Math.max(14,(reveal<1?heading.size:last.size)*.5),(reveal<1?heading.size:last.size)*.72,accent);
  }else{
   // A bare readout on its panel: no frame, no brackets.
   lines.forEach((r,i)=>{if(r)source.draw(c,r,left+48-r.size*.2,top+s.ys[i]!);})
  }
 }
 source.outline=true;
 c.restore();
 if(f.protect!==false&&typeof c.getImageData==='function'&&c.canvas){let guard=guards.get(c.canvas);if(!guard){guard=new TypeFlashGuard();guards.set(c.canvas,guard);}guard.apply(c,f.time);}
}
