import type * as THREE from 'three';
import { Scene,type Frame,type SceneClass } from '../../show/scene.ts';
import { Layer2D,FSPass,makeRT } from '../../show/gl.ts';
import { TextSource,preparedFont } from '../../type-fx/source.ts';
import { TypePasses,TYPE_EFFECTS,type TypeEffect } from '../../type-fx/passes.ts';
import { TypeGLGuard } from '../../type-fx/gl-safety.ts';
import { effectEnvelope } from '../../type-fx/envelope.ts';
import { fontFor } from '../../show/font-library.ts';
import { trackSeed } from '../../type-fx/cards.ts';
import { TYPE_WALL_ALL } from './show-def.ts';
import type { TextRun, TypeLayout } from '../../type-fx/source.ts';
import { OPT } from '../../show/opt.ts';
import { typeWallRole } from './role.ts';
type Mood='display'|'serif'|'readout';
/** A variant re-cuts the same machinery: its ground pass, the effect per section role, the wall layout and the face per mood. */
interface Variant { base:'base'|'drift'|'horizons'; layout:TypeLayout; effects:Record<string,TypeEffect[]>; fonts:Partial<Record<Mood,string>> }
const ROLES=(intro:TypeEffect[],groove:TypeEffect[],build:TypeEffect[],drop:TypeEffect[],quiet:TypeEffect[],outro:TypeEffect[])=>({intro,groove,build,drop,break:quiet,breakdown:quiet,outro});
const VARIANTS:Record<string,Variant>={
 // the drift tunnel, the wall pulled into a vortex on the beat; the drop explodes out of it
 'vortex-tunnel':{base:'drift',layout:'wall',effects:ROLES(['terminal'],['vortex'],['vortex','tiles'],['vortex','explode'],['liquid'],['filament']),fonts:{readout:'unbounded',display:'oi'}},
 // a dead-channel broadcast: a dense pixel-type wall, glitched on the groove, torn by shutters on the build
 'glitch-broadcast':{base:'base',layout:'wall',effects:ROLES(['terminal'],['glitch'],['glitch','shutter'],['glitch','shatter'],['tiles'],['terminal']),fonts:{readout:'sixtyfour',display:'rubikglitch',serif:'vt323'}},
 // heavy poster faces in the drift tunnel, plasma flowing through the letters, blown away on the drop
 'plasma-tunnel':{base:'drift',layout:'wall',effects:ROLES(['neon'],['plasma'],['plasma','shutter'],['plasma','blow-away'],['melt'],['dune']),fonts:{readout:'bigshoulders',display:'oi',serif:'abrilfatface'}},
 // the horizons ground under a pixel wall that glitches, and a vortex on the drop
 'horizon-glitch':{base:'horizons',layout:'wall',effects:ROLES(['terminal'],['glitch','neon'],['glitch','tiles'],['vortex','shatter'],['liquid'],['dune']),fonts:{readout:'sixtyfour',display:'sairastencilone',serif:'vt323'}},
};
function plate(id:string):SceneClass{const V=VARIANTS[id];return class extends Scene {
 override stateful=id==='flow-network'||['advect','network'].includes(this.ctx.params.effect);override prerollMax=6;
 source=new TextSource();wall=new Layer2D();
 /** AAAVS (performance, OPT.wallskip): what the wall layer holds since its last upload. Its drawing is a pure function of the shaped run and
  *  the layout (TextSource.prepare), so a frame with the same run object and layout keeps the upload: no clear, redraw, upload or decode. */
 private wallRun:TextRun|null=null;private wallLayout:TypeLayout|null=null;
 base=makeRT();effect=makeRT();composite=makeRT();passes=new TypePasses(this.ctx.renderer);guard=new TypeGLGuard();
 performance=new FSPass(`uniform sampler2D base,accent;uniform float strength,protectRead;void main(){vec4 b=texture(base,vUv);vec3 col=mix(b.rgb,texture(accent,vUv).rgb,strength);col=mix(col,b.rgb,b.a*protectRead);fragColor=vec4(col,1.);}`,{base:{value:this.base.texture},accent:{value:this.effect.texture},strength:{value:1},protectRead:{value:0}});
 override async init(){const seed=Number(this.ctx.params.seed)||trackSeed(this.ctx.params);await Promise.all([fontFor('serif',seed),'climatecrisis','sixtyfour','spacegrotesk',...Object.values(V?.fonts??{})].flatMap(id=>Array.from({length:33},(_,step)=>preparedFont(id,step/32))).concat(['spacegrotesk','saira'].map(id=>preparedFont(id))));await this.passes.prewarm(V?[V.base,...new Set(Object.values(V.effects).flat())]:[id==='drift'?'drift':id==='horizons'?'horizons':'base',...id==='flow-network'?['paint','network','advect','fluid','density','particles','points']:['terminal','ripple','neon','tiles','shutter','explode','shatter','blow-away','melt','liquid','dune','filament']]);this.ctx.renderer.compile(this.performance.scene,this.performance.cam);this.passes.reset();}
 override reset(){this.passes.reset();this.guard.reset();}
 render(f:Frame,out:THREE.WebGLRenderTarget){
  if(f.seeked)this.guard.reset();
  const {renderer,audio,params,start}=this.ctx,section=audio.sectionAt(f.t),seed=Number(params.seed)||trackSeed(params),reduced=f.reducedMotion===true||params.reducedMotion===true;
  // Preroll is discarded by the engine. Reconstruct only solver data, without wall raster, 1080p passes or display readbacks.
  if(f.preroll){if(this.stateful)this.passes.simulate(f.t-start,start,audio,reduced,seed);return;}
  const role=typeWallRole(section.role,params.enterFull);
  const mood=role==='drop'?'display':role==='break'||role==='breakdown'?'serif':'readout';
  const font=V?.fonts[mood as Mood]??(mood==='serif'?fontFor('serif',seed):mood==='display'?'climatecrisis':id==='horizons'||V?.base==='horizons'?'sixtyfour':'spacegrotesk');const layout=this.source.prepare(params,V?.layout??'wall',mood,seed,f.beat,reduced ? .5 : mood==='display'?Math.min(.3,f.a.rms):Math.min(.55,Math.max(.35,f.a.rms)),font);
  let text:THREE.Texture;
  if(OPT.wallskip&&layout.run===this.wallRun&&layout.layout===this.wallLayout)text=this.wall.texture;
  else{this.wall.clear();this.source.paint(this.wall.ctx,layout);text=this.wall.upload();this.wallRun=layout.run;this.wallLayout=layout.layout;}
  const beat=f.beat,base=this.passes.get(V?V.base:id==='drift'?'drift':id==='horizons'?'horizons':'base');this.passes.spectrum(audio,f.t);this.passes.inputs(base,f.t,f.a,beat,layout.cell,reduced,seed);base.u.uSrc!.value=text;base.u.uText!.value=text;base.render(renderer,this.base);
  const choices:Record<string,TypeEffect[]>={intro:['terminal'],groove:['ripple','neon'],build:['tiles','shutter'],drop:['explode','shatter','blow-away'],break:['melt','liquid'],breakdown:['melt','liquid'],outro:['dune','filament']};
  const states:TypeEffect[]=role==='drop'?['network']:role==='break'||role==='breakdown'?['advect']:['paint'];
  const forced=TYPE_EFFECTS.includes(params.effect)?params.effect as TypeEffect:null,list=id==='flow-network'?states:V?(V.effects[role]??V.effects.groove)!:(choices[role]??choices.groove)!;
  const name=forced??list[(seed+section.i)%list.length]!,fx=this.passes.get(name),local=f.t-start;
  if(this.stateful)this.passes.simulate(local,start,audio,reduced,seed);
  this.passes.spectrum(audio,f.t);
  this.passes.inputs(fx,f.t,f.a,beat,layout.cell,reduced,seed);fx.u.uSrc!.value=this.base.texture;fx.u.uText!.value=text;
  const sectionBeat=audio.beatAt(section.start),endBeat=audio.beatAt(section.end);
  const envelope=effectEnvelope(beat,sectionBeat,endBeat,1,.5);
  // A drop reveals a complete lit wall on its first downbeat. Displacement stays an accent, never an evacuation.
  fx.u.uProgress!.value=reduced?0:role==='drop'?(id==='flow-network'?1:.18+.24*Math.max(f.a.kick,(1-f.beatPhase)*.65)):role==='groove'?envelope*.22:envelope;
  fx.render(renderer,this.effect);
  this.performance.u.strength!.value=role==='drop'?(id==='flow-network'?1:.32):role==='groove'?.45:role==='intro'?.75:1;
  this.performance.u.protectRead!.value=(id==='pulse-wall'||id==='flow-network')&&(role==='intro'||role==='groove')?1:0;
  this.performance.render(renderer,this.composite);
  this.guard.render(renderer,this.composite.texture,out,f.t);
  return {bloom:0,halation:0,vignette:0,grain:0,ca:0,hud:0,exposure:1,flash:0,tone:0};
 }
 override dispose(){this.passes.dispose();this.guard.dispose();for(const rt of [this.base,this.effect,this.composite])rt.dispose();this.wall.texture.dispose();this.performance.mat.dispose();}
};}
export const TYPE_WALL_SCENES:Readonly<Record<string,SceneClass>>=Object.fromEntries(TYPE_WALL_ALL.map(id=>[id,plate(id)]));
