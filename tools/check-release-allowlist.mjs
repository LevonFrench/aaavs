import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { isPublicExport } from './release/source-tree.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fail = (message) => { throw new Error(`release-allowlist: ${message}`); };
const allowPath = resolve(root, 'tools/release/avs-allowlist.json');
const allow = JSON.parse(readFileSync(allowPath, 'utf8'));
if (allow.format !== 'aaavs-release-avs' || allow.version !== 1 || !Array.isArray(allow.presets) || allow.presets.length !== 7) {
  fail('expected aaavs-release-avs v1 with exactly seven presets');
}
if (allow.presets.filter((preset) => preset.boot === true).length !== 1 || allow.presets.find((preset) => preset.boot)?.fileName !== 'UnConeD - Daedalus.avs') {
  fail('Daedalus must be the sole boot preset');
}

const attribution = readFileSync(resolve(root, 'docs/PRESET-CREDITS.md'), 'utf8');
const notices = readFileSync(resolve(root, 'THIRD-PARTY-NOTICES.md'), 'utf8');
for (const preset of allow.presets) {
  const file = resolve(root, 'assets/avs-presets', preset.collection, preset.fileName);
  const bytes = readFileSync(file);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (bytes.byteLength !== preset.bytes) fail(`${preset.fileName}: byte length drift`);
  if (digest !== preset.sha256) fail(`${preset.fileName}: SHA-256 drift (${digest})`);
  if (/\.bmp/i.test(bytes.toString('latin1'))) fail(`${preset.fileName}: contains a bitmap reference`);
  const escaped = preset.fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!new RegExp('^\\|\\s*`' + escaped + '`\\s*\\|', 'm').test(attribution)) {
    fail(`${preset.fileName}: missing credits row`);
  }
  for (const required of [preset.fileName, preset.author, preset.notice]) {
    if (!notices.includes(required)) fail(`${preset.fileName}: third-party notices omit ${required === preset.notice ? 'the embedded notice' : required}`);
  }
}

// A public export keeps only the seven allowlisted presets, all in community-picks; the rest of the development corpus is private.
const expectedTopLevel = new Set(isPublicExport(root) ? ['community-picks'] : ['community-picks', 'winamp-5-picks']);
const actualTopLevel = new Set(readdirSync(resolve(root, 'assets/avs-presets')));
for (const name of expectedTopLevel) if (!actualTopLevel.has(name)) fail(`missing corpus collection ${name}`);
for (const name of actualTopLevel) if (!expectedTopLevel.has(name)) fail(`unexpected top-level corpus entry ${name}`);

const releaseRows = readFileSync(resolve(root, 'src/avs/bundled-presets.release.generated.ts'), 'utf8');
const rowNames = [...releaseRows.matchAll(/fileName: "([^"]+\.avs)"/g)].map((match) => match[1]);
if (rowNames.length !== 7 || rowNames[0] !== 'UnConeD - Daedalus.avs') fail('release catalog must contain seven rows with Daedalus first');
for (const preset of allow.presets) if (!rowNames.includes(preset.fileName)) fail(`release catalog missing ${preset.fileName}`);

const generator = spawnSync(process.execPath, [resolve(root, 'tools/generate-bundled-avs-presets.mjs'), '--release', '--check'], {
  cwd: root, encoding: 'utf8', stdio: 'pipe',
});
if (generator.status !== 0) fail(`release generator check failed:\n${generator.stdout}\n${generator.stderr}`);
// Spotifast is a separate project outside this repository: no Player build
// has a Spotifast entry, and the package builder and verifier name none of its sources.
const { playerOptions } = await import('./build-standalone.mjs');
for (const release of [false, true]) {
  if (playerOptions({ release }).entryPoints.some((entry) => /spotifast/i.test(entry))) fail('Player build includes a Spotifast entry');
}
for (const file of ['tools/build-release.mjs', 'tools/check-release-package.mjs', 'tools/release-verify.mjs']) {
  if (/spotifast|desktop\//i.test(readFileSync(resolve(root, file), 'utf8'))) fail(`${file} names Spotifast or desktop sources`);
}
console.log('release-allowlist: PASS (7 exact presets, credits, notices, bitmap and collection guards, generated catalog, no Spotifast)');
