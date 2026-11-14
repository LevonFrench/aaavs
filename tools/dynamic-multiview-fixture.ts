/** Original, generated music and its authored ground truth. No private music, packs or paths. */
import { renderFixture } from './song-map-fixtures.ts';
import { SongMapClock } from '../src/song-map/clock.ts';
export function dynamicFixture() {
  const fixture = renderFixture({ name: 'multiview-structure-120', style: 'house', sampleRate: 44100, lead: 0, seed: 731,
    tempo: [{fromBar:0,bpm:120}], arrangement: [
      {role:'intro',bars:4},{role:'groove',bars:4},{role:'build',bars:8},{role:'drop',bars:8},{role:'breakdown',bars:4},{role:'outro',bars:4},
    ] });
  const truth = fixture.truth;
  const clock = new SongMapClock({version:1,bpm:120,duration:truth.duration,fps:1,beats:truth.beats,downbeats:truth.downbeats,
    sections:truth.sections.map(s=>({...s,name:s.role,energy:s.role==='drop'?1:s.role==='build'?.85:s.role==='groove'?.65:.25})),
    features:{rms:[],low:[],mid:[],high:[],vocal:[],drums:[],bass:[],other:[]},
    onsets:{kick:truth.onsets.kick.map(t=>[t,1]),snare:truth.onsets.snare.map(t=>[t,.8]),hat:truth.onsets.hat.map(t=>[t,.5]),vocal:[]},
    confidence:{tempo:1,downbeat:1,sections:1},approximations:['authored-synthetic-ground-truth']});
  return {...fixture,clock};
}
