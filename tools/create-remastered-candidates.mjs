import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { skippedComponents } from './remastered-skipped.mjs';
const root=resolve(import.meta.dirname,'..');
const bundled=await build({stdin:{contents:"export { createRemasteredPreset } from './src/avs/remastered-preset.ts'; export { parseAvsPreset } from './src/avs/preset.ts'; export { assessRemasteredPreset } from './src/avs/remastered-runtime.ts';",resolveDir:root},bundle:true,format:'esm',platform:'node',write:false});
const {createRemasteredPreset,parseAvsPreset,assessRemasteredPreset}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const args=process.argv.slice(2),requested=[];
let exactDynamicMovementPaths,gridDynamicMovementPaths,exactMovementPaths;
let baseline=join(root,'.local/remastered/gpu-baseline'),output=join(root,'.local/remastered/candidates');
for(let i=0;i<args.length;i++){
  if(args[i]==='--baseline'&&args[i+1])baseline=resolve(args[++i]);
  else if(args[i]==='--out'&&args[i+1])output=resolve(args[++i]);
  else if(args[i]==='--exact-dm'&&args[i+1])exactDynamicMovementPaths=args[++i].split(',');
  else if(args[i]==='--grid-dm'&&args[i+1])gridDynamicMovementPaths=args[++i].split(',');
  else if(args[i]==='--exact-mv'&&args[i+1])exactMovementPaths=args[++i].split(',');
  else if(/^[0-9a-f]{8,64}$/.test(args[i]))requested.push(args[i]);
  else throw Error('Unknown candidate option '+args[i]);
}
const selection=JSON.parse(readFileSync(join(baseline,'selection.json'),'utf8'));
if(!requested.length)throw Error('Supply source hash prefixes; candidates are never generated in bulk by default.');
const chosen=requested.map(prefix=>{const found=selection.filter(p=>p.sha256.startsWith(prefix));if(found.length!==1)throw Error('Ambiguous or unknown source '+prefix);return found[0];});
mkdirSync(output,{recursive:true});
const candidates=[];
for(const source of chosen){
  if(![3,4,5].includes(source.rating))throw Error('Source must be rated 3, 4 or 5 in the frozen baseline');
  const original=readFileSync(join(baseline,'presets',source.sha256+'.avs'));
  const bytes=createRemasteredPreset(original,source.sha256,{exactDynamicMovementPaths,gridDynamicMovementPaths,exactMovementPaths});
  const sha256=createHash('sha256').update(bytes).digest('hex');
  // Components the classic engine has no handler for: the original plays without them, and so does the remaster.
  // The list travels with the candidate into the catalogue record, so the skip stays visible.
  const skipped=skippedComponents(assessRemasteredPreset(parseAvsPreset(bytes),{exactDynamicMovementPaths,gridDynamicMovementPaths,exactMovementPaths}));
  const target=join(output,sha256+'.avs');writeFileSync(target,bytes);
  candidates.push({...source,source:target,sha256,bytes:bytes.length,display_name:'REMASTERED / '+source.display_name+' ('+source.sha256.slice(0,8)+')',
    remastered:{sourceSha256:source.sha256,sourceRating:source.rating,sourceModifiedUtc:new Date(source.mtimeMs).toISOString(),profile:'resident-v1',...(exactDynamicMovementPaths?{exactDynamicMovementPaths}:{}),...(gridDynamicMovementPaths?{gridDynamicMovementPaths}:{}),...(exactMovementPaths?{exactMovementPaths}:{}),...(skipped.length?{skippedComponents:skipped}:{})}});
}
writeFileSync(join(output,'selection.json'),JSON.stringify(candidates,null,2)+'\n');
console.log(JSON.stringify(candidates.map(p=>({name:p.display_name,path:p.source,source:p.remastered.sourceSha256})),null,2));
