// Static REMASTERED eligibility of every frozen original. Writes
// .local/remastered/coverage.json; tools/write-remastered-coverage.mjs turns it
// into the COVERAGE.md table. Eligibility is not a visual or frame-rate pass.
import { build } from 'esbuild';
import { readFileSync,writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { skippedComponents, describeSkipped } from './remastered-skipped.mjs';
const root=resolve(import.meta.dirname,'..');
const bundle=await build({stdin:{contents:"export { assessRemasteredPreset } from './src/avs/remastered-runtime.ts'; export { parseAvsPreset } from './src/avs/preset.ts'; export { decodeAvsDynamicMovement } from './src/avs/effects/dynamic-movement.ts'; export { assessExactDynamicMovementMap } from './src/avs/effects/dynamic-movement-gpu.ts'; export { assessGridDynamicMovement } from './src/avs/effects/dynamic-movement-grid-gpu.ts'; export { decodeAvsMovement, assessExactAvsMovementTable } from './src/avs/effects/movement.ts';",resolveDir:root},bundle:true,platform:'node',format:'esm',write:false});
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
// A leaf the default f32 route refuses can still be drawn by a lane the marker
// selects. Propose, for each refused leaf: the grid lane for a Dynamic
// Movement where its gate accepts it, otherwise the exact-map lane; the exact
// table for a custom Movement. Then report what is still blocked. The
// proposal is static: which lane a candidate ships with (and whether leaves
// the f32 route accepts are also moved to an exact lane) is decided by its
// comparison and frame-rate runs.
function assess(preset){
  const plain=api.assessRemasteredPreset(preset);
  if(plain.eligible)return plain;
  const leaves=new Map();
  const walk=components=>{for(const c of components){if((c.effectId===43||c.effectId===15)&&!c.apeId&&!c.list)leaves.set(c.path,c);walk(c.children);}};
  walk(preset.components);
  const grid=[],exact=[],movement=[];
  for(const reason of plain.reasons){
    const path=reason.slice(0,reason.indexOf(':')),leaf=leaves.get(path);
    if(!leaf||grid.includes(path)||exact.includes(path)||movement.includes(path))continue;
    if(leaf.effectId===15){if(api.assessExactAvsMovementTable(api.decodeAvsMovement(leaf.payload)).eligible)movement.push(path);continue;}
    const config=api.decodeAvsDynamicMovement(leaf.payload);
    if(api.assessGridDynamicMovement(config).eligible)grid.push(path);
    else if(api.assessExactDynamicMovementMap(config).eligible)exact.push(path);
  }
  if(!grid.length&&!exact.length&&!movement.length)return plain;
  const lanes={...(exact.length?{exactDynamicMovementPaths:exact}:{}),...(grid.length?{gridDynamicMovementPaths:grid}:{}),...(movement.length?{exactMovementPaths:movement}:{})};
  return{...api.assessRemasteredPreset(preset,lanes),lanes};
}
const rows=[];
for(const [rating,folder] of [[3,'.local/remastered'],[4,'.local/remastered-four-star'],[5,'.local/remastered-five-star']]){
  const manifest=JSON.parse(readFileSync(resolve(root,folder,'manifest.json'),'utf8'));
  for(const p of manifest.inventory){
    let assessment;
    if(!p.sourcePath.toLowerCase().endsWith('.avs')) assessment={eligible:false,reasons:['Not an AVS preset; uses a separate renderer.']};
    else try{assessment=assess(api.parseAvsPreset(readFileSync(p.sourcePath)));}
    catch(error){assessment={eligible:false,reasons:['Assessment error: '+error.message]};}
    // `skipped` (the gate's own records) becomes `skippedComponents`: the components neither engine draws, by name.
    const {skipped,...rest}=assessment,named=skippedComponents({skipped});
    rows.push({rating,name:p.name,source:p.sourcePath,sha256:p.sourceSha256,...rest,...(named.length?{skippedComponents:named}:{})});
  }
}
const output=resolve(root,'.local/remastered/coverage.json');
writeFileSync(output,JSON.stringify({created:new Date().toISOString(),note:'Static eligibility only; requires assembled CPU/GPU/visual/performance checks before installation. "lanes" is a proposed lane selection, not an accepted one.',rows},null,2)+'\n');
for(const row of rows)console.log(`${row.rating} ${row.eligible?'ELIGIBLE':'PENDING'} ${row.sha256.slice(0,8)} ${row.name}: ${row.reasons.join('; ')}${row.skippedComponents?' [not drawn in AAAVS: '+describeSkipped(row.skippedComponents)+']':''}`);
