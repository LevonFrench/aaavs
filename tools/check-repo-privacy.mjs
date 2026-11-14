#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isPublicExport, trackedPaths } from './release/source-tree.mjs';

const root = process.cwd();
const args = process.argv.slice(2);
let scanRoot = root;
const scanIndex = args.indexOf('--scan');
if (scanIndex >= 0) {
  const candidate = args[scanIndex + 1];
  if (!candidate) failUsage('--scan requires a directory');
  scanRoot = path.resolve(candidate);
  if (!fs.existsSync(scanRoot) || !fs.lstatSync(scanRoot).isDirectory()) failUsage('--scan target must be a regular directory');
}
for (let current = scanRoot; ; current = path.dirname(current)) {
  if (fs.lstatSync(current).isSymbolicLink()) failUsage('Linked privacy scan path refused');
  if (path.dirname(current) === current) break;
}
const allowPath = path.join(root, 'tools', 'privacy-allowlist.json');
const allowlist = JSON.parse(fs.readFileSync(allowPath, 'utf8'));
const ownerName = process.env.AAAVS_PRIVACY_OWNER_NAME || process.env.USERNAME || process.env.USER || 'owner';
const findings = [];

function failUsage(message) {
  console.error(message);
  process.exit(2);
}
function sha(value) {
  return createHash('sha256').update(value.toLowerCase(), 'utf8').digest('hex');
}
function configuredOwnerEmailHash() {
  const fromEnv = process.env.AAAVS_PRIVACY_OWNER_EMAIL;
  const fromGit = spawnSync('git', ['config', '--get', 'user.email'], { cwd: root, encoding: 'utf8' });
  const value = fromEnv || (fromGit.status === 0 ? fromGit.stdout.trim() : '');
  return value ? sha(value) : '';
}
const ownerEmailHash = configuredOwnerEmailHash();
if (!ownerEmailHash) failUsage('Owner email is unavailable; set AAAVS_PRIVACY_OWNER_EMAIL or configure git user.email.');
function rel(file) {
  return path.relative(scanRoot, file).split(path.sep).join('/');
}
function filesUnder(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) failUsage('Linked privacy scan entry refused: ' + rel(full));
      if (entry.isDirectory()) {
        if (entry.name !== '.git' && entry.name !== 'node_modules') stack.push(full);
      } else if (entry.isFile()) out.push(full);
    }
  }
  return out;
}
function trackedFiles() {
  if (scanRoot !== root) return filesUnder(scanRoot);
  if (isPublicExport(root)) return trackedPaths(root).map(p => path.join(root, p));
  const git = spawnSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'buffer' });
  if (git.status === 0) return git.stdout.toString('utf8').split('\0').filter(Boolean).map(p => path.join(root, p));
  failUsage('Cannot enumerate tracked files for privacy scan');
}
function allowedMatch(relPath, kind, value) {
  const digest = sha(value);
  return Array.isArray(allowlist.entries) && allowlist.entries.some(entry =>
    entry.path === relPath && entry.kind === kind && entry.sha256 === digest &&
    typeof entry.reason === 'string' && entry.reason.trim().length > 8
  );
}function textFrom(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  const sample = bytes.subarray(0, Math.min(bytes.length, 512));
  let oddZeros = 0;
  let evenZeros = 0;
  for (let i = 0; i < sample.length; i++) if (sample[i] === 0) (i % 2 ? oddZeros++ : evenZeros++);
  if (oddZeros > sample.length / 10 && oddZeros > evenZeros * 3) return bytes.toString('utf16le');
  if (bytes.includes(0)) return null;
  return bytes.toString('utf8').replace(/^\uFEFF/, '');
}
function addFinding(relPath, text, index, kind) {
  findings.push({ file: relPath, line: 1 + (text.slice(0, index).match(/\n/g) || []).length, kind });
}
function checkText(relPath, text) {
  const checks = [
    ['drive-path', /[A-Za-z]:[\\/]+(?:projects(?:[\\/]+)|Users[\\/]+)/ig],
    ['owner-name', new RegExp(ownerName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'ig')],
    ['private-project-path', /apps[\\/](?:aaavs-private|spritedb)/ig],
  ];
  for (const [kind, regex] of checks) {
    for (const match of text.matchAll(regex)) if (!allowedMatch(relPath, kind, match[0])) addFinding(relPath, text, match.index, kind);
  }
  const emails = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/ig;
  for (const match of text.matchAll(emails)) {
    if (ownerEmailHash && sha(match[0]) === ownerEmailHash && !allowedMatch(relPath, 'public-email', match[0])) addFinding(relPath, text, match.index, 'owner-email');
  }
}
function checkFileName(relPath) {
  const base = path.posix.basename(relPath).toLowerCase();
  if (['hud-titles.json', 'titles.json', 'show-titles.json'].includes(base) || base.endsWith('titles.private.json')) {
    if (!/^tools\/fixtures(?:\/|$)/i.test(relPath)) findings.push({ file: relPath, line: 1, kind: 'private-title-file-name' });
  }
}
const files = trackedFiles();
for (const file of files) {
  const relPath = rel(file);
  checkFileName(relPath);
  let bytes;
  try {
    if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) failUsage('Non-regular privacy scan file: ' + relPath);
    bytes = fs.readFileSync(file);
  } catch { failUsage('Cannot read file for privacy scan: ' + relPath); }
  const text = textFrom(bytes);
  if (text !== null) checkText(relPath, text);
}
const unique = new Map();
for (const item of findings) unique.set(`${item.file}\0${item.line}\0${item.kind}`, item);
const result = [...unique.values()].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.kind.localeCompare(b.kind));
if (result.length) {
  for (const item of result) console.error(`${item.file}:${item.line}: ${item.kind}`);
  console.error(`Privacy scan failed with ${result.length} finding(s). Matched text is intentionally omitted.`);
  process.exit(1);
}
console.log(`Privacy scan passed (${files.length} files); exact public-font email allowlist: ${Array.isArray(allowlist.entries) ? allowlist.entries.length : 0} entries.`);
