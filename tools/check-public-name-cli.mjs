import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = mkdtempSync(path.join(tmpdir(), 'aaavs-public-name-cli-'));
try {
  const packageRoot = path.join(fixture, 'package');
  mkdirSync(packageRoot);
  writeFileSync(path.join(packageRoot, 'README.txt'), 'Resident Evil');
  const wrapper = path.join(root, 'tools', 'check-public-names.mjs');
  const result = spawnSync(process.execPath, [wrapper, '--package', packageRoot], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
  });
  assert.notEqual(result.status, 0, 'CLI must reject an injected public franchise label');
  assert.match(`${result.stdout}${result.stderr}`, /Resident Evil/, 'CLI failure should identify the injected label');
  console.log('public-name CLI: injected package label rejected through check-public-names.mjs');
} finally {
  rmSync(fixture, { recursive: true, force: true });
}
