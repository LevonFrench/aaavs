import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export function loadCatalogue() {
  const window = {};
  vm.runInNewContext(readFileSync(resolve(ROOT, 'docs/design/show-graph/catalogue.js'), 'utf8'), { window });
  return window.SHOW_GRAPH_CATALOGUE;
}
const TYPES = new Set(['frame','signal','trigger','audio','color','vector','bool','text','draw','sprite','asset','plate']);
const idOK = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]+$/.test(id);
const object = (o) => o && typeof o === 'object' && !Array.isArray(o);
const cap = (n, max) => Number.isInteger(n) && n > 0 && n <= max;
const finite = (o) => typeof o === 'number' ? Number.isFinite(o) : Array.isArray(o) ? o.every(finite) : object(o) ? Object.values(o).every(finite) : true;
const valueOK = (v, type) => type === 'signal' ? typeof v === 'number' && Number.isFinite(v) : type === 'bool' ? typeof v === 'boolean' : type === 'text' || type === 'asset' ? typeof v === 'string' : type === 'vector' || type === 'color' ? Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) : true;
const exprGlobals = new Set(['max','min','clamp','fract','abs','sin','cos','floor','ceil','pow','sqrt','smoothstep','exp','pulse','hash','true','false']);

/** Validate proposed data only. Does not compile code, allocate render resources or claim visual parity. */
export function validatePlate(graph, catalogue = loadCatalogue()) {
  const errors = [];
  const fail = (code, node, detail) => errors.push({ code, node, detail });
  if (!object(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.links)) return [{ code:'shape',node:null,detail:'graph needs nodes and links arrays' }];
  const validBody = (body) => object(body) && Array.isArray(body.nodes) && Array.isArray(body.links) && Array.isArray(body.frames) && body.nodes.every((n) => object(n) && typeof n.kind === 'string' && object(n.props) && object(n.inputs)) && body.links.every((l) => object(l) && object(l.from) && object(l.to) && typeof l.from.node === 'string' && typeof l.to.node === 'string' && typeof l.from.socket === 'string' && typeof l.to.socket === 'string');
  if (!validBody(graph) || !object(graph.requires) || !object(graph.show) || !object(graph.meta) || (graph.groups !== undefined && !Array.isArray(graph.groups))) return [{code:'shape',node:null,detail:'malformed graph node, link, frame list or envelope'}];
  for (const key of ['packs','assets','fonts','features','shaders']) if (graph.requires[key] !== undefined && (!Array.isArray(graph.requires[key]) || graph.requires[key].some((v) => typeof v !== 'string'))) return [{code:'shape',node:null,detail:`requires.${key} must be a string array`}];
  const allNodes = [...graph.nodes, ...(graph.groups || []).flatMap((g) => Array.isArray(g?.nodes) ? g.nodes : [])];
  for (const n of allNodes) if (n?.kind === 'story:timeline' && (!Array.isArray(n.props?.beats) || n.props.beats.some((b) => !object(b) || !object(b.at)))) return [{code:'shape',node:n.id,detail:'story beats must be objects with anchor objects'}];
  for (const group of graph.groups || []) {
    const ports = group?.interface;
    if (!validBody(group) || !object(ports) || !Array.isArray(ports.inputs) || !Array.isArray(ports.outputs) || [...ports.inputs,...ports.outputs].some((p) => !object(p)) || ports.inputs.some((p) => !Array.isArray(p.targets) || p.targets.some((r) => !object(r)))) return [{code:'shape',node:group?.id || null,detail:'malformed group body or declared interface'}];
  }
  if (graph.version !== 1 || graph.lane !== 'show' || graph.show?.version !== 1 || graph.show.kind !== 'plate' || graph.meta?.proposedSchema !== 'plate-graph-v1') fail('version',null,'expected proposed sibling PlateGraph v1 envelope');
  if (!Number.isFinite(graph.seed)) fail('seed',null,'seed must be finite');
  if (!graph.meta?.draft || graph.meta.runtimeCompiled !== false) fail('proposal',null,'data must be marked draft and not runtime compiled');
  const budget = graph.requires?.budgets;
  if (!object(budget) || !cap(budget.maxNodes,1024) || !cap(budget.maxFrameTargets,32) || !Number.isInteger(budget.maxLayers) || budget.maxLayers < 0 || budget.maxLayers > 8 || !Number.isFinite(budget.maxHistorySeconds) || budget.maxHistorySeconds < 0 || budget.maxHistorySeconds > 10) fail('budget',null,'finite bounded node/layer/frame-target/history budget required');
  const groups = new Map();
  for (const group of graph.groups || []) {
    if (!idOK(group.id) || groups.has(group.id)) fail('group-id',group.id,'group IDs must be unique');
    else groups.set(group.id,group);
    if (group.version !== 1 || !object(group.interface) || !Array.isArray(group.interface.inputs) || !Array.isArray(group.interface.outputs) || !Array.isArray(group.nodes) || !Array.isArray(group.links)) fail('group-shape',group.id,'group needs versioned interface and body');
  }
  // Cost counts reachable copies. Saved but unused library definitions are not an active plan.
  const active = [...graph.nodes];
  for (const instance of graph.nodes.filter((n) => n.kind.startsWith('group:'))) active.push(...(groups.get(instance.kind.slice(6))?.nodes || []));
  const totalNodes = active.length;
  const layers = active.filter((n) => n.kind === 'comp:layer').length;
  const frames = active.filter((n) => ['comp:layer','comp:blend','comp:mask','shader:glsl','sprite:canvas'].includes(n.kind)).length;
  if (budget && totalNodes > budget.maxNodes) fail('budget',null,`reachable node count ${totalNodes} exceeds ${budget.maxNodes}`);
  // Cycles are checked at input/output socket granularity. Independent story anchors do not depend on each other.
  const checkBody = (body, scope, needOutput = false) => {
    const byId = new Map(), adj = new Map(), incoming = new Map(), multi = new Map(), linkedTo = new Set();
    const nodeKey = (n, side, socket) => `${n.id}/${side}/${socket}`;
    const edge = (a,b) => { const list=adj.get(a)||[];list.push(b);adj.set(a,list); };
    const env = { ...graph,nodes:body.nodes,links:body.links };
    for (const n of body.nodes) {
      if (!idOK(n.id) || byId.has(n.id)) fail('node-id',n.id,`${scope}: duplicate or invalid node ID`); else byId.set(n.id,n);
      if (!finite(n)) fail('finite',n.id,`${scope}: non-finite data`);
      if (!Number.isFinite(n.x) || !Number.isFinite(n.y) || !object(n.inputs) || !object(n.props)) fail('node-shape',n.id,`${scope}: node layout, inputs and props required`);
      const kind = catalogue.kinds[n.kind];
      if (!kind && !(n.kind?.startsWith('group:') && groups.has(n.kind.slice(6)))) { fail('kind',n.id,`${scope}: unknown kind ${n.kind}`); continue; }
      if (kind?.cls === 'state' && !(budget?.maxHistorySeconds > 0 && Number.isFinite(n.props.seekReplay?.step) && n.props.seekReplay.step > 0 && n.props.seekReplay.step <= 1 && Number.isFinite(n.props.seekReplay?.seconds) && n.props.seekReplay.seconds > 0 && n.props.seekReplay.seconds <= budget.maxHistorySeconds)) fail('feedback-replay',n.id,'stateful node requires bounded explicit seek replay');
      if (n.kind === 'story:timeline') {
        const seen = new Set();
        if (!Array.isArray(n.props.beats) || !n.props.beats.length) fail('story',n.id,'timeline needs declared beats');
        for (const beat of n.props.beats || []) {
          if (!idOK(beat.id) || seen.has(beat.id)) fail('story',n.id,'beat IDs must be unique'); seen.add(beat.id);
          const at = beat.at, selectors = object(at) && ['start','end','bar','input'].filter((k) => at[k] !== undefined);
          if (!selectors || selectors.length !== 1 || (at.input !== undefined && !idOK(at.input)) || (at.bar !== undefined && !Number.isFinite(at.bar)) || (at.offset !== undefined && !Number.isFinite(at.offset))) fail('story',n.id,`invalid anchor ${beat.id}`);
        }
      }
      for (const side of ['ins','outs']) for (const [name,type] of Object.entries(n.props.socketTypes?.[side] || {})) {
        if (n.kind === 'story:timeline' || !kind?.[side === 'ins' ? 'dynamicIns' : 'dynamicOuts'] || !idOK(name) || !TYPES.has(type)) fail('dynamic-declaration',n.id,`invalid declared ${side} ${name}:${type}`);
      }
      for (const [name,value] of Object.entries(n.inputs || {})) {
        const p = catalogue.socket(n,'ins',name,env);
        if (!p) fail('input',n.id,`unknown base input ${name}`); else if (!valueOK(value,p.type)) fail('input-type',n.id,`base input ${name} is not ${p.type}`);
      }
      if (['math:expr','math:vector'].includes(n.kind)) {
        const ins = new Set(catalogue.sockets(n,'ins',env).map((p) => p.name));
        const identifiers = (Array.isArray(n.props.expr) ? n.props.expr.join(' ') : String(n.props.expr || '')).match(/[A-Za-z_][A-Za-z0-9_]*/g) || [];
        for (const ident of identifiers) if (!ins.has(ident) && !exprGlobals.has(ident)) fail('expression',n.id,`unbound expression identifier ${ident}`);
      }
      if (n.kind === 'sprite:pack' && !(graph.requires.packs || []).includes(n.props.packId)) fail('resource',n.id,'pack must be declared');
      if (['sprite:pick','sprite:clip'].includes(n.kind) && !(graph.requires.assets || []).includes(n.props.assetId)) fail('resource',n.id,'asset must be declared');
      if (n.kind === 'sprite:room-cut' && (!Array.isArray(n.props.assets) || n.props.assets.some((id) => !(graph.requires.assets || []).includes(id)))) fail('resource',n.id,'room assets must be declared');
      if (n.kind === 'shader:glsl') { const id = /^([A-Za-z][A-Za-z0-9_]*)/.exec(n.props.source || '')?.[1]; if (!(graph.requires.shaders || []).includes(id)) fail('resource',n.id,'shader factory must be declared'); }
      if (n.kind === 'sprite:canvas' && n.props.nativeSize !== undefined && (!Array.isArray(n.props.nativeSize) || n.props.nativeSize.length !== 2 || n.props.nativeSize.some(v => !cap(v,4096)))) fail('native-size',n.id,'native canvas dimensions must be two positive bounded integers');
      if (n.kind === 'sprite:clip' && (!cap(n.props.sourceFps,240) || !Array.isArray(n.props.nativeFrameHolds) || !n.props.nativeFrameHolds.length || n.props.nativeFrameHolds.some((v) => !cap(v,600)) || !['native-holds','whole-cycle'].includes(n.props.retime) || n.props.smoothing !== false)) fail('native-holds',n.id,'clip requires bounded source frame holds and nearest presentation');
      if (n.kind === 'sprite:hud' && (!n.props.fullHud || n.props.values !== 'music meters' || n.props.outcomes !== 'none')) fail('game-hud',n.id,'native HUD must be full, driven by music, without outcomes');
    }
    for (const l of body.links) {
      const src=byId.get(l.from?.node), dst=byId.get(l.to?.node);
      if (!src || !dst) { fail('reference',l.to?.node || null,`${scope}: link endpoint missing`); continue; }
      const a=catalogue.socket(src,'outs',l.from.socket,env), b=catalogue.socket(dst,'ins',l.to.socket,env);
      if (!a || !b) { fail('socket',dst.id,`${scope}: undeclared socket ${!a ? l.from.socket : l.to.socket}`);continue; }
      if (a.type !== b.type) fail('type',dst.id,`${src.id}.${a.name}:${a.type} cannot drive ${dst.id}.${b.name}:${b.type}`);
      const key=nodeKey(dst,'ins',l.to.socket);
      if (incoming.has(key)) fail('input-owner',dst.id,`multiple wires own ${l.to.socket}`); incoming.set(key,l.from); linkedTo.add(key);
      if (b.multi) { const match=/^(.*)\.(\d+)$/.exec(b.name); if (!match) fail('multi-order',dst.id,'multi-input must use an explicit .N suffix'); else {const k=`${dst.id}/${match[1]}`;const list=multi.get(k)||[];list.push(+match[2]);multi.set(k,list);} }
      edge(nodeKey(src,'outs',l.from.socket),key);
    }
    for (const [key,indices] of multi) { const sorted=indices.sort((a,b)=>a-b); if (sorted.some((n,i)=>n!==i)) fail('multi-order',key.split('/')[0],'multi-input slots must be contiguous from zero'); }
    for (const n of body.nodes) {
      const ins=catalogue.sockets(n,'ins',env), outs=catalogue.sockets(n,'outs',env);
      for (const out of outs) {
        let dependencies=ins;
        if (n.kind === 'story:timeline' && out.name.startsWith('at.')) { const beat=n.props.beats?.find((b)=>`at.${b.id}`===out.name);dependencies=beat?.at?.input ? ins.filter((p)=>p.name===beat.at.input) : []; }
        for (const input of dependencies) edge(nodeKey(n,'ins',input.name),nodeKey(n,'outs',out.name));
      }
      if (n.kind === 'story:timeline') for (const p of ins) if (!linkedTo.has(nodeKey(n,'ins',p.name)) && !(p.name in n.inputs)) fail('story-anchor',n.id,`anchor ${p.name} has no time binding`);
      if (n.kind === 'plate:output' && n.props.flashMode !== 'limit') fail('flash-limit',n.id,'every proposed output must keep the native presentation limiter');
      if (n.kind === 'plate:output' && !linkedTo.has(nodeKey(n,'ins','frame'))) fail('output',n.id,'output frame must be linked');
      if (['math:expr','math:vector'].includes(n.kind)) for (const p of ins) if (!linkedTo.has(nodeKey(n,'ins',p.name)) && !(p.name in n.inputs)) fail('expression',n.id,`input ${p.name} has no binding`);
    }
    const active=new Set(), done=new Set();
    const walk=(key)=> { if(active.has(key)){fail('cycle',key.split('/')[0],`${scope}: socket dependency cycle`);return;} if(done.has(key))return;active.add(key);for(const next of adj.get(key)||[])walk(next);active.delete(key);done.add(key); };
    for (const key of adj.keys()) walk(key);
    if (needOutput && body.nodes.filter((n)=>n.kind==='plate:output').length !== 1) fail('output',null,'plate requires exactly one output');
    return { byId, env };
  };
  const checkedGroups = new Map();
  for (const group of groups.values()) {
    if (!Array.isArray(group.nodes) || !Array.isArray(group.links) || !group.interface) continue;
    if (group.nodes.some((n)=>n.kind.startsWith('group:'))) fail('group-recursion',group.id,'nested groups are deferred; draft bodies must be flat');
    const checked=checkBody(group,`group:${group.id}`); checkedGroups.set(group.id,checked);
    const seen=new Set();
    for (const [side,ports] of [['ins',group.interface.inputs||[]],['outs',group.interface.outputs||[]]]) for (const port of ports) {
      if (!idOK(port.name) || !TYPES.has(port.type) || seen.has(`${side}/${port.name}`)) fail('group-interface',group.id,'invalid or duplicate declared group port');seen.add(`${side}/${port.name}`);
      if (side==='ins' && port.default !== undefined && !valueOK(port.default,port.type)) fail('group-interface',group.id,`invalid typed default ${port.name}`);
      const endpoints=side==='ins' ? port.targets : [port.source];
      if (!Array.isArray(endpoints) || !endpoints.length) { fail('group-interface',group.id,`unbound group port ${port.name}`);continue; }
      for (const ref of endpoints) {
        const n=checked.byId.get(ref?.node), p=n && catalogue.socket(n,side,ref.socket,checked.env);
        if (!p || p.type!==port.type) fail('group-interface',group.id,`invalid binding ${port.name}`);
        if (side==='ins' && group.links.some((l)=>l.to.node===ref.node && l.to.socket===ref.socket)) fail('group-interface',group.id,'interface input cannot overwrite internal wire');
      }
    }
  }
  checkBody(graph,'plate',true);
  if (budget && layers > budget.maxLayers) fail('budget',null,'layer count exceeds declared budget');
  if (budget && frames > budget.maxFrameTargets) fail('budget',null,'frame-target declaration exceeds budget');
  const resources=[...(graph.requires?.packs||[]),...(graph.requires?.assets||[])];
  if (resources.some((r)=>typeof r!=='string'||!/^[a-z0-9-]+(?:\/[a-z0-9-]+)?$/.test(r))) fail('resource',null,'resource IDs must be neutral registry keys, not file paths');
  return errors;
}
export function assertPlate(graph,catalogue) {
  const errors=validatePlate(graph,catalogue);
  if (errors.length) throw new Error(`${graph.name}:\n${errors.map((e)=>`  [${e.code}] ${e.node||'graph'}: ${e.detail}`).join('\n')}`);
  return graph;
}
