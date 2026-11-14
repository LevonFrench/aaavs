import type { Preset, LayerSpec } from './contracts.ts';
import type { CompileResult } from './graph/compile.ts';
import type { SignalContext } from './graph/signals.ts';
import type { FlashMode } from './flash-limiter.ts';
import type { SongMapState } from './song-map/session.ts';
import type { InputEvent } from './input/events.ts';
import type { AvsFrameGraphLane } from './avs/gpu-frame-graph.ts';

export type CompiledGraph = Extract<CompileResult, { ok: true }>;
export interface StudioReadout {
  time: number; duration: number; bpm: number; beats: number; locked: boolean;
  playing: boolean; canControl: boolean; lane: 'native' | 'avs'; name: string;
  flashAvailable: boolean;
}
export interface StudioControlEvent extends InputEvent { readonly key: string; readonly label: string; readonly mediaTime: number }
export interface StudioEngine {
  readonly canvasContainer: HTMLElement;
  loadCompiled(result: CompiledGraph): Promise<boolean>;
  loadPreset(preset: Preset): void;
  loadAvs(bytes: Uint8Array, name: string): Promise<boolean>;
  setDriveHook(hook: ((ctx: SignalContext, live: ReadonlyMap<string, LayerSpec>) => void) | null): void;
  readout(): StudioReadout;
  transport: {
    loadAudio(file: File): Promise<void>; toggle(): Promise<void>; seek(seconds: number): void;
    skipBar(direction: -1 | 1): void; test(bpm?: number): void;
  };
  flash: { readonly mode: FlashMode; set(mode: FlashMode): void };
  gpuLane: { readonly lane: AvsFrameGraphLane; set(lane: AvsFrameGraphLane): void };
  projector: { open(): void };
  render: { open(): void; isOpen(): boolean };
  mixer: { mute(id: string): void; solo(id: string): void; clear(): void };
  action(key: string): void;
  setAvsControls(controls: readonly { path: string; enabled?: boolean; muted?: boolean; solo?: boolean }[]): void;
  /** Actual layer envelope values, keyed by pass id (including structural Gate wires). */
  readonly gates: ReadonlyMap<string, number>;
  readonly meters: ReadonlyMap<string, number>;
  /** Resolved values on driven input sockets (including opacity clamps). */
  readonly driven: ReadonlyMap<string, number>;
  readonly songMap: SongMapState | null;
  controls: {
    status(): {midi:string;midiMessage:string;osc:string;oscMessage:string};
    enableMidi(): Promise<void>;
    subscribe(listener:(event:StudioControlEvent)=>void):()=>void;
  };
}
declare global {
  interface Window {
    __aaavsHost?: 'studio-next';
    __aaavsEngine?: StudioEngine;
  }
}
