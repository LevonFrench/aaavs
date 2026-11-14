import type { ShowDef } from '../../show/plan.ts';
// Night Desk: the night desk of a city's public-security bureau; each plate is one channel the desk has patched in, and
// every channel is a real sound visualizer. The show bible is docs/NIGHT-DESK-PLATES.md; the standard every show meets is
// docs/design/SHOW-BAR.md. The director changes channel every eight bars.
//   scan     full scan: a wireframe solid shaped by the spectrum, a slab that sweeps it once per bar, SCAN COMPLETE
//   trace    pursuit trace: a green city in steep perspective, the route ahead, a countdown that holds 00:00
//   plot     air picture: a slate map, amber sector panel, tracks that step per beat, the range display, PICTURE CLEAR
//   file     case file: the track's record, a wireframe figure with callouts that measure the music, MATCH
//   sector   sector map: stepped colour regions, cross hairs that move a cell per beat, a blueprint, POSITION FIXED
//   cluster  flight deck: an analogue instrument cluster where every gauge is a meter, CLEARED
//   lab      pattern lab: one spectrum ring per beat out to the threshold, the countdown lands on 00
//   watch    street watch: a wall of small tubes, each a camera on the sound, ALL FEEDS CLEAR
//   optic    optic feed: reticle arcs that multiply with confidence over a grainy camera view, LOCK HELD
//   globe    positioning: a wireframe globe whose stations are the spectrum, FIX ACQUIRED
//   archive  deep archive: a stack of cards that is the spectrum on end, floating strings, RECORD FOUND
//   tap      line tap: two strips of print, the carrier between them, decode rows that lock, LINE CLEAN
//   vault    cold vault: a breathing wireframe tank, one red lamp, analogue dials, STABLE
//   bay      service bay: a six-legged walker that steps one leg per beat on a schematic, SERVICE COMPLETE
export const DESK_PLATES = ['scan', 'trace', 'plot', 'file', 'sector', 'cluster', 'lab', 'watch', 'optic', 'globe', 'archive', 'tap', 'vault', 'bay'] as const;
export type DeskPlateId = typeof DESK_PLATES[number];
export const DESK_NAMES: Readonly<Record<DeskPlateId, string>> = { scan: 'Full Scan', trace: 'Pursuit Trace', plot: 'Air Picture', file: 'Case File', sector: 'Sector Map', cluster: 'Flight Deck', lab: 'Pattern Lab', watch: 'Street Watch', optic: 'Optic Feed', globe: 'Positioning', archive: 'Deep Archive', tap: 'Line Tap', vault: 'Cold Vault', bay: 'Service Bay' };
export const DESK_SHOW: ShowDef = {
  barOff: 0,
  plates: Object.fromEntries(DESK_PLATES.map(id => [id, { home: [0, 8] as [number, number] }])),
  roles: { intro: ['scan'], groove: ['trace', 'file', 'globe', 'bay', 'sector', 'tap', 'plot'], build: ['lab', 'optic', 'cluster'], drop: ['trace', 'cluster', 'plot'],
    break: ['watch', 'archive', 'vault', 'file'], breakdown: ['archive', 'vault', 'watch', 'sector'], outro: ['watch'] },
  intro: 'scan', outro: 'watch', maxBars: { intro: 8, outro: 8, drop: 8 },
};
