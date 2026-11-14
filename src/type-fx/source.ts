import { createCanvas } from '../show/canvas.ts';
import { fontFamily, fontFor, loadFont, variationFor } from '../show/font-library.ts';
import { TYPE_FILL, TYPE_BACK, TITLE_SAFE } from './safety.ts';
export type TypeLayout='wall'|'line'|'stack'|'grid'|'path';
export interface TypeFields { title?:string|null;artist?:string|null;album?:string|null;year?:number|string|null;bpm?:number|string|null;key?:string|null;trackNumber?:number|string|null }
export function fieldText(fields:TypeFields,field:keyof TypeFields):string {return String(fields[field]??'').trim().slice(0,200);}
export function preparedFont(id:string,drive=.5):Promise<void>{return loadFont(id,0,drive);}
const shapedRuns=new WeakMap<object,TextRun>();
export const textRunForCanvas=(canvas:object)=>shapedRuns.get(canvas);
/** A layout ready to paint (TextSource.prepare). */
export interface TypeLayoutPlan {run:TextRun;layout:TypeLayout;cell:readonly [number,number];fontId:string}
/** `width`, `height` and `cuts` are layout units; `canvas` holds `scale` pixels per unit (1 when absent). */
export interface TextRun {text:string;font:string;size:number;width:number;height:number;canvas:HTMLCanvasElement;cuts:readonly number[];scale?:number}
/** Seamless cells must contain the complete shaped run and a gutter; rounding up overlaps glyphs. */
export function wallMetrics(width:number,height:number,w=1920,h=1080){
 const cols=Math.max(1,Math.floor(w/(width+64))),rows=Math.max(2,Math.round(h/(height*1.35)/2)*2);
 return {cols,rows,cw:w/cols,ch:h/rows};
}
/** A shaped string is rasterized once. Glyph animation moves crops of that SAME run, preserving kerning/ligatures. */
export class TextSource {
 private cache=new Map<string,TextRun>();
 /** Canvas pixels per layout unit for runs shaped from now on. A caller that draws its layout enlarged or reduced sets this to
  *  that factor, so glyphs are rasterised once at the size they are shown. 1 keeps the layout-size raster. */
 raster=1;
 /** Whether runs shaped from now on carry the dark outline that keeps text readable over a moving picture. A card on its own solid panel turns it off. */
 outline=true;
 run(text:string,id:string,size:number,maxWidth=1536,drive=.5):TextRun {
  const s=this.raster,family=fontFamily(id,0,drive),key=JSON.stringify([text,family,size,maxWidth,...s===1?[]:[s],...this.outline?[]:['plain']]);const cached=this.cache.get(key);if(cached)return cached;
  const canvas=createCanvas(1,1),c=canvas.getContext('2d')!;c.font=`600 ${size}px "${family}"`;c.fontKerning='normal';
  const width=c.measureText(text).width;size=Math.min(size,size*maxWidth/Math.max(1,width));
  c.font=`600 ${size}px "${family}"`;const measured=c.measureText(text),pad=Math.ceil(size*.2),w=Math.ceil(measured.width+pad*2),h=Math.ceil(size*1.5);
  canvas.width=Math.max(1,Math.ceil(w*s));canvas.height=Math.max(1,Math.ceil(h*s));if(s!==1)c.scale(s,s);c.font=`600 ${size}px "${family}"`;c.fontKerning='normal';c.textBaseline='alphabetic';c.fillStyle=TYPE_FILL;c.strokeStyle=TYPE_BACK;c.lineJoin='round';c.lineWidth=Math.max(4,size*.07);if(this.outline)c.strokeText(text,pad,size*1.05);c.fillText(text,pad,size*1.05);
  const units=Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text),u=>u.segment);let prefix='';const cuts=[0];
  for(const unit of units){prefix+=unit;cuts.push(Math.min(w,pad+c.measureText(prefix).width));}cuts[cuts.length-1]=w;
  const run:TextRun=s===1?{text,font:family,size,width:w,height:h,canvas,cuts}:{text,font:family,size,width:w,height:h,canvas,cuts,scale:s};shapedRuns.set(canvas,run);this.cache.set(key,run);if(this.cache.size>128)this.cache.delete(this.cache.keys().next().value!);return run;
 }
 draw(c:CanvasRenderingContext2D,run:TextRun,x:number,y:number,glyphOffset?:(index:number)=>readonly [number,number]):void {
  const s=run.scale??1;
  if(!glyphOffset){if(s===1)c.drawImage(run.canvas,x,y);else c.drawImage(run.canvas,0,0,run.canvas.width,run.canvas.height,x,y,run.width,run.height);return;}
  for(let i=0;i<run.cuts.length-1;i++){const a=run.cuts[i]!,width=run.cuts[i+1]!-a;if(width<=0)continue;const [dx,dy]=glyphOffset(i);c.drawImage(run.canvas,a*s,0,width*s,run.height*s,x+a+dx,y+dy,width,run.height);}
 }
 /** What layout() draws, without drawing: the shaped run, the layout and its cell. The drawing is a pure function of (run, layout):
  *  two calls that return the same run object with the same layout draw the same pixels (a plate may keep its last upload). */
 prepare(fields:TypeFields,layout:TypeLayout,mood:string,seed:number,beat:number,energy:number,fontOverride?:string):TypeLayoutPlan {
  const w=1920,h=1080,text=fieldText(fields,Math.floor(beat/16)%2?'artist':'title')||'RHYTHM SIGNAL',id=fontOverride??fontFor(mood,seed),axes=variationFor(id,beat,energy);
  void axes;const run=this.run(text.toUpperCase(),id,layout==='line'?160:80,layout==='grid'?w*.34:layout==='line'?w*.72:w*.6,energy);
  if(layout==='wall'){const {cw,ch}=wallMetrics(run.width,run.height,w,h);return {run,layout,cell:[cw/w,ch/h],fontId:id};}
  return {run,layout,cell:[run.width/w,run.height/h],fontId:id};
 }
 /** Draws a prepared layout into a Layer2D context. Wall cells divide the surface exactly and use even brick rows (Pulse). */
 paint(c:CanvasRenderingContext2D,plan:TypeLayoutPlan):void {
  const w=1920,h=1080,{run,layout}=plan;
  if(layout==='wall'){
   const {cols,rows,cw,ch}=wallMetrics(run.width,run.height,w,h);
   for(let r=-1;r<=rows;r++)for(let col=-1;col<=cols;col++)this.draw(c,run,col*cw+(cw-run.width)*.5-(r%2)*cw*.5,r*ch+(ch-run.height)*.5);
   return;
  }
  const left=w*TITLE_SAFE.x,top=h*TITLE_SAFE.y;
  if(layout==='line')this.draw(c,run,(w-run.width)/2,(h-run.height)/2);
  if(layout==='stack'){for(let i=0;i<3;i++)this.draw(c,run,left,top+i*(run.height+35));}
  if(layout==='grid'){for(let y=0;y<3;y++)for(let x=0;x<2;x++)this.draw(c,run,left+x*w*.4,top+y*h*.24);}
  if(layout==='path'){c.save();c.translate(w/2,h/2);for(let i=0;i<run.cuts.length-1;i++){c.save();const angle=(i/(run.cuts.length-1)-.5)*Math.PI;c.rotate(angle);const a=run.cuts[i]!,rw=run.cuts[i+1]!-a;c.drawImage(run.canvas,a,0,rw,run.height,-rw/2,-300,rw,run.height);c.restore();}c.restore();}
 }
 /** Draws reusable layouts into a Layer2D context (prepare + paint). */
 layout(c:CanvasRenderingContext2D,fields:TypeFields,layout:TypeLayout,mood:string,seed:number,beat:number,energy:number,fontOverride?:string):{cell:readonly [number,number];fontId:string} {
  const plan=this.prepare(fields,layout,mood,seed,beat,energy,fontOverride);this.paint(c,plan);return {cell:plan.cell,fontId:plan.fontId};
 }
}
