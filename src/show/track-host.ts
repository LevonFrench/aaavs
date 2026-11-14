/** Host side of track metadata (docs/TRACK-INFO.md): one store per page, shared by both hosts like the show-pack provider.
 *
 *  The standalone Player opens a file (`open`, its basename), then adds what its tag reader found (`setTags`) and a sidecar LRC
 *  (`setSidecar`); the MPC-HC host forwards the native `track` bridge message (`setBridge`). The store merges the sources with
 *  src/track-info.ts buildTrackInfo, bumps the revision on every change and posts a `show-track` message (src/show/protocol.ts) to
 *  every show worker attached to it (`attach`, as `showPacks.attach`). Workers apply it at their next plate window.
 *
 *  Privacy: everything stays in this page's memory. The store never persists, never logs more than `describeTrack`, and passes only
 *  a file's basename, never its path. */
import { buildTrackInfo, describeTrack, parseBridgeTrack, sanitizeFields, trackShowParams, unknownTrack, type TrackFields, type TrackInfo } from '../track-info.ts';
import type { ShowTrackMessage } from './protocol.ts';

/** Anything with `postMessage` (a Worker). */
export interface ShowTrackTarget { postMessage(message: unknown, transfer?: Transferable[]): void }

/** Fields only a sidecar file supplies (it wins over embedded lyrics: a user who places one wants it). */
type SidecarFields = Pick<TrackFields, 'lyrics' | 'syncedLyrics'>;

export interface TrackPlayback {progress:number;duration:number;playing:boolean;at:number;trackStart:number;offset:number;correction?:number}
export class HostTrackStore {
  /** Live now-playing clock; memory only, does not bump metadata revisions. */
  playback:TrackPlayback|null=null;
  setPlayback(value:TrackPlayback):void {
    if(!Object.values(value).every(v=>typeof v==='boolean'||Number.isFinite(v)))return;
    const before=this.playback, predicted=before?this.playbackAt(value.at)-before.offset:value.progress;
    const delta=value.progress-predicted;
    // Large discontinuities are seeks; small poll errors converge over two media seconds.
    this.playback=before&&before.trackStart===value.trackStart&&before.playing&&value.playing&&Math.abs(delta)<2
      ? {...value,progress:predicted,correction:delta} : {...value};
  }
  playbackAt(position:number):number {const p=this.playback;return p?Math.max(0,Math.min(p.duration,p.progress+(p.playing?Math.max(0,position-p.at):0)+(p.correction??0)*Math.min(1,Math.max(0,position-p.at)/2)+p.offset)):position;}
  private info: TrackInfo = unknownTrack(0);
  private file = 0;
  private basename: string | null = null;
  private tags: TrackFields | null = null;
  private host: TrackFields | null = null;
  private sidecar: SidecarFields | null = null;
  private targets = new Set<WeakRef<ShowTrackTarget> | ShowTrackTarget>();
  private listeners = new Set<(track: TrackInfo) => void>();
  /** Diagnostics: one line per change, `describeTrack` only (off by default). */
  log: ((text: string) => void) | null = null;

  /** The current track (revision 0: nothing published yet). */
  get track(): TrackInfo { return this.info; }

  /** A new file is playing: every source of the previous one is forgotten. Returns the file token later updates must carry. */
  open(basename: string | null): number {
    this.file++;this.playback=null;
    this.basename = basename; this.tags = null; this.host = null; this.sidecar = null;
    this.publish();
    return this.file;
  }

  /** Tags read from the file of `token` (ignored when another file has been opened since). */
  setTags(token: number, fields: TrackFields | null): void {
    if (token !== this.file) return;
    this.tags = fields ? sanitizeFields(fields) : null;
    this.publish();
  }

  /** A sidecar LRC of the file of `token` (lines and plain text). */
  setSidecar(token: number, fields: SidecarFields | null): void {
    if (token !== this.file) return;
    this.sidecar = fields ? sanitizeFields(fields) : null;
    this.publish();
  }

  /** The native `track` bridge message (any subset; docs/TRACK-INFO.md). A message with a basename different from the current
   *  one is a new file; a message with no metadata at all (the legacy `{type, id}`) changes nothing. Returns whether it applied. */
  setBridge(message: Record<string, unknown>): boolean {
    const { host, basename } = parseBridgeTrack(message);
    const fields = sanitizeFields(host);
    if (!basename && !Object.keys(fields).length) return false;
    if (basename && basename !== this.basename) { this.file++; this.basename = basename; this.tags = null; this.sidecar = null; }
    this.host = fields;
    this.publish();
    return true;
  }

  /** Nothing is playing. */
  clear(): void { this.open(null); }

  private publish(): void {
    const tags = this.sidecar ? { ...(this.tags ?? {}), ...this.sidecar } : this.tags;
    this.info = buildTrackInfo({ tags, host: this.host, basename: this.basename }, this.info.revision + 1);
    this.log?.(`track ${describeTrack(this.info)}`);
    for (const listener of this.listeners) { try { listener(this.info); } catch { /* a listener never breaks publishing */ } }
    const message = this.message();
    for (const ref of this.targets) this.post(ref, message);
  }

  /** The `show-track` message of the current track (fresh transferable copies each call). */
  message(): ShowTrackMessage {
    const t = this.info;
    return {
      type: 'show-track', generation: t.revision, params: { ...trackShowParams(t) },
      lyrics: t.syncedLyrics ? t.syncedLyrics.map((l) => ({ start: l.start, end: l.end, text: l.text, ...(l.words ? { words: l.words.map((w) => ({ ...w })) } : {}) })) : null,
      cover: t.cover ? { mime: t.cover.mime, bytes: t.cover.bytes.slice().buffer as ArrayBuffer } : null,
    };
  }

  private post(ref: WeakRef<ShowTrackTarget> | ShowTrackTarget, shared?: ShowTrackMessage): void {
    const target = typeof WeakRef !== 'undefined' && ref instanceof WeakRef ? ref.deref() : ref as ShowTrackTarget;
    if (!target) { this.targets.delete(ref); return; }
    const message = shared ?? this.message();
    try { target.postMessage(message, !shared && message.cover ? [message.cover.bytes] : []); } catch { this.targets.delete(ref); }
  }

  /** Send the current track to a show worker now (once anything was published) and on every later change. A terminated worker
   *  ignores the messages; the store holds workers weakly. */
  detach(target: ShowTrackTarget): void {
    for(const ref of this.targets) {const actual=ref instanceof WeakRef ? ref.deref() : ref;if(!actual || actual === target) this.targets.delete(ref);}
  }
  attach(target: ShowTrackTarget): void {
    this.detach(target);
    const ref = typeof WeakRef !== 'undefined' ? new WeakRef(target) : target;
    this.targets.add(ref);
    if (this.info.revision > 0) this.post(ref);
  }

  /** Page listeners (a now-playing label). Returns the unsubscribe function. */
  onChange(listener: (track: TrackInfo) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export const createHostTrackStore = () => new HostTrackStore();
