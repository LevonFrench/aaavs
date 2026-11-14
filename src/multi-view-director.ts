import { confidentStructure } from './transition-structure.ts';
/** Musical choreography. The event ledger is derived from the plan/map, never from rendered frame history. */
import { MultiViewClock, type MultiViewLaneFrame } from './multi-view-clock.ts';
import { hash32 } from './mpc-transition.ts';
import { parseMultiViewPlan, type MultiViewPlan, type MultiViewPattern, type MultiViewLayout, type MultiViewMotion } from './multi-view-model.ts';
import type { SongMapClock } from './song-map/clock.ts';
import type { SectionRole } from './song-map/types.ts';
import { backbeats } from './song-map/meter.ts';
import type { ClockFrame } from './mpc-scene-clock.ts';
import { compileGrid, type BeatGrid } from './mpc-beat-grid.ts';

export interface MultiViewShot {
  readonly bar: number; readonly start: number; readonly end: number; readonly role: SectionRole;
  readonly energy: number; readonly pattern: MultiViewPattern | null; readonly count: number;
  readonly layout: MultiViewLayout; readonly motion: MultiViewMotion; readonly gutter: number;
  readonly changeCap: number;
}
export interface MultiViewTileEffect {
  readonly flipX: boolean; readonly flipY: boolean; readonly zoom: number; readonly hue: number;
  readonly flash: number; readonly delayBeats: number; readonly seed: number;
}
const EPS = 1e-8;
const preferences: Record<SectionRole, readonly MultiViewPattern[]> = {
  intro: ['seeds', 'mirror', 'canon'], groove: ['chase', 'checkerboard', 'wave'],
  build: ['wave', 'chase', 'checkerboard'], drop: ['unison', 'mirror', 'seeds'],
  break: ['canon', 'mirror'], breakdown: ['canon', 'mirror'], outro: ['mirror', 'seeds', 'canon'],
};
const limits = { calm: 4, normal: 9, wild: 16 } as const;
const mod = (a: number, n: number) => ((a % n) + n) % n;
const unit = (x: number) => Math.max(0, Math.min(1, x));
const shared = (p: MultiViewPattern | null) => p === 'mirror' || p === 'canon' || p === 'seeds';
function lastOnset(list: readonly [number, number][], time: number): number {
  let lo = 0, hi = list.length; while (lo < hi) { const mid = (lo + hi) >>> 1; if (list[mid]![0] <= time) lo = mid + 1; else hi = mid; } return lo - 1;
}
interface Entry { index: number; at: number; ordinal: number; previousIndex: number; previousStart: number }
interface Bar { shot: MultiViewShot; lanes: readonly (MultiViewLaneFrame | null)[]; entries: Entry[][] }

/** The map must be complete and immutable. Provisional/live maps deliberately use the saved beat grid instead. */
export class MultiViewDirector {
  readonly plan: MultiViewPlan;
  private cache = new Map<number, Bar>();
  private compiled = -1;
  private readonly spans = new Map<string, {end:number;index:number;ordinal:number}>();
  private readonly grid: BeatGrid;
  constructor(private readonly base: MultiViewClock, readonly map: SongMapClock | null = null, plan: MultiViewPlan = base.plan) { this.plan = plan; this.grid = compileGrid(this.plan.timing.bpm, this.plan.timing.offsetSeconds, this.plan.timing.tempoMap); }
  get beatsPerBar() { return this.map?.beatsPerBar ?? this.plan.timing.beatsPerBar ?? 4; }
  beatAt(t: number) { return this.map?.beatAt(t) ?? this.grid!.beatAt(t); }
  timeOfBeat(b: number) { return this.map?.timeOfBeat(b) ?? this.grid!.timeAt(b); }
  barAt(t: number) { return this.map?.barAt(t) ?? this.beatAt(t) / this.beatsPerBar; }
  timeOfBar(b: number) { return this.map?.timeOfBar(b) ?? this.timeOfBeat(b * this.beatsPerBar); }
  private beatTime(bar: number, local: number) {
    const start = this.timeOfBar(bar), end = this.timeOfBar(bar + 1);
    const a = this.beatAt(start), z = this.beatAt(end);
    return this.timeOfBeat(a + (z - a) * local / this.beatsPerBar);
  }
  shotAt(t: number): MultiViewShot {
    const bar = Math.max(0, Math.floor(this.barAt(t) + EPS)), start = this.timeOfBar(bar), end = this.timeOfBar(bar + 1);
    const section = this.map?.sectionAt(start + EPS), role = section?.section.role === 'drop' && this.map && !confidentStructure(this.map.map) ? 'groove' : section?.section.role ?? 'groove';
    const localBar = section ? Math.max(0, bar - Math.ceil(this.barAt(section.section.start) - EPS)) : bar;
    const sectionBars = section ? Math.max(1, this.barAt(section.section.end) - this.barAt(section.section.start)) : 8;
    const energy = unit(section?.section.energy ?? .5), d = this.plan.dynamic;
    const cap = Math.min(limits[d.intensity], d.maxTiles);
    const choices = preferences[role].filter(p => d.patterns.includes(p));
    const pool = choices.length ? choices : d.patterns;
    const pattern = pool.length ? pool[mod(Math.floor(localBar / 4) + hash32(this.plan.timing.seed ^ (section?.index ?? 0)), pool.length)]! : null;
    let count = Math.min(cap, energy > .65 ? 9 : 4), layout: MultiViewLayout = 'grid';
    if (role === 'intro') count = Math.min(cap, localBar < 2 ? 1 : 2);
    if (role === 'build') count = Math.min(cap, 2 ** Math.min(4, localBar));
    if (role === 'drop') count = hash32(this.plan.timing.seed ^ (section?.index ?? 0)) % 2 ? 1 : cap;
    if (role === 'break' || role === 'breakdown') { count = Math.min(cap, 2); layout = 'letterbox-stack'; }
    if (role === 'outro') count = Math.min(cap, localBar >= sectionBars / 2 ? 1 : 2);
    if (count === 1) layout = 'single';
    else if (pattern === 'mirror') layout = count === 2 ? 'diagonal' : 'kaleido';
    else if (count > 4) layout = 'grid-9';
    else if (role === 'build') layout = localBar % 2 ? 'strips' : 'grid';
    else if (role !== 'break' && role !== 'breakdown') layout = (Math.floor(localBar / 4) % 2) ? 'columns' : 'grid';
    if (d.holdLayout) { count = Math.min(cap, this.plan.count); layout = this.plan.layout; }
    return { bar, start, end, role, energy, pattern, count, layout, changeCap: cap,
      motion: role === 'drop' ? 'cut' : role === 'break' || role === 'breakdown' ? 'dissolve' : 'morph',
      gutter: role === 'build' ? this.plan.gutter * (1 - unit((localBar + 1) / sectionBars)) : this.plan.gutter };
  }
  private snare(bar: number, beat: number) {
    if (!this.map) return backbeats(this.beatsPerBar).includes(beat);
    const t = this.beatTime(bar, beat), half = (this.beatTime(bar, beat + 1) - t) / 2;
    const list = this.map.map.onsets.snare, at = lastOnset(list, t + half);
    return at >= 0 && list[at]![1] >= .25 && Math.abs(list[at]![0] - t) < half;
  }
  private compile(bar: number): Bar {
    const cached = this.cache.get(bar); if (cached) return cached;
    if(bar<this.compiled){this.cache.clear();this.spans.clear();this.compiled=-1;}
    // Compile the musical event ledger, never frame history. A cold seek and playback visit identical events.
    for (let b = this.compiled + 1; b <= bar; b++) { this.cache.set(b, this.buildBar(b, this.cache.get(b - 1))); this.compiled = b; if(this.cache.size>128)this.cache.delete(b-128); }
    return this.cache.get(bar)!;
  }
  private buildBar(bar: number, previous?: Bar): Bar {
    let shot = this.shotAt(this.timeOfBar(bar) + EPS);
    const lanes = this.base.at(shot.start), active = lanes.slice(0, shot.count);
    // Dynamic pools always honour rating, regardless of a pane's legacy Shuffle switch (the base is compiled with it enabled).
    const all = [...new Set(active.flatMap(f => f?.order ?? []))];
    if (!shared(shot.pattern) && all.length) shot = { ...shot, count: Math.min(shot.count, all.length) };
    const n = shot.count;
    const common = active[0]?.order.filter(index => active.slice(0, n).every(f => f?.order.includes(index))) ?? [];
    const same = shared(shot.pattern) && common.length > 0 && this.plan.panes.slice(0, n).every(p=>p.auto);
    if (shared(shot.pattern) && !same) shot = { ...shot, pattern: null };
    const entries: Entry[][] = Array.from({length:n},(_,i)=>{
      const last=previous?.entries[i]?.at(-1);
      return [{index:last?.index??-1,at:last?.at??shot.start,ordinal:last?.ordinal??0,previousIndex:last?.previousIndex??-1,previousStart:last?.previousStart??shot.start}];
    });
    const replace = (i:number,index:number,step:number) => {
      const list=entries[i]!,last=list.at(-1)!; if(index===last.index)return false;
      const before=step===0?previous?.entries[i]?.at(-1):last;
      const entry={index,at:this.beatTime(bar,step/2),ordinal:bar*this.beatsPerBar*2+step,previousIndex:before&&before.index>=0?before.index:index,previousStart:before?.at??shot.start};
      if(step===0) list[0]=entry; else list.push(entry); return true;
    };
    const choose = (i:number,step:number) => {
      const current=entries[i]!.at(-1)!.index, pool=active[i]?.order??[];
      const occupied=new Set(entries.flatMap((e,j)=>j===i?[]:[e.at(-1)!.index]));
      const candidates=pool.filter(index=>!occupied.has(index)&&index!==current);
      return candidates.length?candidates[mod(hash32(this.plan.timing.seed^Math.imul(bar*this.beatsPerBar*2+step+1,0x9e3779b1)^i),candidates.length)]!:pool.includes(current)?current:-1;
    };
    let initialChanges=0;
    // Keep live assignments through bar boundaries. A chase must not silently become a full-grid cut on every bar.
    for(let i=0;i<n;i++) if(!this.plan.panes[i]!.auto) replace(i,active[i]?.phase.index??-1,0);
    for(let i=0;i<n;i++) {
      if(!this.plan.panes[i]!.auto) continue;
      const index=entries[i]![0]!.index;
      const duplicate=!same&&entries.slice(0,i).some(e=>e[0]!.index===index);
      if(!active[i]?.order.includes(index)||duplicate) {if(replace(i,choose(i,0),0))initialChanges++;}
    }
    const width = Math.ceil(Math.sqrt(n));
    const diagonal = Array.from({ length: n }, (_, i) => i).sort((a, b) => (Math.floor(a / width) + a % width) - (Math.floor(b / width) + b % width) || a - b);
    let changed = initialChanges;
    for (let step = 0; step < this.beatsPerBar * 2; step++) {
      const beat = step / 2;
      if (step > 0 && step % 2 === 0) changed = 0;
      if (shot.pattern === null) continue;
      let targets: number[] = [];
      if (shot.pattern === 'chase' && step % 2 === 0) targets = [mod(bar * this.beatsPerBar + beat, n)];
      if (shot.pattern === 'wave') targets = [diagonal[mod(bar * this.beatsPerBar * 2 + step, n)]!];
      if (shot.pattern === 'checkerboard' && step % 2 === 0 && this.snare(bar, beat)) targets = Array.from({ length: n }, (_, i) => i).filter(i => (Math.floor(i / width) + i % width) % 2 === mod(Math.floor(beat / 2), 2));
      if((shot.pattern==='unison'||same)&&step===0) targets=Array.from({length:n},(_,i)=>i);
      // Calm changes only on alternating beats. Unison and shared-source patterns change at the downbeat only.
      if (this.plan.dynamic.intensity === 'calm' && Math.floor(beat) % 2) targets = [];
      for (const i of targets) {
        if(!this.plan.panes[i]!.auto)continue;
        // A tile assigned at the bar opening spends one change, even if the opening pattern also names it.
        const assigned=step===0&&entries[i]![0]!.at===shot.start&&entries[i]![0]!.index!==previous?.entries[i]?.at(-1)?.index;
        if(!assigned&&changed>=shot.changeCap)continue;
        const unison=shot.pattern==='unison'&&common.length>=n;
        const index=same?common[mod(hash32(this.plan.timing.seed)+bar,common.length)]!:unison?common[mod(hash32(this.plan.timing.seed)+bar+i,common.length)]!:choose(i,step);
        if(replace(i,index,step)&&!assigned)changed++;
      }
    }
    return { shot, lanes, entries };
  }
  private span(pane:number,current:Entry,bar:number) {
    const key=`${pane}:${current.ordinal}:${current.index}`,cached=this.spans.get(key);if(cached)return cached;
    // Scene progress must not jump backwards when a tile holds across a bar. Find its actual next event, not this bar's end.
    const limit=this.map?Math.ceil(this.barAt(this.map.duration)):bar+256;
    for(let b=bar;b<=limit;b++) {
      const data=this.compile(b),entries=data.entries[pane];
      if(!entries){const result={end:data.shot.start,index:current.index,ordinal:current.ordinal};if(this.spans.size>=128)this.spans.delete(this.spans.keys().next().value!);this.spans.set(key,result);return result;}
      const next=entries.find(e=>e.at>current.at+EPS&&e.index!==current.index);
      if(next){const result={end:next.at,index:next.index,ordinal:next.ordinal};if(this.spans.size>=128)this.spans.delete(this.spans.keys().next().value!);this.spans.set(key,result);return result;}
    }
    const result={end:Math.max(current.at+.001,this.map?.duration??this.timeOfBar(65536)),index:current.index,ordinal:current.ordinal};
    if(this.spans.size>=128)this.spans.delete(this.spans.keys().next().value!);this.spans.set(key,result);return result;
  }
  /** Decision snapshot, with absolute transition spans and the previous identity for cold-seek fade reconstruction. */
  layoutAt(position: number): MultiViewShot { if(!Number.isFinite(position))position=0; return this.compile(Math.max(0, Math.floor(this.barAt(position) + EPS))).shot; }
  at(position: number): readonly (MultiViewLaneFrame | null)[] {
    if (!Number.isFinite(position)) return [];
    const bar = Math.max(0, Math.floor(this.barAt(position) + EPS)), data = this.compile(bar), shot = data.shot;
    const local = unit(this.barAt(position) - bar) * this.beatsPerBar;
    return data.entries.map((entries, pane) => {
      const original = data.lanes[pane]; if (!original || entries[0]!.index < 0) return null;
      if (!this.plan.panes[pane]!.auto) return this.base.at(position)[pane] ?? null;
      let k = 0; while (k + 1 < entries.length && entries[k + 1]!.at <= position + EPS) k++;
      const current = entries[k]!;
      const span=this.span(pane,current,bar),start=current.at,end=span.end;
      const beat = this.beatAt(position), bpm = this.map?.bpmAt(position) ?? original.clock.grid.bpmAt(position), bpb = this.beatsPerBar;
      const phase: ClockFrame = { ...original.phase, index: current.index, ordinal: current.ordinal,
        start, end, startBeat: this.beatAt(start), endBeat: this.beatAt(end), duration: end - start, localTime: Math.max(0, position - start),
        progress: unit((position - start) / (end - start)), remaining: Math.max(0, end - position), bpm, beat: Math.floor(beat), beatPhase: mod(beat, 1),
        bar, barPhase: local / bpb, beatsPerBar: bpb, beatInBar: Math.floor(local), barsRemaining: Math.max(0, (end - position) * bpm / 60 / bpb), fade: null };
      const fx = this.effectAt(position, pane, shot);
      return { ...original, phase, next: { ...phase, index: span.index, ordinal:span.ordinal, start: end, end: end+60/bpm, duration:60/bpm },
        dynamic: { effect: fx, transition: shot.role === 'drop' ? 'cut' : shot.role === 'break' || shot.role === 'breakdown' ? 'dissolve' : pane % 2 ? 8 : 6,
          fadeSeconds: shot.role === 'drop' ? 0 : Math.min(end - start, 60 / bpm * (shot.role === 'break' || shot.role === 'breakdown' ? 2 : .4)),
          previousIndex: current.previousIndex, previousStart: current.previousStart,
          mirrorPane: (shot.pattern === 'mirror' || shot.pattern === 'canon') && pane > 0 ? 0 : undefined } };
    });
  }
  effectAt(time: number, pane: number, shot = this.shotAt(time)): MultiViewTileEffect {
    const beat = this.beatAt(time), pulse = Math.exp(-mod(beat, 1) * 13), intensity = this.plan.dynamic.intensity;
    const kicks = this.map?.map.onsets.kick, lastKick = kicks?.[lastOnset(kicks, time)];
    const kick = this.map ? lastKick && time - lastKick[0] < .25 ? lastKick[1] * Math.exp(-(time - lastKick[0]) * 18) : 0 : pulse;
    const snareList = this.map?.map.onsets.snare ?? [], snareEnd = lastOnset(snareList, time);
    const snares = snareList.slice(Math.max(0, snareEnd - 2), snareEnd + 1).filter(([t, s]) => t > time - .5 && s > .4);
    const fill = snares.length >= 3 && time - snares.at(-1)![0] < .08;
    return { flipX: shot.pattern === 'mirror' && pane % 2 === 1, flipY: shot.pattern === 'mirror' && Math.floor(pane / 2) % 2 === 1,
      zoom: 1 + kick * (intensity === 'calm' ? .018 : intensity === 'wild' ? .10 : .05), hue: mod(shot.bar * 11 + pane * 23, 360),
      flash: fill && pane === mod(shot.bar, shot.count) ? .12 : 0, delayBeats: shot.pattern === 'canon' ? pane / 16 : 0,
      seed: hash32(this.plan.timing.seed ^ (shot.pattern === 'seeds' ? Math.imul(pane + 1, 0x9e3779b1) : 0)) };
  }
}

/** Keep the user's plan intact while compiling the director's larger, rating-filtered pool. */
export function dynamicPoolPlan(plan: MultiViewPlan): MultiViewPlan {
  return parseMultiViewPlan({ ...plan, count: plan.dynamic.maxTiles, avoidDuplicates: false,
    panes: plan.panes.map(p => ({ ...p, shuffle: true })) });
}
