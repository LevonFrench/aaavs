/** Tag reader worker (AAAVS, docs/TRACK-INFO.md): reads the tags of a File with ranged reads (the audio is never loaded) and replies
 *  with the sanitised fields. The parsing (src/track-tags/) never throws; a failure is an empty answer. Nothing is logged. */
import { readTagsFromBlob } from './track-tags/index.ts';
import type { TagReaderReply, TagReaderRequest } from './track-tags/client.ts';

const scope = self as unknown as { onmessage: ((event: MessageEvent<unknown>) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void };

scope.onmessage = ({ data }) => {
  const m = data as Partial<TagReaderRequest> | null;
  if (!m || m.type !== 'read-tags' || !Number.isInteger(m.id) || !(m.file instanceof Blob)) return;
  void readTagsFromBlob(m.file).then((report) => {
    const reply: TagReaderReply = { type: 'tags', id: m.id!, formats: report.formats, issues: report.issues, fields: report.fields };
    scope.postMessage(reply, report.fields.cover ? [report.fields.cover.bytes.buffer as ArrayBuffer] : []);
  }, () => scope.postMessage({ type: 'tags', id: m.id!, formats: [], issues: ['worker: error'], fields: {} } satisfies TagReaderReply));
};
