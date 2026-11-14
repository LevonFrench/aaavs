// Phase 4 design mockups only. Uses installed Edge's hardware GPU; never forces SwiftShader.
// Screenshots are design evidence, not evidence of a compiled show graph.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'docs/design/node-studio/screenshots/phase4');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
assert(existsSync(edge), 'Installed Edge is required');
mkdirSync(out, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer((req, res) => {
  const path = resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
  if (!path.startsWith(root + sep) || !existsSync(path) || !statSync(path).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  createReadStream(path).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = 'http://127.0.0.1:' + server.address().port;
const args = ['--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];
let browser;
const errors = [], shots = [], interactions = [];
try {
  browser = await chromium.launch({ headless: true, executablePath: edge, args });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) errors.push(r.status() + ' ' + r.url()); });
  async function open(file) {
    await page.goto(origin + '/docs/design/node-studio/' + file, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.NSP4?.ready === true);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0)), true, 'Reference pictures must load');
  }
  async function capture(name) {
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const path = resolve(out, name + '.png');
    await page.screenshot({ path });
    shots.push({ file: path, viewport: page.viewportSize(), ...await page.evaluate(() => ({
      title: document.title,
      nodes: document.querySelectorAll('.node').length,
      wires: document.querySelectorAll('.wires path.wire').length,
      horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
      state: window.NSP4.state(),
    })) });
  }
  await open('4-nerv-plate.html');
  const gpu = await page.evaluate(() => {
    const c = document.createElement('canvas'), gl = c.getContext('webgl2');
    if (!gl) return null;
    const d = gl.getExtension('WEBGL_debug_renderer_info');
    return d ? { vendor: gl.getParameter(d.UNMASKED_VENDOR_WEBGL), renderer: gl.getParameter(d.UNMASKED_RENDERER_WEBGL) } : { renderer: gl.getParameter(gl.RENDERER) };
  });
  assert(gpu && !/swiftshader|llvmpipe|software/i.test(gpu.renderer), 'Hardware WebGL renderer is required: ' + JSON.stringify(gpu));
  await page.evaluate(() => window.NSP4.selectPlate('magi'));
  const beforeZoom = await page.evaluate(() => window.NSP4.state().zoom);
  await page.locator('#canvas').hover();
  await page.mouse.wheel(0, -80);
  await page.waitForFunction((z) => window.NSP4.state().zoom > z, beforeZoom);
  await page.locator('.node[data-node="story"]').click();
  assert.equal(await page.evaluate(() => window.NSP4.state().selected), 'story');
  await page.locator('#canvas').focus();
  await page.keyboard.press('Tab');
  assert(await page.locator('#lib input').evaluate((e) => e === document.activeElement), 'Tab opens node search');
  await page.locator('#lib input').fill('camera');
  assert((await page.locator('#lib').innerText()).includes('Camera'), 'Catalogue search filters nodes');
  await page.locator('#lib').getByText('Plates', { exact: true }).click();
  await page.evaluate(() => window.NSP4.selectPlate('magi'));
  interactions.push('wheel zoom', 'node click inspector', 'Tab node search', 'catalogue filtering');
  await capture('01-magi-editor');
  await page.evaluate(() => { window.NSP4.graphOverview(true); window.NSP4.fit(); });
  await capture('02-magi-full-graph');
  await page.evaluate(() => { window.NSP4.openGroup('magi-processor'); window.NSP4.graphOverview(false); window.NSP4.fit(); });
  assert.equal(await page.evaluate(() => window.NSP4.state().group), 'magi-processor');
  await capture('08-magi-processor-group');
  await page.keyboard.press('Alt+ArrowUp');
  assert.equal(await page.evaluate(() => window.NSP4.state().group), null);
  interactions.push('open declared MAGI group', 'Alt+Up returns to plate');
  await page.evaluate(async () => { await window.NSP4.selectPlate('battery'); window.NSP4.graphOverview(false); window.NSP4.focusStory(); });
  await capture('03-battery-editor');
  await page.evaluate(() => { window.NSP4.graphOverview(true); window.NSP4.fit(); });
  await capture('04-battery-full-graph');
  await page.evaluate(() => { window.NSP4.openGroup('activity-timer'); window.NSP4.graphOverview(false); window.NSP4.fit(); });
  assert.equal(await page.evaluate(() => window.NSP4.state().group), 'activity-timer');
  await capture('09-battery-timer-group');
  interactions.push('open declared Battery timer group');
  await open('5-game-plate.html');
  await capture('05-game-editor');
  await page.evaluate(() => { window.NSP4.graphOverview(true); window.NSP4.fit(); });
  await capture('06-game-full-graph');
  await page.setViewportSize({ width: 1366, height: 768 });
  await open('4-nerv-plate.html');
  await capture('07-magi-1366');
  assert.equal(errors.length, 0, errors.join('\n'));
  assert(shots.every((s) => s.nodes === s.state.nodeCount && s.wires === s.state.linkCount && !s.horizontalOverflow), 'Every declared node and link must render without page overflow');
  const receipt = { scope: 'Phase 4 design mockups; NERV pictures are existing hand-port stills, game picture is a procedural schematic. No graph runtime/parity acceptance.', executable: edge, version: browser.version(), args, gpu, errors, interactions, shots };
  writeFileSync(resolve(out, 'capture.json'), JSON.stringify(receipt, null, 2) + '\n');
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  if (browser) await browser.close();
  await new Promise((r) => server.close(r));
}
