import type { AvsFrameGraphCapability, AvsGpuPassContext, PackedAvsGpuPass } from './gpu-frame-graph.ts';
import { AvsColorMapScheduler, type AvsColorMapConfig } from './effects/color-map.ts';
import { assessExactGpuColorMap, ExactAvsColorMapGpuPass } from './effects/color-map-gpu.ts';

export const REMASTERED_COLOR_MAP_CAPABILITY: AvsFrameGraphCapability = {
  id: 'remastered-color-map-dynamic-lut', backend: 'webgpu', lane: '120', byteExact: true,
  reason: 'Classic CPU beat/LUT scheduler plus the shared exact packed GPU key/blend kernel; only a 1 KiB LUT crosses to GPU.',
};

/** Cycled selection is CPU scheduled; pixel eligibility remains the exact kernel's. */
export function assessRemasteredColorMap(config: AvsColorMapConfig): { readonly eligible: boolean; readonly reason: string } {
  return assessExactGpuColorMap(pixelKernelConfig(config));
}

/** Classic keeps LUT zero when every editor enable flag is off. The CPU
 * scheduler still sees the original flags; only the static kernel initializer
 * needs a selected table before its first per-frame upload.
 */
function pixelKernelConfig(config: AvsColorMapConfig): AvsColorMapConfig {
  const maps = config.maps.some(map => map.enabled) ? config.maps
    : config.maps.map((map, index) => index === 0 ? { ...map, enabled: true } : map);
  return { ...config, mapCycleMode: 0, maps };
}

/** Own independently of GPU resources, and reuse at completed-frame resize. */
export class RemasteredColorMapState extends AvsColorMapScheduler {}

export class RemasteredColorMapGpuPass implements PackedAvsGpuPass {
  readonly capability = REMASTERED_COLOR_MAP_CAPABILITY;
  private readonly pass: ExactAvsColorMapGpuPass;
  constructor(private readonly device: GPUDevice, readonly state: RemasteredColorMapState) {
    // Shader key/blend dispatch is identical for static and beat-cycled LUTs.
    this.pass = new ExactAvsColorMapGpuPass(device, pixelKernelConfig(state.config));
  }
  /** Once per executed frame before encode; never call during preinit.
   * The previous frame must already be submitted before this upload.
   */
  update(beat: boolean): void { this.pass.updateTable(this.device, this.state.next(beat)); }
  encode(context: AvsGpuPassContext): void { this.pass.encode(context); }
  /** Frees GPU resources only; the caller's CPU state remains reusable. */
  destroy(): void { this.pass.destroy(); }
}
