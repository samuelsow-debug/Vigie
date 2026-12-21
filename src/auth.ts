// Calls to /api/auth, shared by the sign-in screen and the account settings.
import type { useT } from './i18n';
import { useLive } from './store';

export interface AuthState { required: boolean; ok: boolean; user?: { name: string; admin: boolean } | null; supported?: boolean; accounts?: boolean; passcode?: boolean }
export interface Person { id: string; name: string; admin: boolean; last: number | null; state: 'ok' | 'new' | 'expired' | 'locked' }
export interface AuthReply { ok: boolean; status: number; code?: string; waitMin?: number; body: { user?: AuthState['user']; pin?: string; users?: Person[]; passcodeOff?: boolean } }

async function request(init?: RequestInit): Promise<Response> {
  return fetch('/api/auth', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(20_000), ...init });
}
export async function authState(): Promise<AuthState | null> {
  try { const r = await request(); return r.ok ? await r.json() as AuthState : null; } catch { return null; }
}
/** Never throws: a server out of reach is the code `net`. */
export async function authCall(body: Record<string, unknown>): Promise<AuthReply> {
  try {
    const r = await request({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({})) ?? {};
    if (r.ok && j.ok === true) return { ok: true, status: r.status, body: j };
    if (r.status === 429) return { ok: false, status: 429, code: j.error === 'locked' ? 'locked' : 'wait', waitMin: Math.max(1, Math.ceil((j.retryAfterSec ?? 600) / 60)), body: {} };
    // signed out meanwhile (removed, or the PIN changed elsewhere): back to the sign-in screen
    if (r.status === 401 && j.auth) { useLive.getState().setUi({ authRequired: true }); return { ok: false, status: 401, code: 'other', body: {} }; }
    return { ok: false, status: r.status, code: j.code ?? (r.status === 401 ? 'bad' : r.status >= 500 ? 'net' : 'other'), body: {} };
  } catch { return { ok: false, status: 0, code: 'net', body: {} }; }
}
const KNOWN = ['locked', 'off', 'differ', 'pin', 'weak', 'same', 'name', 'exists', 'last', 'unavailable'] as const;
export function authError(t: ReturnType<typeof useT>, r: Pick<AuthReply, 'code' | 'waitMin'>, bad: 'auth.bad' | 'auth.e.bad' | 'auth.e.badPin'): string {
  if (r.code === 'bad') return t(bad);
  if (r.code === 'wait') return t('auth.wait', { n: r.waitMin ?? 10 });
  if (r.code === 'net') return t('auth.net');
  const k = KNOWN.find(x => x === r.code);
  return k ? t(`auth.e.${k}`, { n: r.waitMin ?? 15 }) : t('auth.e.other');
}
/** True when signed out; the page restarts so that nothing already loaded stays in view. */
export async function signOut(): Promise<boolean> {
  const { ok } = await authCall({ action: 'signout' });
  if (ok) location.reload();
  return ok;
}
