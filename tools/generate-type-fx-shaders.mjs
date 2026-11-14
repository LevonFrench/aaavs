// Derive the AAAVS FSPass bundle from the owner-authored Pulse port beside it.
import {readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const dir=fileURLToPath(new URL('../src/type-fx/pulse/',import.meta.url));
// Normalize checkout line endings so generated shader strings are portable.
const readGlsl=path=>readFileSync(path,'utf8').replace(/\r\n/g,'\n');
let prelude=readGlsl(dir+'prelude.glsl').replace(/^\s*(precision .*?;|in\s+vec2\s+vUv\s*;|out\s+vec4\s+fragColor\s*;)\s*$/gm,'').replace(/^\s*#define (PI|TAU) .*$/gm,'');
const shaders={};
for(const file of readdirSync(dir).filter(f=>f.endsWith('.frag')).sort()){
 const body=readGlsl(dir+file).replace(/^\s*#define (PI|TAU) .*$/gm,'');let text=prelude+'\n'+body;
 const names=new Set([...text.matchAll(/\b(?:float|vec[234]|int|bool|mat[234]|void)\s+(\w+)\s*\(/g)].map(m=>m[1]));
 for(const name of names)text=text.replace(new RegExp('\\b'+name+'\\b','g'),'pulse_'+name);
 shaders[file.slice(0,-5)]=text+'\nvoid main(){fragColor=pulse_fx(vUv);}\n';
}
const path=dir+'shaders.json',next=JSON.stringify(shaders,null,2)+'\n';
if(process.argv.includes('--check')){if(readFileSync(path,'utf8').replace(/\r\n/g,'\n')!==next)throw Error('Regenerate Type FX shaders with node tools/generate-type-fx-shaders.mjs');console.log('Type FX shader bundle: '+Object.keys(shaders).length+' passes up to date');}
else{writeFileSync(path,next);console.log('Generated '+path);}
