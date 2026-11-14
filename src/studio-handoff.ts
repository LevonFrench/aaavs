/**
 * Player → Studio handoff: the Player's Studio link opens the Studio on what the Player is showing (the live AVS preset from the local
 * collection) and playing (the same track, at the same position, playing or paused). Under ANGLE D3D11, the one backend every view uses
 * (start-aaavs.bat), the Player's window has a WebGPU adapter, so the Studio simply replaces the Player in the same window and Edge profile.
 *
 * The preset travels as its local-collection id (`local:<sha256>`, the id both apps' catalogs use). Only AVS rows can follow: NERV
 * and show scenes have no Studio renderer, so the Studio keeps its own preset and says why. A music-folder track travels as its server
 * URL; a file opened from disk has only a blob URL that dies with the Player page (in place or not), so its bytes are parked on the
 * Player's server for the Studio to take once (tools/studio-window.mjs).
 */

export const LIVE_PRESET_EVENT = 'aaavs:live-preset';
export interface LivePreset { readonly id: string; readonly name: string; readonly kind: string }

/** Host side: announce the committed preset on the page (a DOM event, so no host protocol changes). */
export function announceLivePreset(entry: { readonly id: string; readonly name: string; readonly kind?: string } | undefined): void {
  // hosts without a full DOM (the CPU checks' fake window, a bare WebView shim) simply skip the announcement
  if (!entry || typeof window === 'undefined' || typeof window.dispatchEvent !== 'function' || typeof CustomEvent !== 'function') return;
  try { window.dispatchEvent(new CustomEvent<LivePreset>(LIVE_PRESET_EVENT, { detail: { id: entry.id, name: entry.name, kind: entry.kind ?? 'avs' } })); } catch { /* never break a commit */ }
}

const isAvs = (p: LivePreset | null) => !!p && (p.kind === 'avs' || p.kind === '');

/** The Studio URL for this preset, track and position. Never throws: what cannot travel is left out. */
export async function studioHandoffUrl(preset: LivePreset | null, audio: { url: string; name: string } | { file: File } | null, at: number, playing: boolean): Promise<string> {
  const q = new URLSearchParams();
  if (preset && isAvs(preset)) q.set('avs', preset.id);
  else if (preset) q.set('scene', preset.name);
  if (audio && 'url' in audio) { q.set('audio', audio.url); q.set('track', audio.name); }
  else if (audio && 'file' in audio) {
    // parked on the Player's server: the blob URL dies with this page, and a fallback Studio window has another Edge profile
    try {
      const response = await fetch('/api/aaavs/handoff-audio', { method: 'POST', headers: { 'X-AAAVS': '1', 'Content-Type': audio.file.type || 'application/octet-stream', 'X-Name': encodeURIComponent(audio.file.name) }, body: audio.file });
      if (response.ok) { q.set('audio', 'handoff'); q.set('track', audio.file.name); }
    } catch { /* no server: the Studio opens without the track */ }
  }
  if (q.has('audio')) { q.set('t', (Number.isFinite(at) ? Math.max(0, at) : 0).toFixed(2)); if (!playing) q.set('paused', '1'); }
  const query = q.toString();
  return `index.html${query ? `?${query}` : ''}`;
}

export interface StudioHandoff {
  /** Local-collection AVS id to open, or null. */
  readonly avs: string | null;
  /** Name of a Player scene the Studio cannot show, or null. */
  readonly scene: string | null;
  /** Server URL of the track, 'handoff' for a parked file, or null. Only same-origin paths are accepted. */
  readonly audio: string | null;
  readonly track: string;
  readonly at: number;
  readonly paused: boolean;
}

/** Studio side: read a handoff from the query string, or null when there is none. Pure. */
export function readStudioHandoff(search: string): StudioHandoff | null {
  const q = new URLSearchParams(search);
  const avs = q.get('avs'), scene = q.get('scene'), raw = q.get('audio');
  const audio = raw === 'handoff' || (raw !== null && /^\/mp3\/[^?#]+$/.test(raw)) ? raw : null;
  if (!(avs && /^local:[0-9a-f]{16,64}$/i.test(avs)) && !scene && !audio) return null;
  const at = Number(q.get('t'));
  return { avs: avs && /^local:[0-9a-f]{16,64}$/i.test(avs) ? avs : null, scene: scene || null, audio, track: q.get('track') ?? '',
    at: Number.isFinite(at) && at > 0 ? at : 0, paused: q.get('paused') === '1' };
}

/** Studio side: fetch the handed-over track as a File (taking a parked file out of the cache). */
export async function handoffAudioFile(h: StudioHandoff): Promise<File | null> {
  if (h.audio === 'handoff') {
    const response = await fetch('/api/aaavs/handoff-audio', { cache: 'no-store' });
    if (!response.ok) return null;
    const name = decodeURIComponent(response.headers.get('X-Name') ?? '') || h.track || 'track';
    return new File([await response.blob()], name, { type: response.headers.get('Content-Type') ?? '' });
  }
  if (!h.audio) return null;
  const response = await fetch(h.audio);
  if (!response.ok) throw new Error(`track unavailable (${response.status})`);
  const last = decodeURIComponent(h.audio.slice(h.audio.lastIndexOf('/') + 1));
  return new File([await response.blob()], last || h.track || 'track', { type: response.headers.get('Content-Type') ?? '' });
}

/**
 * Open the Studio at `href` (from studioHandoffUrl). Where this window has WebGPU (every D3D11 window: the default) the Studio replaces
 * the Player here, in the same window session. Only where it has none (the `start-aaavs.bat vulkan` opt-in, a GPU without WebGPU) does
 * the server open the Studio in its own D3D11 Edge window; with no server or no Edge it opens here anyway. Resolves what happened.
 */
export async function openStudio(href: string): Promise<'here' | 'window'> {
  let adapter: unknown = null;
  try { adapter = await (navigator as { gpu?: { requestAdapter(options?: { powerPreference: 'high-performance' }): Promise<unknown> } }).gpu?.requestAdapter({ powerPreference: 'high-performance' }) ?? null; } catch { adapter = null; }
  if (!adapter) {
    try {
      const query = href.includes('?') ? href.slice(href.indexOf('?') + 1) : '';
      const response = await fetch('/api/aaavs/open-studio', { method: 'POST', headers: { 'X-AAAVS': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ query }) });
      if (response.ok) return 'window';
    } catch { /* fall through: try here */ }
  }
  location.href = href;
  return 'here';
}
