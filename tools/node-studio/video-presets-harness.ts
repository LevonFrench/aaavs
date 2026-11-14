// Evidence adapter only. The existing engine, shaders and final FlashGate stay unchanged.
// This harness supplies labelled procedural inputs through the engine's pre-stack hook.
import { parseGraph, serialiseGraph, type Graph } from '../../src/graph/schema.ts';
import { compileGraph, type CompileResult } from '../../src/graph/compile.ts';
import { applyDriven, drivenLayers, drivenPost, evaluateDrive } from '../../src/graph/drive.ts';
import type { AudioSnapshot, LayerSpec } from '../../src/contracts.ts';
import type { SignalContext } from '../../src/graph/signals.ts';
import type { StudioEngine } from '../../src/studio-engine.ts';
import { WAVE_N, SPEC_N, SPECTROGRAM_ROWS } from '../../src/audio.ts';

type Native = Extract<CompileResult, {ok:true;lane:'native'}>;
const wave=new Float32Array(WAVE_N*2),spectrum=new Float32Array(SPEC_N*2),bandPan=new Float32Array(SPEC_N),peaks=new Float32Array(SPEC_N);
const spectrogram=new Float32Array(SPEC_N*SPECTROGRAM_ROWS),perceptualBands=new Float32Array(12),perceptualFlux=new Float32Array(12);
const frac=(v:number)=>v-Math.floor(v),clamp=(v:number)=>Math.max(0,Math.min(1,v));
function fixtureAudio(t:number,bpm:number):AudioSnapshot {
  const b=t*bpm/60,p=frac(b),kick=Math.exp(-p*10),hat=Math.exp(-frac(b+.5)*25),snare=Math.floor(b)%2?Math.exp(-p*17):0;
  const section=.58+.20*Math.sin(t*.21),low=clamp(.25+.65*kick),mid=clamp(.35+.18*Math.sin(t*.83)),high=clamp(.12+.62*hat+.18*snare);
  for(let i=0;i<WAVE_N;i++) {const u=t+i/48000;wave[i*2]=.48*kick*Math.sin(u*2*Math.PI*55)+.22*Math.sin(u*2*Math.PI*220)+.1*hat*Math.sin(i*2.73+t*41);wave[i*2+1]=.43*kick*Math.sin(u*2*Math.PI*55)+.20*Math.sin(u*2*Math.PI*223)+.1*hat*Math.sin(i*2.77+t*41);}
  for(let i=0;i<SPEC_N;i++){const f=i/SPEC_N,v=clamp(.74*Math.exp(-f*6)*(.5+.5*kick)+.18*high*f+.13*Math.exp(-Math.abs(f-.12)*32));spectrum[i*2]=v;spectrum[i*2+1]=v*.93;bandPan[i]=Math.sin(i*.07+t*.2)*.22;peaks[i]=v;}
  for(let y=0;y<SPECTROGRAM_ROWS;y++)spectrogram.set(peaks,y*SPEC_N);
  for(let i=0;i<12;i++){perceptualBands[i]=spectrum[Math.floor(i/12*SPEC_N)*2]!;perceptualFlux[i]=clamp(kick*(1-i/14)+hat*i/20);}
  return {time:t,level:section,beat:kick,bands:{sub:low*.9,low,mid,high,air:high*.48},pan:Math.sin(t*.37)*.32,width:.45+.2*Math.sin(t*.21),crest:2.1,centroid:.22+.18*high,flatness:.18+.25*hat,perceptualBands,perceptualFlux,waveform:wave,spectrum,bandPan,spectrogram,spectrogramRow:0,peaks};
}
function fixtureContext(t:number,bpm:number,base:Partial<SignalContext>={}):SignalContext {
  const beats=t*bpm/60;
  const onset=(beat:number,strength:number,klass:'kick'|'snare'|'hat')=>({time:beat*60/bpm,strength,klass});
  const liveOnsets=[onset(Math.floor(beats),1,'kick'),onset(Math.floor((beats-1)/2)*2+1,.86,'snare'),onset(Math.floor(beats-.5)+.5,.65,'hat')].filter(o=>o.time>=0).sort((a,b)=>a.time-b.time);
  // There is no authored song map in this visual fixture. Auto signals use their production provisional fallback.
  return {...base,t,beats,bpm,frame:Math.floor(t*60),audio:fixtureAudio(t,bpm),songMap:null,controls:new Map<string,number>(),liveOnsets,locked:true,confidence:1};
}
const api={ready:true,editorMode:false,graph:null as Graph|null,compiled:null as Native|null,bpm:128,ticks:0,last:null as {t:number;[key:string]:unknown}|null,history:[] as unknown[],recording:null as MediaRecorder|null,recordChunks:[] as Blob[],
  async install(input:Graph|string,bpm=128,editor:boolean|'loaded'=false){
    const graph=typeof input==='string'?parseGraph(input):parseGraph(JSON.stringify(input)),result=compileGraph(graph);
    if(!result.ok)throw new Error(JSON.stringify(result.errors));if(result.lane!=='native')throw new Error('Video bank entries must compile to the native lane');
    const engine:StudioEngine=window.__aaavsEngine!;engine.flash.set('limit');engine.setDriveHook(null);
    if(editor===true&&window.__aaavsStudio)await window.__aaavsStudio.loadGraph(graph);else if(editor!=='loaded')await engine.loadCompiled(result);
    this.editorMode=Boolean(editor);
    this.graph=graph;this.compiled=result;this.bpm=bpm;this.ticks=0;this.history=[];
    engine.setDriveHook((ctx,live)=>this.frame(ctx,live));
    return {name:graph.name,nodes:graph.nodes.length,links:graph.links.length,targets:result.drive.targets,passes:result.plan.passCount,warnings:result.warnings,live:result.drive.live};
  },
  frame(ctx:SignalContext,live:ReadonlyMap<string,LayerSpec>){
    const latest=this.editorMode?window.__aaavsStudio?.model.lastGood:null;const result=latest?.lane==='native'?latest:this.compiled!;const fixture=fixtureContext(ctx.t,this.bpm,ctx),audio=fixture.audio!;
    // ctx.audio is the same snapshot object main.ts subsequently uploads to the native renderer.
    // Test input replacement is confined to this harness hook; product code is untouched.
    if(ctx.audio)Object.assign(ctx.audio,audio);
    const driven=evaluateDrive(result.drive,fixture),layers=drivenLayers(result.preset,result.drive.targets,driven),post=drivenPost(result.drive.targets,driven);applyDriven(live,result.preset,layers);
    Object.assign(window.__aaavs.post,result.post,post);
    const writes=result.drive.targets.map((target,i)=>({target,value:driven.values[i],expectedApplied:target.kind==='post'?post[target.key as keyof typeof post]:target.kind==='param'?layers.get(target.layerId)?.params[target.key]:layers.get(target.layerId)?.opacity,applied:target.kind==='post'?window.__aaavs.post[target.key]:target.kind==='param'?live.get(target.layerId)?.params[target.key]:live.get(target.layerId)?.opacity}));
    this.last={t:ctx.t,bpm:this.bpm,hostBpm:ctx.bpm,beats:fixture.beats,hostBeats:ctx.beats,values:driven.values,outputs:Object.fromEntries(driven.outputs),writes};this.ticks++;
    if(this.history.length<1000)this.history.push(this.last);
  },
  async proveGpuWaveform(){
    if(!this.last)throw new Error('No fixture frame to verify');
    const device=window.__aaavs.gpu.device,audio=window.__aaavs.audioGpu,size=WAVE_N*2*4;
    const output=device.createBuffer({label:'capture waveform proof',size,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
    const readback=device.createBuffer({label:'capture waveform readback',size,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
    try {
      const layout=device.createBindGroupLayout({entries:[{binding:0,visibility:GPUShaderStage.COMPUTE,buffer:{type:'storage'}}]});
      const module=device.createShaderModule({code:`@group(0) @binding(0) var<storage,read_write> proof:array<f32>; @group(1) @binding(1) var<storage,read> audioWave:array<f32>; @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){if(id.x<${WAVE_N*2}u){proof[id.x]=audioWave[id.x];}}`});
      const pipeline=await device.createComputePipelineAsync({layout:device.createPipelineLayout({bindGroupLayouts:[layout,audio.layout]}),compute:{module,entryPoint:'main'}});
      const group=device.createBindGroup({layout,entries:[{binding:0,resource:{buffer:output}}]});
      const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.setBindGroup(1,audio.bindGroup);pass.dispatchWorkgroups(Math.ceil(WAVE_N*2/64));pass.end();encoder.copyBufferToBuffer(output,0,readback,0,size);device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);const values=new Float32Array(readback.getMappedRange()).slice();readback.unmap();
      const expected=fixtureAudio(this.last.t,this.bpm).waveform;let sum=0,monoSum=0,peak=0,nonzero=0;for(let i=0;i<values.length;i++){const v=values[i]!;sum+=v*v;peak=Math.max(peak,Math.abs(v));if(v!==0)nonzero++;if(i%2===0){const mono=(v+values[i+1]!)*.5;monoSum+=mono*mono;}}
      return {time:this.last.t,samples:values.length,exact:values.every((v,i)=>v===expected[i]),rms:Math.sqrt(sum/values.length),monoRms:Math.sqrt(monoSum/(values.length/2)),peak,nonzero,source:'Read-only compute readback of the renderer shared AudioGpu waveform storage binding'};
    }finally{output.destroy();readback.destroy();}
  },
  snapshotGraph(){return serialiseGraph(window.__aaavsStudio!.model.document);},
  loadedGraphMatches(input:string){const content=(graph:Graph)=>serialiseGraph({...graph,view:undefined});return content(parseGraph(input))===content(window.__aaavsStudio!.model.document);},
  summary(){const engine:StudioEngine=window.__aaavsEngine!;return {name:this.graph?.name,ticks:this.ticks,last:this.last,readout:engine.readout(),flashMode:engine.flash.mode,flash:window.__aaavs.flash.latest,targets:this.compiled?.drive.targets.length};},
  direct(t:number){return evaluateDrive(this.compiled!.drive,fixtureContext(t,this.bpm)).values;},
  startRecording(fps=30){const canvas=document.getElementById('native-stage') as HTMLCanvasElement;if(!canvas)throw new Error('Protected canvas unavailable');const stream=canvas.captureStream(fps);const types=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'];const mimeType=types.find(t=>MediaRecorder.isTypeSupported(t));if(!mimeType)throw new Error('WebM capture unavailable');this.recordChunks=[];const recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:8000000});recorder.ondataavailable=e=>{if(e.data.size)this.recordChunks.push(e.data);};this.recording=recorder;recorder.start(500);return {mimeType,frameRate:fps,source:'native-stage after FlashGate',audio:false,mediaTimeStart:this.last?.t??null,ticksStart:this.ticks};},
  async stopRecording(){const recorder=this.recording;if(!recorder)throw new Error('No active recording');await new Promise<void>(resolve=>{recorder.onstop=()=>resolve();recorder.stop();});recorder.stream.getTracks().forEach(t=>t.stop());const blob=new Blob(this.recordChunks,{type:recorder.mimeType});this.recording=null;return {mimeType:blob.type,bytes:blob.size,base64:await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]!);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);})};}
};
Object.assign(window,{__videoPresetHarness:api});
declare global {interface Window {__aaavsStudio?:{loadGraph(graph:Graph):Promise<unknown>;model:{document:Graph;lastGood:Extract<CompileResult,{ok:true}>|null}};__aaavs:{post:Record<string,number>;flash:{latest:unknown};gpu:{device:GPUDevice};audioGpu:{layout:GPUBindGroupLayout;bindGroup:GPUBindGroup}};__videoPresetHarness:typeof api;}}
