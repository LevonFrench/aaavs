import type { ShowDef } from '../../show/plan.ts';
// VJ Lines: neon line-geometry plates (tunnels, corridors, bursts, contours, beams, lattices) rebuilt from the Node Studio VJ Bank
// studies as song-aware show plates. A plate id is `<family>-<variant>`; the family is the drawing, the variant its palette and shape.
export const VJ_FAMILIES = ['rings', 'corridor', 'spokes', 'beams', 'contours', 'lattice', 'pillars', 'ribbons', 'dots', 'horizon', 'shards', 'star'] as const;
export type VjFamily = typeof VJ_FAMILIES[number];
export interface VjVariant { readonly family: VjFamily; readonly palette: string; readonly shape?: number; readonly dashed?: boolean; readonly spin?: number }
export const VJ_VARIANTS: Readonly<Record<string, VjVariant>> = {
  'rings-neon': { family: 'rings', palette: 'neon' },
  'rings-ember-orbit': { family: 'rings', palette: 'ember', dashed: true },
  'corridor-octagon': { family: 'corridor', palette: 'neon', shape: 8 },
  'corridor-triangle': { family: 'corridor', palette: 'acid', shape: 3 },
  'corridor-diamond': { family: 'corridor', palette: 'ice', shape: 4, spin: .125 },
  'corridor-hex-twist': { family: 'corridor', palette: 'ember', shape: 6, spin: .5 },
  'spokes-neon': { family: 'spokes', palette: 'neon' },
  'spokes-gold': { family: 'spokes', palette: 'ember' },
  'beams-split': { family: 'beams', palette: 'redblue' },
  'contours-neon': { family: 'contours', palette: 'neon' },
  'contours-vortex': { family: 'contours', palette: 'ice', spin: 1 },
  'lattice-prism': { family: 'lattice', palette: 'rainbow' },
  'pillars-ice': { family: 'pillars', palette: 'ice' },
  'pillars-ember': { family: 'pillars', palette: 'ember' },
  'ribbons-rainbow': { family: 'ribbons', palette: 'rainbow' },
  'dots-acid': { family: 'dots', palette: 'acid' },
  'horizon-pink': { family: 'horizon', palette: 'pink' },
  'shards-neon': { family: 'shards', palette: 'neon' },
  'star-eightfold': { family: 'star', palette: 'neon', shape: 8 },
  'star-twelvefold': { family: 'star', palette: 'ember', shape: 12 },
};
export const VJ_PLATES = Object.keys(VJ_VARIANTS);
const byFamily = (...f: VjFamily[]) => VJ_PLATES.filter(id => f.includes(VJ_VARIANTS[id]!.family));
export const VJ_SHOW: ShowDef = {
  barOff: 0,
  plates: Object.fromEntries(VJ_PLATES.map(id => [id, { home: [0, 8] as [number, number] }])),
  roles: { intro: byFamily('horizon', 'dots'), groove: byFamily('rings', 'corridor', 'ribbons', 'lattice', 'pillars'), build: byFamily('corridor', 'rings', 'spokes'),
    drop: byFamily('beams', 'star', 'shards', 'contours'), break: byFamily('contours', 'dots'), breakdown: byFamily('contours', 'ribbons', 'horizon'), outro: byFamily('horizon') },
  intro: 'horizon-pink', outro: 'horizon-pink', maxBars: { drop: 8 },
};
