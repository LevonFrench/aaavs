/** Shared interface skin. Inline installation also works in the native MPC host. */
export const interfaceTheme = `
:root {
  color-scheme: dark;
  --aa-bg:#101419; --aa-panel:#181e25; --aa-raised:#202832;
  --aa-control:#252f3b; --aa-border:#435162; --aa-text:#edf2f7;
  --aa-muted:#a6b3c4; --aa-dim:#9aa9ba; --aa-accent:#74c9e8;
  --aa-accent-bg:#203e4d; --aa-link:#9edff3;
  --fg:var(--aa-text); --dim:var(--aa-muted); --line:var(--aa-border); --accent:var(--aa-accent);
  font-family:'Segoe UI',system-ui,sans-serif;
}
body { color:var(--aa-text); }
button,input,select,textarea { font:inherit; }
button,a,input,select,textarea { -webkit-tap-highlight-color:transparent; }
:focus-visible { outline:2px solid var(--aa-accent); outline-offset:3px; }
input[type=range],input[type=checkbox] { accent-color:var(--aa-accent); }
input[type=checkbox] { width:18px; height:18px; flex:none; }
button { touch-action:manipulation; }
a { color:var(--aa-link); text-underline-offset:3px; }
button:disabled { cursor:default; }
::selection { background:var(--aa-accent-bg); color:var(--aa-text); }

/* Player and native shared overlays. The picture retains its black backing. */
body:has(#player-header) { background:var(--aa-bg); font:14px/1.45 'Segoe UI',system-ui,sans-serif; }
#player-header { flex-shrink:0; }
header#player-header {
  min-height:64px; padding:12px 24px; gap:24px;
  background:var(--aa-bg); border-bottom:1px solid #303b48;
}
#player-header strong { color:var(--aa-text); font-size:17px; font-weight:700; letter-spacing:.035em; }
#player-track { color:var(--aa-muted); font-size:14px; }
#player-studio { font-size:13px; font-weight:600; white-space:nowrap; }
#stage { min-height:160px; }
#transport {
  flex-shrink:0; padding:12px 24px 10px; background:var(--aa-panel);
  border-top:1px solid var(--aa-border);
}
/* One row of buttons (playback | presets | tools) that wraps when the window is narrow; status text, volume and time on a bar beneath. */
#transport .transport-row { display:flex; flex-wrap:wrap; align-items:center; gap:8px 14px; margin-top:10px; }
#transport .transport-group { gap:6px; min-width:0; align-items:center; }
#transport .transport-row .transport-group+.transport-group { padding-left:14px; border-left:1px solid var(--aa-border); }
#transport .transport-status { display:flex; align-items:center; gap:6px 18px; margin-top:8px; min-height:22px; }
#transport .transport-group[aria-label=Volume] { flex:none; color:var(--aa-muted); font-size:12px; }
#player-clock { flex:none; margin:0; color:var(--aa-text); font:13px/1.4 Consolas,monospace; }
#transport button,dialog button,dialog select,dialog input:not([type=checkbox]),
#management button,#management input,#management select,
#music button,#music input,#music select {
  color:var(--aa-text); background:var(--aa-control); border:1px solid var(--aa-border);
  border-radius:5px; padding:7px 11px; min-height:36px;
  transition:background-color .14s,border-color .14s;
}
#transport button:hover:not(:disabled),dialog button:hover:not(:disabled),
#management button:hover:not(:disabled),#music button:hover:not(:disabled) {
  background:#344352; border-color:#6b8097;
}
#transport button[aria-pressed=true],#management button[aria-pressed=true],#music button[aria-pressed=true] {
  color:#d8f4ff; background:var(--aa-accent-bg); border-color:#67b5d2;
}
#transport #player-open { background:var(--aa-accent); border-color:var(--aa-accent); color:#10212a; font-weight:650; }
#transport #player-open:hover { background:#9bdef4; }
#transport #player-play { min-width:72px; font-weight:650; }
#transport .transport-group[aria-label=Tools] button { background:transparent; font-size:12px; padding:7px 9px; }
#transport .transport-group[aria-label=Tools] button[aria-pressed=true] { background:var(--aa-accent-bg); }
#player-seek { display:block; height:16px; margin:0; cursor:pointer; }
#player-volume { width:90px; cursor:pointer; }
#player-notice { flex:1 1 0; min-width:0; margin:0; color:var(--aa-muted); font-size:12px; line-height:18px; min-height:18px; overflow-wrap:anywhere; }
#preset,#status,#timing {
  border:1px solid #405065; background:#101820ed; color:var(--aa-text);
  border-radius:5px; padding:7px 11px; font:13px/1.4 'Segoe UI',system-ui,sans-serif;
  box-sizing:border-box;
}
#preset { font-weight:600; letter-spacing:.01em; }
#timing { color:#c0d9e8; font-variant-numeric:tabular-nums; }
#status { bottom:52px; }

/* One browser treatment is used by preset management, setup building and music. */
#management,#music {
  background:var(--aa-panel); color:var(--aa-text); padding:16px;
  font:14px/1.45 'Segoe UI',system-ui,sans-serif; box-sizing:border-box;
}
#management>header,#music>header {
  position:sticky; top:-16px; z-index:6; background:var(--aa-panel);
  padding:0 0 12px; border-bottom:1px solid var(--aa-border); gap:8px;
}
#management h1,#music h1 { font-size:22px; font-weight:650; letter-spacing:-.025em; }
#management h2,#music h2 { font-size:16px; font-weight:600; }
#management h3,#music h3 { color:var(--aa-muted); font-size:13px; font-weight:600; }
#management .library-tools,#music .library-tools { gap:8px; margin:8px 0; }
#management .management-display { margin-top:4px; flex-shrink:0; }
#management .management-display>summary { cursor:pointer; color:var(--aa-muted); padding:5px 0; font-size:13px; }
#management .management-display>summary:hover { color:var(--aa-text); }
#management .management-display .display-tools { margin-top:4px; }
#management .aaavs-browser,#music .aaavs-browser { gap:8px; margin-top:8px; }
#management .ab-toolbar,#music .ab-toolbar,#management .ab-filters,#music .ab-filters { gap:8px; }
#management .ab-toolbar input[type=search],#music .ab-toolbar input[type=search] {
  background:var(--aa-bg); min-height:38px; padding:8px 12px;
}
#management .ab-panes,#music .ab-panes { gap:12px; }
#management .ab-tree,#management .ab-list,#management .ab-detail,
#music .ab-tree,#music .ab-list,#music .ab-detail {
  border-color:var(--aa-border); background:var(--aa-bg); border-radius:6px;
}
#management .ab-node,#music .ab-node { color:var(--aa-muted); }
#management .ab-node:hover,#music .ab-node:hover { background:var(--aa-raised); color:var(--aa-text); }
#management .ab-node.selected,#music .ab-node.selected {
  background:var(--aa-accent-bg); color:var(--aa-text); box-shadow:inset 3px 0 var(--aa-accent);
}
#management .ab-row,#music .ab-row {
  border-color:#2b3642; background:transparent; border-radius:0; min-height:0;
  padding-top:0; padding-bottom:0; color:var(--aa-text);
}
#management .ab-row.selected,#music .ab-row.selected { background:var(--aa-accent-bg); }
#management .ab-row.playing,#music .ab-row.playing { box-shadow:inset 3px 0 var(--aa-accent); }
#management .ab-path,#management .ab-size,#management .ab-count,
#music .ab-path,#music .ab-size,#music .ab-count { opacity:1; color:var(--aa-muted); }
#management .ab-badge,#music .ab-badge { border-color:var(--aa-border); color:#e6d396; border-radius:3px; }
#management .ab-detail,#music .ab-detail { padding:14px; }
#management .preset-file { font-size:12px; color:var(--aa-muted); overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
#management .preset-actions>summary { color:var(--aa-muted); cursor:pointer; padding:8px 0; font-size:12px; }
#management .setup-add { width:100%; margin:8px 0; border-color:var(--aa-accent); background:var(--aa-accent-bg); }
#management .setup-save-actions { display:flex; flex-wrap:wrap; gap:6px; position:sticky; top:-14px; z-index:2; background:var(--aa-bg); padding:10px 0; margin:8px 0; border-bottom:1px solid var(--aa-border); }
#management .setup-save-actions button:nth-child(-n+2) { flex:1 1 40%; border-color:var(--aa-accent); background:var(--aa-accent-bg); }
#management .setup-save-actions button:nth-child(n+3) { flex:1 1 auto; font-size:12px; padding:6px 8px; background:transparent; }
#management[data-mode="2"] .ab-detail { scroll-padding-top:135px; }
#management .ab-detail p,#music .ab-detail p { line-height:1.5; }
#management .ab-slot fieldset,#music .am-folders { border:1px solid var(--aa-border); border-radius:5px; padding:12px; }
#management .ab-slot legend { padding:0 6px; color:var(--aa-muted); }
#management .ab-slot label,#music .ab-detail label { gap:12px; margin:10px 0; }
#management footer { border-color:var(--aa-border); font-size:12px; color:var(--aa-muted); padding-top:8px; }
#management .ab-status,#music .ab-status { color:var(--aa-muted); }
#management .ab-notice,#music .ab-notice { color:var(--aa-text); }
#music .am-folder code { color:var(--aa-muted); }
#music.local-queue { display:flex; flex-direction:column; gap:8px; }
#music.local-queue[hidden] { display:none; }
#music.local-queue header { display:flex; align-items:center; justify-content:space-between; }
#music .queue-summary { color:var(--aa-muted); margin:8px 0 12px; }
#music .queue-track { display:block; width:100%; text-align:left; padding:14px; overflow-wrap:anywhere; }
#music .queue-track[aria-current=true] { border-color:var(--aa-accent); background:var(--aa-accent-bg); }
.aaavs-multiview-controls>button { position:sticky; top:0; z-index:2; padding:8px 12px; border:1px solid var(--aa-border); border-radius:5px; background:var(--aa-raised); color:var(--aa-text); font:inherit; min-height:36px; cursor:pointer; }
.aaavs-multiview-controls legend { color:var(--aa-accent); padding:0 6px; }
.aaavs-multiview-controls fieldset { border-radius:6px; }
.aaavs-multiview-controls>div { max-width:900px; margin:0 auto; }
.aaavs-multiview-controls>div>h2 { margin:12px 0 20px; font-size:24px; letter-spacing:-.025em; }
.aaavs-multiview-controls .mv-toggle { justify-content:flex-start; }
.aaavs-multiview-controls .mv-patterns { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:0 20px; }
.aaavs-multiview-controls>button { display:block; margin-right:max(0px,calc((100% - 900px)/2)); margin-left:auto; }
.aaavs-multiview-controls label:not(.mv-toggle)>input,.aaavs-multiview-controls label>select { width:min(54%,420px); min-width:0; }
.aaavs-multiview-controls input[type=checkbox] { width:18px; height:18px; min-height:18px; padding:0; }
.aaavs-multiview-controls p { color:var(--aa-muted); line-height:1.6; font-size:13px; }
@media(min-width:1000px) {
  #management[data-mode="2"] { position:fixed; inset:16px; z-index:30; border:1px solid var(--aa-border); border-radius:8px; }
  #management[data-mode="2"] .aaavs-browser .ab-panes { grid-template-columns:minmax(150px,190px) minmax(240px,1fr) minmax(380px,500px); }
}
@media(min-width:481px) and (max-width:999px) {
  #management[data-mode="2"] { position:fixed; inset:0; z-index:30; }
  #management[data-mode="2"] .aaavs-browser .ab-panes { height:calc(100dvh - 290px); min-height:360px; grid-template-columns:minmax(200px,.9fr) minmax(260px,1.1fr); grid-template-rows:minmax(0,1fr); }
  #management[data-mode="2"] .aaavs-browser .ab-detail { grid-column:auto; max-height:none; }
  #management[data-mode="2"] .aaavs-browser[data-pane=list] .ab-tree,#management[data-mode="2"] .aaavs-browser[data-pane=tree] .ab-listcol { display:none; }
  #management[data-mode="2"] .aaavs-browser .ab-back { display:inline-block; }
}
@media(max-width:480px) {
  #management .aaavs-browser[data-details=open] aside.ab-detail { position:fixed; inset:0; height:100dvh; max-height:none; z-index:40; padding:14px; }
  #management .ab-detail-close { position:sticky; top:-14px; z-index:4; width:100%; margin:0 0 10px; }
  #management .setup-save-actions { top:32px; }
}

/* Options are grouped without changing their IDs or settings contracts. */
dialog#player-options {
  width:min(720px,calc(100vw - 32px)); max-width:none; max-height:86dvh;
  padding:24px; border:1px solid var(--aa-border); border-radius:10px;
  color:var(--aa-text); background:var(--aa-panel); font:14px/1.45 'Segoe UI',system-ui,sans-serif;
  box-shadow:0 24px 80px #0009;
}
#player-options::backdrop { background:#070b10b8; }
#player-options h2 { font-size:24px; letter-spacing:-.025em; margin:0 0 20px; }
#player-options .options-header { display:flex; align-items:center; justify-content:space-between; gap:12px; position:sticky; top:-24px; z-index:2; padding:8px 0 12px; background:var(--aa-panel); border-bottom:1px solid var(--aa-border); }
#player-options .options-header h2 { margin:0; }
#player-options fieldset { margin:16px 0; border:1px solid var(--aa-border); border-radius:6px; padding:12px 16px; min-width:0; }
#player-options fieldset fieldset { display:flex; flex-wrap:wrap; gap:8px 20px; padding:8px 12px; }
#player-options fieldset fieldset label { flex:1 1 auto; gap:8px; margin:0; }
#player-options legend { padding:0 7px; color:var(--aa-accent); font-size:13px; font-weight:650; }
#player-options label { gap:16px; min-height:36px; margin:8px 0; }
#player-options select { max-width:55%; min-width:0; }
#player-options input[type=number] { width:110px; }
#player-options p { font-size:12px; color:var(--aa-muted); line-height:1.6; }
#player-options footer { border-top:1px solid var(--aa-border); padding-top:16px; margin-top:20px; }
#player-options footer button { min-width:90px; }
#player-options footer a { font-size:12px; }

/* Legacy Studio HUD and first-run guide use the same functional typography. */
body:has(#guideWrap) { font-family:'Segoe UI',system-ui,sans-serif; }
#hud { background:#101820ed; border-color:var(--aa-border); color:var(--aa-muted); border-radius:5px; font-size:13px; }
#hint { background:var(--aa-panel); color:var(--aa-muted); border-radius:5px; white-space:normal; text-align:center; width:max-content; max-width:calc(100vw - 32px); font-size:12px; line-height:1.8; }
#guideWrap { background:#070b10b8; backdrop-filter:none; }
#guide { background:var(--aa-panel); border-radius:8px; padding:24px; }
#guide h2 { font-size:22px; letter-spacing:.04em; text-transform:none; }
#guide .lead { font-size:15px; line-height:1.6; }
#guide h3 { letter-spacing:.04em; font-size:13px; }
#guide td { padding:6px 0; font-size:13px; }
#guide .warn { border-color:#a5824c; background:#30291d; }
#guide button.x { min-width:36px; min-height:36px; font-size:22px; }
#guide button.go { min-height:40px; color:#10212a; letter-spacing:0; }
#sharedPlayer { font:13px/1.5 'Segoe UI',system-ui,sans-serif; }

@media(max-width:1489px) {
  /* Too narrow for one row: the tools take their own line, without the divider. */
  #transport .transport-row .transport-group[aria-label=Tools] { flex-basis:100%; padding-left:0; border-left:0; }
}
@media(max-width:899px) {
  #management,#music { position:fixed; inset:0; z-index:30; }
  #management>header,#management>footer,#music>header,#music>footer { flex-shrink:0; }
}
@media(min-width:481px) and (max-width:899px) {
  #management>div.aaavs-browser,#music>div.aaavs-browser { flex:none; }
  #management .aaavs-browser .ab-panes,#music .aaavs-browser .ab-panes { flex:none; height:min(540px,64dvh); min-height:420px; grid-template-rows:minmax(180px,1fr) minmax(160px,200px); }
  #management .aaavs-browser .ab-detail,#music .aaavs-browser .ab-detail { max-height:none; }
}
@media(max-width:480px) {
  #music>div.aaavs-browser { flex:none; }
  #music .ab-top { flex:none; margin-bottom:12px; }
  #music .ab-tree { height:auto; min-height:60px; max-height:150px; }
  #music .aaavs-browser .ab-list { flex:0 1 auto; height:auto; min-height:56px; max-height:min(44dvh,360px); }
  #music .ab-row { height:auto; min-height:56px; padding:8px; }
  #music .ab-panes .ab-detail { display:block; position:static; max-height:none; margin-top:12px; }
}
@media(max-width:700px) {
  header#player-header { min-height:60px; padding:10px 14px; gap:12px; flex-wrap:wrap; }
  #player-header strong { font-size:15px; }
  #player-track { order:3; flex-basis:100%; font-size:13px; }
  #player-studio { margin-left:auto; }
  #transport { padding:10px 12px; max-height:56dvh; overflow:auto; }
  #transport .transport-row { gap:10px; }
  #transport .transport-row .transport-group { flex-basis:100%; padding-left:0; border-left:0; }
  #transport button { min-height:40px; }
  #transport .transport-group[aria-label=Tools] button { flex:1 0 auto; min-height:40px; }
  #management,#music { padding:12px; }
  #management,#music { position:fixed; inset:0; z-index:30; }
  #management>header,#music>header { top:-12px; padding-bottom:12px; }
  #management h1,#music h1 { font-size:20px; }
  #management .ab-row,#music .ab-row { padding-top:4px; padding-bottom:4px; }
  #management .management-display .display-tools { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); }
  #management .management-display .display-tools>strong { display:none; }
  #management .display-tools label { flex-direction:column; align-items:stretch; font-size:12px; }
  #player-options { padding:18px; }
  #player-options label { align-items:flex-start; }
  #player-options select { max-width:52%; }
  #player-options fieldset { padding:10px; }
}
@media(pointer:coarse) {
  #transport button,#management button:not(.ab-row),#music button:not(.ab-row),#player-options button { min-height:44px; }
}
@media(prefers-reduced-motion:reduce) {
  #transport button,#management button,#music button,#preset,#status,#timing { transition:none; }
}
`;

if (typeof document !== 'undefined' && typeof document.getElementById === 'function'
    && document.head?.append && !document.getElementById('aaavs-interface-theme')) {
  const style = document.createElement('style');
  style.id = 'aaavs-interface-theme';
  style.textContent = interfaceTheme;
  document.head.append(style);
}
