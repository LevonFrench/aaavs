// Player → Studio handoff support (AAAVS). Every view runs on ANGLE D3D11 (start-aaavs.bat), where the Player's window has a WebGPU
// adapter and the Studio opens in place (src/studio-handoff.ts openStudio). This server is the fallback for a window without one (the
// `start-aaavs.bat vulkan` opt-in, where Edge offers no WebGPU adapter): it opens the Studio in its own D3D11 Edge window, in the profile the
// separate Studio window always used (an Edge already running on the Player's profile would ignore --use-angle and stay on Vulkan). It also
// parks a track opened from disk for the Studio to take once: its blob URL dies with the Player page, and a fallback window has another
// profile, so browser storage cannot carry it.
//
//   POST /api/aaavs/open-studio      {query:'avs=…&audio=…'} -> {opened:true} | 404 {opened:false} (no Edge, not Windows)
//   POST /api/aaavs/handoff-audio    body = the audio bytes, X-Name: <encoded file name>  -> {ok:true}
//   GET  /api/aaavs/handoff-audio    -> the parked bytes (once; then 404)
//
// Both POSTs need a same-origin request carrying the X-AAAVS header (a cross-site form cannot set it, and a cross-site fetch with it
// needs a preflight this server never answers).
import { originAllowed } from './http-safety.mjs';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const MAX_AUDIO = 400 * 1024 * 1024;

/** The Edge executable, or null. */
export function findEdge(env = process.env) {
  if (process.platform !== 'win32') return null;
  for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles]) {
    const exe = base && join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    if (exe && existsSync(exe)) return exe;
  }
  return null;
}

/** Edge arguments for the fallback Studio window (D3D11, the profile `start-aaavs.bat old-studio` opens). */
export function studioArgs(origin, query, env = process.env) {
  const profile = join(env.LOCALAPPDATA ?? '.', 'AAAVS', 'edge-default');
  const q = String(query ?? '').replace(/^\?/, '');
  return [`--user-data-dir=${profile}`, '--use-angle=d3d11', '--no-first-run', '--autoplay-policy=no-user-gesture-required', `--app=${origin}/index.html${q ? `?${q}` : ''}`];
}

export function createStudioWindowHandler({ origin, headers = {}, launch = (exe, args) => spawn(exe, args, { detached: true, stdio: 'ignore' }).unref(), edge = findEdge() } = {}) {
  let parked = null;
  const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); res.end(JSON.stringify(body)); };
  const trusted = (req) => {
    return req.headers['x-aaavs'] === '1' && originAllowed(req);
  };
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/api/aaavs/open-studio') {
      if (req.method !== 'POST' || !trusted(req)) { json(res, 403, { error: 'refused' }); return true; }
      let body = '';
      for await (const chunk of req) { body += chunk; if (body.length > 8192) break; }
      let query = '';
      try { query = String(JSON.parse(body).query ?? ''); } catch { /* empty */ }
      if (!/^[\w%.~=&+:-]*$/.test(query)) { json(res, 400, { error: 'bad query' }); return true; }
      if (!edge) { json(res, 404, { opened: false }); return true; }
      try { launch(edge, studioArgs(origin(), query)); json(res, 200, { opened: true }); } catch (error) { json(res, 500, { opened: false, error: String(error) }); }
      return true;
    }
    if (url.pathname === '/api/aaavs/handoff-audio') {
      if (req.method === 'GET') {
        if (!parked) { json(res, 404, { error: 'nothing parked' }); return true; }
        const { bytes, name, type } = parked;
        parked = null;
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length, 'X-Name': name, 'Cache-Control': 'no-store', ...headers });
        res.end(bytes);
        return true;
      }
      if (req.method !== 'POST' || !trusted(req)) { json(res, 403, { error: 'refused' }); return true; }
      const chunks = []; let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > MAX_AUDIO) { json(res, 413, { error: 'too large' }); return true; } chunks.push(chunk); }
      parked = { bytes: Buffer.concat(chunks), name: String(req.headers['x-name'] ?? 'track').slice(0, 512), type: /^audio\/[\w.+-]+$/.test(req.headers['content-type'] ?? '') ? req.headers['content-type'] : 'application/octet-stream' };
      json(res, 200, { ok: true });
      return true;
    }
    return false;
  };
}
