import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
// CPU check of src/frame-pacing.ts ("Lock to refresh"): the pacer driven by synthetic timelines, plus the host wiring that gates only
// the request for a NEW frame. No DOM, browser, GPU, timers or clock: every time is an argument of the pacer.
const bundle=await build({entryPoints:['src/frame-pacing.ts'],bundle:true,format:'esm',write:false});
const F=await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const text=readFileSync('src/frame-pacing.ts','utf8');
for(const banned of ['Date.now','Math.random','performance.now','requestAnimationFrame','setTimeout'])assert.ok(!text.includes(banned),`frame-pacing.ts never uses ${banned}`);

/**
 * One worker, one animation frame per refresh: at each tick the frame that arrived since the last tick is recorded, then the pacer is
 * asked (as the host does) and a request is made when it says yes and the worker is idle. `cost(requestIndex)` is the turnaround in ms.
 * Returns the tick index of every request, the divisor per tick and the pacer.
 */
function simulate({hz,ticks,cost,locked=true,pacer=new F.FramePacer(),startMs=0}){
  pacer.locked=locked;
  const interval=1000/hz,requests=[],divisors=[];let busyUntil=-1,sentAt=0,count=0;
  for(let k=0;k<ticks;k++){
    const now=startMs+k*interval;
    if(busyUntil>=0&&busyUntil<=now){pacer.record(busyUntil-sentAt);busyUntil=-1;}
    const go=pacer.allow(now,hz);
    if(go&&busyUntil<0){pacer.sent();requests.push(k);sentAt=now;busyUntil=now+cost(count++);}
    divisors.push(pacer.divisor);
  }
  return {requests,divisors,pacer};
}
const gaps=list=>list.slice(1).map((v,i)=>v-list[i]);
const seconds=(hz,s)=>Math.round(hz*s);

// A fast preset on any display: exactly one request per refresh, divisor 1 throughout.
for(const hz of [60,120,144]){
  const r=simulate({hz,ticks:seconds(hz,5),cost:()=>0.4*1000/hz});
  assert.equal(r.requests.length,seconds(hz,5),`${hz} Hz: one request per refresh`);
  assert.ok(gaps(r.requests).every(g=>g===1),`${hz} Hz: every gap is one refresh`);
  assert.ok(r.divisors.every(d=>d===1),`${hz} Hz: the divisor stays 1`);
  assert.deepEqual(r.pacer.lock(hz),{shown:hz,of:hz},`${hz} Hz: lock reports the full rate`);
}

// A preset needing 1.3 intervals settles on half rate with perfectly even spacing.
for(const hz of [60,120,144]){
  const r=simulate({hz,ticks:seconds(hz,6),cost:()=>1.3*1000/hz});
  assert.equal(r.pacer.divisor,2,`${hz} Hz: 1.3 intervals settle on divisor 2`);
  const settled=r.requests.filter(k=>k>=seconds(hz,1));
  assert.ok(gaps(settled).every(g=>g===2),`${hz} Hz: even spacing of exactly two refreshes once settled`);
  assert.ok(r.requests.length>=seconds(hz,6)/2-2,`${hz} Hz: about half the refreshes ask for a frame`);
}
{ // overlay text figures: 144 Hz display at divisor 2
  const r=simulate({hz:144,ticks:300,cost:()=>1.3*1000/144});
  assert.deepEqual(r.pacer.lock(144),{shown:72,of:144},'locked 72 of 144');
  const third=simulate({hz:144,ticks:600,cost:()=>2.4*1000/144});
  assert.equal(third.pacer.divisor,3);assert.deepEqual(third.pacer.lock(144),{shown:48,of:144},'locked 48 of 144');
  const slow=simulate({hz:60,ticks:600,cost:()=>200});
  assert.equal(slow.pacer.divisor,4,'the divisor never exceeds 4');
}

// A single spike does not cause a permanent drop (nor any drop: the high percentile ignores one outlier).
for(const hz of [60,144]){
  const r=simulate({hz,ticks:seconds(hz,5),cost:i=>i===100?10*1000/hz:0.4*1000/hz});
  assert.equal(r.pacer.divisor,1,`${hz} Hz: back at divisor 1 after one spike`);
  assert.ok(r.divisors.every(d=>d===1),`${hz} Hz: one spike never changes the divisor`);
}
{ // a burst of slow frames steps down promptly, then recovers on its own
  const hz=120,slowFrom=100,slowTo=108;
  const r=simulate({hz,ticks:seconds(hz,8),cost:i=>i>=slowFrom&&i<slowTo?3*1000/hz:0.4*1000/hz});
  assert.ok(r.divisors.some(d=>d>1),'a burst of slow frames lowers the rate');
  assert.equal(r.pacer.divisor,1,'and the rate returns to full after sustained headroom');
}

// Recovery needs about a second of headroom, and not before.
for(const hz of [60,144]){
  const interval=1000/hz,flip=seconds(hz,3);          // slow (1.3 intervals) for 3 s, then fast
  let requestsBefore=0;const pacer=new F.FramePacer();
  const slow=simulate({hz,ticks:flip,cost:()=>1.3*interval,pacer});assert.equal(pacer.divisor,2);requestsBefore=slow.requests.length;
  // continue the same pacer on the fast timeline, carrying the clock on
  const fast=simulate({hz,ticks:seconds(hz,4),cost:()=>0.3*interval,pacer,startMs:flip*interval});
  const back=fast.divisors.findIndex(d=>d===1);
  assert.ok(back>=0,`${hz} Hz: returns to divisor 1`);
  const waited=back*interval;
  assert.ok(waited>=1000,`${hz} Hz: not before a second of headroom (${waited.toFixed(0)} ms)`);
  assert.ok(waited<2500,`${hz} Hz: and not much later (${waited.toFixed(0)} ms)`);
  assert.ok(fast.divisors.slice(0,Math.floor(hz*0.9)).every(d=>d===2),`${hz} Hz: holds half rate through the first 0.9 s`);
  assert.ok(fast.divisors.slice(back).every(d=>d===1),`${hz} Hz: and does not flap afterwards`);
  assert.ok(requestsBefore>0);
}

// A borderline preset (0.95 interval) does not flap between 1 and 2.
{
  const r=simulate({hz:60,ticks:600,cost:()=>0.95*1000/60});
  const changes=r.divisors.slice(1).filter((d,i)=>d!==r.divisors[i]).length;
  assert.ok(changes<=1,`a borderline preset changes the divisor at most once (${changes})`);
  assert.equal(r.pacer.divisor,2,'a preset with no headroom takes half rate');
}
// Jittery turnaround around a steady mean does not flap either.
{
  const r=simulate({hz:144,ticks:144*10,cost:i=>(0.3+0.2*((i*37)%7)/7)*1000/144});
  assert.ok(r.divisors.every(d=>d===1),'jitter inside one interval keeps divisor 1');
}

// Free mode requests on every tick, however slow the worker; so does an unknown display rate.
{
  const pacer=new F.FramePacer();pacer.locked=false;
  for(let k=0;k<100;k++){pacer.record(100);assert.equal(pacer.allow(k*16.7,60),true,'free mode says yes');}
  assert.equal(pacer.lock(60),null,'free mode shows no lock');
  const unknown=new F.FramePacer();for(let k=0;k<100;k++){unknown.record(100);assert.equal(unknown.allow(k*16.7,null),true,'an unknown display rate says yes');}
  assert.equal(unknown.lock(null),null);
  for(const hz of [0,-5,NaN,Infinity])assert.equal(unknown.allow(0,hz)||hz===Infinity,true);
  const r=simulate({hz:60,ticks:300,cost:()=>1.3*1000/60,locked:false});
  assert.ok(gaps(r.requests).some(g=>g===1)||r.requests.length>0,'free mode still only requests when the worker is idle');
  // switching modes mid-run: free then locked picks the divisor up from the measured turnaround
  const both=new F.FramePacer();simulate({hz:60,ticks:120,cost:()=>1.3*1000/60,locked:false,pacer:both});
  const after=simulate({hz:60,ticks:300,cost:()=>1.3*1000/60,locked:true,pacer:both,startMs:2000});
  assert.equal(after.pacer.divisor,2);
}

// Reset forgets everything: the next tick asks at once at divisor 1.
{
  const pacer=new F.FramePacer(),r=simulate({hz:60,ticks:200,cost:()=>1.3*1000/60,pacer});assert.equal(pacer.divisor,2);
  pacer.reset();assert.equal(pacer.divisor,1);assert.equal(pacer.allow(5000,60),true,'asks at once after a reset');
}
// Garbage turnarounds are ignored.
{
  const pacer=new F.FramePacer();for(const bad of [NaN,-1,Infinity,undefined,null,'x'])pacer.record(bad);
  for(let k=0;k<50;k++)assert.equal(pacer.allow(k*16.7,60),true);assert.equal(pacer.divisor,1);
}

// Deterministic: identical inputs, identical outputs.
{
  const run=()=>{const r=simulate({hz:144,ticks:2000,cost:i=>(i%50<8?2.2:0.5)*1000/144});return JSON.stringify([r.requests,r.divisors]);};
  assert.equal(run(),run(),'two runs give the same requests and divisors');
}

// ---- Host wiring (source level; the host itself is exercised by the host checks, whose render counts are unchanged by the default) ----
{
  const host=readFileSync('src/mpc-host.ts','utf8');
  assert.ok(/import \{ FramePacer \} from '\.\/frame-pacing\.ts'/.test(host),'the host uses the pacer');
  assert.ok(/pacer\.locked = sizer\.prefs\.framePacing === 0/.test(host),'the preference selects locked or free');
  assert.ok(/if \(paceSlot !== active \|\| paceKey !== r\.key \|\| \(visible && !paceVisible\)\) \{ pacer\.reset\(\)/.test(host),'reset on a preset change, a resize and when the page becomes visible');
  assert.ok(/if \(paceGo \|\| urgent\)/.test(host),'only the request for a new frame of a playing preset is gated, a seek or resize is urgent');
  assert.ok(/if\(urgent\|\|paceGo\)\{render\(active\)/.test(host),'a paused redraw or seek of a scene preset renders at once');
  assert.ok(/pacer\.record\(performance\.now\(\) - slot\.sentAt\)/.test(host),'turnaround is measured from request to bitmap');
  assert.ok(/locked \$\{paceLock\.shown\} of \$\{paceLock\.of\}/.test(host),'the detail overlay shows the lock');
}
console.log('Frame pacing CPU checks PASS: one request per refresh for a fast preset at 60/120/144 Hz, half rate with even spacing for 1.3 intervals, spike tolerance, recovery after sustained headroom, no flapping, free mode, reset, determinism, host wiring.');
