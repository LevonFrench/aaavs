import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const sourceDir = path.join(root, 'assets', 'remastered');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const refuseLink = value => { try { if (lstatSync(value).isSymbolicLink()) throw new Error(`Linked collection path refused: ${value}`); } catch (error) { if (error.code !== 'ENOENT') throw error; } };
function atomicJson(file, value) {
  const temp = `${file}.${randomUUID()}.writing`, fd = openSync(temp, 'wx');
  try { try { writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, 'utf8'); fsyncSync(fd); } finally { closeSync(fd); } renameSync(temp, file); }
  finally { if (existsSync(temp)) unlinkSync(temp); }
}

/** The release manifest rows, read and checked against the tracked files. Shared by the installer and the package check. */
export function releaseRemasteredManifest() {
  const manifest = JSON.parse(readFileSync(path.join(sourceDir, 'manifest.json'), 'utf8'));
  if (manifest.format !== 'aaavs-remastered-manifest' || manifest.version !== 1 || manifest.count !== manifest.presets.length || manifest.count < 1) throw new Error('Unsupported remastered manifest');
  return manifest;
}

/**
 * Install the byte-verified REMASTERED set into a release collection: `presets/unique/REMASTERED/<file>`, one catalog row each
 * with `folder: REMASTERED` (the folder the Player starts on) and a lossless parser-validation row. Never rates a remaster.
 * Originals are not installed; the marker inside each remaster names its original by SHA-256.
 */
export function installReleaseRemastered(target) {
  if (typeof target !== 'string' || !path.isAbsolute(target)) throw new Error('Supply an absolute collection directory');
  const collection = path.resolve(target), manifest = releaseRemasteredManifest();
  const folder = path.join(collection, 'presets', 'unique', 'REMASTERED'), catalogDir = path.join(collection, 'catalog');
  for (const value of [collection, catalogDir, path.join(collection, 'presets'), path.join(collection, 'presets', 'unique'), folder]) refuseLink(value);
  mkdirSync(folder, { recursive: true });
  const lock = path.join(catalogDir, 'remastered-install.lock'), fd = openSync(lock, 'wx');
  try {
    const catalogFile = path.join(catalogDir, 'presets.json'), validationFile = path.join(catalogDir, 'parser-validation.json');
    const catalog = JSON.parse(readFileSync(catalogFile, 'utf8')), validation = JSON.parse(readFileSync(validationFile, 'utf8'));
    if (!Array.isArray(catalog.presets) || !Array.isArray(validation.results)) throw new Error('Invalid collection catalog');
    const known = new Set(catalog.presets.map(row => row.sha256));
    let added = 0;
    for (const item of manifest.presets) {
      if (!/^[^\\/:%\0]+\.avs$/.test(item.file) || item.file.startsWith('.') || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error(`Unsafe remastered manifest row: ${item.file}`);
      const bytes = readFileSync(path.join(sourceDir, item.file));
      if (bytes.length !== item.bytes || hash(bytes) !== item.sha256) throw new Error(`Remastered source changed: ${item.file}`);
      const canonical = `presets/unique/REMASTERED/${item.file}`, destination = path.join(folder, item.file);
      refuseLink(destination);
      if (existsSync(destination)) { if (hash(readFileSync(destination)) !== item.sha256) throw new Error(`Remastered destination occupied: ${canonical}`); }
      else writeFileSync(destination, bytes, { flag: 'wx' });
      if (!known.has(item.sha256)) {
        catalog.presets.push({
          sha256: item.sha256, bytes: bytes.length, version: 2, kind: 'avs', canonical_path: canonical,
          display_name: `REMASTERED / ${item.title} (${item.source.sha256.slice(0, 8)})`, folder: 'REMASTERED',
          occurrences: [{ package_id: 'aaavs-remastered', original_path: `REMASTERED/${item.file}` }],
          remastered: { ...item.remastered },
        });
        known.add(item.sha256); added++;
      }
      if (!validation.results.some(row => row.sha256 === item.sha256)) validation.results.push({ sha256: item.sha256, canonical_path: canonical, status: 'lossless' });
    }
    atomicJson(validationFile, validation); atomicJson(catalogFile, catalog);
    return { added, presets: manifest.presets.length, total: catalog.presets.length };
  } finally { closeSync(fd); unlinkSync(lock); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try { console.log(JSON.stringify(installReleaseRemastered(process.argv[2]), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
