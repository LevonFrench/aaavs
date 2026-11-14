import type { TimedLine } from '../track-info.ts';
import type { SongMapJSON, SongMapBinary } from '../song-map/types.ts';
import { fontFor, fontFamily, variationFor } from './font-library.ts';
import { timeLyricWords } from './lyric-timing.ts';
export type LyricRole='verse'|'build'|'drop'|'break';
export interface LyricScore {readonly lines:readonly TimedLine[];readonly repeats:readonly number[];readonly map:SongMapJSON|null}
export interface LyricEnvironment {readonly time:number;readonly seed:number;readonly limitFlashing?:boolean;readonly reducedMotion?:boolean;readonly show?:string;readonly sprite?:boolean;readonly palette?:readonly string[];readonly binary?:SongMapBinary|null;readonly vocal?:number;readonly kick?:number;readonly band?:'upper'|'lower'}
export interface LyricLayout {readonly role:LyricRole;readonly line:number;readonly repeat:number;readonly font:string;readonly axes:Readonly<Record<string,number>>;readonly drive:number;readonly color:string;readonly opacity:number;readonly scale:number;readonly jitter:number;readonly trail:number;readonly progress:number;readonly word:number;readonly fullScreen:boolean;readonly time:number;readonly seed:number;readonly hold:number;readonly stateStart:number;readonly band?:'upper'|'lower'}
const clamp=(x:number)=>Math.max(0,Math.min(1,Number.isFinite(x)?x:0));
export function chorusKey(text:string):string {return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
export function prepareLyricScore(lines:readonly TimedLine[],map:SongMapJSON|null):LyricScore{
  const seen=new Map<string,number>();return {lines:timeLyricWords(lines,map),map,repeats:lines.map(l=>{const key=chorusKey(l.text),n=seen.get(key)??0;seen.set(key,n+1);return n;})};
}
function feature(map:SongMapJSON|null,name:'vocal'|'low'|'rms',t:number,fallback=0):number{
  const data=map?.features[name];return clamp(data?.[Math.max(0,Math.min(data.length-1,Math.floor(t*map!.fps)))]??fallback);
}
function pulse(events:readonly (readonly [number,number])[],t:number,span:number):number{
  let lo=0,hi=events.length;while(lo<hi){const m=(lo+hi)>>>1;if(events[m]![0]<=t)lo=m+1;else hi=m;}
  const hit=events[lo-1];return hit?clamp(hit[1])*Math.exp(-Math.max(0,t-hit[0])/span):0;
}
/** Random-access layout. No playback history, feedback buffers, wall clock or random stream. */
export function lyricLayout(score:LyricScore,env:LyricEnvironment):LyricLayout|null{
  const t=env.time;if(!Number.isFinite(t)||t<0)return null;
  let lo=0,hi=score.lines.length;while(lo<hi){const m=(lo+hi)>>>1;if(score.lines[m]!.start<=t)lo=m+1;else hi=m;}
  const index=lo-1,line=score.lines[index];if(!line||t>=line.end||!line.text.trim()||!line.words?.length)return null;
  const map=score.map,section=map?.sections.find(s=>t>=s.start&&t<s.end);
  const role:LyricRole=section?.role==='drop'?'drop':section?.role==='build'?'build':section?.role==='break'||section?.role==='breakdown'?'break':'verse';
  const progress=section?clamp((t-section.start)/(section.end-section.start)):clamp((t-line.start)/(line.end-line.start));
  const repeat=score.repeats[index]??0,escalation=Math.min(3,repeat),limited=env.limitFlashing!==false||env.reducedMotion===true;
  const vocal=feature(map,'vocal',t,env.vocal??.25),energy=feature(map,'rms',t,vocal),kick=map?pulse(map.onsets.kick,t,.12):clamp(env.kick??0);
  // Reading events are onsets (the drop's first event is its downbeat). Dense source
  // events become emphasis within the held line rather than unreadable word cuts.
  const beat=60/(map?.bpm&&map.bpm>0?map.bpm:120),hold=Math.max(5/6,2*beat);
  const anchor=role==='drop'?Math.max(line.start,section?.start??line.start):line.words[0]!.start;
  const end=Math.min(line.end,section?.end??line.end);
  // A build hands over cleanly at its last complete bar; the exit occupies its last eighth.
  let barEnd=role==='build'?end:line.end;
  if(role==='build'&&map)for(let i=map.downbeats.length-1;i>=0;i--){const d=map.downbeats[i]!;if(d<=end+.000001&&d>=anchor+hold+beat/2){barEnd=d;break;}}
  if(t>=barEnd)return null;
  const exitSpan=role==='build'?beat/2:role==='break'?.2:role==='verse'?.12:0;
  const exitAt=barEnd-exitSpan;
  let word=0,stateStart=anchor;
  if(t<anchor)return null;
  for(let i=1;i<line.words.length;i++){const at=line.words[i]!.start;
    if(at>t)break;if(at-stateStart>=hold-1e-6&&exitAt-at>=hold-1e-6){word=i;stateStart=at;}}
  const fullScreen=role==='drop';
  const seed=(env.seed+index*17)>>>0;
  let font=fontFor(role==='drop'?'display':role==='verse'||role==='break'?'serif':'display',seed);
  if(role==='build')font='climatecrisis';
  if(role==='drop')font=['archivoblack','anton','rubikmonoone'][Math.floor(env.seed/3)%3]!;
  if(!fullScreen&&env.sprite)font=seed%2?'sixtyfour':fontFor('pixel',seed);
  const drive=role==='build'?clamp(.25*vocal+.75*progress):vocal;
  const shape=map?.spectrum;let chroma=0,highest=-1;
  if(shape&&env.binary&&shape.chroma>=12){const frame=Math.max(0,Math.min(shape.frames-1,Math.floor(t*map!.fps))),base=frame*(shape.mel+shape.chroma)+shape.mel;
    for(let i=0;i<12;i++){const value=env.binary.spec[base+i]??0;if(value>highest){chroma=i;highest=value;}}}
  const palette=env.palette?.filter(c=>/^#[0-9a-f]{6}$/i.test(c)),color=palette?.length?palette[chroma%palette.length]!: `hsl(${Math.round((chroma*30+energy*35+env.seed%30)%360)} 78% ${Math.round(65+vocal*12)}%)`;
  const opacity=fullScreen?1:clamp((barEnd-t)/exitSpan);
  return {role,line:index,repeat,font,axes:variationFor(font,t,drive),drive,color,opacity,
    scale:1+.16*vocal+.14*escalation,jitter:env.reducedMotion?0:kick*Math.min(limited?2:8,2+2*escalation),
    trail:role==='verse'&&repeat===0?0:Math.min(limited?2:4,1+escalation),progress,word,fullScreen,time:t,seed,hold,stateStart,band:env.band};

}
export const LYRIC_INK='#fafafa',LYRIC_SUPPORT='#03050a';
export interface LyricWordDraw {text:string;x:number;y:number;size:number;font:string;box:{x:number;y:number;w:number;h:number}}
export type LyricDrawPass='full'|'support'|'mask';
/** Measure and fit the ink AND its constant outline inside the central 80%.
 * Band selection is fixed per show, so a readable hold cannot jump with background noise. */
export function lyricWordDraws(ctx:CanvasRenderingContext2D,score:LyricScore,l:LyricLayout,w:number,h:number):LyricWordDraw[]{
  const line=score.lines[l.line]!,words=line.words!,family=fontFamily(l.font,l.time,l.drive),pad=h*.014;
  const box={x:w*.1+pad,y:h*.1+pad,w:w*.8-pad*2,h:h*.8-pad*2};
  if(l.band){box.y=(l.band==='upper'?.12:l.fullScreen?.54:.60)*h+pad;box.h=h*(l.fullScreen?.34:.27)-pad*2;}
  const items:LyricWordDraw[]=[];
  const measured=(text:string,size:number)=>{ctx.font=`${size}px "${family}", serif`;ctx.letterSpacing=l.role==='build'?`${-size*.018*l.progress}px`:'0px';
    const m=ctx.measureText(text);return {width:m.width,left:m.actualBoundingBoxLeft??m.width/2,right:m.actualBoundingBoxRight??m.width/2,ascent:m.actualBoundingBoxAscent??size*.7,descent:m.actualBoundingBoxDescent??size*.2};};
  const item=(text:string,x:number,y:number,size:number,maxW=box.w,maxH=box.h)=>{
    let m=measured(text,size);size*=Math.min(1,maxW/Math.max(1,m.left+m.right),maxH/Math.max(1,m.ascent+m.descent));m=measured(text,size);
    // Baseline is middle; use actual glyph extents to center, not the font em box.
    y+=(m.ascent-m.descent)/2;x=Math.max(box.x+m.left,Math.min(box.x+box.w-m.right,x));
    y=Math.max(box.y+m.ascent,Math.min(box.y+box.h-m.descent,y));
    items.push({text,x,y,size,font:ctx.font,box:{x:x-m.left,y:y-m.ascent,w:m.left+m.right,h:m.ascent+m.descent}});
  };
  if(l.fullScreen){const grow=l.repeat===0?.84:l.repeat===1?.95:1;item(words[l.word]!.w,w/2,box.y+box.h/2,h*(.95+.14*Math.min(3,l.repeat))*l.scale,box.w*grow,box.h*grow);}
  else if(l.role==='build'){
    // Entire line remains legible; no dim future-word states. Tighten the tier spacing towards the bar exit.
    const list=words.length<=8?words.map(w=>w.w):[line.text],step=box.h/list.length;
    for(let i=0;i<list.length;i++)item(list[i]!,w/2+(i%2?1:-1)*w*.035*(1-l.progress),box.y+step*(i+.5),Math.min(h*.084*l.scale,step*.78),box.w,step*.76);
  }else if(l.role==='break'){item(words[l.word]!.w,w/2,box.y+box.h*.7,h*.072*l.scale);}
  else{
    const size=h*.055*l.scale,gap=measured(' ',size).width,rows:{text:string;width:number}[][]=[[]];let used=0;
    for(const word of words){const width=measured(word.w,size).width;if(used+width>box.w*.96&&rows.at(-1)!.length){rows.push([]);used=0;}rows.at(-1)!.push({text:word.w,width});used+=width+gap;}
    const factor=Math.min(1,box.h/(rows.length*size*1.35)),step=size*1.35*factor;
    const center=l.band?box.y+box.h/2:h*.78;
    for(let row=0;row<rows.length;row++){const data=rows[row]!,total=data.reduce((v,d)=>v+d.width,0)+gap*(data.length-1);let x=(w-total*factor)/2;
      for(const d of data){item(d.text,x+d.width*factor/2,center+(row-(rows.length-1)/2)*step,size*factor,box.w,step);x+=(d.width+gap)*factor;}}
  }
  return items;
}
/** White read-state ink on constant dark support. Music color belongs only to accents.
 * Diagnostic passes use the exact same placement and support as the final composite. */
export function drawLyricOverlay(ctx:CanvasRenderingContext2D,score:LyricScore,l:LyricLayout|null,w:number,h:number,pass:LyricDrawPass='full'):readonly LyricWordDraw[]{
  if(!l||w<=0||h<=0)return [];
  ctx.save();ctx.textAlign='center';ctx.textBaseline='middle';ctx.lineJoin='round';
  const words=lyricWordDraws(ctx,score,l,w,h),pad=h*.012;
  if(pass!=='mask'){
    // A 94% neutral scrim guarantees a dark worst-case support even over full white.
    // Feather OUTSIDE the read bounds; never tint or wash the complete frame on repeats.
    const x=Math.min(...words.map(v=>v.box.x))-pad,y=Math.min(...words.map(v=>v.box.y))-pad;
    const right=Math.max(...words.map(v=>v.box.x+v.box.w))+pad,bottom=Math.max(...words.map(v=>v.box.y+v.box.h))+pad;
    ctx.globalAlpha=l.opacity;ctx.fillStyle='rgba(3,5,10,.94)';ctx.fillRect(x,y,right-x,bottom-y);
    const feather=h*.028,g=ctx.createLinearGradient(0,y-feather,0,bottom+feather);
    g.addColorStop(0,'rgba(3,5,10,0)');g.addColorStop(feather/(bottom-y+feather*2),'rgba(3,5,10,.94)');
    g.addColorStop(1-feather/(bottom-y+feather*2),'rgba(3,5,10,.94)');g.addColorStop(1,'rgba(3,5,10,0)');
    ctx.fillStyle=g;ctx.fillRect(x,y-feather,right-x,feather);ctx.fillRect(x,bottom,right-x,feather);
  }
  for(const item of words){
    ctx.font=item.font;ctx.letterSpacing=l.role==='build'?`${-item.size*.018*l.progress}px`:'0px';
    // Decorative echo is behind the constant outline; read ink is never partially transparent during a hold.
    if(pass!=='mask'){
      const shake=l.jitter*h/1080,dx=Math.sin(l.time*23+l.seed)*shake;
      ctx.shadowColor='transparent';ctx.shadowBlur=0;ctx.lineWidth=h*.010;ctx.strokeStyle=l.color;
      for(let n=l.trail;n>0;n--){ctx.globalAlpha=.17*l.opacity/n;ctx.strokeText(item.text,item.x-dx*n-h*.004*n,item.y-h*.003*n);}
      ctx.globalAlpha=l.opacity;ctx.lineWidth=h*.010;ctx.strokeStyle=LYRIC_SUPPORT;ctx.strokeText(item.text,item.x,item.y);
    }
    if(pass!=='support'){ctx.globalAlpha=pass==='mask'?1:l.opacity;ctx.fillStyle=pass==='mask'?'#fff':LYRIC_INK;ctx.fillText(item.text,item.x,item.y);}
  }
  ctx.restore();return words;
}
