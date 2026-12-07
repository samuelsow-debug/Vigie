// What the manual's crosswind criteria add to the limits set in Settings (low-visibility clause, trace-depth limit).
// The numbers are NAV CANADA internal content: they are served behind the passcode (/api/tiers?what=xw), never
// written in this code. Without them the limits of Settings apply alone, as before.
import { create } from 'zustand';
import type { XwRules } from '../shared/wind';

interface S { rules: XwRules | null; state: 'idle' | 'loading' | 'ok' | 'none' }
export const useXwRules = create<S>(() => ({ rules: null, state: 'idle' }));

export function loadXwRules(): void {
  if (useXwRules.getState().state !== 'idle') return;
  useXwRules.setState({ state: 'loading' });
  fetch('/api/tiers?what=xw', { credentials: 'same-origin' })
    .then(async r => {
      if (r.status === 401) { useXwRules.setState({ state: 'idle' }); return; }   // asked again once the passcode is entered
      const j = r.ok ? ((await r.json()) as { configured?: boolean; lowVis?: XwRules['lowVis']; own?: XwRules['own'] }) : null;
      if (j?.configured) useXwRules.setState({ rules: { lowVis: j.lowVis ?? null, own: j.own ?? {} }, state: 'ok' });
      else useXwRules.setState({ state: 'none' });
    })
    .catch(() => useXwRules.setState({ state: 'idle' }));
}
