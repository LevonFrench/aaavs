import { build } from 'esbuild';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, lstatSync, realpathSync, openSync, closeSync, renameSync, unlinkSync } from 'node:fs';
import { resolve, join, dirname, parse, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha=b=>createHash('sha256').update(b).digest('hex');
function noLinks(path) {
  const absolute=resolve(path);let p=parse(absolute).root;
  for(const part of absolute.slice(p.length).split(sep).filter(Boolean)){
    p=join(p,part);if(!existsSync(p))continue;
    if(lstatSync(p).isSymbolicLink()||realpathSync.native(p).toLowerCase()!==p.toLowerCase())throw Error('Linked target rejected: '+p);
  }
}
function atomic(path,value){
  const temp=path+'.'+randomUUID()+'.writing';noLinks(path);
  try{writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});renameSync(temp,path);}
  finally{if(existsSync(temp))unlinkSync(temp);}
}

/** Merge into the live local catalog under the same install lock as ratings. Never rate a remaster for the owner. */
export async function installRemasteredPresets(collection,selectionPath){
  collection=resolve(collection);selectionPath=resolve(selectionPath);noLinks(collection);
  const root=resolve(import.meta.dirname,'..');
  const b=await build({stdin:{contents:"export {parseAvsPreset,serializeAvsPreset} from './src/avs/preset.ts';export {remasteredMetadata} from './src/avs/remastered-preset.ts';",resolveDir:root},bundle:true,platform:'node',format:'esm',write:false});
  const api=await import('data:text/javascript;base64,'+Buffer.from(b.outputFiles[0].text).toString('base64'));
  const candidates=JSON.parse(readFileSync(selectionPath,'utf8'));
  if(!Array.isArray(candidates)||!candidates.length||candidates.length>100)throw Error('Invalid candidate selection');
  const prepared=candidates.map(p=>{
    const bytes=readFileSync(p.source),ast=api.parseAvsPreset(bytes),marker=api.remasteredMetadata(ast);
    if(!marker||marker.sourceSha256!==p.remastered?.sourceSha256||![3,4,5].includes(p.remastered?.sourceRating)||sha(bytes)!==p.sha256||p.bytes!==bytes.length)throw Error('Invalid candidate '+p.source);
    if(JSON.stringify(marker.exactDynamicMovementPaths??[])!==JSON.stringify(p.remastered?.exactDynamicMovementPaths??[]))throw Error('Precision metadata mismatch '+p.source);
    if(JSON.stringify(marker.gridDynamicMovementPaths??[])!==JSON.stringify(p.remastered?.gridDynamicMovementPaths??[]))throw Error('Grid lane metadata mismatch '+p.source);
    if(JSON.stringify(marker.exactMovementPaths??[])!==JSON.stringify(p.remastered?.exactMovementPaths??[]))throw Error('Movement lane metadata mismatch '+p.source);
    if(!Buffer.from(api.serializeAvsPreset(ast)).equals(bytes))throw Error('Non-lossless candidate '+p.source);
    return{p,bytes};
  });
  const catalogPath=join(collection,'catalog/presets.json'),validationPath=join(collection,'catalog/parser-validation.json');
  noLinks(catalogPath);noLinks(validationPath);
  const lock=join(collection,'catalog/nerv-install.lock');noLinks(lock);
  const handle=openSync(lock,'wx');let ratingHandle;
  try{
    ratingHandle=openSync(join(collection,'catalog/ratings.lock'),'a+');
    const originalCatalog=readFileSync(catalogPath),originalValidation=readFileSync(validationPath);
    const catalog=JSON.parse(originalCatalog),validation=JSON.parse(originalValidation);
    if(!Array.isArray(catalog.presets)||!Array.isArray(validation.results))throw Error('Invalid collection');
    const added=[];
    for(const{p,bytes}of prepared){
      const sources=catalog.presets.filter(s=>s.sha256===p.remastered.sourceSha256);
      if(sources.length!==1)throw Error('Missing or duplicate source identity');
      const existing=catalog.presets.filter(s=>s.sha256===p.sha256);
      if(existing.length>1)throw Error('Duplicate remaster identity');
      const stem=sources[0].display_name.replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').slice(0,100);
      const canonical=existing[0]?.canonical_path??`presets/unique/REMASTERED/${p.sha256.slice(0,16)}--${stem}.avs`;
      if(!canonical.startsWith('presets/unique/')||canonical.includes('..')||/[\\:\0]/.test(canonical))throw Error('Invalid candidate destination');
      const destination=join(collection,canonical);noLinks(destination);mkdirSync(dirname(destination),{recursive:true});
      if(existsSync(destination)){if(sha(readFileSync(destination))!==p.sha256)throw Error('Candidate destination occupied');}
      else writeFileSync(destination,bytes,{flag:'wx'});
      if(!existing.length){
        catalog.presets.push({sha256:p.sha256,bytes:bytes.length,version:2,kind:'avs',canonical_path:canonical,display_name:p.display_name,folder:'REMASTERED',occurrences:sources[0].occurrences??[],remastered:p.remastered});
        added.push(p.sha256);
      }
      if(!validation.results.some(s=>s.sha256===p.sha256))validation.results.push({sha256:p.sha256,canonical_path:canonical,status:'lossless'});
    }
    // Fail closed if a writer ignored our lock; an orphaned candidate can be retried safely.
    if(!readFileSync(catalogPath).equals(originalCatalog)||!readFileSync(validationPath).equals(originalValidation))throw Error('Catalog changed during installation');
    atomic(validationPath,validation);atomic(catalogPath,catalog);
    return{added,available:prepared.length,total:catalog.presets.length};
  }finally{if(ratingHandle!==undefined)closeSync(ratingHandle);closeSync(handle);unlinkSync(lock);}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length!==4)throw Error('Usage: node install-remastered-presets.mjs <absolute collection> <absolute selection.json>');
  console.log(JSON.stringify(await installRemasteredPresets(process.argv[2],process.argv[3]),null,2));
}
