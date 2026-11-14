// Signal nodes: small pure functions of musical time, seed and audio.
//
// Every node here is STATELESS: its outputs at frame time t depend only on
// (t, beats, graph seed, node id, node data, the one AudioSnapshot of the
// frame). That is what makes a seek land on exactly the value continuous
// playback would have reached (docs/design/NODE-STUDIO.md §5.4). Triggers are
// represented by the beat position of their last firing at or before now, and
// an envelope is evaluated from that, never from frame-to-frame history.
// Recorded controls use immutable media-time lanes; live controls are explicitly classified.
//
// No wall clock and no Math.random anywhere in this file.

import type { SongMapClock } from '../song-map/clock.ts';
import { sampleControlLane, sampleStepLane, type ControlLane } from '../sequencer/control-lane.ts';
import { SLOTS_PER_BEAT } from '../contracts.ts';
import { DIVISIONS, type DivisionName } from '../clock.ts';
import { euclid, evalEnvelope } from '../layers.ts';
import { hash2, hashString, hashU32 } from '../rng.ts';

export type SocketType = 'frame' | 'signal' | 'trigger' | 'audio' | 'color' | 'vector' | 'bool' | 'text';

export interface SocketDecl {
  readonly name: string;
  readonly type: SocketType;
  readonly label: string;
  /** Base value shown in the field when the socket is unlinked. */
  readonly default?: number;
}

/** A trigger's value: the beat position of its last firing at or before now (-Infinity: never). */
export interface TriggerValue { readonly last: number }
export type SignalValue = number | TriggerValue;

/** What the frame hands the signal program: read once per frame, passed down. */
export interface SignalContext {
  /** Audio-clock seconds. */
  readonly t: number;
  /** Continuous beat position of the same clock the layer stack uses. */
  readonly beats: number;
  readonly bpm: number;
  readonly frame: number;
  /** The frame's audio, or null offline / before audio exists (live nodes read 0). */
  readonly audio: SignalAudio | null;
  /** Immutable map revision; covered data takes priority over live fallback. */
  readonly songMap?: SongMapClock | null;
  readonly liveOnsets?: readonly SignalOnset[];
  readonly controls?: ReadonlyMap<string, number>;
  readonly locked?: boolean;
  readonly confidence?: number;
}

export interface SignalAudio {
  readonly level: number;
  readonly beat: number;
  readonly bands: { readonly sub: number; readonly low: number; readonly mid: number; readonly high: number; readonly air: number };
  /** As in AudioSnapshot: positive = LEFT. The Audio node flips it so its output is positive = right. */
  readonly pan: number;
  readonly width: number;
  readonly centroid: number;
  readonly flatness: number;
}

export interface SignalOnset { readonly time: number; readonly strength: number; readonly klass: 'kick'|'snare'|'hat'|'tonal' }
export type DeterminismClass = 'pure' | 'live' | 'map' | 'lane';
export const SECTION_ROLES = ['intro','groove','break','build','drop','breakdown','outro'] as const;
export const SIGNAL_PROP_OPTIONS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  'sig:clock': {division:Object.keys(DIVISIONS)}, 'sig:pulse': {division:Object.keys(DIVISIONS)},
  'sig:lfo': {shape:['sine','triangle','saw','square']},
  'sig:math': {op:['add','subtract','multiply','divide','min','max','power','modulo','abs','sine','greater','less']},
  'sig:onsets': {source:['auto','map','live']}, 'sig:tempo': {source:['auto','map','live']}, 'sig:control': {mode:['live','playback']},
};
const coveredMap = (ctx: SignalContext): SongMapClock | null => ctx.songMap?.covered(ctx.t) ? ctx.songMap : null;
function latest(list: readonly (readonly [number,number])[], t: number): readonly [number,number] | null {
  let lo=0,hi=list.length;while(lo<hi){const m=(lo+hi)>>>1;if(list[m]![0]<=t)lo=m+1;else hi=m;}
  return lo?list[lo-1]!:null;
}
function onsetOutputs(ctx: SignalContext, source: unknown): Record<string,SignalValue> {
  const clock=source==='live'?null:coveredMap(ctx);
  const result: Record<string,SignalValue>={};let any=-Infinity,strength=0;
  for(const klass of ['kick','snare','hat','tonal'] as const){
    let hit:readonly [number,number]|null=null;
    if(clock)hit=latest(clock.map.onsets[klass==='tonal'?'vocal':klass],ctx.t);
    else if(source!=='map'){
      const list=ctx.liveOnsets??[];
      for(let i=list.length-1;i>=0;i--){const o=list[i]!;if(o.time<=ctx.t&&o.klass===klass){hit=[o.time,o.strength];break;}}
    }
    const last=hit?(clock?clock.beatAt(hit[0]):ctx.beats-(ctx.t-hit[0])*ctx.bpm/60):-Infinity;
    result[klass]={last};
    if(last>any){any=last;strength=hit?.[1]??0;}
  }
  result['any']={last:any};result['strength']=Number.isFinite(any)&&ctx.beats-any>=0&&ctx.beats-any<.25?strength:0;
  return result;
}
/** Classification depends on a node's explicit playback/source choice. */
export function signalDeterminism(kind: string, props: Readonly<Record<string,unknown>>): DeterminismClass {
  if(kind==='sig:control')return props['mode']==='playback'?'lane':'live';
  if(kind==='sig:onsets'||kind==='sig:tempo')return props['source']==='map'?'map':'live';
  return signalNode(kind)?.klass??'pure';
}

export interface SignalNodeDef {
  readonly kind: string;
  readonly label: string;
  readonly category: 'input' | 'math';
  readonly klass: DeterminismClass;
  readonly inputs: readonly SocketDecl[];
  readonly outputs: readonly SocketDecl[];
  /** Default non-socket settings (division, shape, op, cases, ...). */
  readonly props: Readonly<Record<string, unknown>>;
  evaluate(
    input: (name: string) => SignalValue,
    props: Readonly<Record<string, unknown>>,
    ctx: SignalContext,
    nodeSeed: number,
  ): Record<string, SignalValue>;
}

const sig = (name: string, label: string, def?: number): SocketDecl => ({ name, type: 'signal', label, ...(def !== undefined ? { default: def } : {}) });
const trig = (name: string, label: string): SocketDecl => ({ name, type: 'trigger', label });
const num = (v: SignalValue): number => (typeof v === 'number' ? v : 0);
const frac = (x: number): number => x - Math.floor(x);

export const NEVER: TriggerValue = { last: -Infinity };

/** Slots of a division, or 240 (one beat) for an unknown name. */
export function divisionSlots(name: unknown): number {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(DIVISIONS, name) ? DIVISIONS[name as DivisionName] : SLOTS_PER_BEAT;
}

/**
 * The beat position of the last Euclidean pulse at or before `beats`, the
 * same gate `Layer` applies (pattern rotated by `offsetSteps`, seeded
 * probability), found by a bounded backward scan rather than remembered.
 */
export function lastPulse(
  beats: number,
  division: unknown,
  euclidK: number,
  euclidN: number,
  probability: number,
  offsetSteps: number,
  seed: number,
  maxScan = 512,
): number {
  if (!Number.isFinite(beats)) return -Infinity;
  const pulseBeats = divisionSlots(division) / SLOTS_PER_BEAT;
  const n = Math.max(1, Math.round(euclidN));
  const pattern = euclid(Math.max(0, Math.round(euclidK)), n);
  const p0 = Math.floor(beats / pulseBeats + 1e-9);
  for (let p = p0; p > p0 - maxScan; p--) {
    const step = (((p + Math.round(offsetSteps)) % n) + n) % n;
    if (!pattern[step]) continue;
    if (probability < 1 && !(probability > 0 && hash2(seed, p) < probability)) continue;
    return p * pulseBeats;
  }
  return -Infinity;
}

const WAVES: Record<string, (p: number) => number> = {
  sine: (p) => 0.5 - 0.5 * Math.cos(p * 2 * Math.PI),
  triangle: (p) => 1 - Math.abs(2 * p - 1),
  saw: (p) => p,
  square: (p) => (p < 0.5 ? 1 : 0),
};

const MATH: Record<string, (a: number, b: number) => number> = {
  add: (a, b) => a + b,
  subtract: (a, b) => a - b,
  multiply: (a, b) => a * b,
  divide: (a, b) => (b === 0 ? 0 : a / b),
  min: Math.min,
  max: Math.max,
  power: (a, b) => Math.pow(a, b),
  modulo: (a, b) => (b === 0 ? 0 : a - b * Math.floor(a / b)),
  abs: (a) => Math.abs(a),
  sine: (a) => Math.sin(a * 2 * Math.PI),
  greater: (a, b) => (a > b ? 1 : 0),
  less: (a, b) => (a < b ? 1 : 0),
};
export const MATH_OPS = Object.keys(MATH);
export const LFO_SHAPES = Object.keys(WAVES);

export const SIGNAL_NODES: readonly SignalNodeDef[] = [
  {
    kind: 'sig:value', label: 'Value', category: 'input', klass: 'pure', props: {},
    inputs: [sig('value', 'Value', 0)], outputs: [sig('value', 'Value')],
    evaluate: (input) => ({ value: num(input('value')) }),
  },
  {
    kind: 'sig:time', label: 'Time', category: 'input', klass: 'pure', props: {},
    inputs: [], outputs: [sig('seconds', 'Seconds'), sig('beats', 'Beats'), sig('bars', 'Bars')],
    evaluate: (_i, _p, ctx) => ({ seconds: ctx.t, beats: ctx.beats, bars: coveredMap(ctx)?.barAt(ctx.t) ?? ctx.beats / 4 }),
  },
  {
    kind: 'sig:clock', label: 'Beat & bar clock', category: 'input', klass: 'pure', props: { division: 'beat' },
    inputs: [], outputs: [sig('phase', 'Phase'), sig('beatInBar', 'Beat in bar'), sig('bar', 'Bar'), sig('bpm', 'Tempo'), sig('barPhase','Bar phase'), sig('beatPhase','Beat phase')],
    evaluate: (_i, props, ctx) => ({
      phase: frac((ctx.beats * SLOTS_PER_BEAT) / divisionSlots(props['division'])),
      beatInBar: coveredMap(ctx)?.barPosition(ctx.t).beatInBar ?? ((Math.floor(ctx.beats) % 4) + 4) % 4,
      bar: Math.floor(coveredMap(ctx)?.barAt(ctx.t) ?? ctx.beats / 4),
      bpm: ctx.bpm,
      barPhase: coveredMap(ctx)?.barPosition(ctx.t).phase ?? frac(ctx.beats/4), beatPhase: frac(ctx.beats),
    }),
  },
  {
    kind: 'sig:lfo', label: 'LFO', category: 'math', klass: 'pure', props: { shape: 'sine' },
    inputs: [sig('periodBars', 'Period (bars)', 1), sig('phase', 'Phase', 0)], outputs: [sig('value', 'Value')],
    evaluate: (input, props, ctx) => {
      const period = num(input('periodBars'));
      if (!(period > 0)) return { value: 0 };
      const wave = WAVES[String(props['shape'])] ?? WAVES['sine']!;
      return { value: wave(frac((coveredMap(ctx)?.barAt(ctx.t) ?? ctx.beats/4) / period + num(input('phase')))) };
    },
  },
  {
    kind: 'sig:random', label: 'Random (seeded)', category: 'math', klass: 'pure', props: {},
    inputs: [sig('periodBeats', 'Hold (beats)', 1)], outputs: [sig('value', 'Value')],
    evaluate: (input, _p, ctx, seed) => {
      const period = num(input('periodBeats'));
      return { value: period > 0 ? hash2(seed, Math.floor(ctx.beats / period + 1e-9)) : 0 };
    },
  },
  {
    kind: 'sig:map-range', label: 'Map Range', category: 'math', klass: 'pure', props: { clamp: true },
    inputs: [sig('value', 'Value', 0), sig('fromMin', 'From min', 0), sig('fromMax', 'From max', 1), sig('toMin', 'To min', 0), sig('toMax', 'To max', 1)],
    outputs: [sig('result', 'Result')],
    evaluate: (input, props) => {
      const a = num(input('fromMin')), b = num(input('fromMax'));
      let u = b === a ? 0 : (num(input('value')) - a) / (b - a);
      if (props['clamp'] !== false) u = u < 0 ? 0 : u > 1 ? 1 : u;
      const c = num(input('toMin')), d = num(input('toMax'));
      return { result: c + u * (d - c) };
    },
  },
  {
    kind: 'sig:math', label: 'Math', category: 'math', klass: 'pure', props: { op: 'multiply' },
    inputs: [sig('a', 'A', 0), sig('b', 'B', 1)], outputs: [sig('result', 'Result')],
    evaluate: (input, props) => ({ result: (MATH[String(props['op'])] ?? MATH['multiply']!)(num(input('a')), num(input('b'))) }),
  },
  {
    kind: 'sig:clamp', label: 'Clamp', category: 'math', klass: 'pure', props: {},
    inputs: [sig('value', 'Value', 0), sig('min', 'Min', 0), sig('max', 'Max', 1)], outputs: [sig('result', 'Result')],
    evaluate: (input) => {
      const v = num(input('value')), lo = num(input('min')), hi = num(input('max'));
      return { result: v < lo ? lo : v > hi ? hi : v };
    },
  },
  {
    kind: 'sig:switch', label: 'Switch', category: 'math', klass: 'pure', props: { cases: [0, 1] },
    inputs: [sig('index', 'Index', 0)], outputs: [sig('value', 'Value')],
    evaluate: (input, props) => {
      const cases = Array.isArray(props['cases']) ? (props['cases'] as unknown[]).map(Number) : [];
      if (!cases.length) return { value: 0 };
      const i = Math.max(0, Math.min(cases.length - 1, Math.round(num(input('index')))));
      const v = cases[i];
      return { value: typeof v === 'number' && Number.isFinite(v) ? v : 0 };
    },
  },
  {
    kind: 'sig:pulse', label: 'Pulse', category: 'input', klass: 'pure',
    props: { division: 'beat', euclidK: 1, euclidN: 1, probability: 1, offsetSteps: 0 },
    inputs: [], outputs: [trig('trigger', 'Trigger')],
    evaluate: (_i, p, ctx, seed) => ({
      trigger: { last: lastPulse(ctx.beats, p['division'], Number(p['euclidK'] ?? 1), Number(p['euclidN'] ?? 1), Number(p['probability'] ?? 1), Number(p['offsetSteps'] ?? 0), seed) },
    }),
  },
  {
    kind: 'sig:envelope', label: 'Envelope', category: 'math', klass: 'pure', props: {},
    inputs: [trig('trigger', 'Trigger'), sig('attack', 'Attack (beats)', 0.02), sig('hold', 'Hold (beats)', 0), sig('release', 'Release (beats)', 0.5)],
    outputs: [sig('value', 'Value')],
    evaluate: (input, _p, ctx) => {
      const tr = input('trigger');
      const last = typeof tr === 'number' ? -Infinity : tr.last;
      if (!Number.isFinite(last)) return { value: 0 };
      return { value: evalEnvelope({ attackBeats: num(input('attack')), holdBeats: num(input('hold')), releaseBeats: num(input('release')) }, ctx.beats - last) };
    },
  },
  {
    kind: 'sig:audio', label: 'Audio bands', category: 'input', klass: 'live', props: {},
    inputs: [],
    outputs: ['sub', 'low', 'mid', 'high', 'air'].map((b) => sig(b, b[0]!.toUpperCase() + b.slice(1)))
      .concat([sig('level', 'Level'), sig('beat', 'Beat'), sig('pan', 'Pan (+right)'), sig('width', 'Width'), sig('centroid', 'Centroid'), sig('flatness', 'Flatness')]),
    evaluate: (_i, _p, ctx) => {
      const a = ctx.audio;
      if (!a) return { sub: 0, low: 0, mid: 0, high: 0, air: 0, level: 0, beat: 0, pan: 0, width: 0, centroid: 0, flatness: 0 };
      return { ...a.bands, level: a.level, beat: a.beat, pan: -a.pan, width: a.width, centroid: a.centroid, flatness: a.flatness };
    },
  },
  {
    kind:'sig:section', label:'Section',category:'input',klass:'map',props:{},inputs:[],
    outputs:[sig('role','Role'),sig('index','Section index'),sig('energy','Energy'),sig('progress','Progress'),sig('timeToNext','Next boundary (s)'),trig('boundary','Boundary')],
    evaluate:(_i,_p,ctx)=>{
      const clock=coveredMap(ctx),pos=clock?.sectionAt(ctx.t),next=clock?.nextBoundary(ctx.t);
      return {role:pos?SECTION_ROLES.indexOf(pos.section.role):-1,index:pos?.index??-1,energy:pos?.section.energy??0,progress:pos?.p??0,timeToNext:next?Math.max(0,next.time-ctx.t):0,boundary:{last:pos&&clock?clock.beatAt(pos.section.start):-Infinity}};
    },
  },
  {
    kind:'sig:feature',label:'Song features',category:'input',klass:'map',props:{},inputs:[],
    outputs:['rms','low','mid','high','drums','bass','vocal','other'].map(k=>sig(k,k)),
    evaluate:(_i,_p,ctx)=>{
      const clock=coveredMap(ctx),out:Record<string,SignalValue>={};
      for(const key of ['rms','low','mid','high','drums','bass','vocal','other'] as const){
        const values=clock?.map.features[key],x=ctx.t*(clock?.map.fps??0),i=Math.floor(x),u=x-i;
        out[key]=values?.length?(values[Math.max(0,Math.min(values.length-1,i))]??0)*(1-u)+(values[Math.max(0,Math.min(values.length-1,i+1))]??0)*u:0;
      }return out;
    },
  },
  {
    kind:'sig:onsets',label:'Onset classes',category:'input',klass:'live',props:{source:'auto'},inputs:[],
    outputs:[trig('kick','Kick'),trig('snare','Snare'),trig('hat','Hat'),trig('tonal','Tonal'),trig('any','Any'),sig('strength','Strength')],
    evaluate:(_i,p,ctx)=>onsetOutputs(ctx,p['source']),
  },
  {
    kind:'sig:tempo',label:'Tempo',category:'input',klass:'live',props:{source:'auto'},inputs:[],outputs:[sig('bpm','BPM'),sig('locked','Locked'),sig('confidence','Confidence')],
    evaluate:(_i,p,ctx)=>{const clock=p['source']==='live'?null:coveredMap(ctx),mapOnly=p['source']==='map';return {bpm:clock?.bpmAt(ctx.t)??(mapOnly?0:ctx.bpm),locked:clock?1:!mapOnly&&ctx.locked?1:0,confidence:clock?.map.confidence.tempo??(mapOnly?0:ctx.confidence??0)};},
  },
  {
    kind:'sig:control',label:'MIDI / OSC control',category:'input',klass:'live',props:{binding:'midi:cc:1:1',mode:'live',lane:{points:[]}},
    inputs:[sig('fallback','Fallback',0)],outputs:[sig('value','Value'),sig('gate','Gate')],
    evaluate:(i,p,ctx)=>{
      const lane=p['lane'] as ControlLane|undefined;
      const value=p['mode']==='playback'?sampleControlLane(lane??{points:[]},ctx.t,num(i('fallback'))):ctx.controls?.get(String(p['binding']))??num(i('fallback'));
      return {value,gate:value>0?1:0};
    },
  },
  {
    kind:'sig:step',label:'Step lane',category:'input',klass:'lane',props:{steps:Array.from({length:16},(_,i)=>i%4===0),amount:1},inputs:[],outputs:[sig('gate','Gate'),sig('amount','Amount'),sig('step','Step'),trig('trigger','Trigger')],
    evaluate:(_i,p,ctx)=>{
      const steps=Array.isArray(p['steps'])?p['steps'].map(Boolean):[],clock=coveredMap(ctx),meter=clock?.beatsPerBar??4,v=sampleStepLane(steps,Number(p['amount']??1),clock?clock.barAt(ctx.t)*meter:ctx.beats,meter);
      const last=clock&&Number.isFinite(v.last)?clock.beatAt(clock.timeOfBar(v.last/meter)):v.last;
      return {gate:v.gate,amount:v.amount,step:v.step,trigger:{last}};
    },
  },
  {
    kind:'sig:seed',label:'Seed',category:'input',klass:'pure',props:{},inputs:[],outputs:[sig('value','Value')],evaluate:(_i,_p,_ctx,seed)=>({value:seed}),
  },
];

const BY_KIND = new Map(SIGNAL_NODES.map((d) => [d.kind, d]));

export function signalNode(kind: string): SignalNodeDef | null {
  return BY_KIND.get(kind) ?? null;
}

/** Per-node seed: `hashU32(graphSeed ^ hashString(nodeId))`, the same shape as `layerSeed`. */
export function nodeSeed(graphSeed: number, nodeId: string): number {
  return hashU32(graphSeed ^ hashString(nodeId));
}

/** Reject malformed saved performance data on its own node before the engine sees it. */
export function signalValidation(kind: string, props: Readonly<Record<string,unknown>>): string | null {
  if(kind==='sig:control') {
    if(props['mode']!==undefined && !['live','playback'].includes(String(props['mode'])))return 'Choose Live or Playback for this control.';
    if(props['binding']!==undefined && (typeof props['binding']!=='string'||props['binding'].length>256))return 'The control binding must be a normalized input key.';
    const lane=props['lane'];
    if(lane!==undefined){
      if(!lane||typeof lane!=='object'||!Array.isArray((lane as ControlLane).points))return 'A recorded lane needs timestamped points.';
      const points=(lane as ControlLane).points;
      if(points.length>32768)return 'A recorded lane is limited to 32768 points.';
      let last=-Infinity;
      for(const p of points){if(!p||!Number.isFinite(p.time)||p.time<0||p.time<=last||!Number.isFinite(p.value)||p.value<0||p.value>1)return 'Recorded points must have increasing media times and values between 0 and 1.';last=p.time;}
    }
  }
  if((kind==='sig:onsets'||kind==='sig:tempo')&&props['source']!==undefined&&!['auto','map','live'].includes(String(props['source'])))return 'Choose Auto, Map or Live onset input.';
  if(kind==='sig:step'){
    if(props['steps']!==undefined&&(!Array.isArray(props['steps'])||props['steps'].length!==16||props['steps'].some(v=>typeof v!=='boolean')))return 'A step lane needs exactly 16 on/off steps.';
    if(props['amount']!==undefined&&(typeof props['amount']!=='number'||!Number.isFinite(props['amount'])||props['amount']<0||props['amount']>1))return 'Step amount must be between 0 and 1.';
  }
  return null;
}
