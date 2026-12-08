import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertExactAvsCatalogIdentities } from './release/catalog-identity.mjs';
import { releaseRemasteredManifest } from './install-release-remastered.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const argv = process.argv.slice(2), packageRoot = path.resolve(argv.find(arg => !arg.startsWith('--')) ?? '');
const structuralOnly = argv.includes('--structural-only');
if (!argv.length || argv.some(arg => arg !== '--structural-only' && arg.startsWith('--'))) throw new Error('usage: node tools/check-release-package.mjs <package-dir> [--structural-only]');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw new Error(message); };
const SERVER_FILES = [
  'tools/serve.mjs','tools/windows-now-playing.mjs','tools/windows-now-playing.ps1','tools/spotify-server.mjs',
  'tools/standalone-library.mjs','tools/show-pack-server.mjs','tools/lyrics-sidecar-server.mjs','tools/lrclib-client.mjs',
  'tools/music-folder.mjs','tools/http-safety.mjs','tools/studio-window.mjs','tools/name-overlay.mjs',
];
const staticAllowed = new Set([
  'standalone.html','index.html','projector.html','studio-next.html','START-AAAVS.bat','README.txt','VERSION.json','package.json','LICENSE',
  'THIRD-PARTY-NOTICES.md','THIRD-PARTY-NERV.txt','THIRD-PARTY-AVS-TRANSITIONS.txt','CHANGELOG.md','README.md','SHA256SUMS','PACKAGE-MANIFEST.json',
  'mp3/PUT MUSIC HERE.txt','docs/REMASTER-CREDITS.md',
]);
function isAllowed(rel) {
  if (staticAllowed.has(rel)) return true;
  if (/^dist\/(?:player\/)?[^/]+\.(?:js|css)$/.test(rel) || /^dist\/avs\/[^/]+-[A-Z2-7]+\.avs$/i.test(rel)) return true;
  if (rel.startsWith('show-assets/fonts/')) return rel === 'show-assets/fonts/library/fonts.json' || /^show-assets\/fonts\/stroke\/[^/]+\.svg$/.test(rel) || /(?:LICENSES\.txt|OFL\.txt|METADATA\.pb|\.(?:woff2?|ttf|otf))$/.test(rel);
  if (rel.startsWith('presets/node-video/')) return /(?:manifest\.json|[^/]+\.graph\.json)$/.test(rel);
  if (rel.startsWith('docs/node-editor/')) return true;
  if (SERVER_FILES.includes(rel)) return true;
  if (rel.startsWith('runtime/')) return /^runtime\/(?:node\.exe|LICENSE|README\.md)$/.test(rel);
  if (rel.startsWith('avs presets/')) {
    if (/^avs presets\/catalog\/(?:presets|parser-validation|dependencies)\.json$/.test(rel)) return true;
    if (/^avs presets\/presets\/unique\/(?:REMASTERED\/)?[^/]+\.(?:avs|nerv|show|hud)$/.test(rel)) return true;
    return false;
  }
  return false;
}
function walk(dir, relative = '') {
  const rows = [];
  for (const entry of readdirSync(path.join(dir, relative), { withFileTypes: true }).sort((a,b)=>a.name.localeCompare(b.name,'en'))) {
    const rel = relative ? `${relative}/${entry.name}` : entry.name, full = path.join(dir, ...rel.split('/'));
    if (entry.isSymbolicLink()) fail(`Linked package path: ${rel}`);
    if (entry.isDirectory()) rows.push(...walk(dir, rel)); else if (entry.isFile()) rows.push(rel); else fail(`Non-regular package entry: ${rel}`);
  }
  return rows;
}
function windowsReparseCheck() {
  if (process.platform !== 'win32') return;
  const script = "$ErrorActionPreference='Stop';$p=$env:AAAVS_PACKAGE_ROOT;$c=$p;while($c){if(Test-Path -LiteralPath $c){if((Get-Item -LiteralPath $c -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){exit 42}};$c=[IO.Path]::GetDirectoryName($c)};if(Get-ChildItem -LiteralPath $p -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1){exit 42}";
  try { execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{env:{...process.env,AAAVS_PACKAGE_ROOT:packageRoot},stdio:'pipe',windowsHide:true}); }
  catch (error) { fail(error.status===42?'Package contains a Windows reparse point':'Cannot verify package reparse points'); }
}
async function parseServerAddress(child, captured, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const match = captured.text.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if (match) return Number(match[1]);
    if (child.exitCode !== null) fail(`Packaged server exited early (${child.exitCode}): ${captured.text}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  fail(`Packaged server did not report a listening URL: ${captured.text}`);
}
const files = walk(packageRoot);
windowsReparseCheck();
const manifestPath = path.join(packageRoot,'PACKAGE-MANIFEST.json');
if (!existsSync(manifestPath)) fail('Missing PACKAGE-MANIFEST.json');
const manifest = JSON.parse(readFileSync(manifestPath,'utf8'));
if (manifest.format !== 'aaavs-package-manifest' || manifest.version !== 1 || !Array.isArray(manifest.files)) fail('Invalid package manifest');
const manifestFiles = [...manifest.files].sort();
if (new Set(manifestFiles).size !== manifestFiles.length) fail('Duplicate path in package manifest');
const actualManifestSet = files.filter(rel => rel !== 'PACKAGE-MANIFEST.json' && rel !== 'SHA256SUMS').sort();
assert.deepEqual(actualManifestSet, manifestFiles, 'package file list differs from its package manifest');
for (const rel of files) if (!isAllowed(rel)) fail(`Path is outside the W3 release allowlist: ${rel}`);
const sumsText = readFileSync(path.join(packageRoot,'SHA256SUMS'),'utf8');
const sumRows = sumsText.trimEnd().split(/\r?\n/).map(line => {
  const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
  if (!match) fail('Invalid SHA256SUMS row');
  return { sha256: match[1], file: match[2] };
});
const sumFiles = sumRows.map(row=>row.file);
const expectedSumFiles = files.filter(rel=>rel!=='SHA256SUMS').sort();
if (new Set(sumFiles).size!==sumFiles.length) fail('Duplicate path in SHA256SUMS');
assert.deepEqual([...sumFiles].sort(),expectedSumFiles,'SHA256SUMS file list is incomplete or contains unexpected paths');
for(const row of sumRows)if(hash(readFileSync(path.join(packageRoot,...row.file.split('/'))))!==row.sha256)fail(`SHA256SUMS mismatch: ${row.file}`);
for (const rel of files) if (/(^|\/)\.aaavs-private(?:\/|$)|(^|\/)\.private(?:\/|$)|(^|\/)\.tmp(?:\/|$)/i.test(rel)) fail(`Private/local-state path in package: ${rel}`);
for (const rel of files) if (/\.(?:mp3|wav|flac|ogg|m4a|mp4|mkv|mov|avi|webm)$/i.test(rel)) fail(`Media file in package: ${rel}`);
for (const rel of files) if (/^(?:docs\/(?:research|design)|tools\/fixtures)(?:\/|$)/i.test(rel)) fail(`Excluded research/fixture content in package: ${rel}`);
for (const required of ['LICENSE','THIRD-PARTY-NOTICES.md','THIRD-PARTY-NERV.txt','THIRD-PARTY-AVS-TRANSITIONS.txt','show-assets/fonts/LICENSES.txt']) if (!files.includes(required)) fail(`Missing required license/notice: ${required}`);
const fontOfl = files.filter(rel => /^show-assets\/fonts\/library\/[^/]+\/OFL\.txt$/.test(rel));
if (fontOfl.length !== 64) fail(`Expected one OFL.txt for each of 64 font families; found ${fontOfl.length}`);
if (files.filter(rel => /^show-assets\/fonts\/library\/[^/]+\/METADATA\.pb$/.test(rel)).length !== 64) fail('Expected METADATA.pb for all 64 bundled font families');
if (files.some(rel => rel.toLowerCase().endsWith('.bmp'))) fail('BMP files are forbidden in release package');
const catalog = JSON.parse(readFileSync(path.join(packageRoot,'avs presets','catalog','presets.json'),'utf8'));
const validation = JSON.parse(readFileSync(path.join(packageRoot,'avs presets','catalog','parser-validation.json'),'utf8'));
const counts = Object.fromEntries(['avs','nerv','show'].map(kind=>[kind,catalog.presets.filter(row=>row.kind===kind).length]));
const remasteredManifest = releaseRemasteredManifest(), expectedCounts = {avs:7+remasteredManifest.count,nerv:16,show:56};
if (JSON.stringify(counts) !== JSON.stringify(expectedCounts)) fail(`Unexpected collection counts: ${JSON.stringify(counts)}`);
const allowlist = JSON.parse(readFileSync(path.join(root,'tools/release/avs-allowlist.json'),'utf8'));
const allowedHashes = new Set(allowlist.presets.map(row=>row.sha256));
const remasteredByHash = new Map(remasteredManifest.presets.map(row=>[row.sha256,row]));
assertExactAvsCatalogIdentities(catalog.presets,allowlist.presets.map(row=>row.sha256),[...remasteredByHash.keys()]);
for (const row of catalog.presets.filter(row=>row.kind==='avs')) {
  if (remasteredByHash.has(row.sha256)) {
    const item = remasteredByHash.get(row.sha256);
    if (row.folder !== 'REMASTERED' || row.canonical_path !== `presets/unique/REMASTERED/${item.file}`) fail(`Remastered catalog row misplaced: ${item.file}`);
    const bytes = readFileSync(path.join(packageRoot,'avs presets',...row.canonical_path.split('/'))); if (hash(bytes)!==row.sha256||bytes.length!==row.bytes) fail(`Remastered catalog bytes mismatch: ${row.canonical_path}`);
    continue;
  }
  if (!allowedHashes.has(row.sha256)) fail(`Unapproved AVS catalog identity: ${row.sha256}`);
  const file = path.join(packageRoot,'avs presets','presets','unique',path.basename(row.canonical_path));
  const bytes = readFileSync(file); if (hash(bytes)!==row.sha256||bytes.length!==row.bytes) fail(`AVS catalog bytes mismatch: ${row.canonical_path}`);
}
const builtAvs=files.filter(rel=>rel.startsWith('dist/avs/')&&rel.toLowerCase().endsWith('.avs'));
if(builtAvs.length!==7)fail(`Expected exactly 7 bundled AVS payloads, found ${builtAvs.length}`);
const builtAvsHashes=builtAvs.map(rel=>hash(readFileSync(path.join(packageRoot,...rel.split('/'))))).sort();
const expectedAvsHashes=[...allowedHashes].sort();
assert.deepEqual(builtAvsHashes,expectedAvsHashes,'bundled AVS payload hashes differ from the exact seven-item allowlist');
const disallowedCorpus = new Set();
for (const collectionName of ['community-picks','winamp-5-picks']) {
  const dir=path.join(root,'assets','avs-presets',collectionName);
  if(!existsSync(dir))continue; // a public export carries only the seven allowlisted presets
  for (const entry of readdirSync(dir,{withFileTypes:true})) if(entry.isFile()&&entry.name.toLowerCase().endsWith('.avs')) { const h=hash(readFileSync(path.join(dir,entry.name))); if(!allowedHashes.has(h))disallowedCorpus.add(h); }
}
for (const rel of files.filter(rel=>rel.startsWith('avs presets/presets/unique/')&&rel.endsWith('.avs'))) if(disallowedCorpus.has(hash(readFileSync(path.join(packageRoot,...rel.split('/')))))) fail(`Non-allowlisted corpus AVS bytes in collection: ${rel}`);
for (const rel of files.filter(rel=>/^dist\/.*\.js$/.test(rel))) {
  const js=readFileSync(path.join(packageRoot,...rel.split('/')),'utf8');
  if (/winamp-5-picks\//i.test(js)) fail(`Disallowed AVS catalog bundled in ${rel}`);
  const ids=[...js.matchAll(/community-picks\/UnConeD - [^"'`]+?\.avs/g)].map(match=>match[0]);
  if (ids.some(id=>!allowlist.presets.some(row=>id.endsWith(row.fileName)))) fail(`Unknown community preset ID bundled in ${rel}`);
}
const stageBytes=files.reduce((total,rel)=>total+statSync(path.join(packageRoot,...rel.split('/'))).size,0);
if (!files.some(rel=>rel.startsWith('runtime/')) && stageBytes>60*1024*1024) fail(`Unpacked package exceeds 60 MiB: ${stageBytes}`);
const expectedRuntime = SERVER_FILES;
const sourceFiles=new Set();
function visit(rel){if(sourceFiles.has(rel))return;sourceFiles.add(rel);const source=readFileSync(path.join(root,...rel.split('/')),'utf8');const importRe=/(?:\bfrom\s*|\bimport\s*)['"](\.\.?\/[^'"]+)['"]/g;let match;while((match=importRe.exec(source))){let spec=match[1];if(!path.extname(spec))spec+='.mjs';const dep=path.posix.normalize(path.posix.join(path.posix.dirname(rel),spec));if(!dep.startsWith('tools/'))fail(`Server closure escapes tools: ${rel} -> ${dep}`);visit(dep);}for(const matchUrl of source.matchAll(/new URL\(['"](\.\.?\/[^'"]+\.ps1)['"]/g)){sourceFiles.add(path.posix.join(path.posix.dirname(rel),matchUrl[1]));}}
visit('tools/serve.mjs');
const computed=[...sourceFiles].sort(), expected=[...expectedRuntime].sort();
if (JSON.stringify(computed)!==JSON.stringify(expected)) fail(`Server closure mismatch. Computed ${computed.join(', ')}; expected ${expected.join(', ')}`);
if (!structuralOnly) {
  const nameScan=path.join(root,'tools','check-public-names.mjs'), privacyScan=path.join(root,'tools','check-repo-privacy.mjs');
  if(!existsSync(nameScan))fail('W2 check-public-names.mjs CLI wrapper is not merged yet');
  if(!existsSync(privacyScan))fail('W6 check-repo-privacy.mjs is not merged yet');
  execFileSync(process.execPath,[nameScan,'--package',packageRoot],{cwd:root,stdio:'inherit'});
  execFileSync(process.execPath,[privacyScan,'--scan',packageRoot],{cwd:root,stdio:'inherit'});
}
const built=await build({entryPoints:[path.join(root,'src/avs/local-collection.ts')],bundle:true,format:'esm',platform:'node',target:'es2022',write:false,logLevel:'silent'});
const local=await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
const parsed=local.parseLocalAvsCatalog(catalog,validation,'http://127.0.0.1/');
if(parsed.length!==expectedCounts.avs+expectedCounts.nerv+expectedCounts.show||parsed.filter(row=>row.kind==='avs').length!==expectedCounts.avs)fail(`parseLocalAvsCatalog rejected release rows (${parsed.length})`);
const child=spawn(process.execPath,['tools/serve.mjs'],{cwd:packageRoot,env:{...process.env,PORT:'0',AAAVS_OSC_PORT:'0'},stdio:['ignore','pipe','pipe'],windowsHide:true});
const captured={text:''};child.stdout.on('data',chunk=>captured.text+=chunk.toString());child.stderr.on('data',chunk=>captured.text+=chunk.toString());
try {
  const port=await parseServerAddress(child,captured), base=`http://127.0.0.1:${port}`;
  const get=async route=>{const response=await fetch(`${base}${route}`);return {status:response.status,body:await response.text()};};
  for(const route of ['/','/index.html','/studio-next'])if((await get(route)).status!==200)fail(`Packaged server route failed: ${route}`);
  const served=await get('/avs%20presets/catalog/presets.json');if(served.status!==200)fail('Packaged catalog endpoint is not served');
  const servedCounts=Object.fromEntries(['avs','nerv','show'].map(kind=>[kind,JSON.parse(served.body).presets.filter(row=>row.kind===kind).length]));
  if(JSON.stringify(servedCounts)!==JSON.stringify(counts))fail(`Served catalog counts differ: ${JSON.stringify(servedCounts)}`);
  if((await get('/avs%20presets/.aaavs-private/settings.json')).status!==404)fail('Packaged server exposed private settings');
  const music=await get('/api/aaavs/music');if(music.status!==200||JSON.parse(music.body).type!=='music')fail('Packaged music identity endpoint failed');
  const settingsResponse=await fetch(`${base}/api/aaavs/library`,{method:'POST',headers:{'content-type':'application/json',origin:base},body:JSON.stringify({op:'load-settings'})});
  const settings=await settingsResponse.json();if(settings.type!=='settings'||settings.shuffle!==true||settings.transition!==0)fail('Fresh settings defaults did not load');
  if(existsSync(path.join(packageRoot,'avs presets','.aaavs-private','settings.json')))fail('Fresh-default probe wrote private settings');
} finally { child.kill(); await new Promise(resolve=>setTimeout(resolve,200)); }
console.log(`release-package: PASS (${files.length} allowlisted files, ${Math.round(stageBytes/1024/1024)} MiB, ${JSON.stringify(counts)}; ${structuralOnly?'external scanners pending':'W2/W6 scans included'}; CPU server smoke)`);
