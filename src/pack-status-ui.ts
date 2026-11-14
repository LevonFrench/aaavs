// The Player's art/pack notice (DOM and timers, so it lives outside src/show: show code must stay a pure function of
// media time). The message text comes from src/show/pack-status.ts.
import type { ShowPackProvider } from './show/pack-host.ts';
import { parseShowPackSetting } from './show/pack-setting.ts';
import { describePackStatus } from './show/pack-status.ts';

export function mountPackStatus(provider: ShowPackProvider, parent: HTMLElement = document.body): { expect(id?: string): void; dispose(): void } {
  // Headless host contract fixtures expose only canvas-like nodes, not a DOM UI surface.
  if (typeof parent.setAttribute !== 'function') return { expect() {}, dispose() {} };
  const panel = document.createElement('div'), text = document.createElement('span'), retry = document.createElement('button');
  panel.id = 'show-pack-status'; panel.setAttribute('role', 'status'); panel.setAttribute('aria-live', 'polite');
  panel.style.cssText = 'position:fixed;left:12px;bottom:96px;z-index:30;max-width:calc(100vw - 24px);padding:6px 9px;background:#10121ded;color:#e2e7ef;font:12px system-ui;border:1px solid #586475;border-radius:4px;';
  retry.type = 'button'; retry.textContent = 'Retry art'; retry.style.marginLeft = '8px';
  retry.onclick = () => { void provider.reload(); };
  panel.append(text, retry); parent.append(panel);
  let expected: string | undefined;
  const query = new URLSearchParams(globalThis.location?.search ?? '').get('pack');
  const invalid = query !== null && query.trim() !== '' && !['off', 'none'].includes(query.trim()) && parseShowPackSetting(query) === null;
  // A notice, not a fixture: hidden when there is nothing to say (no pack wanted, or the wanted pack is loaded and was
  // announced), shown for a few seconds when the art state changes, longer for errors. The text stays in the element.
  panel.hidden = true;
  let shown = '', timer: ReturnType<typeof setTimeout> | undefined;
  const render = () => {
    const st = provider.state, message = invalid ? 'Art: procedural fallback — invalid pack setting in URL' : describePackStatus(st, expected);
    text.textContent = message;
    retry.hidden = invalid || st.state === 'off'; retry.disabled = st.state === 'loading';
    const silent = !invalid && st.state === 'off' && !expected;
    const failed = invalid || st.state === 'error' || st.state === 'absent' || st.state === 'invalid' || !!expected && st.state === 'loaded' && st.id !== expected;
    if (silent) { panel.hidden = true; shown = message; if (timer) clearTimeout(timer); return; }
    if (message === shown) return;
    shown = message; panel.hidden = false;
    if (timer) clearTimeout(timer);
    if (st.state !== 'loading') timer = setTimeout(() => { panel.hidden = true; }, failed ? 10000 : 4000);
  };
  const unsubscribe = provider.subscribe(render);
  return { expect(id) { expected = id; render(); }, dispose() { unsubscribe(); if (timer) clearTimeout(timer); panel.remove(); } };
}
