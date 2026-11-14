// @ts-nocheck -- browser diagnostics deliberately inspect the session's private state, like bench-shows-page.ts.
import { MultiViewSession } from '../src/multi-view-session.ts';
import { AvsAudioAnalyser } from '../src/avs/audio.ts';
import { sceneWorkerLocation } from '../src/scene-host.ts';
import { DEFAULT_PREFS } from '../src/mpc-display.ts';
import { FlashGate } from '../src/flash-gate.ts';
import { dynamicFixture } from './dynamic-multiview-fixture.ts';
const plates=['boot','magi','psycho','radar','harmonics','seele','battery','atfield','alert','plug','target','city','sync','berserk','impact','end'];
const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;document.body.append(canvas);
const ctx=canvas.getContext('2d',{alpha:false}), now=()=>performance.now();
const percentile=(xs,p)=>{const sorted=[...xs].sort((a,b)=>a-b);return sorted.length?+sorted[Math.min(sorted.length-1,Math.floor(sorted.length*p))].toFixed(2):null;};
const stats=xs=>({n:xs.length,p50:percentile(xs,.5),p95:percentile(xs,.95),max:xs.length?+Math.max(...xs).toFixed(2):null});
function gpu(){const c=document.createElement('canvas'),g=c.getContext('webgl2'),d=g?.getExtension('WEBGL_debug_renderer_info');return d?g.getParameter(d.UNMASKED_RENDERER_WEBGL):null;}
window.runDynamic=async({intensity='normal',tiles=9,seconds=60,capture=false,fixed=false,quality='auto',renderer='show'})=>{
  let workerCreates=0;
  const fixture=dynamicFixture(), audio=new AvsAudioAnalyser(), gate=new FlashGate('limit'), failures=[], events=[], costs=[], paneCosts=[], ages=[], intervals=[], stills=[];
  const catalog=plates.map((scene,i)=>({id:scene,name:scene,fileName:`${scene}.nerv`,sha256:(i+1).toString(16).padStart(64,'0'),autoEligible:true,kind:'nerv',scene,rating:5}));
  let position=fixed?40:0, playing=false, last=0, peak=0, frames=0, limited=0, measure=false, running=true;
  let pcm=new Float32Array(1152), latest={waveform:[new Uint8Array(576),new Uint8Array(576)],spectrum:[new Uint8Array(576),new Uint8Array(576)],beat:false,beatLevel:0};
  const session=new MultiViewSession({catalog:()=>catalog,presets:async p=>new Uint8Array(await(await fetch(`/nerv-presets/${p.fileName}`)).arrayBuffer()),bitmaps:async()=>[],
    worker:url=>{workerCreates++;return new Worker(`/${url}`,{type:'module'});},
    sceneWorker:(kind,size)=>{workerCreates++;return new Worker(renderer==='show'?sceneWorkerLocation('show',location.href,size,true):'/nerv-render.worker.js',{type:'module'});},
    view:()=>({width:1280,height:720,dpr:1}),display:()=>({...DEFAULT_PREFS,quality}),audio:()=>latest,pcm:()=>pcm,
    position:()=>position,duration:()=>64,playing:()=>playing,visible:()=>true,reducedMotion:()=>false,songMap:()=>fixture.clock,
    mode(){},announce:t=>events.push({time:position,message:t}),failed:i=>failures.push(i),failures:()=>new Set(failures),now,
    present:(surface,t)=>{if(canvas.width!==surface.width||canvas.height!==surface.height){canvas.width=surface.width;canvas.height=surface.height;gate.reset();}
      const d=gate.present(ctx,surface,t/1000,()=>ctx.drawImage(surface,0,0));if(measure){frames++;if(d.limited)limited++;}},
  });
  session.apply({...session.plan,count:tiles,layout:'grid',timing:{enabled:true,bpm:120,offsetSeconds:0,barsPerScene:128,seed:14},
    dynamic:{enabled:!fixed,intensity,maxTiles:tiles,holdLayout:false,patterns:['chase','wave','checkerboard','unison','canon','mirror','seeds']},
    panes:Array.from({length:16},()=>({auto:true,shuffle:false,bars:128,phaseBars:0,transition:'dissolve',fit:'cover'})),gutter:4});
  const measured=session.measured.bind(session);session.measured=(i,p,ms)=>{if(measure)paneCosts.push(ms);measured(i,p,ms);};
  session.enable(true);
  const audioContext=new AudioContext({sampleRate:44100}),buffer=audioContext.createBuffer(2,fixture.left.length,44100);
  buffer.copyToChannel(fixture.left,0);buffer.copyToChannel(fixture.right,1);
  const source=audioContext.createBufferSource();source.buffer=buffer;
  const destination=audioContext.createMediaStreamDestination();source.connect(destination);
  await audioContext.resume();
  let recorder=null,recorded=[],stopped=null;
  if(capture){const stream=canvas.captureStream(30);destination.stream.getAudioTracks().forEach(t=>stream.addTrack(t));
    recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp9,opus',videoBitsPerSecond:5000000});recorder.ondataavailable=e=>{if(e.data.size)recorded.push(e.data);};
    stopped=new Promise(resolve=>recorder.onstop=resolve);}
  let start=0, audioStart=0, signature='',warmStart=now(), warmPlaying=false;
  const captureTimes=[2,10,18,24,30,34,44,50,58];
  await new Promise((resolve,reject)=>{
    const tick=()=>{
      if(!running)return;
      try {
        const stamp=now();
        if(warmPlaying||measure)position=(fixed?40:0)+(audioContext.currentTime-audioStart);
        if(measure){if(last)intervals.push(stamp-last);last=stamp;}
        const end=Math.floor(position*44100),left=new Float32Array(576),right=new Float32Array(576);
        for(let i=0;i<576;i++){left[i]=fixture.left[Math.max(0,end-576+i)%fixture.left.length];right[i]=fixture.right[Math.max(0,end-576+i)%fixture.right.length];}
        latest=audio.analyse({left,right});pcm=new Float32Array(1152);pcm.set(left);pcm.set(right,576);session.feed(latest);
        const begin=now();session.frame(stamp);if(measure){costs.push(now()-begin);const age=session.frameAge;if(age!==null)ages.push(age);}
        peak=Math.max(peak,session.runtime.workerCount);
        const shot=session.shot,key=`${shot?.role}:${shot?.layout}:${session.activePlan().count}`;
        if(key!==signature){events.push({time:position,shot:shot??{count:tiles,layout:'grid'},actual:session.activePlan().count});signature=key;}
        if(!warmPlaying&&!measure&&session.runtime.currentIndex(0)!==null&&stamp-warmStart>2000&&(!fixed||session.runtime.lanes.every(l=>l.current?.bitmap))){
          playing=true;audioStart=audioContext.currentTime;source.start(0,fixed?40:0);
          if(fixed)warmPlaying=true;else{measure=true;start=stamp;recorder?.start(1000);}
        }
        // Timing starts after every measured lane has accepted playing frames, excluding paused warmup image age.
        if(warmPlaying&&!measure&&audioContext.currentTime-audioStart>=2&&session.frameAge!==null&&session.frameAge<250){measure=true;start=stamp;}
        if(!measure&&stamp-warmStart>90000)throw Error('Workers did not warm: '+JSON.stringify(failures));
        if(capture&&measure&&stills.length<captureTimes.length&&position>=captureTimes[stills.length])stills.push({time:position,shot,actual:session.activePlan().count,png:canvas.toDataURL('image/png')});
        if(measure&&stamp-start>=seconds*1000){resolve();return;}
        requestAnimationFrame(tick);
      }catch(error){reject(error);}
    };requestAnimationFrame(tick);
  }).finally(()=>{running=false;session.close();source.stop();});
  let video=null;if(recorder){recorder.stop();await stopped;video=await new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.readAsDataURL(new Blob(recorded,{type:'video/webm'}));});}
  await audioContext.close();
  return {workerCreates,createsPerMinute:workerCreates*60/seconds,intensity,tiles,seconds,fixed,quality,renderer,gpu:gpu(),frameMs:stats(costs),paneMs:stats(paneCosts),frameAgeMs:stats(ages),rafMs:stats(intervals),over25ms:intervals.filter(x=>x>25).length,
    frames,presentFps:+(frames/seconds).toFixed(2),peakWorkers:peak,flashLimited:limited,failures,events,stills,video};
};
window.dynamicReady=true;
