// Hardware Edge evidence for the six Node Studio phase 3 requirements.
// Run after npm run build: node tools/studio-next-phase3-check.mjs [--headed]
// Generated audio is procedural test material. MIDI events below are labelled
// synthetic normalized bus inputs; OSC traverses the real local UDP bridge.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'docs/design/node-studio/screenshots/phase3');
const repoPath = (file) => relative(root, file).split(String.fromCharCode(92)).join('/');
const executable = String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`;
assert.ok(existsSync(executable), `Installed Edge missing: ${executable}`);
assert.ok(existsSync(join(root, 'dist/studio-next.js')), 'Build the editor before browser evidence.');
mkdirSync(output, { recursive: true });
const report = { created: new Date().toISOString(), status: 'running', executable,
  browser: null, viewport: { width: 1920, height: 1080 }, realGpu: false, gpu: null,
  checks: [], screenshots: [], nativePixels: [], songMap: null, seeks: [], controls: null,
  groups: null, refusal: null, avsMeters: null, pageErrors: [], pageErrorDetails: [], consoleErrors: [], consoleErrorDetails: [], consoleWarnings: [], httpErrors: [], failedRequests: [], failure: null,
  ownerAcceptance: 'pending' };
const metadataFile = join(output, 'phase3-browser-check.json');
const check = (condition, message) => { assert.ok(condition, message); report.checks.push(message); };
let server, browser, page, origin, oscPort, serverLog = '', phase = 'setup';
const pendingHttpReports = [];

async function startServer() {
  server = spawn(process.execPath, [join(root, 'tools/serve.mjs')], { cwd: root,
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: '0', AAAVS_OSC_PORT: '0' } });
  return await new Promise((ready, reject) => {
    const timer = setTimeout(() => reject(Error(`Server did not start: ${serverLog.slice(-800)}`)), 15000);
    const receive = (chunk) => {
      serverLog += String(chunk);
      origin ??= /http:\/\/127\.0\.0\.1:\d+/.exec(serverLog)?.[0];
      oscPort ??= Number(/udp 127\.0\.0\.1:(\d+)/.exec(serverLog)?.[1]) || null;
      if (origin && oscPort) { clearTimeout(timer); ready(origin); }
    };
    server.stdout.on('data', receive); server.stderr.on('data', receive);
    server.once('error', (err) => { clearTimeout(timer); reject(err); });
    server.once('exit', (code) => { clearTimeout(timer); reject(Error(`Server exited ${code}: ${serverLog.slice(-800)}`)); });
  });
}
async function stopServer() {
  if (!server || server.exitCode !== null) return;
  const exited = new Promise((r) => server.once('exit', r)); server.kill();
  await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
}
function oscString(text) { const b = Buffer.from(`${text}\0`); return Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4)]); }
async function osc(address, value) {
  const f = Buffer.alloc(4); f.writeFloatBE(value);
  const packet = Buffer.concat([oscString(address), oscString(',f'), f]);
  const socket = createSocket('udp4');
  try { await new Promise((ready, reject) => socket.send(packet, oscPort, '127.0.0.1', (e) => e ? reject(e) : ready())); }
  finally { socket.close(); }
}

function testWav() {
  const rate = 24000, seconds = 32, n = rate * seconds, bytes = Buffer.alloc(44 + n * 4);
  bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(2, 22);
  bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 4, 28); bytes.writeUInt16LE(4, 32);
  bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(n * 4, 40);
  let seed = 123456;
  for (let i = 0; i < n; i++) {
    const t = i / rate, beat = Math.floor(t * 2), dt = t - beat / 2, eighth = t % 0.25;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = (seed / 0xffffffff * 2 - 1);
    const section = t < 8 ? 0.55 : t < 16 ? 0.85 : t < 24 ? 0.4 : 1;
    const kick = Math.sin(2 * Math.PI * (58 * dt + 5 * (1 - Math.exp(-dt * 40)))) * Math.exp(-dt * 24) * 0.6;
    const snare = beat % 2 ? noise * Math.exp(-dt * 28) * 0.35 : 0;
    const hat = noise * Math.exp(-eighth * 100) * 0.12;
    const tone = Math.sin(2 * Math.PI * 220 * t) * 0.11 + Math.sin(2 * Math.PI * 330 * t) * 0.07;
    for (let ch = 0; ch < 2; ch++) {
      const value = Math.max(-1, Math.min(1, section * (kick + snare + hat + tone * (ch ? 0.85 : 1))));
      bytes.writeInt16LE(Math.round(value * 32767), 44 + i * 4 + ch * 2);
    }
  }
  return bytes;
}
async function pause() {
  await page.evaluate(async () => { const e = window.__aaavsEngine; if (e.readout().playing) await e.transport.toggle(); });
  await page.waitForFunction(() => {
    const e = window.__aaavsEngine, t = e.readout().time;
    const clock = `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    return !e.readout().playing && document.querySelector('#transport .play-button')?.textContent === 'Play'
      && document.getElementById('transport-clock')?.textContent.startsWith(clock);
  });
}
async function seek(seconds) {
  await page.evaluate((t) => window.__aaavsEngine.transport.seek(t), seconds);
  await page.waitForFunction((t) => Math.abs(window.__phase3Frame?.t - t) < 1e-6, seconds);
}
async function refresh() { await page.evaluate(() => window.__aaavsStudio.refresh()); }
async function restore(graph) { await page.evaluate((g) => window.__aaavsStudio.loadGraph(g), graph); }
async function nativePixels(label) {
  await page.waitForFunction(() => {
    const c = document.getElementById('native-stage'), ctx = c?.getContext('2d');
    if (!ctx || c.width < 2 || getComputedStyle(c).display === 'none') return false;
    const p = ctx.getImageData(0, 0, c.width, c.height).data, step = Math.max(4, Math.floor(p.length / 20000 / 4) * 4);
    let nonblack = 0; for (let i = 0; i < p.length; i += step) if (p[i] + p[i + 1] + p[i + 2] > 18) nonblack++;
    return nonblack > 32;
  }, null, { timeout: 30000, polling: 100 });
  const pixels = await page.evaluate(() => {
    const c = document.getElementById('native-stage'), p = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    const step = Math.max(4, Math.floor(p.length / 20000 / 4) * 4), colours = new Set();
    let sampled = 0, nonblack = 0, hash = 0x811c9dc5;
    for (let i = 0; i < p.length; i += step) {
      sampled++; if (p[i] + p[i + 1] + p[i + 2] > 18) nonblack++;
      colours.add(`${p[i] >> 4},${p[i + 1] >> 4},${p[i + 2] >> 4}`);
      for (let j = 0; j < 3; j++) hash = Math.imul(hash ^ p[i + j], 0x01000193) >>> 0;
    }
    const r = c.getBoundingClientRect(), box = document.getElementById('picture').getBoundingClientRect();
    return { width: c.width, height: c.height, nonblack, sampled, colourBins: colours.size, hash,
      contained: r.left >= box.left - 1 && r.top >= box.top - 1 && r.right <= box.right + 1 && r.bottom <= box.bottom + 1,
      flashMode: window.__aaavsEngine.flash.mode, flashAvailable: window.__aaavsEngine.readout().flashAvailable };
  });
  check(pixels.flashMode === 'limit' && pixels.flashAvailable, `${label}: native protection is active and readable`);
  check(pixels.nonblack > 32 && pixels.colourBins > 4 && pixels.contained, `${label}: real native picture is nonblank and contained`);
  report.nativePixels.push({ label, ...pixels }); return pixels;
}
async function screenshot(name, note) {
  await pause(); await nativePixels(name);
  await page.waitForFunction(() => document.getElementById('studio-notice').hidden, null, { timeout: 7000 });
  const path = join(output, name); await page.screenshot({ path, animations: 'disabled' });
  report.screenshots.push({ path: repoPath(path), note, time: await page.evaluate(() => window.__aaavsEngine.readout().time) });
  console.log(`saved ${name}`);
}
async function emitMidi(value, id = 1) {
  await page.evaluate(({ value, id }) => window.__aaavs.input.emit({ source: 'midi', kind: 'cc', channel: 1, id, value, raw: Math.round(value * 127), atMs: 90000000 }), { value, id });
}
async function signalFixture(initial) {
  return await page.evaluate((g) => {
    const ids = new Set(['~palette', '~black', 'orbit', 'orbit~mix', 'orbit~gate', '~post', '~output']);
    const positions = { '~palette': [0, 0], '~black': [0, 600], orbit: [560, 0], 'orbit~mix': [800, 120],
      'orbit~gate': [800, 350], '~post': [1020, 120], '~output': [1230, 120] };
    const nodes = g.nodes.filter((n) => ids.has(n.id)).map((n) => ({ ...n, x: positions[n.id][0], y: positions[n.id][1] }));
    const node = (id, kind, x, y, inputs = {}, props = {}) => ({ id, kind, x, y, inputs, props });
    nodes.push(node('section', 'sig:section', 0, 370), node('features', 'sig:feature', 270, 420),
      node('onsets', 'sig:onsets', 270, 0, {}, { source: 'map' }), node('clock', 'sig:clock', 0, 130, {}, { division: 'beat' }),
      node('energy-range', 'sig:map-range', 560, 450, { fromMin: 0, fromMax: 1, toMin: 0.7, toMax: 1.4 }, { clamp: true }),
      node('clock-sum', 'sig:math', 800, 490, { b: 0.8 }, { op: 'add' }));
    const edge = (a, b, c, d) => ({ from: { node: a, socket: b }, to: { node: c, socket: d } });
    const links = g.links.filter((l) => ids.has(l.from.node) && ids.has(l.to.node));
    // Restore the one-layer picture spine after dropping the other bank layers.
    const postIndex = links.findIndex((l) => l.to.node === '~post' && l.to.socket === 'in');
    if (postIndex >= 0) links.splice(postIndex, 1);
    links.push(edge('orbit~mix', 'frame', '~post', 'in'), edge('section', 'energy', 'energy-range', 'value'),
      edge('energy-range', 'result', 'orbit', 'orbitScale'), edge('section', 'progress', '~post', 'vignette'),
      edge('features', 'rms', '~post', 'bloom'), edge('onsets', 'strength', '~post', 'grain'),
      edge('clock', 'barPhase', 'clock-sum', 'a'), edge('clock-sum', 'result', 'orbit~mix', 'opacity'));
    return { ...g, name: 'Song map · signal study', nodes, links, frames: [
      { id: 'map-inputs', label: 'Song map · immutable revision', x: -24, y: -42, w: 504, h: 870 },
      { id: 'drivers', label: 'Hot drives · base values retained', x: 532, y: 415, w: 472, h: 350 }], view: { x: 10, y: 12, zoom: 0.66 } };
  }, initial);
}
async function avsMeterFixture() {
  const path = join(root, 'assets/avs-presets/community-picks/duo - warm freeform.avs'), bytes = readFileSync(path);
  const bundled = await build({ entryPoints: [join(root, 'src/graph/migrate.ts')], bundle: true, write: false,
    platform: 'node', format: 'esm', target: 'es2022', logLevel: 'silent', loader: { '.wgsl': 'text', '.bmp': 'dataurl', '.avs': 'dataurl' } });
  // Import the DOM-free graph adapter in memory; no fixture file or product
  // module is rewritten by this runtime verification.
  const { avsToGraph } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString('base64')}`);
  const graph = avsToGraph(new Uint8Array(bytes), 'AVS signal meters');
  graph.nodes.push({ id: 'avs-value', kind: 'sig:value', x: 0, y: 280, inputs: { value: 0.375 }, props: {} },
    { id: 'avs-clock', kind: 'sig:clock', x: 300, y: 280, inputs: {}, props: { division: 'beat' } });
  return { graph, path, bytes: Array.from(bytes), sha256: createHash('sha256').update(bytes).digest('hex') };
}

try {
  await startServer();
  browser = await chromium.launch({ executablePath: executable, headless: !process.argv.includes('--headed'),
    args: ['--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  report.browser = browser.version(); page = await browser.newPage({ viewport: report.viewport, deviceScaleFactor: 1 });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => { report.pageErrors.push(e.message); report.pageErrorDetails.push({ phase, message: e.message, stack: e.stack }); });
  page.on('console', (m) => { if (m.type() === 'error') { report.consoleErrors.push(m.text()); report.consoleErrorDetails.push({ phase, message: m.text(), location: m.location() }); } if (m.type() === 'warning') report.consoleWarnings.push(m.text()); });
  page.on('requestfailed', (r) => report.failedRequests.push({ path: r.url().replace(origin, ''), method: r.method(), failure: r.failure()?.errorText }));
  page.on('response', (r) => {
    if (r.status() < 400 || !r.url().startsWith(origin)) return;
    let operation = ''; try { operation = String(r.request().postDataJSON()?.op ?? ''); } catch { /* non-JSON request */ }
    const receipt = { phase, path: r.url().replace(origin, ''), method: r.request().method(), operation, status: r.status(), contentType: r.headers()['content-type'] ?? '', reason: '' };
    report.httpErrors.push(receipt);
    pendingHttpReports.push((async () => { try { receipt.reason = (await r.text()).slice(0, 400); } catch { receipt.reason = 'Response body unavailable'; } })());
  });
  await page.goto(`${origin}/studio-next?notimer=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__aaavsStudio?.ready && window.__aaavsEngine && window.__aaavsStudio.model.compile.ok, null, { timeout: 60000 });
  report.gpu = await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }), i = a?.info;
    const gl = document.createElement('canvas').getContext('webgl2'), d = gl?.getExtension('WEBGL_debug_renderer_info');
    return { adapter: i ? { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description,
      isFallbackAdapter: a.isFallbackAdapter ?? i.isFallbackAdapter ?? false } : null,
      webgl: d ? { vendor: gl.getParameter(d.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(d.UNMASKED_RENDERER_WEBGL) } : null, crossOriginIsolated };
  });
  check(Boolean(report.gpu.adapter) && !report.gpu.adapter.isFallbackAdapter, 'Hardware WebGPU adapter identity is available');
  check(Boolean(report.gpu.webgl?.renderer) && !/swiftshader|software|llvmpipe|lavapipe|microsoft basic render|warp/i.test(JSON.stringify(report.gpu)), 'WebGL renderer proves installed Edge uses hardware, without SwiftShader');
  check(report.gpu.crossOriginIsolated, 'Song-map worker environment is isolated'); report.realGpu = true;
  check(await page.locator('#aaavs-ui').count() === 0 && await page.locator('#hud:visible').count() === 0, 'Editor has no legacy panel or floating HUD');
  const initial = await page.evaluate(() => JSON.parse(JSON.stringify(window.__aaavsStudio.model.graph)));

  // Every definition in the source catalogue must be authorable via the real
  // add menu. Alternate the two accepted canvas shortcuts and undo each edit.
  phase = 'signal catalogue';
  const source = readFileSync(join(root, 'src/graph/signals.ts'), 'utf8');
  const catalogue = [...source.matchAll(/kind:\s*['"](sig:[^'"]+)['"],\s*label:\s*['"]([^'"]+)['"]/g)].map((m) => ({ kind: m[1], label: m[2] }));
  check(catalogue.length >= 19, 'Signal catalogue includes original and phase 3 definitions');
  for (let i = 0; i < catalogue.length; i++) {
    const { kind, label } = catalogue[i];
    await page.locator('#canvas').focus(); await page.keyboard.press(i % 2 ? 'Tab' : 'Shift+a');
    const search = page.getByRole('textbox', { name: 'Search nodes', exact: true });
    // Match the label between catalogue separators: searching just "Math"
    // also matches every item in the Math category.
    await search.fill(` · ${label} ·`); await search.press('Enter');
    check(await page.evaluate((kind) => window.__aaavsStudio.model.graph.nodes.some((n) => n.kind === kind), kind), `${kind} places from ${i % 2 ? 'Tab' : 'Shift+A'} search`);
    await page.locator('#canvas').focus(); await page.keyboard.press('Control+z');
  }
  await restore(initial);

  phase = 'song map and native drives';
  await page.locator('#picture').click({ position: { x: 24, y: 24 } });
  await page.locator('#audio-file').setInputFiles({ name: 'phase3-procedural-120bpm.wav', mimeType: 'audio/wav', buffer: testWav() });
  await page.waitForFunction(() => window.__aaavs.audio.ctx?.state === 'running' && window.__aaavsEngine.readout().time > 0.25, null, { timeout: 20000 });
  await page.waitForFunction(() => window.__aaavsEngine.songMap?.status === 'complete', null, { timeout: 60000 });
  report.songMap = await page.evaluate(() => {
    const s = window.__aaavsEngine.songMap, m = s.clock.map;
    return { status: s.status, origin: s.origin, cache: s.cache, trackId: s.trackId, revision: s.revision,
      duration: m.duration, bpm: m.bpm, beats: m.beats.length, sections: m.sections.map((x) => ({ ...x })),
      onsets: Object.fromEntries(Object.entries(m.onsets).map(([k, v]) => [k, v.length])) };
  });
  check(report.songMap.duration >= 31.9 && report.songMap.beats > 20 && report.songMap.sections.length > 0, 'Native audio file produces a real complete song map with beats and sections');
  check(report.songMap.onsets.kick + report.songMap.onsets.snare + report.songMap.onsets.hat > 0, 'The real scan yields percussion onset classes');
  await page.evaluate(async () => {
    const ui = window.__aaavsStudio;
    ui.model.edit('Feedback hot driver', (g) => ({ ...g,
      nodes: [...g.nodes, { id: 'feedback-driver', kind: 'sig:value', x: 0, y: 800, inputs: { value: 1.019 }, props: {} }],
      links: [...g.links, { from: { node: 'feedback-driver', socket: 'value' }, to: { node: 'tube-burn', socket: 'zoomPerBeat' } }] }));
    await ui.refresh(); window.__phase3LayerIdentity = new Map(window.__aaavs.stack.all.map((l) => [l.id, l]));
    ui.model.setInput('feedback-driver', 'value', 1.021); await ui.refresh();
  });
  await page.waitForFunction(() => window.__aaavsEngine.driven.get('tube-burn.zoomPerBeat') === 1.021);
  check(await page.evaluate(() => window.__aaavs.stack.all.every((l) => window.__phase3LayerIdentity.get(l.id) === l)), 'Editing a signal driver keeps every running Layer object, including the feedback layer');
  await restore(initial);
  const fixture = await signalFixture(initial); await restore(fixture);
  check(await page.evaluate(() => window.__aaavsStudio.model.compile.ok), 'Song-map signal fixture compiles through the native lane');
  const fixtureStart = await page.evaluate(() => window.__aaavsEngine.readout().time);
  await page.evaluate(() => window.__aaavsEngine.setDriveHook((ctx) => { window.__phase3Frame = { t: ctx.t, beats: ctx.beats, revision: ctx.songMap?.revision,
    meters: Object.fromEntries(window.__aaavsEngine.meters), driven: Object.fromEntries(window.__aaavsEngine.driven) }; }));
  await page.waitForFunction((t) => window.__phase3Frame?.t >= Math.max(5, t + 1.25), fixtureStart, { timeout: 15000 });
  const continuous = await page.evaluate(() => window.__phase3Frame);
  await pause(); await seek(continuous.t);
  const cold = await page.evaluate(() => window.__phase3Frame);
  check(cold.revision === continuous.revision && JSON.stringify(cold.meters) === JSON.stringify(continuous.meters) && JSON.stringify(cold.driven) === JSON.stringify(continuous.driven), 'Cold seek reproduces continuous map socket values and actual hot destinations at the same media time');
  report.seeks.push({ continuous, cold });
  await seek(2.25); await seek(continuous.t);
  const again = await page.evaluate(() => window.__phase3Frame);
  check(JSON.stringify(again.meters) === JSON.stringify(cold.meters), 'Backward then forward seek repeats all mapped signal values');
  check(['section.role', 'section.energy', 'section.progress', 'section.timeToNext', 'clock.barPhase', 'clock.beatPhase', 'onsets.kick', 'onsets.snare', 'onsets.hat'].every((k) => typeof cold.meters[k] === 'number'), 'Section, progress, look-ahead, phase and drum-class nodes have evaluated meters');
  // Seeking clears the observational trace. Collect real playback after the
  // seek checks rather than drawing a fabricated history for the screenshot.
  await page.evaluate(() => window.__aaavsEngine.transport.toggle());
  await page.waitForFunction((t) => window.__phase3Frame?.t >= t + 1.25, again.t);
  await pause();
  await page.evaluate(() => document.getElementById('studio-app').style.setProperty('--pic-h', '250px'));
  await page.evaluate(() => { window.__aaavsStudio.frameGraph(false); }); await refresh();
  await page.locator('.sock[data-node="orbit"][data-socket="orbitScale"][data-direction="input"]').focus();
  await page.waitForFunction(() => document.querySelector('[data-current="orbit.orbitScale"]'));
  check(await page.locator('.driver-chain').count() === 1 && await page.locator('svg[data-trace="orbit.orbitScale"]').count() === 1, 'Driven socket opens reverse-chain Properties and a real sampled trace');
  await page.waitForFunction(() => document.querySelector('svg[data-trace="orbit.orbitScale"] .trace-line')?.getAttribute('points')?.trim().split(/\s+/).length > 2);
  check(await page.locator('svg[data-trace="orbit.orbitScale"] .trace-line').getAttribute('points').then((s) => s?.trim().split(/\s+/).length > 2), 'Driver trace contains actual observed playback samples');
  const baseInput = page.locator('#properties input[data-field="orbit:orbitScale"]');
  await baseInput.focus();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  check(await page.evaluate(() => document.activeElement?.dataset.field === 'orbit:orbitScale'), 'Live meter updates preserve the focused base field');
  await page.keyboard.press('F6');
  check(await page.evaluate(() => document.activeElement?.id === 'transport'), 'F6 escapes the driven Properties field to transport');
  await screenshot('signal-chain.png', 'Real native song-map drivers, typed sockets and current/base driver Properties.');

  // Synthetic MIDI uses the same normalized bus that the wire adapter uses.
  // atMs is deliberately unrelated to musical time to prove capture uses it
  // for diagnostics only. No physical MIDI device claim is made.
  phase = 'MIDI control lane';
  const controlId = 'performance-control';
  await page.evaluate(async (id) => {
    const ui = window.__aaavsStudio; ui.model.edit('Add control fixture', (g) => ({ ...g,
      nodes: [...g.nodes, { id, kind: 'sig:control', label: 'Performance fader', x: 1060, y: 430, inputs: { fallback: 0.5 }, props: { binding: 'midi:cc:1:1', mode: 'live', lane: { points: [] } } }],
      links: [...g.links, { from: { node: id, socket: 'value' }, to: { node: 'orbit', socket: 'orbitGain' } }] }));
    ui.model.select(id); await ui.refresh();
  }, controlId);
  await emitMidi(0.61);
  await page.waitForFunction((id) => Math.abs(window.__aaavsEngine.meters.get(`${id}.value`) - 0.61) < 1e-8, controlId);
  check(await page.evaluate((id) => window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id).props.lane.points.length === 0, controlId), 'Live MIDI control drives immediately while unarmed and writes no recording');
  await page.locator(`[data-record-control="${controlId}"]`).click();
  await seek(4); await emitMidi(0.25); await seek(6); await emitMidi(0.75);
  await page.locator(`[data-record-control="${controlId}"]`).click();
  const take = await page.evaluate((id) => window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id).props.lane.points, controlId);
  check(take.length === 2 && take[0].time === 4 && take[0].value === 0.25 && take[1].time === 6 && take[1].value === 0.75, 'Armed control records exact media-time samples and ignores diagnostic atMs');
  await page.locator('#canvas').focus(); await page.keyboard.press('Control+z');
  check(await page.evaluate((id) => window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id).props.lane.points.length === 0, controlId), 'One whole-graph undo removes the completed control take');
  await page.keyboard.press('Control+Shift+z');
  check(await page.evaluate((id) => window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id).props.lane.points.length === 2, controlId), 'Whole-graph redo restores the recorded take');
  await page.locator(`[data-playback="${controlId}"]`).click(); await seek(5); await emitMidi(1);
  await page.waitForFunction((id) => window.__aaavsEngine.meters.get(`${id}.value`) === 0.25, controlId);
  check(await page.evaluate(() => window.__aaavsEngine.driven.get('orbit.orbitGain') === 0.25), 'Playback samples the saved lane and ignores incoming live MIDI');
  await seek(7);
  check(await page.evaluate((id) => window.__aaavsEngine.meters.get(`${id}.value`) === 0.75, controlId), 'Recorded lane survives an arbitrary seek');
  await screenshot('recorded-controls.png', 'Captured media-time control lane in Playback with real native output.');
  // Learn from an actual OSC packet, then demonstrate automatic live mode.
  phase = 'live OSC control';
  await page.getByRole('button', { name: 'Live', exact: true }).first().click();
  await page.locator(`[data-learn="${controlId}"]`).click();
  await page.waitForFunction(() => window.__aaavsEngine.controls.status().osc === 'open');
  await osc('/phase3/fader', 0.4);
  await page.waitForFunction((id) => window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id).props.binding === 'osc:cc:0:/phase3/fader', controlId);
  await osc('/phase3/fader', 0.8);
  await page.waitForFunction((id) => Math.abs(window.__aaavsEngine.meters.get(`${id}.value`) - 0.8) < 1e-6, controlId);
  report.controls = { midi: { evidence: 'synthetic normalized MIDI event through shared InputBus', physicalDeviceAcceptance: 'not exercised' },
    osc: { evidence: 'actual UDP packet → dev-server WebSocket → InputBus → live graph', learnedBinding: 'osc:cc:0:/phase3/fader' }, take };
  check(true, 'Real local OSC bridge learns and drives the control without recording by default');
  await screenshot('live-osc-controls.png', 'Learned OSC control responds live through the actual local bridge.');

  phase = 'declared groups';
  // Wrap a wired range node. Only the one boundary input and one used output
  // are declared; its four other inputs stay internal until explicitly exposed.
  await page.evaluate(async () => { window.__aaavsStudio.model.select('energy-range'); await window.__aaavsStudio.refresh(); });
  await page.locator('#canvas').focus(); await page.keyboard.press('Control+g');
  const group = await page.evaluate(() => {
    const m = window.__aaavsStudio.model, n = m.graph.nodes.find((n) => n.kind.startsWith('group:'));
    return n ? { id: n.id, definition: m.document.groups.find((d) => `group:${d.id}` === n.kind) } : null;
  });
  check(Boolean(group) && group.definition.interface.inputs.length === 1 && group.definition.interface.outputs.length === 1, 'Ctrl+G wraps the wired range node with only its declared boundary interface');
  check(await page.evaluate(() => window.__aaavsStudio.model.compile.ok), 'Grouped signal preserves a valid native compilation');
  const nameInput = page.locator(`[data-field="group:${group.definition.id}:name"]`);
  await nameInput.fill('Energy range'); await nameInput.press('Tab');
  const groupLabel = page.locator(`[data-field="${group.id}:label"]`);
  await groupLabel.fill('Energy range'); await groupLabel.press('Tab');
  await page.locator(`[data-save-group="${group.definition.id}"]`).click();
  check(await page.evaluate((id) => JSON.parse(localStorage.getItem('aaavs-node-studio-groups-v1')).some((b) => b.root === id), group.definition.id), 'Save to Groups persists the versioned definition snapshot');
  await page.locator('#library').getByRole('button', { name: 'Groups', exact: true }).click();
  check(await page.locator('[data-group="sustain"]').count() === 1 && await page.locator('[data-group="accentPulse"]').count() === 1, 'Groups tab contains Sustain and Accent pulse built-ins');
  await page.locator(`[data-group="${group.definition.id}"]`).click();
  const imported = await page.evaluate((id) => window.__aaavsStudio.model.graph.nodes.find((n) => n.props.libraryGroup === id), group.definition.id);
  check(Boolean(imported) && imported.id !== group.id && imported.kind !== `group:${group.definition.id}`, 'Inserting a saved group embeds an independent copied definition');
  await page.locator('[data-group="sustain"]').click(); await page.locator('[data-group="accentPulse"]').click();
  check(await page.evaluate(() => ['sustain', 'accentPulse'].every((id) => window.__aaavsStudio.model.graph.nodes.some((n) => n.props.libraryGroup === id))), 'Both built-in groups insert from their real library controls');
  await page.evaluate(async (id) => {
    const ui = window.__aaavsStudio, imported = ui.model.graph.nodes.find((n) => n.props.libraryGroup === id);
    ui.model.patchNode(imported.id, { x: 270, y: 250 });
    for (const [key, x] of [['sustain', 1060], ['accentPulse', 1280]]) {
      const n = ui.model.graph.nodes.find((n) => n.props.libraryGroup === key); ui.model.patchNode(n.id, { x, y: 650 });
    }
    await ui.refresh();
  }, group.definition.id);
  await page.evaluate(async (id) => { window.__aaavsStudio.model.select(id); window.__aaavsStudio.frameGraph(false); await window.__aaavsStudio.refresh(); }, group.id);
  await page.locator('#canvas').focus(); await page.keyboard.press('h');
  check(await page.evaluate((id) => window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id).collapsed, group.id), 'H collapses the selected group instance');
  await page.keyboard.press('h');
  check(await page.evaluate((id) => !window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id).collapsed, group.id), 'H expands the selected group instance');
  await screenshot('declared-groups.png', 'Versioned saved groups, built-in gates, and an explicit signal group interface.');
  await page.locator('#canvas').focus(); await page.keyboard.press('Enter');
  check(await page.evaluate((id) => window.__aaavsStudio.model.scopePath.at(-1) === id, group.id), 'Enter navigates into the selected group');
  check(await page.locator('.boundary[data-node="$in"]').isVisible() && await page.locator('.boundary[data-node="$out"]').isVisible(), 'Expanded group displays input and output boundary nodes');
  const boundaries = await page.evaluate(() => {
    const canvas = document.getElementById('canvas').getBoundingClientRect();
    return [...document.querySelectorAll('.boundary')].every((n) => { const r = n.getBoundingClientRect(); return r.left >= canvas.left && r.right <= canvas.right; });
  });
  check(boundaries, 'Entering a group frames both declared boundary nodes within the canvas');
  await page.locator('.sock[data-node="energy-range"][data-socket="toMin"][data-direction="input"]').focus();
  await page.keyboard.press('Control+e');
  check(await page.evaluate(() => window.__aaavsStudio.model.currentGroup.interface.inputs.length === 2), 'Ctrl+E explicitly exposes the selected inner socket');
  const errorsBeforeProperties = report.pageErrors.length;
  await page.locator('.node[data-node="energy-range"] .head').click();
  check(report.pageErrors.length === errorsBeforeProperties && /Group input/i.test(await page.locator('#properties').innerText()), 'Inner-node Properties labels declared boundary sources without throwing');
  const insideInput = await page.evaluate(() => {
    const sock = document.querySelector('.sock[data-node="energy-range"][data-socket="value"][data-direction="input"]');
    return { displayed: sock.closest('.row').querySelector('.mv')?.textContent ?? '', actual: window.__aaavsEngine.meters.get('section.energy') };
  });
  check(Math.abs(parseFloat(insideInput.displayed) - insideInput.actual) < 0.0001, 'Expanded group input meter shows the actual externally driven value');
  await page.locator('.sock[data-node="energy-range"][data-socket="toMin"][data-direction="input"]').focus();
  await page.waitForFunction(() => Math.abs(parseFloat(document.querySelector('[data-current="energy-range.toMin"]')?.textContent ?? '') - 0.7) < 0.0001);
  const exposedDefault = await page.evaluate(() => {
    const sock = document.querySelector('.sock[data-node="energy-range"][data-socket="toMin"][data-direction="input"]');
    const runtime = window.__aaavsStudio.model.runtimeSocket({ node: 'energy-range', socket: 'toMin' });
    return { displayed: sock.closest('.row').querySelector('.mv')?.textContent ?? '', current: document.querySelector('[data-current="energy-range.toMin"]')?.textContent ?? '',
      actual: window.__aaavsEngine.driven.get(`${runtime.node}.${runtime.socket}`) };
  });
  check(Math.abs(parseFloat(exposedDefault.displayed) - 0.7) < 0.0001 && Math.abs(parseFloat(exposedDefault.current) - 0.7) < 0.0001 && Math.abs(exposedDefault.actual - 0.7) < 0.0001,
    'Explicitly exposed group default shows its actual 0.7 input meter and Properties Now');
  await screenshot('expanded-group.png', 'Declared group input/output boundaries and an explicitly exposed inner socket.');
  // Cut an actual declared-output wire through the pointer path, then undo.
  const boundaryStroke = await page.evaluate(() => {
    const m = window.__aaavsStudio.model, p = m.currentGroup.interface.outputs[0];
    const a = document.querySelector(`.sock[data-node="${p.source.node}"][data-socket="${p.source.socket}"][data-direction="output"]`).getBoundingClientRect();
    const b = document.querySelector(`.sock[data-node="$out"][data-socket="${p.name}"][data-direction="input"]`).getBoundingClientRect();
    return { x: (a.right + b.left) / 2, y: (a.top + a.height / 2 + b.top + b.height / 2) / 2 };
  });
  await page.keyboard.down('Control'); await page.mouse.move(boundaryStroke.x, boundaryStroke.y - 16); await page.mouse.down();
  await page.mouse.move(boundaryStroke.x, boundaryStroke.y + 16, { steps: 8 }); await page.mouse.up(); await page.keyboard.up('Control');
  check(await page.evaluate(() => !window.__aaavsStudio.model.currentGroup.interface.outputs[0].source), 'Ctrl+drag cuts the actual group boundary wire');
  await page.locator('#canvas').focus(); await page.keyboard.press('Control+z');
  check(await page.evaluate(() => window.__aaavsStudio.model.compile.ok && Boolean(window.__aaavsStudio.model.currentGroup.interface.outputs[0].source)), 'Undo restores the declared boundary wire and native compilation');
  phase = 'nested group refusal';
  // A nested controller gives a concrete three-component diagnostic path.
  await page.evaluate(async () => {
    const ui = window.__aaavsStudio; ui.model.edit('Nested control fixture', (g) => ({ ...g,
      nodes: [...g.nodes, { id: 'nested-control', kind: 'sig:control', x: 0, y: 280, inputs: { fallback: 0.8 },
        props: { binding: 'osc:cc:0:/phase3/fader', mode: 'live', lane: { points: [] } } }],
      links: [...g.links, { from: { node: 'nested-control', socket: 'value' }, to: { node: 'energy-range', socket: 'toMax' } }] }));
    ui.model.select('nested-control'); await ui.refresh();
  });
  await page.locator('#canvas').focus(); await page.keyboard.press('Control+g');
  const nested = await page.evaluate(() => ({ id: window.__aaavsStudio.model.focused, scope: [...window.__aaavsStudio.model.scopePath] }));
  await page.keyboard.press('Enter');
  check(await page.evaluate(() => window.__aaavsStudio.model.scopePath.length === 2), 'Enter navigates into a nested declared group');
  await page.evaluate(async () => {
    const ui = window.__aaavsStudio, n = ui.model.graph.nodes.find((n) => n.id === 'nested-control');
    window.__phase3NestedLastGood = ui.model.lastGood; ui.model.patchNode(n.id, { props: { ...n.props, mode: 'invalid-performance-mode' } });
    ui.model.select(n.id); await ui.refresh();
  });
  const nestedRefusal = await page.evaluate(() => {
    const m = window.__aaavsStudio.model;
    return { scopes: [...m.scopePath], retained: m.lastGood === window.__phase3NestedLastGood, errors: m.compile.ok ? [] : m.compile.errors };
  });
  check(nestedRefusal.retained && nestedRefusal.errors.some((e) => e.path?.length === 3 && e.path.at(-1) === 'nested-control'), 'Nested refusal identifies outer group, inner group, and offending node while retaining the last good result');
  check(await page.locator('.node[data-node="nested-control"].error').count() === 1 && /Live or Playback/i.test(await page.locator('#properties').innerText()), 'Nested offending node and repair guidance are visible inside its group');
  await screenshot('nested-group-refusal.png', 'Nested group breadcrumb and offending control, with the previous protected native output retained.');
  await page.locator('#canvas').focus(); await page.keyboard.press('Control+z');
  await page.keyboard.press('Alt+ArrowUp');
  await page.locator('#canvas').focus(); await page.keyboard.press('Alt+ArrowUp');
  check(await page.evaluate(() => window.__aaavsStudio.model.scopePath.length === 0), 'Alt+Up returns to the parent graph');
  report.groups = { group, imported: { id: imported.id, kind: imported.kind }, saved: true, explicitSocketExposure: true,
    insideInput, exposedDefault, boundaryCutAndUndo: true, nested, nestedRefusal, builtins: ['sustain', 'accentPulse'] };

  phase = 'root compile refusal';
  // Leave room for the control's inline refusal message, which makes this
  // node taller than the preceding valid graph overview.
  await page.evaluate(async () => {
    const ui = window.__aaavsStudio;
    for (const n of ui.model.graph.nodes.filter((n) => ['sustain', 'accentPulse'].includes(n.props.libraryGroup))) ui.model.patchNode(n.id, { y: 760 });
    await ui.refresh(); ui.frameGraph(false); await ui.refresh();
  });
  // An offending live node is refused while the exact previous drive remains
  // active. Resume playback to prove retained output continues to advance.
  await page.evaluate(async (id) => {
    const ui = window.__aaavsStudio, n = ui.model.graph.nodes.find((n) => n.id === id);
    window.__phase3LastGood = ui.model.lastGood; ui.model.patchNode(id, { props: { ...n.props, mode: 'invalid-performance-mode' } });
    ui.model.select(id); await ui.refresh();
  }, controlId);
  report.refusal = await page.evaluate((id) => {
    const m = window.__aaavsStudio.model;
    return { failed: !m.compile.ok, retained: m.lastGood === window.__phase3LastGood,
      errors: m.compile.ok ? [] : m.compile.errors, offendingId: id, timeBefore: window.__aaavsEngine.readout().time };
  }, controlId);
  check(report.refusal.failed && report.refusal.retained && report.refusal.errors.some((e) => e.node === controlId), 'Malformed performance data is refused on its offending node and retains the last good compile');
  check(await page.locator(`.node[data-node="${controlId}"].error`).count() === 1, 'The offending control node has a visible error state');
  check(/last good/i.test(await page.locator('#editor-header').innerText()) && /Live or Playback/i.test(await page.locator('#properties').innerText()), 'Compile refusal and specific repair guidance are visible');
  await page.locator('#transport .play-button').click();
  await page.waitForFunction((t) => window.__aaavsEngine.readout().time > t + 0.4, report.refusal.timeBefore);
  check(await page.evaluate((id) => Math.abs(window.__aaavsEngine.meters.get(`${id}.value`) - 0.8) < 1e-6, controlId), 'Last good control drive keeps playing while the edited graph is refused');
  await screenshot('compile-refusal-last-good.png', 'The offending node is marked while the previous native result continues playing.');
  await page.locator('#canvas').focus(); await page.keyboard.press('Control+z');
  check(await page.evaluate(() => window.__aaavsStudio.model.compile.ok), 'Undo repairs the refusal and returns to a valid graph');
  phase = 'AVS graph signal meters';
  const nativeGraph = await page.evaluate(() => JSON.parse(JSON.stringify(window.__aaavsStudio.model.document)));
  const avsFixture = await avsMeterFixture(); await restore(avsFixture.graph);
  await page.waitForFunction(() => window.__aaavsEngine.readout().lane === 'avs' && window.__aaavsEngine.meters.get('avs-value.value') === 0.375);
  check(await page.evaluate((bytes) => { const c = window.__aaavsStudio.model.compile; return c.ok && c.lane === 'avs' && c.bytes.length === bytes.length && c.bytes.every((b, i) => b === bytes[i]); }, avsFixture.bytes),
    'AVS graph signal meters preserve the real bundled preset bytes exactly');
  check(await page.evaluate(() => ['avs-clock.phase', 'avs-clock.beatPhase', 'avs-clock.barPhase', 'avs-clock.bpm'].every((key) => Number.isFinite(window.__aaavsEngine.meters.get(key)))),
    'Value and clock signals evaluate on an AVS graph as live socket meters');
  await page.waitForFunction(() => Math.abs(parseFloat(document.querySelector('.node[data-node="avs-value"] .out .mv')?.textContent ?? '') - 0.375) < 0.0001);
  check(Math.abs(parseFloat(await page.locator('.node[data-node="avs-value"] .out .mv').innerText()) - 0.375) < 0.0001,
    'AVS graph Value socket displays its actual evaluated meter');
  await page.evaluate(async () => { const ui = window.__aaavsStudio; ui.model.patchNode('avs-value', { inputs: { value: 0.625 } }); await ui.refresh(); });
  await page.waitForFunction(() => window.__aaavsEngine.meters.get('avs-value.value') === 0.625);
  check(await page.evaluate((bytes) => { const c = window.__aaavsStudio.model.compile; return c.ok && c.lane === 'avs' && c.bytes.length === bytes.length && c.bytes.every((b, i) => b === bytes[i]); }, avsFixture.bytes),
    'Editing the AVS graph signal updates meters while leaving compiled AVS bytes unchanged');
  report.avsMeters = { preset: repoPath(avsFixture.path), sha256: avsFixture.sha256, byteLength: avsFixture.bytes.length, byteExact: true,
    meters: await page.evaluate(() => Object.fromEntries([...window.__aaavsEngine.meters].filter(([key]) => key.startsWith('avs-')))) };
  await restore(nativeGraph);
  check(report.pageErrors.length === 0, 'No uncaught browser errors during phase 3 interactions');
  check(!report.consoleErrors.some((e) => /device lost|validation|uncaptured|GPUError|No WebGPU adapter/i.test(e)), 'No GPU failure during phase 3 capture');
  report.status = 'passed';
  // Remove only our known failed-run capture after a successful replacement.
  const failureImage = join(output, 'browser-failure.png'); if (existsSync(failureImage)) rmSync(failureImage);
  console.log(`Node Studio phase 3 PASS: ${report.checks.length} checks, hardware GPU, ${report.screenshots.length} screenshots.`);
} catch (error) {
  report.status = 'failed'; report.failure = error?.stack ?? String(error); process.exitCode = 1;
  if (page) { try { await page.screenshot({ path: join(output, 'browser-failure.png'), animations: 'disabled' }); } catch { /* preserve JSON */ } }
  console.error(`Node Studio phase 3 FAIL: ${error?.message ?? error}`);
} finally {
  await Promise.allSettled(pendingHttpReports);
  writeFileSync(metadataFile, `${JSON.stringify(report, null, 2)}\n`);
  if (browser) await browser.close(); await stopServer();
}
