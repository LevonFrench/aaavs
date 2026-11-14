// The AVS preset node: one classic preset, stored as its own bytes.
//
// The bytes are the source of truth (docs/design/NODE-STUDIO.md §6). Decoded
// values are hints from `createAvsEditorModel`, and export is the lossless
// writer, so an untouched node exports exactly the bytes it imported.
//
// Identity: editor paths (`2.2.5.2`) are ordinals that renumber on every
// re-parse, and executor state is keyed by them. The node therefore keeps a
// stable numeric id per record, in pre-order, and every edit maps old paths to
// ids before re-serialising so the ids follow their records through a reorder.

import {
  createAvsEditorModel,
  findAvsEditorNode,
  parseAvsPreset,
  patchAvsEditorNodeFields,
  patchAvsEditorNodePayload,
  reorderAvsEditorChildren,
  serializeAvsEditorModel,
  setAvsEditorNodeEnabled,
  type AvsEditorFieldPatch,
  type AvsEditorModel,
  type AvsEditorNode,
} from '../avs/index.ts';
import type { GraphNode } from './schema.ts';

export const AVS_NODE_KIND = 'avs-preset';

export interface AvsNodeProps {
  readonly name: string;
  /** The preset file, base64. */
  readonly bytes: string;
  /** One stable id per record, in pre-order (the order `avsPaths` lists). */
  readonly recordIds: readonly number[];
  readonly nextId: number;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

export function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Record paths in pre-order: the order record ids are stored in. */
export function avsPaths(model: AvsEditorModel): string[] {
  const out: string[] = [];
  const walk = (nodes: readonly AvsEditorNode[]): void => {
    for (const n of nodes) { out.push(n.path); walk(n.children); }
  };
  walk(model.nodes);
  return out;
}

export function avsNodeProps(node: GraphNode): AvsNodeProps {
  const p = node.props as Partial<AvsNodeProps>;
  if (typeof p.bytes !== 'string' || !Array.isArray(p.recordIds)) throw new Error(`Node ${node.id} is not an AVS preset node.`);
  return { name: String(p.name ?? node.id), bytes: p.bytes, recordIds: p.recordIds.map(Number), nextId: Number(p.nextId ?? p.recordIds.length + 1) };
}

export function avsNodeBytes(node: GraphNode): Uint8Array {
  return base64ToBytes(avsNodeProps(node).bytes);
}

export function avsNodeModel(node: GraphNode): AvsEditorModel {
  return createAvsEditorModel(parseAvsPreset(avsNodeBytes(node)));
}

/** A fresh AVS node for a preset file. Throws `AvsPresetError` for a file the parser rejects. */
export function avsNodeFromBytes(id: string, name: string, bytes: Uint8Array, x = 0, y = 0): GraphNode {
  const model = createAvsEditorModel(parseAvsPreset(bytes));
  const count = avsPaths(model).length;
  const props: AvsNodeProps = {
    name, bytes: bytesToBase64(bytes), recordIds: Array.from({ length: count }, (_, i) => i + 1), nextId: count + 1,
  };
  return { id, kind: AVS_NODE_KIND, label: name, x, y, inputs: {}, props: { ...props } };
}

/** Stable id of the record at `path`, or null. */
export function avsIdForPath(node: GraphNode, model: AvsEditorModel, path: string): number | null {
  const i = avsPaths(model).indexOf(path);
  return i < 0 ? null : avsNodeProps(node).recordIds[i] ?? null;
}

/** Current path of the record with stable id `id`, or null. */
export function avsPathForId(node: GraphNode, model: AvsEditorModel, id: number): string | null {
  const i = avsNodeProps(node).recordIds.indexOf(id);
  return i < 0 ? null : avsPaths(model)[i] ?? null;
}

/**
 * Apply one model edit and return the node with new bytes and carried ids.
 * `edit` works on the current model; nodes keep their old path strings until
 * the re-parse, which is what maps each id to its record's new position.
 */
export function avsEdit(node: GraphNode, edit: (model: AvsEditorModel) => AvsEditorModel): GraphNode {
  const props = avsNodeProps(node);
  const before = avsNodeModel(node);
  const idByPath = new Map(avsPaths(before).map((p, i) => [p, props.recordIds[i]!]));
  const after = edit(before);
  const ids = avsPaths(after).map((p) => idByPath.get(p) ?? 0);
  let nextId = props.nextId;
  const recordIds = ids.map((v) => (v > 0 ? v : nextId++));
  const bytes = serializeAvsEditorModel(after);
  return { ...node, props: { ...node.props, bytes: bytesToBase64(bytes), recordIds, nextId } };
}

export const avsReorder = (node: GraphNode, parentPath: string | null, orderedPaths: readonly string[]): GraphNode =>
  avsEdit(node, (m) => reorderAvsEditorChildren(m, parentPath, orderedPaths));

export const avsSetListEnabled = (node: GraphNode, path: string, enabled: boolean): GraphNode =>
  avsEdit(node, (m) => setAvsEditorNodeEnabled(m, path, enabled));

export const avsPatchFields = (node: GraphNode, path: string, patch: AvsEditorFieldPatch): GraphNode =>
  avsEdit(node, (m) => patchAvsEditorNodeFields(m, path, patch));

export const avsPatchPayload = (node: GraphNode, path: string, payload: Uint8Array): GraphNode =>
  avsEdit(node, (m) => patchAvsEditorNodePayload(m, path, payload));

export { findAvsEditorNode };
