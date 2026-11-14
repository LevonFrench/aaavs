// Long Haul: onset lookups (binary search over the song map's onsets).
import type { AudioData } from '../../show/audio.ts';

/** Time of the last onset of `kind` at or before t with strength >= min (skip: how many to step back), or -1e9. */
export function lastOnset(au: AudioData, kind: string, t: number, min = 0, skip = 0): number {
  const list = au.onsets[kind];
  if (!list) return -1e9;
  let lo = 0, hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m]![0] <= t) lo = m + 1; else hi = m; }
  let k = 0;
  for (let i = lo - 1; i >= 0; i--) if (list[i]![1] >= min) { if (k++ === skip) return list[i]![0]; }
  return -1e9;
}
/** Onsets of `kind` in [t0, t] with strength >= min. */
export function countOnsets(au: AudioData, kind: string, t0: number, t: number, min = 0): number {
  const list = au.onsets[kind];
  if (!list) return 0;
  let n = 0;
  for (const [ot, s] of list) { if (ot > t) break; if (ot >= t0 && s >= min) n++; }
  return n;
}
