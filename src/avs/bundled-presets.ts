import * as generated from './bundled-presets.generated.ts';

const BUNDLED_AVS_PRESET_CATALOG = generated.BUNDLED_AVS_PRESET_CATALOG;
/** Release builds swap in a generated catalog carrying this label; the unchanged dev catalog uses its historical label. */
export const BUNDLED_AVS_LABEL = (generated as typeof generated & { BUNDLED_AVS_LABEL?: string }).BUNDLED_AVS_LABEL
  ?? 'Community + Winamp 5 Picks';

export interface BundledAvsPreset {
  readonly id: string;
  readonly name: string;
  readonly fileName: string;
  readonly collection: string;
  readonly url: string;
}

/** The presets bundled by this build's catalog (the full development bank or the release allowlist). */
export const BUNDLED_AVS_PRESETS: readonly BundledAvsPreset[] = BUNDLED_AVS_PRESET_CATALOG;

export async function fetchBundledAvsPreset(preset: BundledAvsPreset): Promise<Uint8Array> {
  const response = await fetch(new URL(preset.url, import.meta.url));
  if (!response.ok) throw new Error(`Could not load ${preset.fileName}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
