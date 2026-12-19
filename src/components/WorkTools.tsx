import { AirportFocusButton } from './AirportFocusButton';
import { useEffect, useState } from 'react';
import { useNow, type AirportView } from '../derive';
import { observe, reading, sinceUtc, DAY, type ChangeRecord } from '../handover';
import { useT } from '../i18n';
import { HOUR, summarize } from '../overview';
import { aarSpecOf, HUBS, useLive, usePersist } from '../store';
import { Drawer, Icon, Seg, useModeControlsLayers } from '../ui';

/** Keep lightweight comparisons active on every page. No new network requests. */
export function useJournal(views: AirportView[]) {
  const feeds = useLive(s => s.feeds);
  const locked = useLive(s => s.ui.authRequired);
  const demo = usePersist(s => s.prefs.demo);
  const aarOverride = usePersist(s => s.prefs.aarOverride);
  const aarPlan = usePersist(s => s.prefs.aarPlan);
  const now = useNow();
  useEffect(() => {
    if (locked || useLive.getState().feeds !== feeds || ![feeds.wx, feeds.demand, feeds.atis, feeds.notam].some(f => f.data)) return;
    const state = usePersist.getState();
    if (state.trackMode !== (demo ? 'demo' : 'live')) return;
    const samples = Object.fromEntries(views.map(v => [
      v.icao, reading(summarize(v, feeds, aarSpecOf({ aarOverride, aarPlan }, v.icao), now)),
    ]));
    const journal = observe(state.journal, samples, Date.now());
    if (journal !== state.journal) usePersist.setState({ journal });
  }, [views, feeds, demo, aarOverride, aarPlan, locked, now]);
}

export function WorkTools({ views }: { views: AirportView[] }) {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const setUi = useLive(s => s.setUi);
  const chosen = prefs.view === 'demand' ? prefs.demandSel : prefs.selected;
  const showAirport = ['ops', 'notams', 'wx', 'demand', 'map'].includes(prefs.view);
  const modeControlsLayers = useModeControlsLayers();
  const showMode = prefs.view === 'ops' || prefs.view === 'wx' || prefs.view === 'outlook'
    || (prefs.view === 'demand' && prefs.demandMode === 'demand')
    || (prefs.view === 'map' && modeControlsLayers);
  const select = (selected: string) => {
    patch({ selected, ...(prefs.view === 'notams' ? { notamScope: 'selected' as const } : {}) });
    setUi({ mobileDetail: prefs.view === 'wx', focusAirport: prefs.view === 'demand' ? null : selected });
    if (prefs.view === 'ops') requestAnimationFrame(() => {
      document.getElementById('rw-' + selected)?.scrollIntoView({ block: 'start' });
      setUi({ focusAirport: null });
    });
  };
  return <div className="work-tools" data-work-tools>
    {showMode && <Seg small value={prefs.experience} onChange={experience => patch({ experience })} label={t('v2.mode')}
      options={[{ v: 'essential', label: t('v2.simple') }, { v: 'advanced', label: t('v2.advanced') }]} />}
    {showAirport && views.length > 0 && <select className="v2-select" aria-label={t('v2.airport')} value={chosen} onChange={e => select(e.target.value)}>
      {!views.some(v => v.icao === chosen) && <option value={chosen} disabled>{chosen || t('v2.airport')}</option>}
      {views.map(v => <option key={v.icao} value={v.icao}>{v.icao} · {v.ap?.city ?? v.ap?.name}</option>)}
    </select>}
    {showAirport && views.some(v => v.icao === chosen) && <AirportFocusButton icao={chosen} />}
    {prefs.view === 'ops' && <button className="btn btn-sm quick-nt" onClick={() => {
      patch({ view: 'notams' });
    }}>NOTAM →</button>}
    <button className="btn btn-sm change-link" data-changes onClick={() => setUi({ modal: 'handover' })} aria-haspopup="dialog" title={t('v2.handover')}>
      <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M2 3v5h5M2.7 8a7.5 7.5 0 1 1 .7 6M10 6v4l3 2"/>
      </svg>{t('v2.changes')}
    </button>
  </div>;
}

const z = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const stamp = (ms: number, now: number) => (Math.floor(ms / DAY) < Math.floor(now / DAY) ? '−1d ' : '') + z(ms) + 'Z';
export function summary(e: ChangeRecord, t: ReturnType<typeof useT>) {
  if (!('id' in e)) {
    return [t(`v2.${e.kind}`), e.hour ? z(Date.parse(e.hour)) + 'Z' : null, e.from + ' → ' + e.to].filter(Boolean).join(' · ');
  }
  return [t(`al.${e.kind}`), e.notamId, e.procs, e.kind === 'config' ? (e.from || '—') + ' → ' + (e.to || '—') : null].filter(Boolean).join(' · ');
}

export function Handover({ views }: { views: AirportView[] }) {
  const t = useT();
  const now = useNow();
  const journal = usePersist(s => s.journal);
  const demo = usePersist(s => s.prefs.demo);
  const setUi = useLive(s => s.setUi);
  const [airport, setAirport] = useState('');
  const [hours, setHours] = useState(6);
  const [time, setTime] = useState(() => z(now - 6 * HOUR));
  const [sample, setSample] = useState(false);
  const [allDemand, setAllDemand] = useState(false);
  const since = hours ? now - hours * HOUR : sinceUtc(now, time);
  const examples: ChangeRecord[] = sample && demo ? [
    { icao: 'CYUL', kind: 'config', from: 'ARR 24R', to: 'ARR 06L', at: new Date(now - 110 * 60000).toISOString(), id: 'sample', title: '' },
    { icao: 'CYYZ', kind: 'rate', from: '44', to: '40', at: new Date(now - 75 * 60000).toISOString() },
    { icao: 'CYYC', kind: 'wx', from: 'VFR', to: 'MVFR', at: new Date(now - 25 * 60000).toISOString() },
    { icao: 'CYVR', kind: 'over', from: '0', to: '+6', hour: new Date((Math.floor(now / HOUR) + 1) * HOUR).toISOString(), at: new Date(now - 12 * 60000).toISOString() },
  ] : [];
  const entries = examples.length ? examples : journal.entries;
  const airports = [...new Set([...views.map(v => v.icao), ...entries.map(e => e.icao)])];
  const scope = entries.filter(e => since != null && Date.parse(e.at) >= since && (!airport || e.icao === airport));
  const outsideHubs = (e: ChangeRecord) => !HUBS.includes(e.icao) && ['rate', 'over', 'within'].includes(e.kind);
  const filtered = scope.filter(e => airport || allDemand || !outsideHubs(e))
    .sort((a, b) => b.at.localeCompare(a.at));
  return <Drawer wide title={t('v2.handover')} onClose={() => setUi({ modal: null })}>
    <div className="change-log">
      <p>{t('v2.help')}</p>
      <div className="change-controls">
        <Seg small value={hours} onChange={setHours} label={t('v2.since')}
          options={[1, 3, 6, 12, 24, 0].map(v => ({ v, label: v ? v + ' h' : t('v2.since') }))} />
        {!hours && <label>{t('v2.since')} <input type="time" value={time} onChange={e => setTime(e.target.value)} /> UTC</label>}
        <select aria-label={t('v2.airport')} value={airport} onChange={e => setAirport(e.target.value)}>
          <option value="">{t('ov.all')}</option>
          {airports.map(a => <option key={a}>{a}</option>)}
        </select>
      </div>
      {!airport && scope.some(outsideHubs) && <label className="small">
        <input type="checkbox" data-all-demand checked={allDemand} onChange={e => setAllDemand(e.target.checked)} /> {t('v2.allDemand')}
      </label>}
      {demo && <label className="change-sample"><input type="checkbox" checked={sample} onChange={e => setSample(e.target.checked)} /> {t('v2.sample')}</label>}
      {since != null && <div className="change-hint">
        <b>{stamp(since, now)} – {stamp(now, now)}</b>
        {examples.length ? t('v2.sample') : journal.start ? t('v2.started', { t: new Date(journal.start).toISOString().slice(0, 16).replace('T', ' ') + 'Z' }) : t('v2.wait')}
      </div>}
      {!filtered.length && <p className="empty">{since == null ? t('v2.enter') : t('v2.empty')}</p>}
      <ol>{filtered.map((e, i) => {
        const available = views.some(v => v.icao === e.icao);
        return <li key={i}>
          <button className="ov-item" disabled={!available} onClick={() => {
            setUi({ modal: null, overviewAirport: e.icao });
            usePersist.getState().patchPrefs({ selected: e.icao, view: 'overview' });
          }}>
            <time dateTime={e.at}>{stamp(Date.parse(e.at), now)}</time>
            <b>{e.icao}</b><span>{summary(e, t)}</span>{available && <Icon.chevron />}
          </button>
        </li>;
      })}</ol>
    </div>
  </Drawer>;
}
