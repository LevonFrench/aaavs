// Hardware-GPU evidence for Node Studio phase 2. Run after npm run build.
// node tools/node-studio/phase2-browser-check.mjs [--headed] [--no-avs]
// Browser: the owner's installed Edge. No software renderer flags are used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const output = join(root, 'docs/design/node-studio/screenshots/phase2');
const executable = String.raw`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`;
const argv = process.argv.slice(2);
const headed = argv.includes('--headed');
const withAvs = !argv.includes('--no-avs');
assert.ok(existsSync(executable), `Installed Edge was not found: ${executable}`);
assert.ok(existsSync(join(root, 'dist/studio-next.js')), 'Build Node Studio before running browser evidence.');
mkdirSync(output, { recursive: true });

const report = {
  created: new Date().toISOString(), status: 'running', browser: null,
  executable, hardwareFlags: ['--ignore-gpu-blocklist'], realGpu: false, gpu: null,
  viewport: { width: 1920, height: 1080 }, checks: [], screenshots: [], nativePixels: [], transportEvidence: [],
  consoleErrors: [], consoleWarnings: [], pageErrors: [], failedRequests: [], failure: null,
};
let server = null, browser = null, origin = null, page = null;
const check = (condition, message) => { assert.ok(condition, message); report.checks.push(message); };
const metadataFile = join(output, 'phase2-browser-check.json');

async function startServer() {
  server = spawn(process.execPath, [join(root, 'tools/serve.mjs')], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', AAAVS_OSC_PORT: '0' },
  });
  let logs = '';
  return await new Promise((resolveReady, reject) => {
    const timeout = setTimeout(() => reject(new Error(`The ephemeral server did not start. ${logs.slice(-1000)}`)), 15000);
    const receive = (chunk) => {
      logs += chunk.toString();
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(logs);
      if (match) { clearTimeout(timeout); resolveReady(match[0]); }
    };
    server.stdout.on('data', receive); server.stderr.on('data', receive);
    server.once('error', (err) => { clearTimeout(timeout); reject(err); });
    server.once('exit', (code) => { clearTimeout(timeout); reject(new Error(`Server exited ${code}: ${logs.slice(-1000)}`)); });
  });
}

async function stopServer() {
  if (!server || server.exitCode !== null) return;
  const closed = new Promise((r) => server.once('exit', r)); server.kill();
  await Promise.race([closed, new Promise((r) => setTimeout(r, 5000))]);
}

function trackPage(p) {
  p.on('pageerror', (error) => report.pageErrors.push(error.message));
  p.on('console', (message) => {
    if (/\/favicon\.ico(?:\?|$)/i.test(message.location().url)) return;
    if (message.type() === 'error') report.consoleErrors.push(message.text());
    if (message.type() === 'warning') report.consoleWarnings.push(message.text());
  });
  p.on('requestfailed', (request) => report.failedRequests.push({ url: request.url().replace(origin ?? '', ''), error: request.failure()?.errorText }));
}

async function startTest() {
  // A real pointer gesture unlocks Web Audio through the browser's normal
  // activation policy. Calling test() from evaluate alone can claim playback
  // while the AudioContext remains suspended at media time zero.
  await page.locator('#picture').click({ position: { x: 24, y: 24 } });
  await page.evaluate(() => {
    window.__aaavsEngine.flash.set('limit');
    window.__aaavsEngine.transport.test(128);
  });
  await page.waitForFunction(() => window.__aaavsEngine.readout().playing && window.__aaavs.audio.ctx?.state === 'running' && window.__aaavsEngine.readout().time > 0.25, null, { timeout: 20000 });
  await page.waitForFunction(() => window.__aaavsEngine.readout().time >= 3, null, { timeout: 15000 });
  const transport = await page.evaluate(() => ({ ...window.__aaavsEngine.readout(), audioContextState: window.__aaavs.audio.ctx.state, hasTrustedActivation: navigator.userActivation.hasBeenActive }));
  check(transport.time >= 3 && transport.audioContextState === 'running' && transport.hasTrustedActivation, 'Trusted picture gesture starts a running audio clock and advances at least three media seconds');
  report.transportEvidence.push(transport);
}

async function pause() {
  await page.evaluate(async () => { if (window.__aaavsEngine.readout().playing) await window.__aaavsEngine.transport.toggle(); });
  await page.waitForFunction(() => !window.__aaavsEngine.readout().playing, null, { timeout: 10000 });
  await page.waitForFunction(() => {
    const time = window.__aaavsEngine.readout().time;
    const clock = `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`;
    return document.querySelector('#transport .play-button')?.textContent === 'Play' && document.getElementById('transport-clock')?.textContent.startsWith(clock);
  }, null, { timeout: 5000 });
  check(await page.evaluate(() => {
    const time = window.__aaavsEngine.readout().time;
    const clock = `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`;
    return document.querySelector('#transport .play-button')?.textContent === 'Play' && document.getElementById('transport-clock')?.textContent.startsWith(clock);
  }), 'Paused transport button and displayed clock agree with engine media time');
}

async function nativePixels(label) {
  await page.waitForFunction(() => {
    const canvas = document.getElementById('native-stage');
    if (!canvas || canvas.width < 2 || canvas.height < 2 || getComputedStyle(canvas).display === 'none') return false;
    const context = canvas.getContext('2d');
    if (!context) return false;
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let nonblack = 0, sampled = 0;
    const stride = Math.max(1, Math.floor(canvas.width * canvas.height / 20000));
    for (let p = 0; p < pixels.length; p += 4 * stride) { sampled++; if (pixels[p] + pixels[p + 1] + pixels[p + 2] > 18) nonblack++; }
    return nonblack > Math.max(32, sampled * 0.005);
  }, null, { timeout: 30000, polling: 200 });
  const pixels = await page.evaluate(() => {
    const canvas = document.getElementById('native-stage'), ctx = canvas.getContext('2d');
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let sampled = 0, nonblack = 0, peak = 0, sum = 0;
    const stride = Math.max(1, Math.floor(canvas.width * canvas.height / 20000));
    const colours = new Set();
    for (let p = 0; p < rgba.length; p += 4 * stride) {
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2], value = r + g + b;
      sampled++; sum += value; peak = Math.max(peak, r, g, b);
      if (value > 18) nonblack++;
      colours.add(`${r >> 4},${g >> 4},${b >> 4}`);
    }
    const r = canvas.getBoundingClientRect();
    return { width: canvas.width, height: canvas.height, displayed: { width: r.width, height: r.height }, sampled, nonblack, nonblackFraction: nonblack / sampled, peak, meanRgbSum: sum / sampled, colourBins: colours.size, flashMode: window.__aaavsEngine.flash.mode, flashAvailable: window.__aaavsEngine.readout().flashAvailable };
  });
  check(pixels.flashMode === 'limit' && pixels.flashAvailable, `${label}: native photosensitivity gate available and set to limit`);
  check(pixels.nonblack > 32 && pixels.colourBins > 4, `${label}: protected native canvas contains a rendered picture`);
  report.nativePixels.push({ label, ...pixels });
  return pixels;
}

async function screenshot(name, note, native = true) {
  await pause();
  if (native) await nativePixels(name);
  const file = join(output, name);
  await page.screenshot({ path: file, animations: 'disabled', fullPage: false });
  const transport = await page.evaluate(() => ({ ...window.__aaavsEngine.readout(), audioContextState: window.__aaavs.audio.ctx?.state }));
  check(!transport.playing && transport.time > 0.25, `${name}: captured a paused picture after the audio clock advanced`);
  report.screenshots.push({ path: file, note, viewport: page.viewportSize(), transport });
  console.log(`saved ${name}`);
}

async function refresh() { await page.evaluate(async () => { await window.__aaavsStudio.refresh(); }); }
async function restore(graph) { await page.evaluate(async (g) => { await window.__aaavsStudio.loadGraph(g); }, graph); }

try {
  origin = await startServer();
  browser = await chromium.launch({ executablePath: executable, headless: !headed, args: ['--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });
  report.browser = browser.version();
  page = await browser.newPage({ viewport: report.viewport, deviceScaleFactor: 1 });
  page.setDefaultTimeout(15000); trackPage(page);
  await page.goto(`${origin}/studio-next?notimer=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__aaavsStudio?.ready && window.__aaavsEngine && window.__aaavsStudio.model?.compile.ok, null, { timeout: 60000 });
  report.gpu = await page.evaluate(async () => {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const info = adapter.info ?? (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : null);
    const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl2');
    const debug = gl?.getExtension('WEBGL_debug_renderer_info');
    const webgl = debug ? { vendor: gl.getParameter(debug.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) } : null;
    return { adapter: info ? { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description, isFallbackAdapter: adapter.isFallbackAdapter ?? info.isFallbackAdapter ?? false } : null, webgl, crossOriginIsolated };
  });
  check(Boolean(report.gpu?.adapter), 'WebGPU adapter identity is available');
  check(!report.gpu.adapter.isFallbackAdapter, 'WebGPU is using a hardware adapter');
  check(!/swiftshader|software|llvmpipe|lavapipe|microsoft basic render|warp/i.test(JSON.stringify(report.gpu)), 'GPU identity has no software renderer');
  check(Boolean(report.gpu.crossOriginIsolated), 'Local editor retains isolated worker environment');
  report.realGpu = true;
  check(await page.locator('#aaavs-ui').count() === 0, 'Host mode omits legacy Studio layer panel');

  const initial = await page.evaluate(() => JSON.parse(JSON.stringify(window.__aaavsStudio.model.graph)));
  await startTest(); await nativePixels('live warmup'); await pause();
  await screenshot('native-workspace.png', 'Compose workspace with the real GPU native output and flash protection.');

  const source = await page.evaluate(() => window.__aaavsStudio.model.graph.nodes.find((n) => n.kind.startsWith('pass:')).id);
  const sourceHead = page.locator(`.node[data-node="${source}"] .head .ttl`).first();
  const headBox = await sourceHead.boundingBox();
  check(Boolean(headBox), 'Real source node header has visible pointer geometry');
  await sourceHead.click();
  check(await page.evaluate((id) => window.__aaavsStudio.model.selected.has(id), source), 'Pointer click selects the real pass node');
  await screenshot('native-properties.png', 'Selected pass properties display real stored parameters and its compiled pass.');

  // Drag and keyboard undo/redo through the rendered editor, not synthetic
  // graph operations, to prove its input/focus wiring.
  const positionBefore = await page.evaluate((id) => { const n = window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id); return { x: n.x, y: n.y }; }, source);
  const dragBox = await sourceHead.boundingBox();
  await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2);
  await page.mouse.down(); await page.mouse.move(dragBox.x + dragBox.width / 2 + 24, dragBox.y + dragBox.height / 2 + 10, { steps: 5 }); await page.mouse.up();
  const positionMoved = await page.evaluate((id) => { const n = window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id); return { x: n.x, y: n.y }; }, source);
  check(positionMoved.x !== positionBefore.x || positionMoved.y !== positionBefore.y, 'Pointer drag moves selected node');
  await page.locator('#canvas').focus(); await page.keyboard.press('Control+z');
  check(await page.evaluate(({ id, p }) => { const n = window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id); return n.x === p.x && n.y === p.y; }, { id: source, p: positionBefore }), 'Ctrl+Z restores pointer drag snapshot');
  await page.keyboard.press('Control+Shift+z');
  check(await page.evaluate(({ id, p }) => { const n = window.__aaavsStudio.model.graph.nodes.find((n) => n.id === id); return n.x === p.x && n.y === p.y; }, { id: source, p: positionMoved }), 'Ctrl+Shift+Z restores drag redo');
  await page.keyboard.press('Control+z');

  await page.locator('#canvas').focus(); await page.keyboard.press('Tab');
  check(await page.evaluate(() => document.activeElement?.tagName === 'INPUT' && !document.getElementById('properties').contains(document.activeElement)), 'Tab in canvas opens focused add/search input');
  await page.keyboard.press('Escape'); await page.locator('#canvas').focus(); await page.keyboard.press('F6');
  check(await page.evaluate(() => document.activeElement?.id === 'properties' || document.getElementById('properties').contains(document.activeElement)), 'F6 leaves canvas for properties');
  await page.locator('#properties input, #properties select').first().focus();
  await page.keyboard.press('F6');
  check(await page.evaluate(() => document.activeElement?.id === 'transport'), 'F6 escapes a properties field into the bottom bar');

  // Drag between the actual rendered sockets. This exercises hit-testing,
  // pointer-up endpoint resolution and the shared SVG wire geometry.
  const paletteSocket = page.locator('.sock[data-node="~palette"][data-socket="primary"][data-direction="output"]');
  const colourSocket = page.locator('.sock[data-node="orbit"][data-socket="color"][data-direction="input"]');
  const paletteBox = await paletteSocket.boundingBox(), colourBox = await colourSocket.boundingBox();
  check(Boolean(paletteBox && colourBox), 'Palette and Orbit colour sockets have real DOM geometry');
  await page.mouse.move(paletteBox.x + paletteBox.width / 2, paletteBox.y + paletteBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(colourBox.x + colourBox.width / 2, colourBox.y + colourBox.height / 2, { steps: 8 });
  await page.mouse.up();
  const colourConnected = await page.evaluate(() => {
    const model = window.__aaavsStudio.model;
    return model.compile.ok && model.graph.links.some((l) => l.from.node === '~palette' && l.from.socket === 'primary' && l.to.node === 'orbit' && l.to.socket === 'color');
  });
  check(colourConnected, 'Pointer socket drag connects Palette primary to Orbit colour and compiles');
  const cutStroke = await page.evaluate(() => {
    const model = window.__aaavsStudio.model;
    const index = model.graph.links.findIndex((l) => l.from.node === '~palette' && l.from.socket === 'primary' && l.to.node === 'orbit' && l.to.socket === 'color');
    const path = document.querySelector(`.wire-hit[data-link="${index}"]`);
    const length = path.getTotalLength(), matrix = path.getScreenCTM();
    for (const portion of [0.5, 0.35, 0.65, 0.2, 0.8]) {
      const at = length * portion, middle = path.getPointAtLength(at), a = path.getPointAtLength(Math.max(0, at - 2)), b = path.getPointAtLength(Math.min(length, at + 2));
      const centre = new DOMPoint(middle.x, middle.y).matrixTransform(matrix), before = new DOMPoint(a.x, a.y).matrixTransform(matrix), after = new DOMPoint(b.x, b.y).matrixTransform(matrix);
      const dx = after.x - before.x, dy = after.y - before.y, span = Math.hypot(dx, dy) || 1;
      const start = { x: centre.x - dy / span * 14, y: centre.y + dx / span * 14 }, end = { x: centre.x + dy / span * 14, y: centre.y - dx / span * 14 };
      const target = document.elementFromPoint(start.x, start.y);
      if (document.getElementById('canvas').contains(target) && !target.closest('button,input,select,.sock,.minimap')) return { start, end };
    }
    return null;
  });
  check(Boolean(cutStroke), 'Connected colour wire has a safe pointer cutting stroke');
  await page.keyboard.down('Control');
  await page.mouse.move(cutStroke.start.x, cutStroke.start.y); await page.mouse.down();
  await page.mouse.move(cutStroke.end.x, cutStroke.end.y, { steps: 8 }); await page.mouse.up();
  await page.keyboard.up('Control');
  const colourCut = await page.evaluate(() => {
    const model = window.__aaavsStudio.model;
    return model.compile.ok && !model.graph.links.some((l) => l.from.node === '~palette' && l.from.socket === 'primary' && l.to.node === 'orbit' && l.to.socket === 'color');
  });
  check(colourCut, 'Ctrl pointer drag cuts the colour wire while preserving a valid native graph');
  report.pointerWire = { connected: colourConnected, cut: colourCut };

  await page.evaluate(() => window.__aaavsEngine.transport.seek(13));
  await page.waitForFunction(() => window.__aaavsEngine.readout().time >= 13 && window.__aaavsEngine.readout().beats > 0, null, { timeout: 10000 });
  const seek = await page.evaluate(() => ({ ...window.__aaavsEngine.readout(), audioContextState: window.__aaavs.audio.ctx.state }));
  check(seek.time >= 13 && seek.beats > 0 && Math.abs(seek.bpm - 128) < 0.1, 'Seeking the test clock to thirteen seconds preserves its 128 BPM fallback and nonzero beat position');
  report.transportSeek = seek;
  await pause(); await restore(initial);

  const signalEvidence = await page.evaluate(async () => {
    const ui = window.__aaavsStudio, model = ui.model;
    const mix = model.graph.nodes.find((n) => n.kind === 'mix');
    model.edit('browser add driver', (g) => ({ ...g, nodes: [...g.nodes, { id: 'browser-driver', kind: 'sig:value', x: 80, y: 740, inputs: { value: 0.6 }, props: {} }] }));
    const target = { node: mix.id, socket: 'opacity' };
    const connected = model.connect({ node: 'browser-driver', socket: 'value' }, target);
    await ui.refresh();
    const targets = model.compile.ok ? model.compile.drive.targets.length : -1;
    const base = model.graph.nodes.find((n) => n.id === mix.id).inputs.opacity;
    const cut = model.cutLinks([{ x: 45, y: -10 }, { x: 45, y: 10 }], () => ({ x: 0, y: 0 }), (l) => l.from.node === 'browser-driver' ? [{ x: 0, y: 0 }, { x: 100, y: 0 }] : [{ x: 200, y: 0 }, { x: 200, y: 100 }]);
    await ui.refresh();
    const afterTargets = model.compile.ok ? model.compile.drive.targets.length : -1;
    return { connected, targets, cut, afterTargets, baseUntouched: model.graph.nodes.find((n) => n.id === mix.id).inputs.opacity === base };
  });
  check(signalEvidence.connected && signalEvidence.targets === 1, 'Graph connection produces a real runtime drive target');
  check(signalEvidence.cut === 1 && signalEvidence.afterTargets === 0 && signalEvidence.baseUntouched, 'Cut removes the drive wire and preserves its stored base value');
  await restore(initial); await startTest(); await nativePixels('restored native'); await pause();

  const errorEvidence = await page.evaluate(async () => {
    const ui = window.__aaavsStudio, before = ui.model.lastGood;
    ui.model.detach({ node: '~output', socket: 'in' }); await ui.refresh();
    return { compileFailed: !ui.model.compile.ok, lastGoodRetained: before === ui.model.lastGood, lane: ui.engine.readout().lane, errors: ui.model.compile.ok ? [] : ui.model.compile.errors.map((e) => ({ code: e.code, message: e.message })) };
  });
  check(errorEvidence.compileFailed && errorEvidence.lastGoodRetained && errorEvidence.lane === 'native', 'An incomplete graph keeps the last good native picture playing');
  check(/error.*last good/i.test(await page.locator('#editor-header').innerText()), 'Compile error and retained-picture status are visible');
  report.compileError = errorEvidence;
  await screenshot('compile-error-last-good.png', 'Disconnected Output shows compile diagnostics while the last good real native picture remains visible.');
  await restore(initial);

  if (withAvs) {
    await page.waitForFunction(() => window.__aaavsStudio.entries().some((e) => e.kind === 'avs'), null, { timeout: 15000 });
    const avsEntry = await page.evaluate(() => {
      const entries = window.__aaavsStudio.entries();
      const entry = entries.find((e) => e.kind === 'avs' && /reflectocube/i.test(e.name)) ?? entries.find((e) => e.kind === 'avs');
      return entry ? { id: entry.id, name: entry.name } : null;
    });
    check(Boolean(avsEntry), 'Public AVS library is populated');
    await page.evaluate(async (id) => { const ui = window.__aaavsStudio; await ui.loadEntry(ui.entries().find((e) => e.id === id)); const node = ui.model.graph.nodes.find((n) => n.kind === 'avs-preset'); ui.enterAvs(node.id); }, avsEntry.id);
    await startTest();
    await page.waitForFunction(() => window.__aaavsEngine.readout().lane === 'avs' && document.querySelector('#canvas .node'), null, { timeout: 30000 });
    await page.waitForFunction(() => {
      const canvas = document.getElementById('avs-stage');
      if (!canvas || canvas.width < 2 || canvas.height < 2) return false;
      const context = canvas.getContext('2d'); if (!context) return false;
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const stride = Math.max(1, Math.floor(canvas.width * canvas.height / 10000));
      let nonblack = 0;
      for (let p = 0; p < pixels.length; p += 4 * stride) if (pixels[p] + pixels[p + 1] + pixels[p + 2] > 18) nonblack++;
      return nonblack > 32;
    }, null, { timeout: 30000, polling: 200 });
    const scopeRecord = await page.evaluate(() => {
      const node = [...document.querySelectorAll('#canvas [data-record]')].find((n) => /super\s?scope/i.test(n.querySelector('.head .ttl')?.textContent ?? ''));
      if (!node) return null;
      const canvas = document.getElementById('canvas'), bounds = node.getBoundingClientRect(), visible = canvas.getBoundingClientRect();
      if (bounds.top < visible.top + 8 || bounds.top + 28 > visible.bottom - 8) {
        const ui = window.__aaavsStudio, view = ui.model.graph.view ?? { x: 16, y: 16, zoom: 0.75 };
        ui.model.setView({ ...view, y: 80 - node.offsetTop * view.zoom });
      }
      return node.dataset.record;
    });
    check(Boolean(scopeRecord), 'AVS interior contains a real SuperScope record');
    await refresh();
    await page.locator(`#canvas [data-record="${scopeRecord}"] .head .ttl`).click();
    check(/super\s?scope/i.test(await page.locator('#properties').innerText()), 'AVS properties show the selected SuperScope record');
    await screenshot('avs-interior.png', `Ordered AVS record interior for ${avsEntry.name}, using the shared Player engine.`, false);
    report.avs = avsEntry;
    // Use the actual file control to leave AVS. It must restore native Compose
    // layout as well as replacing the graph and engine lane.
    await page.locator('#preset-file').setInputFiles({ name: 'browser-native.aaavs.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(initial)) });
    await page.waitForFunction((name) => {
      const ui = window.__aaavsStudio;
      return ui.model.graph.name === name && ui.engine.readout().lane === 'native' && !ui.status().insideAvs && !document.getElementById('studio-app').classList.contains('avs-inside');
    }, initial.name, { timeout: 15000 });
    const restoredHeight = (await page.locator('#picture').boundingBox()).height;
    check(Math.abs(restoredHeight - 330) <= 4, 'Opening a native graph file leaves AVS interior and restores the 330px Compose picture');
    report.nativeFileOpen = { name: initial.name, pictureHeight: restoredHeight, avsInteriorCleared: true };
  }

  await restore(initial); await startTest(); await nativePixels('compact native'); await pause();
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.evaluate(() => window.__aaavsStudio.frameGraph(false));
  await refresh();
  await screenshot('native-compact.png', 'Native Compose workspace at a smaller desktop viewport.');
  check(report.pageErrors.length === 0, 'No uncaught page errors during editor interactions');
  check(!report.consoleErrors.some((e) => /device lost|validation|uncaptured|GPUError|WebGPU-only|No WebGPU adapter/i.test(e)), 'No GPU failure reported during capture');
  report.status = 'passed';
  console.log(`Node Studio browser PASS: ${report.checks.length} checks, real GPU, ${report.screenshots.length} screenshots.`);
} catch (error) {
  report.status = 'failed'; report.failure = error?.stack ?? String(error);
  if (page) { try { await page.screenshot({ path: join(output, 'browser-failure.png'), animations: 'disabled' }); } catch { /* report remains available if GPU capture failed */ } }
  console.error(`Node Studio browser FAIL: ${error?.message ?? error}`); process.exitCode = 1;
} finally {
  writeFileSync(metadataFile, `${JSON.stringify(report, null, 2)}\n`);
  if (browser) await browser.close();
  await stopServer();
}
