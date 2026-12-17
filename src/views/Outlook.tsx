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

export function OutlookView() {
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const feedState = useLive(s => s.feeds.outlook);
  const feed = feedState.data as OutlookFeed | null;
  const now = useNow(60_000);
  const periods: Period[] = ['full', 'night', 'morning', 'afternoon', 'evening'];
  const tz0 = getAirport('CYYZ')?.tz ?? 'America/Toronto';
  const dayLabel = (i: number) => {
    if (i === 0) return t('nt.today');
    if (i === 1) return t('nt.tomorrow');
    const d = addDays(startOfDay(now, 'local', tz0), i, 'local', tz0);
    return new Intl.DateTimeFormat(prefs.lang === 'fr' ? 'fr-CA' : 'en-CA', { weekday: 'short', day: 'numeric', timeZone: tz0 }).format(new Date(d.getTime() + 12 * 3600_000));
  };
  return (
    <Panel id="outlook" title={t('ol.title')} actions={
      <button className={`btn btn-quiet${feedState.loading ? ' spin' : ''}`} onClick={() => refreshOutlook(true)} disabled={feedState.loading}><Icon.refresh /> {t('ol.retrieve')}</button>
    }>
      <div className="ol-controls">
        <Seg label={t('ol.day')} value={prefs.outlookDay} onChange={v => patch({ outlookDay: v })} options={[0, 1, 2, 3].map(i => ({ v: i, label: dayLabel(i) }))} />
        <Seg label={t('ol.period')} value={prefs.outlookPeriod} onChange={v => patch({ outlookPeriod: v as Period })} options={periods.map(p => ({ v: p, label: t(`ol.period.${p}`) }))} />
        <span className="small muted">{t('ol.localTimes')}</span>
      </div>
      {feedState.error && <p className="note warn">{feedState.error}</p>}
      {!feed && !feedState.error && <p className="empty">{t('loading')}</p>}
      {feed && (
        <div className="ol-grid">
          {HUBS.map(icao => {
            const ap = getAirport(icao);
            const wx = feed.wx[icao];
            const city = (prefs.lang === 'fr' ? feed.city[icao]?.fr : feed.city[icao]?.en) ?? feed.city[icao]?.en ?? null;
            const r = buildOutlook({ icao, ap, metar: wx?.metar ?? null, taf: wx?.taf ?? null, city, dayIdx: prefs.outlookDay, period: prefs.outlookPeriod as Period, lang: prefs.lang, mode: prefs.timeMode, now, metres: prefs.visMetres });
            return (
              <article className="ol-card" key={icao}>
                <header>
                  <h3><span className="code">{icao}</span> {city?.city ?? ap?.city}</h3>
                  {r.worstCat && <CatBadge cat={r.worstCat} small />}
                  <span className={`conf conf-${r.confidence}`}>{t(`ol.confidence.${r.confidence}`)}</span>
                </header>
                <div className="kvs compact">
                  <Kv k={t('ol.temp')}>{r.temp}</Kv>
                  <Kv k={t('ol.precip')}>{r.precip}</Kv>
                  <Kv k={t('ol.wind')}>{r.wind}</Kv>
                  <Kv k={t('ol.ifr')}>{r.ifr}</Kv>
                  {r.sig && <Kv k={t('ol.sig')}>{r.sig}</Kv>}
                </div>
                <Disclosure className="discussion" key={prefs.experience} summary={t('ol.discussion')} open={prefs.experience === 'advanced'}>
                  {r.discussion.map((p, i) => <p key={i}>{p}</p>)}
                </Disclosure>
                <footer className="ol-src small">
                  <span className="src-obs">{t('ol.src.obs')}: {wx?.metar ? `${f.time(wx.metar.time, ap?.tz ?? 'UTC')}` : t('ol.notAvailable')}</span>
                  <span className="src-taf">{t('ol.src.taf')}: {wx?.taf ? `${f.timeDay(wx.taf.issued, ap?.tz ?? 'UTC', null)} → ${f.timeDay(wx.taf.validTo, ap?.tz ?? 'UTC', wx.taf.issued)}` : t('ol.notAvailable')}{r.tafCovers !== 'full' && wx?.taf ? ` (${t('ol.beyondTaf')})` : ''}</span>
                  <span className="src-city">{t('ol.src.city')}: {city?.issued ? f.timeDay(city.issued, ap?.tz ?? 'UTC', null) : t('ol.notAvailable')}{feed.city[icao]?.errors?.length ? ` — ${feed.city[icao].errors.join('; ')}` : ''}</span>
                  {city?.warnings && city.warnings.length > 0 && <span className="src-warn">{t('ol.warnings')}: {city.warnings.map(w => w.description).join(' · ')}</span>}
                </footer>
              </article>
            );
          })}
        </div>
      )}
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
