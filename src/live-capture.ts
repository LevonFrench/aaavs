/** Browser capture adapter. No recorder, persistence or playback of captured audio. */
export const LIVE_HINT = 'Windows Edge/Chrome: choose Entire screen and tick Also share system audio. Other supported Chromium browsers: choose a browser tab and share its audio. Firefox and Safari do not support this input. Stop ends the share.';
export const syncOffset = (value:number):number => Number.isFinite(value)?Math.max(-300,Math.min(300,value)):0;
export function latencyEstimate(context:{sampleRate:number;baseLatency?:number;outputLatency?:number}) {
  const base=Math.max(0,context.baseLatency??0), output=Math.max(0,context.outputLatency??0), buffer=576/context.sampleRate;
  return {baseMs:base*1000,outputMs:output*1000,bufferMs:buffer*1000,totalMs:(base+output+buffer)*1000};
}
/** AudioContext stops advancing while suspended. Changing offset never reverses the transport. */
export class CaptureClock {
  origin=0; private last=0;
  start(contextTime:number):void {this.origin=contextTime;this.last=0;}
  at(contextTime:number,offsetMs=0):number {return this.last=Math.max(this.last,0,contextTime-this.origin+syncOffset(offsetMs)/1000);}
}
export class LiveCapture {
  stream:MediaStream|null=null; private source:MediaStreamAudioSourceNode|null=null;private generation=0;
  constructor(private ended:()=>void){}
  async start(context:AudioContext,target:AudioNode,media:Pick<MediaDevices,'getDisplayMedia'>=navigator.mediaDevices):Promise<boolean>{
    this.stop();const ticket=this.generation;
    const stream=await media.getDisplayMedia({audio:true,video:true});
    if(ticket!==this.generation){stream.getTracks().forEach(t=>t.stop());return false;}
    // Required by the picker, unused by AAAVS. Audio-only stream prevents any video processing.
    stream.getVideoTracks().forEach(t=>t.stop());
    const audio=stream.getAudioTracks();
    if(!audio.length||audio.some(t=>t.readyState==='ended')){stream.getTracks().forEach(t=>t.stop());throw Error('No shared audio. Choose a source with Share audio enabled.');}
    this.stream=stream;
    try{this.source=context.createMediaStreamSource(new MediaStream(audio));this.source.connect(target);}catch(error){this.stop();throw error;}
    for(const track of audio)track.addEventListener('ended',()=>{if(this.stream===stream){this.stop();this.ended();}},{once:true});
    return true;
  }
  stop():void {this.generation++;this.source?.disconnect();this.source=null;const old=this.stream;this.stream=null;old?.getTracks().forEach(t=>t.stop());}
}
