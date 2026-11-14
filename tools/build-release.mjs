import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { studioOptions } from './build-studio.mjs';
import { playerOptions } from './build-standalone.mjs';
import { installReleaseCollection } from './install-release-collection.mjs';
import { build } from 'esbuild';
import { dirtyReason, isPublicExport, sourceCommit, trackedPaths } from './release/source-tree.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const copyFiles = [
  'standalone.html','index.html','projector.html','studio-next.html',
  'LICENSE','THIRD-PARTY-NOTICES.md','THIRD-PARTY-NERV.txt','THIRD-PARTY-AVS-TRANSITIONS.txt','CHANGELOG.md','README.md','docs/REMASTER-CREDITS.md',
];
const serverFiles = [
  'tools/serve.mjs','tools/windows-now-playing.mjs','tools/windows-now-playing.ps1','tools/spotify-server.mjs',
  'tools/standalone-library.mjs','tools/show-pack-server.mjs','tools/lyrics-sidecar-server.mjs','tools/lrclib-client.mjs',
  'tools/music-folder.mjs','tools/http-safety.mjs','tools/studio-window.mjs','tools/name-overlay.mjs',
];
const fontLicenseFiles = 'show-assets/fonts/';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const quotePS = value => `'${String(value).replaceAll("'", "''")}'`;
function git(args) { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim(); }
function trackedFiles() { return new Set(trackedPaths(root)); }
function isInside(parent, child) { const relative=path.relative(parent,child); return relative && relative!=='..'&&!relative.startsWith(`..${path.sep}`)&&!path.isAbsolute(relative); }
function noLinks(value, recursive=false) {
  const absolute=path.resolve(value),volume=path.parse(absolute).root; let current=volume;
  for(const part of absolute.slice(volume.length).split(path.sep).filter(Boolean)){
    current=path.join(current,part);let info;try{info=lstatSync(current);}catch(error){if(error.code==='ENOENT')break;throw error;}
    if(info.isSymbolicLink())throw new Error(`Linked release path refused: ${current}`);
    const norm=text=>process.platform==='win32'?text.toLowerCase():text;
    if(norm(requireRealPath(current))!==norm(current))throw new Error(`Redirected release path refused: ${current}`);
  }
  if(process.platform==='win32'&&existsSync(absolute)){
    const script=`$ErrorActionPreference='Stop';$p=$env:AAAVS_RELEASE_PATH;$c=$p;while($c){if(Test-Path -LiteralPath $c){if((Get-Item -LiteralPath $c -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){exit 42}};$c=[IO.Path]::GetDirectoryName($c)};if(${recursive?'$true':'$false'} -and (Get-ChildItem -LiteralPath $p -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1)){exit 42}`;
    try{execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{env:{...process.env,AAAVS_RELEASE_PATH:absolute},stdio:'pipe',windowsHide:true});}
    catch(error){throw new Error(error.status===42?`Release path contains a Windows reparse point: ${absolute}`:'Cannot verify release path attributes');}
  }
}
function requireRealPath(value) { return realpathSync.native(value); }
function walk(dir,relative=''){
  const entries=readdirSync(path.join(dir,relative),{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,'en'));
  return entries.flatMap(entry=>{const rel=relative?`${relative}/${entry.name}`:entry.name,full=path.join(dir,...rel.split('/'));if(entry.isSymbolicLink())throw new Error(`Linked staged entry: ${rel}`);return entry.isDirectory()?walk(dir,rel):entry.isFile()?[rel]:[];});
}
function copyTracked(tracked,relative,stage){
  if(!tracked.has(relative))throw new Error(`Required allowlisted source is not tracked: ${relative}`);
  const source=path.join(root,...relative.split('/')),destination=path.join(stage,...relative.split('/'));
  noLinks(source);mkdirSync(path.dirname(destination),{recursive:true});noLinks(path.dirname(destination));
  writeFileSync(destination,readFileSync(source),{flag:'wx'});
}
function runPowerShell(script,env={}){
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{cwd:root,env:{...process.env,...env},stdio:'inherit',windowsHide:true});
}
async function addNodeRuntime(zipPath,stage,metadata){
  const zip=path.resolve(zipPath);noLinks(zip);const bytes=readFileSync(zip),actual=digest(bytes);
  if(actual.toLowerCase()!==metadata.sha256.toLowerCase())throw new Error(`Node zip SHA-256 mismatch (${actual})`);
  const scratch=path.join(path.dirname(stage),`.node-runtime-${process.pid}-${Date.now()}`);if(existsSync(scratch))throw new Error(`Temporary extraction path already exists: ${scratch}`);mkdirSync(scratch,{recursive:false});
  try{
    const script=`$ErrorActionPreference='Stop';Expand-Archive -LiteralPath ${quotePS(zip)} -DestinationPath ${quotePS(scratch)} -Force`;
    runPowerShell(script);
    const sourceRoot=path.join(scratch,`node-v${metadata.version}-win-x64`);
    for(const name of ['node.exe','LICENSE','README.md']){const source=path.join(sourceRoot,name);if(!existsSync(source))throw new Error(`Pinned Node archive is missing ${name}`);const destination=path.join(stage,'runtime',name);mkdirSync(path.dirname(destination),{recursive:true});writeFileSync(destination,readFileSync(source),{flag:'wx'});}
  }finally{rmSync(scratch,{recursive:true,force:true});}
}
function createHashes(stage,files){
  const rows=[...files,'PACKAGE-MANIFEST.json'].sort().map(rel=>`${digest(readFileSync(path.join(stage,...rel.split('/'))))}  ${rel}`);
  writeFileSync(path.join(stage,'SHA256SUMS'),`${rows.join('\n')}\n`,{flag:'wx'});
}
function checkNoExisting(outputs){for(const output of outputs)if(existsSync(output))throw new Error(`Refusing to overwrite existing release output: ${output}`);}

export async function buildRelease({version,nodeZip}={}){
  if(!version)throw new Error('usage: node tools/build-release.mjs --version <x.y.z> [--node-zip <owner-supplied-file>]');
  const packageJson=JSON.parse(readFileSync(path.join(root,'package.json'),'utf8'));
  if(packageJson.version!==version)throw new Error(`Requested version ${version} does not match package.json (${packageJson.version})`);
  execFileSync(process.execPath,[path.join(root,'tools/check-release-catalog-identity.mjs')],{cwd:root,stdio:'inherit'});
  execFileSync(process.execPath,[path.join(root,'tools/check-release-launcher.mjs')],{cwd:root,stdio:'inherit'});
  const nodeVersion=process.versions.node.split('.').map(Number);if(nodeVersion[0]<22||(nodeVersion[0]===22&&nodeVersion[1]<18))throw new Error(`Release build requires Node 22.18 or newer; found ${process.versions.node}`);
  const dirty=dirtyReason(root);
  if(dirty)throw new Error(`Tracked working tree must be clean before packaging (${dirty.split('\n')[0]})`);
  const commit=sourceCommit(root);let tag='';
  if(!isPublicExport(root)){
    const tagRef='refs/tags/v'+version;try{git(['show-ref','--verify','--quiet',tagRef]);tag=git(['rev-parse',`${tagRef}^{commit}`]);}catch(error){if(error.status!==1)throw error;}
    if(tag&&tag!==commit)throw new Error(`Tag v${version} exists at ${tag}, not HEAD ${commit}`);
  }
  const releaseRoot=path.join(root,'release'),stem=`aaavs-v${version}-windows-x64`,stage=path.join(releaseRoot,`aaavs-v${version}`),zip=path.join(releaseRoot,`${stem}.zip`),extracted=path.join(releaseRoot,`${stem}-extracted`),shaFile=`${zip}.sha256`,receipt=path.join(releaseRoot,`aaavs-v${version}-windows-x64.receipt.json`);
  checkNoExisting([stage,zip,extracted,shaFile,receipt]);noLinks(releaseRoot);
  const tracked=trackedFiles(),server=[...serverFiles];
  for(const rel of [...copyFiles,...server,'tools/name-overlay.mjs'])if(!tracked.has(rel))throw new Error(`Packaging dependency is not merged/tracked: ${rel}`);
  if(![...tracked].some(rel=>rel.startsWith('docs/node-editor/')))throw new Error('docs/node-editor is not merged/tracked');
  const fontFiles=[...tracked].filter(rel=>rel.startsWith(fontLicenseFiles));
  const selected=[...copyFiles,...server,...fontFiles,...[...tracked].filter(rel=>rel==='presets/node-video/manifest.json'||/^presets\/node-video\/[^/]+\.graph\.json$/.test(rel)),...[...tracked].filter(rel=>rel.startsWith('docs/node-editor/'))];
  if(new Set(selected).size!==selected.length)throw new Error('Duplicate source path in W3 copy allowlist');
  mkdirSync(releaseRoot,{recursive:true});noLinks(releaseRoot);mkdirSync(stage,{recursive:false});noLinks(stage);
  try{
    const studioOut=path.join(stage,'dist'),playerOut=path.join(stage,'dist','player');
    await build(studioOptions({outdir:studioOut,release:true}));await build(playerOptions({outdir:playerOut,release:true}));
    for(const rel of selected)copyTracked(tracked,rel,stage);
    for(const [source,destination] of [['tools/release/START-AAAVS.bat','START-AAAVS.bat'],['tools/release/README.txt','README.txt']]){
      mkdirSync(path.dirname(path.join(stage,destination)),{recursive:true});writeFileSync(path.join(stage,destination),readFileSync(path.join(root,source)),{flag:'wx'});
    }
    const mini={name:'aaavs',version,private:true,type:'module',license:'MIT',engines:{node:'>=20.3'}};
    writeFileSync(path.join(stage,'package.json'),`${JSON.stringify(mini,null,2)}\n`,{flag:'wx'});
    writeFileSync(path.join(stage,'VERSION.json'),`${JSON.stringify({version,commit,builtAt:new Date().toISOString(),node:process.version},null,2)}\n`,{flag:'wx'});
    mkdirSync(path.join(stage,'mp3'),{recursive:true});writeFileSync(path.join(stage,'mp3','PUT MUSIC HERE.txt'),'Put local audio files here, or add music folders in the Player.\n',{flag:'wx'});
    await installReleaseCollection(path.join(stage,'avs presets'));
    if(nodeZip)await addNodeRuntime(nodeZip,stage,JSON.parse(readFileSync(path.join(root,'tools/release/node-runtime.json'),'utf8')));
    const stagedFiles=walk(stage).filter(rel=>rel!=='PACKAGE-MANIFEST.json'&&rel!=='SHA256SUMS').sort();
    writeFileSync(path.join(stage,'PACKAGE-MANIFEST.json'),`${JSON.stringify({format:'aaavs-package-manifest',version:1,release:version,files:stagedFiles},null,2)}\n`,{flag:'wx'});
    createHashes(stage,stagedFiles);
    execFileSync(process.execPath,[path.join(root,'tools/check-release-package.mjs'),stage],{cwd:root,stdio:'inherit'});
    const stageFiles=walk(stage),sourceHashes=new Map(stageFiles.map(rel=>[rel,digest(readFileSync(path.join(stage,...rel.split('/'))))]));
    mkdirSync(releaseRoot,{recursive:true});const temporaryZip=`${zip}.${process.pid}.partial.zip`;
    checkNoExisting([temporaryZip]);
    runPowerShell(`$ErrorActionPreference='Stop';Compress-Archive -Path ${quotePS(path.join(stage,'*'))} -DestinationPath ${quotePS(temporaryZip)} -CompressionLevel Optimal`);
    runPowerShell(`$ErrorActionPreference='Stop';Expand-Archive -LiteralPath ${quotePS(temporaryZip)} -DestinationPath ${quotePS(extracted)} -Force`);
    const extractedFiles=walk(extracted);if(JSON.stringify([...extractedFiles].sort())!==JSON.stringify([...stageFiles].sort()))throw new Error('ZIP extracted file set differs from the verified stage');
    for(const rel of stageFiles)if(sourceHashes.get(rel)!==digest(readFileSync(path.join(extracted,...rel.split('/')))))throw new Error(`ZIP extraction hash mismatch: ${rel}`);
    const zipHash=digest(readFileSync(temporaryZip));renameSync(temporaryZip,zip);
    writeFileSync(shaFile,`${zipHash}  ${path.basename(zip)}\n`,{flag:'wx'});
    writeFileSync(receipt,`${JSON.stringify({version,commit,sha256:zipHash,extracted:path.relative(root,extracted).replaceAll('\\','/'),builtAt:new Date().toISOString()},null,2)}\n`,{flag:'wx'});
    return {stage,zip,sha256:shaFile,extracted,receipt,zipHash,files:stageFiles.length};
  }catch(error){throw error;}
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(fileURLToPath(import.meta.url))){
  try{const args=process.argv.slice(2),options={};for(let i=0;i<args.length;i++){if(args[i]==='--version')options.version=args[++i];else if(args[i]==='--node-zip')options.nodeZip=args[++i];else throw Error('Unknown build-release option');}const result=await buildRelease(options);for(const key of ['stage','zip','sha256','extracted','receipt'])console.log(`${key}: ${result[key]}`);console.log(`zipHash: ${result.zipHash}`);console.log(`files: ${result.files}`);}
  catch(error){console.error(error.stack??error.message);process.exitCode=1;}
}
