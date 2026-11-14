// Music folders for the standalone Player (AAAVS): the Player queues the audio files of one or more local folders and plays them in order.
//
//   GET  /api/aaavs/music          -> {type:'music', folders:[{label, path, removable, count}], files:[{name, path, folder, format, url, bytes}]}
//                                     Every track path starts with its folder's label ('electro/Album/01 x.mp3'), so each music folder is
//                                     a top-level folder of one tree. Sorted by path, natural order; subfolders included.
//   POST /api/aaavs/music/folders  {add:'D:\\Music\\electro'} or {remove:'D:\\Music\\electro'} -> the same body as GET, or 400 {error}
//   GET  /mp3/<label>/<path>       -> the file, with HTTP Range support (the audio element seeks with range requests)
//
// The folders come from the server, never from a page it does not trust: `--music <dir>` (repeatable), AAAVS_MUSIC (';'-separated), the
// conventional `mp3/` beside the page, and the folders added from the Music browser, saved in `music-folders.json` beside the page.
// Only those can be removed again. Only audio extensions are listed or served, and only inside a listed folder. Adding needs a JSON POST
// from the page's own origin: a cross-site form cannot send one, and a cross-site fetch carries a foreign Origin.
import { createReadStream, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { originAllowed, pipeFile } from './http-safety.mjs';
import { basename, extname, join, relative, resolve, sep } from 'node:path';

export const MUSIC_EXTENSIONS = new Set(['.mp3', '.flac', '.ogg', '.oga', '.opus', '.m4a', '.aac', '.wav', '.webm']);
const TYPES = { '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.webm': 'audio/webm' };
const MAX_FILES = 20000, MAX_DEPTH = 6;
const isDir = (p) => { try { return !!p && existsSync(p) && statSync(p).isDirectory(); } catch { return false; } };

/** The fixed music folders: every `--music <dir>`, then AAAVS_MUSIC (';'-separated), then the conventional `<root>/mp3`. Existing ones only. */
export function musicFoldersFrom(argv, env, root) {
  const out = [];
  argv.forEach((a, i) => { if (a === '--music' && argv[i + 1]) out.push(argv[i + 1]); });
  for (const p of String(env.AAAVS_MUSIC ?? '').split(';')) if (p.trim()) out.push(p.trim());
  out.push(join(root, 'mp3'));
  return [...new Set(out.filter(isDir).map((p) => resolve(p)))];
}

/** Every audio file under `dir` (bounded depth and count), relative paths prefixed with `label/` when a label is given, natural order. */
export function listMusic(dir, label = '') {
  const out = [];
  const walk = (d, depth) => {
    if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
    let entries;
    try { entries = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = join(d, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else if (e.isFile() && MUSIC_EXTENSIONS.has(extname(e.name).toLowerCase()) && out.length < MAX_FILES) out.push({ full, rel: (label ? label + '/' : '') + relative(dir, full).split(sep).join('/') });
    }
  };
  walk(dir, 0);
  out.sort((a, b) => a.rel.localeCompare(b.rel, undefined, { numeric: true, sensitivity: 'base' }));
  return out.map(({ full, rel }) => {
    const slash = rel.lastIndexOf('/');
    let bytes = 0;
    try { bytes = statSync(full).size; } catch { /* vanished while listing */ }
    return { name: basename(rel, extname(rel)), path: rel, folder: slash < 0 ? '' : rel.slice(0, slash), format: extname(rel).slice(1).toLowerCase(),
      url: '/mp3/' + rel.split('/').map(encodeURIComponent).join('/'), bytes };
  });
}

/**
 * The folder set: `fixed` folders plus the ones saved in `savedFile` (JSON array of paths; null = nothing saved). Labels are folder names,
 * made unique with ' (2)', ' (3)'… in order. `add`/`remove` return an error string or null.
 */
export function createMusicFolders(fixed, savedFile = null) {
  const read = () => { if (!savedFile) return []; try { const j = JSON.parse(readFileSync(savedFile, 'utf8')); return Array.isArray(j) ? j.filter((p) => typeof p === 'string') : []; } catch { return []; } };
  let saved = read(), revision = 0;
  const all = () => {
    const seen = new Set(), labels = new Set(), out = [];
    for (const [dirs, removable] of [[fixed, false], [saved, true]]) for (const raw of dirs) {
      const dir = resolve(raw), key = dir.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const base = basename(dir) || dir.replace(/[\\/:]+/g, '') || 'music';
      let label = base;
      for (let n = 2; labels.has(label.toLowerCase()); n++) label = `${base} (${n})`;
      labels.add(label.toLowerCase());
      out.push({ label, dir, removable, available: isDir(dir) });
    }
    return out;
  };
  const save = () => { revision++; if (savedFile) writeFileSync(savedFile, JSON.stringify(saved, null, 1) + '\n'); };
  return {
    all,
    get revision() { return revision; },
    add(path) {
      const p = typeof path === 'string' ? path.trim().replace(/^"(.*)"$/, '$1') : '';
      if (!p) return 'Type a folder path, for example D:\\Music\\electro.';
      if (!isDir(p)) return `Not a folder on this computer: ${p}`;
      if (!savedFile) return 'This server cannot save music folders.';
      if (all().some((f) => f.dir.toLowerCase() === resolve(p).toLowerCase())) return null;
      saved = [...saved, resolve(p)]; save(); return null;
    },
    remove(path) {
      const key = resolve(String(path ?? '')).toLowerCase();
      if (!saved.some((p) => resolve(p).toLowerCase() === key)) return 'Only folders added here can be removed here.';
      saved = saved.filter((p) => resolve(p).toLowerCase() !== key); save(); return null;
    },
  };
}

/** Back-compat: the first fixed folder, or null. */
export function musicFolderFrom(argv, env, root) { return musicFoldersFrom(argv, env, root)[0] ?? null; }

/** A request handler for the routes; resolves true when it answered. `folders` is a createMusicFolders() set, a directory or null. */
export function createMusicHandler(folders, headers = {}) {
  const set = folders && typeof folders === 'object' && 'all' in folders ? folders : createMusicFolders(folders ? [folders] : []);
  let cached = null, cachedAt = 0, cachedRevision = -1;
  const listing = () => {
    if (cached && cachedRevision === set.revision && Date.now() - cachedAt < 30000) return cached;
    cachedAt = Date.now(); cachedRevision = set.revision;
    const fs = set.all().filter((f) => f.available), files = fs.flatMap((f) => listMusic(f.dir, f.label));
    return cached = { type: 'music', folder: fs.map((f) => f.label).join(', ') || null,
      folders: set.all().map((f) => ({ label: f.label, path: f.dir, removable: f.removable, available: f.available, count: files.filter((t) => t.path.startsWith(f.label + '/')).length })), files };
  };
  const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/api/aaavs/music') { json(res, 200, listing()); return true; }
    if (url.pathname === '/api/aaavs/music/folders') {
      if (req.method !== 'POST' || !/^application\/json\b/i.test(req.headers['content-type'] ?? '') || !originAllowed(req)) { json(res, 403, { error: 'refused' }); return true; }
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 8192) break; }
      let change;
      try { change = JSON.parse(body); } catch { change = null; }
      const error = !change ? 'Bad request.' : 'add' in change ? set.add(change.add) : 'remove' in change ? set.remove(change.remove) : 'Bad request.';
      if (error) json(res, 400, { error }); else json(res, 200, listing());
      return true;
    }
    if (!url.pathname.startsWith('/mp3/')) return false;
    let file = null;
    try {
      const [label, ...rest] = url.pathname.slice(5).split('/').map(decodeURIComponent);
      const f = set.all().find((x) => x.label === label && x.available);
      if (f && rest.length) { const p = resolve(f.dir, ...rest); if (p.startsWith(f.dir.endsWith(sep) ? f.dir : f.dir + sep)) file = p; }
    } catch { file = null; }
    if (!file || !MUSIC_EXTENSIONS.has(extname(file).toLowerCase()) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain', ...headers }); res.end('Not found'); return true;
    }
    const size = statSync(file).size, type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && (range[1] !== '' || range[2] !== '')) {
      let start = range[1] === '' ? size - Number(range[2]) : Number(range[1]);
      let end = range[1] === '' || range[2] === '' ? size - 1 : Number(range[2]);
      start = Math.max(0, start); end = Math.min(size - 1, end);
      if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}`, ...headers }); res.end(); return true; }
      res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', ...headers });
      if (req.method === 'HEAD') { res.end(); return true; }
      pipeFile(file, res, { start, end });
      return true;
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', ...headers });
    if (req.method === 'HEAD') { res.end(); return true; }
    pipeFile(file, res);
    return true;
  };
}
