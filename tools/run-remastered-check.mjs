// Local REMASTERED acceptance checks. GPU tests remain explicit and serialized.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
const root=resolve(import.meta.dirname,'..'),temp=resolve(root,'.tmp/remastered-check-temp');
mkdirSync(temp,{recursive:true});
for(const script of ['run-remastered-primitives-check.mjs','run-remastered-superscope-check.mjs','run-remastered-scope-lines-check.mjs','run-remastered-pyramid-scope-parity.mjs','run-remastered-runtime-check.mjs',
  'run-remastered-worker-check.mjs','run-avs-remastered-color-map-check.mjs','run-avs-remastered-interleave-check.mjs','run-avs-remastered-bump-check.mjs',
  'run-remastered-simple-check.mjs','run-avs-remastered-color-fade-check.mjs',
  'run-remastered-particle-check.mjs',
  'run-remastered-text-check.mjs',
  'run-remastered-clear-check.mjs',
  'run-remastered-mosaic-check.mjs','run-remastered-starfield-check.mjs',
  'check-remastered-marker.mjs',
  'run-avs-buffer-save-gpu-check.mjs','run-avs-mirror-gpu-check.mjs','check-remastered-install.mjs']){
  const result=spawnSync(process.execPath,[resolve(root,'tools',script)],{cwd:root,env:{...process.env,TEMP:temp,TMP:temp},stdio:'inherit'});
  if(result.status!==0){process.exitCode=result.status??1;break;}
}
