import * as THREE from 'three';
import { FSPass, makeRT, clearRT } from '../show/gl.ts';
import type { AudioData, AudioSample } from '../show/audio.ts';
import shaders from './pulse/shaders.json';
export const TYPE_EFFECTS=['liquid','blow-away','explode','melt','shatter','ripple','glitch','vortex','filament','neon','dune','plasma','terminal','tiles','shutter','spectrum','advect','paint','network'] as const;
export type TypeEffect=typeof TYPE_EFFECTS[number];
const shaderKey=(name:string)=>name==='blow-away'?'blowaway':name==='network'?'constellation':name;
/** Pulse port: actual fullscreen GL passes; all inputs come from the shared absolute song clock. */
export class TypePasses {
 readonly passes=new Map<string,FSPass>();
 readonly fftBytes=new Uint8Array(256*4);
 readonly fft=new THREE.DataTexture(this.fftBytes,256,1,THREE.RGBAFormat);
 readonly neutral=new THREE.DataTexture(new Uint8Array(4),1,1,THREE.RGBAFormat);
 private fluid=[makeRT(192,108,{pxScale:1,depthBuffer:false}),makeRT(192,108,{pxScale:1,depthBuffer:false})];
 private particles=[makeRT(96,54,{pxScale:1,depthBuffer:false}),makeRT(96,54,{pxScale:1,depthBuffer:false})];
 private density=makeRT(96,54,{pxScale:1,depthBuffer:false});
 private nodes=[makeRT(64,2,{pxScale:1,depthBuffer:false, minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter}),makeRT(64,2,{pxScale:1,depthBuffer:false,minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter})];
 private epoch=-1;private tick=-1;
 constructor(private renderer:THREE.WebGLRenderer){this.fft.needsUpdate=this.neutral.needsUpdate=true;this.fft.minFilter=this.fft.magFilter=THREE.LinearFilter;}
 get(name:string):FSPass {
  let p=this.passes.get(name);if(p)return p;
  const vec=(x:number,y:number)=>({value:new THREE.Vector2(x,y)}),value=(v:unknown)=>({value:v});
  const u:Record<string,THREE.IUniform>={};
  for(const id of ['uSrc','uText','uHist','uSim','uPart','uDens','uPts'])u[id]=value(this.neutral);
  u.uFFT=value(this.fft);u.iResolution=vec(1920,1080);u.uCell=vec(.25,.125);u.uOrigin=vec(.23,.67);u.uMouse=vec(.23,.67);u.uMouseVel=vec(0,0);u.uTexel=vec(1/192,1/108);u.uPTexel=vec(1/96,1/54);
  for(const id of ['iTime','uProgress','uLevel','uBass','uMid','uTreble','uBeat','uPulse','uMouseDown','uCursor','uPhase','uBar','uLocked','uFxaa','uGrain','uDof','uBloom','uTone','uFluid','uScroll','uDt','uTrails','uSceneProg','uScene'])u[id]=value(0);
  p=new FSPass((shaders as Record<string,string>)[shaderKey(name)]!,u);this.passes.set(name,p);return p;
 }
 /** Compile/link and allocate on a tiny offscreen target during scene load, never on the first visible seek. */
 async prewarm(names:readonly string[]):Promise<void>{
  const warm=makeRT(8,8,{pxScale:1,depthBuffer:false}),old=this.renderer.getRenderTarget();
  try{for(const name of names){const p=this.get(name);await this.renderer.compileAsync(p.scene,p.cam);p.render(this.renderer,warm);}this.renderer.getContext().finish();}
  finally{warm.dispose();this.renderer.setRenderTarget(old);this.reset();}
 }
 inputs(p:FSPass,t:number,a:AudioSample,beat:number,cell:readonly[number,number],reduced:boolean,seed:number):void{
  const motion=reduced?0:1;
  for(const [id,v] of Object.entries({iTime:reduced?0:t,uLevel:a.rms,uBass:a.low,uMid:a.mid,uTreble:a.high,uBeat:reduced?0:a.kick,uPulse:motion,uPhase:beat%1,uBar:(beat%4)/4,uLocked:1,uFluid:motion,uScroll:beat*motion,uDt:1/60}))p.u[id]!.value=v;
  (p.u.uCell!.value as THREE.Vector2).set(...cell);(p.u.uOrigin!.value as THREE.Vector2).set(.15+(seed%67)/100,.15+((seed>>>7)%67)/100);
  p.u.uSim!.value=this.fluid[0]!.texture;p.u.uPart!.value=this.particles[0]!.texture;p.u.uDens!.value=this.density.texture;p.u.uPts!.value=this.nodes[0]!.texture;
 }
 spectrum(au:AudioData,t:number):void{for(let i=0;i<256;i++){const v=Math.round(Math.max(0,Math.min(1,au.mel(t,i/256*au.MEL)))*255);this.fftBytes.set([v,v,v,255],i*4);}this.fft.needsUpdate=true;}
 /** Fixed 60 Hz, bounded four-second epochs. Cold and sequential seeks reconstruct the same solver history. */
 simulate(localTime:number,start:number,au:AudioData,reduced:boolean,seed:number):void {
  if(reduced)return;
  const epoch=Math.floor(Math.max(0,localTime)/4),tick=Math.floor((Math.max(0,localTime)-epoch*4)*60+1e-7);
  if(epoch!==this.epoch||tick<this.tick){this.reset();this.epoch=epoch;}
  for(let i=this.tick+1;i<=tick;i++){
   const lt=i/60,t=start+epoch*4+lt,a=au.sample(t),beat=au.beatAt(t);this.spectrum(au,t);
   const fluid=this.get('fluid');this.inputs(fluid,lt,a,beat,[.25,.125],false,seed);fluid.u.uSrc!.value=this.fluid[0]!.texture;fluid.render(this.renderer,this.fluid[1]!);this.fluid.reverse();
   const dens=this.get('density');this.inputs(dens,lt,a,beat,[.25,.125],false,seed);dens.u.uSrc!.value=this.particles[0]!.texture;dens.render(this.renderer,this.density);
   const part=this.get('particles');this.inputs(part,lt,a,beat,[.25,.125],false,seed);part.u.uSrc!.value=this.particles[0]!.texture;part.render(this.renderer,this.particles[1]!);this.particles.reverse();
   const nodes=this.get('points');this.inputs(nodes,lt,a,beat,[.25,.125],false,seed);nodes.u.uSrc!.value=this.nodes[0]!.texture;nodes.render(this.renderer,this.nodes[1]!);this.nodes.reverse();
  }this.tick=tick;
 }
 reset():void {for(const rt of [...this.fluid,...this.particles,...this.nodes,this.density])clearRT(this.renderer,rt,[0,0,0],0);this.epoch=-1;this.tick=-1;}
 dispose():void{for(const p of this.passes.values())p.mat.dispose();for(const rt of [...this.fluid,...this.particles,...this.nodes,this.density])rt.dispose();this.fft.dispose();this.neutral.dispose();}
}
