import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { assertBuildOutputPath } from './clean-build-output.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function checkedPath(root, relative, kind) {
  const absolute = assertBuildOutputPath(root, relative);
  const info = lstatSync(absolute);
  if (info.isSymbolicLink()) throw new Error(`Release evidence path is linked: ${relative}`);
  if (kind === 'file' && !info.isFile()) throw new Error(`Release evidence path is not a regular file: ${relative}`);
  if (kind === 'directory' && !info.isDirectory()) throw new Error(`Release evidence path is not a directory: ${relative}`);
  return absolute;
}

/** Validate the exact package outputs created for this candidate before executing anything from them. */
export function verifyReleasePackageEvidence({ root, version, commit }) {
  root = path.resolve(root);
  const stem = `aaavs-v${version}-windows-x64`;
  const receiptRelative = `release/${stem}.receipt.json`;
  const zipRelative = `release/${stem}.zip`;
  const sidecarRelative = `${zipRelative}.sha256`;
  const extractedRelative = `release/${stem}-extracted`;
  const receiptPath = checkedPath(root, receiptRelative, 'file');
  const zipPath = checkedPath(root, zipRelative, 'file');
  const sidecarPath = checkedPath(root, sidecarRelative, 'file');
  const extractedPath = checkedPath(root, extractedRelative, 'directory');

  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  if (receipt.commit !== commit || receipt.version !== version) throw new Error('Package receipt does not identify this candidate');
  if (receipt.extracted !== extractedRelative) throw new Error('Package receipt extraction path is not the expected release directory');
  if (typeof receipt.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(receipt.sha256)) throw new Error('Package receipt has an invalid ZIP SHA-256');

  const actualZipHash = sha256(readFileSync(zipPath));
  const receiptHash = receipt.sha256.toLowerCase();
  if (actualZipHash !== receiptHash) throw new Error('Package ZIP hash differs from its receipt');
  const sidecar = readFileSync(sidecarPath, 'utf8');
  const sidecarMatch = /^([a-f0-9]{64})  ([^\r\n]+)\r?\n?$/i.exec(sidecar);
  if (!sidecarMatch || sidecarMatch[1].toLowerCase() !== actualZipHash || sidecarMatch[2] !== path.posix.basename(zipRelative)) {
    throw new Error('Package ZIP sidecar does not match the verified ZIP');
  }
  return { receipt, extractedPath };
}
