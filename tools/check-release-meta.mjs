import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isPublicExport, releaseTagsAtHead } from './release/source-tree.mjs';
import { LRCLIB_AGENT } from './lrclib-client.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8'));
assert.match(readFileSync(resolve(root, 'LICENSE'), 'utf8'), /^MIT License/);
assert.equal(pkg.license, 'MIT'); assert.equal(pkg.private, true);
assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/);
assert.equal(lock.version, pkg.version); assert.equal(lock.packages[''].version, pkg.version);
assert.equal(lock.packages[''].license, 'MIT');
assert.ok(LRCLIB_AGENT.startsWith(`AAAVS/${pkg.version} `), 'LRCLIB agent must carry the release version');
const tags = releaseTagsAtHead(root);
for (const tag of tags) assert.equal(tag, `v${pkg.version}`, 'HEAD release tag must match metadata');
let links = 0;
// docs/DECISIONS.md is the working repository's decision log; a public export does not carry it.
for (const name of ['README.md', 'CHANGELOG.md', ...(isPublicExport(root) ? [] : ['docs/DECISIONS.md'])]) {
  const file = resolve(root, name), text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(/\[[^\]]*\]\((<[^>]+>|[^\s)]+)(?:\s+"[^"]*")?\)/g)) {
    const url = match[1].replace(/^<|>$/g, '');
    if (/^(?:https?:|mailto:|#)/i.test(url)) continue;
    const target = decodeURIComponent(url.split(/[?#]/)[0]);
    assert.ok(!isAbsolute(target) && !/^[A-Za-z]:/.test(target), `${name}: use portable relative links: ${url}`);
    assert.ok(existsSync(resolve(dirname(file), target)), `${name}: missing link target ${url}`);
    links++;
  }
}
console.log(`PASS release metadata: v${pkg.version}, MIT/private, lock and LRCLIB aligned, ${links} relative links, ${tags.length} HEAD release tags`);
