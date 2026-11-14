// Ported from bizarro/evangelion app/src/engine/spectrum.ts (MIT, Copyright (c) 2026 Giacomo Magnanini, Luis Bizarro; see THIRD-PARTY-NERV.txt).
// GPU copies of the analysis for shaders: the mel spectrogram and chroma (with their history, so a
// shader can read any time, e.g. a spectrogram terrain scrolling past), and the raw stereo waveform.
//
// Textures can't be taller than 16384 rows, so frames are packed ROWS_PER frames per texture row:
// frame f, band b lives at texel ((f % PACK) * bands + b, f / PACK). Use the GLSL helpers below,
// which do the unpacking and the interpolation:
//
//   const pass = new FSPass(`${SPECTRUM_GLSL}
//     uniform float t;
//     void main() { float e = melAt(t, vUv.x * 63.0); ... }`, { t: { value: 0 }, ...spectrumUniforms(this.ctx.spectrum) });
import * as THREE from 'three';
import { AudioData } from './audio.ts';

const PACK = 32; // frames per texture row
const WAVE_W = 4096;

export interface SpectrumTextures {
  mel: THREE.DataTexture;
  chroma: THREE.DataTexture;
  wave: THREE.DataTexture;
  frames: number;
  fps: number;
  bands: number;
  waveRate: number;
  waveFrames: number;
  /** AAAVS: media time of frame 0 and wave sample 0 (AudioData.origin). */
  origin: number;
  specInfo: THREE.Vector4;
  waveInfo: THREE.Vector2;
}

export function createSpectrumTextures(a: AudioData): SpectrumTextures {
  const F = Math.max(1, a.specFrames), M = a.MEL, S = M + 12, rows = Math.ceil(F / PACK);
  const mel = new Uint8Array(PACK * M * rows), chroma = new Uint8Array(PACK * 12 * rows);
  for (let f = 0; f < a.specFrames; f++) {
    const x = f % PACK, y = Math.floor(f / PACK);
    mel.set(a.spec.subarray(f * S, f * S + M), y * PACK * M + x * M);
    chroma.set(a.spec.subarray(f * S + M, f * S + S), y * PACK * 12 + x * 12);
  }
  const tex = (data: ArrayBufferView, w: number, h: number, format: THREE.PixelFormat, type: THREE.TextureDataType) => {
    const t = new THREE.DataTexture(data as any, w, h, format, type);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  };
  const wn = Math.max(1, a.wave.length >> 1), wrows = Math.ceil(wn / WAVE_W);
  const wave = new Float32Array(WAVE_W * wrows * 2);
  wave.set(a.wave);
  return {
    mel: tex(mel, PACK * M, rows, THREE.RedFormat, THREE.UnsignedByteType),
    chroma: tex(chroma, PACK * 12, rows, THREE.RedFormat, THREE.UnsignedByteType),
    wave: tex(wave, WAVE_W, wrows, THREE.RGFormat, THREE.FloatType),
    frames: F, fps: a.fps, bands: M, waveRate: a.waveRate, waveFrames: wn, origin: a.origin,
    specInfo:new THREE.Vector4(F,a.fps,M,a.origin),waveInfo:new THREE.Vector2(wn,a.waveRate),
  };
}

/**
 * AAAVS: copy changed analysis frames [f0, f1] and waveform samples [w0, w1] into the GPU copies (the live fallback
 * fills its analysis while it plays, see live.ts). The texture sizes never change, so uniforms stay valid.
 */
export function refreshSpectrumTextures(s: SpectrumTextures, a: AudioData, d: { f0: number; f1: number; w0: number; w1: number }) {
  const M = a.MEL, S = M + 12;
  const resized=a.specFrames>s.frames || (a.wave.length>>1)>s.waveFrames;
  if(a.specFrames>s.frames || (a.wave.length>>1)>s.waveFrames){
    const next=createSpectrumTextures(a);
    for(const key of ['mel','chroma','wave'] as const){s[key].dispose();s[key].image=next[key].image;s[key].clearUpdateRanges();s[key].needsUpdate=true;next[key].dispose();}
    s.frames=next.frames;s.waveFrames=next.waveFrames;s.specInfo.set(s.frames,s.fps,s.bands,s.origin);s.waveInfo.set(s.waveFrames,s.waveRate);
  }
  const mel = s.mel.image.data as Uint8Array, chroma = s.chroma.image.data as Uint8Array;
  for (let f = Math.max(0, d.f0); f <= Math.min(d.f1, s.frames - 1); f++) {
    const x = f % PACK, y = Math.floor(f / PACK);
    mel.set(a.spec.subarray(f * S, f * S + M), y * PACK * M + x * M);
    chroma.set(a.spec.subarray(f * S + M, f * S + S), y * PACK * 12 + x * 12);
  }
  const w0 = Math.max(0, d.w0), w1 = Math.min(d.w1, s.waveFrames - 1);
  if (w1 >= w0) (s.wave.image.data as Float32Array).set(a.wave.subarray(2 * w0, 2 * w1 + 2), 2 * w0);
  // Three r186's update ranges are component offsets and must stay inside one row.
  // New/resized textures need a full first upload. Subsequent live frames upload dirty rows only.
  const rows=(tex:THREE.DataTexture,first:number,last:number,stride:number)=>{
    if(last<first)return;
    if(!resized&&tex.version>1)for(let y=first;y<=last;y++)tex.addUpdateRange(y*stride,stride);
    tex.needsUpdate=true;
  };
  const f0=Math.max(0,d.f0),f1=Math.min(d.f1,s.frames-1);
  if(f1>=f0){rows(s.mel,Math.floor(f0/PACK),Math.floor(f1/PACK),PACK*M);rows(s.chroma,Math.floor(f0/PACK),Math.floor(f1/PACK),PACK*12);}
  if(w1>=w0)rows(s.wave,Math.floor(w0/WAVE_W),Math.floor(w1/WAVE_W),WAVE_W*2);
}

/** Uniforms for SPECTRUM_GLSL; spread into an FSPass / ShaderMaterial's uniforms. */
export function spectrumUniforms(s: SpectrumTextures) {
  return {
    uMel: { value: s.mel }, uChroma: { value: s.chroma }, uWave: { value: s.wave },
    uSpecInfo: { value: s.specInfo },
    uWaveInfo: { value: s.waveInfo },
  };
}

/**
 * GLSL helpers (include in the fragment source after GLSL_COMMON):
 *   float melAt(float t, float band)   mel energy 0..1 (per-band normalized dB: 0 = band floor, 1 = band peak) at song time t, band 0..63 (fractional ok)
 *   float melAvg(float t, float b0, float b1)  mean over bands [b0, b1] (integers, ≤ 16 bands wide is cheap)
 *   float chromaAt(float t, int k)     chroma bin k (0 = C .. 11 = B), 0..1
 *   vec2  waveAt(float t)              raw stereo sample (L, R) −1..1 at song time t
 */
export const SPECTRUM_GLSL = /* glsl */ `
uniform sampler2D uMel; uniform sampler2D uChroma; uniform sampler2D uWave;
uniform vec4 uSpecInfo; // frames, fps, bands, origin (media time of frame 0 and wave sample 0)
uniform vec2 uWaveInfo; // frames, rate
float melTexel(int f, int b) {
  int F = int(uSpecInfo.x), B = int(uSpecInfo.z);
  f = clamp(f, 0, F - 1); b = clamp(b, 0, B - 1);
  return texelFetch(uMel, ivec2((f % ${PACK}) * B + b, f / ${PACK}), 0).r;
}
float melAt(float t, float band) {
  float x = clamp((t - uSpecInfo.w) * uSpecInfo.y, 0.0, uSpecInfo.x - 1.001);
  int f = int(floor(x)); float ft = x - float(f);
  float bb = clamp(band, 0.0, uSpecInfo.z - 1.001);
  int b = int(floor(bb)); float fb = bb - float(b);
  float v0 = mix(melTexel(f, b), melTexel(f, b + 1), fb);
  float v1 = mix(melTexel(f + 1, b), melTexel(f + 1, b + 1), fb);
  return mix(v0, v1, ft);
}
float melAvg(float t, float b0, float b1) {
  float s = 0.0, n = 0.0;
  for (int i = 0; i < 64; i++) { float b = b0 + float(i); if (b > b1) break; s += melAt(t, b); n += 1.0; }
  return s / max(n, 1.0);
}
float chromaAt(float t, int k) {
  float x = clamp((t - uSpecInfo.w) * uSpecInfo.y, 0.0, uSpecInfo.x - 1.001);
  int f = int(floor(x)); float ft = x - float(f);
  int F = int(uSpecInfo.x);
  float a = texelFetch(uChroma, ivec2((f % ${PACK}) * 12 + k, f / ${PACK}), 0).r;
  int f1 = min(f + 1, F - 1);
  float b = texelFetch(uChroma, ivec2((f1 % ${PACK}) * 12 + k, f1 / ${PACK}), 0).r;
  return mix(a, b, ft);
}
vec2 waveTexel(int i) {
  i = clamp(i, 0, int(uWaveInfo.x) - 1);
  return texelFetch(uWave, ivec2(i % ${WAVE_W}, i / ${WAVE_W}), 0).rg;
}
vec2 waveAt(float t) {
  float x = clamp((t - uSpecInfo.w) * uWaveInfo.y, 0.0, uWaveInfo.x - 1.001);
  int i = int(floor(x));
  return mix(waveTexel(i), waveTexel(i + 1), x - float(i));
}
`;

/** AAAVS: free the GPU copies when the analysis is replaced. */
export function disposeSpectrumTextures(s: SpectrumTextures | undefined) {
  if (!s) return;
  s.mel.dispose(); s.chroma.dispose(); s.wave.dispose();
}
