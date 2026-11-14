/**
 * Music Browser (standalone Player): the local music folder (tools/music-folder.mjs) browsed like the Preset Manager. A folder tree with
 * counts, search and sort, a track list and a detail column; Play, Play folder and Shuffle build the Player's queue. It reuses the Preset
 * Browser's stylesheet (`browserCss`, scoped to `#music` instead of `#management`) so both panels look and behave alike.
 *
 * It owns no audio: every effect goes out through `MusicBrowserHost`. Track paths are relative and start with their music folder's label;
 * only the Folders strip shows full folder paths (the ones the owner typed or the server was started with).
 */
import { browserCss } from './mpc-browser-view.ts';

export interface MusicTrack {
  readonly name: string;
  /** Path relative to the music folder, '/'-separated (also the stable id). */
  readonly path: string;
  /** Folder relative to the music folder ('' = the folder itself). */
  readonly folder: string;
  readonly format: string;
  readonly url: string;
  readonly bytes: number;
}
/** One music folder of the server (tools/music-folder.mjs). */
export interface MusicFolder {
  readonly label: string;
  readonly path: string;
  /** Added from the browser (saved by the server), so it can be removed here. */
  readonly removable: boolean;
  readonly available: boolean;
  readonly count: number;
}
export interface MusicBrowserHost {
  /** Play `queue[index]` and keep `queue` as the Player's queue. */
  play(queue: readonly MusicTrack[], index: number): void;
  /** The track playing now, or null. */
  current(): MusicTrack | null;
  /** Track shuffle is the Player's (it reorders the live queue at once and is remembered); absent: no Shuffle button. */
  shuffle?(): boolean;
  setShuffle?(on: boolean): void;
  /** Add or remove a music folder on the server and reload the list; resolves an error message or null. Absent: no Folders strip. */
  editFolders?(change: { add: string } | { remove: string }): Promise<string | null>;
}
type SortKey = 'path' | 'name' | 'folder' | 'size';

const STYLE_ID = 'aaavs-music-style';
const PANEL_CSS = `
#music{position:absolute;inset:0;z-index:5;background:var(--aa-panel,#181e25);color:var(--aa-text,#edf2f7);display:flex;flex-direction:column;padding:8px;overflow:auto}
#music[hidden]{display:none}
#music header{display:flex;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--aa-border,#435162);padding-bottom:10px}
#music h1{font-size:18px;margin:0 auto 0 0}
#music h2{font-size:14px;overflow-wrap:anywhere}
#music button,#music input,#music select{font:inherit;color:inherit;background:var(--aa-control,#252f3b);border:1px solid var(--aa-border,#435162);border-radius:2px;padding:6px 8px;min-height:30px}
#music button[aria-pressed=true]{border-color:var(--aa-accent,#74c9e8);background:var(--aa-accent-bg,#203e4d)}
#music .ab-row{background:transparent;border-color:var(--aa-border,#435162);cursor:pointer}
#music .ab-row .ab-label{flex:1 1 50%}
#music .am-folders{display:flex;flex-direction:column;gap:6px;border:1px solid var(--aa-border,#435162);padding:8px;margin:8px 0}
#music .am-folders[hidden]{display:none}
#music .am-folder{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
#music .am-folder code{flex:1 1 240px;overflow-wrap:anywhere;color:var(--aa-muted,#a6b3c4)}
#music .am-add{display:flex;gap:8px;flex-wrap:wrap}
#music .am-add input{flex:1 1 260px;min-width:0}
#music .am-error{color:#ff9a8a;margin:0}
`;

const naturalCompare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const sizeLabel = (bytes: number) => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const folderName = (folder: string) => folder === '' ? '' : folder.slice(folder.lastIndexOf('/') + 1);

/** Folder tree: every folder that holds a track (directly or below), with its track count. */
export function folderTree(tracks: readonly MusicTrack[]): Map<string, { count: number; children: string[] }> {
  const tree = new Map<string, { count: number; children: string[] }>([['', { count: 0, children: [] }]]);
  const ensure = (folder: string): void => {
    if (tree.has(folder)) return;
    const parent = folder.includes('/') ? folder.slice(0, folder.lastIndexOf('/')) : '';
    ensure(parent);
    tree.set(folder, { count: 0, children: [] });
    tree.get(parent)!.children.push(folder);
  };
  for (const t of tracks) {
    ensure(t.folder);
    // count the track in its folder and every ancestor
    let f = t.folder;
    for (;;) { tree.get(f)!.count++; if (f === '') break; f = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : ''; }
  }
  for (const node of tree.values()) node.children.sort(naturalCompare);
  return tree;
}

/** The tracks of `folder` (and its subfolders) matching `query`, sorted. Pure: the CPU check drives it. */
export function visibleTracks(tracks: readonly MusicTrack[], folder: string, query: string, sort: SortKey): MusicTrack[] {
  const q = query.trim().toLowerCase();
  const inFolder = (t: MusicTrack) => folder === '' || t.folder === folder || t.folder.startsWith(folder + '/');
  const out = tracks.filter((t) => inFolder(t) && (!q || t.path.toLowerCase().includes(q)));
  const by: Record<SortKey, (a: MusicTrack, b: MusicTrack) => number> = {
    path: (a, b) => naturalCompare(a.path, b.path),
    name: (a, b) => naturalCompare(a.name, b.name) || naturalCompare(a.path, b.path),
    folder: (a, b) => naturalCompare(a.folder, b.folder) || naturalCompare(a.name, b.name),
    size: (a, b) => b.bytes - a.bytes || naturalCompare(a.path, b.path),
  };
  return out.sort(by[sort]);
}

/** Fisher–Yates over a copy. */
export function shuffled<T>(list: readonly T[], random: () => number = Math.random): T[] {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!]; }
  return a;
}

export class MusicBrowser {
  private tracks: MusicTrack[] = [];
  private folderLabel = 'mp3';
  private folders: MusicFolder[] = [];
  private folder = '';
  private query = '';
  private sort: SortKey = 'path';
  private selected = 0;
  private open = new Set<string>(['']);
  private els: { tree: HTMLElement; list: HTMLElement; detail: HTMLElement; head: HTMLElement; playing: HTMLElement; status: HTMLElement; search: HTMLInputElement; shuffle: HTMLButtonElement; folderList: HTMLElement; folderError: HTMLElement };
  /** The element to give focus back to when the panel closes. */
  private returnFocus: HTMLElement | null = null;

  constructor(private readonly section: HTMLElement, private readonly host: MusicBrowserHost) {
    // feature-detected like the Preset Browser: the CPU checks drive this with a minimal fake DOM
    if (typeof document.getElementById === 'function' && !document.getElementById(STYLE_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = PANEL_CSS + browserCss.replaceAll('#management', '#music');
      (document.head ?? document.documentElement)?.append?.(style);
    }
    section.innerHTML = '';
    const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
    const header = el('header'), h1 = el('h1', '', 'Music'), close = el('button', '', 'Close');
    close.type = 'button'; close.title = 'Close (Esc)'; close.onclick = () => this.show(false);
    const status = el('span', 'ab-status');
    const foldersBtn = el('button', '', 'Folders'); foldersBtn.type = 'button'; foldersBtn.title = 'Add or remove music folders'; foldersBtn.setAttribute('aria-expanded', 'false');
    header.append(h1, status, ...(host.editFolders ? [foldersBtn] : []), close);
    // Folders strip: the server's music folders; added ones can be removed; a typed path adds one (the server checks it exists)
    const folders = el('div', 'am-folders'); folders.hidden = true; folders.setAttribute('aria-label', 'Music folders');
    const folderList = el('div'), folderError = el('p', 'am-error');
    const add = el('div', 'am-add'), path = el('input'), addBtn = el('button', '', 'Add folder');
    path.type = 'text'; path.placeholder = 'Folder path, for example D:\\Music\\electro'; path.setAttribute('aria-label', 'Folder path to add'); addBtn.type = 'button';
    const doAdd = async () => {
      if (!host.editFolders || !path.value.trim()) return;
      addBtn.disabled = true; folderError.textContent = 'Adding…';
      const error = await host.editFolders({ add: path.value.trim() });
      addBtn.disabled = false; folderError.textContent = error ?? '';
      if (!error) path.value = '';
    };
    addBtn.onclick = () => void doAdd();
    path.onkeydown = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Enter') { void doAdd(); e.preventDefault(); }
      else if (e.key === 'Escape') { folders.hidden = true; foldersBtn.setAttribute('aria-expanded', 'false'); foldersBtn.focus(); e.preventDefault(); }
    };
    add.append(path, addBtn);
    folders.append(folderList, add, folderError);
    foldersBtn.onclick = () => { folders.hidden = !folders.hidden; foldersBtn.setAttribute('aria-expanded', String(!folders.hidden)); if (!folders.hidden) path.focus(); };
    const browser = el('div', 'aaavs-browser');
    const top = el('div', 'ab-top'), playing = el('p', 'ab-playing');
    const toolbar = el('div', 'ab-toolbar');
    const search = el('input'); search.type = 'search'; search.placeholder = 'Search music (/)'; search.setAttribute('aria-label', 'Search music');
    search.oninput = () => { this.query = search.value; this.selected = 0; this.renderList(); };
    const sort = el('select'); sort.setAttribute('aria-label', 'Sort');
    for (const [v, t] of [['path', 'Sort: folder order'], ['name', 'Sort: name'], ['folder', 'Sort: folder'], ['size', 'Sort: size']] as const) { const o = el('option', '', t); o.value = v; sort.append(o); }
    sort.onchange = () => { this.sort = sort.value as SortKey; this.selected = 0; this.renderList(); };
    const playFolder = el('button', '', 'Play folder'); playFolder.type = 'button'; playFolder.title = 'Queue every track shown and play from the first';
    playFolder.onclick = () => this.playFrom(0);
    const shuffleBtn = el('button', '', 'Shuffle'); shuffleBtn.type = 'button'; shuffleBtn.setAttribute('aria-pressed', String(host.shuffle?.() ?? false)); shuffleBtn.title = 'Play the queue in random order (reshuffles what is playing now)';
    shuffleBtn.onclick = () => { host.setShuffle?.(!(host.shuffle?.() ?? false)); this.renderTop(); };
    toolbar.append(search, sort, playFolder, ...(host.setShuffle ? [shuffleBtn] : []));
    top.append(playing, toolbar);
    const panes = el('div', 'ab-panes');
    const tree = el('div', 'ab-tree'); tree.tabIndex = 0; tree.setAttribute('role', 'tree'); tree.setAttribute('aria-label', 'Music folders');
    const listcol = el('div', 'ab-listcol'), head = el('p', 'ab-listhead');
    const list = el('div', 'ab-list'); list.tabIndex = 0; list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Tracks');
    listcol.append(head, list);
    const detail = el('div', 'ab-detail');
    panes.append(tree, listcol, detail);
    browser.append(top, panes);
    const foot = el('footer'); foot.append(el('p', '', 'Music comes from the mp3 folder beside the Player and the folders added under Folders. Enter or double-click plays a track and queues the rest of the list; the queue continues on its own. Shuffle (here or the ⤮ button) randomises it at once.'));
    section.append(header, folders, browser, foot);
    this.els = { tree, list, detail, head, playing, status, search, shuffle: shuffleBtn, folderList, folderError };

    list.onkeydown = (e: KeyboardEvent) => {
      const n = this.visible().length;
      if (e.key === 'ArrowDown') { this.selected = Math.min(n - 1, this.selected + 1); this.renderList(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { this.selected = Math.max(0, this.selected - 1); this.renderList(); e.preventDefault(); }
      else if (e.key === 'Home') { this.selected = 0; this.renderList(); e.preventDefault(); }
      else if (e.key === 'End') { this.selected = Math.max(0, n - 1); this.renderList(); e.preventDefault(); }
      else if (e.key === 'Enter') { this.playFrom(this.selected); e.preventDefault(); }
    };
    tree.onkeydown = (e: KeyboardEvent) => {
      const order = this.treeOrder(), i = Math.max(0, order.indexOf(this.folder));
      if (e.key === 'ArrowDown' && i < order.length - 1) this.pickFolder(order[i + 1]!);
      else if (e.key === 'ArrowUp' && i > 0) this.pickFolder(order[i - 1]!);
      else if (e.key === 'ArrowRight') { this.open.add(this.folder); this.renderTree(); }
      else if (e.key === 'ArrowLeft') { if (this.open.has(this.folder) && this.folder !== '') { this.open.delete(this.folder); this.renderTree(); } else if (this.folder !== '') this.pickFolder(this.folder.includes('/') ? this.folder.slice(0, this.folder.lastIndexOf('/')) : ''); }
      else if (e.key === 'Enter') this.playFrom(0);
      else return;
      e.preventDefault();
    };
    section.onkeydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { if (this.query && document.activeElement === search) { search.value = ''; this.query = ''; this.renderList(); } else this.show(false); e.preventDefault(); e.stopPropagation(); }
      else if ((e.key === '/' || (e.key === 'f' && e.ctrlKey)) && document.activeElement !== search) { search.focus(); e.preventDefault(); }
    };
  }

  get isOpen(): boolean { return !this.section.hidden; }

  setTracks(tracks: readonly MusicTrack[], folderLabel: string | null, folders: readonly MusicFolder[] = []): void {
    this.tracks = tracks.slice();
    this.folderLabel = folderLabel || 'mp3';
    this.folders = folders.slice();
    // every music folder opens expanded, so its subfolders list at once
    for (const f of this.folders) this.open.add(f.label);
    if (!folderTree(this.tracks).has(this.folder)) this.folder = '';
    this.selected = 0;
    this.render();
  }

  show(open: boolean): void {
    if (open && this.section.hidden) { this.returnFocus = document.activeElement as HTMLElement | null; this.section.hidden = false; this.render(); this.els.list.focus({preventScroll:true}); this.section.scrollTop=0; }
    else if (!open && !this.section.hidden) { this.section.hidden = true; this.returnFocus?.focus?.(); }
  }
  toggle(): void { this.show(this.section.hidden); }
  /** Call when the playing track changes (highlights it, updates the header). */
  refresh(): void { if (this.isOpen) { this.renderTop(); this.renderList(); } }

  private visible(): MusicTrack[] { return visibleTracks(this.tracks, this.folder, this.query, this.sort); }

  private playFrom(index: number): void {
    const list = this.visible();
    if (!list.length) return;
    // the Player applies its track shuffle to the queue, starting from this track
    this.host.play(list, Math.max(0, Math.min(list.length - 1, index)));
    this.refresh();
  }

  private pickFolder(folder: string): void { this.folder = folder; this.selected = 0; this.renderTree(); this.renderList(); }

  private treeOrder(): string[] {
    const tree = folderTree(this.tracks), out: string[] = [];
    const walk = (f: string) => { out.push(f); if (this.open.has(f)) for (const c of tree.get(f)?.children ?? []) walk(c); };
    walk('');
    return out;
  }

  private render(): void { this.renderTop(); this.renderFolders(); this.renderTree(); this.renderList(); }

  private renderFolders(): void {
    const box = this.els.folderList;
    box.innerHTML = '';
    if (!this.folders.length) { const p = document.createElement('p'); p.textContent = 'No music folders yet.'; box.append(p); return; }
    for (const f of this.folders) {
      const row = document.createElement('div'); row.className = 'am-folder';
      const name = document.createElement('strong'); name.textContent = f.label;
      const path = document.createElement('code'); path.textContent = f.path;
      const count = document.createElement('span'); count.textContent = f.available ? `${f.count} tracks` : 'not available';
      row.append(name, path, count);
      if (f.removable && this.host.editFolders) {
        const rm = document.createElement('button'); rm.type = 'button'; rm.textContent = 'Remove'; rm.title = 'Remove this folder from the list (the files stay where they are)';
        rm.onclick = async () => { this.els.folderError.textContent = (await this.host.editFolders!({ remove: f.path })) ?? ''; };
        row.append(rm);
      } else { const fixed = document.createElement('span'); fixed.className = 'ab-count'; fixed.textContent = 'built in'; row.append(fixed); }
      box.append(row);
    }
  }

  private renderTop(): void {
    const now = this.host.current();
    this.els.shuffle.setAttribute('aria-pressed', String(this.host.shuffle?.() ?? false));
    this.els.playing.textContent = now ? `Now playing: ${now.name}${now.folder ? `  ·  ${now.folder}` : ''}` : 'Nothing playing';
    const where = this.folders.length > 1 ? `${this.folders.length} folders` : this.folderLabel;
    this.els.status.textContent = this.tracks.length ? `${this.tracks.length} tracks in ${where}` : `No music found in ${where}`;
  }

  private renderTree(): void {
    const tree = folderTree(this.tracks);
    this.els.tree.innerHTML = '';
    for (const f of this.treeOrder()) {
      const node = tree.get(f)!, depth = f === '' ? 0 : f.split('/').length;
      const row = document.createElement('div');
      row.className = 'ab-node' + (f === this.folder ? ' selected' : '');
      row.setAttribute('role', 'treeitem');
      row.setAttribute('aria-selected', String(f === this.folder));
      if (node.children.length) row.setAttribute('aria-expanded', String(this.open.has(f)));
      if (row.style) row.style.paddingLeft = `${6 + depth * 14}px`;
      const tw = document.createElement('span'); tw.className = 'ab-twisty'; tw.textContent = node.children.length ? (this.open.has(f) ? '▾' : '▸') : '';
      tw.onclick = (e: MouseEvent) => { e.stopPropagation(); if (this.open.has(f)) this.open.delete(f); else this.open.add(f); this.renderTree(); };
      const label = document.createElement('span'); label.className = 'ab-label'; label.textContent = f === '' ? 'All music' : folderName(f);
      const count = document.createElement('span'); count.className = 'ab-count'; count.textContent = String(node.count);
      row.append(tw, label, count);
      row.onclick = () => this.pickFolder(f);
      row.ondblclick = () => { this.pickFolder(f); this.playFrom(0); };
      this.els.tree.append(row);
    }
  }

  private renderList(): void {
    const list = this.visible(), now = this.host.current();
    this.selected = Math.max(0, Math.min(this.selected, list.length - 1));
    this.els.head.textContent = `${this.folder === '' ? 'All music' : this.folder} · ${list.length} track${list.length === 1 ? '' : 's'}${this.query ? ` matching "${this.query}"` : ''}`;
    const box = this.els.list;
    box.innerHTML = '';
    if (!list.length) { const p = document.createElement('p'); p.className = 'ab-empty'; p.textContent = this.tracks.length ? 'No tracks match.' : 'Put audio files (mp3, flac, ogg, m4a, wav) in the mp3 folder beside the Player, or add a folder under Folders.'; box.append(p); this.renderDetail(null); return; }
    const LIMIT = 2000;
    list.slice(0, LIMIT).forEach((t, i) => {
      const row = document.createElement('div');
      const playing = !!now && now.path === t.path;
      row.className = 'ab-row' + (i === this.selected ? ' selected active' : '') + (playing ? ' playing' : '');
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(i === this.selected));
      const name = document.createElement('span'); name.className = 'ab-label'; name.textContent = (playing ? '▶ ' : '') + t.name;
      const path = document.createElement('span'); path.className = 'ab-path'; path.textContent = t.folder || '·';
      const size = document.createElement('span'); size.className = 'ab-size'; size.textContent = `${t.format.toUpperCase()} · ${sizeLabel(t.bytes)}`;
      row.append(name, path, size);
      row.onclick = () => { this.selected = i; this.renderList(); };
      row.ondblclick = () => this.playFrom(i);
      box.append(row);
    });
    if (list.length > LIMIT) { const p = document.createElement('p'); p.className = 'ab-empty'; p.textContent = `+ ${list.length - LIMIT} more: search or pick a folder to narrow the list.`; box.append(p); }
    box.querySelector('.ab-row.selected')?.scrollIntoView?.({ block: 'nearest' });
    this.renderDetail(list[this.selected] ?? null);
  }

  private renderDetail(t: MusicTrack | null): void {
    const d = this.els.detail;
    d.innerHTML = '';
    if (!t) return;
    const h = document.createElement('h2'); h.textContent = t.name;
    const facts = [['Folder', t.folder || `${this.folderLabel} (top level)`], ['File', t.path.slice(t.path.lastIndexOf('/') + 1)], ['Format', t.format.toUpperCase()], ['Size', sizeLabel(t.bytes)]];
    d.append(h);
    for (const [k, v] of facts) { const p = document.createElement('p'); p.textContent = `${k}: ${v}`; d.append(p); }
    const actions = document.createElement('div'); actions.className = 'ab-actions';
    const play = document.createElement('button'); play.type = 'button'; play.textContent = 'Play'; play.onclick = () => this.playFrom(this.selected);
    const folder = document.createElement('button'); folder.type = 'button'; folder.textContent = 'Play this folder';
    folder.onclick = () => { this.pickFolder(t.folder); this.playFrom(0); };
    actions.append(play, folder);
    d.append(actions);
  }
}
