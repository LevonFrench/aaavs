// The tracked-file view of a source tree, for a git checkout and for a public export (which has no .git).
//
// An export carries PUBLIC-EXPORT.json at its root: the source commit, and the path, size and SHA-256 of every file it holds.
// Tools that used `git ls-files`, `git rev-parse HEAD` or `git status` read this module instead, so they run unchanged in both.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const EXPORT_MANIFEST = 'PUBLIC-EXPORT.json';

/** The parsed export manifest of `root`, or null when `root` is not a public export. */
export function readExportManifest(root) {
  const file = path.join(root, EXPORT_MANIFEST);
  if (!existsSync(file)) return null;
  const manifest = JSON.parse(readFileSync(file, 'utf8'));
  if (manifest?.format !== 'aaavs-public-export' || manifest.version !== 1 || !Array.isArray(manifest.files) || !/^[0-9a-f]{40}$/.test(manifest.sourceCommit ?? '')) throw new Error(`Invalid ${EXPORT_MANIFEST}`);
  return manifest;
}
export function isPublicExport(root) { return readExportManifest(root) !== null; }

const gitOut = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

/** Forward-slash paths of the files that belong to the source tree. In an export, the manifest's files plus the manifest. */
export function trackedPaths(root) {
  const manifest = readExportManifest(root);
  if (manifest) return [...manifest.files.map(entry => entry.path), EXPORT_MANIFEST];
  return gitOut(root, ['ls-files', '-z']).split('\0').filter(Boolean).map(value => value.replaceAll('\\', '/'));
}

/** The commit the tree was built from: HEAD of a checkout, the recorded source commit of an export. */
export function sourceCommit(root) {
  return readExportManifest(root)?.sourceCommit ?? gitOut(root, ['rev-parse', 'HEAD']);
}

/** Why the tree is not clean, or an empty string. An export is clean while its files match the manifest. */
export function dirtyReason(root, { untracked = false } = {}) {
  const manifest = readExportManifest(root);
  if (!manifest) return gitOut(root, ['status', '--porcelain', ...(untracked ? [] : ['--untracked-files=no'])]);
  for (const entry of manifest.files) {
    const file = path.join(root, ...entry.path.split('/'));
    if (!existsSync(file)) return `missing: ${entry.path}`;
    if (createHash('sha256').update(readFileSync(file)).digest('hex') !== entry.sha256) return `modified: ${entry.path}`;
  }
  return '';
}

/** Release tags on the tree's commit: none for an export. */
export function releaseTagsAtHead(root) {
  if (isPublicExport(root)) return [];
  try { return gitOut(root, ['tag', '--points-at', 'HEAD', '--list', 'v*']).split(/\r?\n/).filter(Boolean); }
  catch { return []; }
}
