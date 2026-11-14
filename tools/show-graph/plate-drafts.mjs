// Show graph engine phase 4: writes MAGI, Battery and Stage design graphs under docs/design/show-graph/graphs/.
// Reuses structural node/link/frame records from src/graph/schema.ts with the proposed sibling PlateGraph
// header (docs/design/SHOW-GRAPH-ENGINE.md §3: lane, show, requires). Every node kind and every linked socket is
// checked against the node catalogue (docs/design/show-graph/catalogue.js); `portRefs` maps node ids to the port code they rebuild.
// These are phase 4 design data: nothing compiles them to the show worker yet (phase 5).
//
//   node tools/show-graph/plate-drafts.mjs       regenerate the design JSON
//   node tools/run-show-graph-phase4-check.mjs   validate saved data and negative fixtures
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { assertPlate } from './plate-validation.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'docs', 'design', 'show-graph', 'graphs');
const win = {};
vm.runInNewContext(readFileSync(join(ROOT, 'docs', 'design', 'show-graph', 'catalogue.js'), 'utf8'), { window: win });
const CAT = win.SHOW_GRAPH_CATALOGUE.kinds;
const sockName = (s) => s.split(':')[0];

/** A small builder: nodes in columns (x from the column, y stacked by declared height), links 'node.socket' → 'node.socket'. */
function plate(meta) {
  const nodes = [], links = [], frames = [], refs = {}, colY = {};
  const COLX = [0, 290, 580, 880, 1200, 1500];
  const api = {
    n(col, id, kind, { inputs = {}, props = {}, label, h = 34, open = false, ref } = {}) {
      const y = colY[col] ?? 0;
      colY[col] = y + h + 14;
      nodes.push({ id, kind, ...(label ? { label } : {}), x: COLX[col], y, ...(open ? {} : { collapsed: true }), inputs, props });
      if (ref) refs[id] = ref;
      return id;
    },
    gap(col, px) { colY[col] = (colY[col] ?? 0) + px; },
    l(from, to) { const [fn, ...fs] = from.split('.'); const [tn, ...ts] = to.split('.'); links.push({ from: { node: fn, socket: fs.join('.') }, to: { node: tn, socket: ts.join('.') } }); },
    frame(id, label, col0, col1, note) { frames.push({ id, label, col0, col1, ...(note ? { note } : {}) }); },
    build() {
      // frames span whole columns: their boxes come from the nodes they hold
      const fr = frames.map((f) => {
        const inside = nodes.filter((n) => n.x >= COLX[f.col0] && n.x <= COLX[f.col1]);
        const y0 = Math.min(...inside.map((n) => n.y)) - 34, y1 = Math.max(...inside.map((n) => n.y)) + 60;
        return { id: f.id, label: f.label, x: COLX[f.col0] - 14, y: y0, w: COLX[f.col1] - COLX[f.col0] + 268, h: y1 - y0, ...(f.note ? { note: f.note } : {}) };
      });
      return { ...meta.head, nodes, links, frames: fr, view: { x: 0, y: 0, zoom: 0.5 }, meta: { draft: true, portRefs: refs, proposedSchema: 'plate-graph-v1', runtimeCompiled: false } };
    },
  };
  return api;
}

const head = (name, plateInfo, req) => ({
  version: 1, name, seed: 1, lane: 'show',
  show: { version: 1, kind: 'plate', plate: { ...plateInfo, attribution: `bizarro/evangelion app/src/scenes/${name}.ts (MIT, see THIRD-PARTY-NERV.txt)`, replaces: `nerv:${name}` } },
  requires: { fonts: ['Plex', 'Cormorant', 'ShowJPSans', 'ShowJPSerif'], features: ['kit:nerv'], shaders: name === 'magi' ? ['makeHexGround', 'makeScanPass'] : ['makeBatteryComp'], budgets: { maxNodes: 160, maxLayers: 2, maxFrameTargets: 8, maxHistorySeconds: 0 }, ...req },
});

// ============================================================================================================== magi
function magi() {
  const p = plate({ head: head('magi', { id: 'magi', title: 'MAGI SYSTEM', jp: 'マギ・システム 審議', home: [2, 7], barOff: 2 }) });
  const { n, l, frame } = p;
  // signals
  n(0, 'clock', 'signal:plate-clock', { ref: 'magi.ts:89' });
  n(0, 'beats', 'signal:beat-clock');
  n(0, 'feat', 'signal:song-feature', { ref: 'magi.ts:92' });
  n(0, 'hitKick', 'signal:hit', { inputs: { halfLife: 0.12 }, props: { class: 'kick' } });
  n(0, 'hitClap', 'signal:hit', { inputs: { halfLife: 0.10 }, props: { class: 'snare' } });
  n(0, 'duck', 'signal:duck', { inputs: { weight: 1 } });
  n(0, 'mel', 'signal:mel', { inputs: { b0: 0, b1: 63 } });
  n(0, 'wave', 'signal:waveform');
  n(0, 'track', 'text:track-info', { ref: 'show-text.ts:27' });
  // events: who votes how
  n(1, 'kicks', 'event:onsets', { inputs: { minStrength: 0.35, pad0: 0.02 }, props: { class: 'kick' }, ref: 'magi.ts:58-66' });
  n(1, 'claps', 'event:onsets', { inputs: { minStrength: 0, pad0: 0.1 }, props: { class: 'snare' } });
  n(1, 'hats', 'event:onsets', { props: { class: 'hat' } });
  n(1, 'tagClap', 'event:coincide', { inputs: { within: 0.05 }, props: { tag: 'clap' }, open: true, h: 112 });
  n(1, 'gap', 'event:exclude-near', { inputs: { within: 0.03 } });
  n(1, 'rr', 'event:cycle', { inputs: { n: 3 }, props: { field: 'unit' } });
  n(1, 'ok', 'event:map', { props: { set: { ok: 't >= uni || !clap' } }, open: true, h: 86 });
  n(1, 'all3', 'event:emit', { inputs: { count: 3 }, props: { payload: { ok: true, all: true }, field: 'unit' } });
  n(1, 'votes', 'event:merge', { ref: 'magi.ts:58-78' });
  n(1, 'voteN', 'event:count');
  n(1, 'hatN', 'event:count');
  n(1, 'rows', 'event:rows', { props: { templates: 'system log', preRows: 30 }, ref: 'magi.ts:75' });
  // story and math
  n(2, 'story', 'story:timeline', { props: { beats: [{ id: 'deliberating', at: { start: true } }, { id: 'unanimous', at: { bar: 6 } }] }, open: true, h: 150, ref: 'magi.ts:58' });
  n(2, 'tally', 'story:tally', { inputs: { units: 3 }, open: true, h: 190 });
  n(2, 'resText', 'text:switch', { props: { cases: ['審議中 DELIBERATING', '承認 APPROVED 2/3', '否決 REJECTED 2/3', '可決 PASSED UNANIMOUS'] }, ref: 'magi.ts:133-146' });
  n(2, 'query', 'math:format', { props: { format: 'QUERY {v:03}' } });
  n(2, 'groundK', 'math:expr', { props: { expr: '0.6 * duck + 0.4 * kick' }, ref: 'magi.ts:96' });
  n(2, 'scale', 'math:expr', { props: { expr: '1 + 0.02 * duck' } });
  n(2, 'remain', 'math:expr', { props: { expr: 'max(0, uni - t)' } });
  n(2, 'prog', 'math:progress');
  n(2, 'power', 'hud:power', { ref: 'magi.ts:101' });
  n(2, 'tick', 'text:template', { props: { template: 'MAGI DELIBERATION IN PROGRESS // MELCHIOR·1 BALTHASAR·2 CASPER·3 // AUDIO QUERY: {file} // 審議中 // PRIORITY AAA' }, ref: 'magi.ts:113' });
  n(2, 'flash', 'math:expr', { props: { expr: 'clap * 0.12' }, ref: 'magi.ts:326-331' });
  // HUD (draw)
  const hud = [
    n(3, 'header', 'hud:header-strip', { props: { no: '02', en: 'MAGI SYSTEM' }, ref: 'magi.ts:113' }),
    n(3, 'panelMagi', 'hud:panel', { props: { title: 'MAGI', jp: '三賢者', rect: [424, 120, 1072, 782], cut: 22 }, ref: 'magi.ts:117' }),
    n(3, 'boxCase', 'hud:box', { props: { text: '提訴' } }),
    n(3, 'meta', 'hud:meta'),
    n(3, 'resBox', 'hud:box', { label: 'Resolution', ref: 'magi.ts:133-146' }),
    n(3, 'conduit', 'hud:conduit'),
    n(3, 'title', 'hud:condensed', { props: { text: 'MAGI', sx: 0.6 }, ref: 'magi.ts:171' }),
    n(3, 'proc', 'group:magi-processor', { label: 'MAGI processor ×3', props: { units: ['MELCHIOR·1', 'BALTHASAR·2', 'CASPER·3'] } }),
    n(3, 'spec', 'hud:spectrum-bars', { props: { title: 'INPUT ROUTING' }, ref: 'magi.ts:183' }),
    n(3, 'log', 'hud:event-log', { props: { title: 'SYSTEM LOG' }, ref: 'magi.ts:210' }),
    n(3, 'scope', 'hud:scope', { props: { title: 'INPUT SIGNAL' }, ref: 'magi.ts:231' }),
    n(3, 'tallyHud', 'hud:vote-tally', { props: { title: 'VOTE TALLY' }, ref: 'magi.ts:261' }),
    n(3, 'load', 'hud:meter-bank', { props: { title: 'PROCESSOR LOAD' }, ref: 'magi.ts:293' }),
    n(3, 'cd', 'hud:countdown', { props: { title: 'DELIBERATION' }, open: true, h: 120, ref: 'magi.ts:307-317' }),
  ];
  // GPU
  n(4, 'layer', 'comp:layer', { open: true, h: 80, ref: 'magi.ts:47' });
  p.gap(4, 40);
  n(4, 'ground', 'shader:glsl', { label: 'Hex ground', props: { source: 'makeHexGround(38)', a: 0.055 }, ref: 'magi.ts:95-97' });
  n(4, 'blend', 'comp:blend', { props: { mode: 'normal' } });
  n(4, 'crt', 'shader:glsl', { label: 'CRT scan', props: { source: 'makeScanPass()', amount: 0.24, blend: 'multiply-dst' } });
  n(5, 'out', 'plate:output', { inputs: { bloom: 0.6, bloomThreshold: 0.62, halation: 0.08, vignette: 0.42, grain: 0.05 }, open: true, h: 300, ref: 'magi.ts:326-331' });

  // the vote (design §3.2)
  l('kicks.events', 'tagClap.a'); l('claps.events', 'tagClap.b'); l('tagClap.events', 'gap.events'); l('story.at.unanimous', 'gap.near');
  l('gap.events', 'rr.events'); l('rr.events', 'ok.events'); l('story.at.unanimous', 'ok.uni'); l('story.at.unanimous', 'all3.at');
  l('ok.events', 'votes.in.0'); l('all3.events', 'votes.in.1'); l('votes.events', 'tally.votes'); l('votes.events', 'voteN.events');
  l('hats.events', 'hatN.events'); l('hats.events', 'rows.in.0'); l('votes.events', 'rows.in.1');
  // signals into story/math
  l('tally.majority', 'resText.i'); l('voteN.n', 'query.v'); l('duck.value', 'groundK.duck'); l('hitKick.value', 'groundK.kick');
  l('duck.value', 'scale.duck'); l('story.at.unanimous', 'remain.uni'); l('clock.t', 'remain.t');
  l('clock.t', 'prog.x'); l('clock.start', 'prog.a'); l('story.at.unanimous', 'prog.b');
  l('clock.lt', 'power.lt'); l('clock.frame', 'power.frame'); l('track.file', 'tick.file'); l('hitClap.value', 'flash.clap');
  // HUD inputs
  l('power.g0', 'header.alpha'); l('tick.out', 'header.tick'); l('power.g1', 'panelMagi.alpha'); l('query.out', 'meta.v5');
  l('resText.text', 'resBox.text'); l('resText.color', 'resBox.color'); l('hitClap.value', 'resBox.flash');
  l('clock.t', 'conduit.t'); l('hitKick.value', 'conduit.glow'); l('scale.out', 'title.scale');
  l('mel.frame', 'proc.mel'); l('tally.u0', 'proc.u0'); l('tally.u1', 'proc.u1'); l('tally.u2', 'proc.u2');
  l('mel.frame', 'spec.audio'); l('feat.rms', 'spec.rms'); l('rows.rows', 'log.rows'); l('wave.wave', 'scope.wave'); l('feat.rms', 'scope.rms');
  l('votes.events', 'tallyHud.votes'); l('tally.approve', 'tallyHud.approve'); l('tally.reject', 'tallyHud.reject');
  l('mel.frame', 'load.audio'); l('hitKick.value', 'load.boost'); l('remain.out', 'cd.remain'); l('prog.out', 'cd.progress');
  hud.forEach((id, i) => l(`${id}.draw`, `layer.draws.${i}`));
  // GPU chain
  l('groundK.out', 'ground.k'); l('hatN.n', 'ground.seed'); l('clock.t', 'ground.t');
  l('ground.frame', 'blend.a'); l('layer.frame', 'blend.b'); l('blend.frame', 'crt.target'); l('crt.frame', 'out.frame'); l('flash.out', 'out.flash');

  frame('f-sig', 'Signals', 0, 0, 'what the music is doing now'); frame('f-ev', 'Events · who votes how', 1, 1, 'resolved once per plate window (load)');
  frame('f-story', 'Story & math', 2, 2, 'deliberating → unanimous on bar 6'); frame('f-hud', 'HUD · drawn once per frame', 3, 3, 'the port\'s own helpers, Canvas2D');
  frame('f-gpu', 'GPU', 4, 5, 'ground → HUD → CRT → post');
  return p.build();
}

// ============================================================================================================== battery
function battery() {
  const p = plate({ head: head('battery', { id: 'battery', title: 'INTERNAL BATTERY', jp: '内部電源', home: [29, 35], barOff: 2 }) });
  const { n, l, frame } = p;
  n(0, 'clock', 'signal:plate-clock', { ref: 'battery.ts:92' });
  n(0, 'beats', 'signal:beat-clock');
  n(0, 'feat', 'signal:song-feature');
  n(0, 'hitKick', 'signal:hit', { inputs: { halfLife: 0.08 }, props: { class: 'kick' } });
  n(0, 'hitSnare', 'signal:hit', { inputs: { halfLife: 0.06 }, props: { class: 'snare' } });
  n(0, 'bass', 'signal:bass-pitch');
  n(0, 'duck', 'signal:duck', { inputs: { weight: 1 } });
  n(0, 'track', 'text:track-info');
  // events
  n(1, 'kicks', 'event:onsets', { inputs: { minStrength: 0.3 }, props: { class: 'kick', from: 'cut + 0.01', to: 'bar 34 - 0.08' }, ref: 'battery.ts:55-70' });
  n(1, 'chops', 'event:peaks', { inputs: { thr: 0.5, gap: 0.2 }, props: { signal: 'vocal' }, open: true, h: 120, ref: 'battery-kit.ts vocalChops' });
  n(1, 'snares', 'event:onsets', { inputs: { minStrength: 0.3 }, props: { class: 'snare' } });
  n(1, 'hats', 'event:onsets', { props: { class: 'hat' } });
  n(1, 'cut', 'event:first', { label: 'First kick (cut)', props: { else: 'bar 30' } });
  n(1, 'kicksAll', 'event:onsets', { label: 'Kicks (whole plate)', props: { class: 'kick' } });
  n(1, 'hitAt', 'event:first', { label: 'First kick after zero (hit)', inputs: { min: 0.3 } });
  n(1, 'snN', 'event:count');
  n(1, 'hatN', 'event:count');
  n(1, 'warnRows', 'event:rows', { props: { templates: 'warnings', from: 'chops' }, ref: 'battery.ts:31,70' });
  // story and math
  n(2, 'story', 'story:timeline', { props: { beats: [
    { id: 'external', at: { start: true } }, { id: 'cut', at: { input: 'cut' } }, { id: 'racing', at: { bar: 31 } }, { id: 'roll', at: { bar: 32 } },
    { id: 'heat', at: { bar: 33, offset: -0.2 } }, { id: 'zero', at: { bar: 34 } }, { id: 'hit', at: { input: 'hit' } }, { id: 'off', at: { end: true } }] }, open: true, h: 200, ref: 'battery.ts:45-70' });
  n(2, 'discharge', 'math:accumulate', { inputs: { attack: 0.07, curve: 0.72, exp: 1.9 }, open: true, h: 190, ref: 'battery.ts:78-88' });
  n(2, 'remain', 'math:expr', { props: { expr: '300 * (1 - drain)' } });
  n(2, 'rate', 'math:derivative', { inputs: { h: 0.25 } });
  n(2, 'remainText', 'math:format', { props: { format: 'mm:ss:cc' } });
  n(2, 'alarm', 'math:expr', { props: { expr: 'racing ? 0.4 + 0.6 * chop : 0' } });
  n(2, 'heat', 'math:progress');
  n(2, 'glitch', 'math:expr', { props: { expr: 'chop * (1 - zero)' } });
  n(2, 'oc', 'math:mix-colour', { label: 'Frame colour', props: { a: 'orange', b: 'red' } });
  n(2, 'dgc', 'math:mix-colour', { label: 'Digit colour', props: { a: 'amber', b: 'red' } });
  n(2, 'power', 'hud:power', { ref: 'battery.ts:112' });
  // HUD
  const hud = [
    n(3, 'header', 'hud:header-strip', { props: { no: '07', en: 'INTERNAL BATTERY' }, ref: 'battery.ts:130' }),
    n(3, 'timer', 'group:activity-timer', { label: 'Activity timer', props: { parts: ['panel', 'hazard ×2', 'chips', 'seven-seg', 'brackets', 'mode row', 'remaining meter'] }, ref: 'battery.ts:185-289' }),
    n(3, 'umb', 'kit:nerv.umbilical', { ref: 'battery.ts:293-298' }),
    n(3, 'cells', 'hud:cell-meter', { label: 'Cell meter ×3', ref: 'battery.ts:144' }),
    n(3, 'gauge', 'hud:gauge', { label: 'Bass voltmeter' }),
    n(3, 'kw', 'hud:seven-seg', { label: 'Output kW' }),
    n(3, 'trace', 'hud:trace', { label: 'Drum load' }),
    n(3, 'warn', 'hud:warning-box', { props: { word: 'WARNING' } }),
    n(3, 'list', 'hud:event-list', { props: { title: 'alerts' }, ref: 'battery.ts:150' }),
    n(3, 'plot', 'hud:timeline-plot', { props: { title: 'discharge log' }, ref: 'battery.ts:152' }),
    n(3, 'banner', 'hud:banner', { props: { text: 'ACTIVITY LIMIT' } }),
  ];
  n(4, 'layer', 'comp:layer', { open: true, h: 80 });
  p.gap(4, 40);
  n(4, 'comp', 'shader:glsl', { label: 'Battery composite', props: { source: 'makeBatteryComp(L)', uGround: 0.05 }, open: true, h: 180, ref: 'battery.ts:44,169-170' });
  n(5, 'bloomSw', 'signal:switch', { label: 'Bloom on hit', props: { cases: [0.62, 0.32] } });
  n(5, 'out', 'plate:output', { inputs: { halation: 0.1, vignette: 0.42, grain: 0.05 }, open: true, h: 300, ref: 'battery.ts:174-180' });

  l('kicksAll.events', 'cut.events'); l('cut.t', 'story.cut'); l('kicksAll.events', 'hitAt.events'); l('story.at.zero', 'hitAt.from'); l('hitAt.t', 'story.hit'); l('kicks.events', 'discharge.events'); l('story.at.cut', 'discharge.from'); l('story.at.zero', 'discharge.to');
  l('discharge.out', 'remain.drain'); l('remain.out', 'rate.v'); l('remain.out', 'remainText.v'); l('story.state', 'alarm.racing'); l('chops.events', 'alarm.chop');
  l('clock.t', 'heat.x'); l('story.at.heat', 'heat.a'); l('story.at.zero', 'heat.b'); l('chops.events', 'glitch.chop'); l('story.at.zero', 'glitch.zero');
  l('heat.out', 'oc.k'); l('discharge.out', 'dgc.k'); l('snares.events', 'snN.events'); l('hats.events', 'hatN.events'); l('chops.events', 'warnRows.in.0');
  l('clock.lt', 'power.lt'); l('clock.frame', 'power.frame'); l('story.at.zero', 'power.offAt');
  l('power.g0', 'header.alpha'); l('oc.out', 'header.color');
  l('remainText.out', 'timer.digits'); l('snN.n', 'timer.hazard'); l('chops.events', 'timer.brackets'); l('dgc.out', 'timer.color'); l('alarm.out', 'timer.alarm');
  l('story.at.cut', 'umb.cutAt'); l('hitKick.value', 'umb.kick'); l('feat.bass', 'umb.bass'); l('duck.value', 'umb.duck');
  l('discharge.out', 'cells.v'); l('hitKick.value', 'cells.flash'); l('bass.hz', 'gauge.v'); l('rate.out', 'kw.value');
  l('feat.drums', 'trace.v'); l('alarm.out', 'warn.blink'); l('snN.n', 'warn.phase'); l('warnRows.rows', 'list.rows');
  l('feat.rms', 'plot.bars'); l('feat.vocal', 'plot.line'); l('kicks.events', 'plot.marks'); l('discharge.out', 'plot.curve'); l('alarm.out', 'banner.blink');
  hud.forEach((id, i) => l(`${id}.draw`, `layer.draws.${i}`));
  l('layer.frame', 'comp.target'); l('glitch.out', 'comp.uGlitch'); l('alarm.out', 'comp.uAlarm'); l('power.g6', 'comp.uPower'); l('hitKick.value', 'comp.uKick');
  l('heat.out', 'comp.uGroundCol'); l('comp.frame', 'out.frame'); l('story.state', 'bloomSw.v'); l('bloomSw.out', 'out.bloom');

  frame('f-sig', 'Signals', 0, 0); frame('f-ev', 'Events', 1, 1, 'kicks, vocal chops, claps'); frame('f-story', 'Story & discharge', 2, 2, 'external → cut → racing → zero → hit');
  frame('f-hud', 'HUD · drawn once per frame', 3, 3); frame('f-gpu', 'GPU', 4, 5);
  return p.build();
}

// Phase 4 refines the phase 0 drafts without changing their visual/engine implementations.
const addLink = (g, a, b) => { const split = (s) => { const [node, ...socket] = s.split('.'); return { node, socket: socket.join('.') }; }; g.links.push({ from: split(a), to: split(b) }); };
const addNode = (g, id, kind, col, row, props = {}, inputs = {}) => { const n = { id, kind, x: [0,290,580,880,1200,1500][col], y: row * 62, collapsed: true, props, inputs }; g.nodes.push(n); return n; };
const groupPort = (name, type, targets, label = name) => ({ name, type, label, drivable: type === 'signal', targets });
const target = (node, socket) => ({ node, socket });
function magiGroup() {
  const units = ['MELCHIOR·1', 'BALTHASAR·2', 'CASPER·3'];
  const positions = [[1044, 628, 400, 222], [760, 184, 400, 222], [476, 628, 400, 222]];
  const nodes = units.map((name, i) => ({ id: `u${i}`, kind: 'kit:nerv.magi-processor', x: 0, y: i * 170, inputs: {}, props: { name, unit: i, rect: positions[i], bands: [[0,20], [21,42], [43,63]][i], recipe: 'src/shows/nerv/magi.ts block()', parts: ['chamfer body', 'native name strip', 'hex-cell spectrum', 'last vote', 'vote flash'] } }));
  nodes.push({ id: 'merge', kind: 'draw:merge', x: 290, y: 0, inputs: {}, props: {} });
  return { id: 'magi-processor', name: 'MAGI processors ×3', version: 1,
    interface: { inputs: [groupPort('mel', 'audio', units.map((_,i) => target(`u${i}`, 'mel'))), ...units.map((_,i) => groupPort(`u${i}`, 'signal', [target(`u${i}`, 'state')])), ...units.map((_,i) => groupPort(`alpha${i}`, 'signal', [target(`u${i}`, 'alpha')])), groupPort('t', 'signal', units.map((_,i) => target(`u${i}`, 't'))), groupPort('kick', 'signal', units.map((_,i) => target(`u${i}`, 'kick')))], outputs: [{ name:'draw', type:'draw', label:'Ordered processors', source:target('merge','draw') }] },
    nodes, links: units.map((_, i) => ({ from:target(`u${i}`, 'draw'), to:target('merge', `in.${i}`) })), frames: [] };
}
function timerGroup() {
  const names = { digits:'text', hazard:'signal', brackets:'trigger', color:'color', alarm:'signal', t:'signal', cut:'signal', zero:'signal', hit:'signal', racing:'signal', kick:'signal', duck:'signal', heat:'signal', power:'signal' };
  return { id:'activity-timer', name:'Activity limit timer', version:1,
    interface: { inputs:Object.entries(names).map(([name,type]) => groupPort(name,type,[target('detail',name)])), outputs:[{ name:'draw', type:'draw', label:'Timer draw', source:target('detail','draw') }] },
    nodes:[{ id:'detail', kind:'kit:nerv.activity-timer', x:0,y:0,inputs:{},props:{ recipe:'src/shows/nerv/battery.ts timer()', rect:[380,128,1160,562], parts:['chamfer panel','hazard bands ×2','native status text','internal/external chips','seven-seg digits + ghosts','vocal-chop brackets','mode row','remaining meter'], preservePortConstants:true } }], links:[],frames:[] };
}
function declarations(g) {
  // Dynamic math/template/shader ports are explicit typed declarations; no arbitrary name bypass.
  for (const n of g.nodes) {
    const k = CAT[n.kind]; if (!k?.dynamicIns || n.kind === 'story:timeline') continue;
    const declared = new Set(k.ins.map(sockName)), types = {};
    for (const l of g.links.filter((l) => l.to.node === n.id)) if (!declared.has(l.to.socket)) {
      const source = g.nodes.find((p) => p.id === l.from.node);
      const staticSocket = CAT[source.kind]?.outs.find((p) => sockName(p) === l.from.socket);
      types[l.to.socket] = staticSocket?.split(':')[1] || (source.kind === 'story:timeline' ? 'signal' : undefined);
    }
    n.props.socketTypes = { ins: types };
  }
  for (const f of g.frames) {
    const inside = g.nodes.filter((n) => n.x >= f.x && n.x < f.x + f.w);
    if (inside.length) { f.y = Math.min(...inside.map(n => n.y)) - 34; f.h = Math.max(...inside.map(n => n.y)) + 180 - f.y; }
  }
  g.nodes.find(n => n.id === 'out').props.flashMode = 'limit';
  g.meta.proposedSchema = 'plate-graph-v1'; g.meta.runtimeCompiled = false;
  return g;
}
function refineMagi(g) {
  g.groups = [magiGroup()];
  g.meta.provenance = { draftCommit:'f4c163018f147dea3252bb33909b3d32f2eb304f', rootNodes:51, rootLinks:77 };
  for (const [a,b] of [['power.g1','proc.alpha0'],['power.g2','proc.alpha1'],['power.g3','proc.alpha2'],['clock.t','proc.t'],['hitKick.value','proc.kick']]) addLink(g,a,b);
  g.nodes.find((n) => n.id === 'hats').inputs.pad0 = 2;
  const flash=g.nodes.find(n=>n.id==='flash');
  flash.props.expr='0.45*exp(-lt/0.09)+(t>=uni ? 0.3*pulse(t,uni,0.08) : 0)';
  g.links=g.links.filter(l=>l.to.node!=='flash');
  for(const [a,b] of [['clock.lt','flash.lt'],['clock.t','flash.t'],['story.at.unanimous','flash.uni']])addLink(g,a,b);
  addNode(g,'postCa','math:expr',5,6,{expr:'0.8+2.2*clap+3*exp(-lt/0.12)+(t>=uni ? 2.5*pulse(t,uni,0.12) : 0)'});
  for(const [a,b] of [['hitClap.value','postCa.clap'],['clock.lt','postCa.lt'],['clock.t','postCa.t'],['story.at.unanimous','postCa.uni'],['postCa.out','out.ca']])addLink(g,a,b);
  addNode(g,'postZoom','math:expr',5,7,{expr:'1+0.035*exp(-lt/0.15)+0.004*duck'});
  for(const [a,b] of [['clock.lt','postZoom.lt'],['duck.value','postZoom.duck'],['postZoom.out','out.zoom']])addLink(g,a,b);
  g.meta.corrections=['declared processor group interface and body','processor power gates wired','port opening/unanimous flash, aberration and zoom formulas restored'];
  return declarations(g);
}
function refineBattery(g) {
  g.groups = [timerGroup()];
  g.meta.provenance = { draftCommit:'f4c163018f147dea3252bb33909b3d32f2eb304f', rootNodes:44, rootLinks:70 };
  const by = Object.fromEntries(g.nodes.map((n) => [n.id,n]));
  by.kicks.props = { class:'kick' }; // Bounds are links, not unresolved strings referring to the same query.
  by.cut.inputs.min = 0.5; by.cut.props = { comparison:'strict-greater' };
  by.hitAt.inputs.min = 0.8; by.hitAt.props = { comparison:'strict-greater' };
  addNode(g,'cutFrom','math:expr',1,14,{expr:'cut + 0.01'}); addLink(g,'story.at.cut','cutFrom.cut'); addLink(g,'cutFrom.out','kicks.from');
  addNode(g,'cutTo','math:expr',1,15,{expr:'zero - 0.08'}); addLink(g,'story.at.zero','cutTo.zero'); addLink(g,'cutTo.out','kicks.to');
  addNode(g,'cutUntil','math:expr',1,16,{expr:'start + 1.2'}); addLink(g,'clock.start','cutUntil.start'); addLink(g,'cutUntil.out','cut.to'); addLink(g,'clock.start','cut.from');
  addNode(g,'cutFallback','math:expr',1,17,{expr:'start + 0.45'}); addLink(g,'clock.start','cutFallback.start'); addLink(g,'cutFallback.out','cut.else');
  addNode(g,'hitFrom','math:expr',1,18,{expr:'zero + 0.6'}); addLink(g,'story.at.zero','hitFrom.zero');
  g.links = g.links.filter((l) => !(l.to.node === 'hitAt' && l.to.socket === 'from')); addLink(g,'hitFrom.out','hitAt.from');
  addNode(g,'hitUntil','math:expr',1,19,{expr:'end - 0.15'}); addLink(g,'clock.end','hitUntil.end'); addLink(g,'hitUntil.out','hitAt.to');
  addNode(g,'hitFallback','math:expr',1,20,{expr:'zero + 1.2'}); addLink(g,'story.at.zero','hitFallback.zero'); addLink(g,'hitFallback.out','hitAt.else');
  addNode(g,'chopLast','event:last',2,15); addLink(g,'chops.events','chopLast.events');
  addNode(g,'chopPulse','math:decay',2,16,{}, {hl:0.07}); addLink(g,'chopLast.t','chopPulse.t0');
  addNode(g,'roll','math:progress',2,17,{curve:'smoothstep'}); addLink(g,'clock.t','roll.x'); addLink(g,'story.at.roll','roll.a'); addLink(g,'story.at.zero','roll.b');
  g.links = g.links.filter((l) => !(l.to.node === 'alarm' || l.to.node === 'glitch'));
  by.alarm.props.expr = 't >= zero ? 0.3 + 0.4 * (fract((t-zero)*2.222)<0.5 ? 1 : 0) : clamp(roll*0.4+snare*roll*0.8,0,1)';
  for (const [a,b] of [['clock.t','alarm.t'],['story.at.zero','alarm.zero'],['roll.out','alarm.roll'],['hitSnare.value','alarm.snare'],['chopPulse.out','glitch.chop'],['story.at.zero','glitch.zero'],['clock.t','glitch.t']]) addLink(g,a,b);
  by.glitch.props.expr = 't >= zero ? 0 : chop'; by.heat.props.curve = 'smoothstep';
  by.hats.inputs.pad0 = 6;
  by.comp.props.uGroundCol = [1,0.194,0.01];
  g.links = g.links.filter((l) => !(l.to.node === 'comp' && l.to.socket === 'uGroundCol'));
  addNode(g,'groundColor','math:mix-colour',4,6,{}, {a:[1,0.194,0.01],b:[1,0.01,0.01]}); addLink(g,'heat.out','groundColor.k'); addLink(g,'groundColor.out','comp.uGroundCol');
  for (const [a,b] of [['clock.t','timer.t'],['story.at.cut','timer.cut'],['story.at.zero','timer.zero'],['story.at.hit','timer.hit'],['story.state','timer.racing'],['hitKick.value','timer.kick'],['duck.value','timer.duck'],['heat.out','timer.heat'],['power.g0','timer.power']]) addLink(g,a,b);
  // Post and shader slots are drawn explicitly; constants/formulas mirror the hand port for phase 5 comparison.
  const expr = (id,col,row,formula,bindings,out) => {
    addNode(g,id,'math:expr',col,row,{expr:formula});
    for(const [input,source] of Object.entries(bindings))addLink(g,source,`${id}.${input}`);
    if(out)addLink(g,`${id}.out`,out);
  };
  const replaceInput = (node,socket) => { g.links=g.links.filter(l=>!(l.to.node===node&&l.to.socket===socket)); };
  replaceInput('heat','x');replaceInput('heat','a');replaceInput('heat','b');
  by.heat.kind='math:expr';by.heat.props={expr:'t>=zero ? 1 : 0.55*smoothstep(heat,zero,t)'};
  for(const [a,b] of [['clock.t','heat.t'],['story.at.heat','heat.heat'],['story.at.zero','heat.zero']])addLink(g,a,b);
  replaceInput('dgc','k');expr('digitHeat',2,21,'t>=zero ? 1 : smoothstep(100,45,remain)',{t:'clock.t',zero:'story.at.zero',remain:'remain.out'},'dgc.k');
  expr('chopFrom',1,21,'racing-0.25',{racing:'story.at.racing'},'chops.from');
  expr('chopTo',1,22,'zero-0.05',{zero:'story.at.zero'},'chops.to');
  by.chops.inputs.thr=0.42;by.chops.inputs.prom=0.08;by.chops.props={signal:'vocal',sampleStep:0.01,prominenceWindow:0.12,comparison:'strict-greater',recipe:'src/shows/nerv/battery-kit.ts vocalChops()'};
  addNode(g,'chopOnsets','event:onsets',1,23,{class:'vocal',comparison:'strict-greater'},{minStrength:0.2});
  addLink(g,'chopFrom.out','chopOnsets.from');addLink(g,'chopTo.out','chopOnsets.to');addLink(g,'chopOnsets.events','chops.plus');addLink(g,'feat.vocal','chops.v');
  expr('hitPulse',2,18,'t>=hit ? pulse(t,hit,0.1) : 0',{t:'clock.t',hit:'story.at.hit'});
  expr('riser',2,19,'t>=zero && t<hit ? smoothstep(zero+0.75,hit,t) : 0',{t:'clock.t',zero:'story.at.zero',hit:'story.at.hit'});
  replaceInput('timer','racing');expr('racing',2,20,'t>=racing && t<zero ? 1 : 0',{t:'clock.t',racing:'story.at.racing',zero:'story.at.zero'},'timer.racing');
  expr('postFlash',5,6,'0.35*pulse(t,cut,0.07)+0.25*pulse(t,zero,0.08)+0.18*pulse(t,hit,0.04)',{t:'clock.t',cut:'story.at.cut',zero:'story.at.zero',hit:'story.at.hit'},'out.flash');
  expr('postCa',5,7,'0.8+1.6*snare*roll+3*chop+3.5*exp(-lt/0.1)+3*pulse(t,cut,0.12)+4*hitPulse',{snare:'hitSnare.value',roll:'roll.out',chop:'chopPulse.out',lt:'clock.lt',t:'clock.t',cut:'story.at.cut',hitPulse:'hitPulse.out'},'out.ca');
  expr('postZoom',5,8,'1+0.004*duck+0.02*pulse(t,cut,0.12)+0.03*hitPulse+0.012*riser',{duck:'duck.value',t:'clock.t',cut:'story.at.cut',hitPulse:'hitPulse.out',riser:'riser.out'},'out.zoom');
  addNode(g,'postShake','math:vector',5,9,{expr:['t>=hit ? sin(t*173)*9*hitPulse : sin(t*157)*3*chop','t>=hit ? cos(t*191)*7*hitPulse : 0']});
  for(const [a,b] of [['clock.t','postShake.t'],['story.at.hit','postShake.hit'],['hitPulse.out','postShake.hitPulse'],['chopPulse.out','postShake.chop'],['postShake.out','out.shake']])addLink(g,a,b);
  replaceInput('bloomSw','v');expr('hitOn',5,10,'t>=hit ? 1 : 0',{t:'clock.t',hit:'story.at.hit'},'bloomSw.v');
  expr('threshold',5,11,'t>=hit ? 0.8 : 0.64',{t:'clock.t',hit:'story.at.hit'},'out.bloomThreshold');
  replaceInput('comp','uGlitch');expr('gpuGlitch',4,7,'clamp(chop*0.9+riser*0.8*(hash(frame,5)<0.5 ? 1 : 0.3)+hitPulse*0.7+0.5*pulse(t,cut,0.08)+0.6*pulse(t,zero,0.07),0,1)',{chop:'chopPulse.out',riser:'riser.out',frame:'clock.frame',hitPulse:'hitPulse.out',t:'clock.t',cut:'story.at.cut',zero:'story.at.zero'},'comp.uGlitch');
  replaceInput('comp','uAlarm');expr('gpuAlarm',4,8,'alarm*(t>=zero ? 0.8 : 1)+hitPulse*0.6',{alarm:'alarm.out',t:'clock.t',zero:'story.at.zero',hitPulse:'hitPulse.out'},'comp.uAlarm');
  replaceInput('comp','uPower');expr('gpuPower',4,9,'t>=zero ? 0.78+0.22*(hash(frame,9)<0.85 ? 1 : 0) : 1',{t:'clock.t',zero:'story.at.zero',frame:'clock.frame'},'comp.uPower');
  replaceInput('comp','uKick');expr('gpuKick',4,10,'t>=zero ? 0 : duck*0.6+kick*0.4',{t:'clock.t',zero:'story.at.zero',duck:'duck.value',kick:'hitKick.value'},'comp.uKick');
  expr('gpuOff',4,11,'pow(clamp((t-end+0.17)/0.14,0,1),2)',{t:'clock.t',end:'clock.end'},'comp.uOff');
  expr('gpuGround',4,12,'t>=zero ? 0.025 : 0.05',{t:'clock.t',zero:'story.at.zero'},'comp.uGround');
  expr('gpuFrame',4,13,'frame%997',{frame:'clock.frame'},'comp.uFi');addLink(g,'clock.t','comp.uT');
  g.meta.corrections = ['cut queries the whole-window kick stream before filtering discharge kicks','typed numeric kW input','load anchor dependency per output','vocal chops converted to an analytic pulse before math','query bounds wired to absolute anchors','post flash/aberration/zoom/shake and shader slots restored from port formulas','heat scale and digit colour use port formulas','vocal peak/onset candidates use port threshold and bounded window'];
  return declarations(g);
}
function stage() {
  const p = plate({ head:{ version:1,name:'stage',seed:1,lane:'show',show:{version:1,kind:'plate',plate:{id:'stage-select-sketch',title:'Stage Select',home:[36,44],attribution:'Original procedural design stand-ins; private runtime pack substitutions remain outside this repository.'}},requires:{packs:['stage-demo'], assets:['stage-demo/hero-walk','stage-demo/hero-whip','stage-demo/native-hud','stage-demo/room-a','stage-demo/room-b'],fonts:[],features:['sprite:native-holds','sprite:native-hud'],budgets:{maxNodes:80,maxLayers:0,maxFrameTargets:4,maxHistorySeconds:0}} } });
  const {n,l,frame} = p;
  n(0,'clock','signal:plate-clock'); n(0,'beats','signal:beat-clock'); n(0,'section','signal:section'); n(0,'features','signal:song-feature'); n(0,'kick','signal:hit',{inputs:{halfLife:0.08},props:{class:'kick'}}); n(0,'snare','signal:hit',{inputs:{halfLife:0.06},props:{class:'snare'}}); n(0,'seed','signal:seed'); n(0,'onsets','signal:onsets');
  n(1,'pack','sprite:pack',{props:{packId:'stage-demo',fallback:'original-procedural',privateSubstitution:'host runtime only'}});
  n(1,'hero','sprite:pick',{props:{assetId:'stage-demo/hero-walk'}}); n(1,'hudAsset','sprite:pick',{props:{assetId:'stage-demo/native-hud'}});
  n(1,'rooms','story:timeline',{open:true,h:145,props:{beats:[{id:'hold',at:{start:true}},{id:'cut',at:{bar:40}},{id:'return',at:{bar:42}}],policy:'bar-or-drop-cut; breakdown-hold'}});
  n(1,'room','sprite:room-cut',{props:{assets:['stage-demo/room-a','stage-demo/room-b'],nativeSize:[256,240],policy:'bar-or-drop-cut'}});
  n(1,'actions','sprite:lane',{props:{actions:['walk','whip'],selection:'deterministic phrase slots',outcomes:'none'}});
  n(2,'clip','sprite:clip',{open:true,h:180,props:{assetId:'stage-demo/hero-walk',sourceFps:60,nativeFrameHolds:[8,6,6,8],retime:'whole-cycle',cycleBars:1,smoothing:false,referenceTiming:'procedural design fixture; source-game capture required before acceptance'}});
  n(2,'motion','sprite:motion',{props:{nativePath:[[24,178],[112,178],[192,178]],sample:'native whole-frame positions; no subpixel interpolation'}});
  n(2,'performer','sprite:performer'); n(2,'background','sprite:parallax',{props:{nativeSize:[256,240],scroll:'source native increments'}});
  n(2,'score','signal:map-range',{props:{from:[0,1],to:[0,999999],round:'integer'}}); n(2,'timer','signal:map-range',{props:{from:[0,1],to:[300,0],round:'integer'}}); n(2,'ammo','signal:map-range',{props:{from:[0,1],to:[0,99],round:'integer'}});
  n(3,'hud','sprite:hud',{open:true,h:200,props:{fullHud:true,widgets:['health','score','timer','ammo','map','status'],font:'pack-native-bitmap',values:'music meters',outcomes:'none'}});
  n(3,'camera','camera:punch',{props:{units:'native pixels',maxShake:2,maxZoom:1.04}}); n(3,'canvas','sprite:canvas',{props:{nativeSize:[256,240],smoothing:false}});
  n(4,'present','sprite:present'); n(4,'transform','camera:transform'); n(5,'out','plate:output',{open:true,h:250,inputs:{bloom:0,grain:0,zoom:1},props:{flashMode:'limit',pixelPolicy:'nearest integer scale'}});
  l('pack.pack','hero.pack');l('pack.pack','hudAsset.pack');l('pack.pack','room.pack');l('rooms.state','room.state');l('hero.asset','clip.asset');l('beats.barPhase','clip.phase');l('rooms.state','clip.action');l('beats.barPhase','motion.phase');l('rooms.state','motion.action');l('clip.sprite','performer.clip');l('motion.pos','performer.pos');l('onsets.kick','actions.events');l('seed.seed','actions.seed');l('actions.actions','performer.actions');l('room.asset','background.asset');l('hudAsset.asset','hud.asset');l('section.energy','hud.energy');l('features.rms','score.v');l('score.out','hud.score');l('section.progress','timer.v');l('timer.out','hud.timer');l('features.high','ammo.v');l('ammo.out','hud.ammo');l('rooms.state','hud.map');l('section.energy','hud.status');l('kick.value','camera.kick');l('clock.t','camera.t');l('seed.seed','camera.seed');l('background.sprite','canvas.sprites.0');l('performer.sprite','canvas.sprites.1');l('hud.sprite','canvas.sprites.2');l('canvas.frame','present.frame');l('present.frame','transform.frame');l('camera.shake','transform.shake');l('camera.zoom','transform.zoom');l('transform.frame','out.frame');l('snare.value','out.flash');
  frame('music','Song map · seekable drivers',0,0);frame('load','Pack, rooms & choreography',1,1,'All asset references are neutral procedural stand-ins; source-game assets remain private.');frame('native','Native actions & meter mapping',2,2);frame('stage','Full HUD + punch',3,3);frame('picture','Integer pixels · presentation limit',4,5);
  const g=p.build();g.meta.sketch=true;g.meta.visualAcceptance='pending real private game pack and side-by-side source capture';return declarations(g);
}
export function draftPlates() { return [refineMagi(magi()), refineBattery(battery()), stage()]; }
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(OUT, { recursive: true });
  for (const g of draftPlates()) { assertPlate(g, win.SHOW_GRAPH_CATALOGUE); writeFileSync(join(OUT, `${g.name}.plate.json`), JSON.stringify(g, null, 2) + '\n'); console.log(`${g.name}.plate.json: ${g.nodes.length} root nodes, ${g.links.length} root links, ${g.groups?.length || 0} groups`); }
}
