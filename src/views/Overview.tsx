import { YyzMode } from '../components/YyzMode';
import { OverviewWind } from '../components/AirportWind';
import { informationOnly } from '../airportPriority';
import { AirportFocusButton } from '../components/AirportFocusButton';
import { useMemo, useState, type ReactNode } from 'react';
import { isActiveAt, needsVerification } from '../../shared/notam';
import { NationalTmi, TmiPanel, TmiBadge } from '../components/Tmi';
import { useShift } from '../shift/Provider';
import { NationalWatch } from '../shift/NationalWatch';
import { WorkTools } from '../components/WorkTools';
import { findEnd } from '../airports';
import { useNow, type AirportView } from '../derive';
import { useT } from '../i18n';
import { HOUR, closureSubject, summarize, upcoming, type Summary, type Change } from '../overview';
import { aarSpecOf, HUBS, useLive, usePersist } from '../store';
import { CatBadge, Drawer, Icon, NavIcon, Seg, useFmt } from '../ui';

type T = ReturnType<typeof useT>;
const capacity = (n: number) => +n.toFixed(1);
const excessLabel = (n: number) => n < .1 ? '<0.1' : '+' + capacity(n);
const inspect = (overviewAirport: string | null) => {
  if (overviewAirport) usePersist.getState().patchPrefs({ selected: overviewAirport });
  useLive.getState().setUi({ overviewAirport });
};
const showNotam = (id: string) => useLive.getState().setUi({ drawer: { kind: 'notam', id } });

/** North up. Project the actual runway endpoints, using both ends to match the ATIS. */
function RunwayMark({ v, fresh }: { v: AirportView; fresh: boolean }) {
  const ap = v.ap;
  if (!ap) return null;
  const active = new Set(v.inUse.map(r => findEnd(ap, r)?.runway));
  const lines = ap.runways.flatMap(r => {
    const points = r.ends.flatMap(e => e.lat == null || e.lon == null ? [] :
      [{ x: (e.lon - ap.lon) * Math.cos(ap.lat * Math.PI / 180), y: ap.lat - e.lat }]);
    return points.length === 2 ? [{ points, on: fresh && active.has(r) }] : [];
  });
  if (!lines.length) return null;
  const points = lines.flatMap(l => l.points);
  const mid = (values: number[]) => (Math.min(...values) + Math.max(...values)) / 2;
  const x = mid(points.map(p => p.x)), y = mid(points.map(p => p.y));
  const radius = Math.max(1e-6, ...points.map(p => Math.hypot(p.x - x, p.y - y)));
  const scale = 35 / radius;
  return <svg viewBox="-48 -48 96 96" className="ov-mark" aria-hidden="true" fill="none">
    <circle r="44" fill="var(--panel-2)"/>
    <g stroke="currentColor" strokeWidth="1" opacity=".48">
      {Array.from({length:24}, (_,i) => <path key={i} transform={`rotate(${i*15})`} d={i%6 ? 'M0 -44v2.4' : 'M0 -44v5'}/>)}
    </g>
    <g stroke="currentColor" strokeWidth=".9" opacity=".34">
      <circle r="44" /><circle r="29" strokeDasharray="2 3" />
      <path d="M-44 0H44M0-44V44" strokeDasharray="2 4" />
    </g>
    <path d="M-3 -40L0 -47L3 -40Z" fill="currentColor" />
    {lines.sort((a, b) => +a.on - +b.on).map(({ points: [a, b], on }, i) =>
      <g key={i} className={on ? 'active' : ''}>
        <path d={`M${(a.x-x)*scale} ${(a.y-y)*scale}L${(b.x-x)*scale} ${(b.y-y)*scale}`} stroke="currentColor" strokeWidth="4.5" />
        <path d={`M${(a.x-x)*scale} ${(a.y-y)*scale}L${(b.x-x)*scale} ${(b.y-y)*scale}`} stroke="var(--panel)" strokeDasharray="3 2" strokeWidth="1" />
      </g>)}
  </svg>;
}

export function Config({ row }: { row: Summary }) {
  const t = useT();
  const { v, old } = row;
  return <span className="ov-config" data-old={old.includes('ATIS') || undefined}>
    <span className="ov-runways">
      <span><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 17h16M2 5l2 5 12 4q4 0 1-3l-5-2-3-6H7l1 5z"/></svg>ARR</span><b>{v.arr.join('  ') || '—'}{v.atis?.arrInferred && <small title={t('rw.inferred')}> {t('ov.inferred')}</small>}</b>
      <span><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 17h16M1 7l3 6 12-5q4-2 0-3l-5 2-6-4H3l4 6z"/></svg>DEP</span><b>{v.dep.join('  ') || '—'}</b>
      {v.icao==='CYYZ' && <YyzMode compact />}
      {v.unknownRunways.length > 0 && <small>{t('att.DATA')}</small>}
    </span>
    <RunwayMark v={v} fresh={!old.includes('ATIS') && !v.unknownRunways.length} />
  </span>;
}

export function Gaps({ row }: { row: Summary }) {
  const t = useT();
  const { old, missing, pending } = row;
  return <>{[old.length ? t('ov.stale') + ' · ' + old.join(', ') : '',
    pending ? t('loading') : missing.length ? t('ov.missing') + ' · ' + missing.join(', ') : '',
    !row.d.covered ? t('dc.noAadc') : ''].filter(Boolean).join('   /   ')}</>;
}

/** Six actual one-hour bins. Missing samples stay blank and stale feeds never produce a forecast. */
function DemandStrip({row}: { row: Summary }) {
  const {d, v} = row;
  const t = useT();
  const f = useFmt();
  const stamp = Date.parse(d.fetchedAt ?? '');
  if (d.stale || !d.available || !Number.isFinite(stamp) || stamp > Date.now() + 60000) return null;
  const bins = Array.from({length:6}, (_, i) => d.rows.find(b => Date.parse(b.start) === d.hour + i * HOUR));
  const top = Math.max(1, ...bins.map(p => p ? Math.max(p.total, p.cap ?? 0) : 0));
  if (bins.filter(Boolean).length < 2) return null;
  return <span className="ov-spark" role="img" aria-label={t('ov.forecast') + ' · ' + v.icao + ' · ' + bins.map((b,i) =>
    f.timeZ(new Date(d.hour + i * HOUR).toISOString(), v.tz) + ' ' + (b ? b.total + '/' + (b.cap == null ? '—' : capacity(b.cap)) : '—')).join(', ')}>
    {bins.map((bin,i) => {
      const time = f.timeZ(new Date(d.hour + i * HOUR).toISOString(), v.tz);
      const cap = bin?.cap;
      return <span key={i} className={bin?.over ? 'over' : ''} title={time + ' · ' + (bin ? t('ov.forecast') + ' ' + bin.total + ' / ' + (cap == null ? '—' : capacity(cap)) : t('ov.missing'))}>
        {bin ? <><i style={{height: (bin.total / top * 100) + '%'}}/>
          {cap != null && <em style={{bottom: (cap / top * 100) + '%'}}/>}</> : '–'}
      </span>;
    })}
  </span>;
}

function AirportCard({ row }: { row: Summary }) {
  const { v, d, excess, old, missing, pending } = row;
  const t = useT();
  const f = useFmt();
  const rateAt = d.fetchedAt ? f.timeZ(d.fetchedAt, v.tz) : '';
  const bin = d.current;
  const ratio = !bin || bin.cap == null || d.stale ? null : bin.cap ? Math.min(1, bin.total / bin.cap) : Number(bin.total > 0);
  return <button className={'ov-airport' + (row.critical ? ' urgent' : '')} data-hub={v.icao} onClick={() => inspect(v.icao)} aria-haspopup="dialog">
    <span className="ov-code"><b>{v.icao}</b>{row.critical && <span className="ov-critical" role="img" aria-label={t('ov.critical')} title={issueText(row, t)}>!</span>}<CatBadge cat={v.metar?.cat.cat} partial={v.metar?.cat.partial} stale={v.metarStale} />{old.includes('METAR') && <small className="ov-old-wx" title={t('ov.stale')}>METAR {f.age(v.metarAge)}</small>}<Icon.chevron /></span>
    <span className="ov-city">{v.ap?.city ?? v.ap?.name} <TmiBadge icao={v.icao} /><OverviewWind v={v} /></span>
    <Config row={row} />
    {row.includeDemand && <><span className={'ov-demand' + (excess ? ' excess' : '')} data-old={d.stale || undefined} title={t('ov.trafficHint')}>
      <span>{t('ov.hour')}<b>{bin?.total ?? '—'}</b></span>
      <DemandStrip row={row}/>
      <span title={d.manual ? undefined : t('ov.rateHint', { t: rateAt || '—' })}>{d.manual ? t('ov.rate') : t('ov.rateFaa', { t: rateAt })}<b>{d.manual && <small>{t('ov.own')} </small>}{d.rate ?? '—'}</b></span>
    </span>
    <span className="ov-track" aria-hidden="true">{ratio != null && <i style={{ width: 100 * ratio + '%' }} />}</span></>}
    {(old.length > 0 || missing.length > 0 || pending || !d.covered) && <span className="ov-note">
      <Gaps row={row} />
    </span>}
  </button>;
}

export function issueText({ issues, excess, d, v }: Summary, t: T) {
  const labels = issues.map(a => {
    if ((a.code === 'RVR1' || a.code === 'RVR2') && a.detail) {
      const [rwy, ...distance] = a.detail.split(' ');
      return 'RVR ' + rwy + ' · ' + distance.join(' ');
    }
    if (a.code === 'CLSD' && v.closuresNow.some(needsVerification)) return t('att.CLSD') + ' ' + (a.detail ?? '') + ' · ' + t('nt.overdue');
    if (a.code === 'CLSD' && v.closuresNow.some(n => n.schedule && !n.scheduleParsed)) return 'NOTAM · ' + t('ov.verify');
    if (a.code === 'CLSD' && a.detail) return t('att.CLSD') + ' ' + a.detail.replace(/RWY /g, '');
    return [t(`att.${a.code}`), a.detail].filter(Boolean).join(' ');
  });
  if (excess && d.current?.cap != null) labels.push(t('ov.over', { d: d.current.total, c: capacity(d.current.cap) }));
  return labels.join('  ·  ');
}

export function describe(change: Change, t: T, lang: 'en' | 'fr') {
  if (change.kind === 'demand') return t('ov.over', { d: change.demand, c: capacity(change.capacity) });
  if (change.kind === 'taf') {
    const g = change.group;
    return ['TAF', g.kind === 'BASE' ? '' : g.kind + (g.prob ?? ''), g.probTempo && 'TEMPO', g.cat.cat + (g.cat.partial ? '?' : '')].filter(Boolean).join(' ');
  }
  const subject = closureSubject(change.n, lang);
  return t(`ov.${change.kind}`) + ' · ' + (subject || change.n.id) + (change.verify ? ' · ' + t('nt.estVerify') : '');
}

function List({ children, limit, empty }: { children: ReactNode[]; limit: number; empty: string }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const more = children.length - limit;
  if (!children.length) return <p className="ov-empty">{empty}</p>;
  return <>
    {expanded ? children : children.slice(0, limit)}
    {more > 0 && <button className="ov-more" aria-expanded={expanded} onClick={() => setExpanded(x => !x)}>
      {expanded ? t('ov.less') : t('ov.more', { n: more })}<Icon.chevron />
    </button>}
  </>;
}

function timeline(changes: Change[], f: ReturnType<typeof useFmt>, t: T) {
  const groups = new Map<string, Extract<Change, { kind: 'demand' }>[]>();
  for (const c of changes) {
    if (c.kind !== 'demand') continue;
    // Never combine the same clock time across different instants or local zones.
    const key = c.at + f.timeZ(c.at, c.row.v.tz);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }
  return changes.flatMap((c, i) => {
    const time = f.timeZ(c.at, c.row.v.tz);
    if (c.kind === 'demand') {
      const group = groups.get(c.at + time)!;
      if (group[0] !== c) return [];
      return [<div className="ov-item ov-bank" key={c.at + time}>
        <time dateTime={c.at}>{time}</time>
        <div><span>{t('ov.above')}</span><div className="ov-flows">{group.map(g =>
          <button key={g.row.v.icao} title={describe(g, t, f.lang)} onClick={() => inspect(g.row.v.icao)}>
            {g.row.v.icao} <b>{excessLabel(g.demand - g.capacity)}</b>
          </button>)}</div></div>
      </div>];
    }
    return [<button key={i} className="ov-item" onClick={() => 'n' in c ? showNotam(c.n.id) : inspect(c.row.v.icao)}>
      <time dateTime={c.at}>{time}</time><b>{c.row.v.icao}</b>
      <span>{describe(c, t, f.lang)}{'n' in c && c.row.old.includes('NOTAM') && <small> · {t('ov.stale')}</small>}</span><Icon.chevron />
    </button>];
  });
}

// The airport sheet is independent of the current workspace. Looking up another
// airport must leave the underlying map, form, chart selection or email untouched.
export function AirportSheet({views, icao}: {views: AirportView[]; icao: string}) {
  const now = useNow();
  const feeds = useLive(s => s.feeds);
  const prefs = usePersist(s => s.prefs);
  const index = views.findIndex(v => v.icao === icao);
  if (index < 0) return null;
  const row = summarize(views[index], feeds, aarSpecOf(prefs, icao), now);
  return <Detail row={row} now={now} airports={views.map(v => v.icao)} index={index}/>;
}

function Detail({ row, now, airports, index }: { row: Summary; now: number; airports: string[]; index: number }) {
  const { v, d } = row;
  const t = useT();
  const f = useFmt();
  const prefs = usePersist(s => s.prefs);
  const { setCptAirport } = useShift();
  const go = (view: 'ops' | 'wx' | 'demand' | 'map', change?: Change) => {
    const { patchPrefs, setLayerPrefs } = usePersist.getState();
    const { setUi, ui } = useLive.getState();
    if (view === 'demand') setCptAirport('');
    const selected = v.icao;
    setUi({ overviewAirport: null, mobileDetail: view === 'wx',
      focusAirport: view === 'ops' || view === 'wx' ? selected : null,
      ...(change?.kind === 'taf' ? { tafAt: { ...ui.tafAt, [selected]: Date.parse(change.at) }, tafGroup: { ...ui.tafGroup, [selected]: change.group.idx } } : {}),
      ...(view === 'ops' ? { expanded: { ...ui.expanded, ['adm:' + selected]: true } } : {}) });
    if (view === 'map' && v.ap) setLayerPrefs({ view: { lat: v.ap.lat, lon: v.ap.lon, zoom: 9 } });
    patchPrefs({ view, selected, ...(change?.kind === 'taf' ? { wxTab: 'taf' } : {}), ...(view === 'demand' ? { demandSel: selected, demandMode: 'demand' } : {}) });
  };
  const movement = v.movement.filter(n => isActiveAt(n, now));
  const issues = issueText(row, t);
  const changes = upcoming([row], now, 12);
  return <Drawer title={v.icao + ' · ' + (v.ap?.city ?? v.ap?.name ?? '')} onClose={() => inspect(null)}>
    {airports.length > 1 && <div className="ov-step">
      {[-1, 1].map(direction => {
        const to = airports[(index + direction + airports.length) % airports.length];
        return <button key={direction} className="btn" onClick={() => {
          if (prefs.view === 'overview') inspect(to);
          else useLive.getState().setUi({overviewAirport:to});
        }}>
          {direction < 0 && <Icon.back/>}{to}{direction > 0 && <Icon.chevron/>}
        </button>;
      })}
      <span aria-live="polite"><b>{v.icao}</b> · {index+1} / {airports.length}</span>
    </div>}
    <div className="ov-detail" key={v.icao}>
      <AirportFocusButton icao={v.icao} />
      <div className="ov-actions">
        <button className="btn" onClick={() => go('ops')}><NavIcon.ops />{t('adm.btn')}</button>
        <button className="btn" onClick={() => {
          useLive.getState().setUi({ overviewAirport: null, focusAirport: null });
          usePersist.getState().patchPrefs({ view: 'notams', selected: v.icao, notamScope: 'selected' });
        }}>NOTAM</button>
        <button className="btn" onClick={() => go('wx')}><NavIcon.wx />{t('ov.wx')}</button>
        {d.available && <button className="btn" onClick={() => go('demand')}><NavIcon.demand />{t('ov.demand')}</button>}
        {v.ap && <button className="btn" onClick={() => go('map')}><NavIcon.map />{t('ov.map')}</button>}
      </div>
      <div className="ov-meta"><CatBadge cat={v.metar?.cat.cat} partial={v.metar?.cat.partial} stale={v.metarStale} />
        {v.metar && <span>METAR {f.timeZ(v.metar.time, v.tz)}</span>}
        {v.atis && <span>ATIS {v.atis.letter} {v.atis.broadcastTime && f.timeZ(v.atis.broadcastTime, v.tz)}</span>}
      </div>
      <TmiPanel icao={v.icao} />
      <div className="ov-note"><Gaps row={row} /></div>
      <Config row={row} />
      <OverviewWind v={v} />
      {issues && <div className={row.critical ? 'ov-critical' : informationOnly(v.icao) ? 'muted' : 'ov-note'}>{issues}</div>}
      {v.rsc.length > 0 && <div className="ov-rsc"><b>RSC</b>{v.rsc.map((r, i) =>
        <button key={i} onClick={() => showNotam(r.sourceId)}><b>{r.rwy}</b> {r.codes || r.desc}</button>)}</div>}
      {v.metar && <p className="ov-raw">{v.metar.raw}</p>}
      {(v.atis || v.taf) && <details><summary>{t('ov.source')}</summary>
        {[v.atis?.raw, v.taf?.raw].map((r, i) => r && <p key={i} className="ov-raw">{r}</p>)}</details>}
      {movement.length > 0 && <section><h3>{t('ov.notams')}</h3>
        {movement.map(n => <button className="ov-item" key={n.id} onClick={() => showNotam(n.id)}>
          <b>{n.id}</b><span>{n.schedule && !n.scheduleParsed && t('ov.verify') + ' · '}{n.subjects.join(', ') || n.category}</span><Icon.chevron />
        </button>)}
      </section>}
      {changes.length > 0 && <section><h3>{t('ov.next')} · 12 h</h3>
        {changes.map((c, i) => <button className="ov-item" key={i}
          onClick={() => 'n' in c ? showNotam(c.n.id) : go(c.kind === 'taf' ? 'wx' : 'demand', c)}
          disabled={c.kind === 'demand' && !d.available}>
          <b>{f.timeZ(c.at, v.tz)}</b><span>{describe(c, t, f.lang)}</span><Icon.chevron />
        </button>)}
      </section>}
      <section><h3>{t('nav.demand')}</h3>
        <div className="ov-meta">{t('ov.rate')} {d.rate ?? '—'} · {d.manual ? t('ov.own') : d.covered ? 'FAA' : t('dc.noAadc')}
          {d.fetchedAt && <span>AADC {f.timeZ(d.fetchedAt, v.tz)}</span>}
        </div>
        {d.rows.length > 0 && <table><thead><tr><th>{t('ov.hourStart')}</th><th>{t('ov.demand')}</th><th>{t('ov.cap')}</th></tr></thead>
          <tbody>{d.rows.slice(0, 6).map(p => <tr key={p.start} className={p.over && !d.stale ? 'ov-note' : ''}>
            <td>{f.timeZ(p.start, v.tz)}</td><td>{p.total}</td><td>{p.cap == null ? '—' : capacity(p.cap)}</td>
          </tr>)}</tbody>
        </table>}
      </section>
    </div>
  </Drawer>;
}

export function Overview({ views }: { views: AirportView[] }) {
  const t = useT();
  const f = useFmt();
  const now = useNow();
  const feeds = useLive(s => s.feeds);
  const prefs = usePersist(s => s.prefs);
  const { setCptAirport } = useShift();
  const utcHour = (delta: number) => new Date((Math.floor(now / HOUR) + delta) * HOUR).toISOString().slice(11,13)+'00Z';
  const setUi = useLive(s => s.setUi);
  const [all, setAll] = useState(false);
  const [hours, setHours] = useState(6);
  const rows = useMemo(() => views.map(v =>
    summarize(v, feeds, aarSpecOf(prefs, v.icao), now, all || HUBS.includes(v.icao))
  ), [views, feeds, prefs, now, all]);
  const hubs = HUBS.flatMap(id => rows.filter(r => r.v.icao === id));
  const visible = all || !hubs.length ? rows : hubs;
  const active = rows.filter(r => r.issues.length || r.excess);
  const notices = active.filter(r => informationOnly(r.v.icao));
  const issues = active.filter(r => !informationOnly(r.v.icao)).sort((a, b) => +b.critical - +a.critical);
  const critical = issues.filter(r => r.critical);
  const jump = () => {
    const el = document.querySelector<HTMLElement>('[data-overview-now]');
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'start' });
  };
  const changes = upcoming(rows, now, hours);
  const pending = rows.some(r => r.pending);
  const gaps = rows.filter(r => r.old.length || r.missing.length);
  const manage = () => {
    setUi({menuOpen:true});
    requestAnimationFrame(() => {
      const scope = document.querySelector<HTMLElement>('.sidebar .scope-acts button');
      scope?.focus({preventScroll:true});
      scope?.closest('.scope-h')?.scrollIntoView({block:'start'});
    });
  };
  const empty = (key: string) => pending ? t('loading') : gaps.length === rows.length && !rows.some(r => r.v.atis || r.v.metar || r.d.available || r.v.closures.length) ? t('ov.missing') : t(key);
  return <div className="ov">
    <div className="ov-header">
      <div className="ov-heading"><h1>{t('nav.overview')}</h1>
        <button onClick={manage} title={t('ov.manage')}>{t(rows.length === 1 ? 'ov.monitorOne' : 'ov.monitor', { n: rows.length })}<Icon.chevron /></button>
      </div>
      {!!issues.length && <button className={'ov-jump' + (critical.length ? ' high' : '')} onClick={jump} title={t('quick.alert')}>
        <span aria-hidden="true">!</span>{critical.length
          ? t('ov.critical') + ' · ' + critical.slice(0,2).map(r => r.v.icao).join(', ') + (critical.length>2 ? ' +' + (critical.length-2) : '')
          : t('ov.now') + ' · ' + issues.length}
        <Icon.chevron/>
      </button>}
      <WorkTools views={views} />
      {hubs.length > 0 && rows.length > hubs.length &&
        <Seg label={t('side.scope')} value={all ? 'all' : 'hubs'} onChange={x => setAll(x === 'all')}
          options={[{ v: 'hubs', label: t('ov.hubs') }, { v: 'all', label: t('ov.all') }]} />}
    </div>
    {hubs.length>0 && <NationalWatch/>}
    {!rows.length ? <button className="btn" onClick={manage}>{t('ov.noScope')}</button> : <>
      <section className={'ov-grid' + (all || !hubs.length ? ' all' : '')} aria-label={t(all || !hubs.length ? 'ov.all' : 'ov.hubs')}>
        {visible.map(row => <AirportCard key={row.v.icao} row={row} />)}
      </section>
      {!all && hubs.length > 0 &&
        <div className="ov-compare">
          <div className="ov-legend"><span>{utcHour(0)} – {utcHour(6)}</span>
            <span><i/>{t('ov.demand')}</span><span><i/>{t('ov.hourly')}</span>
            <span><i/>{t('ov.overage')}</span>
          </div>
          {!prefs.hiddenSections.includes('demand') && <button type="button" className="btn" data-compare-hubs onClick={() => {
            setCptAirport('');
            usePersist.getState().patchPrefs({view:'demand'});
            setUi({compareOpen:true});
          }}><NavIcon.demand/>{t('ov.compare')}<Icon.chevron/></button>}
        </div>}
      <NationalTmi />
      <div className="ov-panes">
        <section className="ov-pane" data-overview-now tabIndex={-1} aria-label={t('ov.now')}>
          <header><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2 12h5l3-9 4 18 3-9h5" /></svg>
            <h2>{t('ov.now')}</h2><span className="ov-count">{!issues.length && (pending || gaps.filter(r => r.missing.length || r.old.length).length === rows.length) ? '—' : issues.length}</span>
          </header>
          <List limit={Math.max(5, critical.length)} empty={empty('ov.empty')}>
            {issues.map(r => <button className="ov-item" key={r.v.icao} data-critical={r.critical || undefined} onClick={() => inspect(r.v.icao)}>
              <span className={'ov-severity' + (r.critical ? ' high' : '')} aria-label={t(r.critical ? 'ov.critical' : 'ov.watch')} role="img">{r.critical ? '!' : '•'}</span>
              <b>{r.v.icao}</b><span>{issueText(r, t)}{r.old.length > 0 && <small> · {t('ov.stale')} {r.old.join(', ')}</small>}</span><Icon.chevron />
            </button>)}
          </List>
          <footer className="ov-foot">
            {!pending && gaps.length > 0 && <details><summary><Icon.info />{t('ov.gaps')} ({gaps.length})</summary>
              {gaps.map(r => <button className="ov-item" key={r.v.icao} onClick={() => inspect(r.v.icao)}>
                <b>{r.v.icao}</b><span><Gaps row={r} /></span><Icon.chevron />
              </button>)}
            </details>}
          </footer>
        </section>
        <section className="ov-pane" data-overview-next>
          <header><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" /><path d="M12 6v6l4 2" /></svg>
            <h2>{t('ov.next')}</h2>
            <Seg small value={hours} label={t('ov.hours')} options={[3, 6, 12].map(v => ({ v, label: v + ' h' }))} onChange={setHours} />
          </header>
          <List limit={5} empty={empty('ov.noNext')}>
            {timeline(changes, f, t)}
          </List>
        </section>
      </div>
      {!!notices.length && <details className="ov-pane ov-notices" data-overview-info>
        <summary>{t('ov.info')} · {notices.map(r => r.v.icao).join(' · ')}</summary>
        {notices.map(r => <button className="ov-item" key={r.v.icao} onClick={() => inspect(r.v.icao)}>
          <b>{r.v.icao}</b><span>{issueText(r, t)}{r.old.length > 0 && <small> · {t('ov.stale')} {r.old.join(', ')}</small>}</span><Icon.chevron />
        </button>)}
      </details>}
      <div className="muted small">{t(all ? 'ov.scopeHint' : 'ov.hubScope')}</div>
    </>}
  </div>;
}
