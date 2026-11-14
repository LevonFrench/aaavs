import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { draftPlates } from './show-graph/plate-drafts.mjs';
import { assertPlate, loadCatalogue, validatePlate } from './show-graph/plate-validation.mjs';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CAT = loadCatalogue(), graphs = draftPlates();
let checks = 0;
for (const expected of graphs) {
  const saved = JSON.parse(readFileSync(resolve(ROOT, `docs/design/show-graph/graphs/${expected.name}.plate.json`),'utf8'));
  assert.deepEqual(saved,expected,`${expected.name} checked-in data matches generator`);
  assertPlate(saved,CAT); checks += 2;
}
const [magi,battery,stage] = graphs;
const bad = (name, base, mutate, code) => {
  const g=structuredClone(base);mutate(g);
  const errors=validatePlate(g,CAT);
  assert(errors.some((e)=>e.code===code),`${name}: expected ${code}, got ${JSON.stringify(errors)}`);checks++;
};
bad('unknown dynamic story output',magi,g=>g.links[0].from={node:'story',socket:'at.typo'},'socket');
bad('dynamic input outside beat declaration',battery,g=>g.links.find(l=>l.to.node==='story').to.socket='typo','socket');
bad('signal to text without formatting',battery,g=>g.links.find(l=>l.to.node==='kw').to.socket='text','type');
bad('trigger stream to scalar',battery,g=>g.links.find(l=>l.to.node==='glitch'&&l.to.socket==='chop').from={node:'chops',socket:'events'},'type');
bad('duplicate node',magi,g=>g.nodes.push(structuredClone(g.nodes[0])),'node-id');
bad('unknown group',magi,g=>g.nodes.find(n=>n.id==='proc').kind='group:missing','kind');
bad('group binding type mismatch',magi,g=>g.groups[0].interface.inputs[0].type='signal','group-interface');
bad('group scalar default cannot be a string',magi,g=>g.groups[0].interface.inputs.find(p=>p.type==='signal').default='fast','group-interface');
bad('negative native canvas size',stage,g=>g.nodes.find(n=>n.id==='canvas').props.nativeSize=[-256,240],'native-size');
bad('bad group source',magi,g=>g.groups[0].interface.outputs[0].source={node:'missing',socket:'draw'},'group-interface');
bad('invalid base scalar',magi,g=>g.nodes.find(n=>n.id==='hitKick').inputs.halfLife='fast','input-type');
bad('nonfinite source data',magi,g=>g.seed=NaN,'seed');
bad('missing node props',magi,g=>delete g.nodes[0].props,'shape');
bad('null story beat',magi,g=>g.nodes.find(n=>n.id==='story').props.beats=[null],'shape');
bad('nonarray story beats',magi,g=>g.nodes.find(n=>n.id==='story').props.beats={},'shape');
bad('malformed pack requirements',stage,g=>g.requires.packs={},'shape');
bad('malformed group interface',magi,g=>g.groups[0].interface.inputs=null,'shape');
bad('dangling endpoint',magi,g=>g.links[0].from.node='missing','reference');
bad('multi slot gap',magi,g=>g.links.find(l=>l.to.socket==='draws.0').to.socket='draws.99','multi-order');
bad('input has two owners',magi,g=>g.links.push(structuredClone(g.links[0])),'input-owner');
bad('expression unbound name',magi,g=>g.nodes.find(n=>n.id==='scale').props.expr='window.secret()','expression');
bad('unknown asset resource',stage,g=>g.nodes.find(n=>n.id==='hero').props.assetId='private/undeclared','resource');
bad('native holds cannot be interpolated',stage,g=>g.nodes.find(n=>n.id==='clip').props.smoothing=true,'native-holds');
bad('native holds cannot be fractional',stage,g=>g.nodes.find(n=>n.id==='clip').props.nativeFrameHolds[0]=0.5,'native-holds');
bad('HUD cannot become outcome simulation',stage,g=>g.nodes.find(n=>n.id==='hud').props.outcomes='win-loss','game-hud');
bad('budget counts each group instance',magi,g=>{
  const proc=g.nodes.find(n=>n.id==='proc');g.nodes.push({...structuredClone(proc),id:'copy1'},{...structuredClone(proc),id:'copy2'});
  g.requires.budgets.maxNodes=g.nodes.length+4; // One body definition fits; three reachable copies must exceed the cap.
},'budget');
bad('presentation limiter cannot be bypassed',stage,g=>g.nodes.find(n=>n.id==='out').props.flashMode='off','flash-limit');
bad('missing output picture',magi,g=>g.links=g.links.filter(l=>!(l.to.node==='out'&&l.to.socket==='frame')),'output');
bad('feedback without seek replay',magi,g=>g.nodes.push({id:'feedback',kind:'comp:feedback',x:0,y:0,inputs:{},props:{}}),'feedback-replay');
bad('negative feedback replay',magi,g=>{g.requires.budgets.maxHistorySeconds=2;g.nodes.push({id:'feedback',kind:'comp:feedback',x:0,y:0,inputs:{},props:{seekReplay:{step:1/60,seconds:-1}}});},'feedback-replay');
bad('nonfinite feedback replay',magi,g=>{g.requires.budgets.maxHistorySeconds=2;g.nodes.push({id:'feedback',kind:'comp:feedback',x:0,y:0,inputs:{},props:{seekReplay:{step:NaN,seconds:1}}});},'feedback-replay');
bad('true story anchor loop',battery,g=>{
  const story=g.nodes.find(n=>n.id==='story');story.props.beats.find(b=>b.id==='zero').at={input:'loop'};
  g.links.push({from:{node:'story',socket:'at.hit'},to:{node:'story',socket:'loop'}});
},'cycle');
// A node-level DAG checker would reject Battery's correct independent zero->hit dependency. This validator accepts it.
assert.equal(validatePlate(battery,CAT).length,0);checks++;
const story=battery.nodes.find(n=>n.id==='story');
assert.deepEqual(Array.from(CAT.sockets(story,'ins',battery),p=>p.name),['cut','hit']);checks++;
assert.equal(CAT.socket(story,'outs','at.zero',battery).type,'signal');checks++;
assert.equal(CAT.socket(story,'outs','at.anything',battery),null);checks++;
assert.equal(battery.links.find(l=>l.to.node==='cut'&&l.to.socket==='events').from.node,'kicksAll');checks++;
assert.equal(CAT.kinds['transition:classic'].gpuModes.at(-1),15);checks++;
const byBattery=Object.fromEntries(battery.nodes.map(n=>[n.id,n]));
assert.equal(byBattery.heat.props.expr,'t>=zero ? 1 : 0.55*smoothstep(heat,zero,t)');checks++;
assert.equal(byBattery.digitHeat.props.expr,'t>=zero ? 1 : smoothstep(100,45,remain)');checks++;
assert.equal(byBattery.chopFrom.props.expr,'racing-0.25');checks++;
assert.equal(byBattery.chopTo.props.expr,'zero-0.05');checks++;
assert.equal(byBattery.chops.inputs.thr,0.42);checks++;
assert.equal(byBattery.chops.inputs.prom,0.08);checks++;
assert.equal(byBattery.chopOnsets.inputs.minStrength,0.2);checks++;
assert.equal(battery.links.find(l=>l.to.node==='dgc'&&l.to.socket==='k').from.node,'digitHeat');checks++;
assert.equal(battery.links.find(l=>l.to.node==='chops'&&l.to.socket==='plus').from.node,'chopOnsets');checks++;
for(const g of [magi,battery,stage]){assert(g.links.some(l=>l.to.node==='out'&&l.to.socket==='flash'));checks++;}
console.log(`show graph phase 4: ${checks} CPU assertions passed; ${graphs.map(g=>`${g.name} ${g.nodes.length}/${g.links.length}`).join(', ')}. Proposal data only; no runtime or pixel parity claim.`);
