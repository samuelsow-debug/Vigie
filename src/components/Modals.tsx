// Settings, change acknowledgements, airport search, sources/limitations, passcode gate.
import { useMemo, useState } from 'react';
import { tzdataOutdated } from '../../shared/tz';
import { AIRPORT_META, getAirport, searchAirports } from '../airports';
import { useT } from '../i18n';
import { defaultPrefs, useLive, usePersist, type AtisSourceKey } from '../store';
import { DEFAULT_LIMITS, type WindLimits } from '../../shared/wind';
import { Drawer, Kv, ModalLayer, Seg, useFmt } from '../ui';
import { useXwRules } from '../xwRules';

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const reset = usePersist(s => s.resetAll);
  const health = useLive(s => s.feeds.health.data) as { atis?: Record<string, boolean>; warnings?: string[]; auth?: boolean; version?: string } | null;
  const setUi = useLive(s => s.setUi);
  const srcs: AtisSourceKey[] = ['arinc', 'aeroview', 'custom', 'atisguru', 'manual'];
  return (
    <Drawer title={t('settings')} onClose={onClose}>
      {tzdataOutdated() && <p className="note warn">{t('set.tzWarn')}</p>}
      {health?.warnings?.map(w => <p key={w} className="note warn">{t('set.serverWarn')}: {w}</p>)}
      <section className="set">
        <h4>{t('set.general')}</h4>
        <Kv k={t('set.lang')}><Seg label={t('set.lang')} value={prefs.lang} onChange={v => patch({ lang: v })} options={[{ v: 'en', label: 'English' }, { v: 'fr', label: 'Français' }]} /></Kv>
        <Kv k={t('set.theme')}><Seg label={t('set.theme')} value={prefs.theme} onChange={v => patch({ theme: v })} options={[{ v: 'light', label: t('set.theme.light') }, { v: 'dark', label: t('set.theme.dark') }, { v: 'auto', label: t('set.theme.auto') }]} /></Kv>
        <Kv k={t('set.time')}><Seg label={t('set.time')} value={prefs.timeMode} onChange={v => patch({ timeMode: v })} options={[{ v: 'utc', label: 'UTC (Z)' }, { v: 'local', label: t('time.localHint') }]} /></Kv>
        <Kv k={t('set.homeTz')}>
          <select value={prefs.homeTz} onChange={e => patch({ homeTz: e.target.value })}>
            {['America/St_Johns', 'America/Halifax', 'America/Moncton', 'America/Toronto', 'America/Winnipeg', 'America/Regina', 'America/Edmonton', 'America/Vancouver'].map(z => <option key={z}>{z}</option>)}
          </select>
        </Kv>
        <Kv k={t('set.visM')}><Seg label={t('set.visM')} value={prefs.visMetres ? 'm' : 'sm'} onChange={v => patch({ visMetres: v === 'm' })} options={[{ v: 'sm', label: 'SM' }, { v: 'm', label: t('set.visM.both') }]} /></Kv>
        <Kv k={t('set.rvrM')}><Seg label={t('set.rvrM')} value={prefs.rvrMetres ? 'm' : 'ft'} onChange={v => patch({ rvrMetres: v === 'm' })} options={[{ v: 'ft', label: prefs.lang === 'fr' ? 'pi' : 'ft' }, { v: 'm', label: t('set.rvrM.both') }]} /></Kv>
        <Kv k={t('set.magnetic')}><Seg label={t('set.magnetic')} value={prefs.magnetic ? 'M' : 'T'} onChange={v => patch({ magnetic: v === 'M' })} options={[{ v: 'M', label: t('xw.mag') }, { v: 'T', label: t('xw.true') }]} /></Kv>
      </section>
      <LimitsSettings />
      <section className="set">
        <h4>{t('set.refresh')}</h4>
        <Seg label={t('set.refresh')} value={prefs.refreshSec} onChange={v => patch({ refreshSec: v })} options={[{ v: 60, label: '1 min' }, { v: 120, label: '2 min' }, { v: 300, label: '5 min' }, { v: 600, label: '10 min' }, { v: 0, label: t('set.refresh.off') }]} />
        <h4>{t('set.stale')}</h4>
        <AgeSetting label={t('set.staleMetar')} value={prefs.staleMetarMin} save={n => patch({ staleMetarMin: n })} />
        <AgeSetting label={t('set.staleAtis')} value={prefs.staleAtisMin} save={n => patch({ staleAtisMin: n })} />
      </section>
      <section className="set">
        <h4>{t('set.atis')}</h4>
        {srcs.map(s => {
          const configured = s === 'manual' ? true : health?.atis?.[s];
          return (
            <label key={s} className="lyr">
              <input type="checkbox" checked={prefs.atisSources[s]} onChange={e => { patch({ atisSources: { ...prefs.atisSources, [s]: e.target.checked } }); }} />
              {t(`set.atis.${s}`)}{' '}
              {s !== 'manual' && <span className={`tag ${configured ? 'tag-ok' : 'tag-info'}`}>{configured == null ? '…' : configured ? t('set.configured') : t('set.notConfigured')}</span>}
            </label>
          );
        })}
      </section>
      <section className="set">
        <h4>{t('set.demo')}</h4>
        <label className="lyr"><input type="checkbox" checked={prefs.demo} onChange={e => { patch({ demo: e.target.checked }); }} /> {t('set.demoHelp')}</label>
      </section>
      <section className="set">
        <button className="btn btn-quiet" onClick={() => { setUi({ modal: 'about' }); }}>{t('set.about')}</button>{' '}
        <button className="btn btn-quiet danger" onClick={() => { if (window.confirm(t('set.resetConfirm'))) { reset(); onClose(); } }}>{t('set.reset')}</button>
        <p className="small muted">{t('side.keys')}</p>
        {health?.version && <p className="small muted">Vigie {health.version}</p>}
      </section>
    </Drawer>
  );
}

// Keep intermediate keystrokes local: e.g. typing 90 must not turn the first 9 into 20.
function AgeSetting({ label, value, save }: { label: string; value: number; save: (n: number) => void }) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const valid = draft === null || (Number.isInteger(Number(draft)) && Number(draft) >= 20 && Number(draft) <= 240);
  return (
    <Kv k={label}>
      <input type="number" inputMode="numeric" min={20} max={240} aria-label={label} aria-invalid={!valid}
        value={draft ?? value} onChange={e => setDraft(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.preventDefault(); setDraft(null); }
          if (e.key === 'Enter' && valid) { e.preventDefault(); e.currentTarget.blur(); }
        }}
        onBlur={() => { if (draft !== null && valid && Number(draft) !== value) save(Number(draft)); setDraft(null); }} />
      {!valid && <span className="small muted" role="status"> {t('set.minutesRange')}</span>}
    </Kv>
  );
}

const clampKt = (n: number) => Math.max(0, Math.min(60, Math.round(n)));

function KtInput({ value, onChange, placeholder, label }: { value: number | undefined; onChange: (n: number | undefined) => void; placeholder?: string; label: string }) {
  return (
    <input type="number" min={0} max={60} inputMode="numeric" aria-label={label} placeholder={placeholder} value={value ?? ''}
      onChange={e => { const raw = e.target.value; if (raw === '') onChange(undefined); else if (Number.isFinite(Number(raw))) onChange(clampKt(Number(raw))); }} />
  );
}

/** Settings → runway wind limits: global crosswind (by surface) and tailwind limits, caution bands, per-airport values. */
function LimitsSettings() {
  const t = useT();
  const lang = usePersist(s => s.prefs.lang);
  const L = usePersist(s => s.prefs.windLimits);
  const byAp = usePersist(s => s.prefs.windLimitsAp);
  const airports = usePersist(s => s.prefs.airports);
  const patch = usePersist(s => s.patchPrefs);
  const setL = (p: Partial<typeof L>) => patch({ windLimits: { ...L, ...p } });
  const keys: Array<keyof WindLimits> = ['dry', 'wet', 'contam', 'tail'];
  const head = (k: keyof WindLimits) => (k === 'tail' ? t('xw.tail') : t(`cond.${k}`));
  const setAp = (icao: string, k: keyof WindLimits, n: number | undefined) => {
    const o = { ...(byAp[icao] ?? {}) };
    if (n == null) delete o[k]; else o[k] = n;
    patch({ windLimitsAp: { ...byAp, [icao]: o } });
  };
  const removeAp = (icao: string) => { const next = { ...byAp }; delete next[icao]; patch({ windLimitsAp: next }); };
  // what the manual's criteria add (served behind the passcode): shown, not editable here
  const xw = useXwRules();
  const ownList = xw.rules ? Object.keys(xw.rules.own) : [];
  const traces = xw.rules ? Object.entries(xw.rules.own).filter(([, o]) => o.trace != null).map(([a, o]) => `${a} ${o.trace} kt`) : [];
  return (
    <section className="set" id="set-limits">
      <h4>{t('set.limits')}</h4>
      <Kv k={t('set.limits.xw')}>
        <span className="lim-inputs">
          {(['dry', 'wet', 'contam'] as const).map(k => <label key={k}>{t(`cond.${k}`)} <KtInput label={`${t('set.limits.xw')} ${t(`cond.${k}`)}`} value={L[k]} onChange={n => setL({ [k]: n ?? DEFAULT_LIMITS[k] })} /></label>)}
        </span>
      </Kv>
      <Kv k={t('set.limits.tw')}><KtInput label={t('set.limits.tw')} value={L.tail} onChange={n => setL({ tail: n ?? DEFAULT_LIMITS.tail })} /></Kv>
      <Kv k={t('set.limits.band')}>
        <span className="lim-inputs">
          <label>{t('xw.title')} <KtInput label={`${t('set.limits.band')} ${t('xw.title')}`} value={L.nearXw} onChange={n => setL({ nearXw: n ?? 0 })} /></label>
          <label>{t('xw.tail')} <KtInput label={`${t('set.limits.band')} ${t('xw.tail')}`} value={L.nearTw} onChange={n => setL({ nearTw: n ?? 0 })} /></label>
        </span>
      </Kv>
      <h4>{t('set.limits.ap')}</h4>
      <p className="small muted">{t('set.limits.apHelp')}</p>
      {Object.keys(byAp).length > 0 && (
        <div className="scroll">
          <table className="lim-ap">
            <thead><tr><th /><th>{t('xw.title')} · {t('cond.dry')}</th><th>{t('cond.wet')}</th><th>{t('cond.contam')}</th><th>{t('xw.tail')}</th><th /></tr></thead>
            <tbody>
              {Object.entries(byAp).map(([icao, o]) => (
                <tr key={icao}>
                  <td><b className="mono">{icao}</b></td>
                  {keys.map(k => <td key={k}><KtInput label={`${icao} ${head(k)}`} value={o[k]} placeholder={String(L[k])} onChange={n => setAp(icao, k, n)} /></td>)}
                  <td><button className="btn btn-sm btn-quiet" onClick={() => removeAp(icao)}>{t('set.limits.remove')}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <select value="" aria-label={t('set.limits.add')} onChange={e => { if (e.target.value) patch({ windLimitsAp: { ...byAp, [e.target.value]: {} } }); }}>
        <option value="">{t('set.limits.add')}</option>
        {airports.filter(a => !(a in byAp)).map(a => <option key={a} value={a}>{a}</option>)}
      </select>
      <p className="small muted">{t('set.limits.note')}</p>
      <div className="small" data-set-xwrules>
        {xw.rules?.lowVis && <p>{t('set.limits.lowVis', { sm: xw.rules.lowVis.visSm, ft: xw.rules.lowVis.rvrFt != null ? xw.rules.lowVis.rvrFt.toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA') : '—' })}{ownList.length ? ` ${t('set.limits.lowVisOwn', { a: ownList.join(', ') })}` : ''}</p>}
        {traces.length > 0 && <p>{t('set.limits.trace', { x: traces.join(' · ') })}</p>}
        {xw.state === 'none' && <p className="muted">{t('set.limits.noRules')}</p>}
      </div>
      <button className="btn btn-sm btn-quiet" onClick={() => patch({ windLimits: DEFAULT_LIMITS, windLimitsAp: defaultPrefs.windLimitsAp })}>{t('set.limits.reset')}</button>
    </section>
  );
}

/** "0901Z 24 DEC 2026", as the charts write it (the same in both languages). */
const chartDate = (iso: string) => { const d = new Date(iso); return `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z ${String(d.getUTCDate()).padStart(2, '0')} ${['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][d.getUTCMonth()]} ${d.getUTCFullYear()}`; };

export function AlertsModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const f = useFmt();
  const alerts = usePersist(s => s.alerts);
  const ack = usePersist(s => s.ackAlert);
  const ackAll = usePersist(s => s.ackAll);
  const setUi = useLive(s => s.setUi);
  const sorted = [...alerts].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <Drawer title={t('al.title')} onClose={onClose}>
      {!sorted.length && <p className="muted">{t('al.none')}</p>}
      {sorted.length > 1 && <button className="btn" onClick={() => ackAll()}>{t('ackAll')}</button>}
      <ul className="alerts">
        {sorted.map(a => {
          const tz = getAirport(a.icao)?.tz ?? 'UTC';
          return (
            <li key={a.id} className={`al al-${a.kind}`}>
              <div className="al-h"><b className="mono">{a.icao}</b> {t(`al.${a.kind}`)}</div>
              {a.kind === 'config' ? (
                <div className="al-b mono"><span className="muted">{a.from}</span> → <b>{a.to}</b> {a.letter && <span>· ATIS {a.letter} {a.broadcastTime ? f.time(a.broadcastTime, tz) : ''}</span>}</div>
              ) : a.kind === 'cycle-soon' || a.kind === 'cycle-ended' ? (
                <div className="al-b" data-al-cycle>{t(`al.${a.kind}.b`, { aps: a.procs ?? '', t: a.until ? chartDate(a.until) : '' })}</div>
              ) : a.kind.startsWith('proc-') ? (
                <div className="al-b" data-al-proc>
                  <b className="mono">{a.procs}</b>{a.effect && a.effect !== 'other' && <> <span className={`tag ${a.effect === 'restricted' ? 'tag-warn' : ''}`}>{t(`al.eff.${a.effect}`)}</span></>}{' '}
                  <span className="mono">{a.notamId}</span>{a.from && <span className="muted"> ← {a.from}</span>}{' '}
                  {a.kind !== 'proc-removed' && a.notamId && <button className="linkish" onClick={() => setUi({ modal: null, drawer: { kind: 'notam', id: a.notamId! } })}>{t('al.open')}</button>}
                </div>
              ) : (
                <div className="al-b">
                  <span className="mono">{a.notamId}</span>{a.from && <span className="muted"> ← {a.from}</span>}{' '}
                  {a.kind !== 'notam-removed' && a.notamId && <button className="linkish" onClick={() => setUi({ modal: null, drawer: { kind: 'notam', id: a.notamId! } })}>{t('al.open')}</button>}
                </div>
              )}
              <div className="al-f small muted">{t('al.detected', { t: f.timeDay(a.at, tz, new Date().toISOString()) })}</div>
              <button className="btn btn-ack" onClick={() => ack(a.id)}>{t('ack')}</button>
            </li>
          );
        })}
      </ul>
    </Drawer>
  );
}

export function AddAirportModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [q, setQ] = useState('');
  const add = usePersist(s => s.addAirport);
  const airports = usePersist(s => s.prefs.airports);
  const res = useMemo(() => searchAirports(q), [q]);
  const raw = q.trim().toUpperCase();
  const unknown = /^[A-Z]{4}$/.test(raw) && !getAirport(raw);
  const first = res[0]?.icao ?? (unknown ? raw : null);
  const choose = (icao: string) => {
    if (airports.includes(icao)) return;
    add(icao);
    onClose();
  };
  return (
    <Drawer title={t('add')} onClose={onClose}>
      <input className="search" data-initial-focus value={q} onChange={e => setQ(e.target.value)} placeholder={t('search.placeholder')} aria-label={t('search.placeholder')}
        autoComplete="off" spellCheck={false}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && first) {
          e.preventDefault(); // do not click the Add button when focus returns there
          choose(first);
        } }} />
      {!q.trim() && <p className="small muted">{t('search.hint', { n: AIRPORT_META.count })}</p>}
      {q.trim() && !first && <p role="status" className="small muted">{t('search.none')}</p>}
      <ul className="results">
        {res.map(a => (
          <li key={a.icao}><button className="res" disabled={airports.includes(a.icao)} onClick={() => choose(a.icao)}>
            <b className="mono">{a.icao}</b> {a.iata && <span className="muted">{a.iata}</span>} {a.name} <span className="muted">{a.city}</span>
            {airports.includes(a.icao) && <span className="small">{t('search.inList')}</span>}
          </button></li>
        ))}
        {unknown && <li><button className="res" disabled={airports.includes(raw)} onClick={() => choose(raw)}><b className="mono">{raw}</b> <span className="muted">{airports.includes(raw) ? t('search.inList') : t('search.unknown', { x: raw })}</span></button></li>}
      </ul>
    </Drawer>
  );
}

export function AboutModal({ onClose }: { onClose: () => void }) {
  const t = useT();
  const lang = usePersist(s => s.prefs.lang);
  const fr = lang === 'fr';
  const rows: Array<[string, string, string]> = [
    ['METAR/SPECI, TAF', 'NAV CANADA CFPS (plan.navcanada.ca) + NOAA Aviation Weather Center API', fr ? 'Les deux sont interrogés ; l’heure d’observation/émission décide, jamais l’heure de récupération.' : 'Both are queried; observation/issue time decides, never retrieval time.'],
    ['NOTAM', 'NAV CANADA CFPS', fr ? 'Format OACI bilingue ; NOTAMR/NOTAMC appliqués ; avis expirés exclus.' : 'Bilingual ICAO format; NOTAMR/NOTAMC applied; expired notices excluded.'],
    ['ATIS', 'ARINC Web D-ATIS · AeroView · atis.guru · ' + (fr ? 'collé' : 'pasted'), fr ? 'ATIS d’arrivée seulement ; bulletin combiné si aucun bulletin d’arrivée distinct.' : 'Arrival ATIS only; combined bulletin only when no separate arrival bulletin exists.'],
    [fr ? 'Prévisions urbaines' : 'City forecasts', 'ECCC MSC Datamart (citypage_weather)', fr ? 'Prévision régionale — jamais présentée comme une prévision d’aérodrome.' : 'Regional forecast — never presented as an aerodrome forecast.'],
    ['Radar / HRDPS', 'ECCC MSC GeoMet (WMS)', fr ? 'Radar observé seulement ; champs du modèle étiquetés « prévision modèle ».' : 'Radar is observed only; model fields labelled “model forecast”.'],
    [fr ? 'Fronts' : 'Fronts', 'NOAA/NWS WPC National Forecast Chart', fr ? 'Prévision officielle (jour 1), non interpolée.' : 'Official forecast (day 1), not interpolated.'],
    [fr ? 'Espace aérien / cartes' : 'Airspace / charts', 'FAA AIS (Boundary_Airspace, IFR High/Low tiles)', fr ? 'Couverture É.-U. ; les produits NAV CANADA sont sous licence.' : 'US coverage; NAV CANADA products are licensed.'],
    [fr ? 'Géométrie des pistes' : 'Runway geometry', AIRPORT_META.sources.airports, fr ? 'Caps calculés à partir des coordonnées des seuils ; vérifier contre le CFS.' : 'Headings computed from threshold coordinates; verify against the CFS.'],
    [fr ? 'Déclinaison' : 'Variation', AIRPORT_META.sources.magVar, fr ? 'Peut différer de la déclinaison publiée (époque différente).' : 'May differ from published variation (different epoch).'],
  ];
  return (
    <Drawer title={t('about.title')} onClose={onClose} wide>
      <table className="about">
        <tbody>{rows.map(r => <tr key={r[0]}><th>{r[0]}</th><td>{r[1]}</td><td className="muted">{r[2]}</td></tr>)}</tbody>
      </table>
      <p className="small">{t('wx.catNote')}</p>
      <p className="small">{t('cat23.hint')}</p>
      <p className="small">{(() => { const l = usePersist.getState().prefs.windLimits; return t('xw.criteriaText', { d: l.dry, w: l.wet, c: l.contam, t: l.tail, bx: l.nearXw, bt: l.nearTw }); })()}</p>
    </Drawer>
  );
}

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
