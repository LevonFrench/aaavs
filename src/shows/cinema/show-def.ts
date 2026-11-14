import type { ShowDef } from '../../show/plan.ts';
// Cinema FUI: screen-graphics plates in the language of film and TV interfaces (see the hub topic film-tv-fui-huds). Public ids stay
// neutral: no titles, logos or names from the productions that inspired them.
//   scanner   dashboard with a ping-pong scanner bar and a three-column voice meter (1980s talking-car dash)
//   sweep     hemisphere radar with a bar-long sweep, contacts from onsets, an alert frame on drops (starship CIC)
//   dial      ring dial that ratchets one glyph per beat and locks a chevron per bar; the last bar opens the gate
//   surveil   surveillance mosaic: dashed tracking boxes on onsets, narrowing to one subject (machine point of view)
//   spinner   worn teal/amber flight console: tick rails, horizon bracket, bar gauges, ghosting that grows with energy
export const CINEMA_PLATES = ['scanner', 'sweep', 'dial', 'surveil', 'spinner'] as const;
export type CinemaPlate = typeof CINEMA_PLATES[number];
export const CINEMA_SHOW: ShowDef = {
  barOff: 0,
  plates: Object.fromEntries(CINEMA_PLATES.map(id => [id, { home: [0, 8] as [number, number] }])),
  roles: { intro: ['dial', 'scanner'], groove: ['scanner', 'surveil', 'spinner'], build: ['dial', 'sweep'], drop: ['sweep', 'spinner'],
    break: ['surveil'], breakdown: ['surveil', 'spinner'], outro: ['dial'] },
  intro: 'dial', outro: 'dial', maxBars: { drop: 8 },
};
