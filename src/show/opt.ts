// AAAVS (performance phase 2, docs/PERFORMANCE.md): runtime switches for the show engine's optimisations, so each one can be
// A/B tested on a real GPU with a single build (the cloud has software GL only; the costly path is ANGLE Direct3D 11).
// Read once when the engine modules are evaluated, from `?opt=` on the worker (or page) URL: a comma list where `name` or `+name`
// turns a switch on, `-name` turns it off and `none` turns every default off first (`?opt=none` = the phase 1 engine).
// Defaults: the pixel-identical optimisations on; anything that can change a pixel off (it needs owner acceptance).

export const OPT_DEFAULTS = {
  /** Skip the HUD layer's redraw and texture upload while what it shows is unchanged (NERV presets: always empty). Pixel-identical. */
  hud: true,
  /** Host and worker: the host sends the first frame's clock with a NERV 'load'; the worker builds the plate and renders one frame off screen
   *  before 'ready', so the first visible frame costs a steady-state frame. OFF: in a crossfade (impact from berserk) the warm-up
   *  renders of the outgoing plate change later frames (41 levels, 0.23% px); plain loads were identical. `?opt=+preload` to test. */
  preload: false,
  /** Worker: a frame of exactly the engine's size is taken from the WebGL canvas, skipping the 1:1 copy into the 2D output surface. */
  direct: true,
  /** Worker: the final post pass renders straight into the canvas instead of a target plus a full-frame blit. Pixel-identical. */
  postdirect: true,
  /** Host (src/mpc-host.ts): park a finished show worker as a warm spare and load the next NERV preset into it. Pixel-identical. */
  spare: true,
  /** Free a replaced scene's render targets and textures (its Canvas2D layers, atlases) instead of leaving them to the worker's end. */
  release: true,
  /** Transitions v3 (src/show/gpu-transition.ts): a clocked fade in a classic per-pixel style (dissolve, push, wipe, cut) at the engine's own
   *  size is mixed on the GPU instead of read back into two Canvas2D surfaces. Within 8-bit rounding of the Canvas2D path; OFF: Canvas2D. */
  gpuxfade: true,
  /** Post (src/show/post.ts): skip the 13 bloom-pyramid passes when a frame's bloom and halation are both 0 (the final pass samples black
   *  instead of adding the pyramid times zero). Pixel-identical. */
  postskip: true,
  /** Type Wall (src/shows/type-wall/plates.ts): keep the wall layer's last upload while its shaped run and layout are unchanged (no redraw,
   *  upload or decode; the drawing is a pure function of them). Pixel-identical. */
  wallskip: true,
  /** Canvas2D layers (src/show/gl.ts Layer2D) keep a 1920x1080 backing store at output scales above 1: at 4K their raster, canvas upload and
   *  decode cost a quarter, and the layer is sampled upscaled (softer text and lines). Changes pixels: off until the owner accepts it
   *  (`?showopt=layer1x` on the Player page). */
  layer1x: false,
} as const;

export type OptName = keyof typeof OPT_DEFAULTS;
export type OptSet = { -readonly [K in OptName]: boolean };

/** Parse an `opt` value against the defaults (unknown names are ignored). */
export function parseOpt(value: string | null | undefined): OptSet {
  const out = { ...OPT_DEFAULTS } as OptSet;
  for (const raw of (value ?? '').split(',')) {
    const token = raw.trim();
    if (!token) continue;
    if (token === 'none') { for (const k of Object.keys(out) as OptName[]) out[k] = false; continue; }
    const off = token.startsWith('-'), name = token.replace(/^[-+]/, '') as OptName;
    if (Object.hasOwn(OPT_DEFAULTS, name)) out[name] = !off;
  }
  return out;
}

function readOpt(): OptSet {
  try { return parseOpt(typeof location !== 'undefined' ? new URLSearchParams(location.search).get('opt') : null); } catch { return parseOpt(null); }
}

/** The switches of this worker (or page). */
export const OPT: Readonly<OptSet> = readOpt();
