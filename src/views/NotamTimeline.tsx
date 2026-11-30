// Horizontally scrollable NOTAM timeline. The chart is memoised and only re-renders when data, window or
// filters change (never during a scroll gesture); the "now" line updates on its own timer.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isActiveAt } from '../../shared/notam';
import { addDays, dayKey, shortTime, startOfDay, tzAbbrev, type TimeMode } from '../../shared/tz';
import type { Notam, NotamCategory, NotamInterval } from '../../shared/types';
import { airportTz, getAirport } from '../airports';
import type { AirportView } from '../derive';
import type { NotamFeed } from '../api';
import { translate, useT } from '../i18n';
import { activeAirports, NOTAM_CATS, useLive, usePersist, type Lang, type NotamWindow } from '../store';
import { CatBadge, Drawer, Icon, Kv, Panel, Seg, SourceTag, useFmt } from '../ui';
import type { FlightCat } from '../../shared/types';

const LABEL_W = 196;
const ROW_H = 30;
const GROUP_H = 48;
const PX_PER_H: Record<NotamWindow, number> = { tt: 30, '6h': 140, '24h': 52, '48h': 30, '72h': 22, '7d': 9 };
const TICK_H: Record<NotamWindow, number> = { tt: 3, '6h': 1, '24h': 3, '48h': 3, '72h': 6, '7d': 12 };
const CAT_ORDER: NotamCategory[] = ['RWY_CLOSURE', 'RWY', 'TWY', 'APRON', 'NAV', 'LIGHTING', 'AD', 'PROC', 'RSC', 'OBST', 'AIRSPACE', 'OTHER'];

export function windowBounds(w: NotamWindow, now: number, mode: TimeMode, tz: string): [Date, Date] {
  const hour = 3600_000;
  if (w === 'tt') { const s = startOfDay(now, mode, tz); return [s, addDays(s, 2, mode, tz)]; }
  if (w === '7d') { const s = startOfDay(now, mode, tz); return [s, addDays(s, 7, mode, tz)]; }
  const n = { '6h': 6, '24h': 24, '48h': 48, '72h': 72 }[w];
  const s = Math.floor(now / hour) * hour - (w === '6h' ? 1 : 2) * hour;
  return [new Date(s), new Date(s + (n + (w === '6h' ? 1 : 2)) * hour)];
}

interface Band { n: Notam; iv: NotamInterval; x0: number; x1: number; clipL: boolean; clipR: boolean; tz: string; }
interface Row { key: string; label: string; near?: boolean; cat: NotamCategory; bands: Band[]; }
interface Group { key: string; title: string; city: string; tz: string; rows: Row[]; count: number; activeNow: number; closedNow: string[]; nextClosure: { rwy: string; at: string } | null; }

function relDay(k: string, todayK: string, lang: Lang, t: (k: string) => string): string | null {
  const d = (Date.parse(k) - Date.parse(todayK)) / 86400_000;
  if (d === 0) return t('nt.today');
  if (d === 1) return t('nt.tomorrow');
  if (d === -1) return t('nt.yesterday');
  return null;
}

const shortSubject = (n: Notam) => {
  const s = n.subjects[0];
  if (s) return s;
  return n.text.split(/[.\n]/)[0].slice(0, 28);
};

function buildGroups(notams: Notam[], airports: string[], t0: number, t1: number, x: (ms: number) => number, mode: TimeMode, homeTz: string, catLabel: (c: NotamCategory) => string): Group[] {
  const groups: Group[] = [];
  const mkBands = (n: Notam, tz: string): Band[] =>
    n.intervals
      .filter(iv => Date.parse(iv.start) < t1 && (iv.end == null || Date.parse(iv.end) > t0))
      .map(iv => {
        const s = Date.parse(iv.start), e = iv.end ? Date.parse(iv.end) : t1;
        return { n, iv, x0: x(Math.max(s, t0)), x1: x(Math.min(e, t1)), clipL: s < t0, clipR: e > t1 || iv.end == null, tz };
      });
  const pack = (items: Band[], cat: NotamCategory, keyBase: string, label: string, near = false): Row[] => {
    const lanes: Band[][] = [];
    for (const b of items.sort((a, c) => a.x0 - c.x0)) {
      const lane = lanes.find(l => l[l.length - 1].x1 + 90 < b.x0);
      if (lane) lane.push(b); else lanes.push([b]);
    }
    return lanes.map((l, i) => ({ key: `${keyBase}:${i}`, label: i === 0 ? label : '', near, cat, bands: l }));
  };
  const now = Date.now();
  for (const ap of airports) {
    const tz = mode === 'utc' ? 'UTC' : airportTz(ap);
    const mine = notams.filter(n => n.relation !== 'FIR' && n.queriedFor === ap);
    if (!mine.length) continue;
    const rows: Row[] = [];
    // Notices for nearby aerodromes (CFPS returns them with an airport query) are kept apart and always
    // labelled with their own location, so they can never be read as this airport's runways.
    const own = mine.filter(n => n.relation === 'AD');
    const nearby = mine.filter(n => n.relation === 'AREA');
    for (const cat of CAT_ORDER) {
      const ofCat = own.filter(n => n.category === cat);
      if (!ofCat.length) continue;
      if (cat === 'RWY_CLOSURE' || cat === 'RWY') {
        const bySubj = new Map<string, Notam[]>();
        for (const n of ofCat) { const k = n.subjects.find(s => s.startsWith('RWY')) ?? shortSubject(n); bySubj.set(k, [...(bySubj.get(k) ?? []), n]); }
        for (const [k, list] of bySubj) rows.push(...pack(list.flatMap(n => mkBands(n, tz)), cat, `${ap}:${cat}:${k}`, k));
      } else {
        rows.push(...pack(ofCat.flatMap(n => mkBands(n, tz)), cat, `${ap}:${cat}`, catLabel(cat)));
      }
    }
    const byLoc = new Map<string, Notam[]>();
    for (const n of nearby) { const loc = n.locations.join(' ') || 'AREA'; byLoc.set(loc, [...(byLoc.get(loc) ?? []), n]); }
    for (const [loc, list] of byLoc) {
      for (const cat of CAT_ORDER) {
        const ofCat = list.filter(n => n.category === cat);
        if (ofCat.length) rows.push(...pack(ofCat.flatMap(n => mkBands(n, tz)), cat, `${ap}:near:${loc}:${cat}`, `${loc} · ${catLabel(cat)}`, true));
      }
    }
    const closedNow = [...new Set(own.filter(n => n.category === 'RWY_CLOSURE' && isActiveAt(n, now)).flatMap(n => n.subjects.filter(x => x.startsWith('RWY')).map(x => x.slice(4))))];
    let nextClosure: Group['nextClosure'] = null;
    for (const n of own.filter(x => x.category === 'RWY_CLOSURE')) for (const iv of n.intervals) {
      const st = Date.parse(iv.start);
      if (st > now && st < t1 && (!nextClosure || iv.start < nextClosure.at)) nextClosure = { rwy: n.subjects.find(x => x.startsWith('RWY'))?.slice(4) ?? '', at: iv.start };
    }
    groups.push({ key: ap, title: ap, city: getAirport(ap)?.city ?? getAirport(ap)?.name ?? '', tz: mode === 'utc' ? 'UTC' : airportTz(ap), rows: rows.filter(r => r.bands.length), count: mine.length, activeNow: mine.filter(n => isActiveAt(n, now)).length, closedNow, nextClosure });
  }
  const fir = notams.filter(n => n.relation === 'FIR');
  if (fir.length) {
    const tz = mode === 'utc' ? 'UTC' : homeTz;
    const byFir = new Map<string, Notam[]>();
    for (const n of fir) { const k = n.fir ?? 'FIR'; byFir.set(k, [...(byFir.get(k) ?? []), n]); }
    const rows: Row[] = [];
    for (const [k, list] of byFir) rows.push(...pack(list.flatMap(n => mkBands(n, tz)), 'AIRSPACE', `FIR:${k}`, k));
    groups.push({ key: 'FIR', title: 'FIR', city: '', tz, rows: rows.filter(r => r.bands.length), count: fir.length, activeNow: fir.filter(n => isActiveAt(n, now)).length, closedNow: [], nextClosure: null });
  }
  return groups.filter(g => g.rows.length);
}

const Chart = memo(function Chart({ groups, t0, t1, pxh, tickH, mode, axisTz, lang, onOpen, collapsed, onToggle, cats }: {
  groups: Group[]; t0: number; t1: number; pxh: number; tickH: number; mode: TimeMode; axisTz: string; lang: Lang; onOpen: (id: string) => void;
  collapsed: string[]; onToggle: (key: string) => void; cats: Record<string, FlightCat | null>;
}) {
  const t = useT();
  const x = (ms: number) => ((ms - t0) / 3600_000) * pxh;
  const W = x(t1);
  const locale = lang === 'fr' ? 'fr-CA' : 'en-CA';
  // day segments in axis zone
  const days: Array<{ s: number; e: number; k: string }> = [];
  for (let d = startOfDay(t0, mode, axisTz); d.getTime() < t1; d = addDays(d, 1, mode, axisTz)) {
    const e = addDays(d, 1, mode, axisTz).getTime();
    days.push({ s: Math.max(d.getTime(), t0), e: Math.min(e, t1), k: dayKey(d.getTime() + 3600_000, mode, axisTz) });
  }
  const todayK = dayKey(Date.now(), mode, axisTz);
  const ticks: number[] = [];
  for (let h = Math.ceil(t0 / 3600_000) * 3600_000; h < t1; h += 3600_000) {
    const hh = mode === 'utc' ? new Date(h).getUTCHours() : Number(shortTime(h, 'local', axisTz).slice(0, 2));
    if (hh % tickH === 0) ticks.push(h);
  }
  const midnights = days.slice(1).map(d => d.s);
  return (
    <div className="tl" style={{ width: LABEL_W + W }}>
      <div className="tl-axis" style={{ width: LABEL_W + W }}>
        <div className="tl-corner"><span>{mode === 'utc' ? 'UTC' : tzAbbrev(t0, axisTz, locale)}</span></div>
        <div className="tl-days" style={{ left: LABEL_W, width: W }}>
          {days.map(d => {
            const rel = relDay(d.k, todayK, lang, t);
            const dateTxt = new Intl.DateTimeFormat(locale, { timeZone: mode === 'utc' ? 'UTC' : axisTz, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(d.s + 3600_000));
            return <div key={d.k} className={`tl-day${rel === t('nt.today') ? ' today' : ''}`} style={{ left: x(d.s), width: x(d.e) - x(d.s) }}><span>{rel ? <b>{rel}</b> : null}{rel ? ' · ' : ''}{dateTxt}</span></div>;
          })}
        </div>
        <div className="tl-hours" style={{ left: LABEL_W, width: W }}>
          {ticks.map(h => <span key={h} style={{ left: x(h) }}>{mode === 'utc' ? `${String(new Date(h).getUTCHours()).padStart(2, '0')}Z` : shortTime(h, 'local', axisTz).slice(0, 2)}</span>)}
        </div>
      </div>
      <div className="tl-body">
        <div className="tl-grid" style={{ left: LABEL_W, width: W }} aria-hidden>
          {ticks.map(h => <i key={h} className="g" style={{ left: x(h) }} />)}
          {midnights.map(m => <i key={m} className="mid" style={{ left: x(m) }} />)}
        </div>
        {groups.map(g => {
          const isCollapsed = collapsed.includes(g.key);
          const cat = cats[g.key] ?? null;
          return (
          <div className={`tl-group${isCollapsed ? ' collapsed' : ''}`} key={g.key} data-g={g.key}>
            <div className={`tl-ghead${cat ? ` gc-${cat}` : ''}`} style={{ height: GROUP_H, width: LABEL_W + W }}>
              <button className="tl-glabel" onClick={() => onToggle(g.key)} aria-expanded={!isCollapsed} title={t(isCollapsed ? 'nt.expand' : 'nt.collapse')}>
                <span className="g-chev" aria-hidden><Icon.chevron /></span>
                <span className="g-id">
                  <span className="g-line"><b className="g-code">{g.title}</b>{g.key !== 'FIR' && <CatBadge cat={cat} small />}</span>
                  <span className="g-city">{g.key === 'FIR' ? t('nt.rel.FIR') : g.city}{mode === 'local' && g.tz !== axisTz ? ` · ${tzAbbrev(t0, g.tz, locale)}` : ''}</span>
                </span>
              </button>
              <div className="tl-gtrack" style={{ width: W }}>
                <span className="g-sum">
                  <span>{t('nt.gCount', { n: g.count })}</span>
                  <span className="muted">· {t('nt.gActive', { n: g.activeNow })}</span>
                  {g.closedNow.length > 0 && <span className="g-closed">{t('nt.gClosed', { r: g.closedNow.join(', ') })}</span>}
                  {g.nextClosure && <span className="g-next">{t('nt.gNext', { r: g.nextClosure.rwy, t: shortTimeDay(g.nextClosure.at, mode, g.tz, dayKey(Date.now(), mode, g.tz)) })}</span>}
                  {isCollapsed && <span className="muted">· {t('nt.rowsCollapsed', { n: g.rows.length })}</span>}
                </span>
                {isCollapsed && (
                  <span className="g-strip" aria-hidden>
                    {g.rows.flatMap(r => r.bands.map((b, i) => <i key={r.key + i} className={`cat-${b.n.category}`} style={{ left: b.x0, width: Math.max(3, b.x1 - b.x0) }} />))}
                  </span>
                )}
              </div>
            </div>
            {!isCollapsed && g.rows.map(r => (
              <div className={`tl-row cat-${r.cat}`} key={r.key} style={{ height: ROW_H }}>
                <div className={`tl-label${r.near ? ' near' : ''}`} title={r.label}>{r.label && <><i className="rdot" aria-hidden /><span className="rl">{r.label}</span></>}</div>
                <div className="tl-track" style={{ width: W }}>
                  {r.bands.map((b, i) => {
                    const w = Math.max(3, b.x1 - b.x0);
                    const narrow = w < 96;
                    const refDay = dayKey(Date.parse(b.iv.start), mode, b.tz);
                    const sLbl = b.clipL ? `${t('nt.since')} ${shortTimeDay(b.iv.start, mode, b.tz, null)}` : shortTime(b.iv.start, mode, b.tz);
                    const eLbl = b.iv.end == null ? 'PERM' : shortTimeDay(b.iv.end, mode, b.tz, refDay);
                    return (
                      <button key={b.n.id + i} className={`band cat-${b.n.category}${b.n.scheduleParsed ? '' : ' unparsed'}${b.n.endEst ? ' est' : ''}${b.clipR ? ' clipr' : ''}${narrow ? ' narrow' : ''}`}
                        style={{ left: b.x0, width: w }} onClick={() => onOpen(b.n.id)}
                        title={`${b.n.id} · ${shortSubject(b.n)}\n${sLbl} → ${eLbl}${b.n.endEst ? ' EST' : ''}\n${b.n.text.slice(0, 160)}`}>
                        <span className="bl s">{sLbl}</span>
                        {!narrow && w > 200 && <span className="bl m">{b.n.relation === 'AREA' ? `${b.n.locations.join(' ')} ${shortSubject(b.n)}` : b.n.category === 'RWY_CLOSURE' || b.n.category === 'RWY' ? b.n.text.replace(/^RWY\s+\S+\s*/, '').slice(0, 30) : shortSubject(b.n)}</span>}
                        <span className="bl e">{eLbl}{b.n.endEst ? ' EST' : ''}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
          );
        })}
      </div>
    </div>
  );
});

function shortTimeDay(iso: string, mode: TimeMode, tz: string, refDay: string | null) {
  const k = dayKey(iso, mode, tz);
  const tm = shortTime(iso, mode, tz);
  if (refDay && k === refDay) return tm;
  return `${k.slice(8, 10)}/${tm}`;
}

function NowLine({ t0, t1, pxh }: { t0: number; t1: number; pxh: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(id); }, []);
  if (now < t0 || now > t1) return null;
  return <i className="tl-now" style={{ left: LABEL_W + ((now - t0) / 3600_000) * pxh }} aria-hidden />;
}

export function NotamDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const f = useFmt();
  const feed = useLive(s => s.feeds.notam.data) as NotamFeed | null;
  const n = feed?.notams.find(x => x.id === id);
  const [fr, setFr] = useState(usePersist.getState().prefs.lang === 'fr');
  if (!n) return <Drawer title={id} onClose={onClose}><p className="muted">{t('noData')}</p></Drawer>;
  const tz = airportTz(n.queriedFor);
  const fetched = feed?.perSite[n.queriedFor]?.fetchedAt;
  return (
    <Drawer title={<><span className="mono">{n.id}</span> · {n.locations.join(' ')}</>} onClose={onClose} wide>
      <div className="kvs">
        <Kv k={t('nt.validity')}>{f.timeDay(n.start, tz, null)} {f.zone(n.start, tz)} → {n.perm ? 'PERM' : n.end ? `${f.timeDay(n.end, tz, n.start)}${n.endEst ? ' EST' : ''}` : '—'}{n.end && <span className="muted"> ({f.date(n.end, tz)})</span>}</Kv>
        {n.schedule && <Kv k={t('nt.schedule')}><span className="mono">{n.schedule}</span>{!n.scheduleParsed && <span className="tag tag-warn">{t('nt.schedUnparsed')}</span>}</Kv>}
        <Kv k={t('nt.periods')}>
          <span className="periods">{n.intervals.slice(0, 14).map((iv, i) => <span key={i} className="mono">{f.timeDay(iv.start, tz, null)}–{iv.end ? f.timeDay(iv.end, tz, iv.start) : '…'}</span>)}{n.intervals.length > 14 && <span>+{n.intervals.length - 14}</span>}</span>
        </Kv>
        <Kv k="Q">{n.fir}/{n.qcode} · {n.scope} · {t(`nt.cat.${n.category}`)} · {t(`nt.rel.${n.relation}`)}</Kv>
        {n.kind === 'R' && n.ref && <Kv k="NOTAMR">{t('nt.replaces', { id: n.ref })}</Kv>}
        <Kv k={t('source')}><SourceTag s={n.source} /> {fetched ? `${t('retrieved')} ${f.timeDay(fetched, tz, null)}` : ''} {n.issued ? `· ${t('nt.issued')} ${f.timeDay(n.issued, tz, null)}` : ''}</Kv>
      </div>
      {n.category === 'RWY_CLOSURE' && n.end && <p className="note">{t('nt.ends')}: {t('nt.notConfirmed')}.</p>}
      <div className="raw-h">
        <h4>{t('nt.original')}</h4>
        {n.textFr && <Seg label="Language" small value={fr ? 'fr' : 'en'} onChange={v => setFr(v === 'fr')} options={[{ v: 'en', label: t('nt.english') }, { v: 'fr', label: t('nt.french') }]} />}
      </div>
      <pre className="raw">{fr && n.textFr ? `${n.raw.split(/\n\s*FR:/)[0]}\n\nFR:\n${n.textFr}` : n.raw}</pre>
      {n.errors.length > 0 && <p className="small muted">{t('diagnostics')}: {n.errors.join('; ')}</p>}
    </Drawer>
  );
}

export function NotamPanel({ views }: { views: AirportView[] }) {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const patch = usePersist(s => s.patchPrefs);
  const feedState = useLive(s => s.feeds.notam);
  const feed = feedState.data as NotamFeed | null;
  const setUi = useLive(s => s.setUi);
  const [bucket, setBucket] = useState(() => Math.floor(Date.now() / 300_000));
  useEffect(() => { const id = setInterval(() => setBucket(Math.floor(Date.now() / 300_000)), 60_000); return () => clearInterval(id); }, []);
  const mode = prefs.timeMode;
  const axisTz = mode === 'utc' ? 'UTC' : prefs.homeTz;
  const [t0d, t1d] = windowBounds(prefs.notamWindow, bucket * 300_000, mode, axisTz);
  const t0 = t0d.getTime(), t1 = t1d.getTime();
  const pxh = PX_PER_H[prefs.notamWindow];
  const scopeAirports = prefs.notamScope === 'selected' ? [prefs.selected] : activeAirports(prefs);

  const { visible, hidden, counts } = useMemo(() => {
    const inWindow = (feed?.notams ?? []).filter(n => n.intervals.some(iv => Date.parse(iv.start) < t1 && (iv.end == null || Date.parse(iv.end) > t0)));
    const inScope = inWindow.filter(n => scopeAirports.includes(n.queriedFor) || (n.relation === 'FIR' && scopeAirports.some(a => n.queriedFor === a)));
    const counts = Object.fromEntries(NOTAM_CATS.map(c => [c, inScope.filter(n => n.category === c).length])) as Record<NotamCategory, number>;
    const visible = inScope.filter(n => prefs.notamFilters[n.category] && prefs.notamRelations[n.relation]);
    return { visible, hidden: inScope.length - visible.length, counts };
  }, [feed, t0, t1, scopeAirports.join(), prefs.notamFilters, prefs.notamRelations]);

  const groups = useMemo(() => buildGroups(visible, scopeAirports, t0, t1, ms => ((ms - t0) / 3600_000) * pxh, mode, prefs.homeTz, c => translate(prefs.lang, `nt.cat.${c}`)), [visible, scopeAirports.join(), t0, t1, pxh, mode, prefs.homeTz, prefs.lang]);

  const transitions = useMemo(() => {
    const now = Date.now();
    const ev: Array<{ at: number; n: Notam; kind: 'start' | 'end' }> = [];
    for (const n of visible) for (const iv of n.intervals) {
      const s = Date.parse(iv.start), e = iv.end ? Date.parse(iv.end) : null;
      if (s > now && s < t1) ev.push({ at: s, n, kind: 'start' });
      if (e && e > now && e < t1) ev.push({ at: e, n, kind: 'end' });
    }
    return ev.filter(e => ['RWY_CLOSURE', 'RWY', 'TWY', 'NAV'].includes(e.n.category)).sort((a, b) => a.at - b.at).slice(0, 40);
  }, [visible, t1]);

  const scroller = useRef<HTMLDivElement>(null);
  const didInit = useRef<string>('');
  useLayoutEffect(() => {
    const key = `${prefs.notamWindow}:${mode}`;
    if (!scroller.current || didInit.current === key) return;
    didInit.current = key;
    scroller.current.scrollLeft = Math.max(0, ((Date.now() - t0) / 3600_000) * pxh - 2 * pxh);
  }, [prefs.notamWindow, mode, t0, pxh, groups.length]);

  const openNotam = useMemo(() => (id: string) => useLive.getState().setUi({ drawer: { kind: 'notam', id } }), []);
  const collapsed = prefs.notamCollapsed;
  const onToggle = useMemo(() => (key: string) => {
    const cur = usePersist.getState().prefs.notamCollapsed;
    usePersist.getState().patchPrefs({ notamCollapsed: cur.includes(key) ? cur.filter(k => k !== key) : [...cur, key] });
  }, []);
  const catKey = views.map(v => `${v.icao}:${v.metar?.cat.cat ?? ''}`).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cats = useMemo(() => Object.fromEntries(views.map(v => [v.icao, v.metar?.cat.cat ?? null])) as Record<string, FlightCat | null>, [catKey]);
  const jumpTo = (key: string) => {
    const sc = scroller.current;
    const el = sc?.querySelector<HTMLElement>(`[data-g="${key}"]`);
    if (!sc || !el) return;
    if (usePersist.getState().prefs.notamCollapsed.includes(key)) onToggle(key);
    sc.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    sc.scrollTo({ top: el.offsetTop, behavior: 'smooth' }); // offsetTop is relative to the chart body, just under the sticky axis
  };
  const toggleCat = (c: NotamCategory) => patch({ notamFilters: { ...prefs.notamFilters, [c]: !prefs.notamFilters[c] } });
  const windows: NotamWindow[] = ['6h', 'tt', '24h', '48h', '72h', '7d'];
  const activeRwyClosures = visible.filter(n => n.category === 'RWY_CLOSURE' && isActiveAt(n, Date.now())).length;

  return (
    <Panel id="notams" title={t('nt.title')} className="ntpanel" actions={
      <>
        <Seg label={t('nt.title')} small value={prefs.notamWindow} onChange={v => patch({ notamWindow: v })} options={windows.map(w => ({ v: w, label: t(`nt.window.${w}`) }))} />
        <Seg label="scope" small value={prefs.notamScope} onChange={v => patch({ notamScope: v })} options={[{ v: 'all', label: t('nt.scope.all') }, { v: 'selected', label: `${t('nt.scope.sel')} (${prefs.selected})` }]} />
      </>
    }>
      <div className="filters" role="group" aria-label="filters">
        {NOTAM_CATS.filter(c => counts[c] > 0 || prefs.notamFilters[c]).map(c => (
          <button key={c} className={`fchip cat-${c}${prefs.notamFilters[c] ? ' on' : ''}`} aria-pressed={prefs.notamFilters[c]} onClick={() => toggleCat(c)}>
            <i aria-hidden />{t(`nt.cat.${c}`)} <span className="n">{counts[c]}</span>
          </button>
        ))}
        <span className="fsep" />
        {(['AD', 'AREA', 'FIR'] as const).map(r => (
          <button key={r} className={`fchip rel${prefs.notamRelations[r] ? ' on' : ''}`} aria-pressed={prefs.notamRelations[r]} onClick={() => patch({ notamRelations: { ...prefs.notamRelations, [r]: !prefs.notamRelations[r] } })}>{t(`nt.rel.${r}`)}</button>
        ))}
        {hidden > 0 && (
          <span className="hidden-note">{t('nt.hidden', { n: hidden })} <button className="linkish" onClick={() => patch({ notamFilters: Object.fromEntries(NOTAM_CATS.map(c => [c, true])) as Record<NotamCategory, boolean>, notamRelations: { AD: true, FIR: true, AREA: true } })}>{t('nt.showAll')}</button></span>
        )}
      </div>
      {feedState.error && <p className="note warn">{t('refresh.failed', { t: feedState.lastOk ? new Date(feedState.lastOk).toISOString().slice(11, 16).replace(':', '') + 'Z' : '—' })} ({feedState.error})</p>}
      {feed && Object.entries(feed.perSite).filter(([, s]) => !s.ok).length > 0 && (
        <p className="note warn small">{Object.entries(feed.perSite).filter(([, s]) => !s.ok).map(([k, s]) => `${k}: ${s.error}`).join(' · ')}</p>
      )}
      {groups.length > 1 && (
        <div className="tl-jump" role="navigation" aria-label={t('nt.jump')}>
          <span className="eyebrow">{t('nt.jump')}</span>
          {groups.map(g => (
            <button key={g.key} className={`jchip${g.closedNow.length ? ' has-closed' : ''}`} onClick={() => jumpTo(g.key)} title={`${g.key === 'FIR' ? t('nt.rel.FIR') : g.city} — ${t('nt.gCount', { n: g.count })}`}>
              {g.key !== 'FIR' && <i className={`sc-dot ${cats[g.key] ?? ''}`} aria-hidden />}<b>{g.title}</b><span className="n">{g.count}</span>
            </button>
          ))}
          <span className="jsp" />
          <button className="btn btn-sm btn-quiet" onClick={() => patch({ notamCollapsed: [] })} disabled={!collapsed.length}>{t('nt.expandAll')}</button>
          <button className="btn btn-sm btn-quiet" onClick={() => patch({ notamCollapsed: groups.map(g => g.key) })}>{t('nt.collapseAll')}</button>
        </div>
      )}
      <div className="tl-scroll" ref={scroller} tabIndex={0} aria-label={t('nt.title')}>
        {groups.length ? (
          <div className="tl-wrap">
            <Chart groups={groups} t0={t0} t1={t1} pxh={pxh} tickH={TICK_H[prefs.notamWindow]} mode={mode} axisTz={axisTz} lang={prefs.lang} onOpen={openNotam} collapsed={collapsed} onToggle={onToggle} cats={cats} />
            <NowLine t0={t0} t1={t1} pxh={pxh} />
          </div>
        ) : <p className="empty">{feed ? t('nt.empty') : t('loading')}</p>}
      </div>
      {feed && (() => {
        const empty = scopeAirports.filter(a => !groups.some(g => g.key === a) && feed.perSite[a]?.ok !== false);
        return empty.length > 0 ? <p className="tl-empty small">{t('nt.noneFor', { x: empty.join(' · ') })}</p> : null;
      })()}
      <div className="tl-foot small muted">
        {mode === 'local' && <span>{t('nt.localNote', { tz: prefs.homeTz })} </span>}
        <span>{t('nt.endExpired')} </span>
        <span className="legend"><i className="lg est" /> {t('nt.est')} <i className="lg unparsed" /> {t('nt.schedUnparsed').split('—')[0]}</span>
        {activeRwyClosures > 0 && <span> · {t('nt.cat.RWY_CLOSURE')}: {activeRwyClosures}</span>}
      </div>
      <details className="disc" open={prefs.showTransitions} onToggle={e => patch({ showTransitions: (e.currentTarget as HTMLDetailsElement).open })}>
        <summary><Icon.chevron />{t('nt.transitions')} <span className="muted">({transitions.length})</span></summary>
        <div className="disc-b">
          <ul className="transitions">
            {transitions.map((e, i) => {
              const tz = mode === 'utc' ? 'UTC' : airportTz(e.n.queriedFor);
              return (
                <li key={i}>
                  <span className="mono when">{shortTimeDay(new Date(e.at).toISOString(), mode, tz, dayKey(Date.now(), mode, tz))}</span>
                  <b className="mono">{e.n.relation === 'AREA' ? e.n.locations.join(' ') : e.n.queriedFor}</b> <span>{shortSubject(e.n)}</span>
                  <span className={e.kind === 'start' ? 'ev-start' : 'ev-end'}>{e.kind === 'start' ? t('nt.starts') : t('nt.ends')}{e.kind === 'end' && e.n.category === 'RWY_CLOSURE' ? ` — ${t('nt.notConfirmed')}` : ''}</span>
                  <button className="linkish mono" onClick={() => setUi({ drawer: { kind: 'notam', id: e.n.id } })}>{e.n.id}</button>
                </li>
              );
            })}
          </ul>
        </div>
      </details>
    </Panel>
  );
}
