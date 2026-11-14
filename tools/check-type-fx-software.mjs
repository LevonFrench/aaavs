// Actual WebGL compilation and bounded pixel checks, explicitly on SwiftShader.
// This is software evidence, not hardware performance or owner visual acceptance.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), at = args.indexOf('--out');
const out = resolve(at >= 0 ? args[at + 1] : resolve(root, '.tmp/type-fx-software'));
const entry = `
import * as THREE from 'three';
import {TypePasses} from './src/type-fx/passes.ts';
import {FSPass} from './src/show/gl.ts';
const W=384,H=216,canvas=document.querySelector('canvas');
const renderer=new THREE.WebGLRenderer({canvas,antialias:false,preserveDrawingBuffer:true,powerPreference:'low-power'});
renderer.setSize(W,H);renderer.autoClear=false;renderer.debug.checkShaderErrors=true;
const rt=new THREE.WebGLRenderTarget(W,H,{type:THREE.UnsignedByteType,format:THREE.RGBAFormat,depthBuffer:false,stencilBuffer:false});
const image=document.createElement('canvas');image.width=W;image.height=H;const ctx=image.getContext('2d');
ctx.fillStyle='#081320';ctx.fillRect(0,0,W,H);ctx.fillStyle='#51bfff';ctx.fillRect(12,12,360,7);
ctx.fillStyle='#f6db92';ctx.font='bold 66px sans-serif';ctx.fillText('TYPE',100,105);
ctx.fillStyle='#78c3dc';ctx.font='bold 36px sans-serif';ctx.fillText('AAAVS 01',89,156);
const tex=new THREE.CanvasTexture(image);tex.minFilter=tex.magFilter=THREE.LinearFilter;tex.generateMipmaps=false;
const copy=new FSPass('uniform sampler2D tex;void main(){fragColor=texture(tex,vUv);}',{tex:{value:tex}});
const display=new FSPass('uniform sampler2D tex;void main(){fragColor=texture(tex,vUv);}',{tex:{value:rt.texture}});
function read(){const a=new Uint8Array(W*H*4);renderer.readRenderTargetPixels(rt,0,0,W,H,a);return a;}
function diff(a,b){let changed=0,max=0;for(let i=0;i<a.length;i++){const d=Math.abs(a[i]-b[i]);if(d)changed++;max=Math.max(max,d);}return {changed,max};}
copy.render(renderer,rt);const base=read();
window.run=()=>{
 const gl=renderer.getContext(),ext=gl.getExtension('WEBGL_debug_renderer_info');
 const device=gl.getParameter(ext?.UNMASKED_RENDERER_WEBGL??gl.RENDERER),results=[];
 for(const name of ['dune','filament','plasma','paint']){
  const passes=new TypePasses(renderer),pass=passes.get(name);
  const render=(time,progress,pulse,bass=.7)=>{
   pass.u.uSrc.value=tex;pass.u.uText.value=tex;pass.u.iResolution.value.set(W,H);
   for(const [id,value] of Object.entries({iTime:time,uProgress:progress,uPulse:pulse,uBass:bass,uMid:.53,uTreble:.41,uLevel:.65}))pass.u[id].value=value;
   pass.render(renderer,rt);return read();
  };
  const zero=diff(base,render(2,0,1));
  const a=render(2,.85,1);render(9,.85,1);const replay=diff(a,render(2,.85,1));
  const motion=diff(a,render(2.5,.85,1));
  const audio=diff(a,render(2,.85,1,.1));
  const hold=render(2,.85,0),idle=diff(hold,render(9,.85,0));
  let alphaMax=0,bright=0;for(let i=0;i<a.length;i+=4){alphaMax=Math.max(alphaMax,Math.abs(a[i+3]-base[i+3]));if(a[i]+a[i+1]+a[i+2]>90)bright++;}
  render(2,.85,1);display.render(renderer,null);
  const png=canvas.toDataURL('image/png').split(',')[1];
  const glError=gl.getError();passes.dispose();
  results.push({name,zero,replay,motion,audio,idle,alphaMax,brightFraction:bright/(W*H),glError,png});
 }
 return {device,width:W,height:H,results};
};
`;
const built = await build({ stdin: { contents: entry, resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'browser', write: false, logLevel: 'error' });
const html = '<!doctype html><canvas></canvas><script type="module" src="/main.js"></script>';
const server = createServer((req, res) => {
  if (req.url === '/') { res.setHeader('content-type', 'text/html'); res.end(html); }
  else if (req.url === '/main.js') { res.setHeader('content-type', 'text/javascript'); res.end(built.outputFiles[0].contents); }
  else { res.writeHead(req.url === '/favicon.ico' ? 204 : 404); res.end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.AAAVS_CHROMIUM || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-compositing'] });
  const page = await browser.newPage({ viewport: { width: 384, height: 216 } }), errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => typeof window.run === 'function');
  const report = await page.evaluate(() => window.run());
  assert.match(report.device, /SwiftShader/i, 'Software renderer required');
  mkdirSync(out, { recursive: true });
  for (const row of report.results) { writeFileSync(resolve(out, `${row.name}.png`), Buffer.from(row.png, 'base64')); delete row.png; }
  report.errors = errors; report.evidence = 'Software shader compile and pixel replay only; owner visual and D3D11 acceptance pending.';
  writeFileSync(resolve(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(errors, []);
  for (const row of report.results) {
    assert.equal(row.zero.max, 0, `${row.name}: zero envelope identity`);
    assert.equal(row.replay.max, 0, `${row.name}: seek replay`);
    assert.equal(row.idle.max, 0, `${row.name}: idle time is frozen`);
    assert.equal(row.alphaMax, 0, `${row.name}: focus channel preserved`);
    assert.equal(row.glError, 0, `${row.name}: GL error`);
    assert.ok(row.motion.changed > 500, `${row.name}: visible motion`);
    assert.ok(row.audio.changed > 500, `${row.name}: audio response`);
    assert.ok(row.brightFraction > .04, `${row.name}: visible output`);
  }
  console.log(`PASS four Type FX shaders: SwiftShader compile, exact zero/replay/idle pixels, focus preservation, motion and audio response. ${out}`);
} finally { await browser?.close(); await new Promise(done => server.close(done)); }
