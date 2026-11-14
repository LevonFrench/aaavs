// Media-time automation. Capture is explicitly armed by the editor; playback is stateless.
export interface ControlPoint { readonly time: number; readonly value: number }
export interface ControlLane { readonly points: readonly ControlPoint[] }
export const MAX_CONTROL_POINTS = 32768;
const clamp = (v: number): number => Math.max(0, Math.min(1, v));
export function recordControlPoint(lane: ControlLane, time: number, value: number): ControlLane {
  if (!Number.isFinite(time) || time < 0 || !Number.isFinite(value)) return lane;
  const points = lane.points.filter(p => Number.isFinite(p.time) && p.time >= 0 && Number.isFinite(p.value)).map(p => ({time:p.time,value:clamp(p.value)}));
  let lo=0,hi=points.length;
  while(lo<hi){const m=(lo+hi)>>>1;if(points[m]!.time<time)lo=m+1;else hi=m;}
  const next={time,value:clamp(value)};
  if(points[lo]?.time===time)points[lo]=next;else points.splice(lo,0,next);
  if(points.length>MAX_CONTROL_POINTS) throw new RangeError('Recording is full (32768 points). Stop and save this lane.');
  return {points};
}
/** Zero-order hold: a control retains its value until the next recorded event. */
export function sampleControlLane(lane: ControlLane, time: number, fallback=0): number {
  let lo=0,hi=lane.points.length;
  while(lo<hi){const m=(lo+hi)>>>1;if(lane.points[m]!.time<=time)lo=m+1;else hi=m;}
  const value=lo ? lane.points[lo-1]!.value : fallback;
  return Number.isFinite(value)?clamp(value):0;
}
export function sampleStepLane(steps: readonly boolean[], amount: number, beats: number, beatsPerBar=4): {gate:number;amount:number;step:number;last:number} {
  const tick=Math.floor(beats*16/beatsPerBar+1e-9),step=((tick%16)+16)%16;
  let last=-Infinity;
  for(let i=0;i<16;i++)if(steps[((step-i)%16+16)%16]){last=(tick-i)*beatsPerBar/16;break;}
  const gate=steps[step]?1:0;
  return {gate,amount:gate*clamp(Number.isFinite(amount)?amount:0),step,last};
}
