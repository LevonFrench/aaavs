/** One-way, bounded state for a WebGPU device loss. There is deliberately no retry path. */
export interface GpuLossInfo {
  readonly reason: string;
  readonly message: string;
}

export interface GpuLossState {
  readonly info: GpuLossInfo | null;
  readonly lost: boolean;
  markLost(reason: unknown, message?: unknown): boolean;
  subscribe(listener: (info: GpuLossInfo) => void): () => void;
}

function safePart(value: unknown, fallback: string): string {
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.slice(0, 160) || fallback;
}

export function createGpuLossState(): GpuLossState {
  let current: GpuLossInfo | null = null;
  const listeners = new Set<(info: GpuLossInfo) => void>();
  return {
    get info() { return current; },
    get lost() { return current !== null; },
    markLost(reason, message = '') {
      if (current) return false;
      current = Object.freeze({ reason: safePart(reason, 'unknown'), message: safePart(message, '') });
      for (const listener of listeners) {
        try { listener(current); } catch (error) { console.error('[gpu] loss observer failed', error); }
      }
      listeners.clear();
      return true;
    },
    subscribe(listener) {
      if (current) listener(current);
      else listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Observe a device's one-shot loss promise and translate it to the shared latch. */
export function watchGpuDeviceLoss(
  lost: Promise<{ reason: unknown; message: unknown }>,
  state: GpuLossState,
  diagnostic: (message: string) => void = (message) => console.error(message),
): void {
  void lost.then((info) => {
    if (state.markLost(info.reason, info.message)) {
      diagnostic('[gpu] device lost: ' + String(info.reason) + ' — ' + String(info.message));
    }
  }).catch((error: unknown) => {
    if (state.markLost('unknown', error instanceof Error ? error.message : String(error))) {
      diagnostic('[gpu] device loss notification failed: ' + String(error));
    }
  });
}

export type GpuLossSurface = 'studio' | 'projector';

export function gpuLossGuidance(_info: GpuLossInfo, surface: GpuLossSurface): string {
  return surface === 'studio'
    ? 'Graphics preview stopped. Editing and saving remain available. Save your edits, then reload this window.'
    : 'Graphics output stopped. Save edits in the control window, then reload this projector window.';
}

/** Keep the failure visible without disabling the surrounding controls or stealing pointer input. */
export function installGpuLossNotice(state: GpuLossState, surface: GpuLossSurface, documentRef: Document = document): HTMLElement {
  let notice = documentRef.getElementById('aaavs-gpu-loss-notice');
  if (!notice) {
    notice = documentRef.createElement('div');
    notice.id = 'aaavs-gpu-loss-notice';
    notice.setAttribute('role', 'alert');
    notice.setAttribute('aria-live', 'assertive');
    notice.style.cssText = [
      'position:fixed', 'top:12px', 'left:50%', 'transform:translateX(-50%)',
      'z-index:2147483647', 'max-width:min(880px,calc(100vw - 32px))',
      'padding:12px 16px', 'border:1px solid #f0a43a', 'border-radius:4px',
      'background:#17130f', 'color:#ffe6bd', 'font:600 14px/1.45 system-ui,sans-serif',
      'box-shadow:0 3px 16px #0009', 'pointer-events:none',
    ].join(';');
    notice.hidden = true;
    documentRef.body.append(notice);
  }
  state.subscribe((info) => {
    notice!.textContent = gpuLossGuidance(info, surface);
    notice!.hidden = false;
  });
  return notice;
}
