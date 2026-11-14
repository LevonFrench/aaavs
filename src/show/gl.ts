// Ported from bizarro/evangelion app/src/engine/gl.ts (MIT, Copyright (c) 2026 Giacomo Magnanini, Luis Bizarro; see THIRD-PARTY-NERV.txt).
// GL plumbing on top of three.js: HDR render targets, fullscreen shader passes,
// a texture compositor and Canvas2D layers uploaded as textures.
import * as THREE from 'three';
import { GLSL_COMMON, rebuildGlslCommon } from './glsl/common.ts';
import { SCALE, setScaleValue } from './scale.ts';
import { createCanvas } from './canvas.ts';
import { PERF, perfAdd, perfBegin, perfEnd, perfNow, perfRegisterLayer } from '../perf-worker.ts';
import { OPT } from './opt.ts';

export { SCALE };
/** Logical canvas: scenes lay out in these px at every output scale. */
export const W = 1920;
export const H = 1080;
/** Physical (output) size: the logical canvas times SCALE (`?scale=2` → 3840x2160). */
export let PW = W * SCALE;
export let PH = H * SCALE;

/**
 * AAAVS: change the output scale for engines, passes, render targets and sprites built from now on (the preset worker
 * disposes its engine first and builds a new one; nothing built before follows). Shader text, PW/PH and the shared
 * GLSL are rebuilt here; everything else reads SCALE when it is constructed.
 */
export function setShowScale(s: number) {
  setScaleValue(s);
  PW = W * SCALE; PH = H * SCALE;
  rebuildGlslCommon();
}

/**
 * Supersampling shared across motion-blur sub-frames. Shaders that supersample internally with the
 * 4 rotated-grid taps (`rgss(k)`) take only tap `ssTap` when it is >= 0: the engine cycles the taps
 * over a frame's sub-frames (always a multiple of 4 of them), which averages to the same image for a
 * quarter of the shading cost. -1 (preview, single-sample stills): take all four.
 * Usage: `uniforms: { ssTap: SS_TAP }` and `${SS_TAP_GLSL}` in the shader, then
 * `for (int k = ssK0(); k < ssK1(); k++) col += shade(px + rgss(k)); col *= ssWeight();`
 */
export const SS_TAP: THREE.IUniform<number> = { value: -1 };
/** GLSL: the ssTap uniform, and loop bounds and weight for the taps this sub-frame takes. */
export const SS_TAP_GLSL = /* glsl */ `
uniform int ssTap;
int ssK0() { return ssTap < 0 ? 0 : ssTap; }
int ssK1() { return ssTap < 0 ? 4 : ssTap + 1; }
float ssWeight() { return ssTap < 0 ? 0.25 : 1.0; }`;

const RT_SCALE = new WeakMap<THREE.WebGLRenderTarget, number>();
/** Physical px per logical px of a render target made by makeRT (1 for other targets; SCALE for the canvas). */
export function rtScale(rt: THREE.WebGLRenderTarget | null) { return rt ? RT_SCALE.get(rt) ?? 1 : SCALE; }

/**
 * HDR render target. `w`,`h` are LOGICAL px: the target is allocated at w*SCALE x h*SCALE
 * (pass `pxScale: 1` for data-sized targets whose resolution must not follow the output scale).
 */
export function makeRT(w = W, h = H, opts: Partial<THREE.RenderTargetOptions> & { pxScale?: number } = {}) {
  const { pxScale = SCALE, ...o } = opts;
  const rt = new THREE.WebGLRenderTarget(Math.max(1, Math.round(w * pxScale)), Math.max(1, Math.round(h * pxScale)), {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    ...o,
  });
  RT_SCALE.set(rt, pxScale);
  return rt;
}

const FS_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

let fsGeom: THREE.BufferGeometry | null = null;
function fullscreenGeometry() {
  if (!fsGeom) {
    fsGeom = new THREE.BufferGeometry();
    fsGeom.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  }
  return fsGeom;
}

/**
 * A fullscreen fragment-shader pass. Write `frag` as the body of a GLSL ES 3.0 shader that
 * declares its own uniforms and `void main()` writing `fragColor`. `vUv` (0..1) is provided,
 * and GLSL_COMMON (noise, hashes, sdf, palette, hatch helpers) is prepended.
 */
export class FSPass {
  mat: THREE.RawShaderMaterial;
  mesh: THREE.Mesh;
  scene = new THREE.Scene();
  cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  constructor(frag: string, uniforms: Record<string, THREE.IUniform> = {}, opts: { blending?: THREE.Blending; transparent?: boolean } = {}) {
    this.mat = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: `precision highp float;\nin vec3 position;\n${FS_VERT}`,
      fragmentShader: `precision highp float;\nprecision highp int;\nin vec2 vUv;\nout vec4 fragColor;\n${GLSL_COMMON}\n${frag}`,
      uniforms,
      depthTest: false,
      depthWrite: false,
      blending: opts.blending ?? THREE.NoBlending,
      transparent: opts.transparent ?? false,
    });
    this.mesh = new THREE.Mesh(fullscreenGeometry(), this.mat);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }
  get u() { return this.mat.uniforms; }
  render(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget | null, clear = false) {
    renderer.setRenderTarget(target);
    if (clear) renderer.clear();
    renderer.render(this.scene, this.cam);
  }
}

export type BlendMode = 'normal' | 'add' | 'screen' | 'multiply' | 'max' | 'replace';

/** Draws a texture over a target with a blend mode, opacity, tint and optional UV transform. */
export class Compositor {
  private passes = new Map<BlendMode, FSPass>();
  private frag = /* glsl */ `
    uniform sampler2D tex; uniform float opacity; uniform vec3 tint; uniform vec4 uvXform; uniform bool premult;
    void main() {
      vec2 uv = (vUv - 0.5) * uvXform.xy + 0.5 + uvXform.zw;
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) discard;
      vec4 c = texture(tex, uv);
      c.rgb *= tint;
      if (premult) c.rgb *= c.a;
      fragColor = vec4(c.rgb, c.a) * opacity;
    }`;
  private get(mode: BlendMode) {
    let p = this.passes.get(mode);
    if (!p) {
      const u = { tex: { value: null }, opacity: { value: 1 }, tint: { value: new THREE.Vector3(1, 1, 1) }, uvXform: { value: new THREE.Vector4(1, 1, 0, 0) }, premult: { value: true } };
      p = new FSPass(this.frag, u, { blending: THREE.CustomBlending, transparent: true });
      const m = p.mat;
      m.blendEquation = THREE.AddEquation;
      if (mode === 'normal') { m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor; m.blendSrcAlpha = THREE.OneFactor; m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor; }
      if (mode === 'add') { m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneFactor; m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor; }
      if (mode === 'screen') { m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneMinusSrcColorFactor; m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor; }
      if (mode === 'multiply') { m.blendSrc = THREE.DstColorFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor; m.blendSrcAlpha = THREE.ZeroFactor; m.blendDstAlpha = THREE.OneFactor; }
      if (mode === 'max') { m.blendEquation = THREE.MaxEquation; m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneFactor; }
      if (mode === 'replace') { m.blending = THREE.NoBlending; }
      this.passes.set(mode, p);
    }
    return p;
  }
  /**
   * uvScale >1 zooms out (texture appears smaller), offset shifts in UV units.
   * For 'multiply' the texture should be a white-background image (premult off).
   */
  draw(renderer: THREE.WebGLRenderer, tex: THREE.Texture, target: THREE.WebGLRenderTarget | null, o: { mode?: BlendMode; opacity?: number; tint?: [number, number, number]; scale?: [number, number]; offset?: [number, number]; premult?: boolean } = {}) {
    const t0 = PERF.on ? perfBegin() : 0;
    const p = this.get(o.mode ?? 'normal');
    p.u.tex!.value = tex;
    p.u.opacity!.value = o.opacity ?? 1;
    (p.u.tint!.value as THREE.Vector3).set(...(o.tint ?? [1, 1, 1]));
    (p.u.uvXform!.value as THREE.Vector4).set(o.scale?.[0] ?? 1, o.scale?.[1] ?? 1, o.offset?.[0] ?? 0, o.offset?.[1] ?? 0);
    p.u.premult!.value = o.premult ?? o.mode !== 'multiply';
    p.render(renderer, target);
    if (PERF.on) perfEnd('comp.draw', t0);
  }
}

/**
 * Make a 2D context draw in logical px on a backing store `s` times larger: a base transform of
 * `s`, and setTransform/resetTransform/getTransform, shadowBlur/shadowOffsetX/Y and `filter` px
 * lengths (which ignore the CTM) patched to work in logical px. Text, lineWidth, letterSpacing and
 * dashes follow the CTM by themselves. getImageData/putImageData still work in backing-store px.
 */
export function scaleContext2D(c: CanvasRenderingContext2D, s: number) {
  if (s === 1) return c;
  // AAAVS: the context may be an OffscreenCanvasRenderingContext2D (worker): patch against its own prototype
  const proto = Object.getPrototypeOf(c) as CanvasRenderingContext2D;
  const setT = proto.setTransform as (this: CanvasRenderingContext2D, a: number, b: number, c: number, d: number, e: number, f: number) => void;
  const getT = proto.getTransform;
  c.setTransform = function (this: CanvasRenderingContext2D, a?: number | DOMMatrix2DInit, b?: number, cc?: number, d?: number, e?: number, f?: number) {
    if (typeof a === 'number') return setT.call(this, a * s, b! * s, cc! * s, d! * s, e! * s, f! * s);
    const m = new DOMMatrix([(a?.a ?? a?.m11 ?? 1), (a?.b ?? a?.m12 ?? 0), (a?.c ?? a?.m21 ?? 0), (a?.d ?? a?.m22 ?? 1), (a?.e ?? a?.m41 ?? 0), (a?.f ?? a?.m42 ?? 0)]);
    return setT.call(this, m.a * s, m.b * s, m.c * s, m.d * s, m.e * s, m.f * s);
  } as CanvasRenderingContext2D['setTransform'];
  c.resetTransform = function (this: CanvasRenderingContext2D) { setT.call(this, s, 0, 0, s, 0, 0); };
  c.getTransform = function (this: CanvasRenderingContext2D) {
    const m = getT.call(this);
    return new DOMMatrix([m.a / s, m.b / s, m.c / s, m.d / s, m.e / s, m.f / s]);
  };
  for (const k of ['shadowBlur', 'shadowOffsetX', 'shadowOffsetY'] as const) {
    const d = Object.getOwnPropertyDescriptor(proto, k)!;
    Object.defineProperty(c, k, { configurable: true, get() { return d.get!.call(this) / s; }, set(v: number) { d.set!.call(this, v * s); } });
  }
  const fd = Object.getOwnPropertyDescriptor(proto, 'filter')!;
  const px = (v: string, k: number) => v.replace(/(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)px/gi, (_, n: string) => `${+n * k}px`);
  Object.defineProperty(c, 'filter', { configurable: true, get() { return px(fd.get!.call(this), 1 / s); }, set(v: string) { fd.set!.call(this, px(String(v), s)); } });
  setT.call(c, s, 0, 0, s, 0, 0);
  return c;
}

/** Owner tag for layers constructed right now (set by the engine around a synchronous scene constructor; names profiler stages only). */
let layerOwner = '', layerSeq = 0, anonLayers = 0;
export function setLayerOwner(owner: string) { layerOwner = owner; layerSeq = 0; }

/**
 * AAAVS: how a Layer2D reaches the GPU (docs/perf/GPU-FINDINGS-2026-09-30.md, "ROOT CAUSE").
 * Uploading a GPU-backed canvas straight into an sRGB texture takes a CPU round trip on ANGLE D3D11 (Windows' default WebGL
 * backend): ~45 ms per 1080p frame. So the canvas is uploaded into an RGBA8 staging texture (the GPU copy path) and one
 * fullscreen pass decodes it into an sRGB render target. The hardware re-encodes on write, so the target holds the same bytes the
 * direct upload produced, and every consumer samples it exactly as before (same format, filtering and decode).
 * `?layerUpload=srgb` on the worker URL restores the direct upload (A/B); layers built before an engine registers its renderer
 * (setLayerRenderer) also use it.
 */
let layerRenderer: THREE.WebGLRenderer | null = null;
export function setLayerRenderer(renderer: THREE.WebGLRenderer | null) { layerRenderer = renderer; }
const LAYER_UPLOAD = (() => { try { return new URLSearchParams(globalThis.location?.search ?? '').get('layerUpload'); } catch { return null; } })();
const DIRECT_LAYER_UPLOAD = LAYER_UPLOAD === 'srgb';

/**
 * AAAVS (performance phase 2): the byte-exact staged upload (default; `?layerUpload=staged` selects the plain staged decode above).
 * The only step of the staged path that is not exact is the canvas unpremultiply: Chromium's direct sRGB upload and its RGBA8 copy
 * round a few (value, alpha) pairs differently (tools/bench-shows.mjs --unpremul-probe: 1764 of 196608 channel bytes in SwiftShader),
 * and no textbook formula reproduces the direct one. It depends only on (premultiplied value, alpha), so it is measured once per
 * context: a canvas holding every pair goes through the direct upload, and the result becomes a 256x256 table. Frames are then
 * uploaded premultiplied (a plain copy of the canvas bytes) and unpremultiplied through the table in the decode pass, which yields the
 * direct upload's bytes on the machine it runs on. If the table cannot be built consistently, layers use the plain staged decode.
 */
const unpremulTables = new WeakMap<THREE.WebGLRenderer, THREE.DataTexture | null>();
function unpremulTable(r: THREE.WebGLRenderer): THREE.DataTexture | null {
  if (unpremulTables.has(r)) return unpremulTables.get(r)!;
  let table: THREE.DataTexture | null = null;
  try { table = measureUnpremul(r.getContext() as WebGL2RenderingContext); } catch { table = null; }
  unpremulTables.set(r, table);
  return table;
}
function measureUnpremul(gl: WebGL2RenderingContext): THREE.DataTexture | null {
  // every (value, alpha) pair, stored premultiplied by the canvas, drawn into a second canvas like the layers' own drawing
  const src = new OffscreenCanvas(256, 256), img = new ImageData(256, 256);
  for (let a = 0; a < 256; a++) for (let v = 0; v < 256; v++) { const i = (a * 256 + v) * 4; img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = 255 - v; img.data[i + 3] = a; }
  src.getContext('2d')!.putImageData(img, 0, 0);
  const probe = new OffscreenCanvas(256, 256);
  probe.getContext('2d')!.drawImage(src, 0, 0);
  // raw GL outside three.js: every binding and pixel-store value touched is saved and restored, so three's state cache stays valid
  const saved = {
    unit: gl.getParameter(gl.ACTIVE_TEXTURE) as number, tex: gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null,
    read: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null,
    flip: gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) as boolean, premul: gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) as boolean,
    conv: gl.getParameter(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL) as number, align: gl.getParameter(gl.UNPACK_ALIGNMENT) as number,
    pack: gl.getParameter(gl.PACK_ALIGNMENT) as number,
  };
  const read = (internal: number, premultiply: boolean) => {
    const t = gl.createTexture(), fb = gl.createFramebuffer(), out = new Uint8Array(256 * 256 * 4);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internal, 256, 256);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4); gl.pixelStorei(gl.PACK_ALIGNMENT, 4);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, probe);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, out); // an sRGB attachment reads back its stored bytes
    gl.deleteFramebuffer(fb); gl.deleteTexture(t);
    return out;
  };
  let direct: Uint8Array, premul: Uint8Array;
  try {
    gl.activeTexture(gl.TEXTURE0);
    direct = read(gl.SRGB8_ALPHA8, false);
    premul = read(gl.RGBA8, true);
  } finally {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, saved.read);
    gl.bindTexture(gl.TEXTURE_2D, saved.tex); gl.activeTexture(saved.unit);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, saved.flip); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, saved.premul);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, saved.conv); gl.pixelStorei(gl.UNPACK_ALIGNMENT, saved.align); gl.pixelStorei(gl.PACK_ALIGNMENT, saved.pack);
  }
  const table = new Uint8Array(256 * 256), known = new Uint8Array(256 * 256);
  for (let i = 0; i < direct.length; i += 4) {
    const a = premul[i + 3]!;
    if (direct[i + 3] !== a) return null; // alpha must pass through unchanged
    for (let c = 0; c < 3; c++) {
      const k = a * 256 + premul[i + c]!, u = direct[i + c]!;
      if (known[k] && table[k] !== u) return null; // not a function of (value, alpha): keep the plain staged decode
      table[k] = u; known[k] = 1;
    }
  }
  for (let k = 0; k < table.length; k++) if (!known[k]) { const a = k >> 8, p = k & 255; table[k] = a ? Math.min(255, Math.round(p * 255 / a)) : 0; }
  const tex = new THREE.DataTexture(table, 256, 256, THREE.RedFormat, THREE.UnsignedByteType);
  tex.minFilter = tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  tex.userData.shared = true; // one per context, used by every layer: never released with a scene (engine.ts releaseSceneGpu)
  return tex;
}
let exactDecodePass: FSPass | null = null;
function exactDecodePass_() {
  exactDecodePass ??= new FSPass(/* glsl */ `
    uniform sampler2D src; uniform sampler2D table;
    void main() {
      vec4 c = texelFetch(src, ivec2(gl_FragCoord.xy), 0);   // premultiplied canvas bytes
      ivec4 b = ivec4(c * 255.0 + 0.5);
      vec3 u = vec3(texelFetch(table, ivec2(b.r, b.a), 0).r, texelFetch(table, ivec2(b.g, b.a), 0).r, texelFetch(table, ivec2(b.b, b.a), 0).r);
      vec3 lo = u / 12.92, hi = pow((u + 0.055) / 1.055, vec3(2.4));
      fragColor = vec4(mix(hi, lo, vec3(lessThanEqual(u, vec3(0.04045)))), c.a);
    }`, { src: { value: null }, table: { value: null } });
  return exactDecodePass;
}
let decodePass: FSPass | null = null;
function srgbDecodePass() {
  // exact piecewise sRGB EOTF from the 8-bit staging texels (nearest-sampled 1:1); alpha passes through
  decodePass ??= new FSPass(/* glsl */ `
    uniform sampler2D src;
    void main() {
      vec4 c = texelFetch(src, ivec2(gl_FragCoord.xy), 0);
      vec3 lo = c.rgb / 12.92, hi = pow((c.rgb + 0.055) / 1.055, vec3(2.4));
      fragColor = vec4(mix(hi, lo, vec3(lessThanEqual(c.rgb, vec3(0.04045)))), c.a);
    }`, { src: { value: null } });
  return decodePass;
}

/**
 * A 1920x1080 (logical) Canvas2D surface uploaded as an sRGB texture (decoded to linear when sampled).
 * Draw in CSS pixels with origin top-left. Call `upload()` after drawing each frame.
 * The backing canvas is SCALE times larger (`canvas.width` = w*SCALE); the context is pre-scaled
 * (see scaleContext2D), so drawing code works in logical px at every output scale.
 */
export class Layer2D {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  /** What consumers sample: the staged sRGB render target's texture, or the canvas texture itself (direct upload). */
  texture: THREE.Texture;
  /** Profiler name (layer.<id>.draw / .upload): <plate>#<n> at construction, renamed to <plate>.<field> by the engine. Has no effect on drawing. */
  id: string;
  private drawStart = -1;
  private drawFrame = -1;
  /** `scale`: backing px per drawing px (default SCALE; pass 1 for a deliberately low-res layer, e.g. a soft glow). */
  /** Staged upload (see setLayerRenderer): the RGBA8 texture the canvas is copied into, and the sRGB target consumers sample. */
  private staging: THREE.CanvasTexture | null = null;
  private target: THREE.WebGLRenderTarget | null = null;
  /** The measured unpremultiply table of the byte-exact staged upload (null: plain staged decode). */
  private table: THREE.DataTexture | null = null;
  /** AAAVS (performance, OPT.layer1x, off by default: it changes pixels): layers built with the default scale keep a 1920x1080 backing store
   *  at output scales above 1 (4K renders their Canvas2D at a quarter of the pixels: raster, upload and decode; sampled upscaled). */
  constructor(public w = W, public h = H, scale = OPT.layer1x ? Math.min(SCALE, 1) : SCALE) {
    this.id = layerOwner ? `${layerOwner}#${layerSeq++}` : `layer#${anonLayers++}`;
    this.canvas = createCanvas(Math.round(w * scale), Math.round(h * scale));
    this.ctx = scaleContext2D(this.canvas.getContext('2d')!, scale);
    const upload = new THREE.CanvasTexture(this.canvas);
    upload.generateMipmaps = false;
    upload.flipY = true;
    if (layerRenderer && !DIRECT_LAYER_UPLOAD) {
      upload.colorSpace = THREE.NoColorSpace;
      upload.minFilter = upload.magFilter = THREE.NearestFilter;
      this.table = LAYER_UPLOAD === 'staged' ? null : unpremulTable(layerRenderer);
      if (this.table) upload.premultiplyAlpha = true; // the canvas bytes as stored; the decode pass unpremultiplies through the table
      this.staging = upload;
      this.target = new THREE.WebGLRenderTarget(this.canvas.width, this.canvas.height, {
        type: THREE.UnsignedByteType, format: THREE.RGBAFormat, colorSpace: THREE.SRGBColorSpace,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: false,
      });
      this.texture = this.target.texture;
    } else {
      upload.colorSpace = THREE.SRGBColorSpace;
      upload.minFilter = THREE.LinearFilter;
      this.texture = upload;
    }
    perfRegisterLayer(this.canvas, this);
  }
  clear(color?: string) {
    if (PERF.on && (this.drawStart < 0 || this.drawFrame !== PERF.frame)) { this.drawStart = perfNow(); this.drawFrame = PERF.frame; }
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.filter = 'none';
    c.shadowBlur = 0;
    if (color) { c.fillStyle = color; c.fillRect(0, 0, this.w, this.h); }
    else c.clearRect(0, 0, this.w, this.h);
  }
  upload() {
    if (PERF.on && this.drawStart >= 0 && this.drawFrame === PERF.frame) {
      // the draw span: first clear() of this frame to this call (Canvas2D command recording; the raster is flushed by the texture upload)
      const d = perfNow() - this.drawStart;
      perfAdd(`layer.${this.id}.draw`, d); perfAdd('canvas2d.draw', d);
    }
    this.drawStart = -1;
    if (!this.staging || !this.target || !layerRenderer) { this.texture.needsUpdate = true; return this.texture; }
    this.staging.needsUpdate = true;
    const r = layerRenderer, prev = r.getRenderTarget(), pass = this.table ? exactDecodePass_() : srgbDecodePass();
    pass.u.src!.value = this.staging;
    if (this.table) pass.u.table!.value = this.table;
    pass.render(r, this.target);
    r.setRenderTarget(prev);
    return this.texture;
  }
}

/** Clear a render target to a linear colour. */
export function clearRT(renderer: THREE.WebGLRenderer, rt: THREE.WebGLRenderTarget | null, rgb: [number, number, number] = [0, 0, 0], a = 1) {
  const prev = renderer.getClearColor(new THREE.Color()).clone();
  const prevA = renderer.getClearAlpha();
  renderer.setRenderTarget(rt);
  renderer.setClearColor(new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2], THREE.LinearSRGBColorSpace), a);
  renderer.clear(true, true, true);
  renderer.setClearColor(prev, prevA);
}
