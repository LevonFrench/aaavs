/** Messages shared by the imported-AVS render worker and its browser client. */
import type { AvsComponentControl } from './avs/executor.ts';
import type { AvsAudioFrame, AvsPresetAst } from './avs/types.ts';
import type { AvsFrameGraphLane } from './avs/gpu-frame-graph.ts';
import type { NervSceneFrame, NervSceneId } from './nerv-scenes.ts';

/**
 * Previous-scene timing and transition fields shared by the NERV frames
 * (docs/design/CONTRACT.md C-11 and 2.4). Every field is optional; absent means the
 * behaviour that existed before the field was added.
 */
export interface SceneFadeFields {
  readonly previousTime?: number;
  readonly previousLocalTime?: number;
  readonly previousSceneStart?: number;
  readonly previousSceneEnd?: number | null;
  readonly blend?: number;
  /** Integer 0..TRANSITION_COUNT-1 (src/mpc-contract.ts). */
  readonly transitionMode?: number;
  readonly transitionSeed?: number;
  /** Finite, 0 < x <= 64; default 4. */
  readonly transitionBeats?: number;
  /** Integer 0..3; default 0. */
  readonly transitionBoundary?: number;
  /** Integer 0..1; default 1. */
  readonly transitionAccent?: number;
  /** Default false. */
  readonly transitionReduced?: boolean;
  /** Finite, >= 0; feeds TransitionEnv.seconds (exact under tempo maps). */
  readonly fadeSeconds?: number;
  /** Transitions v3: a show-owned transition drawn instead of `transitionMode` (src/scene-transitions.ts: 'crt', 'iris', 'scroll', 'static'). */
  readonly transitionStyle?: string;
}

/** Absolute playback clock. The NERV worker is stateless across seeks. */
export interface NervPlaybackFrame extends Omit<NervSceneFrame, 'scene' | 'audio'>, SceneFadeFields {
  /** Host lyric read state: suppress scene-wide post flashes while readable type is held. */
  readonly lyricRead?: boolean;
  readonly reducedMotion?: boolean;
  readonly enterFull?: boolean;
  readonly previousScene?: NervSceneId;
  /** AAAVS (transitions v3): the outgoing plate is a show preset's plate (src/shows/defs.ts): show id and plate id, both or neither,
   *  never with `previousScene`. Only the show engine composes it (src/show/preset-dispatch.ts); the Canvas2D NERV renderer ignores it. */
  readonly previousShow?: string;
  readonly previousPlate?: string;
}

export interface AvsWorkerLoadMessage {
  readonly type: 'load';
  readonly generation: number;
  readonly preset: ArrayBuffer;
  /** Optional package-scoped assets supplied by the full-collection host. */
  readonly bitmaps?: readonly { readonly name: string; readonly bytes: ArrayBuffer }[];
  /** Policy-resolved render size (AVS classic is identical to the historical fixed size). */
  readonly width: number;
  readonly height: number;
  readonly gpuLane: AvsFrameGraphLane;
}

export interface AvsWorkerRenderMessage {
  readonly type: 'render';
  readonly generation: number;
  readonly sequence: number;
  readonly pcm: ArrayBuffer;
  /** Host-accumulated full-band audio; legacy clients may continue sending PCM only. */
  readonly audio?: AvsAudioFrame;
  readonly nerv?: NervPlaybackFrame;
  /** Policy-resolved render size. */
  readonly width: number;
  readonly height: number;
  /** Stage timing (src/perf-worker.ts), honoured by the show worker only and absent (off) by default: mode 1 CPU timestamps, 2 with a GPU wait around GL stages; `sent` = the host's epoch time at postMessage. */
  readonly perf?: { readonly mode: 0 | 1 | 2; readonly sent?: number };
}

export interface AvsWorkerClearMessage {
  readonly type: 'clear';
  readonly generation: number;
}

export interface AvsWorkerControlsMessage {
  readonly type: 'controls';
  readonly generation: number;
  readonly revision: number;
  readonly controls: readonly AvsComponentControl[];
}

export type AvsWorkerRequest = AvsWorkerLoadMessage | AvsWorkerRenderMessage | AvsWorkerClearMessage | AvsWorkerControlsMessage;

export interface AvsWorkerReadyMessage {
  readonly type: 'ready';
  readonly generation: number;
  readonly unsupported: number;
  /** Parsed graph returned once so the editor can display the real AVS tree. */
  readonly preset: AvsPresetAst;
}

export interface AvsWorkerControlsAppliedMessage {
  readonly type: 'controls-applied';
  readonly generation: number;
  readonly revision: number;
}

export interface AvsWorkerFrameMessage {
  readonly type: 'frame';
  readonly generation: number;
  readonly sequence: number;
  readonly bitmap: ImageBitmap;
  /** Returned to the browser so the next request reuses the same audio storage. */
  readonly pcm: ArrayBuffer;
  readonly width: number;
  readonly height: number;
  readonly unsupported: number;
  /** Total compatibility-effect execution, excluding terminal presentation. */
  readonly effectMs?: number;
  readonly presenter?: 'webgpu-exact' | 'webgpu-enhanced' | 'cpu-image-data';
  /** CPU time spent queueing the packed u32 upload (WebGPU only). */
  readonly uploadMs?: number;
  /** CPU time spent encoding/submitting the terminal pass (WebGPU only). */
  readonly encodeSubmitMs?: number;
  readonly gpuEffectPasses?: number;
  /** Logical AVS components removed from the CPU suffix. */
  readonly gpuEffectComponents?: number;
  /** Stateless pointwise AVS operations represented inside fused passes. */
  readonly gpuFusedPointwiseOperations?: number;
  readonly gpuEffectPlan?: string;
  readonly gpuEnhancedSuperScope?: boolean;
  readonly gpuEnhancedDynamicMovement?: boolean;
  readonly gpuEnhancedDynamicMovementResidentMap?: boolean;
  readonly gpuEnhancedMovementEel?: boolean;
  /** Rolling-average GPU time of the node chain plus terminal pass (timestamp-query only). */
  readonly gpuMs?: number;
  /**
   * Worker frame start to GPU queue completion for the most recently completed
   * frame. Excludes the postMessage hop and the main-thread drawImage.
   */
  readonly gpuLatencyMs?: number;
  /** Most recent device-lost reason or uncaptured GPU error. Sticky after a recovery. */
  readonly gpuError?: string;
  readonly renderMs: number;
  /** Per-stage timing of this frame (show worker only, and only when the render message asked for it: src/perf-trace.ts). */
  readonly perf?: import('./perf-trace.ts').WorkerPerfFrame;
}

export interface AvsWorkerErrorMessage {
  readonly type: 'error';
  readonly generation: number;
  readonly message: string;
  readonly fatal: boolean;
  readonly code?: 'context-lost' | 'gpu-timeout' | 'environment' | 'preset';
}

export type AvsWorkerResponse = AvsWorkerReadyMessage | AvsWorkerControlsAppliedMessage | AvsWorkerFrameMessage | AvsWorkerErrorMessage;
