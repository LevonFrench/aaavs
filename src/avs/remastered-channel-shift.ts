import type { AvsComponent } from './types.ts';
import type { AvsGpuPassContext, PackedAvsGpuFrameGraph, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import {
  AVS_CHANNEL_SHIFT_MODES, createAvsChannelShiftState, decodeAvsChannelShift, resolveAvsChannelShiftMode,
  type AvsChannelShiftConfig, type AvsChannelShiftState,
} from './effects/named-apes.ts';

/** The order that leaves the channels where they are; every unknown mode behaves like it. */
const UNCHANGED = 1183;
function shifts(mode: number): boolean { return mode !== UNCHANGED && (AVS_CHANNEL_SHIFT_MODES as readonly number[]).includes(mode); }

/**
 * Channel Shift with "randomize on beat": the classic per-component generator
 * (seeded from the component path) picks one of six channel orders on each
 * beat. The state lives on the CPU and survives a resize, as the classic
 * registry's does.
 */
export class RemasteredChannelShiftState {
  readonly config: AvsChannelShiftConfig;
  private readonly state: AvsChannelShiftState;
  constructor(component: AvsComponent) {
    this.config = decodeAvsChannelShift(component.payload);
    this.state = createAvsChannelShiftState(this.config, component.path);
  }
  /** Advance once per frame, in component order; returns the mode to draw with. */
  next(beat: boolean): number { return resolveAvsChannelShiftMode(this.state, this.config, beat); }
}

/**
 * One exact pointwise pass per channel order, compiled up front; the CPU
 * picks the frame's pass. The unchanged order copies the frame, as the classic
 * handler returns without touching a pixel.
 */
export class RemasteredChannelShiftGpuPass implements PackedAvsGpuPass {
  readonly capability;
  private readonly passes = new Map<number, PackedAvsGpuPass>();
  private current: PackedAvsGpuPass | null = null;
  constructor(graph: PackedAvsGpuFrameGraph, private readonly state: RemasteredChannelShiftState) {
    for (const mode of AVS_CHANNEL_SHIFT_MODES) if (shifts(mode)) this.passes.set(mode, graph.compileExactPointwise([{ kind: 'channel-shift', mode }]));
    this.capability = this.passes.values().next().value!.capability;
  }
  update(beat: boolean): void {
    const mode = this.state.next(beat);
    this.current = shifts(mode) ? this.passes.get(mode)! : null;
  }
  encode(context: AvsGpuPassContext): void {
    if (this.current) this.current.encode(context);
    else context.encoder.copyBufferToBuffer(context.source, 0, context.target, 0, context.width * context.height * 4);
  }
  destroy(): void { for (const pass of this.passes.values()) pass.destroy?.(); }
}
