import { privateCollectionEnabled, privateCollectionUnavailable } from './private-collection.mjs';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { BUNDLED_AVS_PRESETS } from '../src/avs/bundled-presets.ts';
import { parseLocalAvsCatalog } from '../src/avs/local-collection.ts';
import {
  AvsPresetSourceRegistry,
  type AvsPresetSourceAdapter,
  type AvsPresetSourceId,
} from '../src/avs/preset-sources.ts';
import { resolvePresetSchedule } from '../src/offline/schedule.ts';
import { canonicalTimebase } from '../src/offline/timebase.ts';

// The full local catalog is git-ignored machine data (`avs presets/`). A clean
// checkout does not have it; explicit opt-in checks its coverage where it exists;
// everything below runs on fixtures and the bundled bank either way.
const CATALOG = 'avs presets/catalog/presets.json';
const PARSER = 'avs presets/catalog/parser-validation.json';
const hasLocalCatalog = privateCollectionEnabled() && existsSync(CATALOG) && existsSync(PARSER);
if (!hasLocalCatalog) privateCollectionUnavailable('local preset source invariants');
let localSummary = '';
if (hasLocalCatalog) {
  const catalogJson = JSON.parse(await readFile(CATALOG, 'utf8'));
  const parserJson = JSON.parse(await readFile(PARSER, 'utf8'));
  const local = parseLocalAvsCatalog(catalogJson, parserJson, 'http://127.0.0.1:4300/').filter(entry => entry.kind === 'avs' || entry.kind === undefined);
  assert.ok(local.length > 0, 'local AVS bank is nonempty');
  assert.equal(new Set(local.map(entry => entry.id)).size, local.length, 'local source ids are unique');
  const eligible = local.filter(entry => entry.autoEligible).length;
  assert.ok(eligible > 0 && eligible <= local.length, 'eligible bank is a nonempty subset');
  assert.ok(local.filter(entry => !entry.autoEligible).every(entry => entry.unavailableReason), 'excluded entries explain why');
  // A local preset collection grows (including REMASTERED); verify every declared AVS
  // identity and exclusion rather than pinning this test to one machine snapshot.
  const declared = catalogJson.presets.filter((entry: { kind?: string }) => !['show', 'nerv', 'hud'].includes(entry.kind ?? 'avs'));
  const hashes = new Set<string>(declared.map((entry: { sha256: string }) => entry.sha256.toLowerCase()));
  assert.equal(local.length, hashes.size, 'every declared AVS identity appears exactly once');
  assert.deepEqual(new Set(local.map(entry => entry.sha256.toLowerCase())), hashes, 'no local AVS identity is lost or invented');
  const rejected = new Set<string>(parserJson.results.filter((entry: { sha256: string; status: string }) =>
    entry.status === 'parse-error' && hashes.has(entry.sha256.toLowerCase())).map((entry: { sha256: string }) => entry.sha256.toLowerCase()));
  assert.deepEqual(new Set(local.filter(entry => !entry.autoEligible).map(entry => entry.sha256.toLowerCase())), rejected, 'exact parser exclusions are retained');
  localSummary = `${local.length} local (${local.length - rejected.size} eligible + ${rejected.size} excluded)`;
}
// Fixed, machine-independent counts still detect dropped entries/exclusions.
const fixtureHashes = ['1'.repeat(64), '2'.repeat(64)];
const fixture = parseLocalAvsCatalog({ presets: fixtureHashes.map((sha256, i) => ({
  sha256, bytes: 32, display_name: `Fixture ${i}`, canonical_path: `presets/unique/${i}.avs`, kind: 'avs',
})) }, { results: fixtureHashes.map((sha256, i) => ({ sha256, status: i ? 'parse-error' : 'lossless' })) }, 'http://127.0.0.1:4300/');
assert.equal(fixture.length, 2);
assert.deepEqual(fixture.map(entry => entry.autoEligible), [true, false]);
assert.equal(BUNDLED_AVS_PRESETS.length, 124, 'bundled source count');

const loadCounts = new Map<AvsPresetSourceId, number>();
const revisions = new Map<AvsPresetSourceId, number>();
const bytesBySource = new Map<AvsPresetSourceId, Uint8Array>([
  ['bundled', new Uint8Array([1, 2, 3])],
  ['local', new Uint8Array([4, 5, 6, 7])],
  ['personal', new Uint8Array([8, 9])],
]);
const adapters: AvsPresetSourceAdapter[] = (['bundled', 'local', 'personal'] as const).map((sourceId) => ({
  id: sourceId,
  label: sourceId,
  async list() {
    const revision = revisions.get(sourceId) ?? 0;
    const bytes = bytesBySource.get(sourceId)!;
    return [
      { id: `${sourceId}-a-${revision}`, name: `${sourceId} A`, fileName: 'a.avs', collection: sourceId, byteLength: bytes.length },
      { id: `${sourceId}-excluded`, name: `${sourceId} excluded`, fileName: 'x.avs', collection: sourceId, autoEligible: false, unavailableReason: 'fixture parser exclusion' },
    ];
  },
  async load() {
    loadCounts.set(sourceId, (loadCounts.get(sourceId) ?? 0) + 1);
    return bytesBySource.get(sourceId)!.slice();
  },
}));
const registry = new AvsPresetSourceRegistry(adapters);

for (const sourceId of ['bundled', 'local', 'personal'] as const) {
  const liveSnapshot = await registry.list(sourceId);
  const offlineSnapshot = await registry.list(sourceId);
  assert.strictEqual(liveSnapshot, offlineSnapshot, `${sourceId} live/offline consumers share one snapshot object`);
  assert.equal(loadCounts.get(sourceId) ?? 0, 0, `${sourceId} listing is metadata-only`);
  const auto = await registry.autoBank(sourceId);
  assert.equal(auto.length, 1, `${sourceId} auto bank excludes unavailable presets`);
  const fixed = await registry.require(sourceId, liveSnapshot[0]!.id);
  assert.strictEqual(fixed, liveSnapshot[0], `${sourceId} fixed selection resolves the shared entry`);
  const schedule = resolvePresetSchedule({
    mode: 'auto', availablePresetIds: auto.map((entry) => entry.ledgerId), seed: 7,
    totalSamples: 384_000, bpm: 120, beatsPerBar: 4, downbeatSample: 0,
  }, canonicalTimebase());
  assert.ok(schedule.entries.every((cue) => cue.presetId === auto[0]!.ledgerId), `${sourceId} auto cue ledger uses source-qualified IDs`);
  assert.deepEqual([...await fixed.load()], [...bytesBySource.get(sourceId)!], `${sourceId} lazy bytes resolve exactly`);
  assert.equal(loadCounts.get(sourceId), 1, `${sourceId} bytes load only on selection`);
}

const beforeRefresh = await registry.list('personal');
revisions.set('personal', 1);
registry.invalidate('personal');
const afterRefresh = await registry.list('personal');
assert.notStrictEqual(afterRefresh, beforeRefresh, 'personal invalidation refreshes shared metadata');
assert.match(afterRefresh[0]!.id, /-1$/, 'personal refresh exposes current bank contents');

const unavailable = new AvsPresetSourceRegistry([{
  id: 'local', label: 'local',
  async list() { throw new Error('loopback collection is offline'); },
  async load() { throw new Error('unreachable'); },
}]);
const unavailableSnapshot = await unavailable.snapshot('local');
assert.equal(unavailableSnapshot.entries.length, 0);
assert.match(unavailableSnapshot.error ?? '', /loopback collection is offline/);

console.log(hasLocalCatalog
  ? `avs preset sources: 124 bundled, ${localSummary}, shared lazy live/offline snapshots and personal refresh passed`
  : `avs preset sources: 124 bundled, shared lazy live/offline snapshots and personal refresh passed; private local catalog checks skipped (opt-in disabled or files absent)`);
