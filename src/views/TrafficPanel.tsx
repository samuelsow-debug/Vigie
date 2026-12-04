// Layer panel for live traffic: what is shown, how fresh, filters, refresh interval and the source's terms.
import { FR24_AIRPORT_LIMIT, FR24_CREDITS_LIGHT, filterTraffic, type Flow, type TrafficAc } from '../../shared/traffic';
import { Seg } from '../ui';
import type { TrafficState } from './MapTraffic';
import type { FlowState } from './TrafficFlow';

type T = (k: string, v?: Record<string, string | number>) => string;
export interface TrafficPrefs { alt?: 'all' | 'high' | 'low'; ground?: boolean; every?: 15 | 30 | 60; flow?: Flow; ap?: string }
export interface FlowProps { st: FlowState & { askFr24: () => void }; ap: string; choices: string[]; shown: TrafficAc[]; demo: boolean }

export function TrafficPanel({ st, prefs, set, t, now, flow: fl }: { st: TrafficState; prefs: TrafficPrefs; set: (p: TrafficPrefs) => void; t: T; now: number; flow?: FlowProps }) {
  const alt = prefs.alt ?? 'all', ground = prefs.ground ?? false, every = prefs.every ?? 30;
  const flow = prefs.flow ?? 'all';
  const shown = filterTraffic(fl && flow !== 'all' ? fl.shown : st.ac, { alt, ground }).length;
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
      {fl && <FlowControls fl={fl} flow={flow} set={(p: Partial<TrafficPrefs>) => set({ ...prefs, ...p })} t={t} now={now} />}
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

function FlowControls({ fl, flow, set, t, now }: { fl: FlowProps; flow: Flow; set: (p: Partial<TrafficPrefs>) => void; t: T; now: number }) {
  const s = fl.st, ap = fl.ap;
  const fr = s.fr24;
  const max = FR24_AIRPORT_LIMIT * FR24_CREDITS_LIGHT;
  const age = (iso: string | null | undefined) => (iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 60_000)) : null);
  const zulu = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().slice(11, 16).replace(':', '') + 'Z' : '');
  const onMap = (ids: number) => t('tf.flow.onMap', { n: ids });
  const needFr24 = flow === 'dep' || (flow === 'arr' && s.faa && s.faa.covered === false);
  return (
    <div className="tf-flow">
      <Seg label={t('tf.flow')} value={flow} onChange={v => set({ flow: v })}
        options={[{ v: 'all', label: t('tf.flow.all') }, { v: 'arr', label: t('tf.flow.arr') }, { v: 'dep', label: t('tf.flow.dep') }]} />
      {flow !== 'all' && <>
        <label className="tf-ap"><span className="muted">{t('tf.flow.ap')}</span>
          <select value={ap} onChange={e => set({ ap: e.target.value })} data-flow-ap>
            {fl.choices.map(c => <option key={c} value={c}>{c}</option>)}
          </select></label>
        <p className="tf-flow-st" data-flow-st>
          {fl.demo && t('tf.flow.demo')}
          {!fl.demo && flow === 'arr' && s.source === 'faa' && <>{onMap(fl.shown.length)} · {t('tf.flow.faa', { n: s.set?.ids.size ?? 0, t: zulu(s.faa?.fetchedAt) })}</>}
          {!fl.demo && flow === 'arr' && s.faa?.loading && !s.source && t('tf.flow.loading')}
          {!fl.demo && flow === 'arr' && s.faa?.covered === false && <span className="src-warn"> {t('tf.flow.notFaa', { ap })}</span>}
          {!fl.demo && flow === 'arr' && s.faa?.error && s.faa.covered !== false && <span className="src-warn"> {t('tf.flow.faaErr', { e: s.faa.error })}</span>}
          {!fl.demo && s.source === 'fr24' && fr && <>{onMap(fl.shown.length)} · {t(flow === 'dep' ? 'tf.flow.fr24Dep' : 'tf.flow.fr24Arr', { n: fr.ac.length, t: zulu(fr.fetchedAt), m: age(fr.fetchedAt) ?? 0 })}{fr.capped ? ` ${t('tf.flow.capped', { n: fr.limit })}` : ''} · {fr.cached ? t('tf.flow.free') : t('tf.flow.cost', { n: fr.credits })}</>}
          {!fl.demo && fr?.error && <span className="src-warn"> {t('tf.fr24.err', { e: fr.error })}</span>}
          {!fl.demo && fr && !fr.configured && <span className="muted"> {t('tf.fr24.noKey')}</span>}
        </p>
        {!fl.demo && needFr24 && <>
          <button className="btn btn-sm tf-fr24-btn" data-flow-fr24 disabled={Boolean(fr?.loading)} onClick={() => fl.st.askFr24()}>
            {fr?.loading ? t('tf.fr24.loading') : t(flow === 'dep' ? 'tf.flow.btnDep' : 'tf.flow.btnArr', { ap, n: max })}
          </button>
          <p className="muted small">{t('tf.flow.btnNote', { per: FR24_CREDITS_LIGHT, max: FR24_AIRPORT_LIMIT })}</p>
        </>}
        <p className="muted small">{t(flow === 'arr' ? 'tf.flow.noteArr' : 'tf.flow.noteDep')}</p>
      </>}
    </div>
  );
}
