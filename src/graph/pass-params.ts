// The parameters of every pass type, as the node editor sees them.
//
// The table itself is generated (`pass-params.generated.ts`, by
// tools/generate-pass-params.mjs) by probing each pass's uniform writer for the
// keys it reads. `check:fast` fails when a pass starts reading a key the table
// does not list, so the editor cannot silently lose a socket.
//
// Deliberately NOT a `ParamDescriptor`: descriptors carry hard bounds that
// `clampParam` enforces, and nobody has measured the real bounds of these keys
// yet. The range here is soft (a slider's travel); the stored value is never
// clamped, so a migrated preset keeps exactly the numbers it had.

import type { LayerFamily, ParamValue } from '../contracts.ts';
import { PASS_PARAMS } from './pass-params.generated.ts';

export interface PassParamSpec {
  /** The key the writer reads, and the one a new edit writes. */
  readonly key: string;
  readonly label: string;
  readonly unit: string;
  readonly kind: 'number' | 'boolean' | 'text';
  /** The pass's exported default for this key (or an alias), when it has one. */
  readonly default: ParamValue | null;
  /** Generic keys the writer reads when `key` is absent (V2 writers). A stored alias is kept as-is. */
  readonly aliases: readonly string[];
  /** Keys that end in X/Y(/Z) and share a prefix form one vector socket named by the prefix. */
  readonly vector?: string;
  readonly softMin: number;
  readonly softMax: number;
}

export interface PassTypeSpec {
  readonly family: LayerFamily;
  /** `accumulator` passes read the picture so far and take a frame input socket. */
  readonly input: 'none' | 'accumulator';
  readonly usesAudio: boolean;
  readonly history: boolean;
  readonly params: readonly PassParamSpec[];
}

export type PassParamTable = Readonly<Record<string, PassTypeSpec>>;

export { PASS_PARAMS };

export function passType(type: string): PassTypeSpec | null {
  return Object.prototype.hasOwnProperty.call(PASS_PARAMS, type) ? PASS_PARAMS[type]! : null;
}

/** Every pass type, in registry order (V2 first, as the add-layer menu presents them). */
export function passTypes(): readonly string[] {
  return Object.keys(PASS_PARAMS);
}

/**
 * The value a socket shows: the stored key, else its first stored alias, else
 * null ("the writer's own fallback"). Returns which key holds it, so an edit
 * can write back to the same key and keep the params exact.
 */
export function readPassParam(
  spec: PassParamSpec,
  params: Readonly<Record<string, ParamValue>>,
): { value: ParamValue | null; storedKey: string | null } {
  if (Object.prototype.hasOwnProperty.call(params, spec.key)) return { value: params[spec.key]!, storedKey: spec.key };
  for (const alias of spec.aliases) {
    if (Object.prototype.hasOwnProperty.call(params, alias)) return { value: params[alias]!, storedKey: alias };
  }
  return { value: null, storedKey: null };
}

/** Which spec a stored params key belongs to (a key or an alias), or null for a key no writer reads. */
export function specForStoredKey(type: string, key: string): PassParamSpec | null {
  const t = passType(type);
  if (!t) return null;
  return t.params.find((p) => p.key === key || p.aliases.includes(key)) ?? null;
}
