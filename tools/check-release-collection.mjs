import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertOutsideProtectedCollection, existingCollectionDecision, installReleaseCollection } from './install-release-collection.mjs';
import { releaseRemasteredManifest } from './install-release-remastered.mjs';

const scratch = mkdtempSync(path.join(tmpdir(), 'aaavs-release-collection-'));
let checks = 0; const check = (value, message) => { assert.ok(value, message); checks++; };
let nestedLink, poisoned;
try {
  const protectedFixture = path.join(scratch, 'primary-checkout', 'avs presets');
  assert.throws(() => assertOutsideProtectedCollection(protectedFixture, protectedFixture), /protected/); checks++;
  assert.throws(() => assertOutsideProtectedCollection(path.join(protectedFixture, 'child'), protectedFixture), /protected/); checks++;
  assert.throws(() => assertOutsideProtectedCollection(path.dirname(protectedFixture), protectedFixture), /protected/); checks++;
  assert.doesNotThrow(() => assertOutsideProtectedCollection(path.join(scratch, 'fresh destination'), protectedFixture)); checks++;
  mkdirSync(protectedFixture, { recursive: true }); // synthetic primary checkout only; never inspect the owner collection
  const protectedExistingDecision = existingCollectionDecision({ ifMissing: true, exists: true, isDirectory: lstatSync(protectedFixture).isDirectory() });
  assert.deepEqual(protectedExistingDecision, { skipped: true, reason: 'collection already exists' }); checks++;
  assert.throws(() => assertOutsideProtectedCollection(protectedFixture, protectedFixture), /protected/); checks++;
  assert.equal(existingCollectionDecision({ ifMissing: true, exists: false, isDirectory: false }), null); checks++;

  const collection = path.join(scratch, 'fresh collection');
  const result = await installReleaseCollection(collection);
  const remasteredManifest = releaseRemasteredManifest(), remasteredCount = remasteredManifest.count;
  assert.deepEqual(result.counts, { avs: 7 + remasteredCount, nerv: 16, show: 56 }); checks++;
  const catalogFile = path.join(collection, 'catalog', 'presets.json'), catalog = JSON.parse(readFileSync(catalogFile, 'utf8'));
  check(catalog.presets.length === 79 + remasteredCount, 'collection rows: 79 plus the remastered set');
  check(catalog.presets.filter(row => row.kind === 'show' && row.folder === 'Night Desk').length === 14, 'fourteen Night Desk plates');
  check(catalog.presets.filter(row => row.kind === 'avs' && row.folder !== 'REMASTERED').length === 7, 'seven allowlisted AVS rows outside REMASTERED');
  for (const item of remasteredManifest.presets) {
    const row = catalog.presets.find(entry => entry.sha256 === item.sha256), bytes = readFileSync(path.join(collection, 'presets', 'unique', 'REMASTERED', item.file));
    check(row?.folder === 'REMASTERED' && row.kind === 'avs' && row.rating === undefined && bytes.length === item.bytes && createHash('sha256').update(bytes).digest('hex') === item.sha256, `REMASTERED row and bytes: ${item.file}`);
  }
  check(catalog.presets.filter(row => row.kind === 'avs' && row.folder !== 'REMASTERED').every(row => row.occurrences?.some(o => o.package_id === 'aaavs-bundled' && o.original_path.startsWith('community-picks/'))), 'AVS occurrence mapping');
  const allowlist = JSON.parse(readFileSync(new URL('./release/avs-allowlist.json', import.meta.url), 'utf8'));
  for (const entry of allowlist.presets) {
    const file = path.join(collection, 'presets', 'unique', entry.fileName);
    const bytes = readFileSync(file); check(bytes.length === entry.bytes && createHash('sha256').update(bytes).digest('hex') === entry.sha256, `AVS bytes: ${entry.fileName}`);
  }
  const validation = JSON.parse(readFileSync(path.join(collection, 'catalog', 'parser-validation.json'), 'utf8'));
  check(validation.results.filter(row => row.kind === 'avs').length === 7 && validation.results.filter(row => row.kind === 'avs').every(row => row.status === 'unknown'), 'AVS parser status remains unknown');
  check(validation.results.filter(row => row.status === 'lossless').length === remasteredCount, 'one lossless parser row per remaster');
  check(JSON.stringify(JSON.parse(readFileSync(path.join(collection, 'catalog', 'dependencies.json'), 'utf8'))) === '{"dependencies":[]}', 'empty bitmap dependency catalog');
  check(!existsSync(path.join(collection, 'catalog', 'ratings.lock')), 'ratings lock removed after staging');
  check(!existsSync(path.join(collection, 'catalog', 'avs-install.lock')) && !existsSync(path.join(collection, 'catalog', 'nerv-install.lock')), 'installer locks removed');
  const sentinelDir = path.join(scratch, 'poisoned-target'); mkdirSync(sentinelDir);
  const sentinel = path.join(sentinelDir, 'must-not-change.txt'); writeFileSync(sentinel, 'poison');
  const existing = path.join(scratch, 'existing-target'); mkdirSync(existing);
  writeFileSync(path.join(existing, 'keep.txt'), 'keep');
  nestedLink = path.join(existing, 'nested-link');
  try { symlinkSync(sentinelDir, nestedLink, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (process.platform === 'win32' && ['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) throw new Error(`Cannot create nested junction fixture: ${error.code}`); throw error; }
  await assert.rejects(installReleaseCollection(existing), /existing release collection/i); checks++;
  assert.deepEqual(await installReleaseCollection(existing, { ifMissing: true }), { skipped: true, reason: 'collection already exists' }); checks++;
  check(readFileSync(path.join(existing, 'keep.txt'), 'utf8') === 'keep' && readFileSync(sentinel, 'utf8') === 'poison', 'existing target skip leaves both target and nested-link destination unchanged');

  poisoned = path.join(scratch, 'avs presets');
  try { symlinkSync(sentinelDir, poisoned, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (process.platform === 'win32' && ['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) throw new Error(`Cannot create junction fixture: ${error.code}`); throw error; }
  await assert.rejects(installReleaseCollection(poisoned), /link|redirect|reparse/i); checks++;
  check(readFileSync(sentinel, 'utf8') === 'poison' && readdirSync(sentinelDir).length === 1, 'poisoned target was not traversed or modified');
  assert.deepEqual(await installReleaseCollection(collection, { ifMissing: true }), { skipped: true, reason: 'collection already exists' }); checks++;
  console.log(`release-collection: PASS (${checks} checks; 7 AVS plus ${remasteredCount} REMASTERED, 16 NERV, 56 show; poisoned-link refusal)`);
} finally {
  for (const link of [poisoned, nestedLink]) {
    if (!link) continue;
    try {
      const info = lstatSync(link);
      if (info.isSymbolicLink()) {
        if (process.platform === 'win32') rmdirSync(link); else unlinkSync(link);
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  rmSync(scratch, { recursive: true, force: true });
}
