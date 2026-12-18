import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { canadianListUrl, tmiContext, utcDay, type CanadianFeed, type TmiContext } from '../../shared/canadianTmi';
import { usePersist, useLive } from '../store';
import { useNow } from '../derive';
import { useT } from '../i18n';
import './tmi.css';

const z = (s: string) => s.slice(11,16).replace(':','') + 'Z';
const windowZ = (from: string, until: string, inclusive = false) => {
  const end = new Date(Date.parse(until) - (inclusive ? 60_000 : 0)).toISOString();
  return z(from) + '–' + z(end) + (from.slice(0,10) !== end.slice(0,10) ? ' +1' : '');
};
const Context = createContext<{ feed: CanadianFeed | null; now: number; demo: boolean }>({ feed: null, now: 0, demo: false });

export function useNationalTmi() { return useContext(Context); }

// One national request across screens. A failed refresh drops all current-status badges.
// The AADC, weather and runway panels do not wait on the advisory provider.
export function TmiProvider({ children }: { children: ReactNode }) {
  const locked = useLive(s => s.ui.authRequired);
  const demo = usePersist(s => s.prefs.demo);
  const automatic = usePersist(s => Boolean(s.prefs.refreshSec));
  const [feed, setFeed] = useState<CanadianFeed | null>(null);
  const now = useNow(15_000);
  const date = utcDay(now);
  useEffect(() => {
    setFeed(null);
    if (locked || demo) return;
    let stop = false, pending = false, last = 0;
    const controller = new AbortController();
    const load = async (forced = false) => {
      if (pending || stop || (!forced && document.hidden)) return;
      pending = true;
      last = Date.now();
      try {
        const response = await fetch('/api/demand?what=advisories' + (forced ? '&fresh=1' : ''),
          { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(22000)]), cache: 'no-store' });
        if (!response.ok) throw Error('Advisories unavailable');
        const data: CanadianFeed = await response.json();
        if (!data || !Array.isArray(data.notices) || !Array.isArray(data.reports) || !Array.isArray(data.gaps)
          || !['ok','stale','incomplete','unavailable'].includes(data.health)) throw Error('Invalid advisories');
        if (!stop) setFeed(data);
      } catch {
        if (!stop) setFeed({ date, checked: null, health: 'unavailable', notices: [], reports: [], gaps: [] });
      } finally { pending = false; }
    };
    const refresh = () => { void load(true); };
    const visible = () => { if (!document.hidden && (!last || (automatic && Date.now() - last >= 90_000))) void load(); };
    void load();
    const interval = automatic ? window.setInterval(() => void load(), 120_000) : null;
    window.addEventListener('vigie-refresh-tmi', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => {
      stop = true; controller.abort();
      if (interval != null) clearInterval(interval);
      window.removeEventListener('vigie-refresh-tmi', refresh);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [locked, demo, automatic, date]);
  const value = useMemo(() => ({ feed: locked || demo ? null : feed, now, demo }), [locked, feed, now, demo]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useTmi(icao: string, control: string | null = null) {
  const { feed, now, demo } = useContext(Context);
  return useMemo(() => tmiContext(feed, icao, now, control, demo), [feed, icao, now, control, demo]);
}

export function activeLabels(ctx: TmiContext) {
  return [...new Set([...ctx.notices, ...ctx.restrictions].filter(n => n.phase === 'active').map(n => n.kind))];
}
export function TmiBadge({ icao }: { icao: string }) {
  const ctx = useTmi(icao);
  const t = useT();
  const labels = activeLabels(ctx);
  if (!labels.length) return null;
  const ends = [...ctx.notices, ...ctx.restrictions].filter(n => n.phase === 'active')
    .map(n => n.kind + ' ' + windowZ(n.start, n.until, n.kind === 'GDP')).join(' · ');
  return <span className="tmi-chip" data-live-tmi={icao} title={ends} aria-label={t('tm.active') + ' · ' + ends}>{labels.join(' · ')}</span>;
}

const source = (url: string, label: string) => <a href={url} target="_blank" rel="noopener noreferrer">{label} ↗</a>;

function NoticeDetails({ ctx }: { ctx: TmiContext }) {
  const t = useT();
  return <>
    {ctx.notices.map(n => <div className="tm-entry" key={n.url}>
      <div><strong>{n.kind} · {t(`tm.${n.phase}`)}</strong> {source(n.url, '#' + n.number)} · {t('tm.sent', { z: z(n.sent) })}</div>
      {n.phase !== 'cancelled' && <>
        <div className="tm-numbers">{windowZ(n.start, n.until, n.kind === 'GDP')}
          {!!n.rates.length && ' · ' + t('tm.rate', { r: n.rates.join('/') })}
          {n.average != null && ' · ' + t('tm.avg', { n: n.average })}
          {n.maximum != null && ' · ' + t('tm.max', { n: n.maximum })}
          {n.extension && ' · ' + t('tm.extension', { x: n.extension })}</div>
        {n.reason && <div>{n.reason}</div>}
        {n.scope && <div className="small">{t('tm.scope')} · {n.scope}</div>}
      </>}
    </div>)}
    {ctx.restrictions.map((r, i) => <div key={i} className="tm-entry">
      <strong>NOC · {t(`tm.${r.phase}`)}</strong> {ctx.report && source(ctx.report.url, '#' + ctx.report.number)}
      <div>{r.text}</div>
      {ctx.report && <div className="small muted">{t('tm.outlookWindow')} · {windowZ(ctx.report.start, ctx.report.until)}</div>}
    </div>)}
    {ctx.conflict && <p className="src-warn">{t('tm.conflict')}</p>}
    {ctx.reportGap && <p className="src-warn">{t('tm.noReport')}</p>}
  </>;
}

export function TmiPanel({ icao, control }: { icao: string; control?: string | null }) {
  const ctx = useTmi(icao, control);
  const t = useT();
  const { now } = useContext(Context);
  if (ctx.health === 'demo') return null;
  const labels = [...ctx.notices, ...ctx.restrictions].map(n =>
    n.kind + ' ' + t(`tm.${n.phase}`) + (n.phase === 'active' || n.phase === 'scheduled' ? ' ' + windowZ(n.start,n.until,n.kind === 'GDP') : ''));
  const status = ctx.health === 'ok' ? labels.join(' · ') || t('tm.quiet') : t(`tm.${ctx.health}`);
  return <div className="tm-panel" data-tmi-panel={icao} data-health={ctx.health}>
    <details>
      <summary><b>{t('tm.title')}</b> · <span className={activeLabels(ctx).length || ctx.conflict || ctx.reportGap || !['loading','ok'].includes(ctx.health) ? 'src-warn' : ''}>
        {status}{(ctx.conflict || ctx.reportGap) && ' · ' + t('tm.verify')}</span>
        {ctx.checked && <small> · {t('tm.checked', { z: z(ctx.checked) })}</small>}
      </summary>
      <NoticeDetails ctx={ctx} />
      <div className="tm-links">{source(canadianListUrl(utcDay(now)), t('tm.today'))}
        {source(canadianListUrl(utcDay(now - 86400_000)), t('tm.previous'))}
        {ctx.report && !ctx.restrictions.length && source(ctx.report.url, 'NOC #' + ctx.report.number)}</div>
    </details>
  </div>;
}

// The overview also covers centre-level restrictions, with their own designators, never as airport measures.
export function NationalTmi() {
  const { feed, now, demo } = useContext(Context);
  const t = useT();
  if (!feed || demo) return null;
  const summary = tmiContext(feed, '', now, null, false);
  const places = new Set([...feed.notices.map(n => n.icao), ...(summary.report?.entries.map(e => e.location) ?? [])]);
  const rows = [...places].map(code => ({ code, ctx: tmiContext(feed, code, now, null, false) }))
    .filter(({ ctx }) => ctx.restrictions.length || ctx.notices.some(n => !['cancelled','ended'].includes(n.phase)));
  const active = rows.flatMap(({code,ctx}) => activeLabels(ctx).map(k => code + ' ' + k));
  const trouble = summary.health !== 'ok' || feed.gaps.length > 0;
  if (!rows.length && !trouble) return null;
  return <details data-national-tmi className="tm-panel tm-national">
    <summary><b>{t('tm.title')}</b> · {active.length > 0 ? <span className="tmi-chip">{active.join(' · ')}</span> : null}
      {rows.length > 0 && <span>{active.length > 0 ? ' · ' : ''}{t('tm.details', { n: rows.length })}</span>}
      {trouble && <span className="src-warn"> {t('tm.verify')}</span>}
      {feed.checked && <small> · {t('tm.checked', { z: z(feed.checked) })}</small>}
    </summary>
    {rows.map(({ code, ctx }) => <section key={code}><b>{code}</b><NoticeDetails ctx={ctx} /></section>)}
    {trouble && <div className="src-warn">{summary.health === 'ok' ? t('tm.incomplete') + ' · ' + feed.gaps.join(', ') : t(`tm.${summary.health}`)}</div>}
    {source(canadianListUrl(utcDay(now)), t('tm.today'))}
  </details>;
}

export function useMapTmis() {
  const { feed, now, demo } = useContext(Context);
  // Map labels interpolate only fixed, allowlisted TMI abbreviations.
  const records = new Map<string,string>();
  if (feed && !demo) {
    for (const icao of new Set([...feed.notices.map(n => n.icao), ...feed.reports.flatMap(r => r.entries.map(e => e.location))])) {
      const kinds = activeLabels(tmiContext(feed, icao, now, null, false))
        .filter(s => /^(GDP|GS|MIT|MINIT|DTMI|APREQ|AFP|CTOP)$/.test(s));
      if (kinds.length) records.set(icao, kinds.join(' · '));
    }
  }
  const signature = JSON.stringify([...records]);
  return useMemo(() => new Map<string, string>(JSON.parse(signature)), [signature]);
}
