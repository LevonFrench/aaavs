import type { TypePhase } from './envelope.ts';
/** Canvas adapters for the first card archetypes. Shared hosts retain crisp shaped runs; show plates use Pulse GL passes. */
export function canvasEntry(c:CanvasRenderingContext2D,effect:string,p:TypePhase,reduced:boolean):void {
 if(p.phase!=='entry'||reduced)return;
 if(effect==='tiles'||effect==='shutter'){
  c.beginPath();const rows=effect==='tiles'?4:6;
  for(let row=0;row<rows;row++){const reveal=Math.min(1,Math.max(0,p.entry*1.4-row*.075));c.rect(0,row*1080/rows,1920,(1080/rows+1)*reveal);}c.clip();
 }
 if(effect==='glitch'&&!reduced)c.translate(Math.sin(Math.floor(p.beat*4)*17)*p.distortion*34,0);
 if(effect==='ripple'&&!reduced){c.translate(960,640);c.rotate(Math.sin(p.beat*5)*p.distortion*.025);c.translate(-960,-640);}
 // Terminal masks and neon tube illumination live in the card layout, using the same envelope.
}
export function canvasExit(c:CanvasRenderingContext2D,kind:string,p:TypePhase,reduced:boolean,origin:readonly[number,number]=[960,540]):void {
 if(reduced)return;
 const exit=p.exit,travel=1;
 if(kind==='push'||kind==='slide')c.translate(-exit*2200*travel,0);
 if(kind==='crt'){c.translate(960,540);c.scale(1,Math.max(.004,1-exit));c.translate(-960,-540);}
 if(kind==='iris'){c.beginPath();c.arc(origin[0],origin[1],Math.max(1,1200*(1-exit)),0,Math.PI*2);c.clip();}
 if(kind==='shutter'||kind==='strips'){c.beginPath();const rows=kind==='strips'?4:6;for(let row=0;row<rows;row++){const shift=exit*(1+row*.15)*2200*travel*(row%2?-1:1);c.rect(shift,row*1080/rows,1920,1080/rows+1);}c.clip();}
 if(kind==='glitch'&&!reduced)c.translate(Math.sin(Math.floor(p.beat*2)*17)*exit*80,0);
}
