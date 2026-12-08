import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, readdirSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installAvsPresets } from './install-avs-presets.mjs';
import { installNervPresets } from './install-nerv-presets.mjs';
import { installShowPresets } from './install-show-presets.mjs';
import { installReleaseRemastered, releaseRemasteredManifest } from './install-release-remastered.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const SHOWS = ['cinema', 'haul', 'type-wall', 'vj', 'night-desk'];
function protectedCollectionPath() {
  try {
    const commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return path.join(path.dirname(path.resolve(root, commonDir)), 'avs presets');
  } catch {
    return path.join(root, 'avs presets');
  }
}
export function assertOutsideProtectedCollection(target, protectedCollection) {
  const normalize = value => path.resolve(value).replaceAll('\\', '/').toLowerCase().replace(/\/$/, '');
  const candidate = normalize(target), protectedPath = normalize(protectedCollection);
  if (candidate === protectedPath || candidate.startsWith(`${protectedPath}/`) || protectedPath.startsWith(`${candidate}/`)) {
    throw new Error('Refusing to install into or around the protected primary AVS collection');
  }
}
export function existingCollectionDecision({ ifMissing, exists, isDirectory }) {
  if (exists) {
    if (!isDirectory) throw new Error('Refusing to install into an existing non-directory target');
    if (ifMissing) return { skipped: true, reason: 'collection already exists' };
  }
  if (exists) throw new Error('Refusing to install into an existing release collection; use a fresh destination');
  return null;
}
function noLinks(value) {
  const absolute = path.resolve(value), volume = path.parse(absolute).root; let current = volume;
  for (const part of absolute.slice(volume.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part); let info;
    try { info = lstatSync(current); } catch (error) { if (error.code === 'ENOENT') break; throw error; }
    if (info.isSymbolicLink()) throw new Error(`Collection path is a link: ${current}`);
    const norm = text => process.platform === 'win32' ? text.toLowerCase() : text;
    if (norm(realpathSync.native(current)) !== norm(current)) throw new Error(`Collection path is redirected: ${current}`);
  }
  if (process.platform === 'win32') {
    const script = "$ErrorActionPreference='Stop';$p=$env:AAAVS_RELEASE_TARGET;$c=$p;while($c){if(Test-Path -LiteralPath $c){if((Get-Item -LiteralPath $c -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){exit 42}};$c=[IO.Path]::GetDirectoryName($c)}";
    try { execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], { env: { ...process.env, AAAVS_RELEASE_TARGET: absolute }, stdio: 'pipe', windowsHide: true }); }
    catch (error) { throw new Error(error.status === 42 ? 'Collection path contains a link or reparse point' : 'Cannot verify collection path attributes'); }
  }
}
export async function installReleaseCollection(target, { ifMissing = false } = {}) {
  if (typeof target !== 'string' || !target.trim()) throw new Error('Supply a collection directory');
  const collection = path.resolve(target);
  const exists = existsSync(collection);
  if (ifMissing && exists) {
    noLinks(collection);
    const decision = existingCollectionDecision({ ifMissing, exists: true, isDirectory: lstatSync(collection).isDirectory() });
    if (decision) return decision;
  }
  const protectedCollection = protectedCollectionPath();
  if (existsSync(protectedCollection)) assertOutsideProtectedCollection(collection, protectedCollection);
  noLinks(collection);
  if (exists) existingCollectionDecision({ ifMissing: false, exists: true, isDirectory: lstatSync(collection).isDirectory() });
  mkdirSync(collection, { recursive: true }); noLinks(collection);
  const result = { avs: installAvsPresets(collection), nerv: installNervPresets(collection), shows: {} };
  for (const show of SHOWS) result.shows[show] = installShowPresets(collection, show);
  result.remastered = installReleaseRemastered(collection);
  const catalog = path.join(collection, 'catalog', 'presets.json'); noLinks(catalog);
  const parsed = JSON.parse(readFileSync(catalog, 'utf8'));
  const counts = Object.fromEntries(["avs", "nerv", "show"].map(kind => [kind, parsed.presets.filter(row => row.kind === kind).length]));
  const remastered = releaseRemasteredManifest().count, expectedAvs = 7 + remastered, expectedTotal = expectedAvs + 16 + 56;
  if (parsed.presets.length !== expectedTotal) throw new Error(`Expected ${expectedTotal} release collection rows, found ${parsed.presets.length}: ${JSON.stringify(counts)}`);
  if (counts.avs !== expectedAvs || counts.nerv !== 16 || counts.show !== 56) throw new Error(`Unexpected release collection counts: ${JSON.stringify(counts)}`);
  if (parsed.presets.filter(row => row.folder === 'REMASTERED').length !== remastered) throw new Error('Release collection REMASTERED folder row count differs from the manifest');
  const ratings = path.join(collection, 'catalog', 'ratings.lock'); noLinks(ratings); if (existsSync(ratings)) { if (!lstatSync(ratings).isFile()) throw new Error('Unexpected ratings lock object'); unlinkSync(ratings); }
  const dependencies = JSON.parse(readFileSync(path.join(collection, 'catalog', 'dependencies.json'), 'utf8'));
  if (JSON.stringify(dependencies) !== '{"dependencies":[]}') throw new Error('Release bitmap dependencies must be empty');
  return { skipped: false, counts, total: parsed.presets.length };
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    const args = process.argv.slice(2), target = args.shift();
    if (!target || args.some(arg => arg !== '--if-missing')) throw new Error('usage: node tools/install-release-collection.mjs <absolute-target> [--if-missing]');
    console.log(JSON.stringify(await installReleaseCollection(target, { ifMissing: args.includes('--if-missing') }), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
