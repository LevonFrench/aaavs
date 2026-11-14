import assert from 'node:assert/strict';
import { AudioEngine } from '../src/audio.ts';
import { SongMapClock } from '../src/song-map/clock.ts';
import type { SongMapJSON } from '../src/song-map/types.ts';
import { SIGNAL_NODES,signalNode,signalDeterminism,signalValidation,type SignalContext,type SignalValue } from '../src/graph/signals.ts';
import { recordControlPoint,sampleControlLane,sampleStepLane,type ControlLane } from '../src/sequencer/control-lane.ts';
import { compileGraph } from '../src/graph/compile.ts';
import { presetToGraph,mixId } from '../src/graph/migrate.ts';
import { withNode,withLink } from '../src/graph/schema.ts';
import { PRESETS } from '../src/presets/index.ts';
import { evaluateDrive,drivenLayers,applyDriven } from '../src/graph/drive.ts';
import type { LayerSpec } from '../src/contracts.ts';
let checks=0;const eq=(a:unknown,b:unknown,m:string)=>{assert.deepEqual(a,b,m);checks++;};const ok=(v:unknown,m:string)=>{assert.ok(v,m);checks++;};
const map:SongMapJSON={version:1,duration:12,bpm:120,fps:2,beats:Array.from({length:25},(_,i)=>i*.5),downbeats:[0,1.5,3,4.5,6,7.5,9,10.5],beatsPerBar:3,sections:[{name:'Intro',role:'intro',start:0,end:3,energy:.2},{name:'Drop',role:'drop',start:3,end:9,energy:.9},{name:'Out',role:'outro',start:9,end:12,energy:.3}],features:{rms:[0,.2,.8,1],low:[0,1],mid:[],high:[],drums:[],bass:[],vocal:[],other:[]},onsets:{kick:[[1,.8],[3,1]],snare:[[2,.7]],hat:[[.5,.4],[2.5,.5]],vocal:[[4,.9]]},confidence:{tempo:.95,downbeat:.8,sections:.75},approximations:[]};
const clock=new SongMapClock(map,2);
const ctx=(t:number,frame=0):SignalContext=>({t,beats:clock.beatAt(t),bpm:clock.bpmAt(t),frame,audio:null,songMap:clock});
const run=(kind:string,t:number,props:Record<string,unknown>={},inputs:Record<string,SignalValue>={},context=ctx(t))=>{const d=signalNode(kind)!;return d.evaluate(k=>inputs[k]??d.inputs.find(s=>s.name===k)?.default??0,{...d.props,...props},context,123);};
eq(run('sig:section',6),{role:4,index:1,energy:.9,progress:.5,timeToNext:3,boundary:{last:6}},'map section role/energy/progress/next/boundary');
eq(run('sig:clock',2.25)['barPhase'],.5,'clock respects 3/4 map meter');eq(run('sig:clock',2.25)['beatPhase'],.5,'beat phase');
eq(run('sig:feature',.75)['rms'],.5,'feature interpolation');
eq(run('sig:onsets',3.01,{source:'map'})['kick'],{last:6},'kick has map beat timestamp');eq(run('sig:onsets',2.1,{source:'map'})['snare'],{last:4},'snare timestamp');eq(run('sig:onsets',2.6,{source:'map'})['hat'],{last:5},'hat timestamp');
eq(run('sig:onsets',0,{source:'map'})['kick'],{last:-Infinity},'cold before first onset');
const partial={...ctx(8),songMap:new SongMapClock(map,1,[[0,3]])};eq(run('sig:section',8,{}, {},partial)['role'],-1,'uncovered section unknown');eq(run('sig:feature',8,{}, {},partial)['rms'],0,'uncovered feature zero');eq(run('sig:onsets',8,{source:'map'},{},partial)['kick'],{last:-Infinity},'explicit map never silently switches live');
const live={...ctx(3.1),songMap:null,liveOnsets:[{time:3,strength:.7,klass:'hat' as const}]};eq(run('sig:onsets',3.1,{source:'auto'},{},live)['hat'],{last:6},'live class fallback preserves last media timestamp');
for(const def of SIGNAL_NODES)for(const time of [0,.3,2.1,6.8,11.9]){const continuous=run(def.kind,time);for(let i=0;i<120;i++)run(def.kind,i/10);eq(run(def.kind,time,{}, {},ctx(time,9000)),continuous,`${def.kind} cold seek independent of intervening frames`);}
let lane:ControlLane={points:[]};lane=recordControlPoint(lane,3,.9);lane=recordControlPoint(lane,1,.2);lane=recordControlPoint(lane,3,.7);eq(lane.points,[{time:1,value:.2},{time:3,value:.7}],'capture sorted/media timestamp duplicate replacement');eq(sampleControlLane(lane,.5),0,'before record fallback');eq(sampleControlLane(lane,2),.2,'hold recorded controller');eq(sampleControlLane(lane,9),.7,'last held');eq(recordControlPoint(lane,NaN,1),lane,'invalid capture ignored');eq(run('sig:control',2,{mode:'playback',lane})['value'],.2,'recorded input cold seek');eq(run('sig:control',2,{mode:'live',lane},{},{...ctx(2),controls:new Map([['midi:cc:1:1',.8]])})['value'],.8,'live default independent of recording');
eq(signalDeterminism('sig:control',{mode:'playback'}),'lane','recorded classification');eq(signalDeterminism('sig:control',{mode:'live'}),'live','live classification');eq(signalDeterminism('sig:onsets',{source:'map'}),'map','map classification');
ok(signalValidation('sig:control',{lane:{points:[{time:3,value:1},{time:2,value:0}]}}),'bad lane refusal');ok(signalValidation('sig:step',{steps:[true]}),'bad step refusal');
const offsetClock=new SongMapClock({...map,downbeats:[.5,2,3.5,5,6.5,8,9.5,11]});
eq(run('sig:step',2,{steps:Array.from({length:16},(_,i)=>i===0),amount:1},{},{...ctx(2),songMap:offsetClock})['step'],0,'step zero follows mapped downbeat offset');
const steps=Array.from({length:16},(_,i)=>i===0||i===8);eq(sampleStepLane(steps,.7,1.5,3),{gate:1,amount:.7,step:8,last:1.5},'step lane map meter');
let graph=presetToGraph(PRESETS[0]!);const layer=PRESETS[0]!.layers[0]!.id;graph=withNode(graph,{id:'control',kind:'sig:control',x:0,y:0,inputs:{},props:{mode:'playback',lane}});graph=withLink(graph,{from:{node:'control',socket:'value'},to:{node:mixId(layer),socket:'opacity'}});
const compiled=compileGraph(graph,{forExport:true});ok(compiled.ok,'recorded controls export');if(compiled.ok&&compiled.lane==='native'){
  const before=JSON.stringify(compiled.preset),frame=evaluateDrive(compiled.drive,ctx(2)),liveSpecs=new Map(compiled.preset.layers.map(l=>[l.id,structuredClone(l) as LayerSpec]));
  applyDriven(liveSpecs,compiled.preset,drivenLayers(compiled.preset,compiled.drive.targets,frame));eq(liveSpecs.get(layer)!.opacity,.2,'recorded value on actual sanctioned hot path');eq(JSON.stringify(compiled.preset),before,'drive base immutable');applyDriven(liveSpecs,compiled.preset,new Map());eq(liveSpecs.get(layer)!.opacity,compiled.preset.layers[0]!.opacity,'wire cut restores stored base');
}
let inspected=withNode(graph,{id:'range',kind:'sig:map-range',x:0,y:0,inputs:{},props:{clamp:true}});
inspected=withLink(inspected,{from:{node:'control',socket:'value'},to:{node:'range',socket:'value'}});inspected=withLink(inspected,{from:{node:'range',socket:'result'},to:{node:mixId(layer),socket:'opacity'}});
const inspection=compileGraph(inspected);ok(inspection.ok,'interior input metering graph compiles');if(inspection.ok)eq(evaluateDrive(inspection.drive,ctx(2)).inputs?.get('range.value'),.2,'evaluated signal input exposes actual recorded source, including inside groups');
const defaultsInspection=compileGraph(withNode(inspected,{...inspected.nodes.find(n=>n.id==='range')!,inputs:{toMin:.7}}));
if(defaultsInspection.ok){const frame=evaluateDrive(defaultsInspection.drive,ctx(2));eq(frame.inputs?.get('range.toMin'),.7,'declared group defaults meter the actual stored input read');eq(frame.inputs?.get('range.fromMin'),0,'unlinked descriptor defaults meter the actual input read');}
const liveGraph=withNode(graph,{...graph.nodes.find(n=>n.id==='control')!,props:{mode:'live',lane}});const refused=compileGraph(liveGraph,{forExport:true});ok(!refused.ok&&refused.errors.some(e=>e.node==='control'&&e.code==='export-live'),'offending live control export refusal');
// A stale file decode must not overwrite a newer host Test/file selection.
const audioEngine=new AudioEngine(),decoded={duration:32} as AudioBuffer;
let releaseDecode:(buffer:AudioBuffer)=>void=()=>{},started=0,current=true;
const fakeContext={resume:async()=>{},decodeAudioData:()=>new Promise<AudioBuffer>(resolve=>{releaseDecode=resolve;})};
(audioEngine as unknown as {ensure:()=>unknown}).ensure=()=>fakeContext;
audioEngine.play=()=>{started++;};
const pending=audioEngine.loadFile({arrayBuffer:async()=>new ArrayBuffer(4)} as File,()=>current);
await Promise.resolve();await Promise.resolve();current=false;releaseDecode(decoded);await pending;
eq(started,0,'superseded host decode cannot start playback');eq(audioEngine.duration,0,'superseded host decode cannot commit the old buffer');
const legacy=audioEngine.loadFile({arrayBuffer:async()=>new ArrayBuffer(4)} as File);await Promise.resolve();await Promise.resolve();releaseDecode(decoded);await legacy;
eq(started,1,'legacy default decode still commits playback');eq(audioEngine.duration,32,'legacy default buffer semantics preserved');
console.log(`Phase 3 signals/control lanes: PASS (${checks} assertions; map coverage/meter/onset classes, continuous/cold seeks, live and timestamped playback, hot drive and export refusals).`);
