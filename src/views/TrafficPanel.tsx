// Layer panel for live traffic: what is shown, how fresh, filters, refresh interval and the source's terms.
import { FR24_AIRPORT_LIMIT, FR24_CREDITS_LIGHT, TRACE_MAX, filterTraffic, type Flow, type TrafficAc } from '../../shared/traffic';
import { getAirport } from '../airports';
import { Icon, Seg } from '../ui';
import type { TrafficState } from './MapTraffic';
import { ALL_MONITORED, type RoleSide, type RolesState } from './TrafficFlow';
import { ROLE_COL } from './MapTraffic';

type T = (k: string, v?: Record<string, string | number>) => string;
export type TrailMin = 0 | 2 | 5 | 10;
export interface TrafficPrefs { alt?: 'all' | 'high' | 'low'; ground?: boolean; every?: 15 | 30 | 60; flow?: Flow; ap?: string; trail?: TrailMin }
export const DEFAULT_TRAIL: TrailMin = 5;
/** past trails filled in at opening (adsb.lol recent traces) */
export interface TrailPre { n: number; asked: number; none: number; loading: boolean; error?: string; retryAt?: string; configured?: boolean }
export interface FlowProps { st: RolesState; ap: string; fixed?: boolean; choices: string[]; shown: TrafficAc[]; demo: boolean; counts: { arr: number; dep: number; probable: number; faa: number }; coloured: boolean }

/** Airport arrivals pages remain available when the live traffic layer is off. */
export function FlightAwareArrivals({ t, focusIcao }: { t: T; focusIcao?: string }) {
  const titleId = focusIcao ? 'focus-tf-flightaware-title' : 'tf-flightaware-title';
  return (
    <section className="tf-flightaware" aria-labelledby={titleId}>
      <h3 id={titleId}>{t('tf.fa.title')}</h3>
      <p className="small muted">{t('tf.fa.hint')}</p>
      <div className="tf-flightaware-links">
        {(focusIcao ? [focusIcao] : ['CYUL', 'CYYZ', 'CYYC', 'CYVR']).map(icao => {
          const city = getAirport(icao)?.city ?? '';
          return (
            <a key={icao} className="btn btn-sm" href={`https://www.flightaware.com/live/airport/${icao}`}
              target="_blank" rel="noopener noreferrer" aria-label={t('tf.fa.open', { ap: city ? `${icao} · ${city}` : icao })}>
              <strong>{icao}</strong><Icon.ext /><span>{city}</span>
            </a>
          );
        })}
      </div>
    </section>
  );
}

export function TrafficPanel({ onCanada, lang, exchange, st, prefs, set, t, now, flow: fl, pre }: { onCanada?: () => void; lang?: 'en' | 'fr'; exchange?: boolean; st: TrafficState; prefs: TrafficPrefs; set: (p: TrafficPrefs) => void; t: T; now: number; flow?: FlowProps; pre?: TrailPre | null }) {
  const openSky = !exchange && !st.demo && !!st.area?.openSky;
  const fi = !exchange && !st.demo && !!st.area?.adsbFi;
  const wide = !exchange && !st.demo && !!st.area?.box;
  const alt = prefs.alt ?? 'all', ground = prefs.ground ?? false, every = wide ? 60 : prefs.every ?? 30;
  const flow = prefs.flow ?? 'all';
  const shown = filterTraffic(fl && flow !== 'all' ? fl.shown : st.ac, { alt, ground }).length;
  const trail = prefs.trail ?? DEFAULT_TRAIL;
  const ago = st.fetchedAt ? Math.max(0, Math.round((now - st.fetchedAt) / 1000)) : null;
  const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16) + 'Z';
  const error = st.error ?? '';
  const message = /failed to fetch|fetch failed|load failed|networkerror/i.test(error) ? t('tf.network')
    : /timeout|timed out/i.test(error) ? t('tf.timeout')
    : /invalid|no snapshot time/i.test(error) ? t('tf.invalid') : error;
  return (
    <div className="bp-panel small tf-panel" data-state={st.state} data-stale={st.stale || undefined}>
      <p className="tf-status">
        {!st.demo && <strong>{exchange ? "ADS-B Exchange · 50 NM" : openSky ? "OpenSky" : fi ? "adsb.fi" : "adsb.lol"} · </strong>}
        {st.state === 'loading' && t('tf.loading')}
        {st.state !== 'idle' && st.fetchedAt != null && <>{t('tf.count', { n: shown, all: st.ac.length })} · {t('tf.updated', { s: ago ?? 0 })}{st.quotaLeft != null && <> · <span data-quota>{openSky ? `${st.quotaLeft} ${lang === 'fr' ? 'crédits' : 'credits'}` : t('tf.left', { n: st.quotaLeft })}</span></>}</>}
        {st.state === 'quota' && st.retryAt && <span className="src-warn"> {t('tf.quota', { t: hhmm(st.retryAt) })}</span>}
        {st.state === 'error' && <span className="src-warn"> {t('tf.err', { e: message })}</span>}
        {st.stale && (st.ac.length > 0 || (ago != null && ago >= 120)) && <span className="src-warn" data-traffic-stale> {t(st.ac.length ? 'tf.stale' : 'tf.expired')}</span>}
      </p>
      {st.demo && <p className="muted">{t('tf.demo')}</p>}
      {st.area?.publicAdsb && <p className="muted">{lang === 'fr' ? 'Clé adsb.lol refusée. Accès public à quota réduit.' : 'adsb.lol key rejected. Using the lower public quota.'}</p>}
      {st.capped && <p className="muted">{t('tf.capped')}</p>}
      {st.truncated && <p className="src-warn" data-traffic-cut>{t('tf.truncated', { n: st.ac.length })}</p>}
      {st.state !== 'idle' && !st.demo && st.fetchedAt != null && <p className={st.ac.length ? 'muted' : 'src-warn'} data-traffic-coverage>{t(st.ac.length ? 'tf.coverage' : 'tf.empty')}</p>}
      {st.state !== 'idle' && !st.demo && st.configured === false && <p className="muted">{t('tf.noKey')}</p>}
      {fl && <FlowControls fl={fl} flow={flow} set={(p: Partial<TrafficPrefs>) => set({ ...prefs, ...p })} t={t} now={now} />}
      <Seg label={t('tf.alt')} value={alt} onChange={v => set({ ...prefs, alt: v })} options={[{ v: 'all', label: t('tf.alt.all') }, { v: 'high', label: t('tf.alt.high') }, { v: 'low', label: t('tf.alt.low') }]} />
      <label className="lyr tf-gnd"><input type="checkbox" checked={ground} onChange={e => set({ ...prefs, ground: e.target.checked })} /><span>{t('tf.ground')}</span></label>
      {!exchange && <>
      {wide && !openSky && <p className="src-warn">
        {st.area?.openSkyFailure === 'timeout'
          ? (lang === 'fr' ? 'Délai de connexion à OpenSky dépassé' : 'OpenSky connection timed out')
          : (lang === 'fr' ? 'OpenSky indisponible' : 'OpenSky unavailable')}{st.area?.openSkyStatus ? ` (HTTP ${st.area.openSkyStatus})` : ''}.
        {!fi && !!st.area?.regions?.length && (lang === 'fr' ? ' Couverture régionale adsb.lol.' : ' Regional coverage from adsb.lol.')}
      </p>}
      {wide && !openSky && onCanada && <button type="button" className="btn btn-sm" onClick={onCanada}>
        {lang === 'fr' ? 'Trafic Canada · Usage personnel uniquement' : 'Canada traffic · Personal use only'}
      </button>}
      <div className="tf-every"><span className="muted">{t('tf.every')}</span>
        {st.area?.canada && !openSky ? <span>Auto · ~4 min</span> : wide ? <span>60 s</span> : <Seg label={t('tf.every')} value={every} onChange={v => set({ ...prefs, every: v })} options={[{ v: 15, label: '15 s' }, { v: 30, label: '30 s' }, { v: 60, label: '60 s' }]} />}
      </div>
      <div className="tf-trail"><span className="muted">{t('tf.trail')}</span>
        <Seg label={t('tf.trail')} value={trail} onChange={v => set({ ...prefs, trail: v })} options={([0, 2, 5, 10] as const).map(v => ({ v, label: v ? `${v} min` : t('tf.trail.off') }))} />
      </div>
      {!openSky && trail > 0 && <p className="muted small" data-trail-note>{t(st.demo ? 'tf.trail.noteDemo' : 'tf.trail.note', { n: trail, s: every, max: TRACE_MAX })}</p>}
      {!openSky && trail > 0 && !st.demo && pre && <p className="small" data-trail-pre>
        {pre.loading && <span className="muted">{t('tf.trail.preLoading')} </span>}
        {(pre.n > 0 || pre.asked > 0 || pre.none > 0) && <span className="muted">{t('tf.trail.pre', { n: pre.n, k: pre.asked })}{pre.none ? ` · ${t('tf.trail.preNone', { n: pre.none })}` : ''}</span>}
        {pre.retryAt && <span className="src-warn"> {t('tf.trail.preQuota', { t: new Date(pre.retryAt).toISOString().slice(11, 16) + 'Z' })}</span>}
        {pre.error && <span className="src-warn"> {t('tf.trail.preErr', { e: pre.error })}</span>}
      </p>}
      </>}
      {fl?.coloured ? (
        <p className="muted tf-key" data-role-key>
          <span><i className="ac-k" style={{ background: ROLE_COL.arr }} />{t('tf.k.arr')} ↓</span><span><i className="ac-k ac-dep" />{t('tf.k.dep')} ↑</span>
          {!fl.demo && <span><i className="ac-k ac-probable" />{t('tf.k.probable')} ↑?</span>}
          <span><i className="ac-k" style={{ background: ROLE_COL.oth }} />{t('tf.k.oth')}</span><span><i className="ac-k ac-em" />{t('tf.k.em')}</span>
        </p>
      ) : (
        <p className="muted tf-key"><span><i className="ac-k ac-low" />{t('tf.k.low')}</span><span><i className="ac-k ac-mid" />{t('tf.k.mid')}</span><span><i className="ac-k ac-high" />{t('tf.k.high')}</span><span><i className="ac-k ac-em" />{t('tf.k.em')}</span></p>
      )}
      <p className="muted">{t('tf.dragLabel')}</p>
      {openSky && <p className="muted">The OpenSky Network · {lang === 'fr' ? 'Données communautaires. Ne pas utiliser pour la navigation.' : 'Community data. For situational awareness only.'}</p>}
      {fi && <p className="muted"><a href="https://adsb.fi/" target="_blank" rel="noopener noreferrer">adsb.fi</a> · {lang === 'fr' ? 'Usage personnel non commercial uniquement. Ne pas utiliser pour la navigation.' : 'Personal, non-commercial use only. Do not use for navigation.'}</p>}
      {!exchange && !openSky && !fi && <p className="muted">{t('tf.source')}</p>}
      <p className="muted tf-fr24">{t('tf.fr24.hint')}</p>
    </div>
  );
}

function FlowControls({ fl, flow, set, t, now }: { fl: FlowProps; flow: Flow; set: (p: Partial<TrafficPrefs>) => void; t: T; now: number }) {
  const { arr, dep } = fl.st, ap = fl.ap, all = ap === ALL_MONITORED;
  const max = FR24_AIRPORT_LIMIT * FR24_CREDITS_LIGHT;
  const age = (iso: string | null | undefined) => (iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 60_000)) : null);
  const zulu = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().slice(11, 16).replace(':', '') + 'Z' : '');
  const onMap = (n: number) => t('tf.flow.onMap', { n });
  const fr24Line = (fr: RoleSide['fr24'], dir: 'in' | 'out', n: number) => fr && !fr.loading && fr.fetchedAt ? (
    <>{onMap(n)} · {t(dir === 'out' ? 'tf.flow.fr24Dep' : 'tf.flow.fr24Arr', { n: fr.ac.length, t: zulu(fr.fetchedAt), m: age(fr.fetchedAt) ?? 0 })}{fr.capped ? ` ${t('tf.flow.capped', { n: fr.limit })}` : ''} · {fr.cached ? t('tf.flow.free') : t('tf.flow.cost', { n: fr.credits })}</>
  ) : null;
  const notCov = arr.faa?.notCovered ?? [];
  const frDepartures = fl.counts.dep - fl.counts.probable - fl.counts.faa;
  const showArr = flow !== 'dep', showDep = flow !== 'arr';
  const fr24Btn = (dir: 'in' | 'out') => {
    const fr = (dir === 'out' ? dep : arr).fr24;
    return (
      <button className="btn btn-sm tf-fr24-btn" data-flow-fr24={dir} disabled={Boolean(fr?.loading)} onClick={() => fl.st.askFr24(dir)}>
        {fr?.loading ? t('tf.fr24.loading') : t(dir === 'out' ? 'tf.flow.btnDep' : 'tf.flow.btnArr', { ap, n: max })}
      </button>
    );
  };
  const errs = (fr: RoleSide['fr24']) => <>{fr?.error && <span className="src-warn"> {t('tf.fr24.err', { e: fr.error })}</span>}{fr && !fr.configured && <span className="muted"> {t('tf.fr24.noKey')}</span>}</>;
  return (
    <div className="tf-flow">
      <Seg label={t('tf.flow')} value={flow} onChange={v => set({ flow: v })}
        options={[{ v: 'all', label: t('tf.flow.all') }, { v: 'arr', label: t('tf.flow.arr') }, { v: 'dep', label: t('tf.flow.dep') }, { v: 'both', label: t('tf.flow.both') }]} />
      {fl.fixed ? <p className="tf-ap">{t('tf.flow.ap')} · {ap}</p> : <label className="tf-ap"><span className="muted">{t('tf.flow.ap')}</span>
        <select value={ap} onChange={e => set({ ap: e.target.value })} data-flow-ap>
          {fl.choices.map(c => <option key={c} value={c}>{c}</option>)}
          <option value={ALL_MONITORED}>{t('tf.flow.allAp')}</option>
        </select></label>}
      <div className="tf-flow-st" data-flow-st>
        {fl.demo && <p>{t('tf.flow.demo')}</p>}
        {!fl.demo && showArr && <p data-flow-arr><b className="tf-role arr"><i aria-hidden="true" />{t('tf.flow.arr')}</b>{' '}
          {arr.source === 'faa' && <>{onMap(fl.counts.arr)} · {t('tf.flow.faa', { n: arr.set?.ids.size ?? 0, t: zulu(arr.faa?.fetchedAt) })}</>}
          {arr.source === 'fr24' && fr24Line(arr.fr24, 'in', fl.counts.arr)}
          {arr.faa?.loading && !arr.source && t('tf.flow.loading')}
          {!all && arr.faa?.covered === false && <span className="src-warn"> {t('tf.flow.notFaa', { ap })}</span>}
          {all && notCov.length > 0 && <span className="muted"> {t('tf.flow.notFaaSome', { list: notCov.join(', ') })}</span>}
          {arr.faa?.error && arr.faa.covered !== false && <span className="src-warn"> {t('tf.flow.faaErr', { e: arr.faa.error })}</span>}
          {errs(arr.fr24)}
        </p>}
        {!fl.demo && showDep && <p data-flow-dep><b className="tf-role dep"><i aria-hidden="true" />{t('tf.flow.dep')}</b>{' '}
          {t('tf.flow.summary', { n: fl.counts.probable, k: fl.counts.dep - fl.counts.probable })} ·{' '}
          {all ? (dep.source === 'fr24' ? <>{onMap(frDepartures)} · {t('tf.flow.depKept', { list: [...new Set(dep.set?.airport?.values() ?? [])].sort().join(', ') })}</> : t('tf.flow.depOneAp'))
            : dep.source === 'fr24' ? fr24Line(dep.fr24, 'out', frDepartures) : t('tf.flow.depAsk')}
          {errs(dep.fr24)}
        </p>}
      </div>
      {!fl.demo && !all && <div className="tf-fr24-btns">
        {showArr && arr.faa?.covered === false && fr24Btn('in')}
        {showDep && fr24Btn('out')}
        {(showDep || arr.faa?.covered === false) && <p className="muted small">{t('tf.flow.btnNote', { per: FR24_CREDITS_LIGHT, max: FR24_AIRPORT_LIMIT })}</p>}
      </div>}
      <p className="muted small">{t('tf.flow.confirmed')}</p>
    </div>
  );
}
