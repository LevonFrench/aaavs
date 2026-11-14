import type { AvsAudioFrame, AvsComponent } from './types.ts';
import type { PackedAvsGpuFrameGraph, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import { exactAvsComponentGpuConfig } from './gpu-preset-plan.ts';
import { ExactAvsWaterGpuPass } from './effects/water-gpu.ts';
import { AVS_CONVOLUTION_APE_ID, decodeAvsConvolutionConfig } from './effects/convolution.ts';
import { assessExactGpuConvolution, ExactAvsConvolutionGpuPass } from './effects/convolution-gpu.ts';
import { AVS_COLOR_MAP_APE_ID, decodeAvsColorMap } from './effects/color-map.ts';
import { assessRemasteredColorMap, RemasteredColorMapGpuPass, RemasteredColorMapState } from './remastered-color-map.ts';
import { assessRemasteredInterleave, decodeRemasteredInterleave, RemasteredInterleaveGpuPass, RemasteredInterleaveState } from './remastered-interleave.ts';
import { assessRemasteredColorFade, RemasteredColorFadeGpuPass, RemasteredColorFadeState } from './remastered-color-fade.ts';
import { assessRemasteredText, RemasteredTextGpuPass, RemasteredTextState } from './remastered-text.ts';
import { decodeAvsText } from './effects/text.ts';
import { assessRemasteredMosaic, RemasteredMosaicGpuPass, RemasteredMosaicState } from './remastered-mosaic.ts';
import { AVS_ADD_BORDERS_APE_ID, decodeAvsAddBorders } from './effects/add-borders.ts';
import { RemasteredAddBordersGpuPass, remasteredAddBordersActive } from './remastered-add-borders.ts';
import { AVS_CHANNEL_SHIFT_APE_ID, decodeAvsChannelShift } from './effects/named-apes.ts';
import { RemasteredChannelShiftGpuPass, RemasteredChannelShiftState } from './remastered-channel-shift.ts';
import {
  RemasteredBlitterFeedbackGpuPass, RemasteredBlitterFeedbackState, RemasteredRotoBlitterGpuPass, RemasteredRotoBlitterState,
  remasteredBlitterFeedbackIsStateful, remasteredRotoBlitterIsStateful,
} from './remastered-blitters.ts';

/** CPU schedulers survive ordinary resize; GPU histories follow classic surface reset. */
export class RemasteredSharedEffectState {
  readonly colorMaps = new Map<string, RemasteredColorMapState>();
  readonly interleaves = new Map<string, RemasteredInterleaveState>();
  readonly colorFades = new Map<string, RemasteredColorFadeState>();
  readonly texts = new Map<string, RemasteredTextState>();
  readonly mosaics = new Map<string, RemasteredMosaicState>();
  readonly channelShifts = new Map<string, RemasteredChannelShiftState>();
  /**
   * Water's previous frame per component, kept across a resize: the classic handler reuses it when the pixel
   * count matches again and replaces it the first time Water runs at another size.
   */
  readonly waterHistories = new Map<string, { pixels: number; buffer: GPUBuffer }>();
  readonly rotoBlitters = new Map<string, RemasteredRotoBlitterState>();
  readonly blitterFeedbacks = new Map<string, RemasteredBlitterFeedbackState>();
}
export interface RemasteredSharedEffect {
  readonly pass: PackedAvsGpuPass | null;
  readonly update?: (audio: AvsAudioFrame) => void;
}

/** null means this module does not own the leaf; an error explains a known refusal. */
export function assessRemasteredSharedEffect(component: AvsComponent): { eligible: boolean; reason?: string } | null {
  if (component.list) return null;
  // Dedicated runtime branches own these families and their phase/map state.
  if (!component.apeId && [15, 44].includes(component.effectId)) return null;
  if (disabledFade(component)) return { eligible: true };
  if (!component.apeId && component.effectId === 11) return assessRemasteredColorFade(component);
  if (!component.apeId && component.effectId === 28) return assessRemasteredText(component);
  if (!component.apeId && component.effectId === 30) return assessRemasteredMosaic(component);
  if (ape(component, AVS_COLOR_MAP_APE_ID)) return assessRemasteredColorMap(decodeAvsColorMap(component.payload));
  if (ape(component, AVS_ADD_BORDERS_APE_ID)) return { eligible: true };
  // A fixed Channel Shift is one of the fused exact kernels below; the beat-random one keeps its generator on the CPU.
  if (ape(component, AVS_CHANNEL_SHIFT_APE_ID) && decodeAvsChannelShift(component.payload).randomizeOnBeat) return { eligible: true };
  // The blitters whose scale or direction follows the beat keep that state on the CPU;
  // the fixed ones are among the exact kernels below. Frame-size limits are checked at compile.
  if (remasteredRotoBlitterIsStateful(component) || remasteredBlitterFeedbackIsStateful(component)) return { eligible: true };
  if (ape(component, AVS_CONVOLUTION_APE_ID)) {
    const config = decodeAvsConvolutionConfig(component.payload);
    return config.enabled ? assessExactGpuConvolution(config) : { eligible: true };
  }
  if (!component.apeId && component.effectId === 20) return { eligible: true };
  if (!component.apeId && component.effectId === 23) return assessRemasteredInterleave(decodeRemasteredInterleave(component.payload));
  return exactAvsComponentGpuConfig(component) ? { eligible: true } : null;
}

/** Reuses the existing exact kernels inside the resident list/feedback scheduler. */
export function compileRemasteredSharedEffect(
  device: GPUDevice, graph: PackedAvsGpuFrameGraph, component: AvsComponent,
  width: number, height: number, states: RemasteredSharedEffectState,
): RemasteredSharedEffect | null {
  const assessment = assessRemasteredSharedEffect(component);
  if (!assessment) return null;
  if (!assessment.eligible) throw new Error(assessment.reason);
  if (disabledFade(component)) return { pass: null };
  if (!component.apeId && component.effectId === 30) {
    let state = states.mosaics.get(component.path);
    if (!state) { state = new RemasteredMosaicState(component); states.mosaics.set(component.path, state); }
    if (!state.config.enabled) return { pass: null };
    const pass = new RemasteredMosaicGpuPass(device, component, width, height, state);
    return { pass, update: audio => pass.update(audio) };
  }
  if (!component.apeId && component.effectId === 28) {
    if (!decodeAvsText(component.payload).enabled) return { pass: null };
    let state = states.texts.get(component.path);
    if (!state) { state = new RemasteredTextState(component); states.texts.set(component.path, state); }
    const pass = new RemasteredTextGpuPass(device, state, width, height);
    return { pass, update: audio => pass.update(audio) };
  }
  if (!component.apeId && component.effectId === 11) {
    let state = states.colorFades.get(component.path);
    if (!state) { state = new RemasteredColorFadeState(component); states.colorFades.set(component.path, state); }
    if (state.config.enabled === 0) return { pass: null };
    const pass = new RemasteredColorFadeGpuPass(device, state);
    return { pass, update: audio => pass.update(audio.beat) };
  }
  if (ape(component, AVS_COLOR_MAP_APE_ID)) {
    let state = states.colorMaps.get(component.path);
    if (!state) { state = new RemasteredColorMapState(component.payload, component.path); states.colorMaps.set(component.path, state); }
    const pass = new RemasteredColorMapGpuPass(device, state);
    return { pass, update: audio => pass.update(audio.beat) };
  }
  if (ape(component, AVS_CONVOLUTION_APE_ID)) {
    const config = decodeAvsConvolutionConfig(component.payload);
    return { pass: config.enabled ? new ExactAvsConvolutionGpuPass(device, config, width, height) : null };
  }
  if (ape(component, AVS_CHANNEL_SHIFT_APE_ID) && decodeAvsChannelShift(component.payload).randomizeOnBeat) {
    let state = states.channelShifts.get(component.path);
    if (!state) { state = new RemasteredChannelShiftState(component); states.channelShifts.set(component.path, state); }
    const pass = new RemasteredChannelShiftGpuPass(graph, state);
    return { pass, update: audio => pass.update(audio.beat) };
  }
  if (remasteredRotoBlitterIsStateful(component)) {
    let state = states.rotoBlitters.get(component.path);
    if (!state) { state = new RemasteredRotoBlitterState(component); states.rotoBlitters.set(component.path, state); }
    const pass = new RemasteredRotoBlitterGpuPass(device, state, width, height);
    return { pass, update: audio => pass.update(audio.beat) };
  }
  if (remasteredBlitterFeedbackIsStateful(component)) {
    let state = states.blitterFeedbacks.get(component.path);
    if (!state) { state = new RemasteredBlitterFeedbackState(component); states.blitterFeedbacks.set(component.path, state); }
    const pass = new RemasteredBlitterFeedbackGpuPass(device, state, width, height);
    return { pass, update: audio => pass.update(audio.beat) };
  }
  if (ape(component, AVS_ADD_BORDERS_APE_ID)) {
    const config = decodeAvsAddBorders(component.payload);
    return { pass: remasteredAddBordersActive(config) ? new RemasteredAddBordersGpuPass(device, config, width, height) : null };
  }
  if (!component.apeId && component.effectId === 20) {
    const enabled = component.payload.length < 4 || new DataView(component.payload.buffer, component.payload.byteOffset, component.payload.byteLength).getInt32(0, true) !== 0;
    if (!enabled) return { pass: null };
    const saved = states.waterHistories.get(component.path);
    const adopt = saved && saved.pixels === width * height ? saved.buffer : undefined;
    if (adopt) states.waterHistories.delete(component.path);
    const pass = new ExactAvsWaterGpuPass(device, component, width, height, adopt);
    // A history saved at another size is dropped the first time Water draws at this one.
    pass.onFirstRun = () => { const stale = states.waterHistories.get(component.path); if (stale) { stale.buffer.destroy(); states.waterHistories.delete(component.path); } };
    return { pass };
  }
  if (!component.apeId && component.effectId === 23) {
    let state = states.interleaves.get(component.path);
    if (!state) { state = new RemasteredInterleaveState(decodeRemasteredInterleave(component.payload)); states.interleaves.set(component.path, state); }
    const pass = new RemasteredInterleaveGpuPass(device, state);
    return { pass, update: audio => pass.update(audio.beat) };
  }
  return { pass: graph.compileExactPass(exactAvsComponentGpuConfig(component)!) };
}
function ape(component: AvsComponent, id: string): boolean { return component.apeId?.trim().toLowerCase() === id.toLowerCase(); }
function disabledFade(component: AvsComponent): boolean {
  return !component.apeId && component.effectId === 3 && component.payload.length >= 4
    && new DataView(component.payload.buffer, component.payload.byteOffset, component.payload.byteLength).getInt32(0,true) === 0;
}
