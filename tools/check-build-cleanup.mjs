import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, symlinkSync, unlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanBuildOutput } from './clean-build-output.mjs';
const base = mkdtempSync(join(tmpdir(), 'aaavs-clean-')), root = join(base, 'root'), outside = join(base, 'outside');
mkdirSync(root); mkdirSync(outside); writeFileSync(join(outside, 'keep'), 'keep');
try {
  assert.throws(() => cleanBuildOutput(root, '..'), /outside/);
  assert.throws(() => cleanBuildOutput(root, '.'), /root/);
  symlinkSync(join(outside, 'absent'), join(root, 'dangling'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => cleanBuildOutput(root, 'dangling/child'), /through link/);
  unlinkSync(join(root, 'dangling'));
  mkdirSync(join(root, 'dist')); writeFileSync(join(root, 'dist', 'stale.js'), 'stale');
  symlinkSync(outside, join(root, 'dist', 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => cleanBuildOutput(root, 'dist'), /linked content/);
  assert.throws(() => cleanBuildOutput(root, 'dist/linked/child'), /through link/);
  assert.equal(existsSync(join(outside, 'keep')), true);
  unlinkSync(join(root, 'dist', 'linked'));
  cleanBuildOutput(root, 'dist'); assert.equal(existsSync(join(root, 'dist')), false);
  assert.equal(existsSync(join(outside, 'keep')), true);
  console.log('PASS build cleanup: confined paths, no linked ancestors or children, unrelated files retained');
} finally { if (existsSync(join(root, 'dist', 'linked'))) unlinkSync(join(root, 'dist', 'linked')); rmSync(base, { recursive: true, force: true }); }
