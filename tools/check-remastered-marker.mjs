import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
const root=resolve(import.meta.dirname,'..');
const bundle=await build({stdin:{contents:"export {createRemasteredPreset,remasteredMetadata} from './src/avs/remastered-preset.ts';export {parseAvsPreset} from './src/avs/preset.ts';",resolveDir:root},bundle:true,platform:'node',format:'esm',write:false});
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const header=Buffer.from('Nullsoft AVS Preset 0.2\x1a\0');
const original=Buffer.alloc(header.length+12);header.copy(original);
original.writeInt32LE(43,header.length);original.writeUInt32LE(4,header.length+4);
const hash=createHash('sha256').update(original).digest('hex');
const plain=api.createRemasteredPreset(original,hash);
assert.deepEqual(api.remasteredMetadata(api.parseAvsPreset(plain)),{profile:'resident-v1',sourceSha256:hash});
const precise=api.createRemasteredPreset(original,hash,{exactDynamicMovementPaths:['1']});
assert.ok(Buffer.from(precise.subarray(0,original.length)).equals(original),'precision marker preserves every historical byte');
assert.deepEqual(api.remasteredMetadata(api.parseAvsPreset(precise)),{profile:'resident-v1',sourceSha256:hash,exactDynamicMovementPaths:['1']});
for(const paths of [[],['2'],['1','1'],['0'],['1.0'],['1\nexact-dm=2']]) assert.throws(()=>api.createRemasteredPreset(original,hash,{exactDynamicMovementPaths:paths}),/paths/);
const invalid=Buffer.from(precise);const at=invalid.indexOf('exact-dm=1');assert.ok(at>=0);invalid[at+'exact-dm='.length]=50;
assert.equal(api.remasteredMetadata(api.parseAvsPreset(invalid)),null,'unknown precision path fails closed');
assert.throws(()=>api.createRemasteredPreset(precise,hash),/already/);
// Grid lane: same path rules, its own marker line, never the same leaf in two lanes.
const grid=api.createRemasteredPreset(original,hash,{gridDynamicMovementPaths:['1']});
assert.ok(Buffer.from(grid.subarray(0,original.length)).equals(original),'grid marker preserves every historical byte');
assert.deepEqual(api.remasteredMetadata(api.parseAvsPreset(grid)),{profile:'resident-v1',sourceSha256:hash,gridDynamicMovementPaths:['1']});
for(const paths of [[],['2'],['1','1'],['0'],['1\ngrid-dm=2']]) assert.throws(()=>api.createRemasteredPreset(original,hash,{gridDynamicMovementPaths:paths}),/paths/);
assert.throws(()=>api.createRemasteredPreset(original,hash,{exactDynamicMovementPaths:['1'],gridDynamicMovementPaths:['1']}),/paths/,'one leaf cannot be in two lanes');
// Two leaves, one per lane: canonical order is exact-dm then grid-dm; any other spelling fails closed.
const two=Buffer.alloc(header.length+24);header.copy(two);
for(const at of [header.length,header.length+12]){two.writeInt32LE(43,at);two.writeUInt32LE(4,at+4);}
const twoHash=createHash('sha256').update(two).digest('hex');
const both=api.createRemasteredPreset(two,twoHash,{exactDynamicMovementPaths:['1'],gridDynamicMovementPaths:['2']});
assert.deepEqual(api.remasteredMetadata(api.parseAvsPreset(both)),{profile:'resident-v1',sourceSha256:twoHash,exactDynamicMovementPaths:['1'],gridDynamicMovementPaths:['2']});
const marker=(source,text)=>{const t=Buffer.from(text+'\0','latin1');const out=Buffer.alloc(source.length+12+t.length);source.copy(out);out.writeInt32LE(21,source.length);out.writeUInt32LE(4+t.length,source.length+4);out.writeUInt32LE(t.length,source.length+8);t.copy(out,source.length+12);return out;};
const prefix='AAAVS REMASTERED resident-v1\nsource-sha256='+twoHash;
assert.ok(marker(two,prefix+'\nexact-dm=1\ngrid-dm=2').equals(Buffer.from(both)),'canonical marker bytes');
for(const [lines,label] of [['\ngrid-dm=2\nexact-dm=1','non-canonical lane order'],['\ngrid-dm=1\ngrid-dm=2','repeated lane line'],['\nexact-dm=1\nglid-dm=2','unknown lane line'],['\nexact-dm=1\ngrid-dm=1','one leaf in two lanes'],['\ngrid-dm=3','unknown grid path'],['\n','empty lane line']])
  assert.equal(api.remasteredMetadata(api.parseAvsPreset(marker(two,prefix+lines))),null,label+' fails closed');
// Exact Movement lane: third line, names Movement leaves (15) only.
const three=Buffer.alloc(header.length+36);header.copy(three);
for(const [index,id] of [43,43,15].entries()){three.writeInt32LE(id,header.length+index*12);three.writeUInt32LE(4,header.length+index*12+4);}
const threeHash=createHash('sha256').update(three).digest('hex');
const all=api.createRemasteredPreset(three,threeHash,{exactDynamicMovementPaths:['1'],gridDynamicMovementPaths:['2'],exactMovementPaths:['3']});
assert.ok(Buffer.from(all.subarray(0,three.length)).equals(three),'movement marker preserves every historical byte');
assert.deepEqual(api.remasteredMetadata(api.parseAvsPreset(all)),{profile:'resident-v1',sourceSha256:threeHash,exactDynamicMovementPaths:['1'],gridDynamicMovementPaths:['2'],exactMovementPaths:['3']});
assert.deepEqual(api.remasteredMetadata(api.parseAvsPreset(api.createRemasteredPreset(three,threeHash,{exactMovementPaths:['3']}))),{profile:'resident-v1',sourceSha256:threeHash,exactMovementPaths:['3']});
for(const paths of [[],['1'],['4'],['3','3']]) assert.throws(()=>api.createRemasteredPreset(three,threeHash,{exactMovementPaths:paths}),/paths/,'exact-mv names Movement leaves only');
assert.throws(()=>api.createRemasteredPreset(three,threeHash,{gridDynamicMovementPaths:['3']}),/paths/,'grid-dm cannot name a Movement leaf');
const prefix3='AAAVS REMASTERED resident-v1\nsource-sha256='+threeHash;
for(const [lines,label] of [['\nexact-mv=3\ngrid-dm=2','lane order'],['\nexact-mv=1','Dynamic Movement leaf in the Movement lane'],['\nexact-mv=3\nexact-mv=3','repeated Movement lane']])
  assert.equal(api.remasteredMetadata(api.parseAvsPreset(marker(three,prefix3+lines))),null,label+' fails closed');
console.log('REMASTERED marker: 39 provenance/precision/lane/malformed-path checks PASS');
