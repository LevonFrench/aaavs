import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sourceRoot = path.join(root, 'assets', 'avs-presets');
const allowlistFile = path.join(root, 'tools', 'release', 'avs-allowlist.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function noLinks(value) {
  const absolute = path.resolve(value), volume = path.parse(absolute).root;
  let current = volume;
  for (const part of absolute.slice(volume.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    let info; try { info = lstatSync(current); } catch (error) { if (error.code === 'ENOENT') break; throw error; }
    if (info.isSymbolicLink()) throw new Error(`Linked collection paths are not writable: ${current}`);
    const normalize = text => process.platform === 'win32' ? text.toLowerCase() : text;
    if (normalize(realpathSync.native(current)) !== normalize(current)) throw new Error(`Redirected collection path: ${current}`);
  }
  if (process.platform === 'win32') {
    const script = "$ErrorActionPreference='Stop';$p=$env:AAAVS_RELEASE_TARGET;$c=$p;while($c){if(Test-Path -LiteralPath $c){if((Get-Item -LiteralPath $c -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){exit 42}};$c=[IO.Path]::GetDirectoryName($c)};if(Test-Path -LiteralPath $p){$item=Get-Item -LiteralPath $p -Force;if($item.PSIsContainer -and (Get-ChildItem -LiteralPath $p -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1)){exit 42}}";
    try { execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')], { env: { ...process.env, AAAVS_RELEASE_TARGET: absolute }, stdio: 'pipe', windowsHide: true }); }
    catch (error) { throw new Error(error.status === 42 ? 'Linked collection paths and Windows reparse points are refused' : 'Cannot verify Windows collection path attributes'); }
  }
}
function atomicJson(file, value) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  noLinks(file);
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false;
  const temp = `${file}.${randomUUID()}.writing`, fd = openSync(temp, 'wx');
  try { try { writeFileSync(fd, text, 'utf8'); fsyncSync(fd); } finally { closeSync(fd); } renameSync(temp, file); }
  finally { if (existsSync(temp)) unlinkSync(temp); }
  return true;
}
function load(file, field) {
  noLinks(file); if (!existsSync(file)) return { [field]: [] };
  if (!lstatSync(file).isFile() || lstatSync(file).size > 32 * 1024 * 1024) throw new Error(`Invalid or oversized catalog: ${file}`);
  const value = JSON.parse(readFileSync(file, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value[field])) throw new Error(`Invalid ${field} catalog`);
  return value;
}
function safeTarget(root, relative) {
  if (!relative.startsWith('presets/unique/') || !relative.endsWith('.avs') || /[\\:%\0]/.test(relative) || relative.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Invalid AVS destination');
  const full = path.join(root, ...relative.split('/')); noLinks(full); return full;
}

/** Install the seven byte-verified, explicitly allowlisted release AVS presets. */
export function installAvsPresets(target) {
  if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('Supply an absolute collection directory');
  const collection = path.resolve(target); noLinks(collection);
  const allowlist = JSON.parse(readFileSync(allowlistFile, 'utf8'));
  if (allowlist.format !== 'aaavs-release-avs' || allowlist.version !== 1 || allowlist.presets.length !== 7) throw new Error('Unsupported release AVS allowlist');
  mkdirSync(path.join(collection, 'catalog'), { recursive: true }); mkdirSync(path.join(collection, 'presets', 'unique'), { recursive: true });
  noLinks(collection); noLinks(path.join(collection, 'catalog')); noLinks(path.join(collection, 'presets', 'unique'));
  const lock = path.join(collection, 'catalog', 'avs-install.lock'); noLinks(lock); const fd = openSync(lock, 'wx');
  let ratingFd;
  try {
    const ratings = path.join(collection, 'catalog', 'ratings.lock'); noLinks(ratings); ratingFd = openSync(ratings, 'a+');
    const catalogFile = path.join(collection, 'catalog', 'presets.json'), validationFile = path.join(collection, 'catalog', 'parser-validation.json');
    const catalog = load(catalogFile, 'presets'), validation = load(validationFile, 'results');
    const byHash = new Map();
    for (const row of catalog.presets) {
      if (!row || typeof row.sha256 !== 'string' || byHash.has(row.sha256.toLowerCase())) throw new Error('Invalid or duplicate catalog identity');
      byHash.set(row.sha256.toLowerCase(), row);
    }
    let added = 0;
    for (const item of allowlist.presets) {
      if (item.collection !== 'community-picks' || !/^UnConeD - .+\.avs$/.test(item.fileName) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error('Unsafe AVS allowlist row');
      const source = path.join(sourceRoot, item.collection, item.fileName); noLinks(source);
      const bytes = readFileSync(source); if (bytes.length !== item.bytes || hash(bytes) !== item.sha256) throw new Error(`Allowlisted AVS source changed: ${item.fileName}`);
      const canonical = `presets/unique/${item.fileName}`, destination = safeTarget(collection, canonical), sha256 = item.sha256;
      let row = byHash.get(sha256);
      if (!row) {
        row = { sha256, bytes: bytes.length, kind: 'avs', canonical_path: canonical, display_name: item.fileName.replace(/\.avs$/i, ''), occurrences: [] };
        catalog.presets.push(row); byHash.set(sha256, row); added++;
      } else if (row.kind !== 'avs' || row.bytes !== bytes.length) throw new Error(`Conflicting AVS hash identity: ${item.fileName}`);
      if (row.canonical_path !== canonical && !row.occurrences?.some(x => x.original_path === `community-picks/${item.fileName}`)) throw new Error(`Allowlist AVS conflicts with existing canonical path: ${item.fileName}`);
      if (!Array.isArray(row.occurrences)) row.occurrences = [];
      const occurrence = { package_id: 'aaavs-bundled', original_path: `community-picks/${item.fileName}` };
      if (!row.occurrences.some(x => x.package_id === occurrence.package_id && x.original_path === occurrence.original_path)) row.occurrences.push(occurrence);
      if (existsSync(destination)) { if (!lstatSync(destination).isFile() || hash(readFileSync(destination)) !== sha256) throw new Error(`AVS destination occupied: ${canonical}`); }
      else writeFileSync(destination, bytes, { flag: 'wx' });
      const matches = validation.results.filter(x => x?.sha256?.toLowerCase() === sha256);
      if (matches.length > 1) throw new Error(`Duplicate parser validation identity: ${sha256}`);
      if (!matches.length) validation.results.push({ sha256, canonical_path: canonical, status: 'unknown', kind: 'avs' });
      else Object.assign(matches[0], { canonical_path: canonical, status: 'unknown', kind: 'avs' });
    }
    atomicJson(path.join(collection, 'catalog', 'dependencies.json'), { dependencies: [] });
    atomicJson(validationFile, validation); atomicJson(catalogFile, catalog);
    return { added, presets: allowlist.presets.length, total: catalog.presets.length };
  } finally { if (ratingFd !== undefined) closeSync(ratingFd); closeSync(fd); unlinkSync(lock); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try { console.log(JSON.stringify(installAvsPresets(process.argv[2]), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
