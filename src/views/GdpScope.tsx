import { useMemo, useState } from 'react';
import { create } from 'zustand';
import { activeUpdate, comparisonTier, dispatchLine, dispatchList, distanceTrial, firstMatch, flightRef, isAll, isFirst, isTrialTier,
  northernRule, programKey, targetStatus, type DispatchFlight, type GdpUpdate, type Scenario } from '../../shared/gdpPolicy';
import { getAirport } from '../airports';
import { usePersist } from '../store';
import { useT } from '../i18n';
import './gdpScope.css';

// The dispatch list stays in this tab. Only counts are included in briefing requests.
const useLists = create<{ lists: Record<string, DispatchFlight[]>; put: (key: string, list: DispatchFlight[]) => void }>(set => ({
  lists: {}, put: (key, list) => set(s => {
    const lists = { ...s.lists };
    if (list.length) lists[key] = list; else delete lists[key];
    return { lists };
  }),
}));
const empty: DispatchFlight[] = [];
const latitude = (origin: string) => getAirport(origin)?.lat;
const listKey = (demo: boolean, icao: string, u: GdpUpdate | undefined, start: number, end: number) =>
  [demo, icao, u?.id, programKey(start, end)].join('|');
export function useProgramLookup(icao: string, update?: GdpUpdate) {
  const demo = usePersist(s => s.prefs.demo);
  const lists = useLists(s => s.lists);
  return useMemo(() => (start: number, end: number) => {
    const u = activeUpdate(update, icao, start);
    return u && distanceTrial(u) ? northernRule(u.ul.north, latitude, lists[listKey(demo, icao, u, start, end)] ?? empty) : undefined;
  }, [demo, icao, update, lists]);
}
export function useProgramExemptions(icao: string, update: GdpUpdate | undefined, start: number, end: number) {
  const demo = usePersist(s => s.prefs.demo);
  const key = listKey(demo, icao, update, start, end);
  const list = useLists(s => s.lists[key] ?? empty);
  const put = useLists(s => s.put);
  const matches = useMemo(() => northernRule(update?.ul.north ?? 90, latitude, list), [list, update?.ul.north]);
  return { key, list, matches, save: (v: DispatchFlight[]) => put(key, v), start, end };
}
type Exemptions = ReturnType<typeof useProgramExemptions>;
const stamp = (s: string) => s.slice(0, 10) + ' ' + s.slice(11, 16).replace(':', '') + 'Z';
const when = (ms: number) => stamp(new Date(ms).toISOString());
const lines = (a: DispatchFlight[]) => a.map(dispatchLine).join('\n');

function Dispatch({ u, data, applied }: { u: GdpUpdate; data: Exemptions; applied: string[] }) {
  const t = useT();
  const [draft, setDraft] = useState(lines(data.list));
  const [verified, setVerified] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const { valid, invalid, outside, south } = dispatchList(draft, data.start, data.end, u.ul.north, latitude);
  const blocked = !!(invalid.length || south.length);
  const pending = blocked || outside.length > 0 || lines(valid) !== lines(data.list);
  const unknown = valid.filter(f => f.unverified).map(f => f.origin);
  const unmatched = data.list.map(flightRef).filter(ref => !applied.includes(ref));
  const unchecked = applied.filter(ref => !data.list.some(row => flightRef(row) === ref));
  const copy = async () => {
    try { await navigator.clipboard.writeText(data.list.map(f => f.acid).join(' ')); setCopied(true); setCopyFailed(false); }
    catch { setCopyFailed(true); }
  };
  return <details className="scope-dispatch" data-dispatch>
    <summary>{t('sc.trial', { n: u.ul.north })} · {t('sc.applied', { n: applied.length })} · {t('sc.confirmedCount', { n: data.list.length })}</summary>
    <p>{t('sc.contact', { x: u.operators.join(' / ') })}</p>
    <p className="small">{t('sc.window', { a: when(data.start), b: when(data.end) })}</p>
    {unchecked.length > 0 && <p className="scope-warn">{t('sc.check', { x: unchecked.join(', ') })}</p>}
    <label><b>{t('sc.confirmed')}</b>
      <textarea rows={3} data-flight-list autoCapitalize="characters" autoComplete="off" spellCheck={false}
        placeholder="ACID   ORIG   ETD   ETA" value={draft}
        onChange={e => { setDraft(e.target.value); setVerified(false); setCopied(false); setCopyFailed(false); }} />
    </label>
    {invalid.length > 0 && <p role="alert" className="scope-warn">{t('sc.invalid', { x: invalid.join(', ') })}</p>}
    {south.length > 0 && <p role="alert" className="scope-warn">{t('sc.south', { x: south.join(', '), n: u.ul.north })}</p>}
    {outside.length > 0 && <p className="scope-warn">{t('sc.outside', { x: outside.join(', ') })}</p>}
    {pending && !!unknown.length && <label className="scope-confirm"><input type="checkbox" checked={verified}
      onChange={e => setVerified(e.target.checked)} />{t('sc.unknownLat', { x: unknown.join(', '), n: u.ul.north })}</label>}
    <div className="scope-buttons">
      <button type="button" data-apply-exempt className="btn btn-sm" disabled={!pending || !valid.length || blocked || (!!unknown.length && !verified)}
        onClick={() => { data.save(valid); setDraft(lines(valid)); }}>{t('sc.apply')}</button>
      {!!data.list.length && <>
        <button type="button" className="btn btn-sm" disabled={pending} onClick={copy}>{copied ? t('gdp.copied') : t('sc.copy')}</button>
        <button type="button" className="btn btn-sm btn-quiet" data-clear-exempt onClick={() => { data.save([]); setDraft(''); setVerified(false); setCopied(false); setCopyFailed(false); }}>{t('sc.clear')}</button>
      </>}
    </div>
    {pending && <p className="scope-warn">{t('sc.pending')}</p>}
    {!!data.list.length && <p role="status">{t('sc.saved')} <b>{data.list.map(f => f.acid).join(' ')}</b></p>}
    {!!unmatched.length && <p className="scope-warn">{t('sc.unmatched', { x: unmatched.join(', ') })}</p>}
    {copyFailed && <p>{t('sc.copyFail')}</p>}
    <p className="small">{t('sc.fsm')} <b>SCOPE → EXEMPT INDIVIDUAL FLIGHTS</b>.</p>
    <p className="small muted">{t('sc.feedback')}</p>
  </details>;
}

export function ScopeNotice({ icao, update: u, tier, data, applied, missing, retired, error, capacity, incomplete }: {
  icao: string; update?: GdpUpdate; tier?: string | null; data: Exemptions; applied: string[];
  missing?: boolean; retired?: boolean; error?: boolean; capacity?: boolean; incomplete?: boolean;
}) {
  const t = useT();
  if (error && ['CYUL','CYYZ'].includes(icao)) return <p className="note warn" role="alert">{t('sc.error')}</p>;
  if (!u || !(data.end > data.start)) return null;
  const ul = icao === 'CYUL', trial = ul && distanceTrial(u) && !missing && (capacity || isTrialTier(tier));
  return <div className="scope-guide" data-scope-guide>
    <div className="scope-ref"><b>{u.id}</b><span>{stamp(u.from)} – {stamp(u.until)}</span></div>
    {data.end > Date.parse(u.until) && <p className="scope-warn">{t('sc.boundary')}</p>}
    {retired && <p className="scope-warn">{t('sc.retired')}</p>}
    {incomplete && <p className="scope-warn">{t('sc.incomplete')}</p>}
    {ul && (isFirst(tier) || capacity || tier == null) && <p data-first-rule>{t('sc.add', { x: u.extra })}</p>}
    {missing && <p className="scope-warn" role="alert">{t('sc.missing', { x: u.extra })}</p>}
    {trial && <p>{t('sc.auto', { n: u.ul.north })}</p>}
    {trial && <Dispatch key={data.key} u={u} data={data} applied={applied} />}
    {ul && !trial && <p className="small">{t(distanceTrial(u) ? 'sc.trialHint' : 'sc.ended')}</p>}
    {!ul && <p>{t('sc.compare', { lo: u.target[0], hi: u.target[1] })}</p>}
  </div>;
}

function minute(n: number | null) {
  if (n == null) return '—';
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}
export function ScopeComparison({ rows, update, selected, choose }: {
  rows: Scenario[]; update: GdpUpdate; selected?: string | null; choose?: (tier: string) => void;
}) {
  const t = useT();
  const match = firstMatch(rows, update.target);
  const all = rows.filter(r => comparisonTier(r.scopeName));
  if (!all.length) return null;
  const label = match ? t('sc.match', { tier: match.scopeName, avg: minute(match.avgDelay) }) : t('sc.review');
  return <details className="scope-table" data-comparison>
    <summary>{t('sc.scenarios')} · <span>{label}</span></summary>
    <div className="scroll">
      <table className="xwtab">
        <thead><tr>{['scope','number','avg','max','result'].map(key => <th key={key}>{t(`sc.${key}`)}</th>)}</tr></thead>
        <tbody>{all.map(row => {
          const status = targetStatus(row, update.target);
          const ref = isAll(row.scopeName);
          return <tr key={row.scopeName} data-scenario={row.scopeName} data-range={status} className={row === match ? 'scope-match' : ''}>
            <th scope="row">{choose ? <button type="button" className="btn btn-sm" aria-pressed={row.scopeName === selected}
              onClick={() => choose(row.scopeName)}>{row.scopeName}</button> : row.scopeName}</th>
            <td>{row.controlled}</td><td>{status === 'unknown' ? '—' : minute(row.avgDelay)}</td>
            <td>{status === 'unknown' ? '—' : row.maxDelay}</td>
            <td>{ref ? t('sc.reference') : t(`sc.${status}`)}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <p className="small muted">{t('sc.verify')}</p>
  </details>;
}
