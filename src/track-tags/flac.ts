/** FLAC metadata blocks (docs/TRACK-INFO.md). */
import type { TrackCover, TrackFields } from '../track-info.ts';
import { TAG_LIMITS, fourcc, u24be, u32be, u8, type Issues, type RangeSource } from './bytes.ts';
import { chooseCover, parseFlacPicture, readVorbisComment, type VorbisResult } from './vorbis.ts';

/** Largest PICTURE block read: the cover limit plus room for its MIME type and description. */
const PICTURE_BLOCK = TAG_LIMITS.coverBytes + 64 * 1024;

/** Seconds of a STREAMINFO body (20-bit sample rate at byte 10, 36-bit total samples after 8 more bits), or undefined. */
export function streamInfoDuration(info: Uint8Array): number | undefined {
  const rate = (u8(info, 10) << 12) | (u8(info, 11) << 4) | (u8(info, 12) >> 4);
  const samples = (u8(info, 13) & 15) * 0x100000000 + u32be(info, 14);
  return info.length >= 18 && rate > 0 && samples > 0 ? samples / rate : undefined;
}

/** Fields of a FLAC stream whose "fLaC" marker is at `offset` (after any ID3v2 tag). Null when it is not FLAC. Never throws.
 *  Walks the metadata blocks with ranged reads and never touches the audio frames. */
export async function readFlac(src: RangeSource, offset: number, issues: Issues): Promise<TrackFields | null> {
  if (fourcc(await src.read(offset, 4), 0) !== 'fLaC') return null;
  let pos = offset + 4;
  let comment: VorbisResult | null = null;
  const pictures: { type: number; cover: TrackCover }[] = [];
  let duration: number | undefined;
  let ended = false;
  for (let n = 0; n < TAG_LIMITS.walk; n++) {
    const h = await src.read(pos, 4);
    if (h.length < 4) { issues.add('flac: file ends inside the metadata'); ended = true; break; }
    const last = (h[0]! & 0x80) !== 0, type = h[0]! & 0x7f, length = u24be(h, 1), body = pos + 4;
    if (type === 127) { issues.add('flac: reserved block type'); ended = true; break; }
    if (body + length > src.size) { issues.add('flac: metadata block runs past the end of the file'); ended = true; break; }
    if (type === 0 && length >= 18) duration ??= streamInfoDuration(await src.read(body, 18));
    else if (type === 4 && !comment) {
      if (length > TAG_LIMITS.tagBytes) issues.add('flac: comment block over the size limit, skipped');
      else {
        const data = await src.read(body, length);
        if (data.length < length) issues.add('flac: comment block truncated');
        else comment = readVorbisComment(data, issues);
      }
    } else if (type === 6) {
      if (length > PICTURE_BLOCK) issues.add('flac: picture over the cover limit, skipped');
      else if (pictures.length < 8) {
        const data = await src.read(body, length);
        const pic = data.length === length ? parseFlacPicture(data) : null;
        if (pic) pictures.push(pic); else issues.add('flac: picture block skipped');
      }
    }
    pos = body + length;
    if (last) { ended = true; break; }
  }
  if (!ended) issues.add('flac: metadata block limit reached');
  const fields: TrackFields = { ...(comment?.fields ?? {}) };
  const cover = chooseCover(pictures, comment);
  if (cover) fields.cover = cover; else delete fields.cover;
  if (duration !== undefined) fields.duration = duration;
  return fields;
}
