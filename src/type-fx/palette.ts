import {createCanvas} from '../show/canvas.ts';
export interface CardTheme {background:string;panel:string;side:string;accent:string;second:string}
export interface ScreenPalette {hue:number;saturation:number;coverage:number}
/** Coarse display pixels only, sampled before the card is drawn. Ignore black/white/HUD text. */
export function paletteFromPixels(bytes:Uint8ClampedArray|Uint8Array):ScreenPalette|null {
 const bins=Array.from({length:24},()=>({weight:0,sat:0,x:0,y:0,count:0}));let total=0;
 for(let i=0;i<bytes.length;i+=4){const r=bytes[i]!/255,g=bytes[i+1]!/255,b=bytes[i+2]!/255,max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;
  if(bytes[i+3]!<128||max<.12||d<.09)continue;const s=d/max;let h=max===r?((g-b)/d+6)%6:max===g?(b-r)/d+2:(r-g)/d+4;h*=60;
  const weight=d*Math.sqrt(max),bin=bins[Math.floor(h/15)%24]!;bin.weight+=weight;bin.sat+=s*weight;bin.x+=Math.cos(h*Math.PI/180)*weight;bin.y+=Math.sin(h*Math.PI/180)*weight;bin.count++;total++;
 }
 const best=bins.reduce((a,b)=>a.weight>b.weight?a:b);if(!best.weight||total<8)return null;
 return {hue:(Math.atan2(best.y,best.x)*180/Math.PI+360)%360,saturation:best.sat/best.weight,coverage:total/(bytes.length/4)};
}
let probe:HTMLCanvasElement|null=null;
export function sampleScreenPalette(c:CanvasRenderingContext2D):ScreenPalette|null {
 try{probe??=createCanvas(48,27);const p=probe.getContext('2d',{willReadFrequently:true})!;p.clearRect(0,0,48,27);p.drawImage(c.canvas,0,0,48,27);return paletteFromPixels(p.getImageData(0,0,48,27).data);}catch{return null;}
}
/** Each design keeps its material/backers. Live source hues inform its accent pair. */
export function screenTheme(theme:CardTheme,sample:ScreenPalette|null):CardTheme {
 if(!sample)return theme;const s=Math.round(Math.max(55,Math.min(90,sample.saturation*100))),h=Math.round(sample.hue);
 return {...theme,accent:`hsl(${h} ${s}% 70%)`,second:`hsl(${(h+150)%360} ${Math.max(55,s-10)}% 72%)`};
}
