// The passcode screen: always loaded, unlike the other dialogs.
import { useState } from 'react';
import { useT } from '../i18n';
import { useLive } from '../store';
import { ModalLayer } from '../ui';

export function AuthGate() {
  const t = useT();
  const [pass, setPass] = useState('');
  const [err, setErr] = useState<false | 'bad' | 'wait' | 'net'>(false);
  const [waitMin, setWaitMin] = useState(0);
  const [busy, setBusy] = useState(false);
  const setUi = useLive(s => s.setUi);
  const submit = async () => {
    if (!pass || busy) return;
    setBusy(true);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const r = await fetch('/api/auth', { signal: controller.signal, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passcode: pass }), credentials: 'same-origin' });
      if (r.ok && (await r.json()).ok === true) { setUi({ authRequired: false }); }
      else if (r.status === 429) { const j = await r.json().catch(() => ({})); setWaitMin(Math.max(1, Math.ceil((j.retryAfterSec ?? 600) / 60))); setErr('wait'); }
      else setErr(r.status === 401 || r.status === 403 ? 'bad' : 'net');
    } catch { setErr('net'); } finally { clearTimeout(timeout); setBusy(false); }
  };
  return (
    <ModalLayer labelledBy="auth-title">
      <form className="drawer auth" onSubmit={e => { e.preventDefault(); submit(); }}>
        <header className="drawer-h"><h2 id="auth-title">{t('auth.title')}</h2></header>
        <div className="drawer-b">
          <p className="small muted">{t('auth.hint')}</p>
          <input type="password" data-initial-focus value={pass} onChange={e => { setPass(e.target.value); setErr(false); }} aria-label={t('auth.title')} placeholder={t('auth.ph')} autoComplete="current-password" />
          {err && <p className="note warn" role="alert" data-auth-err={err}>{err === 'wait' ? t('auth.wait', { n: waitMin }) : err === 'net' ? t('auth.net') : t('auth.bad')}</p>}
          <button className="btn mail-pri" type="submit" disabled={!pass || busy}>{t('auth.submit')}</button>
        </div>
      </form>
    </ModalLayer>
  );
}
