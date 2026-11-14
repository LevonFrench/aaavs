import { parseNervPreset } from './nerv-preset.ts';
import { SHOW_DEFS, isShowId, type ShowId } from './shows/defs.ts';
import { isPackId } from './asset-packs/paths.ts';

export interface ShowPreset { readonly show: ShowId; readonly plate: string; readonly pack?: string }
/** Both dialects are data only. The legacy parser remains byte-for-byte unchanged. */
export function parseShowPreset(bytes: ArrayBuffer): ShowPreset {
  if (bytes.byteLength > 4096) throw Error('Show preset is too large');
  const v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (v?.format === 'mpcaaavs-nerv') return { show: 'nerv', plate: parseNervPreset(bytes) };
  if (!v || typeof v !== 'object' || Array.isArray(v) || v.format !== 'aaavs-show' || v.version !== 1
    || Object.keys(v).some(k => !['format', 'version', 'show', 'plate', 'pack'].includes(k))
    || !isShowId(v.show) || typeof v.plate !== 'string' || !Object.hasOwn(SHOW_DEFS[v.show as ShowId].plates, v.plate)
    || v.pack !== undefined && !isPackId(v.pack)) throw Error('Invalid show preset');
  return { show: v.show, plate: v.plate, ...(v.pack === undefined ? {} : { pack: v.pack }) };
}
