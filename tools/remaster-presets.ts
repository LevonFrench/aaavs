/** Read-only source inspection; writes receipts only, never modifies the live collection. */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createAvsEditorModel, parseAvsPreset, serializeAvsEditorModel } from '../src/avs/index.ts';
import type { AvsEditorNode } from '../src/avs/editor-model.ts';

const args = process.argv.slice(2);
let rating = 3, outputRoot = resolve('.local/remastered');
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--rating') rating = Number(args[++i]);
  else if (args[i] === '--out' && args[i + 1]) outputRoot = resolve(args[++i]!);
  else throw new Error(`Unknown or incomplete option: ${args[i]}`);
}
if (![3, 4, 5].includes(rating)) throw new Error('REMASTERED scan supports ratings 3, 4 or 5');
const root = resolve('avs presets');
const catalogPath = join(root, 'catalog/presets.json');
const catalogBytes = readFileSync(catalogPath);
const catalog = JSON.parse(catalogBytes.toString());
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const inventory = catalog.presets.filter((entry: any) => entry.rating === rating && !entry.remastered).map((entry: any) => {
  const sourcePath = resolve(root, entry.canonical_path);
  const bytes = readFileSync(sourcePath);
  const stat = statSync(sourcePath);
  return { name: entry.display_name, sourcePath, sourceSha256: digest(bytes),
    catalogSha256: entry.sha256, bytes: bytes.length, mtimeMs: stat.mtimeMs,
    mtimeUtc: stat.mtime.toISOString(), provenance: entry.occurrences ?? [], kind: entry.kind ?? 'avs' };
}).sort((a: any, b: any) => b.mtimeMs - a.mtimeMs || (a.sourcePath < b.sourcePath ? -1 : a.sourcePath > b.sourcePath ? 1 : 0));
const effectCounts = new Map<string, { presets: number; nodes: number; activePresets: number; activeNodes: number }>();
const inspections = inventory.map((entry: any, order: number) => {
  const bytes = readFileSync(entry.sourcePath);
  if (digest(bytes) !== entry.sourceSha256) throw new Error(`Source changed during scan: ${entry.sourcePath}`);
  if (!entry.sourcePath.toLowerCase().endsWith('.avs')) return { order, ...entry, status: 'non-avs', nodes: [] };
  try {
    const model = createAvsEditorModel(parseAvsPreset(bytes));
    const nodes: any[] = [];
    const seen = new Set<string>(); const activeSeen = new Set<string>();
    const visit = (children: readonly AvsEditorNode[], parentActive: boolean) => {
      for (const node of children) {
        const active = parentActive && node.enabled !== false;
        nodes.push({ path: node.path, effectId: node.effectId, apeId: node.apeId,
          renderer: node.rendererName, activeByStaticAncestry: active,
          payloadSha256: digest(node.payload), payloadBytes: node.payload.length,
          rawWords: node.inspection.kind === 'opaque' ? Array.from({ length: Math.floor(node.payload.length / 4) }, (_, index) => new DataView(node.payload.buffer, node.payload.byteOffset, node.payload.byteLength).getInt32(index * 4, true)) : undefined,
          inspection: node.inspection });
        const key = node.rendererName;
        const count = effectCounts.get(key) ?? { presets: 0, nodes: 0, activePresets: 0, activeNodes: 0 };
        count.nodes++; if (active) count.activeNodes++;
        if (!seen.has(key)) { count.presets++; seen.add(key); }
        if (active && !activeSeen.has(key)) { count.activePresets++; activeSeen.add(key); }
        effectCounts.set(key, count);
        visit(node.children, active);
      }
    };
    visit(model.nodes, true);
    const serialized = serializeAvsEditorModel(model);
    return { order, ...entry, status: 'inspected', clearEveryFrame: model.clearEveryFrame,
      editorRoundTripExact: Buffer.from(serialized).equals(bytes), nodes,
      candidate: null, reason: 'Shared-element scan requested; no preset transformations without measured bottleneck evidence.' };
  } catch (error) {
    return { order, ...entry, status: 'parse-error', error: String(error), nodes: [] };
  }
});
const effects = [...effectCounts].map(([renderer, count]) => ({ renderer, ...count }))
  .sort((a, b) => b.activePresets - a.activePresets || b.activeNodes - a.activeNodes);
const dynamicMovement = inspections.flatMap((item: any) => item.nodes.filter((node: any) => node.inspection.kind === 'dynamic-movement')
  .map((node: any) => ({ sourcePath: item.sourcePath, name: item.name, order: item.order, ...node,
    gridPoints: Math.min(256, Math.max(2, Math.trunc(node.inspection.config.gridWidth) + 1)) * Math.min(256, Math.max(2, Math.trunc(node.inspection.config.gridHeight) + 1)) })));
const stamp = { generatedUtc: new Date().toISOString(), catalogPath, catalogSha256: digest(catalogBytes),
  scope: `rating === ${rating}; originals only; descending source mtime, absolute path lexical tie-break`,
  limitations: ['Static enabled ancestry is not execution profiling; list scripts can dynamically control execution.',
    'Counts and grid sizes are workload hypotheses, not measured time or visual equivalence.',
    'Original files, catalog, ratings and scripts are unchanged. No candidates generated.'] };
mkdirSync(outputRoot, { recursive: true });
writeFileSync(join(outputRoot, 'manifest.json'), JSON.stringify({ ...stamp, inventory }, null, 2));
writeFileSync(join(outputRoot, 'inspection.json'), JSON.stringify({ ...stamp, effects, dynamicMovement, presets: inspections }, null, 2));
const brief = inspections.map((item: any) => ({ order: item.order, name: item.name, sourcePath: item.sourcePath,
  sourceSha256: item.sourceSha256, status: item.status, editorRoundTripExact: item.editorRoundTripExact,
  effects: item.nodes.map((node: any) => `${node.activeByStaticAncestry ? '' : '[disabled] '}${node.path} ${node.renderer}${node.inspection.kind === 'dynamic-movement' ? ` ${node.inspection.config.gridWidth}x${node.inspection.config.gridHeight}` : ''}`) }));
writeFileSync(join(outputRoot, 'inspection-compact.json'), JSON.stringify({ ...stamp, effects, presets: brief }, null, 2));
console.log(JSON.stringify({ outputRoot, total: inventory.length, inspected: inspections.filter((item: any) => item.status === 'inspected').length,
  errors: inspections.filter((item: any) => item.status === 'parse-error').length,
  exactEditorRoundTrips: inspections.filter((item: any) => item.editorRoundTripExact).length,
  effects: effects.slice(0, 15), dynamicMovement: { active: dynamicMovement.filter((node: any) => node.activeByStaticAncestry).length,
    maxGridPoints: Math.max(0, ...dynamicMovement.map((node: any) => node.gridPoints)) } }, null, 2));
if (inspections.some((item: any) => item.status === 'parse-error')) process.exitCode = 1;
