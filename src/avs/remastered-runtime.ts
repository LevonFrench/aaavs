import type { AvsAudioFrame, AvsComponent, AvsPresetAst } from './types.ts';
import { AvsEffectRegistry, type AvsLineRenderState } from './executor.ts';
import { AvsEelGlobalState } from './eel/vm.ts';
import { AVS_LIST_BLEND_MODES, decodeAvsListBlend, AvsFramebuffer, AvsBufferBank } from './framebuffer.ts';
import type { AvsFrameGraphCapability, AvsGpuPassContext, PackedAvsGpuFrameGraph, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import { planAvsResidentSurfaces } from './gpu-surface-plan.ts';
import { decodeAvsDynamicMovement } from './effects/dynamic-movement.ts';
import { compileEnhancedDynamicMovementResident, EnhancedDynamicMovementResidentGpuPass, EnhancedDynamicMovementResidentState } from './effects/dynamic-movement-eel-gpu.ts';
import { assessExactDynamicMovementMap, AvsDynamicMovementGpuMapGenerator, EnhancedDynamicMovementGpuPass, type AvsDynamicMovementSavedSource } from './effects/dynamic-movement-gpu.ts';
import { assessGridDynamicMovement, GridDynamicMovementGpuPass } from './effects/dynamic-movement-grid-gpu.ts';
import {
  assessExactAvsMovementTable, buildExactAvsMovementGpuMap, buildRandomAvsMovementGpuMap, buildStaticAvsMovementGpuMap,
  createAvsRandomMovementState, decodeAvsMovement, type AvsRandomMovementState,
} from './effects/movement.ts';
import { createAvsCompatibilityRegistry } from './effects/registry.ts';
import { RemasteredMovementForwardGpuPass, RemasteredMovementModeState } from './remastered-movement-forward.ts';
import { compileEnhancedMovementEelGpu, EnhancedMovementEelGpuPass, EnhancedMovementEelGpuState } from './effects/movement-eel-gpu.ts';
import { decodeAvsMirror, ExactAvsMirrorGpuPass, type AvsMirrorConfig, type ExactAvsMirrorGpuFrame } from './effects/mirror-gpu.ts';
import { decodeAvsBump } from './effects/bump.ts';
import { assessRemasteredBump, createRemasteredBumpPass, RemasteredBumpState } from './remastered-bump.ts';
import { ExactAvsBufferSaveGpuPass, ExactAvsGpuBufferBank } from './effects/buffer-save-gpu.ts';
import { RemasteredListBlendGpuPass, RemasteredUniqueToneGpuPass, decodeAvsUniqueTone } from './remastered-primitives.ts';
import { REMASTERED_SCOPE_MAX_BLEND, RemasteredSuperScopeGpuPass, RemasteredSuperScopeState } from './remastered-superscope.ts';
import { RemasteredSimpleGpuPass, RemasteredSimpleState } from './remastered-simple.ts';
import { RemasteredMovingParticleGpuPass, RemasteredMovingParticleState } from './remastered-particle.ts';
import { RemasteredClearGpuPass, RemasteredClearState } from './remastered-clear.ts';
import { RemasteredStarfieldGpuPass, RemasteredStarfieldState } from './remastered-starfield.ts';
import { assessRemasteredSharedEffect, compileRemasteredSharedEffect, RemasteredSharedEffectState } from './remastered-shared-effects.ts';
import { decodeAvsStarfield, registerAvsBeatParticleEffects } from './effects/beat-particle.ts';
import { assessRemasteredInterferences, RemasteredInterferencesGpuPass, RemasteredInterferencesState } from './remastered-interferences.ts';
import { assessRemasteredGrain, decodeRemasteredGrain, RemasteredGrainGpuPass } from './remastered-grain.ts';
import { RemasteredRandomGrainGpuPass } from './remastered-grain-random.ts';
import { RemasteredListScheduler, type RemasteredListFrame } from './remastered-list-code.ts';
import { ExactAvsWaterGpuPass } from './effects/water-gpu.ts';
import { RemasteredOnBeatClearGpuPass, RemasteredOnBeatClearState, RemasteredSparseDrawGpuPass, RemasteredSparseDrawState } from './remastered-sparse-draw.ts';
import {
  AvsDynamicColorModifierState, AvsDynamicDistanceModifierState, AvsDynamicShiftState,
  decodeAvsDynamicColorModifier, decodeAvsDynamicDistanceModifier, decodeAvsDynamicShift,
} from './effects/scripted-transforms.ts';
import { RemasteredDynamicColorModifierGpuPass, RemasteredDynamicDistanceModifierGpuPass, RemasteredDynamicShiftGpuPass } from './remastered-scripted-transforms.ts';
import type { AvsBitmapResolver } from './effects/bitmap-assets.ts';
import { AVS_CONVOLUTION_APE_ID } from './effects/convolution.ts';
import { AVS_TEXER_APE_ID, AVS_TEXER_II_APE_ID, AvsTexer2State, decodeAvsTexer2Config, decodeAvsTexerConfig, resolveAvsTexer2Bitmap } from './effects/texer.ts';
import { RemasteredTexer2GpuPass, RemasteredTexerGpuPass } from './remastered-texer.ts';

/** A leaf the classic engine has no handler for. Its executor counts it as unsupported and moves on; so does this path. */
export interface RemasteredSkippedComponent { readonly path: string; readonly effectId: number; readonly apeId: string | null }
export interface RemasteredPresetAssessment {
  readonly eligible: boolean; readonly reasons: readonly string[];
  /** Leaves in lists that can render which neither engine draws, in component order. */
  readonly skipped: readonly RemasteredSkippedComponent[];
}
/** What the gate asks the classic engine: does it have a handler for this leaf? */
export type RemasteredClassicRegistry = Pick<AvsEffectRegistry, 'handler'>;
let compatibilityRegistry: AvsEffectRegistry | undefined;
/** The registry that plays the originals, for callers that do not hold one. Only its handler lookup is used. */
export function remasteredClassicRegistry(): RemasteredClassicRegistry { return compatibilityRegistry ??= createAvsCompatibilityRegistry(); }
export interface RemasteredAssessmentOptions {
  /**
   * The classic registry the original plays through. A leaf it has no handler for is skipped here too, because the
   * classic executor skips it; a leaf it has a handler for is never skipped. Default: the compatibility registry.
   */
  readonly classicRegistry?: RemasteredClassicRegistry;
  /** Same selection the runtime receives: these Dynamic Movement leaves use the exact f64 CPU-map lane. */
  readonly exactDynamicMovementPaths?: readonly string[];
  /** Same selection the runtime receives: these leaves use the f64 CPU-grid lane. */
  readonly gridDynamicMovementPaths?: readonly string[];
  /** Same selection the runtime receives: these custom Movement leaves use the classic f64 table. */
  readonly exactMovementPaths?: readonly string[];
}
export interface RemasteredRuntimeOptions {
  /** Same contract/default as classic.ts's process-global rand() hook. */
  /** Only a completed-frame resize may transfer this state; fresh loads/loss recovery omit it. */
  readonly state?: RemasteredResidentState;
  readonly randomInt?: (exclusiveMaximum: number) => number;
  readonly now?: () => number;
  /** Explicit exact f64 CPU-map lane for selected Dynamic Movement component paths. */
  readonly exactDynamicMovementPaths?: readonly string[];
  /** Explicit f64 CPU-grid lane (GPU integer interpolation) for selected Dynamic Movement component paths. */
  readonly gridDynamicMovementPaths?: readonly string[];
  /** Explicit classic-table lane for selected custom Movement component paths. */
  readonly exactMovementPaths?: readonly string[];
  /** The host's Texer image lookup, the same one the classic registry gets. A resize keeps the one given at load. */
  readonly bitmapResolver?: AvsBitmapResolver;
  /** The classic registry the original plays through (see RemasteredAssessmentOptions). A resize keeps the one given at load. */
  readonly classicRegistry?: RemasteredClassicRegistry;
}

/** Explicit enhanced lane: only pure point DM/custom Movement use f32 kernels. */
export const REMASTERED_RESIDENT_CAPABILITY: AvsFrameGraphCapability = {
  id: 'remastered-resident-preset', backend: 'webgpu', lane: '120', byteExact: false,
  reason: 'Original component order and persistent GPU surfaces; pure Dynamic Movement and custom Movement maps use explicit enhanced f32 semantics.',
};

/** Fail closed before allocating or advancing any state. Does not assert GPU support/parity. */
export function assessRemasteredPreset(preset: AvsPresetAst, options: RemasteredAssessmentOptions = {}): RemasteredPresetAssessment {
  const reasons: string[] = [];
  const skipped: RemasteredSkippedComponent[] = [];
  const classic = options.classicRegistry ?? remasteredClassicRegistry();
  const paths = new Set<string>();
  // Selected leaves are judged by the exact lane's own gate. Every other
  // Dynamic Movement keeps the strict independent-point f32 restrictions.
  const exactPaths = new Set(options.exactDynamicMovementPaths ?? []);
  const gridPaths = new Set(options.gridDynamicMovementPaths ?? []);
  const exactMovementPaths = new Set(options.exactMovementPaths ?? []);
  for (const path of gridPaths) if (exactPaths.has(path)) reasons.push(`${path}: Dynamic Movement leaf is selected for two lanes`);
  // `everyFrame`: the classic executor reaches these components in every frame (no list above them can be skipped).
  const visit = (components: readonly AvsComponent[], inherited: AvsLineRenderState, everyFrame: boolean): void => {
    const line = { ...inherited };
    for (const c of components) {
      if (paths.has(c.path)) reasons.push(`${c.path}: duplicate component path`);
      paths.add(c.path);
      if (c.list) {
        if (!(c.list.inputBlendMode in AVS_LIST_BLEND_MODES) || !(c.list.outputBlendMode in AVS_LIST_BLEND_MODES)) reasons.push(`${c.path}: unknown list blend`);
        if (!RemasteredListScheduler.canRender(c)) continue;
        const direct = c.list.inputBlendMode === 1 && c.list.outputBlendMode === 1;
        visit(c.children, direct ? defaultLine() : { ...line, blendMode: 0 }, everyFrame && c.list.enabled && !c.listCode?.enabled);
        continue;
      }
      // No classic handler: the original plays without this component, and so does the remaster. This is asked
      // first and of the registry itself, so a handler added to the classic engine ends the skip at once.
      if (!classic.handler(c)) { skipped.push({ path: c.path, effectId: c.effectId, apeId: c.apeId }); continue; }
      try {
        // Existing exact pixel kernels are safe in nested lists because this
        // runtime owns their retained surfaces and component ordering.
        const shared = assessRemasteredSharedEffect(c);
        if (shared) {
          if (!shared.eligible) reasons.push(`${c.path}: ${shared.reason}`);
          continue;
        }
        // Texer and Texer II: every setting has a pass. Image and size limits are judged when the pass is compiled.
        if (c.apeId === AVS_TEXER_APE_ID) { decodeAvsTexerConfig(c.payload); continue; }
        if (c.apeId === AVS_TEXER_II_APE_ID) { decodeAvsTexer2Config(c.payload); continue; }
        if (c.apeId) { reasons.push(`${c.path}: unsupported APE ${c.apeId}`); continue; }
        switch (c.effectId) {
          case 5: case 8: case 21: case 25: case 27: case 33: break;
          case 14: case 17: case 19:
            if (line.blendMode > REMASTERED_SCOPE_MAX_BLEND) reasons.push(`${c.path}: line blend ${line.blendMode} is unknown`);
            break;
          case 40: applyLine(c, line); break;
          case 36:
            if (line.blendMode > REMASTERED_SCOPE_MAX_BLEND) reasons.push(`${c.path}: SuperScope line blend ${line.blendMode} is unknown`);
            break;
          case 0:
            if (line.blendMode !== 0 && line.blendMode !== 1) reasons.push(`${c.path}: sparse Simple requires replace or additive line blend`);
            break;
          case 43: {
            const config = decodeAvsDynamicMovement(c.payload);
            if (exactPaths.has(c.path)) {
              const exact = assessExactDynamicMovementMap(config);
              if (!exact.eligible) reasons.push(`${c.path}: ${exact.reason}`);
              break;
            }
            if (gridPaths.has(c.path)) {
              const grid = assessGridDynamicMovement(config);
              if (!grid.eligible) reasons.push(`${c.path}: ${grid.reason}`);
              break;
            }
            // A saved-buffer source is drawn by the exact-map and grid lanes only.
            if (config.buffer !== 0) reasons.push(`${c.path}: Dynamic Movement needs current source`);
            const compiled = compileEnhancedDynamicMovementResident(config);
            if (!compiled.eligible) reasons.push(`${c.path}: ${compiled.reason}`);
            break;
          }
          case 15: {
            const config = decodeAvsMovement(c.payload);
            if (config.effect === 0) break;
            // Forward and beat-toggled drawing scatter through the classic table: a built-in table, or a custom
            // script on the exact table lane. The f32 route cannot scatter.
            if (config.sourceMapped !== 0 && !(config.effect >= 1 && config.effect <= 17) && !exactMovementPaths.has(c.path)) {
              reasons.push(`${c.path}: forward/beat-toggled Movement is unsupported`); break;
            }
            if (exactMovementPaths.has(c.path)) {
              const exact = assessExactAvsMovementTable(config);
              if (!exact.eligible) reasons.push(`${c.path}: ${exact.reason}`);
              break;
            }
            if (config.effect === 1) {
              // The classic handler draws a new random table whenever it runs at a new frame size. This path builds
              // one per compiled size, which is the same only when the component runs in every frame.
              if (!everyFrame) reasons.push(`${c.path}: random Movement inside a list that can be skipped is unsupported`);
              break;
            }
            if (config.effect >= 2 && config.effect <= 17) break;
            const compiled = compileEnhancedMovementEelGpu(config);
            if (!compiled.eligible) reasons.push(`${c.path}: ${compiled.reason}`);
            break;
          }
          case 24: {
            const assessment = assessRemasteredGrain(c);
            if (!assessment.eligible) reasons.push(`${c.path}: ${assessment.reason}`);
            break;
          }
          case 41: {
            const assessment = assessRemasteredInterferences(c);
            if (!assessment.eligible) reasons.push(`${c.path}: ${assessment.reason}`);
            break;
          }
          case 26: decodeAvsMirror(c.payload); break;
          // Scripted transforms: the classic script state runs on the CPU, every setting has a pass.
          case 35: decodeAvsDynamicDistanceModifier(c.payload); break;
          case 42: decodeAvsDynamicShift(c.payload); break;
          case 45: decodeAvsDynamicColorModifier(c.payload); break;
          case 18: {
            const direction = word(c, 0, 0), blend = word(c, 8, 0);
            // Load-first profiles remain outside the validated resident-v1
            // subset; ordinary load and store-first alternation are covered.
            if (![0, 1, 2].includes(direction)) reasons.push(`${c.path}: Buffer Save supports store, load, or store-first alternating only`);
            if (blend < 0 || blend > 11) reasons.push(`${c.path}: unsupported Buffer Save blend`);
            break;
          }
          case 38: decodeAvsUniqueTone(c.payload); break;
          case 44:
            if (![0, 1, 2].includes(word(c, 0, 0))) reasons.push(`${c.path}: unknown Fast Brightness mode`);
            break;
          case 29: {
            const assessment = assessRemasteredBump(decodeAvsBump(c.payload));
            if (!assessment.eligible) reasons.push(`${c.path}: ${assessment.reason}`);
            break;
          }
          default: reasons.push(`${c.path}: unsupported renderer ${c.effectId}`);
        }
      } catch (error) { reasons.push(`${c.path}: ${String(error)}`); }
    }
  };
  visit(preset.components, defaultLine(), true);
  return { eligible: reasons.length === 0, reasons, skipped };
}

/** CPU state scheduler ported from classic.ts, including shared smooth state. */
export class RemasteredMirrorScheduler {
  private readonly instances = new Map<string, { beatMode: number; frameCount: number }>();
  private lastMode = 0;
  private readonly divisor = [0, 0, 0, 0];
  private readonly increment = [0, 0, 0, 0];
  constructor(private readonly randomInt = (maximum: number) => Math.floor(Math.random() * maximum)) {}
  next(path: string, config: AvsMirrorConfig, beat: boolean): ExactAvsMirrorGpuFrame {
    let state = this.instances.get(path);
    if (!state) { state = { beatMode: 0, frameCount: 0 }; this.instances.set(path, state); }
    if (config.randomOnBeat && beat) {
      const sampled = this.randomInt(16);
      const integer = Number.isFinite(sampled) ? Math.trunc(sampled) : 0;
      state.beatMode = (((integer % 16) + 16) % 16) & config.mode;
    }
    const mode = config.randomOnBeat ? state.beatMode : config.mode;
    const difference = mode ^ this.lastMode;
    for (let index = 0; index < 4; index++) {
      const bit = 1 << index;
      if (!(difference & bit)) continue;
      const wasOn = Boolean(this.lastMode & bit);
      this.increment[index] = wasOn ? -1 : 1;
      if (this.divisor[index] === 0) this.divisor[index] = wasOn ? 16 : 1;
    }
    this.lastMode = mode;
    const frame: ExactAvsMirrorGpuFrame = { mode, smooth: config.smooth, divisor: [...this.divisor] as [number, number, number, number] };
    state.frameCount++;
    if (config.smooth && state.frameCount % config.slower === 0) {
      for (let index = 0; index < 4; index++) if (this.divisor[index] !== 0) this.divisor[index] = (this.divisor[index]! + this.increment[index]! + 16) % 16;
    }
    return frame;
  }
}

/** CPU-only phase state for one immutable preset, transferable at completed-frame resize. */
export class RemasteredResidentState {
  readonly global = new AvsEelGlobalState();
  // Classic registerAvsMovement owns a separate global from Scope/Dynamic Movement.
  readonly movementGlobal = new AvsEelGlobalState();
  readonly scopes = new Map<string, RemasteredSuperScopeState>();
  readonly simples = new Map<string, RemasteredSimpleState>();
  readonly particles = new Map<string, RemasteredMovingParticleState>();
  readonly clears = new Map<string, RemasteredClearState>();
  readonly starfields = new Map<string, RemasteredStarfieldState>();
  readonly bumps = new Map<string, RemasteredBumpState>();
  readonly sparseDraws = new Map<string, RemasteredSparseDrawState>();
  readonly beatClears = new Map<string, RemasteredOnBeatClearState>();
  readonly interferences = new Map<string, RemasteredInterferencesState>();
  readonly dynamics = new Map<string, EnhancedDynamicMovementResidentState>();
  readonly exactDynamics = new Map<string, AvsDynamicMovementGpuMapGenerator>();
  readonly exactDynamicMovementPaths: ReadonlySet<string>;
  readonly gridDynamicMovementPaths: ReadonlySet<string>;
  readonly exactMovementPaths: ReadonlySet<string>;
  readonly movements = new Map<string, EnhancedMovementEelGpuState>();
  readonly movementModes = new Map<string, RemasteredMovementModeState>();
  /** Built-in Movement 1: the component's random stream and its table for the last size, as the classic handler keeps them. */
  readonly randomMovements = new Map<string, AvsRandomMovementState>();
  readonly colorModifiers = new Map<string, AvsDynamicColorModifierState>();
  readonly dynamicShifts = new Map<string, AvsDynamicShiftState>();
  readonly distanceModifiers = new Map<string, AvsDynamicDistanceModifierState>();
  readonly texers = new Map<string, AvsTexer2State>();
  readonly bufferPhases = new Map<string, 0 | 1>();
  readonly shared = new RemasteredSharedEffectState();
  private readonly beatRegistry = new AvsEffectRegistry();
  private readonly beatSurface = new AvsFramebuffer(1, 1);
  private readonly beatBuffers = new AvsBufferBank();
  readonly scheduler: RemasteredMirrorScheduler;
  private attached = false;
  constructor(readonly preset: AvsPresetAst, randomInt?: (maximum: number) => number, now?: () => number,
    exactDynamicMovementPaths: readonly string[] = [], gridDynamicMovementPaths: readonly string[] = [],
    exactMovementPaths: readonly string[] = [], readonly bitmapResolver?: AvsBitmapResolver,
    readonly classicRegistry: RemasteredClassicRegistry = remasteredClassicRegistry()) {
    this.exactDynamicMovementPaths = new Set(exactDynamicMovementPaths);
    this.gridDynamicMovementPaths = new Set(gridDynamicMovementPaths);
    this.exactMovementPaths = new Set(exactMovementPaths);
    this.scheduler = new RemasteredMirrorScheduler(randomInt);
    registerAvsBeatParticleEffects(this.beatRegistry, { now });
  }
  /** Reuse the exact classic CPU scheduler; Custom BPM never touches pixels. */
  nextBeat(component: AvsComponent, audio: AvsAudioFrame, line: AvsLineRenderState): boolean {
    const result = this.beatRegistry.handler(component)!({ component, audio, beat: audio.beat, line,
      input: this.beatSurface, output: this.beatSurface, buffers: this.beatBuffers, preinit: false });
    return result?.beat ?? audio.beat;
  }
  attach(preset: AvsPresetAst): void {
    if (preset !== this.preset || this.attached) throw new Error('REMASTERED state requires the same preset and an explicit resize detach');
    this.attached = true;
  }
  detach(): void { this.attached = false; }
}

interface Pair { current: GPUBuffer; spare: GPUBuffer }
interface Leaf {
  readonly kind: 'leaf'; readonly component: AvsComponent; readonly pass: PackedAvsGpuPass | null; readonly update?: (audio: AvsAudioFrame, line: AvsLineRenderState) => void;
  /** The classic registry has no handler: nothing runs, and the visit is counted as the classic executor counts it. */
  readonly skipped?: true;
  /** The classic handler draws during the preinit frame: this runs its CPU side, and the pass is encoded in that frame. */
  readonly preinit?: () => void;
}
interface List {
  readonly kind: 'list'; readonly component: AvsComponent; readonly children: readonly Node[];
  readonly primary: GPUBuffer | null; readonly alternate: GPUBuffer;
  /** The classic beat gate and list script; lives with this pass, as the classic executor drops both on a resize. */
  readonly scheduler: RemasteredListScheduler;
  /** Blend passes by amount (only the adjustable blend uses it); null when the blend needs no pass. */
  readonly inputs: Map<number, RemasteredListBlendGpuPass> | null; readonly outputs: Map<number, RemasteredListBlendGpuPass> | null;
  /** This frame's decision, set by update and read by encode. */
  frame: RemasteredListFrame; input: RemasteredListBlendGpuPass | null; output: RemasteredListBlendGpuPass | null;
  /** The list was skipped since its retained surface was last used: classic releases the surface, so it restarts black. */
  stale: boolean;
}
type Node = Leaf | List;

/** One composite pass owns every feedback surface; its input slot is unused. */
export class RemasteredResidentGpuPass implements PackedAvsGpuPass {
  readonly capability = REMASTERED_RESIDENT_CAPABILITY;
  get global(): AvsEelGlobalState { return this.state.global; }
  private readonly state: RemasteredResidentState;
  private readonly bufferPasses = new Map<string, ExactAvsBufferSaveGpuPass>();
  private readonly waterPasses = new Map<string, ExactAvsWaterGpuPass>();
  private detached = false;
  private readonly bank: ExactAvsGpuBufferBank;
  private readonly scheduler: RemasteredMirrorScheduler;
  private readonly buffers: GPUBuffer[] = [];
  private readonly owned: Array<{ destroy?(): void }> = [];
  private readonly rootPrimary: GPUBuffer;
  private readonly rootAlternate: GPUBuffer;
  private readonly nodes: readonly Node[];
  private frameReady = false;
  private skippedVisits = 0;
  /**
   * Components the classic executor would have counted as unsupported in the last frame (after a fresh load: in
   * the preinit frame). They are skipped here as they are there.
   */
  get unsupported(): number { return this.skippedVisits; }
  /** A compiled Texer or Texer II draws in the classic preinit frame. */
  private drawsAtPreinit = false;
  private destroyed = false;
  private failed = false;

  constructor(private readonly device: GPUDevice, private readonly graph: PackedAvsGpuFrameGraph,
    readonly preset: AvsPresetAst, readonly width: number, readonly height: number, options: RemasteredRuntimeOptions = {}) {
    // A resize transfer keeps the selection made at load; a fresh compile takes it from the caller.
    const exactDynamicMovementPaths = options.state ? [...options.state.exactDynamicMovementPaths] : options.exactDynamicMovementPaths;
    const gridDynamicMovementPaths = options.state ? [...options.state.gridDynamicMovementPaths] : options.gridDynamicMovementPaths;
    const exactMovementPaths = options.state ? [...options.state.exactMovementPaths] : options.exactMovementPaths;
    const classicRegistry = options.state ? options.state.classicRegistry : options.classicRegistry;
    const assessment = assessRemasteredPreset(preset, { exactDynamicMovementPaths, gridDynamicMovementPaths, exactMovementPaths, classicRegistry });
    if (!assessment.eligible) throw new Error(`REMASTERED rejected: ${assessment.reasons.join('; ')}`);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 || width * height >= 0x00400000) throw new RangeError('REMASTERED dimensions require >=2 and fewer than 4194304 pixels');
    if (width * height * 4 > Number(device.limits.maxStorageBufferBindingSize)) throw new RangeError('REMASTERED framebuffer exceeds storage binding limit');
    this.state = options.state ?? new RemasteredResidentState(preset, options.randomInt, options.now, options.exactDynamicMovementPaths, options.gridDynamicMovementPaths, options.exactMovementPaths, options.bitmapResolver, options.classicRegistry);
    if (options.state && options.classicRegistry && options.classicRegistry !== this.state.classicRegistry) throw new Error('REMASTERED classic registry changed across resize');
    if (options.state && options.exactDynamicMovementPaths &&
      (options.exactDynamicMovementPaths.length !== this.state.exactDynamicMovementPaths.size ||
        options.exactDynamicMovementPaths.some(path => !this.state.exactDynamicMovementPaths.has(path)))) {
      throw new Error('REMASTERED exact Dynamic Movement path selection changed across resize');
    }
    if (options.state && options.gridDynamicMovementPaths &&
      (options.gridDynamicMovementPaths.length !== this.state.gridDynamicMovementPaths.size ||
        options.gridDynamicMovementPaths.some(path => !this.state.gridDynamicMovementPaths.has(path)))) {
      throw new Error('REMASTERED grid Dynamic Movement path selection changed across resize');
    }
    if (options.state && options.exactMovementPaths &&
      (options.exactMovementPaths.length !== this.state.exactMovementPaths.size ||
        options.exactMovementPaths.some(path => !this.state.exactMovementPaths.has(path)))) {
      throw new Error('REMASTERED exact Movement path selection changed across resize');
    }
    this.state.attach(preset);
    this.bank = new ExactAvsGpuBufferBank(device, width, height);
    this.scheduler = this.state.scheduler;
    try {
      this.rootPrimary = this.createSurface('$root'); this.rootAlternate = this.createSurface('$root:alternate');
      this.nodes = this.compile(preset.components);
      if (!options.state) {
        this.preinitLists(this.nodes);
        if (this.drawsAtPreinit) this.preinitFrame();
      }
    } catch (error) { this.destroy(); throw error; }
  }

  /** Call once per displayed frame; no preinit/seek shortcut is supported. */
  update(audio: AvsAudioFrame): void {
    this.assertActive();
    if (this.frameReady) throw new Error('REMASTERED previous update was not encoded; reset/replay before dropping state');
    this.skippedVisits = 0;
    const visit = (nodes: readonly Node[], inherited: AvsLineRenderState, inheritedAudio: AvsAudioFrame): void => {
      const line = { ...inherited };
      let localAudio = inheritedAudio;
      for (const node of nodes) {
        if (node.kind === 'list') {
          const settings = node.component.list!;
          const frame = node.scheduler.visit(localAudio, localAudio.beat, false);
          node.frame = frame;
          // A skipped list runs none of its children, and its retained surface is released.
          if (!frame.enabled) { node.stale = true; continue; }
          node.input = node.inputs ? this.listBlend(node.inputs, settings.inputBlendMode, frame.alphaIn, settings.inputInvert) : null;
          node.output = node.outputs ? this.listBlend(node.outputs, settings.outputBlendMode, frame.alphaOut, settings.outputInvert) : null;
          const direct = settings.inputBlendMode === 1 && settings.outputBlendMode === 1;
          visit(node.children, direct ? defaultLine() : { ...line, blendMode: 0 }, frame.beat === localAudio.beat ? localAudio : { ...localAudio, beat: frame.beat });
          node.scheduler.consume();
        } else {
          if (node.skipped) { this.skippedVisits++; continue; }
          if (node.component.effectId === 40) applyLine(node.component, line);
          if (node.component.effectId === 33) {
            const beat = this.state.nextBeat(node.component, localAudio, line);
            if (beat !== localAudio.beat) localAudio = { ...localAudio, beat };
          }
          node.update?.(localAudio, line);
        }
      }
    };
    try { visit(this.nodes, defaultLine(), audio); }
    catch (error) { this.failed = true; throw error; }
    this.frameReady = true;
  }

  encode(context: AvsGpuPassContext): void {
    this.assertActive();
    if (!this.frameReady) throw new Error('REMASTERED requires update(audio) exactly once before encode');
    if (context.device !== this.device || context.width !== this.width || context.height !== this.height) throw new Error('REMASTERED device/dimensions changed; recompile');
    try {
      const pair = { current: this.rootPrimary, spare: this.rootAlternate };
      if (this.preset.clearEveryFrame) context.encoder.clearBuffer(pair.current);
      this.encodeNodes(context, this.nodes, pair);
      // Preserve the CPU executor's canonical primary retention, including when
      // an odd number of swapping effects ended the frame in the alternate.
      this.copy(context, pair.current, this.rootPrimary);
      this.copy(context, this.rootPrimary, context.target);
      this.frameReady = false;
    } catch (error) { this.failed = true; throw error; }
  }

  /** Transfers only CPU phase state. Old pass becomes unusable; caller must destroy its GPU resources. */
  detachStateForResize(): RemasteredResidentState {
    this.assertActive();
    if (this.frameReady) throw new Error('REMASTERED cannot resize with an unencoded update');
    for (const [path, pass] of this.bufferPasses) this.state.bufferPhases.set(path, pass.nextPhase);
    // Water keeps its previous frame per component; hand over the ones that drew at this size.
    for (const [path, pass] of this.waterPasses) if (pass.hasRun) this.state.shared.waterHistories.set(path, { pixels: this.width * this.height, buffer: pass.releasePrevious() });
    this.detached = true;
    this.state.detach();
    return this.state;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    // Without a resize hand-over the state is finished too: free the Water histories it still holds.
    if (!this.detached && this.state) {
      for (const saved of this.state.shared.waterHistories.values()) saved.buffer.destroy();
      this.state.shared.waterHistories.clear();
    }
    for (const pass of this.owned) pass.destroy?.();
    for (const buffer of this.buffers) buffer.destroy();
    this.bank?.destroy();
  }

  private compile(components: readonly AvsComponent[]): readonly Node[] {
    const result: Node[] = [];
    for (const component of components) {
      if (component.list) {
        const settings = component.list;
        if (!RemasteredListScheduler.canRender(component)) continue;
        const direct = settings.inputBlendMode === 1 && settings.outputBlendMode === 1;
        const needsPass = (mode: number) => !direct && mode !== 0 && mode !== 1;
        result.push({ kind: 'list', component, children: this.compile(component.children),
          primary: direct ? null : this.createSurface(`list:${component.path}:retained`),
          alternate: this.createSurface(`list:${component.path}:alternate`),
          scheduler: new RemasteredListScheduler(component, this.global, this.width, this.height),
          inputs: needsPass(settings.inputBlendMode) ? new Map() : null, outputs: needsPass(settings.outputBlendMode) ? new Map() : null,
          frame: { enabled: false, clear: false, alphaIn: settings.inputBlendValue, alphaOut: settings.outputBlendValue, beat: false },
          input: null, output: null, stale: false });
      } else result.push(this.compileLeaf(component));
    }
    return result;
  }

  private compileLeaf(component: AvsComponent): Leaf {
    // The same question the gate asked, of the same registry.
    if (!this.state.classicRegistry.handler(component)) return { kind: 'leaf', component, pass: null, skipped: true };
    const shared = compileRemasteredSharedEffect(this.device, this.graph, component, this.width, this.height, this.state.shared);
    if (shared) {
      if (shared.pass) this.owned.push(shared.pass);
      if (shared.pass instanceof ExactAvsWaterGpuPass) this.waterPasses.set(component.path, shared.pass);
      // The classic Convolution Filter has no preinit exit: in a preinit frame that holds sprites it filters them.
      if (component.apeId === AVS_CONVOLUTION_APE_ID && shared.pass) return { kind: 'leaf', component, ...shared, preinit: () => {} };
      return { kind: 'leaf', component, ...shared };
    }
    if (component.apeId === AVS_TEXER_APE_ID) {
      // Without its image the classic handler does nothing. It has no preinit exit either.
      const config = decodeAvsTexerConfig(component.payload), bitmap = this.state.bitmapResolver?.(config.image);
      if (!bitmap) return { kind: 'leaf', component, pass: null };
      this.drawsAtPreinit = true;
      return { kind: 'leaf', component, pass: this.own(new RemasteredTexerGpuPass(this.device, config, bitmap, this.width, this.height)), preinit: () => {} };
    }
    if (component.apeId === AVS_TEXER_II_APE_ID) {
      const config = decodeAvsTexer2Config(component.payload), bitmap = resolveAvsTexer2Bitmap(config.image, { bitmapResolver: this.state.bitmapResolver });
      let state = this.state.texers.get(component.path);
      if (!state) { state = new AvsTexer2State(config, this.global, component.path); this.state.texers.set(component.path, state); }
      const texer = this.own(new RemasteredTexer2GpuPass(this.device, config, state, bitmap, this.width, this.height));
      this.drawsAtPreinit = true;
      // The classic preinit call runs the scripts and draws, with silence, no beat and the default line state.
      return { kind: 'leaf', component, pass: texer, update: (audio, line) => texer.update(audio, line), preinit: () => texer.update(SILENCE, defaultLine(), true) };
    }
    let pass: PackedAvsGpuPass | null = null;
    let update: Leaf['update'];
    switch (component.effectId) {
      case 21: case 33: case 40: break;
      case 27: {
        if (!decodeAvsStarfield(component.payload).enabled) break;
        let state = this.state.starfields.get(component.path);
        if (!state) { state = new RemasteredStarfieldState(component, this.width, this.height); this.state.starfields.set(component.path, state); }
        const starfield = new RemasteredStarfieldGpuPass(this.device, component, this.width, this.height, state);
        pass = starfield; update = (audio, line) => starfield.update(audio, line); break;
      }
      case 25: {
        let state = this.state.clears.get(component.path);
        if (!state) { state = new RemasteredClearState(component); this.state.clears.set(component.path, state); }
        const clear = new RemasteredClearGpuPass(this.device, component, this.width, this.height, state);
        pass = clear; update = (audio, line) => clear.update(audio, line); break;
      }
      case 8: {
        let state = this.state.particles.get(component.path);
        if (!state) { state = new RemasteredMovingParticleState(component, this.width, this.height); this.state.particles.set(component.path, state); }
        const particle = new RemasteredMovingParticleGpuPass(this.device, component, this.width, this.height, state);
        pass = particle; update = (audio, line) => particle.update(audio, line); break;
      }
      case 5: {
        let state = this.state.beatClears.get(component.path);
        if (!state) { state = new RemasteredOnBeatClearState(component); this.state.beatClears.set(component.path, state); }
        const clear = new RemasteredOnBeatClearGpuPass(this.device, state, this.width, this.height);
        pass = clear; update = audio => clear.update(audio.beat); break;
      }
      case 14: case 17: case 19: {
        let state = this.state.sparseDraws.get(component.path);
        if (!state) { state = new RemasteredSparseDrawState(component, this.width, this.height); this.state.sparseDraws.set(component.path, state); }
        const draw = new RemasteredSparseDrawGpuPass(this.device, this.width, this.height, state);
        pass = draw; update = (audio, line) => draw.update(audio, line); break;
      }
      case 0: {
        let state = this.state.simples.get(component.path);
        if (!state) { state = new RemasteredSimpleState(component, this.width, this.height); this.state.simples.set(component.path, state); }
        const simple = new RemasteredSimpleGpuPass(this.device, component, this.width, this.height, state);
        pass = simple; update = (audio, line) => simple.update(audio, line); break;
      }
      case 29: {
        if (!decodeAvsBump(component.payload).enabled) break;
        let state = this.state.bumps.get(component.path);
        if (!state) { state = new RemasteredBumpState(component, this.global); this.state.bumps.set(component.path, state); }
        const bump = createRemasteredBumpPass(this.device, state, this.width, this.height);
        pass = bump; update = audio => bump.updateFrame(state.update(audio, this.width, this.height)); break;
      }
      case 36: {
        let state = this.state.scopes.get(component.path);
        if (!state) {
          state = new RemasteredSuperScopeState(component, this.width, this.height, this.global);
          this.state.scopes.set(component.path, state);
        }
        const scope = new RemasteredSuperScopeGpuPass(this.device, component, this.width, this.height, this.global, state);
        pass = scope; update = (audio, line) => scope.update(audio, line); break;
      }
      case 43: {
        const config = decodeAvsDynamicMovement(component.payload);
        const gridLane = this.state.gridDynamicMovementPaths.has(component.path);
        if (gridLane || this.state.exactDynamicMovementPaths.has(component.path)) {
          // Both lanes share the classic f64 VM/grid generator; they differ only in what crosses to the GPU.
          let generator = this.state.exactDynamics.get(component.path);
          if (!generator) {
            generator = new AvsDynamicMovementGpuMapGenerator(config, this.global, hashPath(component.path));
            this.state.exactDynamics.set(component.path, generator);
          }
          // A saved source is read from the shared bank; the bank also knows, in
          // update order, whether a Buffer Save has created it yet.
          const index = config.buffer - 1;
          const saved: AvsDynamicMovementSavedSource | undefined = config.buffer === 0 ? undefined
            : { exists: () => this.bank.isDeclared(index), resource: () => this.bank.resource(index, false) };
          const movement = gridLane ? new GridDynamicMovementGpuPass(this.device, generator, this.width, this.height, saved)
            : new EnhancedDynamicMovementGpuPass(this.device, generator, this.width, this.height, saved);
          pass = movement; update = audio => movement.update(audio); break;
        }
        const compiled = compileEnhancedDynamicMovementResident(config);
        if (!compiled.eligible) throw new Error(compiled.reason);
        let state = this.state.dynamics.get(component.path);
        if (!state) {
          state = new EnhancedDynamicMovementResidentState(config, compiled.program, this.global, hashPath(component.path));
          this.state.dynamics.set(component.path, state);
        }
        const movement = new EnhancedDynamicMovementResidentGpuPass(this.device, state, this.width, this.height);
        pass = movement; update = audio => movement.update(audio); break;
      }
      case 15: {
        const config = decodeAvsMovement(component.payload);
        if (config.effect === 0) break;
        if (config.sourceMapped !== 0) {
          // The table does not depend on the drawing direction; the inverse pass serves the frames the mode word turns inverse.
          const inverseConfig = { ...config, sourceMapped: 0 };
          const custom = this.state.exactMovementPaths.has(component.path);
          const map = custom ? buildExactAvsMovementGpuMap(inverseConfig, this.width, this.height, this.state.movementGlobal, component.path)
            : config.effect === 1 ? this.randomMovementMap(component.path, inverseConfig)
            : buildStaticAvsMovementGpuMap(inverseConfig, this.width, this.height);
          if (!map) throw new Error('Movement table is unavailable for this component');
          const inverse = custom || config.effect === 1 ? this.graph.compileExactMovementMap(inverseConfig, map) : this.graph.compileExactMovement(inverseConfig);
          let mode = this.state.movementModes.get(component.path);
          if (!mode) { mode = new RemasteredMovementModeState(config.sourceMapped); this.state.movementModes.set(component.path, mode); }
          const forward = new RemasteredMovementForwardGpuPass(this.device, this.width, this.height, map.packedCoordinates, config.blend, inverse, mode);
          pass = forward; update = audio => forward.update(audio.beat); break;
        }
        if (this.state.exactMovementPaths.has(component.path)) {
          // Classic builds this table at preinit and after each resize, in
          // component order, against the Movement register bank. Compiling
          // here keeps that order; the table is static until the next resize.
          const map = buildExactAvsMovementGpuMap(config, this.width, this.height, this.state.movementGlobal, component.path);
          if (!map) throw new Error('Exact Movement table is unavailable for this component');
          pass = this.graph.compileExactMovementMap(config, map);
        } else if (config.effect === 1) {
          const map = this.randomMovementMap(component.path, config);
          if (!map) throw new Error('Random Movement table is unavailable for this component');
          pass = this.graph.compileExactMovementMap(config, map);
        } else if (config.effect >= 2 && config.effect <= 17) pass = this.graph.compileExactMovement(config);
        else {
          const compiled = compileEnhancedMovementEelGpu(config);
          if (!compiled.eligible) throw new Error(compiled.reason);
          let state = this.state.movements.get(component.path);
          if (!state) {
            state = new EnhancedMovementEelGpuState(config, compiled.program, this.state.movementGlobal);
            this.state.movements.set(component.path, state);
          }
          const movement = new EnhancedMovementEelGpuPass(this.device, state, this.width, this.height);
          // Classic builds custom Movement during preinit, before any normal-frame scripts.
          movement.prepare();
          pass = movement; update = audio => movement.update(audio);
        }
        break;
      }
      case 24: {
        // The static table depends only on the path and frame size, so it is rebuilt with the pass. The per-frame
        // generator restarts with the frame size too, as the classic one does, so its state also lives in the pass.
        const grain = decodeRemasteredGrain(component);
        if (grain.enabled) pass = grain.staticGrain ? new RemasteredGrainGpuPass(this.device, component, this.width, this.height)
          : new RemasteredRandomGrainGpuPass(this.device, component, this.width, this.height);
        break;
      }
      case 41: {
        let state = this.state.interferences.get(component.path);
        if (!state) { state = new RemasteredInterferencesState(component); this.state.interferences.set(component.path, state); }
        if (!state.active) break;
        const interferences = new RemasteredInterferencesGpuPass(this.device, state, this.width, this.height);
        pass = interferences; update = audio => interferences.update(audio.beat); break;
      }
      case 35: {
        const config = decodeAvsDynamicDistanceModifier(component.payload);
        let state = this.state.distanceModifiers.get(component.path);
        if (!state) { state = new AvsDynamicDistanceModifierState(config, this.global, component.path); this.state.distanceModifiers.set(component.path, state); }
        const distance = new RemasteredDynamicDistanceModifierGpuPass(this.device, config, state, this.width, this.height);
        pass = distance; update = audio => distance.update(audio); break;
      }
      case 42: {
        const config = decodeAvsDynamicShift(component.payload);
        let state = this.state.dynamicShifts.get(component.path);
        if (!state) { state = new AvsDynamicShiftState(config, this.global, component.path); this.state.dynamicShifts.set(component.path, state); }
        const shift = new RemasteredDynamicShiftGpuPass(this.device, config, state, this.width, this.height);
        pass = shift; update = audio => shift.update(audio); break;
      }
      case 45: {
        const config = decodeAvsDynamicColorModifier(component.payload);
        let state = this.state.colorModifiers.get(component.path);
        if (!state) { state = new AvsDynamicColorModifierState(config, this.global, component.path); this.state.colorModifiers.set(component.path, state); }
        const color = new RemasteredDynamicColorModifierGpuPass(this.device, config, state, this.width, this.height);
        pass = color; update = audio => color.update(audio); break;
      }
      case 26: {
        const config = decodeAvsMirror(component.payload);
        if (!config.enabled) break;
        // Runtime, rather than the isolated terminal planner, owns all shared
        // smooth state and random mode scheduling at the AST operation point.
        const mirror = new ExactAvsMirrorGpuPass(this.device, { eligible: true, reason: null, width: this.width, height: this.height, framebufferBytes: this.width * this.height * 4, uniformBytes: 32 });
        pass = mirror; update = audio => mirror.updateFrame(this.scheduler.next(component.path, config, audio.beat)); break;
      }
      case 18: {
        const plan = planAvsResidentSurfaces({ ...this.preset, clearEveryFrame: false, components: [component] });
        const operation = plan.operations.find(op => op.kind === 'buffer-save');
        if (!operation || operation.kind !== 'buffer-save') throw new Error('Missing Buffer Save operation');
        const bufferPass = new ExactAvsBufferSaveGpuPass(this.device, this.bank, operation, this.state.bufferPhases.get(component.path) ?? 0);
        this.bufferPasses.set(component.path, bufferPass);
        // Store and alternating saves create the buffer on their first frame; readers ask the bank in update order.
        if (operation.createsBuffer) update = () => this.bank.declare(operation.bufferIndex);
        pass = bufferPass; break;
      }
      case 38: {
        const config = decodeAvsUniqueTone(component.payload);
        if (config.enabled) pass = new RemasteredUniqueToneGpuPass(this.device, config);
        break;
      }
      case 44: {
        const direction = word(component, 0, 0);
        if (direction === 0 || direction === 1) pass = this.graph.compileExactPointwise([{ kind: 'fast-brightness', direction }]);
        break;
      }
      default: throw new Error(`Unexpected REMASTERED renderer ${component.effectId}`);
    }
    if (pass) this.owned.push(pass);
    return { kind: 'leaf', component, pass, update };
  }

  private encodeNodes(context: AvsGpuPassContext, nodes: readonly Node[], pair: Pair): void {
    for (const node of nodes) {
      if (node.kind === 'leaf') {
        if (!node.pass) continue;
        node.pass.encode({ ...context, source: pair.current, target: pair.spare });
        const old = pair.current; pair.current = pair.spare; pair.spare = old;
        continue;
      }
      const settings = node.component.list!;
      if (!node.frame.enabled) continue;
      if (node.primary === null) {
        const local = { current: pair.current, spare: node.alternate };
        // CPU's replace/replace fast path intentionally ignores clear flag.
        this.encodeNodes(context, node.children, local);
        this.copy(context, local.current, pair.current);
        continue;
      }
      const local = { current: node.primary, spare: node.alternate };
      if (node.frame.clear || node.stale) context.encoder.clearBuffer(local.current);
      node.stale = false;
      if (settings.inputBlendMode === 1) this.copy(context, pair.current, local.current);
      else if (node.input) {
        node.input.encode({ ...context, source: pair.current, target: local.spare }, local.current, this.depth(settings.inputBlendMode, settings.inputBuffer));
        this.copy(context, local.spare, local.current);
      }
      this.encodeNodes(context, node.children, local);
      this.copy(context, local.current, node.primary);
      if (settings.outputBlendMode === 1) this.copy(context, node.primary, pair.current);
      else if (node.output) {
        node.output.encode({ ...context, source: node.primary, target: pair.spare }, pair.current, this.depth(settings.outputBlendMode, settings.outputBuffer));
        this.copy(context, pair.spare, pair.current);
      }
    }
  }

  /**
   * The CPU side of the classic preinit frame: arm every reachable beat gate, run each reachable list script once,
   * and run the leaves whose classic handlers act at preinit (Texer II's scripts).
   */
  private preinitLists(nodes: readonly Node[]): void {
    for (const node of nodes) {
      if (node.kind !== 'list') { if (node.skipped) this.skippedVisits++; node.preinit?.(); continue; }
      node.frame = node.scheduler.visit(SILENCE, false, true);
      if (!node.frame.enabled) continue;
      this.preinitLists(node.children);
      node.scheduler.consume();
    }
  }
  /**
   * The pixels of the classic preinit frame, for a preset whose Texer or Texer II draws in it. The classic executor
   * does not clear the frame, blends no list in or out, and leaves what was drawn in the root frame and in each
   * list's retained surface for the first real frame.
   */
  private preinitFrame(): void {
    const encoder = this.device.createCommandEncoder({ label: 'REMASTERED preinit frame' });
    const context: AvsGpuPassContext = { device: this.device, encoder, width: this.width, height: this.height, source: this.rootPrimary, target: this.rootAlternate };
    const walk = (nodes: readonly Node[], pair: Pair): void => {
      for (const node of nodes) {
        if (node.kind === 'leaf') {
          if (!node.pass || !node.preinit) continue;
          node.pass.encode({ ...context, source: pair.current, target: pair.spare });
          const old = pair.current; pair.current = pair.spare; pair.spare = old;
          continue;
        }
        if (!node.frame.enabled) continue;
        if (node.primary === null) {
          const local = { current: pair.current, spare: node.alternate };
          walk(node.children, local);
          this.copy(context, local.current, pair.current);
          continue;
        }
        const local = { current: node.primary, spare: node.alternate };
        if (node.frame.clear) encoder.clearBuffer(local.current);
        walk(node.children, local);
        this.copy(context, local.current, node.primary);
      }
    };
    const pair = { current: this.rootPrimary, spare: this.rootAlternate };
    walk(this.nodes, pair);
    this.copy(context, pair.current, this.rootPrimary);
    this.device.queue.submit([encoder.finish()]);
  }
  /** Built-in Movement 1 for this size, from the component's own random stream; a size it already has a table for reuses it. */
  private randomMovementMap(path: string, config: ReturnType<typeof decodeAvsMovement>) {
    let state = this.state.randomMovements.get(path);
    if (!state) { state = createAvsRandomMovementState(path); this.state.randomMovements.set(path, state); }
    return buildRandomAvsMovementGpuMap(config, this.width, this.height, state);
  }
  private listBlend(cache: Map<number, RemasteredListBlendGpuPass>, mode: number, amount: number, invert: boolean): RemasteredListBlendGpuPass {
    let pass = cache.get(amount);
    if (!pass) {
      pass = this.own(new RemasteredListBlendGpuPass(this.device, this.width, this.height, decodeAvsListBlend(mode), amount, invert));
      cache.set(amount, pass);
    }
    return pass;
  }
  private depth(mode: number, index: number): GPUBuffer | undefined {
    return mode === 12 ? this.bank.resource(Math.max(0, Math.min(7, index)), false) ?? undefined : undefined;
  }
  private copy(context: AvsGpuPassContext, source: GPUBuffer, target: GPUBuffer): void {
    if (source !== target) context.encoder.copyBufferToBuffer(source, 0, target, 0, this.width * this.height * 4);
  }
  private createSurface(label: string): GPUBuffer {
    const buffer = this.device.createBuffer({ label: `REMASTERED ${label}`, size: this.width * this.height * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.buffers.push(buffer); return buffer;
  }
  private own<T extends { destroy(): void }>(pass: T): T { this.owned.push(pass); return pass; }
  private assertActive(): void {
    if (this.destroyed || this.failed || this.detached) throw new Error('REMASTERED runtime is destroyed or failed; reset/recompile required');
  }
}

export function compileRemasteredPreset(graph: PackedAvsGpuFrameGraph, preset: AvsPresetAst, width: number, height: number, options: RemasteredRuntimeOptions = {}): RemasteredResidentGpuPass {
  return graph.compileExternalPass(device => new RemasteredResidentGpuPass(device, graph, preset, width, height, options)) as RemasteredResidentGpuPass;
}

/** The audio of the classic preinit frame. */
const SILENCE: AvsAudioFrame = { waveform: [new Uint8Array(576), new Uint8Array(576)], spectrum: [new Uint8Array(576), new Uint8Array(576)], beat: false, beatLevel: 0 };
function defaultLine(): AvsLineRenderState { return { blendMode: 0, adjustableAlpha: 0, lineWidth: 1 }; }
function applyLine(component: AvsComponent, line: AvsLineRenderState): void {
  const mode = word(component, 0, 0x80010000) >>> 0;
  if (!(mode & 0x80000000)) return;
  line.blendMode = mode & 255; line.adjustableAlpha = (mode >>> 8) & 255; line.lineWidth = (mode >>> 16) & 255;
}
function word(component: AvsComponent, offset: number, fallback: number): number {
  const bytes = component.payload;
  return offset + 4 <= bytes.length ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(offset, true) : fallback;
}
function hashPath(path: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < path.length; index++) hash = Math.imul(hash ^ path.charCodeAt(index), 0x01000193);
  return hash >>> 0;
}
