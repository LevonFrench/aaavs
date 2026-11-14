import { parseAvsPreset, AvsCompatibilityRuntime, createAvsCompatibilityRegistry, type AvsAudioFrame } from '../src/avs/index.ts';
import { PackedAvsGpuFrameGraph, type PackedAvsGpuPass } from '../src/avs/gpu-frame-graph.ts';
import { compileRemasteredPreset } from '../src/avs/remastered-runtime.ts';
import { registerAvsBeatParticleEffects } from '../src/avs/effects/beat-particle.ts';
import { makeAudio } from './bench-shows-page.ts';
import { loadBundledAvsBitmapResolver } from '../src/avs/bundled-bitmaps.ts';
import { createAvsBitmapResolver } from '../src/avs/effects/bitmap-assets.ts';
import { loadPresetBitmaps } from '../src/mpc-bitmap-dependencies.ts';

const random = () => { let seed=0x12345678;return(max:number)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%Math.max(1,max);}; };
function audio(frame:number):AvsAudioFrame {
  const wave=new Uint8Array(576),spectrum=new Uint8Array(576);
  for(let i=0;i<576;i++){wave[i]=Math.trunc(Math.sin(i*.079+frame*.11)*110)&255;spectrum[i]=Math.trunc((.5+.5*Math.sin(i*.04+frame*.09))*180);}
  return{waveform:[wave,wave],spectrum:[spectrum,spectrum],beat:frame%30===0,beatLevel:frame%30===0?1:0};
}
function png(pixels:Uint32Array,width:number,height:number):string {
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d')!,data=ctx.createImageData(width,height);
  for(let i=0;i<pixels.length;i++){const p=pixels[i]!;data.data.set([(p>>>16)&255,(p>>>8)&255,p&255,255],i*4);}
  ctx.putImageData(data,0,0);return canvas.toDataURL('image/png');
}
async function run({url,width=320,height=180,frames=120,resize=false,exactDynamicMovementPaths,gridDynamicMovementPaths,exactMovementPaths,audioSource='fixture',hz=60,dropPaths,presetHash}:{presetHash?:string;dropPaths?:readonly string[];exactMovementPaths?:readonly string[];url:string;width?:number;height?:number;frames?:number;resize?:boolean;exactDynamicMovementPaths?:readonly string[];gridDynamicMovementPaths?:readonly string[];audioSource?:'fixture'|'benchmark';hz?:number}) {
  const initialWidth=width,initialHeight=height,resizeEvents: {frame:number;width:number;height:number}[]=[];
  // Diagnostic only: remove components (by original path) from BOTH renders to find which one a difference comes from.
  const parsed=parseAvsPreset(await(await fetch(url)).arrayBuffer());
  const keep=(nodes:typeof parsed.components):typeof parsed.components=>nodes.filter(node=>!dropPaths!.includes(node.path)).map(node=>node.children.length?{...node,children:keep(node.children)}:node);
  const preset=dropPaths?.length?{...parsed,components:keep(parsed.components)}:parsed;
  let ticks=0;
  const benchmarkAudio=audioSource==='benchmark'?makeAudio(128):null;
  // Texer images, resolved as the application's worker resolves them: the preset's package first, then the bundled set.
  const bundled=await loadBundledAvsBitmapResolver(),packaged=presetHash?await loadPresetBitmaps(presetHash):[];
  const local=packaged.length?createAvsBitmapResolver(new Map(packaged.map(asset=>[asset.name,new Uint8Array(asset.bytes)]))):null;
  const bitmapResolver=local?(name:string)=>local(name)??bundled(name):bundled;
  const registry=registerAvsBeatParticleEffects(createAvsCompatibilityRegistry({randomInt:random()},{bitmapResolver}),{now:()=>ticks});
  const cpu=new AvsCompatibilityRuntime(preset,width,height,registry);cpu.render(undefined,true);
  const canvas=new OffscreenCanvas(width,height),errors:string[]=[];
  const graph=await PackedAvsGpuFrameGraph.create({canvas,width,height,lane:'120',onUncapturedError:e=>errors.push(e),onDeviceLost:e=>errors.push(e)});
  if(!graph)throw Error('No WebGPU');
  let resident=compileRemasteredPreset(graph,preset,width,height,{randomInt:random(),now:()=>ticks,exactDynamicMovementPaths,gridDynamicMovementPaths,exactMovementPaths,bitmapResolver});
  let read:GPUBuffer|undefined;
  const makeCapture=()=>graph.compileExternalPass(device=>{
    read=device.createBuffer({size:width*height*4,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    return{capability:{id:'test-capture',backend:'webgpu',lane:'exact',byteExact:true,reason:'test-only readback'},encode(c){
      c.encoder.copyBufferToBuffer(c.source,0,c.target,0,width*height*4);
      c.encoder.copyBufferToBuffer(c.source,0,read!,0,width*height*4);
    }} as PackedAvsGpuPass;
  });
  let capture=makeCapture();
  const captures=[],metrics=[];
  let worstCapture: { frame:number; source:string; candidate:string } | null = null;
  let worstMean = -1;
  try{
    for(let f=0;f<frames;f++){
      if(resize&&(f===40||f===80)){
        const state=resident.detachStateForResize();resident.destroy();read?.destroy();
        width=f===40?243:initialWidth;height=f===40?137:initialHeight;
        cpu.resize(width,height);graph.resize(width,height,'120');
        resident=compileRemasteredPreset(graph,preset,width,height,{state});capture=makeCapture();
        resizeEvents.push({frame:f+1,width,height});
      }
      ticks=f*1000/hz;
      const a=benchmarkAudio?benchmarkAudio.at(0.37+16*240/128+0.2+f/hz).frame:audio(f);const expected=cpu.render(a).framebuffer.pixels;
      resident.update(a);graph.executeAndPresent([resident,capture]);
      await read!.mapAsync(GPUMapMode.READ);
      const actual=new Uint32Array(read!.getMappedRange()).slice();read!.unmap();
      let sum=0,max=0,different=0,sourceLit=0,candidateLit=0;
      for(let i=0;i<actual.length;i++){if((expected[i]!&0xffffff)!==0)sourceLit++;if((actual[i]!&0xffffff)!==0)candidateLit++;}
      for(let i=0;i<actual.length;i++){if(actual[i]!==expected[i])different++;for(const shift of[0,8,16]){const d=Math.abs(((actual[i]!>>>shift)&255)-((expected[i]!>>>shift)&255));sum+=d;max=Math.max(max,d);}}
      metrics.push({frame:f+1,width,height,meanAbsoluteChannelError:sum/(actual.length*3),maxChannelError:max,differentPixelFraction:different/actual.length,sourceLitFraction:sourceLit/actual.length,candidateLitFraction:candidateLit/actual.length});
      if(sum/(actual.length*3)>worstMean){worstMean=sum/(actual.length*3);worstCapture={frame:f+1,source:png(expected,width,height),candidate:png(actual,width,height)};}
      if([0,29,59,119,frames-1].includes(f))captures.push({frame:f+1,source:png(expected,width,height),candidate:png(actual,width,height)});
      if(errors.length)throw Error(errors.join('; '));
    }
    if(worstCapture&&!captures.some(c=>c.frame===worstCapture!.frame))captures.push(worstCapture);
    return{width,height,frames,audioSource,hz,dropPaths:dropPaths??[],resizeEvents,metrics,captures,errors,note:'Exact CPU oracle versus resident graph with selected precision paths, fixed deterministic audio and random seed; no performance inference.'};
  }finally{read?.destroy();resident.destroy();graph.destroy();}
}
(window as unknown as {remasteredCheck:typeof run}).remasteredCheck=run;
