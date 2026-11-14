// URL-hash sharing for graphs (NODE-STUDIO.md §2, §7).
//
// A graph travels as `#g1.` + base64url(canonical JSON). The existing
// `#<base64url Preset>` form still opens: it is decoded by `preset.ts` and
// migrated, so every link shared before the node Studio keeps working.

import { decodeHash, encodeHash } from '../preset.ts';
import type { Preset } from '../contracts.ts';
import { presetToGraph } from './migrate.ts';
import { GraphError, parseGraph, serialiseGraph, type Graph } from './schema.ts';

const PREFIX = 'g1.';

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): string {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  let binary: string;
  try { binary = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)); } catch {
    throw new GraphError('URL hash is not valid base64url — it was probably truncated in transit.');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function encodeGraphHash(graph: Graph): string {
  return PREFIX + toBase64Url(serialiseGraph(graph));
}

/** A graph from a location hash (either form), or null when there is none. Throws on a broken hash. */
export function graphFromHash(hash: string): Graph | null {
  const clean = hash.replace(/^#/, '').trim();
  if (!clean) return null;
  if (clean.startsWith(PREFIX)) return parseGraph(fromBase64Url(clean.slice(PREFIX.length)));
  return presetToGraph(decodeHash(clean));
}

/** The old `#<base64url Preset>` form, for a graph that compiled to a plain layer stack. */
export function legacyHash(preset: Preset): string {
  return encodeHash(preset);
}
