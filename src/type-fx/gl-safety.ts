import * as THREE from 'three';
import { FSPass, makeRT } from '../show/gl.ts';
import { FlashLimiter,createFrameStats,computeFrameStatsRgba } from '../flash-limiter.ts';
/** Encoded-space limiter: use the same transfer function as the Canvas/host flash model. */
export class TypeGLGuard {
 private limiter=new FlashLimiter('strict');private stats=createFrameStats();private bytes=new Uint8Array(256*144*4);private valid=false;private last=-Infinity;
 private sample=makeRT(256,144,{pxScale:1,type:THREE.UnsignedByteType,depthBuffer:false});private previous=makeRT();
 private encode=new FSPass(`uniform sampler2D tex;vec3 enc(vec3 x){return mix(12.92*x,1.055*pow(max(x,vec3(0.)),vec3(1./2.4))-.055,step(vec3(.0031308),x));}void main(){fragColor=vec4(clamp(enc(texture(tex,vUv).rgb),0.,1.),1.);}`,{tex:{value:null}});
 private mix=new FSPass(`uniform sampler2D tex,prev;uniform float blend;vec3 enc(vec3 x){return mix(12.92*x,1.055*pow(max(x,vec3(0.)),vec3(1./2.4))-.055,step(vec3(.0031308),x));}vec3 dec(vec3 x){return mix(x/12.92,pow((x+.055)/1.055,vec3(2.4)),step(vec3(.04045),x));}void main(){vec3 b=clamp(enc(texture(tex,vUv).rgb),0.,1.);if(blend>=1.){fragColor=vec4(dec(b),1.);return;}vec3 a=clamp(enc(texture(prev,vUv).rgb),0.,1.);fragColor=vec4(dec(mix(a,b,blend)),1.);}`,{tex:{value:null},prev:{value:this.previous.texture},blend:{value:1}});
 private copy=new FSPass(`uniform sampler2D tex;void main(){fragColor=texture(tex,vUv);}`,{tex:{value:null}});
 reset():void{this.valid=false;this.last=-Infinity;this.limiter.reset();}
 render(r:THREE.WebGLRenderer,input:THREE.Texture,out:THREE.WebGLRenderTarget,time:number):void {
  if(time===this.last&&this.valid){this.copy.u.tex!.value=this.previous.texture;this.copy.render(r,out);return;}
  if(time<this.last||time-this.last>.25)this.reset();this.last=time;
  this.encode.u.tex!.value=input;this.encode.render(r,this.sample);r.readRenderTargetPixels(this.sample,0,0,256,144,this.bytes);computeFrameStatsRgba(this.bytes,256,144,this.stats);
  const decision=this.limiter.decide(this.stats,time);this.mix.u.tex!.value=input;this.mix.u.blend!.value=this.valid?decision.blend:1;this.mix.render(r,out);
  this.encode.u.tex!.value=out.texture;this.encode.render(r,this.sample);r.readRenderTargetPixels(this.sample,0,0,256,144,this.bytes);computeFrameStatsRgba(this.bytes,256,144,this.stats);this.limiter.commit(this.stats,time);
  this.copy.u.tex!.value=out.texture;this.copy.render(r,this.previous);this.valid=true;
 }
 dispose():void{this.sample.dispose();this.previous.dispose();this.encode.mat.dispose();this.mix.mat.dispose();this.copy.mat.dispose();}
}
