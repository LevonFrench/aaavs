import type {StructureMap} from './transition-structure.ts';
import type {SectionRole} from './song-map/types.ts';
/** A two-minute rolling history of scalar features, never PCM or waveform. */
export class RollingLiveMap {
  private bins:{time:number;energy:number;novelty:number}[]=[];
  private sum=0;private count=0;private bin=-1;private previous=0;
  reset():void {this.bins=[];this.sum=0;this.count=0;this.bin=-1;this.previous=0;}
  push(time:number,pcm:Float32Array,discontinuity=false):void {
    if(discontinuity)this.reset();
    if(!Number.isFinite(time)||time<0)return;
    const index=Math.floor(time*2);
    if(this.bin!==index&&this.count){const energy=Math.sqrt(this.sum/this.count);this.bins.push({time:this.bin/2,energy,novelty:Math.abs(energy-this.previous)});this.previous=energy;this.sum=0;this.count=0;}
    this.bin=index;for(const sample of pcm){if(Number.isFinite(sample)){this.sum+=sample*sample;this.count++;}}
    this.bins=this.bins.filter(b=>b.time>=time-120).slice(-240);
  }
  get size():number{return this.bins.length;}
  map(time:number,tempo:{locked:boolean;bpm:number;phase:number}):StructureMap|null {
    const bins=this.bins;
    if(!tempo.locked||!Number.isFinite(tempo.bpm)||tempo.bpm<30||bins.length<32||time-bins.at(-1)!.time>2)return null;
    const mean=bins.reduce((n,b)=>n+b.energy,0)/bins.length,peak=Math.max(...bins.map(b=>b.energy)),floor=Math.min(...bins.map(b=>b.energy));
    // Silence and flat levels do not establish a section. At least sixteen seconds and audible variation.
    if(mean<.005||peak-floor<Math.max(.01,mean*.3))return null;
    const recent=bins.slice(-8),energy=recent.reduce((n,b)=>n+b.energy,0)/recent.length;
    const prior=bins.slice(-16,-8),before=prior.reduce((n,b)=>n+b.energy,0)/prior.length;
    const novelty=recent.reduce((n,b)=>n+b.novelty,0)/recent.length;
    const role:SectionRole=energy<mean*.55?'break':energy>before*1.7&&novelty>mean*.12?'drop':energy>before*1.2?'build':'groove';
    // Only the recent observed section is inferred. There is no look-ahead or invented bar phase.
    return {bpm:tempo.bpm,downbeats:[],sections:[{start:recent[0]!.time,end:time+.5,role}]};
  }
}
