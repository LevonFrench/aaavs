// An authored bank of editable native graphs. Reference media stays outside the app.
import { parseGraph, type Graph } from '../graph/schema.ts';

export interface NativeBankEntry {
  readonly id: string;
  readonly name: string;
  readonly variant: 'reconstruction' | 'creative';
  readonly summary: string;
  readonly gaps: readonly string[];
  readonly load: () => Promise<Graph>;
}
export type BankFetch = (url: string) => Promise<Pick<Response, 'ok' | 'status' | 'json' | 'text'>>;
const BASE = '/presets/node-video/';

/** Validate the public manifest and load individual snapshots only when chosen. */
export async function loadNativeBank(request: BankFetch = (url) => fetch(url)): Promise<readonly NativeBankEntry[]> {
  const response = await request(`${BASE}manifest.json`);
  if (!response.ok) throw new Error(`VJ bank could not be loaded (${response.status}).`);
  const raw: unknown = await response.json();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid VJ bank manifest.');
  const bank = raw as Record<string, unknown>;
  if (bank['format'] !== 'aaavs-node-video-bank' || bank['version'] !== 1 || !Array.isArray(bank['entries'])) throw new Error('Unsupported VJ bank manifest.');
  const ids = new Set<string>();
  return bank['entries'].map((value: unknown): NativeBankEntry => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid VJ bank entry.');
    const entry = value as Record<string, unknown>;
    const id = entry['id'], name = entry['name'], graphFile = entry['graphFile'], variant = entry['variant'];
    if (typeof id !== 'string' || !/^[a-z0-9-]+$/.test(id) || ids.has(id) || typeof name !== 'string' || !name.trim() || typeof graphFile !== 'string' || !/^[a-z0-9-]+\.graph\.json$/.test(graphFile) || (variant !== 'reconstruction' && variant !== 'creative')) throw new Error('Invalid VJ bank entry fields.');
    ids.add(id);
    let snapshot: Graph | undefined;
    return {
      id, name, variant, summary: typeof entry['summary'] === 'string' ? entry['summary'] : '',
      gaps: Array.isArray(entry['gaps']) ? entry['gaps'].filter((gap): gap is string => typeof gap === 'string') : [],
      load: async () => {
        if (snapshot) return snapshot;
        const result = await request(`${BASE}${graphFile}`);
        if (!result.ok) throw new Error(`${name} could not be loaded (${result.status}).`);
        const graph = parseGraph(await result.text());
        snapshot = graph;
        return graph;
      },
    };
  });
}
