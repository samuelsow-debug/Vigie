// Full-viewport single-airport workspace. The usual page, scope and drafts stay in place.
import { informationOnly } from '../airportPriority';
import { useId, useState, type ReactNode } from 'react';
import { DemandChart, statusSeries } from './DemandChart';
import { isActiveAt } from '../../shared/notam';
import { refreshAll, refreshDemand } from '../api';
import { feet, tafNext, visShort, windShort } from '../decode';
import { useNow, type AirportView } from '../derive';
import { useT } from '../i18n';
import { HOUR, summarize, upcoming, type Summary } from '../overview';
import { aarSpecOf, HUBS, useLive, usePersist } from '../store';
import { CatBadge, Icon, ModalLayer, NavIcon, useFmt } from '../ui';
import { IlsLine } from '../views/IlsPanel';
import { Config, describe, Gaps, issueText } from '../views/Overview';
import { roseEnd, weatherWind } from '../weatherWind';
import { useAeroViewReports } from './FieldData';
import { FieldPanel } from './FieldPanel';
import { Clock, FeedBanner } from './TopBar';
import { TmiPanel } from './Tmi';
import './airportFocus.css';

const sections = ['summary', 'ops', 'wx', 'demand', 'notams', 'map'] as const;
type Tab = typeof sections[number];
type InitialGroup = { at: number; idx: number };
type Go = (tab: Tab, group?: InitialGroup) => void;
const showNotice = (id: string) => useLive.getState().setUi({ drawer: { kind: 'notam', id } });

function Section({ tab, go, label, source, children }: {
  tab: Exclude<Tab, 'summary'>; go: Go; label: string; source?: ReactNode; children: ReactNode;
}) {
  const Glyph = NavIcon[tab];
  return <section className={'solo-card solo-' + tab}>
    <h3><button type="button" onClick={() => go(tab)}>
      <Glyph/><span>{label}</span>{source && <small>{source}</small>}<Icon.chevron/>
    </button></h3>
    {children}
  </section>;
}

// Identical hour boundaries and complete 15-minute samples to the national overview.
// Gaps retain their time slot. Never substitute AAR now for an hourly capacity.
function Hourly({ row, now }: { row: Summary; now: number }) {
  const { d, v } = row;
  const t = useT(), f = useFmt();
  const style = usePersist(s => s.prefs.demandStyle);
  const [pickedAt, pick] = useState<string | null>(null);
  const end = d.hour + 6 * HOUR;
  const list = d.rows.filter(p => Date.parse(p.start) < end);
  const index = list.findIndex(p => p.start === pickedAt);
  const own = d.manual || list.some(p => p.cap !== p.faaCap);
  const zone = f.zone(new Date(d.hour).toISOString(), v.tz);
  return <>
    <div className="solo-facts">
      <div><span>{t('ov.hour')}</span><b>{d.current?.total ?? '—'}</b></div>
      <div><span>{t('ov.hourly')}</span><b>{d.current?.cap == null ? '—' : +d.current.cap.toFixed(1)}</b></div>
      <div><span>{t('ov.rate')}{d.manual ? ' · ' + t('ov.own') : ''}</span><b>{d.rate ?? '—'}</b></div>
    </div>
    {d.stale ? <p className="src-warn">{t('ov.stale')} · AADC</p>
      : !d.available || !list.length ? <p className="muted">{!d.covered ? t('dc.noAadc') : row.pending ? t('loading') : 'AADC · ' + t('ov.missing')}</p>
      : <div className="solo-hourly" role="group" aria-label={t('ov.forecast')}>
        <DemandChart compact style={style} title={[t('airport.arrivals'), '6 h', zone].join(' · ')}
          list={list} series={statusSeries(style, t)} frame={[d.hour, end]} now={now} tz={v.tz} own={own}
          picked={index < 0 ? null : index} onPick={i => pick(i == null ? null : list[i].start)} />
      </div>}
  </>;
}

function WeatherSnapshot({ row, now }: { row: Summary; now: number }) {
  const {v, old} = row;
  const m = v.metar;
  const f = useFmt(), t = useT();
  const { magnetic, visMetres } = usePersist(s => s.prefs);
  const reports = useAeroViewReports();
  const { atEnd } = weatherWind(v.ap, reports?.[v.icao] ?? null, Date.now(), m);
  const end = roseEnd(null, old.includes('ATIS') ? [] : v.arr, old.includes('ATIS') ? [] : v.inUse, v.worstXw?.runway, v.ap, atEnd);
  const wind = atEnd(end ?? '');
  const next = old.includes('TAF') ? null : tafNext(v.taf, now);
  const time = (s: string) => f.timeZ(s, v.tz);
  return <>
    <div className="solo-facts">
      <div><span>{t('wx.wind')}</span><b>{windShort(wind.wind, v.ap, magnetic, f.lang)}</b></div>
      <div><span>{t('wx.vis')}</span><b>{visShort(m, f.lang, visMetres)}</b></div>
      <div><span>{t('wx.ceiling')}</span><b>{m?.ceilingFt != null ? feet(m.ceilingFt, f.lang) :
        !m || m.cat.partial || m.clouds.some(l => ['BKN','OVC','VV'].includes(l.cover)) ? '—' : t('wx.none')}</b></div>
    </div>
    <div className="solo-source">{wind.wind && [wind.source === 'METAR' && m?.type === 'SPECI' ? m.type : wind.source, wind.station, wind.at && time(wind.at)].filter(Boolean).join(' · ')}
      {m?.wx.length ? <b>{m.wx.join(' ')}</b> : null}
    </div>
    <div className="solo-forecast">
      <span className="eyebrow">TAF · {t('ov.horizon')}</span>
      <div>{next?.seq.length ? next.seq.map(s => <span key={s.at}>
        {time(s.at)} <CatBadge small cat={s.cat}/></span>) : <span>{v.tafExpired ? t('wx.tafExpired') : '—'}</span>}</div>
      {next?.temp && <div>{next.temp.label} {time(next.temp.from)}–{time(next.temp.to)} <CatBadge small cat={next.temp.cat}/></div>}
      {next?.endsBefore && <small>TAF → {time(next.endsBefore)}</small>}
    </div>
  </>;
}

function Snapshot({ v, go }: { v: AirportView; go: Go }) {
  const t = useT(), f = useFmt();
  const now = useNow(15_000);
  const prefs = usePersist(s => s.prefs);
  const feeds = useLive(s => s.feeds);
  const entry = feeds.demand.data?.airports?.[v.icao];
  const sameAirport = entry?.data?.icao === v.icao;
  const scoped = !entry?.ok || sameAirport ? feeds : { ...feeds, demand: { ...feeds.demand, data: null, error: t('ov.missing') } };
  const row = summarize(v, scoped, aarSpecOf(prefs, v.icao), now);
  const { d, old, missing } = row;
  const time = (s?: string | null) => s ? f.timeZ(s, v.tz) : '—';
  const issues = issueText(row, t);
  const movement = v.movement.filter(n => isActiveAt(n, now));
  const changes = upcoming([row], now, 12);
  const [all, show] = useState(false);
  const [expanded, expand] = useState(false);
  const missingNt = old.includes('NOTAM') || missing.includes('NOTAM');
  const source = (label: string, at?: string | null) => <span className={old.includes(label) ? 'src-warn' : ''}>{label === 'METAR' && v.metar?.type === 'SPECI' ? 'SPECI' : label} {time(at)}</span>;
  return <div className="solo-summary" data-airport-summary>
    {(old.length > 0 || missing.length > 0 || !d.covered) && <div className="solo-note" role="status"><Gaps row={row}/></div>}
    {issues && <div className={'solo-note' + (row.critical ? ' critical' : '')}><b>{t(informationOnly(v.icao) ? 'ov.info' : 'ov.now')}</b> · {issues}</div>}
    <div className="solo-grid">
      <Section label={t('ov.ops')} tab="ops" go={go} source={v.atis ? <span className={old.includes('ATIS') ? 'src-warn' : ''}>ATIS {v.atis.letter} {time(v.atis.broadcastTime)}</span> : t('rw.noAtis')}>
        <Config row={row}/>
        <IlsLine v={v}/>
        {v.rsc.length > 0 && <div className="solo-rsc">RSC {v.rsc.map((r,i) => <button key={i} onClick={() => showNotice(r.sourceId)}>{r.rwy} {r.codes || r.desc}</button>)}</div>}
        <FieldPanel icao={v.icao} v={v} runwayCard/>
      </Section>
      <Section label={t('ov.wx')} tab="wx" go={go} source={source('METAR', v.metar?.time)}>
        <WeatherSnapshot row={row} now={now}/>
      </Section>
      <Section label={t('nav.demand')} tab="demand" go={go} source={source('AADC', sameAirport && d.available ? entry.data.updated ?? d.fetchedAt : d.fetchedAt)}>
        <Hourly row={row} now={now}/>
      </Section>
    </div>
    <div className="solo-tmi">
      {sameAirport && d.available && !d.stale && entry.data.control && <span className="tag">AADC · {entry.data.control}</span>}
      <TmiPanel icao={v.icao} control={sameAirport && !d.stale && d.available ? entry.data.control : null}/>
    </div>
    <div className="solo-events">
      <Section label={t('ov.notams')} tab="notams" go={go} source={missingNt && !movement.length ? '—' : String(movement.length)}>
        {!movement.length && <p>{missingNt ? (row.pending ? t('loading') : t('ov.missing')) : t('airport.noMovement')}</p>}
        {movement.slice(0, all ? undefined : 4).map(n => <button type="button" className="solo-line" key={n.id} onClick={() => showNotice(n.id)}>
          <b>{n.id}</b><span>{n.schedule && !n.scheduleParsed && t('ov.verify') + ' · '}{(f.lang === 'fr' && n.textFr) || n.text || n.subjects.join(', ')}</span><Icon.chevron/>
        </button>)}
        {movement.length > 4 && <button className="solo-more" aria-expanded={all} onClick={() => show(!all)}>{all ? t('ov.less') : t('ov.more',{n:movement.length-4})}</button>}
      </Section>
      <section className="solo-card">
        <h3><NavIcon.notams/>{t('ov.next')}<small>12 h</small></h3>
        {!changes.length && <p>{row.pending ? t('loading') : t('airport.noChange')}</p>}
        {changes.slice(0, expanded ? undefined : 4).map((c,i) => <button type="button" className="solo-line" key={i}
          onClick={() => 'n' in c ? showNotice(c.n.id) : c.kind === 'taf' ? go('wx', {at: Date.parse(c.at), idx: c.group.idx}) : go('demand')}>
          <b>{time(c.at)}</b><span>{describe(c, t, f.lang)}</span><Icon.chevron/>
        </button>)}
        {changes.length > 4 && <button className="solo-more" aria-expanded={expanded} onClick={() => expand(!expanded)}>{expanded ? t('ov.less') : t('ov.more',{n:changes.length-4})}</button>}
      </section>
    </div>
    <div className="solo-tail">
      <details><summary>{t('ov.source')} · ATIS / METAR / TAF</summary>
        {[v.atis?.raw, v.metar?.raw, v.taf?.raw].map((raw,i) => raw && <p key={i} className="mono">{raw}</p>)}
        {!v.atis && !v.metar && !v.taf && <p>{t('ov.missing')}</p>}
      </details>
      {HUBS.includes(v.icao) && <div>
        <a className="btn btn-sm" href={'https://www.liveatc.net/search/?icao=' + v.icao} rel="noopener noreferrer" target="_blank"><NavIcon.liveatc/>LiveATC<Icon.ext/></a>
        <a className="btn btn-sm" href={'https://www.flightaware.com/live/airport/' + v.icao} rel="noopener noreferrer" target="_blank"><NavIcon.flightaware/>FlightAware<Icon.ext/></a>
      </div>}
    </div>
  </div>;
}

export function AirportFocus({ v, views, children }: {
  v: AirportView; views: AirportView[]; children: (tab: Tab, go: Go, group?: InitialGroup) => ReactNode;
}) {
  const id = useId();
  const t = useT();
  const [{page, group}, navigate] = useState<{page:Tab; group?:InitialGroup}>({page:'summary'});
  const go: Go = (page, group) => navigate({page, group});
  const tab = page === 'map' && !v.ap ? 'summary' : page;
  const setUi = useLive(s => s.setUi);
  const demo = usePersist(s => s.prefs.demo);
  const changes = usePersist(s => s.alerts.length);
  const busy = useLive(s => s.feeds.wx.loading || s.feeds.atis.loading || s.feeds.notam.loading || s.feeds.demand.loading);
  const close = () => setUi({airportFocus: null});
  const labels = {summary:t('airport.summary'), ops:t('ov.ops'), wx:t('ov.wx'), demand:t('nav.demand'), notams:'NOTAM', map:t('ov.map')};
  return <ModalLayer labelledBy={id} onClose={close}>
    <div className="airport-focus" data-airport-focus={v.icao}>
      <header className="solo-top">
        <h2 id={id} aria-label={v.icao + ' · ' + t('airport.scope')}>
          <select data-airport-select value={v.icao} aria-label={t('airport.scope')} onChange={e => {
            go(tab === 'map' && !views.find(x => x.icao === e.target.value)?.ap ? 'summary' : tab);
            setUi({airportFocus:e.target.value});
          }}>
            {views.map(x => <option key={x.icao} value={x.icao}>{x.icao} · {x.ap?.city ?? x.ap?.name}</option>)}
          </select>
          <CatBadge cat={v.metar?.cat.cat} partial={v.metar?.cat.partial} stale={v.metarStale} />
          <span>{v.ap?.name}</span>
        </h2>
        {changes > 0 && <button className="solo-other" title={t('airport.changes',{n:changes})} aria-label={t('airport.changes',{n:changes})}
          onClick={() => setUi({modal:'alerts'})}><Icon.bell/>{changes}</button>}
        <Clock/>
        <button className={`icon-btn${busy ? ' spin' : ''}`} disabled={busy} aria-label={t('refresh')} title={t('refresh')}
          onClick={() => { void refreshAll(true); void refreshDemand(true); }}><Icon.refresh/></button>
        <button type="button" data-airport-exit data-initial-focus className="btn solo-exit" aria-label={t('airport.close')} title={t('airport.close')} onClick={close}>
          <Icon.collapse/><span>{t('airport.return')}</span>
        </button>
      </header>
      <nav className="solo-nav" aria-label={t('side.sections')}>
        {sections.filter(k => k !== 'map' || v.ap).map(k => {
          const Glyph = k === 'summary' ? NavIcon.shift : NavIcon[k];
          return <button key={k} data-airport-tab={k} aria-current={tab === k ? 'page' : undefined} onClick={() => go(k)}>
            <Glyph/><span>{labels[k]}</span>
          </button>;
        })}
      </nav>
      {demo && <div className="demo-banner" role="alert">{t('demo.banner')}</div>}
      <FeedBanner/>
      <div className={'solo-content view-' + tab} key={v.icao + tab}>
        {tab === 'summary' ? <Snapshot v={v} go={go}/> : children(tab, go, group)}
      </div>
    </div>
  </ModalLayer>;
}
