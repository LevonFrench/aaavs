import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { commandArgs, expandChecks, runCommand, checkChain } from './check-chain.mjs';

const dir = mkdtempSync(join(tmpdir(), 'aaavs-chain-'));
try {
  writeFileSync(join(dir, 'ok.mjs'), 'process.exit(0);');
  writeFileSync(join(dir, 'fail.mjs'), 'process.exit(7);');
  writeFileSync(join(dir, 'slow.mjs'), 'setInterval(() => {}, 1000);');
  writeFileSync(join(dir, 'never.mjs'), 'throw Error("must not execute");');
  assert.deepEqual(commandArgs('node "a b.mjs"'), [process.execPath, ['a b.mjs']]);
  assert.equal(commandArgs('tsc --noEmit', dir)[1][0], resolve(dir, 'node_modules/typescript/bin/tsc'));
  assert.throws(() => commandArgs('powershell dangerous'), /Unsupported/);
  const scripts = { a: 'node ok.mjs && npm run b', b: 'node ok.mjs && tsc --noEmit' };
  assert.deepEqual(expandChecks(scripts, ['a', 'b']), ['node ok.mjs', 'tsc --noEmit']);
  assert.throws(() => expandChecks({ a: 'npm run a' }, ['a']), /Recursive/);
  assert.throws(() => expandChecks({}, ['no']), /Unknown/);
  assert.equal((await runCommand('node ok.mjs', { cwd: dir, stdio: 'ignore' })).code, 0);
  const failed = await runCommand('node fail.mjs', { cwd: dir, stdio: 'ignore' });
  assert.equal(failed.code, 7); assert.equal(failed.timedOut, false);
  const timed = await runCommand('node slow.mjs', { cwd: dir, timeoutMs: 200, stdio: 'ignore' });
  assert.equal(timed.timedOut, true); assert.notEqual(timed.code, 0); assert.ok(timed.seconds < 10);
  // A timed-out parent must not leave its descendant running.
  writeFileSync(join(dir, 'child.mjs'), 'import {writeFileSync} from "node:fs"; writeFileSync("child.pid", String(process.pid)); setInterval(() => {},1000);');
  writeFileSync(join(dir, 'tree.mjs'), 'import {spawn} from "node:child_process"; spawn(process.execPath,["child.mjs"],{stdio:"ignore"}); setInterval(() => {},1000);');
  assert.equal((await runCommand('node tree.mjs', { cwd: dir, timeoutMs: 1500, stdio: 'ignore' })).timedOut, true);
  const descendant = Number(readFileSync(join(dir, 'child.pid'), 'utf8'));
  assert.throws(() => process.kill(descendant, 0), /ESRCH/);
  const logs = [], log = value => logs.push(value);
  const r = await checkChain(['all'], { cwd: dir, scripts: { all: 'node ok.mjs && node fail.mjs && node never.mjs' }, log });
  assert.equal(r.passed, false); assert.equal(r.results.length, 2); assert.equal(r.partial, false);
  assert.ok(logs.some(value => value.startsWith('FAILED code=7')));
  const partial = await checkChain(['all', '--only', 'ok.mjs'], { cwd: dir, scripts: { all: 'node ok.mjs && node never.mjs' }, log });
  assert.equal(partial.passed, true); assert.equal(partial.partial, true); assert.equal(partial.results.length, 1);
  assert.ok(logs.some(value => value.startsWith('PASS PARTIAL')));
  await assert.rejects(checkChain(['all', '--only', 'node'], { cwd: dir, scripts: { all: 'node ok.mjs && node never.mjs' }, log }), /exactly one/);
  console.log('PASS check chain: ordered deduplication, no shell, failures, timeout/tree cleanup, PARTIAL selection');
} finally { rmSync(dir, { recursive: true, force: true }); }
