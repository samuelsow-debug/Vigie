// The sign-in screen: always loaded, unlike the other dialogs.
import { useEffect, useRef, useState } from 'react';
import { authCall, authError, authState } from '../auth';
import type { AuthReply, AuthState } from '../auth';
import { useT } from '../i18n';
import { useLive } from '../store';
import { ModalLayer } from '../ui';

export function PinInput({ label, value, onChange, fresh }: { label: string; value: string; onChange: (v: string) => void; fresh?: boolean }) {
  return <label className="pin-field"><span>{label}</span>
    <input type="password" inputMode="numeric" maxLength={12} value={value} onChange={e => onChange(e.target.value.replace(/\D/g, ''))}
      autoComplete={fresh ? 'new-password' : 'current-password'} />
  </label>;
}
export function NameInput({ label, value, onChange, off }: { label: string; value: string; onChange: (v: string) => void; off?: boolean }) {
  return <label className="pin-field"><span>{label}</span>
    <input type="text" maxLength={32} value={value} onChange={e => onChange(e.target.value)} autoComplete={off ? 'off' : 'username'}
      autoCapitalize="none" autoCorrect="off" spellCheck={false} />
  </label>;
}

export function AuthGate() {
  const t = useT();
  const setUi = useLive(s => s.setUi);
  const [state, setState] = useState<AuthState | null>(null);
  const [mode, setMode] = useState<'load' | 'user' | 'pass' | 'change'>('load');
  const [pass, setPass] = useState('');
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [err, setErr] = useState<Pick<AuthReply, 'code' | 'waitMin'> | null>(null);
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    let on = true;
    authState().then(s => { if (on) { setState(s); setMode(s?.accounts ? 'user' : 'pass'); } });
    return () => { on = false; };
  }, []);
  useEffect(() => { if (mode !== 'load') form.current?.querySelector('input')?.focus(); }, [mode]);

  const go = (m: typeof mode) => { setMode(m); setErr(null); };
  const edit = (set: (v: string) => void) => (v: string) => { set(v); setErr(null); };
  const ready = mode === 'pass' ? pass : mode === 'user' ? name.trim() && pin : mode === 'change' ? next && again : '';
  const submit = async () => {
    if (!ready || busy) return;
    if (mode === 'change' && next !== again) { setErr({ code: 'differ' }); return; }
    setBusy(true);
    const r = await authCall(mode === 'pass' ? { passcode: pass } : { user: name, pin, ...(mode === 'change' ? { newPin: next } : {}) });
    setBusy(false);
    if (r.ok) setUi({ authRequired: false });
    else if (r.code === 'change') go('change');
    else {
      if (r.code === 'off') { setState(s => s && { ...s, accounts: true, passcode: false }); setMode('user'); }
      setErr(r);
    }
  };
  return (
    <ModalLayer labelledBy="auth-title">
      <form ref={form} className="drawer auth" aria-busy={mode === 'load' || busy} onSubmit={e => { e.preventDefault(); submit(); }}>
        <header className="drawer-h"><h2 id="auth-title" tabIndex={-1} data-initial-focus={mode === 'load' ? '' : undefined}>{t('auth.title')}</h2></header>
        <div className="drawer-b">
          {mode === 'pass' && <>
            <p className="small muted">{t('auth.hint')}</p>
            <label className="pin-field"><span>{t('auth.ph')}</span>
              <input type="password" value={pass} onChange={e => edit(setPass)(e.target.value)} autoComplete="current-password" /></label>
          </>}
          {mode === 'user' && <>
            <p className="small muted">{t('auth.hintUser')}</p>
            <NameInput label={t('auth.user')} value={name} onChange={edit(setName)} />
            <PinInput label={t('auth.pin')} value={pin} onChange={edit(setPin)} />
          </>}
          {mode === 'change' && <>
            <p>{t('auth.choose', { u: name.trim().toLowerCase() })}</p>
            <PinInput fresh label={t('auth.newPin')} value={next} onChange={edit(setNext)} />
            <PinInput fresh label={t('auth.again')} value={again} onChange={edit(setAgain)} />
          </>}
          {err && <p className="note warn" role="alert" data-auth-err={err.code}>{authError(t, err, mode === 'pass' ? 'auth.bad' : 'auth.e.bad')}</p>}
          <button className="btn mail-pri" type="submit" disabled={!ready || busy}>{t('auth.submit')}</button>
          {mode === 'user' && state?.passcode && <button className="btn btn-quiet auth-other" type="button" onClick={() => go('pass')}>{t('auth.usePass')}</button>}
          {mode === 'pass' && state?.accounts && <button className="btn btn-quiet auth-other" type="button" onClick={() => go('user')}>{t('auth.useUser')}</button>}
        </div>
      </form>
    </ModalLayer>
  );
}
