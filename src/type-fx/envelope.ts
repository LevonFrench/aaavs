/** Pure musical envelopes. Arrival is on a downbeat; release occupies the final eighth. */
export interface TypeEnvelope { attack:number; read:number; release:number; end:number; holdSeconds:number; bars:number; bpm:number; beatsPerBar:number }
export const clamp=(x:number,a=0,b=1)=>Math.max(a,Math.min(b,x));
export const ease=(x:number)=>{const k=clamp(x);return k*k*(3-2*k);};
export function typeEnvelope(bpm=120,beatsPerBar=4,characters=40):TypeEnvelope {
 const tempo=Number.isFinite(bpm)?clamp(bpm,30,400):120,meter=Number.isInteger(beatsPerBar)?clamp(beatsPerBar,1,16):4,beat=60/tempo;
 const read=meter,attack=Math.max(0,read-3),holdFloor=Math.max(2,Math.min(7,characters/20));
 const bars=1+Math.ceil((holdFloor/beat+.5)/meter),end=bars*meter,release=end-.5;
 return {attack,read,release,end,holdSeconds:(release-read)*beat,bars,bpm:tempo,beatsPerBar:meter};
}
export interface TypePhase { phase:'idle'|'entry'|'read'|'exit'; entry:number; exit:number; alpha:number; distortion:number; beat:number }
export function typePhase(seconds:number,envelope:TypeEnvelope):TypePhase {
 const beat=Math.round(seconds*envelope.bpm/60*1e9)/1e9;
 if(!Number.isFinite(beat)||beat<envelope.attack||beat>=envelope.end)return {phase:'idle',entry:0,exit:0,alpha:0,distortion:0,beat};
 if(beat<envelope.read){const entry=ease((beat-envelope.attack)/(envelope.read-envelope.attack));return {phase:'entry',entry,exit:0,alpha:entry,distortion:1-entry,beat};}
 if(beat<envelope.release)return {phase:'read',entry:1,exit:0,alpha:1,distortion:0,beat};
 const exit=ease((beat-envelope.release)/(envelope.end-envelope.release));return {phase:'exit',entry:1,exit,alpha:1-exit,distortion:exit,beat};
}
/** Pulse's reversible 0→1→0 effect envelope, expressed in musical time. */
export function effectEnvelope(beat:number,start:number,end:number,attack=1,release=.5):number {
 if(beat<start||beat>=end)return 0;
 return ease(Math.min((beat-start)/Math.max(.01,attack),(end-beat)/Math.max(.01,release),1));
}
