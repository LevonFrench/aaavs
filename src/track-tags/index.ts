/** The tag reader (AAAVS, docs/TRACK-INFO.md): what a file says about itself. Self-written, no dependencies; it runs in a worker
 *  (src/track-tags.worker.ts) over ranged Blob reads, and in checks over memory.
 *
 *  One file may carry several tags. They are read in this order of trust and merged field by field: the container's own tags
 *  (FLAC / Ogg Vorbis comments, MP4 ilst, a WAV/AIFF ID3 chunk then RIFF INFO), a leading ID3v2 tag, a trailing APEv2 tag, a
 *  trailing ID3v1 tag. Every read is bounded (bytes.ts TAG_LIMITS) and every stage is isolated: a malformed tag loses its own
 *  fields and adds an issue; `readTags` never throws. */
import { sanitizeFields, type TrackFields } from '../track-info.ts';
import { Issues, TAG_LIMITS, fourcc, mergeFields, u32be, memorySource, blobSource, type RangeSource } from './bytes.ts';
import { id3v2Size, parseId3v2 } from './id3v2.ts';
import { parseId3v1 } from './id3v1.ts';
import { readFlac } from './flac.ts';
import { readOgg } from './ogg.ts';
import { readMp4 } from './mp4.ts';
import { readApe } from './ape.ts';
import { readRiff } from './riff.ts';

export { memorySource, blobSource, TAG_LIMITS, type RangeSource } from './bytes.ts';
export { parseLrc, isLrc, lyricsFields, type LrcResult } from './lrc.ts';

export interface TagReport {
  /** Tags found, in order of trust ("flac", "id3v2.4", "apev2", "id3v1"...), even when a tag held nothing usable. Empty: none.
   *  Only the first of several leading ID3v2 tags is read. */
  readonly formats: readonly string[];
  /** The merged fields, sanitised by track-info (strings cleaned, numbers range-checked, cover sniffed and copied). */
  readonly fields: TrackFields;
  /** What was skipped or malformed (bounded, never tag text). */
  readonly issues: readonly string[];
}

/** Top-level boxes an old QuickTime file (.mov, early .m4a) may start with instead of `ftyp`. */
const QUICKTIME = new Set(['moov', 'wide', 'mdat', 'free', 'skip', 'pnot']);

async function stage<T>(issues: Issues, name: string, run: () => Promise<T | null>): Promise<T | null> {
  try { return await run(); } catch (error) { issues.add(`${name}: ${error instanceof Error ? error.name : 'error'}`); return null; }
}

/** Read every tag of a file. Never throws: a failure is an empty report with an issue. */
export async function readTags(src: RangeSource): Promise<TagReport> {
  const issues = new Issues();
  const native: [string, TrackFields][] = [], trailing: [string, TrackFields][] = [];
  let id3: [string, TrackFields] | null = null;
  try {
    const size = Number.isFinite(src.size) && src.size > 0 ? src.size : 0;
    let offset = 0;
    // leading ID3v2 tag(s): read the first, skip any that follow (some encoders write two)
    for (let n = 0; n < 4 && offset + 10 <= size; n++) {
      const header = await src.read(offset, 10);
      const total = id3v2Size(header);
      if (!total) break;
      if (!id3) {
        if (total > TAG_LIMITS.tagBytes) issues.add('id3v2: tag over the size limit, read truncated');
        const parsed = await stage(issues, 'id3v2', async () => parseId3v2(await src.read(offset, Math.min(total, TAG_LIMITS.tagBytes)), issues));
        if (parsed) id3 = [`id3v2.${parsed.version}`, parsed.fields];
      }
      offset += total;
    }
    // the container after it
    const magic = offset + 12 <= size ? await src.read(offset, 12) : new Uint8Array(0);
    const at = fourcc(magic, 0);
    if (at === 'fLaC') { const f = await stage(issues, 'flac', () => readFlac(src, offset, issues)); if (f) native.push(['flac', f]); }
    else if (at === 'OggS') { const f = await stage(issues, 'ogg', () => readOgg(src, offset, issues)); if (f) native.push(['ogg', f]); }
    else if (at === 'RIFF' || at === 'RF64' || at === 'FORM') { const f = await stage(issues, 'riff', () => readRiff(src, offset, issues)); if (f) native.push([at === 'FORM' ? 'aiff' : 'riff', f]); }
    else if (offset === 0 && (fourcc(magic, 4) === 'ftyp' || (QUICKTIME.has(fourcc(magic, 4)) && (u32be(magic, 0) >= 8 || u32be(magic, 0) <= 1)))) { const f = await stage(issues, 'mp4', () => readMp4(src, issues)); if (f) native.push(['mp4', f]); }
    // trailing tags: ID3v1 in the last 128 bytes, APEv2 ending at the file end or just before ID3v1
    let end = size;
    if (size >= 128 + offset) {
      const v1 = await stage(issues, 'id3v1', async () => parseId3v1(await src.read(size - 128, 128)));
      if (v1) { trailing.push(['id3v1', v1]); end = size - 128; }
    }
    if (end >= 32 + offset) { const ape = await stage(issues, 'ape', () => readApe(src, end, issues)); if (ape) trailing.unshift(['apev2', ape]); }
  } catch (error) {
    issues.add(`read: ${error instanceof Error ? error.name : 'error'}`);
  }
  const layers = [...native, ...(id3 ? [id3] : []), ...trailing];
  let fields: TrackFields = {};
  try { fields = sanitizeFields(mergeFields(layers.map(([, f]) => f))); } catch { issues.add('merge: error'); }
  return { formats: layers.map(([name]) => name), fields, issues: issues.list.slice() };
}

/** Read the tags of in-memory bytes (checks, small files). */
export const readTagsFromBytes = (bytes: Uint8Array) => readTags(memorySource(bytes));
/** Read the tags of a Blob / File with ranged reads (never loads the audio). */
export const readTagsFromBlob = (blob: Blob) => readTags(blobSource(blob));
