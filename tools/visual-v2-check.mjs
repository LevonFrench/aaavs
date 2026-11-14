import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');
const readWgslDirectory = (path) => readdirSync(resolve(root, path))
  .filter((name) => name.endsWith('.wgsl'))
  .sort()
  .map((name) => read(`${path}/${name}`))
  .join('\n');

const files = {
  sources: read('src/sources/visual-v2.ts'),
  sourceShader: readWgslDirectory('src/shaders/visual-v2-sources'),
  sourceIndex: read('src/sources/index.ts'),
  operators: read('src/ops/visual-v2.ts'),
  operatorShader: readWgslDirectory('src/shaders/visual-v2-ops'),
  temporal: read('src/ops/temporal-v2.ts'),
  temporalShader: read('src/shaders/op-temporal-v2.wgsl'),
  operatorIndex: read('src/ops/index.ts'),
  presets: read('src/presets/visual-v2.ts'),
  presetIndex: read('src/presets/index.ts'),
  main: read('src/main.ts'),
  showState: read('src/show-state.ts'),
  renderer: read('src/renderer.ts'),
  director: read('src/director.ts'),
  legacyGenerative: read('src/sources/generative.ts'),
  golden: read('tools/golden.mjs'),
};

const expected = {
  sources: [
    'phosphor-orbit', 'quasicrystal', 'magnetic-flux', 'spectral-loom',
    'harmonic-knot', 'eclipse-corona', 'moire-portal', 'ink-vortex',
    'signal-garden', 'spectral-cathedral',
  ],
  operators: [
    'negative-space', 'diffraction', 'engrave', 'foldglass',
    'rank-stretch', 'riso', 'edgeflow', 'lensfield', 'drop-rest',
  ],
  temporal: ['temporal-prism', 'slit-memory'],
  presets: [
    'cathode-orbit', 'flux-cartography', 'harmonic-specimen', 'quasicrystal-scan',
    'cathedral-drive', 'eclipse-transit', 'moire-terminal', 'signal-architecture',
    'vortex-manuscript', 'botanical-signal', 'paper-attractor', 'black-water-loom',
    'prism-overload', 'fold-engine', 'temporal-array', 'eclipse-drop',
  ],
};

const checks = [];
const failures = [];
function check(condition, label) {
  checks.push(label);
  if (!condition) failures.push(label);
}

const values = (text, pattern) => [...text.matchAll(pattern)].map((match) => match[1]);
const same = (actual, wanted) => actual.length === wanted.length
  && actual.every((value, index) => value === wanted[index]);
const unique = (items) => new Set(items).size === items.length;
function callBlocks(text, name) {
  const result = [];
  const marker = `${name}(`;
  let cursor = 0;
  while ((cursor = text.indexOf(marker, cursor)) >= 0) {
    const start = cursor;
    let depth = 0;
    let quote = '';
    for (let i = cursor + name.length; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === quote && text[i - 1] !== '\\') quote = '';
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
      if (ch === '(') depth++;
      if (ch === ')' && --depth === 0) {
        result.push(text.slice(start, i + 1));
        cursor = i + 1;
        break;
      }
    }
  }
  return result;
}

const sourceIds = values(files.sources, /\bpass\('([^']+)'\)/g);
const operatorIds = values(files.operators, /\bpass\('([^']+)'\)/g);
const temporalIds = values(files.temporal, /\bpass\('([^']+)'\)/g);
const presetIds = values(files.presets, /\bscene\('([^']+)'/g);
const bankLooks = values(files.presets, /\{\s*preset:\s*\w+,\s*look:\s*'([^']+)'/g);

check(same(sourceIds, expected.sources), 'ten ordered V2 source descriptors');
check(same(operatorIds, expected.operators), 'nine ordered V2 spatial operators');
check(same(temporalIds, expected.temporal), 'two ordered V2 temporal operators');
check(same(presetIds, expected.presets), 'sixteen ordered V2 presets');
check(unique([...sourceIds, ...operatorIds, ...temporalIds]), 'all V2 pass IDs are unique');
check(unique(presetIds), 'all V2 preset IDs are unique');
check(bankLooks.length === 16, 'director bank contains sixteen entries');
check((files.presets.match(/\bcost:\s*'(?:light|medium|heavy)'/g) ?? []).length === 16, 'every V2 director entry declares cost');
check((files.presets.match(/\bcost:\s*'heavy'/g) ?? []).length === 5, 'four Rave entries plus paper-attractor are cost-gated heavy');
for (const look of ['lab', 'grid', 'ink', 'rave']) {
  check(bankLooks.filter((value) => value === look).length === 4, `${look} contains four presets`);
}

check(files.sourceIndex.includes('...VISUAL_V2_SOURCE_PASSES'), 'source registry includes V2 passes');
check(files.operatorIndex.includes('...VISUAL_V2_OPERATOR_PASSES'), 'operator registry includes V2 spatial passes');
check(files.operatorIndex.includes('...TEMPORAL_V2_PASSES'), 'operator registry includes V2 temporal passes');
check(files.presetIndex.includes('PRESETS: readonly Preset[] = V2_PRESETS'), 'V2 is the default preset bank');
check(files.presetIndex.includes('LEGACY_PRESETS'), 'legacy presets remain exported');
check(files.presetIndex.includes('LEGACY_PRESET_BANK'), 'legacy director bank remains exported');
check(files.main.includes('(golden ? DEFAULT_PRESET : PRESET_BANK[0]!.preset)'), 'normal startup selects the first V2 preset');
check(!files.main.includes('hud.innerHTML'), 'HUD renders shared preset data without HTML injection');
check(files.main.includes("const testSearch = loopbackTestHost ? location.search : '';"), 'GPU test query controls are loopback-only');
check(files.main.includes('renderer.resetLayerState();'), 'transport reset clears all temporal layer state');
// Preset replacement moved into src/show-state.ts loadShowStack (shared with the projector, 2026-09-26).
check(files.showState.includes('renderer.resetLayerState();') && files.main.includes('loadShowStack(stack, renderer'), 'transport and preset replacement both clear simulation state');
check(files.renderer.includes('resetLayerState(): void'), 'renderer exposes a bounded simulation-state reset');
check(files.renderer.includes('existing.type === m.layer.spec.type && existing.seed === m.layer.seed'), 'same-ID type or seed changes cannot inherit storage');
check(files.director.includes("cost === 'heavy'"), 'director cuts around heavy scene transitions');
check(files.director.includes("crossfade', beats: 1"), 'held-frame same-look transitions are bounded to one beat');
check(!files.legacyGenerative.includes("num(p, 'amount', GENERATIVE_DEFAULTS.amount)) * ctx.progress"), 'legacy procedural sources no longer square envelopes');
check(expected.presets.every((name) => files.golden.includes(`'${name}'`)), 'browser picker smoke test names every V2 preset');
check(files.golden.includes('shader/WebGPU diagnostics are a failed capture'), 'browser validation fails closed on GPU diagnostics');

const authored = [
  files.sources, files.sourceShader, files.operators, files.operatorShader,
  files.temporal, files.temporalShader, files.presets,
].join('\n');
check(!/\b(?:Math\.random|Date\.now|performance\.now)\b/.test(authored), 'V2 authored paths contain no wall-clock or random calls');
check(!files.sources.includes('ctx.progress'), 'V2 sources do not square the layer envelope');
check(files.presets.includes("family: 'operator', blend: 'replace'"), 'V2 spatial effects own a replace crossfade');
check(files.operatorShader.includes('mix(plain.rgb, effect, t)'), 'spatial shader is a no-op at zero envelope');
check((files.sources.match(/\.wgsl'/g) ?? []).length === 11, 'sources import ten dedicated shaders plus shared mechanics');
check((files.operators.match(/visual-v2-ops\//g) ?? []).length === 10, 'operators import nine dedicated shaders plus shared mechanics');
check(!/\bmode\s*:/.test(files.sourceShader + files.operatorShader), 'dedicated V2 shaders contain no shared mode selector');
check(!/\bphase\s*\*\s*0\./.test(files.sourceShader + files.operatorShader), 'authored shader motion has no hidden decimal phase multiplier');
check(files.temporal.includes("family: 'feedback'"), 'temporal effects use true renderer feedback');
check(files.temporalShader.includes('textureSampleLevel(hist'), 'temporal shader samples actual history');

const usedSourceIds = values(files.presets, /\bsource\(\s*'[^']+'\s*,\s*'([^']+)'/g);
const usedEffectIds = values(files.presets, /\beffect\(\s*'[^']+'\s*,\s*'([^']+)'/g);
const usedMemoryIds = values(files.presets, /\bmemory\(\s*'[^']+'\s*,\s*'([^']+)'/g);
const curatedLegacySources = [
  'butterfly', 'radialbars', 'halvorsen', 'clifford',
  'scope', 'spectrum', 'stereofield', 'particles',
];
check(usedSourceIds.every((id) => sourceIds.includes(id) || curatedLegacySources.includes(id)), 'all preset sources resolve to authored or curated descriptors');
check(usedEffectIds.every((id) => operatorIds.includes(id)), 'all preset spatial effects resolve to V2 operator descriptors');
check(usedMemoryIds.every((id) => temporalIds.includes(id) || id === 'feedback'), 'all preset memory layers resolve to V2 or classic feedback descriptors');
const safeEnvelopeCalls = (files.presets.match(/\.\.\.(?:sustain|accentPulse|phraseRest)\(/g) ?? []).length;
check(safeEnvelopeCalls === usedSourceIds.length + usedEffectIds.length + usedMemoryIds.length, 'every V2 layer uses continuous-safe envelope semantics');
check(usedEffectIds.filter((id) => id === 'drop-rest').length === 4, 'every Rave preset owns one tempo-exact rest gate');
check((files.presets.match(/\.\.\.phraseRest\(\)/g) ?? []).length === 4, 'rest gates are inactive outside the final phrase bar');
check(callBlocks(files.presets, 'effect').every((block) => !/resolutionScale:\s*0\.5/.test(block)), 'V2 replace effects never downsample the identity path');

const blocks = files.presets.split(/export const \w+ = scene\('/).slice(1, 17);
check(blocks.length === 16, 'sixteen preset blocks parsed');
for (const [index, block] of blocks.entries()) {
  const nextExport = block.indexOf('\nexport const ');
  const body = nextExport >= 0 ? block.slice(0, nextExport) : block;
  const layerCount = (body.match(/\b(?:source|effect|memory)\(/g) ?? []).length;
  check(layerCount >= 4 && layerCount <= 6, `${expected.presets[index]} uses a dense four-to-six-layer AVS-style chain`);
}

if (failures.length) {
  console.error(`visual:v2:check FAIL ${checks.length - failures.length}/${checks.length}`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`visual:v2:check PASS ${checks.length}/${checks.length}`);
console.log(`  sources=${sourceIds.length} spatial=${operatorIds.length} temporal=${temporalIds.length} presets=${presetIds.length}`);
