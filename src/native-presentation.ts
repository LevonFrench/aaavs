// Presentation only: retained 2D output, never the renderer's feedback surface.
import { FlashGate, type FlashGateContext } from './flash-gate.ts';
import type { FlashDecision } from './flash-limiter.ts';
export interface NativePresentationContext extends FlashGateContext {
  readonly canvas: { width: number; height: number };
  drawImage(source: CanvasImageSource, x: number, y: number, width: number, height: number): void;
}
export function presentNativeFrame(gate: FlashGate, ctx: NativePresentationContext,
  source: CanvasImageSource & { width: number; height: number }, nowMs: number): FlashDecision {
  if (ctx.canvas.width !== source.width || ctx.canvas.height !== source.height) {
    ctx.canvas.width = source.width;
    ctx.canvas.height = source.height;
    gate.reset();
  }
  return gate.present(ctx, source, nowMs / 1000,
    () => ctx.drawImage(source, 0, 0, ctx.canvas.width, ctx.canvas.height));
}
