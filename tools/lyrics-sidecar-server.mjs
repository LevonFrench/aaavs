// Read-only sidecar lyrics for the standalone Player's library server (docs/TRACK-INFO.md).
//
// The Player opens audio through a file picker, so the server never learns where a file lives. Sidecar `.lrc` files are therefore
// served from one flat directory chosen by whoever starts the server (`createLibraryHandler(root, { lyrics })`, or env AAAVS_LYRICS):
// the page names an audio file's basename, the server answers with `<stem>.lrc` from that directory (exact or upper-case extension).
// The name can never carry a directory: separators, drive letters, control characters, dot names and device names are refused;
// links, non-regular files and anything over 512 KiB are refused; reads open with O_NOFOLLOW where the platform has it. Without a
// configured directory every request is refused. Lyrics are private: nothing is logged or cached.
import { constants } from 'node:fs';
import { lstat, open, realpath, mkdir, link, unlink, readFile, copyFile, rename } from 'node:fs/promises';
import { dirname, join, resolve, parse, relative, sep } from 'node:path';

export const LYRICS_SIDECAR_LIMITS = Object.freeze({ bytes: 512 * 1024, name: 255 });
const DEVICE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)$/i;

const refuse = message => Object.assign(Error(message), { sidecar: true });
const missing = () => Object.assign(Error('Lyrics file not found'), { sidecar: true, missing: true });
const isMissing = error => error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');

/** The sidecar file name for an audio basename (`Song.flac` -> `Song.lrc`), or null when the name is not a plain file name. */
export function sidecarName(name) {
  if (typeof name !== 'string' || name.length < 1 || name.length > LYRICS_SIDECAR_LIMITS.name) return null;
  if (/[\\/:*?"<>|]/.test(name) || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(name) || name.startsWith('.') || name.endsWith('.') || name.endsWith(' ')) return null;
  const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name;
  if (!stem.trim() || DEVICE.test(stem.split('.')[0].trim())) return null;
  return `${stem}.lrc`;
}

/** `directory`: the configured lyrics directory, or undefined/empty when unconfigured (every call then refuses). */
const samePath = (a, b) => a === b || (process.platform !== 'linux' && dirname(a) === dirname(b) && a.toLowerCase() === b.toLowerCase());

export function createLyricsReader(directory) {
  const configured = typeof directory === 'string' && directory.length > 0 ? resolve(directory) : null;
  async function root() {
    if (!configured) throw refuse('Sidecar lyrics are not configured on this server (set AAAVS_LYRICS to a directory)');
    try { const real = await realpath(configured); if (!(await lstat(real)).isDirectory()) throw refuse('The lyrics directory is not a directory'); return real; }
    catch (error) { if (isMissing(error)) throw missing(); throw error; }
  }
  async function readOne(base, file) {
    const full = join(base, file);
    let info;
    try { info = await lstat(full); } catch (error) { if (isMissing(error)) return null; throw error; }
    if (info.isSymbolicLink() || !info.isFile()) throw refuse('Lyrics files must be regular files');
    if (info.size > LYRICS_SIDECAR_LIMITS.bytes) throw refuse('Lyrics file exceeds its size limit');
    // Windows and macOS match names case-insensitively, so realpath may return the file's own casing ('Old.LRC' for 'Old.lrc').
    if (!samePath(await realpath(full), full)) throw refuse('Lyrics path escaped the lyrics directory');
    let handle;
    try { handle = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)); } catch (error) { if (isMissing(error)) return null; if (error.code === 'ELOOP') throw refuse('Linked lyrics files are not served'); throw error; }
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > LYRICS_SIDECAR_LIMITS.bytes) throw refuse('Lyrics file exceeds its size limit');
      const buffer = Buffer.alloc(stat.size);
      const { bytesRead } = await handle.read(buffer, 0, stat.size, 0);
      const bytes = buffer.subarray(0, bytesRead);
      // UTF-8 (BOM or not), else Windows-1252-ish Latin-1, which old LRC files use
      try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('latin1').decode(bytes); }
    } finally { await handle.close(); }
  }
  return {
    get configured() { return configured !== null; },
    /** `{type: 'lyrics', name, text}` for an audio basename; a missing file throws an error with `missing: true`. */
    async read(name) {
      const file = sidecarName(name);
      if (!file) throw refuse('Invalid audio file name');
      const base = await root();
      for (const candidate of [file, file.replace(/\.lrc$/, '.LRC')]) {
        const text = await readOne(base, candidate);
        if (text !== null) return { type: 'lyrics', name: candidate, text };
      }
      throw missing();
    },
  };
}

// Opt-in write service. Exclusive publication preserves an owner's existing sidecar.
// Every path component is checked: lyrics directories cannot redirect writes through links.
import { createLrclibClient } from './lrclib-client.mjs';
import { randomUUID, createHash } from 'node:crypto';
async function lyricPathSafe(path,missing=false){
  const absolute=resolve(path),anchor=parse(absolute).root;let at=anchor;
  for(const part of relative(anchor,absolute).split(sep).filter(Boolean)){
    at=join(at,part);let info;try{info=await lstat(at);}catch(e){if(missing&&e.code==='ENOENT')return;throw e;}
    if(info.isSymbolicLink()||info.isFile()&&info.nlink!==1)throw Error('Linked lyrics paths are refused');
  }
}
export function createLyricsService(directory,{client=createLrclibClient(),now=Date.now,markerTtl=86400000}={}){
  const base=resolve(directory),reader=createLyricsReader(base);let queue=Promise.resolve();
  async function run({name,online,fields={}},signal){
    const file=sidecarName(name);if(!file)throw Error('Invalid lyrics basename');
    await lyricPathSafe(base,true);
    try{return await reader.read(name);}catch(e){if(!e.missing)throw e;}
    const marker=join(base,file.replace(/\.lrc$/,'.nolyrics'));
    const key=createHash('sha256').update(JSON.stringify([String(fields.title??'').trim().toLowerCase(),String(fields.artist??'').trim().toLowerCase()])).digest('hex');
    try{await lyricPathSafe(marker);const info=await lstat(marker);if(!info.isFile()||info.size>4096)throw Error('Invalid lyrics marker');let value;try{value=JSON.parse(await readFile(marker,'utf8'));}catch{value=null;}
      if(value?.key===key&&value.expires>now())return {type:'lyrics-missing',cached:true};await unlink(marker);
    }catch(e){if(e.code!=='ENOENT')throw e;}
    if(online!==true)return {type:'lyrics-missing',cached:false};
    signal?.throwIfAborted();const text=await client.lookup(fields,signal);signal?.throwIfAborted();
    await lyricPathSafe(base,true);await mkdir(base,{recursive:true,mode:0o700});await lyricPathSafe(base);
    const target=text===null?marker:join(base,file),temporary=join(base,`.lyrics-${randomUUID()}.writing`);
    const handle=await open(temporary,'wx',0o600);
    try{await handle.writeFile(text??JSON.stringify({key,expires:now()+markerTtl}),'utf8');await handle.sync();await handle.close();await lyricPathSafe(base);signal?.throwIfAborted();
      try{await link(temporary,target);}catch(e){
        if(e.code==='EEXIST'){}else if(['EPERM','EOPNOTSUPP','ENOSYS','EXDEV'].includes(e.code)){
          const copy=temporary+'.copy';let reserved=false;
          try{await copyFile(temporary,copy,constants.COPYFILE_EXCL);const reservation=await open(target,'wx',0o600);reserved=true;await reservation.close();await rename(copy,target);reserved=false;}
          catch(error){if(reserved)await unlink(target).catch(()=>{});if(error.code!=='EEXIST')throw error;}
          finally{await unlink(copy).catch(()=>{});}
        }else throw e;
      }
    }finally{await handle.close().catch(()=>{});await unlink(temporary).catch(()=>{});}
    return text===null?{type:'lyrics-missing',cached:true}:reader.read(name);
  }
  return {directory:base,lookup(fields,signal){return client.lookup(fields,signal);},read(request,signal){const task=queue.then(()=>run(request,signal));queue=task.catch(()=>{});return task;}};
}
