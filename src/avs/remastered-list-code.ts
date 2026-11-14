import { avsAudioSample } from './audio.ts';
import { compileAvsEel } from './eel/compiler.ts';
import type { AvsEelProgram, AvsEelVariableBinding } from './eel/types.ts';
import { AvsEelVm, type AvsEelGlobalState } from './eel/vm.ts';
import type { AvsAudioFrame, AvsComponent } from './types.ts';

/** What an Effect List does this frame, after its beat gate and its script. */
export interface RemasteredListFrame {
  readonly enabled: boolean;
  readonly clear: boolean;
  readonly alphaIn: number;
  readonly alphaOut: number;
  /** The beat its children see. */
  readonly beat: boolean;
}

/**
 * The classic Effect List scheduler for one list (executor.ts runList and
 * evaluateListCode), step for step: the beat gate that renders a list for N
 * frames after a beat, and the list script that may set enabled, clear,
 * alphain, alphaout and beat each frame.
 *
 * The classic executor drops this state on a resize and starts it without a
 * preinit pass, so a scheduler belongs to one frame size. On a fresh load the
 * classic runtime renders one preinit frame first, which arms every reachable
 * beat gate and runs each reachable script once; `preinit` is that visit.
 */
export class RemasteredListScheduler {
  private remaining = 0;
  /** Beat frames left after this frame's arming, to be consumed if the list renders. */
  private pending = 0;
  private vm: AvsEelVm | null = null;
  private init: AvsEelProgram | null = null;
  private frameCode: AvsEelProgram | null = null;
  private initialized = false;
  private variables: Record<'beat' | 'enabled' | 'w' | 'h' | 'clear' | 'alphaIn' | 'alphaOut', AvsEelVariableBinding> | null = null;
  constructor(readonly component: AvsComponent, private readonly global: AvsEelGlobalState, private readonly width: number, private readonly height: number) {
    if (!component.list) throw new RangeError('Expected an Effect List');
  }

  /** Whether this list can ever render: switched on, beat gated, or scripted. */
  static canRender(component: AvsComponent): boolean {
    return Boolean(component.list && (component.list.enabled || component.list.beatRender || component.listCode?.enabled));
  }

  /** One visit by the classic executor. Call `consume` after the children when the result is enabled. */
  visit(audio: AvsAudioFrame, beat: boolean, preinit: boolean): RemasteredListFrame {
    const settings = this.component.list!;
    let remaining = this.remaining;
    // Native AVS carries preinit in the high beat bit, so its beat gate is also armed during preinitialization.
    if ((beat || preinit) && settings.beatRender) { remaining = settings.beatRenderFrames; this.remaining = remaining; }
    this.pending = remaining;
    return this.evaluate(audio, preinit, beat, settings.enabled || remaining > 0, settings.clearEveryFrame, settings.inputBlendValue, settings.outputBlendValue);
  }
  /** The end of a rendered visit: one beat frame is used up. */
  consume(): void { if (this.pending > 0) this.remaining = this.pending - 1; }

  private evaluate(audio: AvsAudioFrame, preinit: boolean, beat: boolean, enabled: boolean, clear: boolean, alphaIn: number, alphaOut: number): RemasteredListFrame {
    const code = this.component.listCode;
    if (!code?.enabled) return { enabled, clear, alphaIn, alphaOut, beat };
    if (!this.vm) {
      const vm = new AvsEelVm({ global: this.global, seed: hashPath(this.component.path) });
      this.vm = vm; this.init = compileOrNull(code.init); this.frameCode = compileOrNull(code.frame);
      this.variables = { beat: vm.bindVariable('beat'), enabled: vm.bindVariable('enabled'), w: vm.bindVariable('w'), h: vm.bindVariable('h'),
        clear: vm.bindVariable('clear'), alphaIn: vm.bindVariable('alphain'), alphaOut: vm.bindVariable('alphaout') };
    }
    const vm = this.vm, vars = this.variables!;
    vm.setHost({
      getosc: (band, span, channel) => avsAudioSample(audio, 'osc', band, span, channel),
      getspec: (band, span, channel) => avsAudioSample(audio, 'spec', band, span, channel),
    });
    // The host resets these variables before init and before every frame; the script's own variables persist.
    setBinding(vars.beat, beat && !preinit ? 1 : 0);
    setBinding(vars.enabled, enabled ? 1 : 0);
    setBinding(vars.w, this.width);
    setBinding(vars.h, this.height);
    setBinding(vars.clear, clear ? 1 : 0);
    setBinding(vars.alphaIn, alphaIn / 255);
    setBinding(vars.alphaOut, alphaOut / 255);
    if (!this.initialized) { if (this.init) vm.execute(this.init); this.initialized = true; }
    if (this.frameCode) vm.execute(this.frameCode);
    return {
      enabled: eelSwitch(getBinding(vars.enabled)), clear: eelSwitch(getBinding(vars.clear)),
      alphaIn: alphaByte(getBinding(vars.alphaIn)), alphaOut: alphaByte(getBinding(vars.alphaOut)),
      beat: preinit ? beat : eelSwitch(getBinding(vars.beat)),
    };
  }
}

function compileOrNull(source: string): AvsEelProgram | null {
  if (!source.trim()) return null;
  try { return compileAvsEel(source); } catch { return null; }
}
function getBinding(binding: AvsEelVariableBinding): number { return binding.values[binding.index] ?? 0; }
function setBinding(binding: AvsEelVariableBinding, value: number): void { binding.values[binding.index] = Number.isFinite(value) ? value : 0; }
function eelSwitch(value: number): boolean { return value > 0.1 || value < -0.1; }
function alphaByte(value: number): number { const byte = Math.trunc(value * 255); return byte < 0 ? 0 : byte > 255 ? 255 : byte; }
function hashPath(path: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < path.length; index++) hash = Math.imul(hash ^ path.charCodeAt(index), 0x01000193);
  return hash >>> 0;
}
