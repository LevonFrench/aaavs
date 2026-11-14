// Real engine loader + exact exported rectangle/root/timing round trips. Private paths are CLI-only.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { loadAssetPackModule, fsPackSource } from './asset-pack-fs-source.mjs';
const dir = resolve(process.argv[2]);
const A = await loadAssetPackModule();
const result = await A.loadAssetPack(fsPackSource(A, dir));
assert.equal(result.status, 'loaded', JSON.stringify(result.issues));
assert.equal(result.pack.manifest.status, 'needs-review');
const receipt = JSON.parse(readFileSync(join(dir, 'qa/export-receipt.json'), 'utf8'));
let frames = 0;
for (const [id, expected] of Object.entries(receipt.clips)) {
  const clip = result.pack.clip(id), actual = result.pack.clipFrames(id);
  assert.equal(clip.verb, expected.verb); assert.equal(clip.loop, expected.loop); assert.deepEqual(clip.big, expected.big);
  assert.equal(actual.length, expected.frames.length);
  actual.forEach((f, i) => { const e = expected.frames[i]; assert.deepEqual(f.rect, e.rect); assert.deepEqual(f.anchor, e.anchor); assert.deepEqual(f.trim, e.trim); assert.equal(f.hold, e.hold); frames++; });
}
console.log(`Exported pack PASS: engine loader accepted; ${Object.keys(receipt.clips).length} clips, ${frames} exact rect/anchor/trim/duration round trips.`);
