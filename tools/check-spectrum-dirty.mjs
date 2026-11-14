import assert from 'node:assert/strict';import {build} from 'esbuild';
const b=await build({stdin:{contents:`export {createSpectrumTextures,refreshSpectrumTextures} from './src/show/spectrum.ts';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,format:'esm',write:false});
const {createSpectrumTextures,refreshSpectrumTextures}=await import(`data:text/javascript;base64,${Buffer.from(b.outputFiles[0].text).toString('base64')}`);
const a={specFrames:320,MEL:64,spec:new Uint8Array(320*76),wave:new Float32Array(81920),fps:100,waveRate:12000,origin:0};
const s=createSpectrumTextures(a);refreshSpectrumTextures(s,a,{f0:1,f1:1,w0:1,w1:1}); // first full upload
refreshSpectrumTextures(s,a,{f0:31,f1:32,w0:4095,w1:4096});
assert.deepEqual(s.mel.updateRanges,[{start:0,count:2048},{start:2048,count:2048}]);assert.deepEqual(s.chroma.updateRanges,[{start:0,count:384},{start:384,count:384}]);
assert.deepEqual(s.wave.updateRanges,[{start:0,count:8192},{start:8192,count:8192}]);
for(const t of [s.mel,s.chroma,s.wave]){const components=t===s.wave?2:1;assert(t.updateRanges.every(r=>r.count===t.image.width*components));t.clearUpdateRanges();}
const versions=[s.mel.version,s.chroma.version,s.wave.version];refreshSpectrumTextures(s,a,{f0:4,f1:3,w0:4,w1:3});assert.deepEqual([s.mel.version,s.chroma.version,s.wave.version],versions);
let disposed=0;const identities=[s.mel,s.chroma,s.wave];for(const tex of identities)tex.addEventListener('dispose',()=>disposed++);
const grown={...a,specFrames:640,spec:new Uint8Array(640*76),wave:new Float32Array(163840)};
refreshSpectrumTextures(s,grown,{f0:320,f1:321,w0:40960,w1:40961});
assert.equal(disposed,3,'growth invalidates the old GPU allocation');assert.deepEqual([s.mel,s.chroma,s.wave],identities,'uniform texture identities survive');assert.equal(s.mel.image.height,20);assert.equal(s.wave.image.height,20);
console.log('PASS spectrum dirty rows: boundaries, component strides and empty ranges');
