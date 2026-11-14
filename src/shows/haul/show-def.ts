import type { ShowDef } from '../../show/plan.ts';
// Long Haul: the flight computer of a deep-space ore freighter on its way home; one instrument per plate, every instrument
// a real sound visualizer. The show bible is docs/LONG-HAUL-PLATES.md; the standard every show meets is docs/design/SHOW-BAR.md.
//   wake     cold start: the boot log types per beat, the ship assembles in wireframe, kicks pulse power down the spine
//   orbit    navigation: the wireframe planet, the orbit, a mel ring, orbital elements and the burn rail (tempo counters)
//   scope    long-range comms: mel waterfall, four-channel scope, the transmission decoding to the track title
//   survey   terrain survey: a 3D landscape built from the spectrum's history, flight HUD tapes
//   core     drive core: torus rings spin up through the build, charge to 100 %, the jump countdown lands on 00
//   jump     transit: star-streak tunnel, one ring gate per beat, at full power from the first frame
//   dock     docking: the ring station, alignment that drifts and snaps on the bar, HARD DOCK on the last bar
//   cryo     crew bay: six cryo pods, heartbeats locked to the tempo, a breathing ring
//   home     approach: the home planet fills the frame, glide slope, VOYAGE COMPLETE
export const HAUL_PLATES = ['wake', 'orbit', 'scope', 'survey', 'core', 'jump', 'dock', 'cryo', 'home'] as const;
export type HaulPlateId = typeof HAUL_PLATES[number];
export const HAUL_SHOW: ShowDef = {
  barOff: 0,
  plates: Object.fromEntries(HAUL_PLATES.map(id => [id, { home: [0, 8] as [number, number] }])),
  roles: { intro: ['wake'], groove: ['orbit', 'scope', 'survey', 'dock'], build: ['core'], drop: ['jump', 'survey', 'dock'],
    break: ['cryo', 'scope'], breakdown: ['cryo', 'orbit'], outro: ['home'] },
  intro: 'wake', outro: 'home', maxBars: { drop: 16 },
};
