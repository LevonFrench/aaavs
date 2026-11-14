// Ported from bizarro/evangelion app/src/engine/scale.ts (MIT, Copyright (c) 2026 Giacomo Magnanini, Luis Bizarro; see THIRD-PARTY-NERV.txt).
// Output resolution multiplier, read once when the engine modules are evaluated.
// Scenes keep laying out in logical 1920x1080 px; the engine renders at SCALE x that.
// Kept in its own module so glsl/common.ts can use it without an import cycle through gl.ts.
//
// AAAVS: the preset worker rebuilds its engine on a settled scale change. Multiview
// opts into quarter-scale render targets with ?tile=1; single-view defaults stay intact.
export function normalizeShowScale(s: number, tile = false): number {
  if (!Number.isFinite(s) || s <= 0) return 1;
  return tile && s < 1 ? Math.max(.25, Math.round(s * 4) / 4) : Math.max(1, Math.min(Math.round(s), 4));
}
function readScale() {
  const g = (globalThis as { __SHOW_SCALE?: unknown }).__SHOW_SCALE;
  const query = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
  const s = typeof g === 'number' ? g : Number(query.get('scale') ?? '1');
  return normalizeShowScale(s, query.get('tile') === '1');
}

/** Physical pixels per logical pixel of the output (1..4, or .25/.5/.75 for tiles). A live binding: the preset worker
 *  changes it (gl.ts setShowScale) between engines when the host's resolution governor settles on another size. */
export let SCALE = readScale();
/** AAAVS: set the scale for engines built from now on (use gl.ts setShowScale, which also rebuilds what depends on it). */
export function setScaleValue(s: number) { SCALE = normalizeShowScale(s, true); }
