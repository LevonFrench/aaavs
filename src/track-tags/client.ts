/** Page side of the tag reader (docs/TRACK-INFO.md): one lazily started worker (src/track-tags.worker.ts) per page; `read` resolves
 *  with the file's tags, or null when the worker cannot start, fails or takes longer than the timeout (it is then restarted). Never
 *  rejects, so a bad file can only cost its own metadata. */
import type { TrackFields } from '../track-info.ts';

export interface TagReaderRequest { readonly type: 'read-tags'; readonly id: number; readonly file: Blob }
export interface TagReaderReply { readonly type: 'tags'; readonly id: number; readonly formats: readonly string[]; readonly issues: readonly string[]; readonly fields: TrackFields }

export interface TagReader {
  read(file: Blob, timeoutMs?: number): Promise<TagReaderReply | null>;
  close(): void;
}

export function createTagReader(spawn: () => Worker): TagReader {
  let worker: Worker | null = null, next = 0;
  const waiting = new Map<number, (reply: TagReaderReply | null) => void>();
  const stop = () => { worker?.terminate(); worker = null; for (const done of waiting.values()) done(null); waiting.clear(); };
  const start = (): Worker | null => {
    if (worker) return worker;
    try { worker = spawn(); } catch { return null; }
    worker.onmessage = ({ data }: MessageEvent<TagReaderReply>) => { const done = waiting.get(data?.id); if (done) { waiting.delete(data.id); done(data); } };
    worker.onerror = () => stop();
    return worker;
  };
  return {
    read(file, timeoutMs = 10000) {
      return new Promise((resolve) => {
        const w = start();
        if (!w) { resolve(null); return; }
        const id = ++next;
        const timer = setTimeout(() => { if (waiting.has(id)) stop(); }, timeoutMs);
        waiting.set(id, (reply) => { clearTimeout(timer); resolve(reply); });
        try { w.postMessage({ type: 'read-tags', id, file } satisfies TagReaderRequest); } catch { waiting.delete(id); clearTimeout(timer); resolve(null); }
      });
    },
    close: stop,
  };
}

/** The sidecar `.lrc` of an audio basename from the Player's library server (`read-lyrics`), or null when the server has no lyrics
 *  directory, no such file, or fails. */
export async function fetchSidecarLyrics(name: string, url = '/api/aaavs/library', fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)): Promise<string | null> {
  try {
    const response = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'read-lyrics', name }), signal: AbortSignal.timeout(10000) });
    if (!response.ok) return null;
    const body = await response.json() as { type?: unknown; text?: unknown };
    return body.type === 'lyrics' && typeof body.text === 'string' ? body.text : null;
  } catch { return null; }
}
