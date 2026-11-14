import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertExactAvsCatalogIdentities } from './release/catalog-identity.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const allowlist = JSON.parse(readFileSync(path.join(root, 'tools/release/avs-allowlist.json'), 'utf8'));
const hashes = allowlist.presets.map(row => row.sha256);
const validRows = hashes.map(sha256 => ({ kind: 'avs', sha256 }));

assert.deepEqual(assertExactAvsCatalogIdentities(validRows, hashes).sort(), [...hashes].sort(), 'the exact allowlisted seven-row catalog passes');
const duplicateAndOmission = validRows.map(row => ({ ...row }));
duplicateAndOmission[0].sha256 = duplicateAndOmission[1].sha256;
assert.throws(() => assertExactAvsCatalogIdentities(duplicateAndOmission, hashes), /must be unique/, 'a duplicate row cannot mask an omitted allowed preset');
assert.throws(() => assertExactAvsCatalogIdentities(validRows.slice(1), hashes), /Expected 7 AVS catalog rows, found 6/, 'an omitted row is rejected');
console.log('release-catalog-identity: PASS (exact seven allowed hashes; duplicate/omission fixtures rejected)');
