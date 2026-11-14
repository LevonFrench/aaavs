import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { classifyFrameIdentity, identityHasFailure } from './show-frame-identity.mjs';

const fixturePath = fileURLToPath(new URL('./fixtures/show-frame-identity.json', import.meta.url));
const cases = JSON.parse(readFileSync(fixturePath, 'utf8'));
const results = cases.map((row) => {
  const status = classifyFrameIdentity(row);
  assert.equal(status, row.expected, row.name);
  return status;
});
assert.equal(identityHasFailure(results), true, 'the negative fixture must make the run fail');
assert.equal(identityHasFailure(['identical', 'noise']), false, 'identity and measured noise must remain passing');
console.log(`show frame identity: ${cases.length} fixtures passed (unverified pixels fail closed)`);
