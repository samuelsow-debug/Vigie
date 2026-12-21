// Settings → Account: who is signed in, their PIN and, for an administrator, the people who can sign in.
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { authCall, authError, authState, signOut } from '../auth';
import type { AuthReply, AuthState, Person } from '../auth';
import { useT } from '../i18n';
import { NameInput, PinInput } from './AuthGate';

type Fail = Pick<AuthReply, 'code' | 'waitMin'> | null;

export function AccountSettings() {
  const t = useT();
  const [me, setMe] = useState<AuthState | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => { let on = true; authState().then(s => { if (on) setMe(s); }); return () => { on = false; }; }, []);
  if (!me?.required || !me.ok) return null;
  const leave = async () => { setFailed(!await signOut()); };
  return (
    <section className="set account">
      <h4>{t('acct')}</h4>
      <p className="acct-me">
        <span>{me.user ? <>{t('acct.as')} <b>{me.user.name}</b></> : t('acct.shared')}</span>
        <button className="btn btn-quiet" onClick={leave}>{t(!me.user && me.accounts ? 'acct.mine' : 'acct.out')}</button>
      </p>
      {failed && <p className="note warn" role="alert">{t('auth.net')}</p>}
      {me.user && <ChangePin />}
      {me.user?.admin && <People self={me.user.name} />}
      {!me.user && me.supported && !me.accounts && <Setup done={user => setMe({ ...me, user, accounts: true })} />}
    </section>
  );
}

function ChangePin() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ pin: '', next: '', again: '' });
  const [err, setErr] = useState<Fail>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => { setF({ ...f, [k]: v }); setErr(null); setDone(false); };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (f.next !== f.again) { setErr({ code: 'differ' }); return; }
    setBusy(true);
    const r = await authCall({ action: 'pin', pin: f.pin, newPin: f.next });
    setBusy(false);
    if (r.ok) { setF({ pin: '', next: '', again: '' }); setDone(true); setOpen(false); } else setErr(r);
  };
  return <>
    <details className="acct-fold" open={open} onToggle={e => { setOpen(e.currentTarget.open); if (e.currentTarget.open) setDone(false); }}>
      <summary>{t('acct.change')}</summary>
      <form onSubmit={save}>
        <PinInput label={t('acct.current')} value={f.pin} onChange={set('pin')} />
        <PinInput fresh label={t('auth.newPin')} value={f.next} onChange={set('next')} />
        <PinInput fresh label={t('auth.again')} value={f.again} onChange={set('again')} />
        {err && <p className="note warn" role="alert">{authError(t, err, 'auth.e.badPin')}</p>}
        <button className="btn" type="submit" disabled={busy || !f.pin || !f.next || !f.again}>{t('acct.save')}</button>
      </form>
    </details>
    {done && <p className="small" role="status">{t('acct.changed')}</p>}
  </>;
}

function Setup({ done }: { done: (u: AuthState['user']) => void }) {
  const t = useT();
  const [f, setF] = useState({ passcode: '', user: '', pin: '', again: '' });
  const [err, setErr] = useState<Fail>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (v: string) => { setF({ ...f, [k]: v }); setErr(null); };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (f.pin !== f.again) { setErr({ code: 'differ' }); return; }
    setBusy(true);
    const r = await authCall({ action: 'setup', passcode: f.passcode, user: f.user, pin: f.pin });
    setBusy(false);
    if (r.ok && r.body.user) done(r.body.user); else setErr(r);
  };
  return (
    <details className="acct-fold">
      <summary>{t('acct.setup')}</summary>
      <form onSubmit={save}>
        <p className="small muted">{t('acct.setupHelp')}</p>
        <label className="pin-field"><span>{t('acct.passcode')}</span>
          <input type="password" value={f.passcode} onChange={e => set('passcode')(e.target.value)} autoComplete="off" /></label>
        <NameInput label={t('auth.user')} value={f.user} onChange={set('user')} />
        <PinInput fresh label={t('auth.newPin')} value={f.pin} onChange={set('pin')} />
        <PinInput fresh label={t('auth.again')} value={f.again} onChange={set('again')} />
        {err && <p className="note warn" role="alert">{authError(t, err, 'auth.bad')}</p>}
        <button className="btn mail-pri" type="submit" disabled={busy || Object.values(f).some(v => !v)}>{t('acct.create')}</button>
      </form>
    </details>
  );
}

function People({ self }: { self: string }) {
  const t = useT();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [passcodeOff, setPasscodeOff] = useState(false);
  const [name, setName] = useState('');
  const [temp, setTemp] = useState<{ name: string; pin: string } | null>(null);
  const [err, setErr] = useState<Fail>(null);
  const [busy, setBusy] = useState(false);
  const run = async (body: Record<string, unknown>, who?: string) => {
    setBusy(true); setErr(null);
    const r = await authCall(body);
    setBusy(false);
    if (!r.ok) { setErr(r); return false; }
    if (r.body.users) setPeople(r.body.users);
    setPasscodeOff(r.body.passcodeOff === true);
    // a PIN on screen stays until the next one or until its person is removed: it cannot be shown again
    if (r.body.pin && who) setTemp({ name: who, pin: r.body.pin });
    return true;
  };
  useEffect(() => { run({ action: 'list' }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const who = name.trim().toLowerCase();
    if (who && !busy && await run({ action: 'add', user: who }, who)) setName('');
  };
  return (
    <div className="acct-people">
      <h4>{t('acct.people')}</h4>
      {people?.map(p => (
        <div className="acct-row" key={p.id} data-person={p.name}>
          <div><b>{p.name}</b>{p.name === self && <span className="muted"> ({t('acct.you')})</span>}
            {p.state !== 'ok' && <div className="small muted">{t(`acct.s.${p.state}`)}</div>}</div>
          <label className="lyr"><input type="checkbox" checked={p.admin} disabled={busy || p.name === self} onChange={e => run({ action: 'admin', id: p.id, on: e.target.checked })} /> {t('acct.admin')}</label>
          {p.name !== self && <span className="acct-do">
            <button className="btn btn-quiet" disabled={busy} aria-label={`${t('acct.reset')} — ${p.name}`} onClick={() => { if (window.confirm(t('acct.resetAsk', { u: p.name }))) run({ action: 'reset', id: p.id }, p.name); }}>{t('acct.reset')}</button>
            <button className="btn btn-quiet danger" disabled={busy} aria-label={`${t('acct.remove')} — ${p.name}`} onClick={async () => { if (window.confirm(t('acct.removeAsk', { u: p.name })) && await run({ action: 'remove', id: p.id }) && temp?.name === p.name) setTemp(null); }}>{t('acct.remove')}</button>
          </span>}
        </div>
      ))}
      {temp && <div className="note acct-temp" role="status">{t('acct.temp', { u: temp.name })}<strong>{temp.pin}</strong><span className="small">{t('acct.tempHelp')}</span></div>}
      {err && <p className="note warn" role="alert">{authError(t, err, 'auth.e.bad')}</p>}
      <form className="acct-add" onSubmit={add}>
        <NameInput off label={t('acct.addName')} value={name} onChange={v => { setName(v); setErr(null); }} />
        <button className="btn" type="submit" disabled={busy || !name.trim()}>{t('acct.add')}</button>
      </form>
      {people && <label className="lyr"><input type="checkbox" checked={!passcodeOff} disabled={busy}
        onChange={e => { const on = e.target.checked; if (on || window.confirm(t('acct.stopAsk'))) run({ action: 'passcode', on }); }} /> {t('acct.allowPass')}</label>}
    </div>
  );
}
