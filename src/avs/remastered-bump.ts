import { avsAudioSample } from './audio.ts';
import { compileAvsEel } from './eel/compiler.ts';
import type { AvsEelProgram } from './eel/types.ts';
import { AvsEelGlobalState, AvsEelVm } from './eel/vm.ts';
import type { AvsAudioFrame, AvsComponent } from './types.ts';
import { decodeAvsBump, type AvsBumpConfig } from './effects/bump.ts';
import { ExactAvsBumpGpuPass, type ExactAvsBumpGpuFrame } from './effects/bump-gpu.ts';

export interface RemasteredBumpAssessment { readonly eligible: boolean; readonly reason?: string }

/** The exact kernel reads its depth from the current packed source surface. */
export function assessRemasteredBump(config: AvsBumpConfig): RemasteredBumpAssessment {
  if (!config.enabled) return { eligible: true };
  if (config.buffer !== 0) return { eligible: false, reason: 'Bump global depth buffer is not bound to the resident kernel' };
  return { eligible: true };
}

/** CPU-only classic EEL and beat scheduler. Keep this object across completed-frame resize. */
export class RemasteredBumpState {
  readonly config: AvsBumpConfig;
  private readonly vm: AvsEelVm;
  private readonly frame: AvsEelProgram | null;
  private readonly beat: AvsEelProgram | null;
  private readonly init: AvsEelProgram | null;
  private initialized = false;
  private currentDepth: number;
  private beatFrames = 0;

  constructor(component: AvsComponent, global: AvsEelGlobalState) {
    this.config = decodeAvsBump(component.payload);
    const assessment = assessRemasteredBump(this.config);
    if (!assessment.eligible) throw new Error(assessment.reason);
    if (!this.config.enabled) throw new Error('Disabled Bump needs no resident state');
    this.vm = new AvsEelVm({ global, seed: hashPath(component.path) });
    this.vm.set('bi', 1);
    this.frame = compileOrNull(this.config.frame);
    this.beat = compileOrNull(this.config.beat);
    this.init = compileOrNull(this.config.init);
    this.currentDepth = this.config.depth;
  }

  update(audio: AvsAudioFrame, width: number, height: number): ExactAvsBumpGpuFrame {
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
      throw new RangeError('Bump dimensions must be positive integers');
    }
    this.vm.setHost({
      getosc: (band, sampleWidth, channel) => avsAudioSample(audio, 'osc', band, sampleWidth, channel),
      getspec: (band, sampleWidth, channel) => avsAudioSample(audio, 'spec', band, sampleWidth, channel),
    });
    if (!this.initialized) { execute(this.init, this.vm); this.initialized = true; }
    execute(this.frame, this.vm);
    if (audio.beat) execute(this.beat, this.vm);
    // The classic renderer updates these only after the scripts have run.
    this.vm.set('isbeat', audio.beat ? -1 : 1);
    this.vm.set('islbeat', this.beatFrames ? -1 : 1);
    if (this.config.onBeat && audio.beat) {
      this.currentDepth = this.config.beatDepth;
      this.beatFrames = this.config.beatDurationFrames;
    } else if (!this.beatFrames) this.currentDepth = this.config.depth;

    const lightX = clamp(Math.trunc(this.vm.get('x') * width / (this.config.oldStyle ? 100 : 1)), 0, width);
    const lightY = clamp(Math.trunc(this.vm.get('y') * height / (this.config.oldStyle ? 100 : 1)), 0, height);
    const intensity = clamp(this.vm.get('bi'), 0, 1);
    this.vm.set('bi', intensity);
    this.currentDepth = Math.trunc(this.currentDepth * intensity);
    const result = { currentDepth: this.currentDepth, lightX, lightY };
    if (this.beatFrames) {
      this.beatFrames--;
      if (this.beatFrames) {
        const step = Math.trunc(Math.abs(this.config.depth - this.config.beatDepth) / this.config.beatDurationFrames);
        this.currentDepth += step * (this.config.beatDepth > this.config.depth ? -1 : 1);
      }
    }
    return result;
  }
}

/** Creates only GPU resources; the caller owns scheduling and retains the CPU state. */
export function createRemasteredBumpPass(device: GPUDevice, state: RemasteredBumpState, width: number, height: number): ExactAvsBumpGpuPass {
  return new ExactAvsBumpGpuPass(device, state.config, width, height, { terminal: true });
}

function compileOrNull(source: string): AvsEelProgram | null {
  if (!source.trim()) return null;
  try { return compileAvsEel(source); } catch { return null; }
}
function execute(program: AvsEelProgram | null, vm: AvsEelVm): number { return program ? vm.execute(program) : 0; }
function clamp(value: number, minimum: number, maximum: number): number {
  return value < minimum ? minimum : value > maximum ? maximum : value;
}
function hashPath(path: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}
