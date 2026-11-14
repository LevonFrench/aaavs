// Transitions v3, item 6 (docs/design/TRANSITIONS-V3.md section 6): the GPU crossfade of the show worker. A CPU check cannot run WebGL, so
// it pins what decides every pixel: the geometry (src/show/gpu-transition.ts gpuTransitionGeometry) is evaluated per pixel exactly as the
// fragment shader does, and compared with the Canvas2D path (AvsTransition.draw on the CPU raster double) for every GPU style, many
// progress values and odd sizes: pushes, wipes and Cut must pick the same source pixel everywhere, the dissolve the same weight. Plus the
// fallback rules (fx styles, show-owned styles, letterboxed output, ?opt=-gpuxfade) and the worker's hook lines. GPU pixels themselves are
// not measured here (software GL or a real GPU: see the handoff).
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Surface, idSource, rasterCanvasFactory, ID_OLD, ID_NEXT} from './mpc-transition-fx-raster.mjs';

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); checks++; };

const bundle = await build({stdin: {contents: `export { gpuTransitionGeometry, gpuTransitionSupported, GPU_TRANSITION_MODES } from './src/show/gpu-transition.ts'; export { AvsTransition, TRANSITION_META } from './src/mpc-transition.ts'; export { parseOpt, OPT_DEFAULTS } from './src/show/opt.ts';`,
  resolveDir: resolve('.'), loader: 'ts'}, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error'});
const G = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

/** The fragment shader, per pixel: returns the source id (old or next pixel index) or, for the dissolve, the pair and weight. */
function gpuPixel(g, x, y, w, h) {
  const old = (qx, qy) => ID_OLD + qy * w + qx, next = (qx, qy) => ID_NEXT + qy * w + qx;
  if (g.kind === 0) return old(x, y);
  if (g.kind === 1) return next(x, y);
  if (g.kind === 2) return {old: old(x, y), next: next(x, y), alpha: g.alpha};
  if (g.kind === 3) {
    const qx = x - g.dx, qy = y - g.dy;
    if (qx >= 0 && qx < w && qy >= 0 && qy < h) return old(qx, qy);
    const bx = g.dx !== 0 ? Math.sign(g.dx) * w : 0, by = g.dx !== 0 ? 0 : Math.sign(g.dy) * h;
    return next(qx + bx, qy + by);
  }
  const [x0, y0, x1, y1] = g.rect;
  return x >= x0 && x < x1 && y >= y0 && y < y1 ? next(x, y) : old(x, y);
}

const modes = [...G.GPU_TRANSITION_MODES].sort((a, b) => a - b);
eq(modes, [1, 2, 3, 4, 5, 10, 11, 12, 13, 15], 'the GPU styles: dissolve, the pushes, the wipes, Cut');
for (const mode of modes) ok(G.TRANSITION_META[mode].kind === 'classic' && G.TRANSITION_META[mode].calm, `${mode} is a classic per-pixel style`);
for (const mode of [0, 6, 7, 8, 9, 14, 16, 22, 24, 31, 32]) ok(!G.gpuTransitionSupported(mode), `style ${mode} keeps the Canvas2D path`);

for (const [w, h] of [[12, 8], [13, 9], [64, 36], [97, 55]]) for (const mode of modes) {
  const old = idSource(w, h, ID_OLD, 'old'), next = idSource(w, h, ID_NEXT, 'next');
  const transition = new G.AvsTransition(mode, {seed: 7, createCanvas: rasterCanvasFactory()});
  for (const progress of [-1, NaN, 0, 1e-9, .07, .2, .25, .3333, .5, .61, .75, .9, .999, 1, 1.5]) {
    const out = new Surface(w, h); transition.draw(out.getContext(), old, next, progress, w, h);
    const g = G.gpuTransitionGeometry(mode, progress, w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const want = gpuPixel(g, x, y, w, h), got = out.data[y * w + x];
      if (typeof want === 'number') { if (got !== want) assert.fail(`style ${mode} ${w}x${h} t=${progress} pixel ${x},${y}: canvas ${got}, gpu ${want}`); }
      else {
        // Canvas2D draws old, then next at globalAlpha t: the raster double records the blended value
        const expected = want.old * (1 - want.alpha) + want.next * want.alpha;
        if (Math.abs(got - expected) > 1e-6 * Math.max(1, expected)) assert.fail(`dissolve ${w}x${h} t=${progress} pixel ${x},${y}: canvas ${got}, gpu ${expected}`);
      }
    }
    checks++;
  }
}
eq(G.parseOpt(null).gpuxfade, true, 'the GPU crossfade is on by default'); eq(G.parseOpt('-gpuxfade').gpuxfade, false, '?opt=-gpuxfade restores the Canvas2D path');
eq(G.parseOpt('none').gpuxfade, false, '?opt=none turns it off with every other switch');

// the worker: the GPU path only for a resolved GPU style at the engine's own size, never for a show-owned style; Canvas2D otherwise
const worker = readFileSync(resolve('src/show-render.worker.ts'), 'utf8');
ok(/if \(!OPT\.gpuxfade \|\| !OPT\.direct \|\| width !== PW \|\| height !== PH \|\| clock\.transitionStyle !== undefined\) return null;/.test(worker), 'gpuFadeMode: switch, size and show-owned style gates');
ok(/resolveTransitionMode\(clock\.transitionMode \?\? 1, \(clock\.transitionSeed \?\? clock\.seed\) >>> 0,/.test(worker), 'the style resolves exactly as drawNervTransition resolves it (mode, seed, context)');
ok(/if \(w\.previous && gpuMode !== null\) \{[\s\S]{0,400}gpuFade\.hold\([\s\S]{0,200}gpuFade\.draw\(/.test(worker) && /\} else if \(w\.previous\) \{/.test(worker), 'the Canvas2D crossfade remains the fallback');
ok((worker.match(/gpuFade\.release\(\)/g) ?? []).length === 2, 'released when the worker parks and when the scale changes');
const legacy = readFileSync(resolve('src/nerv-legacy-render.ts'), 'utf8');
ok(/new AvsTransition\(mode,\{seed,createCanvas:\(\)=>new OffscreenCanvas\(1,1\),context:\{beatsTotal:beats,boundary,nervPair:true,reducedMotion:reduced\},smooth:true\}\)/.test(legacy), 'the Canvas2D path builds its style from the same mode, seed and context');
console.log(`GPU transition checks passed (${checks}): the GPU geometry equals the Canvas2D layout pixel for pixel for dissolve, pushes, wipes and Cut at four sizes and 15 progress values; fallbacks and hook lines.`);
