import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
let suite='primitives',output=resolve(root,'.tmp/remastered-primitives-gpu-receipt.json'),deadline=90000;
for(let i=0;i<args.length;i++){
  if(args[i]==='--output'&&args[i+1])output=resolve(args[++i]);
  else if(args[i]==='--suite'&&args[i+1])suite=args[++i];
  // Suites that draw many full-HD frames need longer than the default 90 seconds.
  else if(args[i]==='--timeout'&&Number(args[i+1])>=1000)deadline=Number(args[++i]);
  else throw new Error('Unknown or incomplete option '+args[i]);
}
const suites={
  primitives:'remastered-primitives-browser-check.ts',interleave:'avs-remastered-interleave-browser-check.ts',
  'scope-additive':'remastered-superscope-additive-browser-check.ts',bump:'remastered-bump-browser-check.ts',
  'color-fade':'remastered-color-fade-browser-check.ts',simple:'remastered-simple-browser-check.ts',
  particle:'remastered-particle-browser-check.ts',text:'remastered-text-browser-check.ts',clear:'remastered-clear-browser-check.ts',
  mosaic:'remastered-mosaic-browser-check.ts',starfield:'remastered-starfield-browser-check.ts','grid-dm':'remastered-grid-dm-browser-check.ts','interferences-grain':'remastered-interferences-grain-browser-check.ts','add-borders':'remastered-add-borders-browser-check.ts','dm-saved':'remastered-dm-saved-browser-check.ts','scope-blend':'remastered-scope-blend-browser-check.ts','channel-shift':'remastered-channel-shift-browser-check.ts','blitters':'remastered-blitters-browser-check.ts','sparse-draw':'remastered-sparse-draw-browser-check.ts','movement-forward':'remastered-movement-forward-browser-check.ts','scripted-transforms':'remastered-scripted-transforms-browser-check.ts','texer':'remastered-texer-browser-check.ts','buffer-save-blend':'avs-buffer-save-blend-browser-check.ts','grain-random':'remastered-grain-random-browser-check.ts',
};
if(!Object.hasOwn(suites,suite))throw Error('Unknown GPU suite '+suite);
const entry='tools/'+suites[suite];
const bundled = await build({ entryPoints: [resolve(root,entry)], bundle: true, format: 'esm', target: 'es2022', write: false, metafile: true, logLevel: 'silent' });
const script = bundled.outputFiles[0].text;
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', req.url === '/check.js' ? 'text/javascript' : 'text/html');
  res.end(req.url === '/check.js' ? script : '<!doctype html><title>REMASTERED GPU parity</title><pre></pre><script type="module" src="/check.js"></script>');
});
const receipt = { generatedAt: new Date().toISOString(), command: process.argv, sourceHashes: Object.fromEntries(Object.keys(bundled.metafile.inputs).map(path => { const absolute = resolve(path); return [absolute, createHash('sha256').update(readFileSync(absolute)).digest('hex')]; })), errors: [] };
let browser;
try {
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept); });
  browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--use-angle=d3d11'] });
  receipt.browser = browser.version();
  const page = await browser.newPage();
  page.on('pageerror', error => receipt.errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  if(suite!=='primitives'){
    await page.waitForFunction(()=>document.documentElement.dataset.done==='true',null,{timeout:deadline});
    receipt.result=await page.evaluate(()=>JSON.parse(document.querySelector('pre').textContent));
    receipt.result.status=receipt.result.pass?'pass':'fail';
  }else{
    await page.waitForFunction(() => Boolean(window.primitiveCheck), null, { timeout: 15000 });
    receipt.result = await Promise.race([page.evaluate(() => window.primitiveCheck), new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('GPU parity deadline 90 seconds exceeded')), 90000); timer.unref(); })]);
  }
  if (receipt.errors.length || receipt.result.status !== 'pass') throw new Error('Browser/GPU parity failed');
  receipt.status = 'pass';
} catch (error) {
  receipt.status = 'fail'; receipt.errors.push(String(error)); process.exitCode = 1;
} finally {
  await browser?.close(); await new Promise(accept => server.close(accept));
  mkdirSync(dirname(output), { recursive: true }); writeFileSync(output, JSON.stringify(receipt, null, 2) + '\n');
}
console.log(`${receipt.status}: ${output}; cases=${receipt.result?.cases?.length ?? receipt.result?.frames ?? 0}; comparisons=${receipt.result?.pixelComparisons ?? receipt.result?.pixels ?? 0}`);
if (receipt.errors.length) console.error(receipt.errors.join('\n'));
