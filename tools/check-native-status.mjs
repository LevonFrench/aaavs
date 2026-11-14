import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { nativeSrc } from './native-src.mjs';
const temp = mkdtempSync(join(tmpdir(), 'aaavs-native-src-'));
try {
  const root = resolve(temp, 'worktrees/task'), main = resolve(temp, 'repos/aaavs'), commonDir = resolve(main, '.git');
  mkdirSync(root, { recursive: true }); mkdirSync(commonDir, { recursive: true });
  const sibling = resolve(root, '../aaavsmpc/src/mpc-hc'), shared = resolve(main, '../aaavsmpc/src/mpc-hc');
  const missing = resolve(temp, 'missing');
  assert.equal(nativeSrc({ root, env: { AAAVS_NATIVE_SRC: missing }, commonDir }), missing, 'missing explicit override is authoritative');
  assert.equal(nativeSrc({ root, env: {}, commonDir }), sibling, 'no native tree yields ordinary sibling');
  mkdirSync(shared, { recursive: true });
  assert.equal(nativeSrc({ root, env: {}, commonDir }), shared, 'read checks may discover common-dir sibling');
  assert.equal(nativeSrc({ root, env: {}, commonDir, write: true }), sibling, 'writes never discover common-dir sibling');
  mkdirSync(sibling, { recursive: true });
  assert.equal(nativeSrc({ root, env: {}, commonDir }), sibling, 'ordinary sibling wins');
  for (const required of ['0', '1']) {
    const result = spawnSync(process.execPath, ['tools/check-aaavs-settings-contract.mjs'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, AAAVS_NATIVE_SRC: missing, AAAVS_REQUIRE_NATIVE: required } });
    assert.match(result.stdout, /SKIPPED native conformance/);
    assert.equal(result.status === 0, required === '0', result.stderr);
    if (required === '1') assert.match(result.stderr, /AAAVS_REQUIRE_NATIVE=1/);
  }
  console.log('PASS native conformance: resolver priority, read-only fallback, explicit SKIPPED and required-mode failure');
} finally { rmSync(temp, { recursive: true, force: true }); }
