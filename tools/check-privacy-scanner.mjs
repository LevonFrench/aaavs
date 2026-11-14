import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, unlinkSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const scratch=mkdtempSync(join(tmpdir(),'aaavs-privacy-check-'));
const data=join(scratch,'data'), linked=join(scratch,'linked');
mkdirSync(data);writeFileSync(join(data,'plain.txt'),'Public example text.\n');
let checks=0,hasLink=false;
const run=(args,cwd=root)=>spawnSync(process.execPath,[join(root,'tools/check-repo-privacy.mjs'),...args],{cwd,encoding:'utf8',windowsHide:true,env:{...process.env,AAAVS_PRIVACY_OWNER_NAME:'fixture-owner',AAAVS_PRIVACY_OWNER_EMAIL:'owner@example.invalid'}});
const expect=(result,status,pattern)=>{assert.equal(result.status,status,result.stdout+result.stderr);assert.match(result.stdout+result.stderr,pattern);checks+=2;};
try{
  expect(run(['--scan',data]),0,/Privacy scan passed/);
  const title=join(data,'show-titles.json');writeFileSync(title,Buffer.from([0,1,2,3]));
  expect(run(['--scan',data]),1,/private-title-file-name/);unlinkSync(title);
  symlinkSync(data,linked,process.platform==='win32'?'junction':'dir');hasLink=true;
  expect(run(['--scan',linked]),2,/regular directory|Linked privacy scan/);
  expect(run(['--scan',scratch]),2,/Linked privacy scan entry/);
  unlinkSync(linked);hasLink=false;
  // A failed git inventory must not silently broaden into an untracked tree scan.
  mkdirSync(join(scratch,'tools'));writeFileSync(join(scratch,'tools/privacy-allowlist.json'),JSON.stringify({entries:[]}));
  expect(run([],scratch),2,/Cannot enumerate tracked files/);
}finally{
  if(hasLink)unlinkSync(linked);
  assert.ok(!lstatSync(scratch).isSymbolicLink());
  rmSync(scratch,{recursive:true,force:true});
}
console.log(`PASS privacy scanner (${checks} assertions): binary private names, linked roots/entries, failed git inventory, ordinary public text`);
