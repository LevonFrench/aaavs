import type { ShowPackState } from './pack-host.ts';

/** Distinguish preset readiness from artwork readiness without requiring DevTools. */
export function describePackStatus(state: ShowPackState, expected?: string): string {
  if (state.state === 'loading') return `Art: loading private pack ${state.id}; procedural preview`;
  if (state.state === 'loaded') return expected && expected !== state.id
    ? `Art: procedural fallback — requires ${expected}; private pack ${state.id} loaded`
    : `Art: private pack ${state.id} loaded`;
  if (state.state === 'off') return `Art: procedural fallback — private pack off${expected ? `; requires ${expected}` : ''}`;
  if(state.state === 'error') return `Art: ${state.id}: ${state.issues[0]?.message ?? 'load failed'}; procedural fallback. Retry art.`;
  return `Art: procedural fallback — ${state.id} ${state.state === 'absent' ? 'unavailable' : 'invalid'}. Check the server pack setting, then retry.`;
}
