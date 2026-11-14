import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Explicit overrides are authoritative, including missing paths used by public-mode checks.
 * Git common-dir discovery is read-only. Generators must pass write:true. */
export function nativeSrc({ root = repoRoot, write = false, env = process.env, commonDir } = {}) {
  if (typeof env.AAAVS_NATIVE_SRC === 'string' && env.AAAVS_NATIVE_SRC.trim()) return resolve(root, env.AAAVS_NATIVE_SRC);
  const sibling = resolve(root, '../aaavsmpc/src/mpc-hc');
  if (write || existsSync(sibling)) return sibling;
  if (commonDir === undefined) {
    try { commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); }
    catch { return sibling; }
  }
  if (!commonDir) return sibling;
  const shared = resolve(dirname(resolve(root, commonDir)), '../aaavsmpc/src/mpc-hc');
  return existsSync(shared) ? shared : sibling;
}
