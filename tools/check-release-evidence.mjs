import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyReleasePackageEvidence } from './release-evidence.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'aaavs-release-evidence-'));
const version = '0.1.0', commit = 'a'.repeat(40), stem = `aaavs-v${version}-windows-x64`;
const release = path.join(root, 'release'), extracted = path.join(release, `${stem}-extracted`);
const zip = path.join(release, `${stem}.zip`), sidecar = `${zip}.sha256`, receipt = path.join(release, `${stem}.receipt.json`);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const zipBytes = Buffer.from('fixture zip bytes');
function validFixture() {
  mkdirSync(extracted, { recursive: true });
  writeFileSync(zip, zipBytes);
  writeFileSync(sidecar, `${hash(zipBytes)}  ${stem}.zip\n`);
  writeFileSync(receipt, JSON.stringify({ version, commit, sha256: hash(zipBytes), extracted: `release/${stem}-extracted` }));
}
try {
  validFixture();
  assert.equal(verifyReleasePackageEvidence({ root, version, commit }).extractedPath, extracted);

  let value = JSON.parse(readFileSync(receipt, 'utf8'));
  value.extracted = '../../outside'; writeFileSync(receipt, JSON.stringify(value));
  assert.throws(() => verifyReleasePackageEvidence({ root, version, commit }), /expected release directory/);

  validFixture(); value = JSON.parse(readFileSync(receipt, 'utf8'));
  value.sha256 = '0'.repeat(64); writeFileSync(receipt, JSON.stringify(value));
  assert.throws(() => verifyReleasePackageEvidence({ root, version, commit }), /differs from its receipt/);

  validFixture(); writeFileSync(sidecar, `${'0'.repeat(64)}  ${stem}.zip\n`);
  assert.throws(() => verifyReleasePackageEvidence({ root, version, commit }), /sidecar/);

  validFixture(); writeFileSync(zip, Buffer.from('tampered zip bytes'));
  assert.throws(() => verifyReleasePackageEvidence({ root, version, commit }), /differs from its receipt/);

  validFixture(); rmdirSync(extracted);
  let linked = false;
  try { symlinkSync(root, extracted, process.platform === 'win32' ? 'junction' : 'dir'); linked = true; }
  catch (error) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
    console.log(`SKIPPED linked-path fixture: ${error.code}`);
  }
  if (linked) {
    try { assert.throws(() => verifyReleasePackageEvidence({ root, version, commit }), /link/i); }
    finally {
      if (lstatSync(extracted).isSymbolicLink()) {
        if (process.platform === 'win32') rmdirSync(extracted); else unlinkSync(extracted);
      }
    }
  }

  validFixture(); rmSync(release, { recursive: true, force: true });
  linked = false;
  try { symlinkSync(root, release, process.platform === 'win32' ? 'junction' : 'dir'); linked = true; }
  catch (error) {
    if (!['EPERM', 'EACCES', 'ENOTSUP'].includes(error.code)) throw error;
    console.log(`SKIPPED linked-ancestor fixture: ${error.code}`);
  }
  if (linked) {
    try { assert.throws(() => verifyReleasePackageEvidence({ root, version, commit }), /link/i); }
    finally {
      if (lstatSync(release).isSymbolicLink()) {
        if (process.platform === 'win32') rmdirSync(release); else unlinkSync(release);
      }
    }
  }
  console.log('PASS release evidence: exact extraction path, receipt hash, ZIP bytes, sidecar, and linked path rejection');
} finally {
  rmSync(root, { recursive: true, force: true });
}
