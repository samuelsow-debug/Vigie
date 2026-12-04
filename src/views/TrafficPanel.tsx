// Layer panel for live traffic: what is shown, how fresh, filters, refresh interval and the source's terms.
import { filterTraffic } from '../../shared/traffic';
import { Seg } from '../ui';
import type { TrafficState } from './MapTraffic';

type T = (k: string, v?: Record<string, string | number>) => string;
export interface TrafficPrefs { alt?: 'all' | 'high' | 'low'; ground?: boolean; every?: 15 | 30 | 60 }

export function TrafficPanel({ st, prefs, set, t, now }: { st: TrafficState; prefs: TrafficPrefs; set: (p: TrafficPrefs) => void; t: T; now: number }) {
  const alt = prefs.alt ?? 'all', ground = prefs.ground ?? false, every = prefs.every ?? 30;
  const shown = filterTraffic(st.ac, { alt, ground }).length;
  const ago = st.fetchedAt ? Math.max(0, Math.round((now - st.fetchedAt) / 1000)) : null;
  const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16) + 'Z';
  return (
    <div className="bp-panel small tf-panel" data-state={st.state}>
      <p className="tf-status">
        {st.state === 'loading' && t('tf.loading')}
        {(st.state === 'ok' || st.state === 'quota') && st.fetchedAt != null && <>{t('tf.count', { n: shown, all: st.ac.length })} · {t('tf.updated', { s: ago ?? 0 })}{st.quotaLeft != null && <> · <span data-quota>{t('tf.left', { n: st.quotaLeft })}</span></>}</>}
        {st.state === 'quota' && st.retryAt && <span className="src-warn"> {t('tf.quota', { t: hhmm(st.retryAt) })}</span>}
        {st.state === 'error' && <span className="src-warn">{t('tf.err', { e: st.error ?? '' })}</span>}
        {st.stale && st.state === 'ok' && <span className="src-warn"> {t('tf.stale')}</span>}
      </p>
      {st.demo && <p className="muted">{t('tf.demo')}</p>}
      {st.capped && <p className="muted">{t('tf.capped')}</p>}
      {st.state !== 'idle' && !st.demo && st.configured === false && <p className="muted">{t('tf.noKey')}</p>}
      <Seg label={t('tf.alt')} value={alt} onChange={v => set({ ...prefs, alt: v })} options={[{ v: 'all', label: t('tf.alt.all') }, { v: 'high', label: t('tf.alt.high') }, { v: 'low', label: t('tf.alt.low') }]} />
      <label className="lyr tf-gnd"><input type="checkbox" checked={ground} onChange={e => set({ ...prefs, ground: e.target.checked })} /><span>{t('tf.ground')}</span></label>
      <div className="tf-every"><span className="muted">{t('tf.every')}</span>
        <Seg label={t('tf.every')} value={every} onChange={v => set({ ...prefs, every: v })} options={[{ v: 15, label: '15 s' }, { v: 30, label: '30 s' }, { v: 60, label: '60 s' }]} />
      </div>
      <p className="muted tf-key"><span><i className="ac-k ac-low" />{t('tf.k.low')}</span><span><i className="ac-k ac-mid" />{t('tf.k.mid')}</span><span><i className="ac-k ac-high" />{t('tf.k.high')}</span><span><i className="ac-k ac-em" />{t('tf.k.em')}</span></p>
      <p className="muted">{t('tf.source')}</p>
      <p className="muted tf-fr24">{t('tf.fr24.hint')}</p>
    </div>
  );
}
