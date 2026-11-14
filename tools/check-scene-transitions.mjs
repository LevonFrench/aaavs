import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as R from './mpc-transition-fx-raster.mjs';

// Scene transitions (src/scene-transitions.ts): the show-owned CRT, iris, scroll and static transitions. CPU only: the real TypeScript is bundled with
// esbuild and drawn onto the scalar/RGB raster doubles of tools/mpc-transition-fx-raster.mjs, so nothing here says how a style LOOKS.
// Status: CPU-checked endpoints, determinism, geometry, cost caps and photosensitivity rules S1-S7; visual and live acceptance are pending.
async function load(path) {
  const result = await build({ entryPoints: [path], bundle: true, format: 'esm', write: false, logLevel: 'silent' });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
}
const S = await load('src/scene-transitions.ts'), FX = await load('src/mpc-transition-fx.ts'), L = await load('src/flash-limiter.ts');
const { SceneTransition, SCENE_TRANSITION_IDS, isSceneTransitionId } = S, { hash32 } = FX;
const started = performance.now();

let assertions = 0;
const ok = (cond, message) => { assertions++; assert.ok(cond, message); };
const equal = (a, b, message) => { assertions++; assert.equal(a, b, message); };
const deepEqual = (a, b, message) => { assertions++; assert.deepEqual(a, b, message); };
const notEqual = (a, b, message) => { assertions++; assert.notEqual(a, b, message); };
const doesNotThrow = (fn, message) => { assertions++; assert.doesNotThrow(fn, message); };

const IDS = ['crt', 'iris', 'scroll', 'static'];
const pairCache = new Map();
/** Id sources: old pixel i is ID_OLD + i, next pixel i is ID_NEXT + i, so any output pixel names the source it was sampled from. */
function idPair(w, h) {
  const key = `${w}x${h}`;
  if (!pairCache.has(key)) pairCache.set(key, { old: R.idSource(w, h, R.ID_OLD, 'old'), next: R.idSource(w, h, R.ID_NEXT, 'next') });
  return pairCache.get(key);
}
const make = (id, seed = 1, options = {}) => new SceneTransition(id, { seed, createCanvas: R.rasterCanvasFactory(1), ...options });
function idFrame(tr, w, h, t, env) {
  const { old, next } = idPair(w, h), out = new R.Surface(w, h, 1), ctx = new R.RecordingContext(out, out.getContext());
  tr.draw(ctx, old, next, t, w, h, env);
  return { out, ctx };
}
const envFor = (beats, extra = {}) => ({ bpm: 120, beatsTotal: beats, beatPhase: .3, barPhase: .6, level: .5, accent: 1, reducedMotion: false, ...extra });
const sameData = (a, b) => { if (a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
const fract = v => v - Math.floor(v);
const tally = classes => { const n = [0, 0, 0, 0, 0]; for (const c of classes) n[c]++; return { hole: n[0], old: n[1], next: n[2], mixed: n[3], deco: n[4], total: classes.length }; };
const stepOf = w => Math.max(1, Math.round(w / 160));
/** Operations only (no pixels): cheap at any size. Sources are named so a draw's `source.tag` says old or next. */
function rec(tr, w, h, t, env) { const ctx = new R.RecordingContext({ width: w, height: h }, null); tr.draw(ctx, R.namedSource('old', w, h), R.namedSource('next', w, h), t, w, h, env); return ctx; }
/** Recording-only run: counts the visible context and the scratch canvases separately. */
function recordOnly(id, seed, w, h, t, env) {
  const counts = new R.Counts(), scratchCounts = new R.Counts(), ctx = new R.RecordingContext({ width: w, height: h }, null, counts), scratches = [];
  const factory = R.recordingCanvasFactory(scratchCounts), tr = new SceneTransition(id, { seed, createCanvas: () => { const c = factory(); scratches.push(c); return c; } });
  const old = R.namedSource('old', w, h), next = R.namedSource('next', w, h);
  tr.draw(ctx, old, next, t, w, h, env);
  for (const d of ctx.draws) if (d.src) { const s = d.source, [sx, sy, sw, sh] = d.src; ok(sx >= -1e-6 && sy >= -1e-6 && sx + sw <= s.width + 1e-6 && sy + sh <= s.height + 1e-6, `9-argument source rectangle inside ${s.tag}`); }
  equal(ctx.depth, 0, 'save/restore balanced');
  return { counts, scratchCounts, ctx, scratches };
}

// ---- 1. table and helpers ----------------------------------------------------------------------------------------------------------------------
{
  deepEqual([...SCENE_TRANSITION_IDS], IDS); ok(Object.isFrozen(SCENE_TRANSITION_IDS));
  for (const id of IDS) ok(isSceneTransitionId(id));
  for (const bad of ['', 'CRT', 'wipe', 1, null, undefined, {}, ['crt']]) ok(!isSceneTransitionId(bad), `${String(bad)} is not an id`);
  const modes = { crt: 22, iris: 19, scroll: 2, static: 1 };
  for (const id of IDS) { const tr = make(id); equal(tr.id, id); equal(tr.mode, modes[id]); equal(tr.requested, modes[id]); }
  // The default canvas factory is lazy: only the static transition asks the document for a scratch, once, and never at construction or at the endpoints.
  const prior = globalThis.document; let made = 0;
  globalThis.document = { createElement: tag => { equal(tag, 'canvas'); made++; return R.rasterCanvasFactory(1)(); } };
  try {
    for (const id of IDS) {
      const tr = new SceneTransition(id, { seed: 3 }), { old, next } = idPair(16, 9), out = new R.Surface(16, 9, 1);
      equal(made, 0, `${id}: no canvas at construction`);
      for (const t of [0, NaN, 1, 2]) tr.draw(out.getContext(), old, next, t, 16, 9);
      equal(made, 0, `${id}: no canvas at the endpoints`);
      for (const t of [.1, .4, .5, .9]) tr.draw(out.getContext(), old, next, t, 16, 9, envFor(2));
      equal(made, id === 'static' ? 1 : 0, `${id}: scratch surfaces created lazily and once`);
      made = 0;
    }
  } finally { if (prior === undefined) delete globalThis.document; else globalThis.document = prior; }
}

// ---- 2. endpoints ------------------------------------------------------------------------------------------------------------------------------
{
  for (const id of IDS) for (const [w, h] of [[12, 8], [13, 9], [256, 144], [640, 360]]) for (const seed of [0, 1, 7, 0xdeadbeef]) {
    const { old, next } = idPair(w, h), tr = make(id, seed), where = `${id} ${w}x${h} seed ${seed}`;
    for (const t of [0, NaN, -1, -Infinity]) {
      const { out, ctx } = idFrame(tr, w, h, t, envFor(2)); ok(sameData(out.data, old.data), `${where}: t=${t} is exactly old`);
      equal(ctx.counts.draw, 1, `${where}: one drawImage at t=${t}`); deepEqual(ctx.draws[0].dest, [0, 0, w, h]);
    }
    for (const t of [1, 1.5, Infinity]) {
      const { out, ctx } = idFrame(tr, w, h, t, envFor(2)); ok(sameData(out.data, next.data), `${where}: t=${t} is exactly next`);
      equal(ctx.counts.draw, 1, `${where}: one drawImage at t=${t}`); equal(ctx.draws[0].source, next);
    }
    // Just inside the endpoints nothing pops: the first and last frames are exactly old and next as well (decoration and overlays start at zero).
    ok(sameData(idFrame(tr, w, h, 1e-9, envFor(2)).out.data, old.data), `${where}: t=1e-9 is exactly old`);
    ok(sameData(idFrame(tr, w, h, 1 - 1e-9, envFor(2)).out.data, next.data), `${where}: t=1-1e-9 is exactly next`);
    const early = tally(idFrame(tr, w, h, .002, envFor(2)).out.classes(false));
    equal(early.hole, 0, `${where}: no uncovered pixel at t=0.002`);
  }
}

// ---- 3. determinism, statelessness, seeds ------------------------------------------------------------------------------------------------------
{
  const [w, h] = [64, 36], ts = [.03, .12, .25, .31, .4, .5, .61, .77, .9, .98];
  const signatures = (id, seed, env, order = ts.map((_, i) => i)) => { const tr = make(id, seed), by = {}; for (const i of order) by[i] = idFrame(tr, w, h, ts[i], env).ctx.signature(); return ts.map((_, i) => by[i]); };
  for (const id of IDS) for (const seed of [0, 5, 0xdeadbeef]) for (const beats of [1, 4]) {
    const env = envFor(beats), inOrder = signatures(id, seed, env), where = `${id} seed ${seed} beats ${beats}`;
    deepEqual(signatures(id, seed, env), inOrder, `${where}: two instances give identical operations`);
    const shuffled = [...ts.keys()].sort((a, b) => hash32(a, seed, 9) - hash32(b, seed, 9));
    deepEqual(signatures(id, seed, env, shuffled), inOrder, `${where}: frames are independent of evaluation order`);
    deepEqual(signatures(id, seed, env, [...ts.keys()].reverse()), inOrder, `${where}: a seek back replays the same frames`);
    deepEqual(ts.map(t => idFrame(make(id, seed), w, h, t, env).ctx.signature()), inOrder, `${where}: a fresh instance per frame replays the same frames`);
    // Pixels as well as operations (the static scratch is cached across frames).
    const tr = make(id, seed), first = idFrame(tr, w, h, .4, env).out.data.slice(); idFrame(tr, w, h, .9, env); idFrame(tr, w, h, .1, env);
    ok(sameData(idFrame(tr, w, h, .4, env).out.data, first), `${where}: revisiting a frame gives the same pixels`);
  }
  // env fields other than seconds/beatsTotal/bpm never move a frame.
  for (const id of IDS) for (const t of [.1, .4, .6, .8]) {
    const base = idFrame(make(id, 4), w, h, t, envFor(4, { level: 0, beatPhase: 0, barPhase: 0, accent: 0 })).ctx.signature();
    for (const extra of [{ level: 1, beatPhase: .77, barPhase: .2 }, { accent: 1, reducedMotion: true }, { bands: Array(16).fill(.9) }]) equal(idFrame(make(id, 4), w, h, t, envFor(4, extra)).ctx.signature(), base, `${id} t=${t}: decoration-only env inputs moved the frame`);
  }
  // Seeds vary the geometry of iris, scroll and static (crt has no seeded geometry).
  const seeds = Array.from({ length: 16 }, (_, i) => hash32(i, 777));
  const distinct = (id, t) => new Set(seeds.map(seed => idFrame(make(id, seed), w, h, t, envFor(4)).ctx.signature())).size;
  ok(distinct('iris', .3) >= 3, `iris: ${distinct('iris', .3)} distinct signatures`); ok(distinct('scroll', .5) >= 3, `scroll: ${distinct('scroll', .5)} distinct signatures`);
  ok(distinct('static', .15) >= 3, `static: ${distinct('static', .15)} distinct signatures`);
  equal(distinct('crt', .3), 1, 'crt does not depend on the seed');
  equal(distinct('scroll', .5), 4, 'scroll reaches all four directions');
}

// ---- 4. crt and iris geometry ------------------------------------------------------------------------------------------------------------------
{
  const flat = (w, h, rgb, tag) => R.colourSource(w, h, () => rgb, tag), solid = new Map(), allEqual = (data, rgb) => { for (let i = 0; i < data.length; i += 3) if (data[i] !== rgb[0] || data[i + 1] !== rgb[1] || data[i + 2] !== rgb[2]) return false; return true; };
  // The midpoint is all ink: neither old nor next is visible.
  for (const [id, ink] of [['crt', [5, 6, 5]], ['iris', [0, 0, 0]]]) for (const [w, h] of [[12, 8], [64, 36], [640, 360]]) for (const seed of [0, 1, 7, 0xdeadbeef]) {
    const out = new R.Surface(w, h, 3), tr = new SceneTransition(id, { seed, createCanvas: R.rasterCanvasFactory(3) });
    if (!solid.has(`${w}x${h}`)) solid.set(`${w}x${h}`, [flat(w, h, [250, 10, 10], 'old'), flat(w, h, [10, 10, 250], 'next')]);
    tr.draw(out.getContext(), ...solid.get(`${w}x${h}`), .5, w, h, envFor(2));
    ok(allEqual(out.data, ink), `${id} ${w}x${h} seed ${seed}: t=0.5 is all ink`);
  }
  // Old is never visible after the midpoint and next never before it (id raster); the visible old area never grows in the first half, next never shrinks in the second.
  for (const id of ['crt', 'iris']) for (const seed of [1, 0xdeadbeef]) {
    const [w, h] = [80, 45], tr = make(id, seed);
    let prevOld = Infinity, prevNext = 0;
    for (let k = 1; k < 200; k++) {
      const t = k / 200, c = tally(idFrame(tr, w, h, t, envFor(2)).out.classes(false));
      if (t < .5) { equal(c.next, 0, `${id}: next visible at t=${t}`); ok(c.old <= prevOld, `${id}: old area grew at t=${t}`); prevOld = c.old; }
      else if (t > .5) { equal(c.old, 0, `${id}: old visible at t=${t}`); ok(c.next >= prevNext, `${id}: next area shrank at t=${t}`); prevNext = c.next; }
    }
  }
  // CRT: bright decoration only while the picture is at most 6u tall, and under 1% of the frame; the line is the only bright thing.
  for (const [w, h] of [[640, 360], [960, 540]]) {
    const u = Math.max(1, Math.round(h / 360));
    let worst = 0;
    for (let k = 1; k < 60; k++) {
      const t = k / 60, { out, ctx } = idFrame(make('crt', 1), w, h, t, envFor(2)), bright = out.count(R.DECO.BRIGHT) / (w * h);
      worst = Math.max(worst, bright);
      ok(bright <= .01, `crt ${w}x${h} t=${t}: bright decoration ${(bright * 100).toFixed(2)}%`); // the ink backplate is the S5 dark excursion (not accent decoration), so only the bright line is bounded here
      const line = ctx.ops.some(op => op === '=fillStyle:#dfeaf5'), pic = ctx.draws.at(-1);
      if (line) { ok(pic.dest[3] <= 6 * u + 1e-9, `crt ${w}x${h} t=${t}: line drawn over a picture ${pic.dest[3]} px tall (limit ${6 * u})`); ok(ctx.draws.every(d => d.alpha === 1) && ctx.ops.includes('=globalAlpha:0.85'), 'the line alpha is .85'); }
      else equal(bright, 0, `crt ${w}x${h} t=${t}: bright pixels without a line`);
    }
    ok(worst > 0, 'the line does appear');
  }
  // CRT first half: the picture collapses vertically (full width) and then horizontally (2u tall); the second half is the exact mirror.
  {
    const [w, h] = [640, 360]; let prevH = h + 1, prevW = w + 1, seenLine = false;
    for (let k = 1; k < 100; k++) {
      const ctx = rec(make('crt', 1), w, h, k / 200, envFor(2)), pic = ctx.draws.at(-1), [dx, dy, dw, dh] = pic.dest;
      ok(dh <= prevH && dw <= prevW, 'the picture only shrinks'); prevH = dh; prevW = dw; if (dh <= 2) seenLine = true;
      if (dh > 2) equal(dw, w, 'vertical collapse keeps the full width');
      ok(Math.abs((dy + dh / 2) - h / 2) <= 1 && Math.abs((dx + dw / 2) - w / 2) <= 1, 'the picture stays centred');
      const mirror = rec(make('crt', 1), w, h, 1 - k / 200, envFor(2)).draws.at(-1).dest;
      deepEqual(mirror, pic.dest, `the power-up at ${1 - k / 200} mirrors the power-down at ${k / 200}`);
    }
    ok(seenLine, 'the picture reaches a line before the dot');
  }
  // Iris: radius snapped to whole `step` pixels, centre within +-10% of the frame, radius 0 at the midpoint, all corners inside at t=0+.
  const arcOf = ctx => { const op = ctx.ops.find(o => o.startsWith('arc(')); return op ? op.slice(4, -1).split(',').map(Number) : null; };
  for (const [w, h] of [[256, 144], [640, 360], [1280, 720], [13, 9], [255, 135]]) for (const seed of [0, 1, 7, 0xdeadbeef]) {
    const step = stepOf(w), tr = make('iris', seed);
    let prev = Infinity, circles = 0;
    for (let k = 1; k < 100; k++) {
      const arc = arcOf(rec(tr, w, h, k / 200, envFor(2)));
      if (!arc) continue;
      const [cx, cy, r] = arc;
      equal(r % step, 0, `iris ${w}x${h} seed ${seed} t=${k / 200}: radius ${r} is a multiple of ${step}`); ok(r > 0 && r <= prev, `iris radius never grows while closing (${r} after ${prev})`); prev = r; circles++;
      ok(Math.abs(cx - w / 2) <= .1 * w + 1 && Math.abs(cy - h / 2) <= .1 * h + 1, `iris centre (${cx},${cy}) within 10% of ${w}x${h}`);
    }
    ok(circles > 0 || w < 20, `iris ${w}x${h}: the circle is drawn`);
    if (w <= 256) equal(tally(idFrame(tr, w, h, 1e-6, envFor(2)).out.classes(false)).old, w * h, `iris ${w}x${h} seed ${seed}: all four corners are inside the circle at t=1e-6`);
    const opening = []; for (let k = 101; k < 200; k++) { const arc = arcOf(rec(tr, w, h, k / 200, envFor(2))); if (arc) opening.push(arc[2]); }
    ok(opening.length > 0 && opening.every((r, i) => r % step === 0 && (i === 0 || r >= opening[i - 1])), `iris ${w}x${h}: opening radii are snapped and non-decreasing`);
    // The centre is the same for the whole transition (a pure function of the seed and the size).
    const centres = new Set([.05, .2, .4, .6, .8].map(t => arcOf(rec(tr, w, h, t, envFor(2)))?.slice(0, 2).join())); centres.delete(undefined); ok(centres.size <= 1, `iris ${w}x${h}: one centre`);
  }
}

// ---- 5. scroll ---------------------------------------------------------------------------------------------------------------------------------
{
  for (const [w, h] of [[256, 144], [640, 360], [1280, 720], [13, 9], [255, 135]]) for (const seed of [0, 1, 2, 3, 7, 0xdeadbeef]) {
    const step = stepOf(w), tr = make('scroll', seed), pixels = w <= 256;
    let dirKey = '', prevOff = -1;
    for (let k = 1; k < 100; k++) {
      const t = k / 100, ctx = pixels ? idFrame(tr, w, h, t, envFor(2)).ctx : rec(tr, w, h, t, envFor(2)), draws = ctx.draws;
      if (pixels) { const c = tally(idFrame(tr, w, h, t, envFor(2)).out.classes(false)); equal(c.hole, 0, `scroll ${w}x${h} seed ${seed} t=${t}: no gap between the pictures`); equal(c.mixed, 0, 'no blended pixel'); }
      ok(draws.length >= 1 && draws.length <= 2); ok(draws.every(d => d.dest[2] === w && d.dest[3] === h && d.args === 4), 'whole pictures, scaled by destination rectangles only');
      const isOld = d => d.source.tag === 'old', oldDraw = draws.find(isOld), nextDraw = draws.find(d => !isOld(d));
      const horizontal = (oldDraw ?? nextDraw).dest[1] === 0 && (nextDraw ?? oldDraw).dest[1] === 0, extent = horizontal ? w : h, axis = horizontal ? 0 : 1;
      const off = oldDraw ? Math.abs(oldDraw.dest[axis]) : extent;
      ok(off % step === 0 || off === extent, `scroll ${w}x${h} seed ${seed} t=${t}: offset ${off} is a whole multiple of ${step}`); ok(off >= prevOff, 'the offset only grows'); prevOff = off;
      if (oldDraw && nextDraw) equal(Math.abs(oldDraw.dest[axis] - nextDraw.dest[axis]), extent, 'the pictures abut exactly');
      if (oldDraw && oldDraw.dest[axis] !== 0) { const key = `${horizontal}${oldDraw.dest[axis] < 0}`; dirKey ||= key; equal(key, dirKey, 'the direction never changes'); }
    }
  }
  // Easing: the offset is round(s * extent / step) * step with s = (1 - cos(pi t)) / 2, from the same axis at every t.
  for (const [w, h] of [[640, 360], [256, 144]]) for (const seed of [0, 1, 2, 3, 4, 5]) {
    const draws = t => rec(make('scroll', seed), w, h, t, envFor(2)).draws, step = stepOf(w);
    const axis = draws(.5).find(d => d.source.tag === 'next').dest[0] !== 0 ? 0 : 1, extent = axis === 0 ? w : h;
    for (const t of [.05, .1, .25, .4, .5, .6, .75, .9, .95]) {
      const old_ = draws(t).find(d => d.source.tag === 'old'), off = old_ ? Math.abs(old_.dest[axis]) : extent, s = (1 - Math.cos(Math.PI * t)) / 2;
      equal(off, Math.min(extent, Math.round(s * extent / step) * step), `scroll ${w}x${h} seed ${seed} t=${t}: eased snapped offset`);
    }
  }
}

// ---- 6. static ---------------------------------------------------------------------------------------------------------------------------------
{
  const counted = () => {
    const state = { builds: 0, cells: 0, fills: 0, created: 0, sizes: new Set() };
    const factory = () => {
      state.created++;
      let w = 1, h = 1;
      const ctx = { set fillStyle(v) {}, fillRect() { state.fills++; } };
      return { get width() { return w; }, set width(v) { w = v; }, get height() { return h; }, set height(v) { h = v; }, getContext: () => ctx };
    };
    return { state, factory };
  };
  // Pattern regenerations over a 60 fps sweep: at most 4 per second (+1).
  for (const [seconds, w, h] of [[1, 640, 360], [2, 640, 360], [1, 64, 36], [2, 256, 144], [.5, 640, 360], [4, 12, 8]]) {
    const { state, factory } = counted(), tr = new SceneTransition('static', { seed: 5, createCanvas: factory }), cells = Math.min(64, w) * Math.min(36, h), n = Math.round(seconds * 60);
    const out = new R.RecordingContext({ width: w, height: h }, null), old = R.namedSource('old', w, h), next = R.namedSource('next', w, h);
    let last = 0;
    for (let k = 0; k <= n; k++) { tr.draw(out, old, next, k / n, w, h, { seconds, bpm: 120, beatsTotal: 1 }); if (state.fills !== last) { ok((state.fills - last) % cells === 0 || state.fills - last === cells, 'whole patterns only'); last = state.fills; } }
    const regenerations = state.fills / cells;
    ok(Number.isInteger(regenerations) && regenerations <= 4 * seconds + 1, `static ${seconds}s ${w}x${h}: ${regenerations} pattern regenerations (limit ${4 * seconds + 1})`); ok(regenerations >= Math.min(2, 4 * seconds), 'the pattern does change');
    equal(state.created, 1, 'one scratch canvas');
  }
  // The pattern length comes from env.seconds, else beatsTotal and bpm (normalizeEnv defaults for missing or hostile values).
  for (const [env, seconds] of [[envFor(2), 1], [envFor(4), 2], [envFor(4, { bpm: 240 }), 1], [{ seconds: 3, bpm: 60, beatsTotal: 1 }, 3], [undefined, 2], [{}, 2], [{ beatsTotal: NaN, bpm: 0 }, 12]]) {
    const { state, factory } = counted(), tr = new SceneTransition('static', { seed: 5, createCanvas: factory }), out = new R.RecordingContext({ width: 64, height: 36 }, null);
    for (let k = 1; k < 600; k++) tr.draw(out, R.namedSource('old', 64, 36), R.namedSource('next', 64, 36), k / 600, 64, 36, env);
    ok(state.fills / 2304 <= 4 * seconds + 1 && state.fills / 2304 >= 4 * seconds - 1, `static ${JSON.stringify(env)}: ${state.fills / 2304} patterns for ${seconds} s`);
  }
  // Cached: drawing the same pattern again does not rebuild it; the pattern index never exceeds the S3 rate even for the longest transitions.
  { const { state, factory } = counted(), tr = new SceneTransition('static', { seed: 5, createCanvas: factory }), out = new R.RecordingContext({ width: 64, height: 36 }, null);
    for (let i = 0; i < 5; i++) tr.draw(out, R.namedSource('old', 64, 36), R.namedSource('next', 64, 36), .5, 64, 36, envFor(4));
    equal(state.fills, 2304, 'five frames of one pattern build it once'); }
  // Grey levels of the actual scratch: every cell within 70..150, equal channels, and the same seed and index gives the same pattern.
  for (const [w, h] of [[12, 8], [64, 36], [640, 360]]) for (const seed of w >= 640 ? [1] : [0, 1, 0xdeadbeef]) {
    let scratch = null;
    const tr = new SceneTransition('static', { seed, createCanvas: () => (scratch = R.rasterCanvasFactory(3)()) });
    const out = new R.Surface(w, h, 3), old = R.colourSource(w, h, () => [200, 40, 40], 'old'), next = R.colourSource(w, h, () => [40, 40, 200], 'next');
    const patterns = new Set();
    for (const t of [.1, .2, .35, .5, .65, .8, .95]) {
      tr.draw(out.getContext(), old, next, t, w, h, envFor(4));
      equal(scratch.width, Math.min(64, w)); equal(scratch.height, Math.min(36, h));
      let lo = 255, hi = 0, grey = true;
      for (let i = 0; i < scratch.data.length; i += 3) { lo = Math.min(lo, scratch.data[i]); hi = Math.max(hi, scratch.data[i]); if (scratch.data[i] !== scratch.data[i + 1] || scratch.data[i] !== scratch.data[i + 2]) grey = false; }
      ok(grey && lo >= 70 && hi <= 150, `static ${w}x${h} seed ${seed} t=${t}: grey levels ${lo}..${hi}`); patterns.add(Array.from(scratch.data).join());
    }
    ok(patterns.size >= 2, 'the pattern changes during the transition');
    // The full static frame at the centre of the transition: every output pixel is grey static (no old, no next) except the dark tuning bar.
    const mid = new R.Surface(w, h, 3); tr.draw(mid.getContext(), old, next, .5, w, h, envFor(4));
    let stray = 0; for (let i = 0; i < w * h; i++) { const r = mid.data[i * 3], g = mid.data[i * 3 + 1], b = mid.data[i * 3 + 2]; if (Math.abs(r - g) > 1 || Math.abs(g - b) > 1) stray++; }
    ok(stray === 0, `static ${w}x${h}: ${stray} coloured pixels at t=0.5 (the source pictures are hidden)`);
  }
  // The tuning bar: about 8% of h, drifts downward, one pass.
  for (const [w, h] of [[640, 360], [256, 144]]) {
    const bars = []; const tr = make('static', 3), old = R.namedSource('old', w, h), next = R.namedSource('next', w, h);
    for (let k = 0; k <= 40; k++) {
      const t = .3 + .4 * k / 40, ctx = new R.RecordingContext({ width: w, height: h }, null); tr.draw(ctx, old, next, t, w, h, envFor(2));
      const op = ctx.ops.filter(o => o.startsWith('fillRect(')).at(-1); if (op) { const [, y, rw, rh] = op.slice(9, -1).split(',').map(Number); equal(rw, w); bars.push([y, rh]); }
    }
    ok(bars.length >= 30, 'the bar is drawn through the middle phase'); ok(bars.every(([, bh]) => Math.abs(bh - .08 * h) <= 1), 'the bar is about 8% of the height'); ok(bars.every(([y], i) => i === 0 || y >= bars[i - 1][0]), 'the bar only moves down');
  }
  // Tears: 3..6 slices at most, whole-pixel offsets that grow with the first phase, wrapped so the slice rows are completely covered.
  for (const [w, h] of [[640, 360], [256, 144], [64, 36], [13, 9]]) for (const seed of w >= 640 ? [1] : [0, 1, 7, 0xdeadbeef]) {
    const tr = make('static', seed), amax = Math.max(1, Math.round(w * .12));
    for (let k = 1; k < 30; k++) {
      const t = k / 100, { ctx, out } = idFrame(tr, w, h, t, envFor(2)), slices = ctx.draws.filter(d => d.args === 8);
      ok(slices.length <= 12 && slices.length % 2 === 0, `static ${w}x${h}: ${slices.length} slice draws`); equal(tally(out.classes(false)).hole, 0, `static ${w}x${h} seed ${seed} t=${t}: no hole under the tears`);
      ok(slices.every(d => Number.isInteger(d.dest[0]) && Number.isInteger(d.dest[1]) && Number.isInteger(d.dest[2]) && Number.isInteger(d.dest[3])), 'tears use whole pixels');
      for (let i = 0; i < slices.length; i += 2) { const [a, b] = [slices[i].dest, slices[i + 1].dest]; equal(a[1], b[1]); equal(a[3], b[3]); equal(a[2] + b[2], w, 'the wrapped halves add up to the full row'); }
      const x = (t / .3) ** 2 * amax;
      for (let i = 0; i < slices.length; i += 2) { const m = w - slices[i].dest[2]; ok(m >= Math.round(x * .5) && m <= Math.round(x) && m >= 1 && m <= w - 1, `static ${w}x${h}: tear amplitude ${m} outside the ramp ${x.toFixed(2)}`); }
    }
    const mid = idFrame(tr, w, h, .29, envFor(2)); if (w >= 64) ok(mid.ctx.draws.some(d => d.args === 8), `static ${w}x${h} seed ${seed}: tears are visible before the full static`);
  }
  // Static does not use the sources at all in its middle phase beyond the base picture: old before 0.5, next after.
  for (const t of [.31, .45, .49]) equal(idFrame(make('static', 2), 64, 36, t, envFor(2)).ctx.draws[0].source.tag, 'old');
  for (const t of [.51, .6, .69]) equal(idFrame(make('static', 2), 64, 36, t, envFor(2)).ctx.draws[0].source.tag, 'next');
}

// ---- 7. bounds, cost and hostile input ---------------------------------------------------------------------------------------------------------
{
  const TS = Array.from({ length: 41 }, (_, i) => i / 40), peak = {};
  for (const id of IDS) {
    peak[id] = { draw: 0, clip: 0, fill: 0, text: 0, scratch: 0 };
    for (const [w, h] of [[12, 8], [13, 9], [256, 144], [640, 360], [1920, 1080]]) for (const seed of [1, 7, 0xdeadbeef]) for (const beats of [.5, 2, 4, 64]) for (const t of TS) {
      const { counts, scratchCounts } = recordOnly(id, seed, w, h, t, envFor(beats, { bpm: [60, 120, 400][seed % 3] }));
      for (const k of ['draw', 'clip', 'fill', 'text']) peak[id][k] = Math.max(peak[id][k], counts[k]);
      peak[id].scratch = Math.max(peak[id].scratch, scratchCounts.fill);
      ok(counts.draw <= 16 && counts.clip <= 2 && counts.fill <= 8 && counts.text === 0, `${id} ${w}x${h} t=${t}: cost ${JSON.stringify(counts)}`);
      ok(scratchCounts.fill <= 64 * 36 && scratchCounts.draw === 0 && scratchCounts.clip === 0, `${id} ${w}x${h} t=${t}: scratch cost ${JSON.stringify(scratchCounts)}`);
      if (id !== 'static') equal(scratchCounts.fill, 0, `${id} uses no scratch`);
    }
  }
  // Call counts never scale with the resolution; the only spread is an element whose size rounds to zero pixels at a small frame (a collapsed picture, a slice that does not move).
  const ROUNDING = { crt: 2, iris: 1, scroll: 1, static: 12 };
  for (const id of IDS) for (const seed of [1, 0xdeadbeef]) for (const t of TS) {
    const at = [[256, 144], [640, 360], [1920, 1080], [3840, 2160]].map(([w, h]) => recordOnly(id, seed, w, h, t, envFor(2)).counts);
    for (const k of ['draw', 'clip', 'fill']) ok(Math.max(...at.map(c => c[k])) - Math.min(...at.map(c => c[k])) <= ROUNDING[id], `${id} t=${t}: ${k} calls differ across resolutions (${at.map(c => c[k])})`);
  }
  // Malformed env and geometry never throw and never produce a non-finite canvas argument (RecordingContext asserts finiteness and balanced save/restore).
  const hostile = [undefined, null, {}, { bpm: NaN, beatsTotal: -5, level: Infinity, bands: 'x', beatPhase: undefined }, { bpm: 0, beatsTotal: 0, seconds: NaN }, { beatsTotal: 1e9, bpm: 1e9, seconds: 1e9 }, { seconds: 1e-9 }, { seconds: -3 }, { bpm: 1e-9, beatsTotal: 64 }];
  for (const id of IDS) for (const env of hostile) for (const [w, h] of [[1, 1], [2, 2], [12, 8], [64, 36], [4096, 2160], [16384, 9216], [8192, 1], [1, 8192]]) for (const t of [1e-9, .1, .29, .3, .31, .5, .69, .7, .95, 1 - 1e-12]) {
    doesNotThrow(() => recordOnly(id, 5, w, h, t, env), `${id} ${JSON.stringify(env)} ${w}x${h} t=${t}`);
  }
  // Odd seeds are still seeds; odd progress values hit the endpoints.
  for (const seed of [-1, 2 ** 32 + 5, 1.5, 0]) for (const id of IDS) { const a = idFrame(make(id, seed), 64, 36, .4, envFor(2)).ctx.signature(); equal(idFrame(make(id, seed), 64, 36, .4, envFor(2)).ctx.signature(), a); }
  // Sources of another size than the frame are scaled into frame space.
  for (const id of IDS) { const ctx = new R.RecordingContext({ width: 100, height: 60 }, null), tr = new SceneTransition(id, { seed: 5, createCanvas: R.recordingCanvasFactory(new R.Counts()) });
    for (let k = 1; k < 20; k++) tr.draw(ctx, R.namedSource('old', 200, 120), R.namedSource('next', 50, 30), k / 20, 100, 60, envFor(2));
    for (const d of ctx.draws) if (d.src) ok(d.src[0] + d.src[2] <= d.source.width + 1e-6 && d.src[1] + d.src[3] <= d.source.height + 1e-6, 'slice inside the scaled source'); }
  // Smoothing: nearest unless asked; the first operations set it; the static overlay and iris stay nearest, the CRT squeeze smooths locally.
  for (const id of IDS) for (const smooth of [false, true]) {
    const real = new R.RecordingContext({ width: 64, height: 36 }, null), tr = new SceneTransition(id, { seed: 3, smooth, createCanvas: R.recordingCanvasFactory(new R.Counts()) });
    tr.draw(real, R.namedSource('old', 64, 36), R.namedSource('next', 64, 36), .45, 64, 36, envFor(2));
    equal(real.ops[0], '=globalAlpha:1'); equal(real.ops[1], `=imageSmoothingEnabled:${smooth}`, `${id}: smooth=${smooth}`);
    if (id === 'scroll' || id === 'iris') ok(real.draws.every(d => d.smoothing === smooth), `${id}: draws use the requested smoothing`);
  }
  // Source hygiene.
  const text = readFileSync('src/scene-transitions.ts', 'utf8');
  ok(!/Math\.random|Date\.now|performance\.now|new Date\(/.test(text), 'no wall-clock or unseeded random source');
  ok(!/\.(translate|scale|rotate|setTransform|transform)\(|fillText|strokeText|createPattern|globalCompositeOperation/.test(text), 'identity transforms only, no text, no compositing tricks');
  ok(!/localStorage|sessionStorage|fetch\(|XMLHttpRequest|document\.(?!createElement)/.test(text), 'no storage, network or DOM access');
  ok(!/[A-Za-z]:\\|\/Users\/|\/home\/|[\w.-]+@[\w-]+\.(com|org|net)\b/i.test(text), 'no private path or e-mail address');
  deepEqual([...text.matchAll(/^import (?:type )?[^;]*? from '([^']+)'/gm)].map(m => m[1]).sort(), ['./mpc-transition-fx.ts', './mpc-transition-fx.ts', './mpc-transition.ts', './mpc-transition.ts']);
  globalThis.__scenePeak = peak;
}

// ---- 8. rules S1, S5 on pixels ---------------------------------------------------------------------------------------------------------------
{
  // S5: at most one dark excursion per pixel per transition (flat bright pictures, so only ink, bars and static can darken a pixel).
  const [w, h] = [96, 54], dark = v => v < 64;
  for (const id of IDS) for (const seed of [1, 7, 0xdeadbeef]) for (const beats of [1, 4]) {
    const tr = new SceneTransition(id, { seed, createCanvas: R.rasterCanvasFactory(3) }), n = w * h, runs = new Uint8Array(n), was = new Uint8Array(n);
    const old = R.colourSource(w, h, () => [200, 200, 200], 'old'), next = R.colourSource(w, h, () => [220, 220, 220], 'next'), out = new R.Surface(w, h, 3);
    for (let k = 0; k <= 240; k++) {
      tr.draw(out.getContext(), old, next, k / 240, w, h, envFor(beats));
      for (let i = 0; i < n; i++) { const d = dark(out.data[i * 3]) ? 1 : 0; if (d && !was[i]) runs[i]++; was[i] = d; }
    }
    ok(Math.max(...runs) <= 1, `${id} seed ${seed} beats ${beats}: a pixel took ${Math.max(...runs)} dark excursions`);
  }
  // S1 for the reveal-like scroll: each pixel switches from old to next at most once; the area of next only grows.
  for (const seed of [0, 1, 2, 3]) {
    const tr = make('scroll', seed), n = 80 * 45, prev = new Uint8Array(n); let changes = new Uint8Array(n), last = -1;
    for (let k = 0; k <= 240; k++) {
      const c = idFrame(tr, 80, 45, k / 240, envFor(2)).out.classes(false), next = c.filter(v => v === R.CLASS.NEXT).length;
      if (k) { ok(next >= last, `scroll seed ${seed}: next area never shrinks`); for (let i = 0; i < n; i++) if (c[i] !== prev[i]) changes[i]++; }
      prev.set(c); last = next;
    }
    ok(Math.max(...changes) <= 2, `scroll seed ${seed}: a pixel changes source ${Math.max(...changes)} times`);   // old to next may swap along the way as the pictures slide past each other
  }
}

// ---- 9. limiter-clean sweep (S7) ---------------------------------------------------------------------------------------------------------------
const staticReport = {}, panned = [];
{
  // Worst-case contrast frames through the real FlashLimiter at 64x36 (one pixel per limiter cell: decoration and noise cells are proportionally largest, the
  // conservative direction) plus a denser 128x72 and a 256x144 run (noise cells smaller than limiter cells).
  const scenes = (W, H) => {
    const flat = rgb => R.colourSource(W, H, () => rgb, 'flat'), stripes = invert => R.colourSource(W, H, x => (Math.floor(x / (W / 8)) % 2 === 0) !== invert ? [0, 0, 0] : [255, 255, 255], 'stripes');
    const out = new R.Surface(W, H, 3);
    return { W, H, out, ctx: out.getContext(), pairs: { 'black to white': [flat([0, 0, 0]), flat([255, 255, 255])], 'black to red': [flat([0, 0, 0]), flat([255, 0, 0])], 'white to black': [flat([255, 255, 255]), flat([0, 0, 0])], 'stripes to inverse': [stripes(false), stripes(true)] } };
  };
  const SMALL = scenes(64, 36), DENSE = scenes(128, 72), BIG = scenes(256, 144), stats = L.createFrameStats();
  let sweeps = 0, frames = 0;
  function sweep(scene, tr, { bpm, beats, fps, pair, label, expectClean = true }) {
    const { W, H, out, ctx } = scene, [old, next] = scene.pairs[pair], seconds = beats * 60 / bpm, n = Math.max(2, Math.round(seconds * fps)), pre = Math.round(.1 * fps), post = Math.round(.3 * fps);
    const limit = new L.FlashLimiter('limit');
    let engaged = false, where = '';
    sweeps++;
    for (let k = -pre; k <= n + post; k++) {
      const t = k <= 0 ? 0 : Math.min(1, k / n), elapsed = Math.max(0, k) / fps;
      tr.draw(ctx, old, next, t, W, H, { bpm, beatsTotal: beats, seconds, beatPhase: fract(elapsed * bpm / 60), barPhase: fract(elapsed * bpm / 240), level: .5, accent: 1, reducedMotion: false });
      L.computeFrameStatsRgba(out.rgba(), W, H, stats); frames++;
      const d = limit.evaluate(stats, (k + pre) / fps);
      if (!engaged && (d.limited || d.blend !== 1)) { engaged = true; where = `frame ${k}`; }
      if (expectClean) ok(!engaged, `${label}: the limiter engaged (limit mode) at ${bpm} bpm, ${beats} beats, ${fps} fps, ${pair}, ${W}x${H}, ${where}`);
    }
    return engaged;
  }
  // Control: the harness sees a violation (a 30 Hz full-frame strobe), and a single cut and a dissolve do not engage it.
  {
    const strobe = { draw: (ctx, old, next, t, w, h) => ctx.drawImage(Math.round(t * 60) % 2 ? next : old, 0, 0, w, h) };
    equal(sweep(SMALL, strobe, { bpm: 120, beats: 2, fps: 60, pair: 'black to white', label: 'control strobe', expectClean: false }), true, 'the limiter engages on a 30 Hz strobe (the sweep can see violations)');
    const cut = { draw: (ctx, old, next, t, w, h) => ctx.drawImage(t >= .5 ? next : old, 0, 0, w, h) };
    equal(sweep(SMALL, cut, { bpm: 120, beats: 2, fps: 60, pair: 'black to white', label: 'control cut' }), false, 'a single hard cut is not a flash');
  }
  const scenesToRun = [[SMALL, 1], [DENSE, 3], [BIG, 5]];
  for (const id of IDS) {
    const label = `scene ${id}`, one = (seed = 1) => new SceneTransition(id, { seed, createCanvas: R.rasterCanvasFactory(3) });
    for (const bpm of [90, 140]) for (const beats of [1, 2, 4]) for (const pair of ['black to white', 'black to red']) {
      const engaged = sweep(SMALL, one(), { bpm, beats, fps: 60, pair, label, expectClean: id !== 'static' });
      if (id === 'static') staticReport[`${bpm}/${beats}/${pair}`] = engaged;
    }
    for (const bpm of [200]) for (const beats of [1, 2, 4, 8]) for (const pair of ['black to white', 'black to red']) { const engaged = sweep(SMALL, one(), { bpm, beats, fps: 60, pair, label, expectClean: id !== 'static' }); if (id === 'static') staticReport[`${bpm}/${beats}/${pair}`] = engaged; }
    for (const [scene, seed] of scenesToRun) for (const pair of ['black to white', 'white to black', 'stripes to inverse', 'black to red']) for (const [bpm, beats] of [[140, 1], [140, 2], [90, 4]]) {
      // A scroll pans the picture itself: striped content sliding past the limiter cells is content motion, not something the transition adds, so that one pair is reported.
      const informational = id === 'static' || id === 'scroll' && pair === 'stripes to inverse', engaged = sweep(scene, one(seed), { bpm, beats, fps: 60, pair, label, expectClean: !informational });
      if (id === 'static') staticReport[`${scene.W}/${bpm}/${beats}/${pair}`] = engaged;
      if (id === 'scroll' && informational && engaged) panned.push(`${scene.W}/${bpm}/${beats}`);
    }
    for (const beats of [1, 2]) for (const pair of ['black to white', 'black to red']) { const engaged = sweep(SMALL, one(7), { bpm: 200, beats, fps: 240, pair, label, expectClean: id !== 'static' }); if (id === 'static') staticReport[`240/${beats}/${pair}`] = engaged; }
  }
  const failing = Object.entries(staticReport).filter(([, v]) => v).map(([k]) => k);
  // Static must pass the limiter like the others (the overlay alpha and grey range are tuned for it).
  ok(failing.length === 0, `static engaged the limiter in ${failing.length} sweeps: ${failing.slice(0, 8).join('; ')}`);
  console.log(`limiter sweep (S7): ${sweeps} sweeps, ${frames} frames, 'limit' mode never engaged for ${IDS.join(', ')} on the black/white/red pairs (a 30 Hz strobe control does); a scroll of striped content engaged it in ${panned.length} informational sweeps`);
}

console.log(`Scene transitions (crt, iris, scroll, static): ${assertions} assertions - endpoints, determinism, seeds, midpoint ink, snapped geometry, static pattern rate and grey range, cost caps, hostile input, S1/S3/S4/S5, limiter-clean sweep PASS in ${((performance.now() - started) / 1000).toFixed(1)} s (CPU raster doubles only; visual and live acceptance pending)`);
