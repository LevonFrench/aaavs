import {FlashLimiter,createFrameStats,computeFrameStatsRgba} from '../flash-limiter.ts';
import {createCanvas} from '../show/canvas.ts';
export const TYPE_FILL='#fafafa',TYPE_BACK='#101419';
export const TITLE_SAFE={x:.1,y:.1,w:.8,h:.8} as const;
const channel=(v:number)=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4;
export function luminance(rgb:readonly number[]):number{return .2126*channel(rgb[0]!/255)+.7152*channel(rgb[1]!/255)+.0722*channel(rgb[2]!/255);}
export function contrast(a:readonly number[],b:readonly number[]):number{const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
/** Enforced strict composite limiter. Only a 256×144 probe crosses to CPU; retained full frames stay Canvas/GPU copies. */
export class TypeFlashGuard {
 private limiter=new FlashLimiter('strict');private stats=createFrameStats();private last=-Infinity;private valid=false;
 private probe=createCanvas(256,144);private previous=createCanvas(1,1);private current=createCanvas(1,1);
 reset():void{this.limiter.reset();this.last=-Infinity;this.valid=false;}
 apply(ctx:CanvasRenderingContext2D,time:number):void {
  const {width:w,height:h}=ctx.canvas;if(w<1||h<1)return;
  if(time<=this.last||time-this.last>.25)this.reset();this.last=time;
  if(this.current.width!==w||this.current.height!==h){this.current.width=this.previous.width=w;this.current.height=this.previous.height=h;this.valid=false;this.limiter.reset();}
  const current=this.current.getContext('2d')!,previous=this.previous.getContext('2d')!,probe=this.probe.getContext('2d',{willReadFrequently:true})!;
  current.drawImage(ctx.canvas,0,0);probe.drawImage(this.current,0,0,256,144);computeFrameStatsRgba(probe.getImageData(0,0,256,144).data,256,144,this.stats);
  const d=this.limiter.decide(this.stats,time);
  if(this.valid&&d.blend<1){ctx.save();const native=Object.getPrototypeOf(ctx)?.setTransform;if(typeof native==='function')native.call(ctx,1,0,0,1,0,0);else ctx.setTransform(1,0,0,1,0,0);ctx.globalAlpha=1;ctx.drawImage(this.previous,0,0);ctx.globalAlpha=d.blend;ctx.drawImage(this.current,0,0);ctx.restore();probe.drawImage(ctx.canvas,0,0,256,144);computeFrameStatsRgba(probe.getImageData(0,0,256,144).data,256,144,this.stats);}
  this.limiter.commit(this.stats,time);previous.drawImage(ctx.canvas,0,0);this.valid=true;
 }
}
