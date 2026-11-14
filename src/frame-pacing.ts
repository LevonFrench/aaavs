/**
 * "Lock to refresh" frame pacing. Pure and deterministic: no clock reads, all time comes in through arguments.
 *
 * The host asks a preset's worker for a new frame on an animation frame (one display refresh, a "tick"). A preset that needs longer than
 * one refresh then delivers on an irregular mix of one and two refreshes, which looks like judder. In locked mode the pacer picks a whole
 * divisor d of the display rate and allows exactly one new request every d ticks, where d is the smallest divisor whose interval
 * covers the recent turnaround (request sent to bitmap received) with headroom. It moves to a slower rate at once when frames miss
 * their slot and back to a faster rate only after the faster rate has had headroom for RECOVER_MS, so it does not flap.
 * Pacing changes WHEN a frame is requested, never what a frame for a given media time contains.
 */
export const FRAME_PACING_LOCKED = 0, FRAME_PACING_FREE = 1;
export const PACER_WINDOW = 16, PACER_MIN_SAMPLES = 4, PACER_HEADROOM = 1.1, PACER_PERCENTILE = 0.9, PACER_RECOVER_MS = 1000, PACER_MAX_DIVISOR = 4;

export class FramePacer {
  private samples: number[] = [];
  private d = 1;
  private ticks = 0;
  private fasterSince: number | null = null;
  /** True in "Lock to refresh"; false ("Free") always asks for a new frame, as before. */
  locked = true;

  /** The current divisor: one new frame every `divisor` display refreshes. */
  get divisor(): number { return this.d; }

  /** Forget everything learned (preset change, resize, the page becoming visible again). The next tick asks at once. */
  reset(): void { this.samples = []; this.d = 1; this.ticks = 0; this.fasterSince = null; }

  /** The turnaround of one arrived frame, in milliseconds (request sent to bitmap received). */
  record(turnaroundMs: number): void {
    if (!(turnaroundMs >= 0) || !Number.isFinite(turnaroundMs)) return;
    this.samples.push(turnaroundMs);
    if (this.samples.length > PACER_WINDOW) this.samples.shift();
  }

  /** The smallest divisor whose interval covers the high percentile of recent turnaround with headroom; the current one with too few samples. */
  private wanted(intervalMs: number): number {
    const n = this.samples.length;
    if (n < PACER_MIN_SAMPLES) return this.d;
    const sorted = [...this.samples].sort((a, b) => a - b);
    const need = sorted[Math.max(0, Math.ceil(PACER_PERCENTILE * n) - 1)]! * PACER_HEADROOM;
    for (let d = 1; d < PACER_MAX_DIVISOR; d++) if (d * intervalMs >= need) return d;
    return PACER_MAX_DIVISOR;
  }

  /**
   * Call once per animation frame with its timestamp and the display rate estimate (null while unknown). True when a new frame may be
   * requested on this tick. Call `sent()` when a request was actually made.
   */
  allow(nowMs: number, displayHz: number | null): boolean {
    if (!this.locked || !displayHz || !(displayHz > 0) || !Number.isFinite(displayHz)) { this.ticks = this.d; return true; }
    this.ticks++;
    const want = this.wanted(1000 / displayHz);
    if (want > this.d) { this.d = want; this.fasterSince = null; }
    else if (want < this.d) {
      if (this.fasterSince === null) this.fasterSince = nowMs;
      else if (nowMs - this.fasterSince >= PACER_RECOVER_MS) { this.d = want; this.fasterSince = null; }
    } else this.fasterSince = null;
    return this.ticks >= this.d;
  }

  /** A new frame was requested on this tick: the next one is due `divisor` ticks later. */
  sent(): void { this.ticks = 0; }

  /** The lock for the overlay, for example { shown: 72, of: 144 }; null when free or the display rate is unknown. */
  lock(displayHz: number | null): { shown: number; of: number } | null {
    if (!this.locked || !displayHz || !(displayHz > 0) || !Number.isFinite(displayHz)) return null;
    return { shown: Math.round(displayHz / this.d), of: Math.round(displayHz) };
  }
}
