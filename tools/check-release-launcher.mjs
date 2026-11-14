import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = readFileSync(path.join(root, 'tools/release/START-AAAVS.bat'), 'utf8').replaceAll('\r\n', '\n');
assert.match(source, /^  set "READY="$/m, 'readiness starts unset so a failed first probe cannot pass');
assert.match(source, /^  for \/L %%I in \(1,1,120\) do \($/m, 'probe retries have a fixed upper bound');
assert.match(source, /^    if not errorlevel 1 set "READY=1"$/m, 'only a successful identity probe marks the server ready');
assert.match(source, /^    if defined READY goto :ready$/m, 'browser launch is reached only after readiness succeeds');

function simulateReadiness(responses, maximum = 120) {
  let ready = false, attempts = 0;
  for (const response of responses.slice(0, maximum)) {
    attempts++;
    if (response) { ready = true; break; }
  }
  return { ready, attempts };
}
assert.deepEqual(simulateReadiness([false, false, true]), { ready: true, attempts: 3 }, 'false probes retry until success');
assert.deepEqual(simulateReadiness(Array(120).fill(false)), { ready: false, attempts: 120 }, 'persistent failure stops at the retry bound');
console.log('release-launcher: PASS (failed probe retries, success advances, timeout is bounded; no browser launched)');
