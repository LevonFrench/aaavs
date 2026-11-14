import { parseAvsPreset } from './preset.ts';
import type { AvsPresetAst } from './types.ts';

const PREFIX = 'AAAVS REMASTERED resident-v1\nsource-sha256=';
/** Optional marker lines, in this order. The first two name Dynamic Movement leaves (43), the third Movement leaves (15). */
const LANES = ['exact-dm', 'grid-dm', 'exact-mv'] as const;
const LANE_EFFECT = [43, 43, 15] as const;
export interface AvsRemasteredMetadata {
  readonly profile: 'resident-v1';
  readonly sourceSha256: string;
  /** Exact f64 CPU map, uploaded whole; fast only when the map repeats. */
  readonly exactDynamicMovementPaths?: readonly string[];
  /** Exact f64 CPU grid, interpolated on the GPU with integer rationals. */
  readonly gridDynamicMovementPaths?: readonly string[];
  /** Custom Movement drawn from the classic f64 table, built once per frame size. */
  readonly exactMovementPaths?: readonly string[];
}
export interface AvsRemasteredLaneOptions {
  readonly exactDynamicMovementPaths?: readonly string[];
  readonly gridDynamicMovementPaths?: readonly string[];
  readonly exactMovementPaths?: readonly string[];
}

/** Explicit opt-in stored as a trailing classic Comment; original component paths stay stable. */
export function remasteredMetadata(preset: AvsPresetAst): AvsRemasteredMetadata | null {
  const last = preset.components.at(-1);
  if (!last || last.effectId !== 21 || last.apeId !== null || last.payload.length < 5) return null;
  const view = new DataView(last.payload.buffer, last.payload.byteOffset, last.payload.byteLength);
  if (view.getUint32(0, true) !== last.payload.length - 4 || last.payload.at(-1) !== 0) return null;
  const value = new TextDecoder().decode(last.payload.subarray(4, -1));
  if (!value.startsWith(PREFIX)) return null;
  const [sourceSha256, ...lines] = value.slice(PREFIX.length).split('\n');
  if (!sourceSha256 || !/^[0-9a-f]{64}$/.test(sourceSha256)) return null;
  // Lane lines appear at most once each and only in the canonical order, so
  // one selection has exactly one byte encoding.
  const selected: (readonly string[] | undefined)[] = [undefined, undefined, undefined];
  let next = 0;
  for (const line of lines) {
    const lane = LANES.findIndex((name, index) => index >= next && line.startsWith(name + '='));
    if (lane < 0) return null;
    selected[lane] = line.slice(LANES[lane]!.length + 1).split(',');
    next = lane + 1;
  }
  const [exact, grid, movement] = selected;
  if (!validSelection(preset, exact, grid, movement)) return null;
  return { profile: 'resident-v1', sourceSha256,
    ...(exact ? { exactDynamicMovementPaths: exact } : {}), ...(grid ? { gridDynamicMovementPaths: grid } : {}),
    ...(movement ? { exactMovementPaths: movement } : {}) };
}

/** Append only; never reserialize or alter the historical AVS payload. */
export function createRemasteredPreset(source: Uint8Array, sourceSha256: string, options: AvsRemasteredLaneOptions = {}): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(sourceSha256)) throw new TypeError('Invalid source SHA-256');
  const ast = parseAvsPreset(source);
  if (remasteredMetadata(ast)) throw new Error('Preset is already REMASTERED');
  const exact = options.exactDynamicMovementPaths, grid = options.gridDynamicMovementPaths, movement = options.exactMovementPaths;
  if (!validSelection(ast, exact, grid, movement)) throw new TypeError('Lane paths must name distinct existing leaves of the lane\'s effect, each in one lane');
  // A short ignored tail would become a renderer header after appending. Reject it.
  const last = ast.components.at(-1);
  const end = last ? last.fileOffset + (last.apeId === null ? 8 : 40) + last.payload.length : 25;
  if (end !== source.length) throw new Error('Cannot append a marker after an ignored AVS tail');
  const text = new TextEncoder().encode(PREFIX + sourceSha256
    + (exact ? '\nexact-dm=' + exact.join(',') : '') + (grid ? '\ngrid-dm=' + grid.join(',') : '')
    + (movement ? '\nexact-mv=' + movement.join(',') : '') + '\0');
  const result = new Uint8Array(source.length + 12 + text.length);
  result.set(source);
  const view = new DataView(result.buffer);
  view.setInt32(source.length, 21, true);
  view.setUint32(source.length + 4, 4 + text.length, true);
  view.setUint32(source.length + 8, text.length, true);
  result.set(text, source.length + 12);
  return result;
}

function validSelection(preset: AvsPresetAst, exact: readonly string[] | undefined, grid: readonly string[] | undefined, movement?: readonly string[]): boolean {
  if (exact && !validPaths(preset, exact, LANE_EFFECT[0])) return false;
  if (grid && !validPaths(preset, grid, LANE_EFFECT[1])) return false;
  if (movement && !validPaths(preset, movement, LANE_EFFECT[2])) return false;
  return !exact || !grid || !exact.some(path => grid.includes(path));
}
function validPaths(preset: AvsPresetAst, paths: readonly string[], effectId: number): boolean {
  if (!paths.length || paths.length>32 || new Set(paths).size!==paths.length || paths.some(p=>p.length>128 || !/^[1-9]\d*(?:\.[1-9]\d*)*$/.test(p))) return false;
  const leaves=new Set<string>();
  const visit=(nodes: AvsPresetAst['components']): void=>{for(const node of nodes){if(node.effectId===effectId&&!node.apeId&&!node.list)leaves.add(node.path);visit(node.children);}};
  visit(preset.components);return paths.every(path=>leaves.has(path));
}
