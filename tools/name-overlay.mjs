// Read-only loader for the owner's private name overlay. This file is outside
// the package output list and never writes to the preset collection.
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

export const NAME_OVERLAY_FORMAT = 'aaavs-name-overlay';
export const NAME_OVERLAY_MAX_BYTES = 64 * 1024;
const KEY = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const TITLE_FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff<>]/;
const FOLDER_KEYS = new Set(['nerv']);
const TRANSITION_KEYS = new Set(['18', '19']);

function plain(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validMap(value, allowedKeys = null) {
  if (!plain(value)) return false;
  const keys = Object.keys(value);
  if (keys.length > 256) return false;
  return keys.every(key => KEY.test(key) && (!allowedKeys || allowedKeys.has(key))
    && typeof value[key] === 'string' && value[key].length > 0 && value[key].length <= 64
    && value[key].trim() === value[key] && !TITLE_FORBIDDEN.test(value[key]));
}

/** Strict parser: every unknown field or malformed item invalidates the file. */
export function parseNameOverlay(value) {
  try {
    if (!plain(value) || value.format !== NAME_OVERLAY_FORMAT || value.version !== 1) return null;
    const allowedRoot = new Set(['format', 'version', 'folders', 'titles', 'transitions']);
    if (Object.keys(value).some(key => !allowedRoot.has(key))) return null;
    if (!plain(value.folders) || Object.keys(value.folders).some(key => !FOLDER_KEYS.has(key)) || !validMap(value.folders, FOLDER_KEYS)) return null;
    if (!plain(value.titles) || Object.keys(value.titles).some(key => !/^nerv\.[a-z0-9][a-z0-9._-]{0,63}$/.test(key)) || !validMap(value.titles)) return null;
    if (!plain(value.transitions) || !validMap(value.transitions, TRANSITION_KEYS)) return null;
    return Object.freeze({
      format: NAME_OVERLAY_FORMAT,
      version: 1,
      folders: Object.freeze({ ...value.folders }),
      titles: Object.freeze({ ...value.titles }),
      transitions: Object.freeze({ ...value.transitions }),
    });
  } catch {
    return null;
  }
}

/** Read an explicitly configured regular file without following links; failure is a neutral-name fallback. */
export async function readNameOverlay(file) {
  if (typeof file !== 'string' || !file.trim()) return null;
  const full = resolve(file);
  let handle;
  try {
    const before = await lstat(full);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > NAME_OVERLAY_MAX_BYTES) return null;
    const real = await realpath(full);
    if (process.platform === 'win32' ? real.toLowerCase() !== full.toLowerCase() : real !== full) return null;
    handle = await open(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const after = await handle.stat();
    if (!after.isFile() || after.nlink !== 1 || after.size > NAME_OVERLAY_MAX_BYTES
        || after.dev !== before.dev || after.ino !== before.ino) return null;
    const bytes = Buffer.alloc(after.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    return parseNameOverlay(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export function createNameOverlayReader(file = process.env.AAAVS_NAME_OVERLAY) {
  return Object.freeze({ configured: typeof file === 'string' && file.trim().length > 0, load: () => readNameOverlay(file) });
}
