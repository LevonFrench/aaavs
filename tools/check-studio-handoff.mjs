// CPU checks for the Player → Studio handoff (src/studio-handoff.ts): the URL the Player's Studio link builds, what the Studio accepts
// from it, and where it opens: in place wherever the window has a WebGPU adapter (every D3D11 window, the default), in a separate D3D11
// window only without one. No browser: navigator.gpu, fetch and location are fakes. Also the launcher's defaults (start-aaavs.bat): read
// statically everywhere, and its argument block dry-run through cmd on Windows (no Edge, no server).
//
//   node tools/check-studio-handoff.mjs
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createStudioWindowHandler, studioArgs } from './studio-window.mjs';

const VIS = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bundle = await build({ stdin: { contents: `export { studioHandoffUrl, readStudioHandoff, openStudio } from './src/studio-handoff.ts';`, resolveDir: VIS, loader: 'ts' }, bundle: true, format: 'esm', write: false, logLevel: 'error', platform: 'neutral' });
const { studioHandoffUrl, readStudioHandoff, openStudio } = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);
let n = 0;
const eq = (a, b, m) => { n++; assert.deepEqual(a, b, m); };

const sha = 'f6d50648b88f9a7a'.padEnd(64, '0');
const avs = { id: `local:${sha}`, name: 'german autobahn', kind: 'avs' };
const url = await studioHandoffUrl(avs, { url: '/mp3/electro/Boy%20Crisis%20-%20x.mp3', name: 'Boy Crisis - x' }, 42.5, true);
eq(url.startsWith('index.html?'), true, 'opens the Studio page');
eq(readStudioHandoff(url.slice(url.indexOf('?'))), { avs: avs.id, scene: null, audio: '/mp3/electro/Boy%20Crisis%20-%20x.mp3', track: 'Boy Crisis - x', at: 42.5, paused: false }, 'AVS preset, track and position round-trip');
const paused = await studioHandoffUrl(avs, { url: '/mp3/a.mp3', name: 'a' }, 3, false);
eq(readStudioHandoff(paused.slice(paused.indexOf('?')))?.paused, true, 'a paused Player opens a paused Studio');
const nerv = await studioHandoffUrl({ id: `local:${sha}`, name: 'Boot', kind: 'nerv' }, null, 0, false);
eq(readStudioHandoff(nerv.slice(nerv.indexOf('?'))), { avs: null, scene: 'Boot', audio: null, track: '', at: 0, paused: false }, 'a NERV scene is named, not opened');
eq(await studioHandoffUrl(null, null, 0, false), 'index.html', 'nothing live: the plain Studio');
eq(readStudioHandoff(''), null, 'no query: no handoff');
eq(readStudioHandoff('?audio=https://evil.example/x.mp3'), null, 'a foreign audio URL is ignored');
eq(readStudioHandoff('?audio=/etc/passwd'), null, 'only /mp3/ paths are fetched');
eq(readStudioHandoff('?avs=../../x'), null, 'a malformed preset id is ignored');
eq(readStudioHandoff('?audio=/mp3/a.mp3&t=-5')?.at, 0, 'a negative position starts at 0');

// ---- where the Studio opens (openStudio): the same window wherever WebGPU has an adapter; the server window is only the fallback
{
  const realNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator'), realFetch = globalThis.fetch;
  const run = async (gpu, server) => {
    const calls = [];
    Object.defineProperty(globalThis, 'navigator', { value: gpu === undefined ? {} : { gpu }, configurable: true, writable: true });
    globalThis.location = { href: 'standalone.html' };
    globalThis.fetch = async (url, init) => { calls.push([url, init?.method, JSON.parse(init?.body ?? 'null')]); if (server instanceof Error) throw server; return { ok: server === 200, status: server }; };
    const where = await openStudio('index.html?avs=local%3Aab&t=3.00');
    return { where, href: globalThis.location.href, calls };
  };
  try {
    const adapter = { requestAdapter: async options => { eq(options, { powerPreference: 'high-performance' }, 'handoff probes the performance adapter used by the Studio'); return { name: 'nvidia ampere' }; } };
    eq(await run(adapter, 200), { where: 'here', href: 'index.html?avs=local%3Aab&t=3.00', calls: [] }, 'D3D11 (an adapter): the Studio replaces the Player in this window, no server call');
    const none = { requestAdapter: async () => null };
    eq(await run(none, 200), { where: 'window', href: 'standalone.html', calls: [['/api/aaavs/open-studio', 'POST', { query: 'avs=local%3Aab&t=3.00' }]] }, 'no adapter (the Vulkan opt-in): the server opens a D3D11 window');
    eq((await run(none, 404)).where, 'here', 'no adapter and no Edge on the server: here anyway');
    eq((await run(none, new Error('offline'))).where, 'here', 'no adapter and no server: here anyway');
    eq((await run({ requestAdapter: async () => { throw new Error('lost'); } }, 200)).where, 'window', 'a failing adapter request counts as none');
    eq((await run(undefined, 200)).where, 'window', 'no navigator.gpu at all counts as none');
  } finally {
    if (realNavigator) Object.defineProperty(globalThis, 'navigator', realNavigator); else delete globalThis.navigator;
    globalThis.fetch = realFetch; delete globalThis.location;
  }
}

// ---- the server side (tools/studio-window.mjs): the fallback Studio window on D3D11, and a parked disk track
const launched = [];
const handler = createStudioWindowHandler({ origin: () => 'http://127.0.0.1:4300', edge: 'C:/Edge/msedge.exe', launch: (exe, args) => launched.push([exe, args]) });
const server = createServer(async (req, res) => { if (!(await handler(req, res))) { res.writeHead(418); res.end(); } });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
try {
  const open = (body, headers = { 'X-AAAVS': '1' }) => fetch(`${base}/api/aaavs/open-studio`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...headers }, body: JSON.stringify(body) });
  eq((await open({ query: 'avs=local%3Aab&t=3.00' })).status, 200, 'opens the Studio window');
  eq(launched[0][1].at(-1), '--app=http://127.0.0.1:4300/index.html?avs=local%3Aab&t=3.00', 'on the Studio page with the handoff query');
  eq(launched[0][1].includes('--use-angle=d3d11') && launched[0][1].some((a) => a.startsWith('--user-data-dir=') && a.endsWith('edge-default')), true, 'D3D11, the profile the separate Studio window always used');
  eq(launched[0][1].some((a) => /vulkan/.test(a)), false, 'never Vulkan');
  eq((await open({ query: 'x' }, {})).status, 403, 'refused without the X-AAAVS header');
  eq((await open({ query: 'x' }, { 'X-AAAVS': '1', Origin: 'http://evil.example' })).status, 403, 'refused from another origin');
  eq((await open({ query: 'a b"<script>' })).status, 400, 'a query with odd characters is refused');
  eq(launched.length, 1, 'refusals launch nothing');
  const none = createStudioWindowHandler({ origin: () => '', edge: null, launch: () => { throw new Error('no'); } });
  const res404 = { code: 0, writeHead(c) { this.code = c; }, end() {} };
  await none(Object.assign((async function* () { yield Buffer.from('{}'); })(), { url: '/api/aaavs/open-studio', method: 'POST', socket: {localPort: 4300}, headers: { 'x-aaavs': '1', host: '127.0.0.1:4300', origin: 'http://127.0.0.1:4300' } }), res404);
  eq(res404.code, 404, 'no Edge: the Player opens the Studio in place');
  const park = await fetch(`${base}/api/aaavs/handoff-audio`, { method: 'POST', headers: { 'X-AAAVS': '1', Origin: base, 'Content-Type': 'audio/mpeg', 'X-Name': encodeURIComponent('My Song.mp3') }, body: new Uint8Array([1, 2, 3]) });
  eq(park.status, 200, 'a disk track is parked');
  const take = await fetch(`${base}/api/aaavs/handoff-audio`);
  eq([take.status, take.headers.get('content-type'), decodeURIComponent(take.headers.get('x-name')), [...new Uint8Array(await take.arrayBuffer())]], [200, 'audio/mpeg', 'My Song.mp3', [1, 2, 3]], 'the Studio takes it');
  eq((await fetch(`${base}/api/aaavs/handoff-audio`)).status, 404, 'only once');
  eq((await fetch(`${base}/api/aaavs/handoff-audio`, { method: 'POST', body: 'x' })).status, 403, 'parking needs the X-AAAVS header');
  eq(studioArgs('http://h', '').at(-1), '--app=http://h/index.html', 'no query: the plain Studio');
} finally { server.close(); }

// ---- the launcher (start-aaavs.bat): D3D11 by default in the owner's existing profile, Vulkan only on request, the Studio never on Vulkan
let launcher = 'static';
{
  const bat = readFileSync(resolve(VIS, 'start-aaavs.bat'), 'utf8');
  const lines = bat.split(/\r?\n/);
  eq(/\r\n/.test(bat) && !/[^\r]\n/.test(bat), true, 'the launcher keeps CRLF line endings (cmd)');
  eq(lines.includes('set "BACKEND=d3d11"'), true, 'D3D11 is the default backend');
  eq(lines.includes('set "PROFILE=%LOCALAPPDATA%\\AAAVS\\edge-vulkan"'), true, 'every view keeps the profile the owner already uses');
  eq(lines.includes('set "ANGLE=--use-angle=%BACKEND%"'), true, 'the backend is always passed explicitly');
  eq(lines.filter((l) => /--use-angle=(default|vulkan)\b/.test(l) && !/^rem /i.test(l) && !l.includes("Contains('--use-angle=vulkan')")), [], 'no hard-coded non-D3D11 backend');
  const from = lines.indexOf('set "BACKEND=d3d11"'), to = lines.findIndex((l) => l.startsWith('set "ANGLE='));
  eq(from >= 0 && to > from, true, 'the argument block is where this check reads it');
  if (process.platform === 'win32') {
    // dry run of the argument block through cmd itself, with a fixed LOCALAPPDATA
    const dir = mkdtempSync(join(tmpdir(), 'aaavs-launcher-')), file = join(dir, 'parse.bat');
    writeFileSync(file, ['@echo off', 'setlocal', ...lines.slice(from, to + 1), 'echo %PAGE%^|%BACKEND%^|%ANGLE%^|%PROFILE%^|%URL%', ''].join('\r\n'));
    const run = (...args) => {
      const r = spawnSync('cmd.exe', ['/d', '/c', file, ...args], { encoding: 'utf8', env: { ...process.env, LOCALAPPDATA: 'X:\\LAD' } });
      const [page, backend, angle, profile, url] = String(r.stdout).trim().split(/\r?\n/).at(-1).split('|');
      return { page, backend, angle, profile: String(profile).replace('X:\\LAD\\AAAVS\\', ''), url };
    };
    try {
      const player = { page: 'standalone.html', backend: 'd3d11', angle: '--use-angle=d3d11', profile: 'edge-vulkan', url: 'http://127.0.0.1:4300/standalone.html' };
      const studio = { ...player, page: 'index.html', url: 'http://127.0.0.1:4300/index.html' };
      eq(run(), player, 'no argument: the Player on D3D11 in the existing profile');
      eq(run('player'), player, 'player: the same');
      eq(run('d3d11'), player, 'd3d11: the same');
      eq(run('studio'), studio, 'studio: the Studio on D3D11 in the same profile as the Player');
      eq(run('projector.html'), { ...player, page: 'projector.html', url: 'http://127.0.0.1:4300/projector.html' }, 'any page on D3D11');
      eq(run('vulkan'), { ...player, backend: 'vulkan', angle: '--use-angle=vulkan' }, 'vulkan: the opt-in, same profile');
      eq(run('VULKAN', 'projector.html'), { ...player, page: 'projector.html', backend: 'vulkan', angle: '--use-angle=vulkan', url: 'http://127.0.0.1:4300/projector.html' }, 'vulkan <page>: the opt-in for any page');
      eq(run('vulkan', 'studio'), studio, 'the Studio needs WebGPU: never on Vulkan');
      eq(run('old-studio'), { ...studio, profile: 'edge-default' }, 'old-studio: the Studio in the old separate-window profile, on D3D11');
      launcher = 'static + cmd dry run';
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
}
console.log(`studio-handoff check: PASS (${n} assertions; launcher ${launcher})`);
