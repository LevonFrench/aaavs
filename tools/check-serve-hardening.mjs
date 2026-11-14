import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request, createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { pipeFile } from './http-safety.mjs';
import { privatePath } from './spotify-server.mjs';

const sourceTools = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'aaavs-server-fixture-'));
const put = (path, content) => { const file = join(dir, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content); };
// Copy only the server's local module closure. No collection or private file is read.
const copied = new Set();
function copyModule(name) {
  if (copied.has(name)) return;
  copied.add(name);
  const source = join(sourceTools, name), target = join(dir, 'tools', name);
  mkdirSync(dirname(target), { recursive: true }); copyFileSync(source, target);
  const text = readFileSync(source, 'utf8');
  for (const match of text.matchAll(/from\s+['"](\.\/[^'"]+\.mjs)['"]/g)) copyModule(match[1].slice(2));
}
copyModule('serve.mjs');
put('standalone.html', '<!doctype html><title>Fixture</title>');
put('avs presets/catalog/presets.json', '{"presets":[]}');
put('avs presets/presets/unique/test.avs', 'fixture');
put('avs presets/dependencies/unique/test.bmp', 'fixture');
put('avs presets/.aaavs-private/settings.json', '{"private":true}');
put('avs presets/settings.json', '{"private":true}');
put('avs presets/catalog/not-public.txt', 'private');
put('avs presets/presets/unique/private.txt', 'private');
// Presets in a folder below presets/unique (the REMASTERED set), and things that must stay out of reach there.
put('avs presets/presets/unique/REMASTERED/0123456789abcdef--+a - name (rmx) [x].avs', 'fixture');
put('avs presets/presets/unique/REMASTERED/notes.txt', 'private');
put('avs presets/presets/unique/.hidden/secret.avs', 'private');
put('avs presets/presets/unique/REMASTERED/.secret.avs', 'private');
put('public.json', '{}');

const children = [];
function start(port = '0') {
  const child = spawn(process.execPath, [join(dir, 'tools/serve.mjs')], {
    cwd: dir, env: { ...process.env, PORT: port, AAAVS_OSC_PORT: '0', AAAVS_SHOW_PACKS: '', AAAVS_MUSIC: '' },
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  child.output = ''; child.stdout.on('data', b => { child.output += b; }); child.stderr.on('data', b => { child.output += b; });
  return child;
}
async function ready(child) {
  for (let i = 0; i < 200; i++) {
    const match = child.output.match(/http:\/\/127\.0\.0\.1:\d+/);
    if (match) return match[0];
    if (child.exitCode !== null) throw Error('fixture server exited: ' + child.output);
    await delay(50);
  }
  throw Error('fixture server start timeout: ' + child.output);
}
async function exited(child) {
  const result = await Promise.race([once(child, 'exit'), delay(10000).then(() => { throw Error('server exit timeout'); })]);
  return result[0];
}
let streamServer;
try {
  const child = start(), base = await ready(child), host = new URL(base).host;
  const raw = (path = '/', requestHost = host) => new Promise((resolve, reject) => {
    const req = request(base, { path, headers: { Host: requestHost } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', reject); req.end();
  });
  assert.equal(await raw('/', 'a b'), 421); assert.equal(await raw('/', 'evil.example:4300'), 421);
  assert.equal(await raw('/'), 200);
  assert.equal(await raw('/avs%20presets/catalog/presets.json'), 200);
  assert.equal(await raw('/avs%20presets/presets/unique/test.avs'), 200);
  assert.equal(await raw('/avs%20presets/dependencies/unique/test.bmp'), 200);
  assert.equal(await raw('/avs%20presets/presets/unique/REMASTERED/' + encodeURIComponent('0123456789abcdef--+a - name (rmx) [x].avs')), 200, 'a preset in a folder below presets/unique is served');
  for (const path of [
    '/avs%20presets/presets/unique/REMASTERED/notes.txt', '/avs%20presets/presets/unique/.hidden/secret.avs', '/avs%20presets/presets/unique/REMASTERED/.secret.avs',
    '/avs%20presets/presets/unique/REMASTERED/%2e%2e/%2e%2e/%2e%2e/settings.json', '/avs%20presets/presets/unique/REMASTERED/..%5c..%5ctest.avs',
    '/avs%20presets/presets/unique/a/b/c/d/e/deep.avs',
  ]) assert.equal(await raw(path), 404, path);
  for (const path of [
    '/avs%20presets/.aaavs-private/settings.json', '/avs%20presets/settings.json',
    '/avs%20presets/catalog/not-public.txt', '/avs%20presets/presets/unique/private.txt',
    '/avs%20presets/catalog/%2e%2e/%2e%2e/public.json', '/avs%20presets/catalog/..%5c..%5cpublic.json',
    '/AVS%20PRESETS/settings.json', '/avs%20presets/catalog/presets.json:stream', '/%zz',
  ]) assert.equal(await raw(path), 404, path);
  for (const part of ['show-assets-private', 'lyrics', 'mp3', 'music-folders.json', '.private']) {
    assert.ok(privatePath('/' + part + '/secret'));
    assert.equal(await raw('/' + encodeURIComponent(part) + '/secret'), 404);
  }
  for (const path of ['/api/aaavs/music/folders', '/api/aaavs/open-studio']) {
    assert.equal((await fetch(base + path, { method: 'POST', headers: { Origin: 'http://evil.example', 'X-AAAVS': '1', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
  }
  const busy = start(new URL(base).port), exitPromise = exited(busy);
  assert.equal(await exitPromise, 1);
  assert.match(busy.output, new RegExp('cannot listen on 127\\.0\\.0\\.1:' + new URL(base).port + ' \\(EADDRINUSE\\)'));

  const file = join(dir, 'large'); writeFileSync(file, Buffer.alloc(8 * 1024 * 1024));
  let source, closed;
  streamServer = createServer((req, res) => { source = pipeFile(file, res); closed = new Promise(resolve => source.once('close', resolve)); });
  await new Promise(r => streamServer.listen(0, '127.0.0.1', r));
  await new Promise((resolve, reject) => {
    const req = request(`http://127.0.0.1:${streamServer.address().port}`, res => res.once('data', () => { res.destroy(); resolve(); }));
    req.on('error', reject); req.end();
  });
  await closed; assert.equal(source.destroyed, true); assert.equal(source.fd, null);
} finally {
  for (const child of children) if (child.exitCode === null) { const done = once(child, 'exit'); child.kill(); await done; }
  if (streamServer) { streamServer.closeAllConnections(); streamServer.close(); }
  // dir is a fresh mkdtemp fixture; this test never creates links.
  assert.ok(resolve(dir).startsWith(resolve(tmpdir()) + (process.platform === 'win32' ? '\\' : '/')));
  rmSync(dir, { recursive: true, force: true });
}
console.log('serve hardening: PASS (fixture collection, private paths, traversal, Host, Origin, busy port, abort closes fd)');
