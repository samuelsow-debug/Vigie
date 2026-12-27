import { useState } from 'react';
import { prevailingAt, overlaysAt } from '../../shared/taf';
import type { Conditions, Taf, TafGroup } from '../../shared/types';
import { condSummary, windShort } from '../decode';
import './weatherUx.css';
import { refreshOutlook } from '../api';
import { buildOutlook, type CityForecast, type Period } from '../discussion';
import { getAirport } from '../airports';
import type { StationWxView } from '../derive';
import { useNow } from '../derive';
import { useT } from '../i18n';
import { HUBS, useLive, usePersist } from '../store';
import { CatBadge, Disclosure, Icon, Kv, Panel, Seg, useFmt } from '../ui';
import { addDays, startOfDay } from '../../shared/tz';

interface OutlookFeed { generatedAt: string; wx: Record<string, StationWxView>; city: Record<string, { en: CityForecast | null; fr: CityForecast | null; errors: string[] }>; sources: Array<{ source: string; ok: boolean; error?: string; fetchedAt?: string; url?: string }>; }

/** A public alert opens its official announcement; any other text stays plain. */
function AlertText({ text, warnings }: { text: string; warnings?: CityForecast['warnings'] }) {
  const t = useT();
  const url = warnings?.find(w => w.description === text && w.url)?.url;
  return url ? <a href={url} target="_blank" rel="noopener noreferrer" data-alert title={t('ol.alertOpen')}>{text} <span aria-hidden="true">↗</span></a> : <>{text}</>;
}

export function OutlookView() {
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const feedState = useLive(s => s.feeds.outlook);
  const feed = feedState.data as OutlookFeed | null;
  const now = useNow(60_000);
  const [compare, setCompare] = useState(false);
  const fr = prefs.lang === 'fr';
  const periods: Period[] = ['full', 'night', 'morning', 'afternoon', 'evening'];
  const tz0 = getAirport('CYYZ')?.tz ?? 'America/Toronto';
  const dayLabel = (i: number) => {
    if (i === 0) return t('nt.today');
    if (i === 1) return t('nt.tomorrow');
    const d = addDays(startOfDay(now, 'local', tz0), i, 'local', tz0);
    return new Intl.DateTimeFormat(prefs.lang === 'fr' ? 'fr-CA' : 'en-CA', { weekday: 'short', day: 'numeric', timeZone: tz0 }).format(new Date(d.getTime() + 12 * 3600_000));
  };
  return (
    <Panel id="outlook" title={t('ol.title')} actions={<>
      {feed && <button className="btn ol-compare-btn" aria-pressed={compare} onClick={() => setCompare(!compare)}>
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <rect x="2" y="2.5" width="14" height="13" rx="2"/><path d="M2 7h14M2 11h14M7 3v12M11 3v12"/>
        </svg>
        {compare ? (fr ? 'Retour aux perspectives' : 'Back to outlook') : (fr ? 'Comparer les TAF' : 'Compare TAFs')}
      </button>}
      <button className={`btn btn-quiet${feedState.loading ? ' spin' : ''}`} onClick={() => refreshOutlook(true)} disabled={feedState.loading}><Icon.refresh /> {t('ol.retrieve')}</button>
    </>}>
      {feedState.error && <p className="note warn">{feedState.error}</p>}
      {compare && feed ? <CompareTaf feed={feed} now={now}/> : <>
      <div className="ol-controls">
        <Seg label={t('ol.day')} value={prefs.outlookDay} onChange={v => patch({ outlookDay: v })} options={[0, 1, 2, 3].map(i => ({ v: i, label: dayLabel(i) }))} />
        <Seg label={t('ol.period')} value={prefs.outlookPeriod} onChange={v => patch({ outlookPeriod: v as Period })} options={periods.map(p => ({ v: p, label: t(`ol.period.${p}`) }))} />
        <span className="small muted">{t('ol.localTimes')}</span>
      </div>
      {!feed && !feedState.error && <p className="empty">{t('loading')}</p>}
      {feed && (
        <div className="ol-grid">
          {HUBS.map(icao => {
            const ap = getAirport(icao);
            const wx = feed.wx[icao];
            const city = (prefs.lang === 'fr' ? feed.city[icao]?.fr : feed.city[icao]?.en) ?? feed.city[icao]?.en ?? null;
            const r = buildOutlook({ icao, ap, metar: wx?.metar ?? null, taf: wx?.taf && !wx.taf.cancelled ? wx.taf : null, city, dayIdx: prefs.outlookDay, period: prefs.outlookPeriod as Period, lang: prefs.lang, mode: prefs.timeMode, now, metres: prefs.visMetres });
            return (
              <article className="ol-card" key={icao}>
                <header>
                  <h3><span className="code">{icao}</span> <span>{city?.city ?? ap?.city}</span></h3>
                  {r.worstCat && <span title={fr ? 'Pire catégorie dominante du TAF' : 'Lowest prevailing TAF category'}><CatBadge cat={r.worstCat} small /></span>}
                  <span className={`conf conf-${r.confidence}`}>{t(`ol.confidence.${r.confidence}`)}</span>
                </header>
                <div className="kvs compact">
                  <Kv k={t('ol.ifr')}>{r.ifr || '—'}</Kv>
                  <Kv k={t('ol.wind')}>{r.wind}</Kv>
                  <Kv k={t('ol.precip')}>{r.precip}</Kv>
                  <Kv k={t('ol.temp')}>{r.temp}</Kv>
                  {r.sig && <div className="ol-significant"><Kv k={t('ol.sig')}>{r.sig.split(' · ').map((s, i) => <span key={i}>{i > 0 && ' · '}<AlertText text={s} warnings={city?.warnings} /></span>)}</Kv></div>}
                </div>
                <Disclosure className="discussion" key={prefs.experience} summary={t('ol.discussion')} open={prefs.experience === 'advanced'}>
                  {r.discussion.map((p, i) => <p key={i}>{p}</p>)}
                </Disclosure>
                <footer className="ol-src small">
                  <span className="src-obs">{t('ol.src.obs')}: {wx?.metar ? `${f.time(wx.metar.time, ap?.tz ?? 'UTC')}` : t('ol.notAvailable')}</span>
                  <span className="src-taf">{t('ol.src.taf')}: {wx?.taf ? `${f.timeDay(wx.taf.issued, ap?.tz ?? 'UTC', null)} → ${f.timeDay(wx.taf.validTo, ap?.tz ?? 'UTC', wx.taf.issued)}` : t('ol.notAvailable')}{r.tafCovers !== 'full' && wx?.taf ? ` (${t('ol.beyondTaf')})` : ''}</span>
                  <span className="src-city">{t('ol.src.city')}: {city?.issued ? f.timeDay(city.issued, ap?.tz ?? 'UTC', null) : t('ol.notAvailable')}{feed.city[icao]?.errors?.length ? ` — ${feed.city[icao].errors.join('; ')}` : ''}</span>
                  {city?.warnings && city.warnings.length > 0 && <span className="src-warn">{t('ol.warnings')}: {city.warnings.map((w, i) => <span key={i}>{i > 0 && ' · '}<AlertText text={w.description ?? '—'} warnings={[w]} /></span>)}</span>}
                </footer>
              </article>
            );
          })}
        </div>
      )}
      </>}
      <details className="disc">
        <summary><Icon.chevron />{t('ol.surface')}</summary>
        <div className="disc-b small">
          <p><a href="https://weather.gc.ca/analysis/index_e.html" target="_blank" rel="noreferrer">{t('ol.surfaceEccc')}</a> · <a href="https://www.wpc.ncep.noaa.gov/html/sfc2.shtml" target="_blank" rel="noreferrer">WPC</a></p>
          <p>{t('ol.surfaceWpc')}</p>
        </div>
      </details>
    </Panel>
  );
}

const HOUR = 3_600_000;
const zulu = (time: number) => new Date(time).toISOString().slice(11, 16).replace(':', '') + 'Z';
const conditional = (g: TafGroup) => g.kind === 'PROB' ? `PROB${g.prob ?? ''}${g.probTempo ? ' TEMPO' : ''}` : g.kind;

// Sample all four hubs at the same instant. Keep conditional groups distinct from prevailing weather.
function sample(taf: Taf | null | undefined, at: number) {
  if (!taf || !(Date.parse(taf.validFrom) <= at && at < Date.parse(taf.validTo))) return null;
  const prev = prevailingAt(taf, new Date(at));
  if (!prev) return null;
  return { prev, overlays: overlaysAt(taf, new Date(at)) };
}

function CompareTaf({ feed, now }: { feed: OutlookFeed; now: number }) {
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s => s.prefs);
  const fr = prefs.lang === 'fr';
  const [cursor, setCursor] = useState<number | null>(null);
  const hour = Math.floor(now / HOUR) * HOUR;
  const at = cursor != null && cursor > now ? cursor : now;
  const start = at === now ? 0 : Math.floor((at - hour) / (6 * HOUR)) * 6;
  const times = Array.from({length: 6}, (_, i) => Math.max(now, hour + (start + i) * HOUR));
  const next = hour + (start + 6) * HOUR;
  const nextAvailable = HUBS.some(id => Date.parse(feed.wx[id]?.taf?.validTo ?? '') > next);
  const date = (ms: number) => new Intl.DateTimeFormat(fr ? 'fr-CA' : 'en-CA', {
    month: 'short', day: 'numeric', timeZone: 'UTC',
  }).format(ms);
  const time = new Date(at).toISOString();
  return <div className="ol-compare">
    <div className="ol-compare-head">
      <h3>{fr ? 'Comparaison des TAF' : 'TAF comparison'} · {date(times[0])}
        {date(times[0]) !== date(times[5]) && ' – ' + date(times[5])} UTC</h3>
      <button className="btn btn-sm" disabled={!start} onClick={() => setCursor(start === 6 ? null : hour + (start - 6) * HOUR)}>−6 h</button>
      <button className="btn btn-sm" disabled={at === now} onClick={() => setCursor(null)}>{t('wx.now')}</button>
      <button className="btn btn-sm" disabled={!nextAvailable} onClick={() => setCursor(next)}>+6 h</button>
    </div>
    <div className="ol-matrix" role="group" aria-label={fr ? 'Comparer par heure UTC' : 'Compare by UTC time'}>
      <div className="ol-matrix-keys"><small>UTC</small>{HUBS.map(id => <b key={id}>{id}</b>)}</div>
      {times.map((ms, i) => (
        <button key={i} onClick={() => setCursor(ms === now ? null : ms)} aria-pressed={at===ms}>
          <strong>{zulu(ms)}</strong>
          {HUBS.map(id => {
            const point = sample(feed.wx[id]?.taf, ms);
            const category = point?.prev.cat.cat;
            const active = point?.overlays.length;
            return <span key={id} className={category ? 'tc-' + category : 'muted'}>
              <span className="ol-sr">{id} </span>
              {category ?? '—'}{point && (point.prev.cat.partial || point.prev.transition) ? '?' : ''}
              {!!active && <><i aria-hidden="true" /><span className="ol-sr"> {point.overlays.map(conditional).join(', ')}</span></>}
            </span>;
          })}
        </button>
      ))}
    </div>
    <p className="ol-key">
      {fr ? 'Catégorie dominante aux heures indiquées.' : 'Prevailing category at each displayed time.'}
      <span><i />TEMPO / PROB</span>
      <span>{fr ? '? Transition ou données partielles' : '? Transition or partial data'}</span>
      <span>{fr ? '— Indisponible' : '— Unavailable'}</span>
    </p>
    <h3>{fr ? 'Conditions prévues' : 'Forecast conditions'} · {date(at)} · {zulu(at)}</h3>
    <div className="ol-grid ol-samples" aria-live="polite">
      {HUBS.map(id => {
        const ap = getAirport(id);
        const tz = ap?.tz ?? 'UTC';
        const taf = feed.wx[id]?.taf;
        const point = sample(taf, at);
        const describe = (cond: Conditions) => [windShort(cond.wind, ap, prefs.magnetic, prefs.lang),
          condSummary(cond, prefs.lang, prefs.visMetres)].join(' · ');
        return <article key={id} className="ol-card">
          <header><h3>{id}</h3>{f.mode === 'local' && <small>{f.timeZ(time, tz)}</small>}</header>
          {point ? <>
            <div><b>{point.prev.transition ? 'BECMG' : t('wx.prevailing')}</b>{' '}
              <CatBadge cat={point.prev.cat.cat} partial={point.prev.cat.partial} small />
              <p>{describe(point.prev.cond)}</p></div>
            {point.overlays.map(g => <div className="ol-conditional" key={g.idx}>
              <b>{conditional(g)}</b>{' '}<CatBadge cat={g.cat.cat} partial={g.cat.partial} small />
              <small>{f.timeDay(g.from, tz, time)}–{f.timeDay(g.to, tz, g.from)}</small>
              <p>{describe(g.cond)}</p>
            </div>)}
          </> : <p className="muted">{fr ? 'TAF indisponible à cette heure' : 'No TAF at this time'}</p>}
          {taf && <footer className="ol-src">
            <span>TAF {taf.amended ? 'AMD ' : ''}{t('wx.issued', {t: f.timeDay(taf.issued, tz, time)})}</span>
            <span>{f.timeDay(taf.validFrom, tz, time)} → {f.timeDay(taf.validTo, tz, taf.validFrom)}</span>
          </footer>}
        </article>;
      })}
    </div>
  </div>;
}
