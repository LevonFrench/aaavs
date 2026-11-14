/** Shared scene-host helpers: which worker renders a preset kind, and the device-local switches for the NERV engine, show-engine
 *  options and the presentation pipeline. Transport and persistence stay in the native/Player adapters. */
import { showScaleFor } from './show/scale-switch.ts';
export { isSceneKind } from './avs/local-collection.ts';

export function sceneWorkerUrl(kind: string | undefined): string {
  return kind === 'nerv' ? 'nerv-render.worker.js' : 'avs-render.worker.js';
}
/** Device-local choice of NERV renderer: 'show' (the show engine, src/show-render.worker.ts; default) or 'legacy' (the
 *  Canvas2D scenes). Set localStorage `mpcaaavs.nervEngine` to 'legacy', or open the page with ?nerv=legacy, to opt out. */
export const NERV_ENGINE_KEY = 'mpcaaavs.nervEngine';
export function nervEngine(): 'show' | 'legacy' {
  try {
    const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('nerv') : null;
    const v = q ?? (typeof localStorage !== 'undefined' ? localStorage.getItem(NERV_ENGINE_KEY) : null);
    return v === 'legacy' ? 'legacy' : 'show';
  } catch { return 'show'; }
}
/** Device-local show-engine switches (src/show/opt.ts), passed to the show worker as `?opt=` so the performance work can be A/B
 *  tested on a real GPU: `?showopt=` on the page wins over localStorage `mpcaaavs.showOpt`. Unset: the worker's defaults. */
export const SHOW_OPT_KEY = 'mpcaaavs.showOpt';
export function showOpt(): string | null {
  try {
    const valid = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9,+-]{1,200}$/i.test(v);
    const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('showopt') : null;
    if (valid(q)) return q;
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(SHOW_OPT_KEY) : null;
    return valid(v) ? v : null;
  } catch { return null; }
}
/** Device-local presentation pipeline (src/flash-gate.ts, docs/PERFORMANCE.md): 'pipelined' (default) starts each frame's flash probe
 *  without a GPU wait and draws the frame on a later animation frame, once the probe is read; 'sync' reads the probe synchronously before
 *  every draw (the A/B baseline). `?present=sync` on the page wins over localStorage `mpcaaavs.present`. Both decide every frame before it
 *  is shown. */
export const PRESENT_KEY = 'mpcaaavs.present';
export function presentPipeline(): 'pipelined' | 'sync' {
  try {
    const q = typeof location !== 'undefined' ? new URLSearchParams(location.search).get('present') : null;
    const v = q ?? (typeof localStorage !== 'undefined' ? localStorage.getItem(PRESENT_KEY) : null);
    return v === 'sync' ? 'sync' : 'pipelined';
  } catch { return 'pipelined'; }
}
/** URL of a single-scene preset worker. NERV presets use the show engine unless the device opted out; the show worker
 *  reads its fonts from show-assets/ next to the page (it falls back to the Canvas2D scenes without WebGL2). */
export function sceneWorkerLocation(kind: string | undefined, base: string, render?: { width: number; height: number }, tile = false): URL {
  const show = kind === 'show' || kind === 'nerv' && nervEngine() === 'show';
  const url = new URL('./' + (show ? 'show-render.worker.js' : sceneWorkerUrl(kind)), base);
  if (show && typeof document !== 'undefined') url.searchParams.set('assets', new URL('show-assets/', document.baseURI).href);
  // the show engine starts at the scale the resolution governor's render size needs (it follows later changes itself)
  if (show && render) url.searchParams.set('scale', String(showScaleFor(render.width, render.height, tile)));
  if (show && tile) url.searchParams.set('tile', '1');
  const opt = show ? showOpt() : null;
  if (opt) url.searchParams.set('opt', opt);
  if(show){const mode=new URL(base).searchParams.get('layerUpload')??(typeof location!=='undefined'?new URLSearchParams(location.search).get('layerUpload'):null);if(['srgb','staged','exact'].includes(mode??''))url.searchParams.set('layerUpload',mode!);}
  return url;
}
