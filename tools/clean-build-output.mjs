import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep, dirname } from 'node:path';

/** Validate a descendant before creating, reading evidence, or cleaning it. */
export function assertBuildOutputPath(root, target) {
  root = resolve(root); target = resolve(root, target);
  const inside = relative(root, target);
  if (!inside || inside.startsWith('..' + sep) || inside === '..' || isAbsolute(inside)) throw Error('Refusing cleanup outside workspace or at its root');
  for (let path = target; ; path = dirname(path)) {
    let entry; try { entry = lstatSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (entry?.isSymbolicLink()) throw Error(`Refusing cleanup through link: ${path}`);
    if (path === root) break;
  }
  return target;
}

/** Remove only a verified descendant with no junction/symlink ancestors or contents. */
export function cleanBuildOutput(root, target) {
  target = assertBuildOutputPath(root, target);
  if (!existsSync(target)) return;
  function inspect(path) {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) throw Error(`Refusing cleanup of linked content: ${path}`);
    if (info.isDirectory()) for (const entry of readdirSync(path)) inspect(resolve(path, entry));
  }
  inspect(target);
  rmSync(target, { recursive: true, force: true });
}
