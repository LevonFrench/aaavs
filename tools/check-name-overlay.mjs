import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, linkSync, symlinkSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NAME_OVERLAY_FORMAT, NAME_OVERLAY_MAX_BYTES, createNameOverlayReader, parseNameOverlay, readNameOverlay } from './name-overlay.mjs';
const valid={format:NAME_OVERLAY_FORMAT,version:1,folders:{nerv:'NERV HQ'},titles:{'nerv.magi':'Magi'},transitions:{'18':'MAGI Hex','19':'AT Field Iris'}};
assert.equal(parseNameOverlay(valid).titles['nerv.magi'],'Magi');
assert.ok(Object.isFrozen(parseNameOverlay(valid)) && Object.isFrozen(parseNameOverlay(valid).titles));
for(const bad of [null,[],{...valid,version:2},{...valid,unknown:true},{...valid,folders:{other:'x'}},{...valid,titles:{'hud.magi':'Magi'}},{...valid,titles:{'nerv.magi':' x'}},{...valid,titles:{'nerv.magi':'x'.repeat(65)}},{...valid,titles:{'nerv.magi':'bad‮value'}},{...valid,transitions:{17:'bad'}},{...valid,lexicon:{'not valid':'x'}}]) assert.equal(parseNameOverlay(bad),null,'reject malformed overlay');
const root=mkdtempSync(join(tmpdir(),'aaavs-name-overlay-'));
try{
  const file=join(root,'titles.json');writeFileSync(file,JSON.stringify(valid));
  assert.deepEqual(await readNameOverlay(file),parseNameOverlay(valid));
  assert.equal(await readNameOverlay(''),null);assert.equal(await createNameOverlayReader('').load(),null);
  const hard=join(root,'hardlink.json');linkSync(file,hard);assert.equal(await readNameOverlay(file),null,'hard-linked files are rejected');
  rmSync(hard);
  const symbolic=join(root,'symlink.json');
  try{symlinkSync(file,symbolic,'file');assert.equal(await readNameOverlay(symbolic),null,'symlinks are rejected');}
  catch(error){if(!['EPERM','EACCES','ENOTSUP'].includes(error.code))throw error;}
  const large=join(root,'large.json');writeFileSync(large,' '.repeat(NAME_OVERLAY_MAX_BYTES+1));assert.equal(await readNameOverlay(large),null,'oversized file rejected');
  const invalid=join(root,'invalid.json');writeFileSync(invalid,Buffer.from([0xff,0xfe,0xfd]));assert.equal(await readNameOverlay(invalid),null,'invalid UTF-8 rejected');
  const folder=join(root,'folder');mkdirSync(folder);assert.equal(await readNameOverlay(folder),null,'directory rejected');
  assert.ok(existsSync(file));
  console.log('name overlay: strict schema, frozen result, bounded UTF-8 file, no-link handling, missing path fallback PASS');
}finally{rmSync(root,{recursive:true,force:true});}
