// Output scale of the show engine in the hosts (AAAVS).
//
// Shaders and text sprites are built for the engine's scale. The host chooses the starting scale from the render size
// (scene-host.ts sceneWorkerLocation); a settled size change rebuilds the engine while keeping its WebGL context
// (show-render.worker.ts). Multiview can opt into quarter steps below 1; single-view keeps the original policy.
//
// Scale 2 renders 3840x2160 and is used when the render size is more than 1.25x the 1920x1080 design canvas (so the
// governor's High tier, 2560x1440, is supersampled from 4K and its Native tier is native 4K); scale 1 otherwise.
// A switch needs the new scale to persist for SWITCH_FRAMES consecutive requests, so a governor probing a tier for a
// few frames never restarts the renderer.

export const SWITCH_FRAMES = 20;
export const MAX_SHOW_SCALE = 2;

/** Single-view keeps its existing 1/2 scale policy. Tiles may use quarter steps below 1. */
export function showScaleFor(width: number, height: number, tile = false): number {
  if (!(width > 0) || !(height > 0)) return 1;
  const ratio = Math.max(width / 1920, height / 1080);
  return tile && ratio < 1 ? Math.max(.25, Math.ceil(ratio * 4) / 4) : ratio > 1.25 ? MAX_SHOW_SCALE : 1;
}

/** Debounced scale choice across render requests. */
export class ShowScaleSwitch {
  private streak = 0;
  private want = 0;
  constructor(public current: number, private readonly tile = false) {}

  /** The scale to switch to after this request, or null to stay. */
  observe(width: number, height: number): number | null {
    const s = showScaleFor(width, height, this.tile);
    if (s === this.current) { this.streak = 0; this.want = 0; return null; }
    if (s !== this.want) { this.want = s; this.streak = 0; }
    return ++this.streak >= SWITCH_FRAMES ? s : null;
  }

  /** The switch to `scale` happened (or was abandoned: pass the old scale). */
  settle(scale: number) { this.current = scale; this.streak = 0; this.want = 0; }
}
