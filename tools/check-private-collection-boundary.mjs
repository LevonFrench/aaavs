import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'aaavs-private-boundary-'));
const preload = join(scratch, 'deny-collection.mjs');
const checks = [
  'run-avs-movement-eel-gpu-check.mjs',
  'run-avs-gpu-effects-check.mjs',
  'run-avs-dynamic-movement-gpu-check.mjs',
  'run-avs-dynamic-movement-resident-gpu-check.mjs',
];
try {
  // Stop an accidental probe before the operating system can follow any collection link.
  writeFileSync(preload, `
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';
const target = path.resolve(process.cwd(), 'avs presets').toLowerCase();
function inspect(value) {
  if (value instanceof URL) value = fileURLToPath(value);
  if (Buffer.isBuffer(value)) value = value.toString();
  if (typeof value !== 'string') return;
  const resolved = path.resolve(value).toLowerCase();
  if (resolved === target || resolved.startsWith(target + path.sep)) {
    console.error('PRIVATE_COLLECTION_ACCESS_ATTEMPT');
    throw new Error('Private collection access forbidden by opt-out test');
  }
}
for (const name of ['existsSync', 'readdirSync', 'readFileSync', 'statSync', 'lstatSync', 'openSync', 'realpathSync', 'accessSync']) {
  const original = fs[name];
  const guarded = function (value, ...args) { inspect(value); return original.call(this, value, ...args); };
  if (original.native) guarded.native = function (value, ...args) { inspect(value); return original.native.call(this, value, ...args); };
  fs[name] = guarded;
}
syncBuiltinESMExports();
`);
  for (const required of ['0', '1']) for (const check of checks) {
    const result = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(root, 'tools', check)], {
      cwd: root, encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, AAAVS_PRIVATE_COLLECTION: '0', AAAVS_REQUIRE_PRIVATE_COLLECTION: required },
    });
    assert.ifError(result.error);
    const output = `${result.stdout}${result.stderr}`;
    assert.doesNotMatch(output, /PRIVATE_COLLECTION_ACCESS_ATTEMPT/, `${check}: opt-out must not even probe the local collection`);
    assert.match(output, /^SKIPPED private collection:/m, `${check}: private audit skip is explicit`);
    if (required === '0') assert.equal(result.status, 0, output);
    else {
      assert.notEqual(result.status, 0, `${check}: required private audit must fail when disabled`);
      assert.match(output, /AAAVS_REQUIRE_PRIVATE_COLLECTION=1/);
    }
  }
  console.log('Private collection boundary PASS: four legacy CPU audits skip without any filesystem probe; required mode fails (8 subprocess cases).');
} finally {
  const absolute = resolve(scratch);
  assert.ok(absolute.startsWith(resolve(tmpdir()) + '\\') || absolute.startsWith(resolve(tmpdir()) + '/'));
  rmSync(absolute, { recursive: true, force: true });
}
