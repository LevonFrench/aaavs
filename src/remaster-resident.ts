/** What the host can know about a remaster before and after its worker loads it. Pure; no DOM, no clocks.
 * The truth is the worker's report; the byte scan is only a hint for sizing the first request (see docs/design/REMASTERED.md). */

/** The exact marker text of a REMASTERED preset (src/avs/remastered-preset.ts: a trailing classic Comment). */
const REMASTER_MARK = new TextEncoder().encode('AAAVS REMASTERED resident-v1\nsource-sha256=');
/**
 * Pre-load hint: do these preset bytes carry the REMASTERED marker? Only a hint for the size of the first load request; the worker's
 * report (ready.renderer, frame.gpuEffectPlan) decides, because the gate can still reject a marked preset or WebGPU can be missing.
 * A byte scan, never a parse, so it is cheap and never throws.
 */
export function hasRemasteredMarker(bytes: unknown): boolean {
  if (!(bytes instanceof Uint8Array) || bytes.length < REMASTER_MARK.length) return false;
  const last = bytes.length - REMASTER_MARK.length;
  for (let at = last; at >= 0; at--) {
    if (bytes[at] !== REMASTER_MARK[0]) continue;
    let k = 1;
    while (k < REMASTER_MARK.length && bytes[at + k] === REMASTER_MARK[k]) k++;
    if (k === REMASTER_MARK.length) return true;
  }
  return false;
}

/** The frame message's `gpuEffectPlan` says the resident remaster pass drew it (the worker's own, per-frame truth). */
export function planIsResident(plan: unknown): boolean { return typeof plan === 'string' && plan.startsWith('REMASTERED resident-v1'); }
