// Reuses the existing collision-safe, locked installer; public metadata only.
//   node tools/install-show-presets.mjs <collection dir> [cinema|vj|haul|type-wall|night-desk]
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { installNervPresets } from './install-nerv-presets.mjs';
const SHOWS = {
  'type-wall': { label: 'Type Wall', plates: ['pulse-wall','drift','horizons','flow-network','vortex-tunnel','glitch-broadcast','plasma-tunnel','horizon-glitch'] },
  cinema: { label: 'Cinema', plates: ['scanner','sweep','dial','surveil','spinner'] },
  haul: { label: 'Long Haul', plates: ['wake','orbit','scope','survey','core','jump','dock','cryo','home'],
    names: { wake: 'Cold Start', orbit: 'Navigation', scope: 'Long-Range Comms', survey: 'Terrain Survey', core: 'Drive Core', jump: 'Transit', dock: 'Docking', cryo: 'Crew Bay', home: 'Approach' } },
  'night-desk': { label: 'Night Desk', plates: ['scan','trace','plot','file','sector','cluster','lab','watch','optic','globe','archive','tap','vault','bay'],
    names: { scan: 'Full Scan', trace: 'Pursuit Trace', plot: 'Air Picture', file: 'Case File', sector: 'Sector Map', cluster: 'Flight Deck', lab: 'Pattern Lab', watch: 'Street Watch', optic: 'Optic Feed', globe: 'Positioning', archive: 'Deep Archive', tap: 'Line Tap', vault: 'Cold Vault', bay: 'Service Bay' } },
  vj: { label: 'VJ Lines', plates: ['rings-neon','rings-ember-orbit','corridor-octagon','corridor-triangle','corridor-diamond','corridor-hex-twist','spokes-neon','spokes-gold','beams-split','contours-neon','contours-vortex','lattice-prism','pillars-ice','pillars-ember','ribbons-rainbow','dots-acid','horizon-pink','shards-neon','star-eightfold','star-twelvefold'] },
};
/** Install one show's `.show` presets into a collection (default: cinema). */
export function installShowPresets(target, show = 'cinema') {
  const def = SHOWS[show];
  if (!def) throw new Error(`Unknown show: ${show} (known: ${Object.keys(SHOWS).join(', ')})`);
  return installNervPresets(target, { show, label: def.label,
    sourceDirectory: fileURLToPath(new URL(`../show-presets/${show}/`, import.meta.url)),
    scenes: def.plates.map(id => [id, def.names?.[id] ?? id[0].toUpperCase() + id.slice(1)]) });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(installShowPresets(process.argv[2], process.argv[3])); } catch (e) { console.error(e.message); process.exitCode = 1; }
}
