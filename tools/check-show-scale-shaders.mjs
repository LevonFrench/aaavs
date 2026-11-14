// Generates real Three.js materials/targets on CPU; no renderer/context creation or shader compilation.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const bundle = await build({
  stdin: { contents: "export {Post} from './src/show/post.ts'; export {Engine} from './src/show/engine.ts'; export {setShowScale} from './src/show/gl.ts';", resolveDir: process.cwd(), sourcefile: 'show-scale-cpu-check.ts' },
  bundle: true, platform: 'node', format: 'esm', write: false,
});
const { Post, Engine, setShowScale } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const bloomHeader = 'uniform sampler2D src; uniform vec2 texel; uniform float threshold, knee;';
const errorHeader = 'uniform sampler2D a; uniform sampler2D b; uniform float invA, invB;';
const tokens = (shader, header) => {
  assert.ok(shader.includes(header), 'expected shader body exists');
  return shader.slice(shader.indexOf(header)).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, '');
};
const hash = value => createHash('sha256').update(value).digest('hex');
// CPU token snapshots captured before the repair: pin the valid 1x-4x bloom and error kernels.
// They are shader snapshots, separate from the unchanged AVS pixel goldens.
const original = {
  1: ['ac3d18920c32fe8c8e65fc6af953acaad1f19c36e93a61b4bd6302b8267324c8', '00a9da9ec6926587f9fcf43d58043b7b3fa33cb25c6ca1d1acc1041749ed71e8'],
  2: ['4afb1fd567196dc81becfa0f6af789ebf968770e614d77188217d929be1ba7d7', '76fb61861184a698fc52f81daf7216743ee2e1e21dfc7a65288d7dd2eac08c51'],
  3: ['b3130911bf03a533a34c89f8fc3d1f06b843626ad7337efbf8a55bb9a26a0484', '203cb941fc57ec0b2e95a3bfdeb8719dfbf56652abb460c909721f6f94bd09cb'],
  4: ['67b20a48bf3446ce5c9a1cbfea97a73be810ca8d69d30b0bb6bfcdf54732c64f', 'beeef8fcb41774bbdfc47d5902106739ecabe0f503683fdced3245a846761f48'],
};
const blockSizes = new Map([[.25, 1], [.5, 1], [.75, 2], [1, 2], [2, 4], [3, 6], [4, 8]]);
let checks = 0;
const equal = (a, b, label) => { checks++; assert.deepEqual(a, b, label); };
const ok = (condition, label) => { checks++; assert.ok(condition, label); };
for (const [scale, block] of blockSizes) {
  setShowScale(scale);
  let configuredSize;
  const renderer = { setPixelRatio(ratio) { equal(ratio, 1, 'physical output uses pixel ratio one'); }, setSize(width, height) { configuredSize = [width, height]; }, getContext() { return {}; } };
  // Inject only the constructor's CPU configuration methods. A render/readback attempt would throw.
  const post = new Post(), engine = new Engine({}, () => [], renderer);
  const width = 1920 * scale, height = 1080 * scale;
  equal(configuredSize, [width, height], `physical size at ${scale}`);
  for (const pass of [post.prefilter, post.down, post.up, post.final, engine.blit, engine.xfade, engine.accum, engine.errPass, engine.maxPass]) {
    const shader = pass.mat.fragmentShader;
    ok(!/\b\d+\.\d+\.\d+\b/.test(shader), `no malformed floating literal at ${scale}`);
    for (const [, name, literal] of shader.matchAll(/const int\s+(\w+)\s*=\s*([^;]+);/g))
      ok(/^\d+$/.test(literal.trim()), `integer constant ${name} at ${scale}: ${literal}`);
    for (const [, bound] of shader.matchAll(/for\s*\(int\s+\w+\s*=\s*0;\s*\w+\s*<\s*([\d.]+);/g))
      ok(/^\d+$/.test(bound), `integer loop bound at ${scale}: ${bound}`);
  }
  const bloom = tokens(post.prefilter.mat.fragmentShader, bloomHeader);
  equal(hash(bloom), original[Math.max(1, scale)][0], `bloom kernel preserves logical footprint at ${scale}`);
  const error = engine.errPass.mat.fragmentShader;
  ok(error.includes(`ivec2(gl_FragCoord.xy) * ${block},`), `integral physical error block at ${scale}`);
  ok(error.includes(`y < ${block};`) && error.includes(`x < ${block};`), `error loop covers its block at ${scale}`);
  ok(error.includes(`invA / ${block * block}.0`) && error.includes(`invB / ${block * block}.0`), `normalized error average at ${scale}`);
  const ew = Math.ceil(width / block), eh = Math.ceil(height / block);
  equal([engine.errRT.width, engine.errRT.height], [ew, eh], `error grid covers physical image at ${scale}`);
  equal([engine.maxRT.width, engine.maxRT.height], [Math.ceil(ew / 16), Math.ceil(eh / 16)], `reduction grid covers error image at ${scale}`);
  ok((ew - 1) * block < width && ew * block >= width && (eh - 1) * block < height && eh * block >= height, `last physical block has no gap at ${scale}`);
  // Bloom pyramid stays in logical pixels, even in a reduced tile.
  equal([post.mips[0].width, post.mips[0].height], [960, 540], `logical bloom target at ${scale}`);
  if (scale >= 1) equal(hash(tokens(error, errorHeader)), original[scale][1], `original error shader tokens at ${scale}`);
  for (const target of [...post.mips, ...post.ups, ...engine.rts, engine.mixRT, engine.sumRT, engine.newRT, engine.avgRT, engine.errRT, engine.maxRT, engine.finalRT]) target.dispose();
  for (const pass of [post.prefilter, post.down, post.up, post.final, engine.blit, engine.xfade, engine.accum, engine.errPass, engine.maxPass]) pass.mat.dispose();
}
setShowScale(1);
console.log(`Show scale shader CPU checks passed (${checks} assertions, .25/.5/.75/1/2/3/4); GPU compilation and pixels remain separate.`);
