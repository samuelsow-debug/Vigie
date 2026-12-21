// NOTAM restriction timeline. One row per notice under each airport (or, in compact mode, rows packed by
// category), bars coloured by category on a pannable time axis. The visible range is a window onto a 16-day
// canvas: swiping / scrolling pans it, ‹ › step by one range, and the header, range label and count follow what is
// on screen. The chart is memoised and re-renders only when data, filters, size or the settled range change —
// never during a scroll gesture (the range label and count update through a tiny store of their own).
import './airfieldUx.css';
import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import { atEstimatedEnd, isActiveAt, needsVerification } from '../../shared/notam';
import {
  canvasBounds, clampSpan, clampStart, clock, fromLocalInput, inRange, liveIntervals, presetStart, RANGES, relClock, relDays,
  SPAN_H, spanHours, tickStep, toLocalInput, type TimelineRange,
} from '../../shared/notamTimeline';
import { addDays, dayKey, shortTime, startOfDay, tzAbbrev, type TimeMode } from '../../shared/tz';
import type { FlightCat, Notam, NotamCategory, NotamInterval } from '../../shared/types';
import { airportTz, getAirport } from '../airports';
import type { AirportView } from '../derive';
import type { NotamFeed } from '../api';
import { translate, useT } from '../i18n';
import { activeAirports, NOTAM_CATS, useLive, usePersist, type Lang, type Prefs } from '../store';
import { CatBadge, Drawer, Icon, Kv, Panel, Seg, SourceTag, useFmt } from '../ui';
import { SOURCES_DOWN } from '../feedHealth';
import { AdmAtTime } from './AdmDiagram';

const H = 3600_000;
const MINUTE = 60_000;
const ROW_C = 30; // compact row
const ROW_N = 58; // one-NOTAM row (id + tags, two lines of text)
const GROUP_H = 54;
const CAT_ORDER: NotamCategory[] = ['RWY_CLOSURE', 'RWY_PARTIAL', 'RWY', 'TWY', 'APRON', 'NAV', 'LIGHTING', 'AD', 'PROC', 'RSC', 'OBST', 'AIRSPACE', 'OTHER'];
const catIdx = (c: NotamCategory) => CAT_ORDER.indexOf(c);
type RowsMode = 'notam' | 'compact';

/** View position and inspection time. Only the small controls, cursor and diagram subscribe while panning;
 * the expensive timeline rows stay still until the scroll settles. A null time follows the real clock. */
type TimelineView = { start: number; span: number; at: number | null };
const TimelineContext = createContext<StoreApi<TimelineView> | null>(null);
const useTimeline = () => useContext(TimelineContext)!;

function inspectAt(timeline: StoreApi<TimelineView>, at: number) {
  if (!Number.isFinite(at)) return;
  timeline.setState({ at: at > Date.now() ? at : null });
}

/** Panning moves the inspection column with the visible window. Never imply an archive of expired NOTAMs. */
function moveView(timeline: StoreApi<TimelineView>, start: number, span: number, moveInspection: boolean) {
  timeline.setState(v => {
    if (!moveInspection || Math.abs(start - v.start) < 1 && span === v.span) return { start, span };
    const now = Date.now();
    const at = Math.min(start + span * H, Math.max(start, Math.max(now, v.at ?? now) + start - v.start));
    return { start, span, at: at > now ? at : null };
  });
}

interface Band { n: Notam; iv: NotamInterval; x0: number; x1: number; clipL: boolean; clipR: boolean; tz: string; }
interface NRow { kind: 'n'; key: string; n: Notam; cat: NotamCategory; bands: Band[]; tz: string; active: boolean; }
interface CRow { kind: 'c'; key: string; label: string; near?: boolean; cat: NotamCategory; bands: Band[]; }
type Row = NRow | CRow;
interface Group { key: string; title: string; city: string; tz: string; rows: Row[]; count: number; activeNow: number; closedNow: string[]; nextClosure: { rwy: string; at: string } | null; }

const shortSubject = (n: Notam) => {
  const s = n.subjects[0];
  if (s) return s;
  return n.text.split(/[.\n]/)[0].slice(0, 28);
};
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const notamText = (n: Notam, lang: Lang) => oneLine(lang === 'fr' && n.textFr ? n.textFr : n.text);

const searchTerms = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
function matchesNotice(n: Notam, terms: string[]) {
  if (!terms.length) return true;
  const haystack = searchTerms([n.id, n.queriedFor, n.fir, ...n.locations, ...n.subjects, n.text, n.textFr].join(' '));
  return terms.every(term => haystack.includes(term));
}

function buildGroups(notams: Notam[], airports: string[], c0: number, c1: number, x: (ms: number) => number, mode: TimeMode, homeTz: string,
  catLabel: (c: NotamCategory) => string, rows: RowsMode, now: number, vEnd: number): Group[] {
  const groups: Group[] = [];
  const mkBands = (n: Notam, tz: string): Band[] =>
    liveIntervals(n, now)
      .filter(iv => Date.parse(iv.start) < c1 && (iv.end == null || Date.parse(iv.end) > c0))
      .map(iv => {
        const s = Date.parse(iv.start), e = iv.end ? Date.parse(iv.end) : c1;
        return { n, iv, x0: x(Math.max(s, c0)), x1: x(Math.min(e, c1)), clipL: s < c0, clipR: iv.end == null || e > c1, tz };
      });
  const firstStart = (n: Notam) => Math.min(...liveIntervals(n, now).map(iv => Date.parse(iv.start)));
  const byCat = (a: Notam, b: Notam) => catIdx(a.category) - catIdx(b.category) || firstStart(a) - firstStart(b) || a.id.localeCompare(b.id);
  const nRow = (n: Notam, tz: string, keyBase: string): NRow => ({ kind: 'n', key: `${keyBase}:${n.id}`, n, cat: n.category, bands: mkBands(n, tz), tz, active: isActiveAt(n, now) });
  const pack = (items: Band[], cat: NotamCategory, keyBase: string, label: string, near = false): CRow[] => {
    const lanes: Band[][] = [];
    for (const b of items.sort((a, c) => a.x0 - c.x0)) {
      const lane = lanes.find(l => l[l.length - 1].x1 + 90 < b.x0);
      if (lane) lane.push(b); else lanes.push([b]);
    }
    return lanes.map((l, i) => ({ kind: 'c', key: `${keyBase}:${i}`, label: i === 0 ? label : '', near, cat, bands: l }));
  };
  for (const ap of airports) {
    const tz = mode === 'utc' ? 'UTC' : airportTz(ap);
    const mine = notams.filter(n => n.relation !== 'FIR' && n.queriedFor === ap);
    if (!mine.length) continue;
    const out: Row[] = [];
    // Notices for nearby aerodromes (CFPS returns them with an airport query) are kept after the airport's own and
    // always carry their own location, so they can never be read as this airport's runways.
    const own = mine.filter(n => n.relation === 'AD');
    const nearby = mine.filter(n => n.relation === 'AREA');
    if (rows === 'notam') {
      out.push(...[...own].sort(byCat).map(n => nRow(n, tz, ap)));
      out.push(...[...nearby].sort((a, b) => a.locations.join(' ').localeCompare(b.locations.join(' ')) || byCat(a, b)).map(n => nRow(n, tz, `${ap}:near`)));
    } else {
      for (const cat of CAT_ORDER) {
        const ofCat = own.filter(n => n.category === cat);
        if (!ofCat.length) continue;
        if (cat === 'RWY_CLOSURE' || cat === 'RWY_PARTIAL' || cat === 'RWY') {
          const bySubj = new Map<string, Notam[]>();
          for (const n of ofCat) { const k = n.subjects.find(s => s.startsWith('RWY')) ?? shortSubject(n); bySubj.set(k, [...(bySubj.get(k) ?? []), n]); }
          for (const [k, list] of bySubj) out.push(...pack(list.flatMap(n => mkBands(n, tz)), cat, `${ap}:${cat}:${k}`, k));
        } else out.push(...pack(ofCat.flatMap(n => mkBands(n, tz)), cat, `${ap}:${cat}`, catLabel(cat)));
      }
      const byLoc = new Map<string, Notam[]>();
      for (const n of nearby) { const loc = n.locations.join(' ') || 'AREA'; byLoc.set(loc, [...(byLoc.get(loc) ?? []), n]); }
      for (const [loc, list] of byLoc) for (const cat of CAT_ORDER) {
        const ofCat = list.filter(n => n.category === cat);
        if (ofCat.length) out.push(...pack(ofCat.flatMap(n => mkBands(n, tz)), cat, `${ap}:near:${loc}:${cat}`, `${loc} · ${catLabel(cat)}`, true));
      }
    }
    const closedNow = [...new Set(own.filter(n => n.category === 'RWY_CLOSURE' && isActiveAt(n, now)).flatMap(n => n.subjects.filter(s => s.startsWith('RWY')).map(s => s.slice(4))))];
    let nextClosure: Group['nextClosure'] = null;
    for (const n of own.filter(o => o.category === 'RWY_CLOSURE')) for (const iv of n.intervals) {
      const st = Date.parse(iv.start);
      if (st > now && st < vEnd && (!nextClosure || iv.start < nextClosure.at)) nextClosure = { rwy: n.subjects.find(s => s.startsWith('RWY'))?.slice(4) ?? '', at: iv.start };
    }
    groups.push({ key: ap, title: ap, city: getAirport(ap)?.city ?? getAirport(ap)?.name ?? '', tz, rows: out.filter(r => r.bands.length), count: new Set(mine.map(n => n.id)).size, activeNow: mine.filter(n => isActiveAt(n, now)).length, closedNow, nextClosure });
  }
  // FIR-wide notices: one group, each notice once even when it came back for several airports.
  const firMap = new Map<string, Notam>();
  for (const n of notams) if (n.relation === 'FIR' && !firMap.has(n.id)) firMap.set(n.id, n);
  const fir = [...firMap.values()];
  if (fir.length) {
    const tz = mode === 'utc' ? 'UTC' : homeTz;
    const out: Row[] = [];
    if (rows === 'notam') out.push(...fir.sort(byCat).map(n => nRow(n, tz, 'FIR')));
    else {
      const byFir = new Map<string, Notam[]>();
      for (const n of fir) { const k = n.fir ?? 'FIR'; byFir.set(k, [...(byFir.get(k) ?? []), n]); }
      for (const [k, list] of byFir) out.push(...pack(list.flatMap(n => mkBands(n, tz)), 'AIRSPACE', `FIR:${k}`, k));
    }
    groups.push({ key: 'FIR', title: 'FIR', city: '', tz, rows: out.filter(r => r.bands.length), count: fir.length, activeNow: fir.filter(n => isActiveAt(n, now)).length, closedNow: [], nextClosure: null });
  }
  return groups.filter(g => g.rows.length);
}

function useNow(everyMs: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(id); }, [everyMs]);
  return now;
}

function NowLine({ c0, c1, pxh, lw }: { c0: number; c1: number; pxh: number; lw: number }) {
  const now = useNow(30_000);
  if (now < c0 || now > c1) return null;
  return <i className="tl-now" style={{ left: lw + ((now - c0) / H) * pxh }} aria-hidden />;
}

/** Keep labels beside their exact time column when that column is at the viewport edge. */
function timeLabelAnchor(at: number, start: number, span: number, pxh: number, width: number): string {
  const x = ((at - start) / H) * pxh, visible = span * pxh;
  if (x >= 0 && x < width / 2 + 2) return `translateX(${2 - x}px)`;
  if (x <= visible && x > visible - width / 2 - 2) return `translateX(calc(-100% + ${visible - x - 2}px))`;
  return 'translateX(-50%)';
}

function NowTag({ c0, c1, pxh, lw }: { c0: number; c1: number; pxh: number; lw: number }) {
  const t = useT();
  const now = useNow(30_000);
  const { start, span } = useStore(useTimeline());
  if (now < c0 || now > c1) return null;
  const text = t('nt.nowTag');
  return <span className="tl-nowtag" style={{ left: lw + ((now - c0) / H) * pxh, transform: timeLabelAnchor(now, start, span, pxh, text.length * 7 + 14) }}>{text}</span>;
}

function useInspectionTime() {
  const selected = useStore(useTimeline(), s => s.at);
  const now = useNow(30_000);
  // Panning can yield fractional milliseconds. Match the precision of the ISO time on the marker.
  const at = selected == null ? now : Math.max(now, Math.trunc(selected));
  return { at, now, live: at === now };
}

const inspectionClock = (at: number, now: number, mode: TimeMode, tz: string, lang: Lang) =>
  `${relClock(at, now, mode, tz, lang)}${mode === 'local' ? ` ${tzAbbrev(at, tz, lang === 'fr' ? 'fr-CA' : 'en-CA')}` : ''}`;

/** A draggable inspection column, independent of the real NOW marker. The scale handle is also a keyboard slider. */
function InspectionMarker({ c0, c1, pxh, lw, mode, tz, lang, handle = false }: {
  c0: number; c1: number; pxh: number; lw: number; mode: TimeMode; tz: string; lang: Lang; handle?: boolean;
}) {
  const t = useT();
  const { at, now, live } = useInspectionTime();
  const timeline = useTimeline();
  const { start, span } = useStore(timeline);
  const drag = useRef<{ id: number; offset: number } | null>(null);
  const min = Math.max(now, start), max = Math.max(min, start + span * H);
  const choose = (value: number) => inspectAt(timeline, Math.max(Date.now(), Math.min(max, Math.max(start, value))));
  const pointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (!e.isPrimary || e.button !== 0) return;
    const sc = e.currentTarget.closest<HTMLElement>('.tl-scroll');
    if (!sc) return;
    e.stopPropagation();
    e.preventDefault();
    const lineX = sc.getBoundingClientRect().left + sc.clientLeft + lw + ((at - c0) / H) * pxh - sc.scrollLeft;
    drag.current = { id: e.pointerId, offset: e.clientX - lineX };
    e.currentTarget.setPointerCapture(e.pointerId);
    if (handle) e.currentTarget.focus({ preventScroll: true });
  };
  const pointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    const sc = e.currentTarget.closest<HTMLElement>('.tl-scroll');
    if (!sc) return;
    e.stopPropagation();
    const x = e.clientX - d.offset - sc.getBoundingClientRect().left - sc.clientLeft;
    const target = c0 + ((sc.scrollLeft + Math.min(sc.clientWidth, Math.max(lw, x)) - lw) / pxh) * H;
    choose(Math.round(target / MINUTE) * MINUTE);
  };
  const pointerUp = (e: React.PointerEvent<HTMLElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const keyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    let value: number;
    const step = (e.shiftKey ? 15 : 1) * MINUTE;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') value = Math.floor(at / MINUTE) * MINUTE + step;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') value = Math.ceil(at / MINUTE) * MINUTE - step;
    else if (e.key === 'PageUp') value = at + 15 * MINUTE;
    else if (e.key === 'PageDown') value = at - 15 * MINUTE;
    else if (e.key === 'Home') value = min;
    else if (e.key === 'End') value = max;
    else return;
    e.preventDefault();
    e.stopPropagation();
    choose(value);
  };
  if (at < c0 || at > c1) return null;
  const props = {
    style: { left: lw + ((at - c0) / H) * pxh },
    onPointerDown: pointerDown, onPointerMove: pointerMove, onPointerUp: pointerUp, onPointerCancel: pointerUp,
    onLostPointerCapture: () => { drag.current = null; },
  };
  if (!handle) return <div {...props} className={`tl-selection${live ? ' live' : ''}`} data-nt-selected-time={new Date(at).toISOString()} aria-hidden />;
  return (
    <div {...props} style={{ ...props.style, transform: timeLabelAnchor(at, start, span, pxh, 76) }} className={`tl-selection-handle${live ? ' live' : ''}`} role="slider" tabIndex={0} aria-orientation="horizontal"
      aria-label={t('nt.diagram.scrub')} aria-valuemin={Math.round(min)} aria-valuemax={Math.round(max)} aria-valuenow={Math.round(Math.max(min, Math.min(max, at)))}
      aria-valuetext={inspectionClock(at, now, mode, tz, lang)} title={t('nt.diagram.drag')} onKeyDown={keyDown} data-nt-time-handle>
      <span aria-hidden>↔</span> {clock(at, mode, tz)}
    </div>
  );
}

/** Native range works with touch, mouse and keyboards. Its endpoints follow the visible timeline window. */
function TimelineScrubber({ mode, tz, lang, onNow }: { mode: TimeMode; tz: string; lang: Lang; onNow: () => void }) {
  const t = useT();
  const hintId = useId();
  const timeline = useTimeline();
  const { start, span } = useStore(timeline);
  const { at, now, live } = useInspectionTime();
  const end = start + span * H;
  const min = Math.max(Math.ceil(start / MINUTE) * MINUTE, Math.floor(now / MINUTE) * MINUTE);
  const max = Math.max(min, Math.floor(end / MINUTE) * MINUTE);
  const past = end <= now;
  const value = Math.min(max, Math.max(min, Math.round(at / MINUTE) * MINUTE));
  return (
    <div className="tl-timebar">
      <div className="tl-time-main">
        <span className="tl-time-readout">
          <span className={`tag ${live ? 'tag-ok' : 'tag-info'}`}>{t(live ? 'nt.diagram.live' : 'nt.diagram.at')}</span>
          <output className="mono" data-nt-inspection-time={new Date(at).toISOString()}>{inspectionClock(at, now, mode, tz, lang)}</output>
        </span>
        <button type="button" className="btn btn-sm" onClick={onNow} data-nt-time-now>{t('nt.diagram.now')}</button>
      </div>
      <input className="tl-time-slider" type="range" min={min} max={max} step={MINUTE} value={value} disabled={past || max <= min}
        aria-label={t('nt.diagram.scrub')} aria-valuetext={inspectionClock(at, now, mode, tz, lang)} aria-describedby={hintId}
        onChange={e => inspectAt(timeline, Number(e.target.value))} data-nt-time-slider />
      {!past && <div className="tl-time-extents"><span>{inspectionClock(min, now, mode, tz, lang)}</span><span>{inspectionClock(max, now, mode, tz, lang)}</span></div>}
      <p id={hintId} className="small muted">{t(past ? 'nt.diagram.past' : 'nt.diagram.hint')}</p>
    </div>
  );
}

function TimelineDiagram({ views, feed, mode, tz, lang, onOpenNotam, focusIcao, diagramId }: {
  views: AirportView[]; feed: NotamFeed | null; mode: TimeMode; tz: string; lang: Lang; onOpenNotam: (id: string) => void;
  focusIcao?: string; diagramId: string;
}) {
  const t = useT();
  const selected = usePersist(s => focusIcao || s.prefs.selected);
  const [airport, setAirport] = useState(selected);
  useEffect(() => setAirport(selected), [selected]);
  const v = views.find(x => x.icao === airport) ?? views.find(x => x.icao === selected) ?? views[0];
  const { at, now, live } = useInspectionTime();
  return (
    <aside id={diagramId} className="tl-diagram" data-nt-diagram={v?.icao ?? ''} aria-label={t('nt.diagram.toggle')}>
      <div className="tl-diagram-head">
        {focusIcao ? <b className="mono">{focusIcao}</b> : <label className="tl-diagram-airport">
          <span className="sr">{t('nt.diagram.airport')}</span>
          <select value={v?.icao ?? ''} onChange={e => setAirport(e.target.value)} disabled={!views.length} data-nt-diagram-airport>
            {views.map(x => <option key={x.icao} value={x.icao}>{x.icao} · {x.ap?.city || x.ap?.name}</option>)}
          </select>
        </label>}
        {v && <span className="tl-time-readout"><span className={`tag ${live ? 'tag-ok' : 'tag-info'}`}>{t(live ? 'nt.diagram.live' : 'nt.diagram.at')}</span> <span className="mono">{inspectionClock(at, now, mode, tz, lang)}</span></span>}
      </div>
      {!v ? <p className="empty">{t('nt.diagram.empty')}</p> : !feed?.perSite[v.icao] ? <p className="empty">{t(feed ? 'nt.incomplete' : 'loading')}</p>
        : <AdmAtTime key={v.icao} v={v} at={at} now={now} onOpenNotam={onOpenNotam} />}
    </aside>
  );
}

const Chart = memo(function Chart({ groups, c0, c1, pxh, lw, vx, vw, mode, axisTz, lang, onOpen, collapsed, onToggle, cats, rows, now, emptyMsg, inspect }: {
  groups: Group[]; c0: number; c1: number; pxh: number; lw: number; vx: number; vw: number; mode: TimeMode; axisTz: string; lang: Lang; onOpen: (id: string) => void;
  collapsed: string[]; onToggle: (key: string) => void; cats: Record<string, FlightCat | null>; rows: RowsMode; now: number; emptyMsg: string; inspect: boolean;
}) {
  const t = useT();
  const x = (ms: number) => ((ms - c0) / H) * pxh;
  const W = x(c1);
  const locale = lang === 'fr' ? 'fr-CA' : 'en-CA';
  const zone = mode === 'utc' ? 'UTC' : tzAbbrev(now, axisTz, locale);
  const days: Array<{ s: number; e: number; k: string; alt: boolean }> = [];
  for (let d = startOfDay(c0, mode, axisTz); d.getTime() < c1; d = addDays(d, 1, mode, axisTz)) {
    const e = addDays(d, 1, mode, axisTz).getTime();
    const k = dayKey(d.getTime() + H, mode, axisTz);
    // every other calendar day shaded (fixed by the date, so the shading never swaps while panning)
    days.push({ s: Math.max(d.getTime(), c0), e: Math.min(e, c1), k, alt: Math.round(Date.parse(`${k}T00:00:00Z`) / 86_400_000) % 2 === 1 });
  }
  const step = tickStep(pxh);
  const wideTicks = step * pxh >= 74;
  const ticks: Array<{ h: number; mid: boolean; lbl: string }> = [];
  for (let h = Math.ceil(c0 / H) * H; h < c1; h += H) {
    const lbl = clock(h, mode, axisTz);
    const hh = Number(lbl.slice(0, 2));
    if (hh % step !== 0) continue;
    ticks.push({ h, mid: hh === 0, lbl: wideTicks ? lbl : mode === 'utc' ? `${lbl.slice(0, 2)}Z` : lbl.slice(0, 2) });
  }
  const dayName = (rd: number) => rd === 0 ? t('nt.today') : rd === 1 ? t('nt.tomorrow') : rd === -1 ? t('nt.yesterday') : `${rd > 0 ? '+' : '−'}${t('nt.nDays', { n: Math.abs(rd) })}`;
  const nN = (n: number) => `${n} NOTAM${n === 1 || lang === 'fr' ? '' : 's'}`;
  return (
    <div className={`tl tl-${rows}`} style={{ width: lw + W }}>
      <div className="tl-axis" style={{ width: lw + W }}>
        <div className="tl-corner"><span>NOTAM · {zone}</span></div>
        <div className="tl-days" style={{ left: lw, width: W }}>
          {days.map(d => {
            const rd = relDays(d.s + H, now, mode, axisTz);
            const dateTxt = new Intl.DateTimeFormat(locale, { timeZone: mode === 'utc' ? 'UTC' : axisTz, day: '2-digit', month: 'short' }).format(new Date(d.s + H));
            // day name centred in the part of the day that is on screen (the whole day when it is not on screen)
            const x0 = x(d.s), x1 = x(d.e), a = Math.max(x0, vx), b = Math.min(x1, vx + vw);
            const [l, r] = b - a >= 90 ? [a, b] : [x0, x1];
            // a narrow day (7–14 day ranges) keeps its name; the date moves to the hover text
            const narrow = r - l < 170;
            return (
              <div key={d.k} className={`tl-day${rd === 0 ? ' today' : ''}${d.alt ? ' alt' : ''}${narrow ? ' narrow' : ''}`} style={{ left: x0, width: x1 - x0 }} title={`${dayName(rd)} · ${dateTxt}`}>
                <span className="dl" style={{ left: l - x0, width: r - l }}><span className="dt"><b>{dayName(rd)}</b>{!narrow && <> · {dateTxt}</>}</span></span>
              </div>
            );
          })}
        </div>
        <div className="tl-hours" style={{ left: lw, width: W }}>
          {ticks.map(k => <span key={k.h} className={k.mid ? 'mid' : ''} style={{ left: x(k.h) }}>{k.lbl}</span>)}
        </div>
        <NowTag c0={c0} c1={c1} pxh={pxh} lw={lw} />
        {inspect && <InspectionMarker c0={c0} c1={c1} pxh={pxh} lw={lw} mode={mode} tz={axisTz} lang={lang} handle />}
      </div>
      <div className="tl-body">
        <div className="tl-grid" style={{ left: lw, width: W }} aria-hidden>
          {days.filter(d => d.alt).map(d => <i key={`b${d.k}`} className="dband" style={{ left: x(d.s), width: x(d.e) - x(d.s) }} />)}
          {ticks.map(k => <i key={k.h} className={k.mid ? 'mid' : 'g'} style={{ left: x(k.h) }} />)}
          {days.slice(1).filter(d => !ticks.some(k => k.h === d.s)).map(d => <i key={d.s} className="mid" style={{ left: x(d.s) }} />)}
        </div>
        <NowLine c0={c0} c1={c1} pxh={pxh} lw={lw} />
        {inspect && <InspectionMarker c0={c0} c1={c1} pxh={pxh} lw={lw} mode={mode} tz={axisTz} lang={lang} />}
        {groups.length === 0 && <div className="tl-none" style={{ width: lw + W }}><span>{emptyMsg}</span></div>}
        {groups.map(g => {
          const isCollapsed = collapsed.includes(g.key);
          const cat = cats[g.key] ?? null;
          return (
            <div className={`tl-group${isCollapsed ? ' collapsed' : ''}`} key={g.key} data-g={g.key}>
              <div className={`tl-ghead${cat ? ` gc-${cat}` : ''}`} style={{ height: GROUP_H, width: lw + W }}>
                <button className="tl-glabel" onClick={() => onToggle(g.key)} aria-expanded={!isCollapsed} title={t(isCollapsed ? 'nt.expand' : 'nt.collapse')}>
                  <span className="g-chev" aria-hidden><Icon.chevron /></span>
                  <span className="g-id">
                    <span className="g-line"><b className="g-code">{g.title}</b>{g.key !== 'FIR' && <CatBadge cat={cat} small />}</span>
                    <span className="g-city">{g.key === 'FIR' ? t('nt.rel.FIR') : g.city}{mode === 'local' && g.tz !== axisTz ? ` · ${tzAbbrev(c0 + 36 * H, g.tz, locale)}` : ''}</span>
                  </span>
                  {lw >= 230 && <span className="g-n">{nN(g.count)}</span>}
                </button>
                <div className="tl-gtrack" style={{ width: W }}>
                  <span className="g-sum">
                    {lw < 230 && <span>{nN(g.count)} ·</span>}
                    <span className="muted">{t('nt.gActive', { n: g.activeNow })}</span>
                    {g.closedNow.length > 0 && <span className="g-closed">{t('nt.gClosed', { r: g.closedNow.join(', ') })}</span>}
                    {g.nextClosure && <span className="g-next">{t('nt.gNext', { r: g.nextClosure.rwy, t: relClock(Date.parse(g.nextClosure.at), now, mode, g.tz, lang) })}</span>}
                    {isCollapsed && <span className="muted">· {t('nt.rowsCollapsed', { n: g.rows.length })}</span>}
                  </span>
                  {isCollapsed && (
                    <span className="g-strip" aria-hidden>
                      {g.rows.flatMap(r => r.bands.map((b, i) => <i key={r.key + i} className={`cat-${b.n.category}`} style={{ left: b.x0, width: Math.max(3, b.x1 - b.x0) }} />))}
                    </span>
                  )}
                </div>
              </div>
              {!isCollapsed && g.rows.map(r => r.kind === 'n'
                ? <NotamRow key={r.key} r={r} W={W} vx={vx} mode={mode} lang={lang} now={now} onOpen={onOpen} />
                : <CompactRow key={r.key} r={r} W={W} mode={mode} onOpen={onOpen} />)}
            </div>
          );
        })}
      </div>
    </div>
  );
});

// Bars and row labels are divs acting as buttons: WebKit does not reliably honour position: sticky (the pinned
// notice text) or a two-line clamp inside a <button>.
const pressable = (fn: () => void) => ({
  role: 'button', tabIndex: 0, onClick: fn,
  onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } },
});

function NotamRow({ r, W, vx, mode, lang, now, onOpen }: { r: NRow; W: number; vx: number; mode: TimeMode; lang: Lang; now: number; onOpen: (id: string) => void }) {
  const t = useT();
  const n = r.n;
  const text = notamText(n, lang);
  const rwy = n.category === 'RWY_CLOSURE' || n.category === 'RWY_PARTIAL' || n.category === 'RWY';
  return (
    <div className={`tl-row tl-nrow cat-${r.cat}`} style={{ height: ROW_N }} data-id={n.id}>
      <div className="tl-label tl-nlabel" {...pressable(() => onOpen(n.id))} title={`${n.id} — ${t('nt.lg.tap')}`}>
        <span className="nl-top">
          <i className="rdot" aria-hidden />
          <b className="nl-id">{n.id}</b>
          {n.relation === 'AREA' && <span className="ntag" title={t('nt.rel.AREA')}>{t('nt.tag.AREA')} {n.locations.join(' ')}</span>}
          {n.relation === 'FIR' && n.locations.length > 0 && <span className="ntag" title={t('nt.rel.FIR')}>{n.locations.join(' ')}</span>}
          {n.endEst && <span className="ntag est" title={t(needsVerification(n) ? 'nt.estVerify' : 'nt.est')}>{needsVerification(n) ? t('nt.verifyTag') : 'EST'}</span>}
          {n.perm && <span className="ntag" title={t('nt.perm')}>PERM</span>}
          {!n.scheduleParsed && <span className="ntag warn" title={t('nt.schedUnparsed')}>D) ?</span>}
          <i className={`nl-st${r.active ? ' on' : ''}`} title={t(r.active ? 'nt.st.on' : 'nt.st.later')} aria-label={t(r.active ? 'nt.st.on' : 'nt.st.later')} />
        </span>
        <span className="nl-txt">{text}</span>
      </div>
      <div className="tl-track" style={{ width: W }}>
        {r.bands.map((b, i) => {
          const w = Math.max(4, b.x1 - b.x0);
          const s = Date.parse(b.iv.start), e = b.iv.end ? Date.parse(b.iv.end) : null;
          const sLbl = relClock(s, now, mode, b.tz, lang);
          const eLbl = e == null ? (b.iv.estEnd ? t('nt.overdue') : 'PERM') : `${relClock(e, now, mode, b.tz, lang)}${n.endEst ? ' EST' : ''}`;
          // a bar that began before the visible range starts its text at the range's left edge (sticky keeps it there while panning on)
          const off = b.x0 < vx ? Math.max(0, Math.min(vx - b.x0, w - 60)) : 0;
          return (
            <div key={i} className={`band nb cat-${n.category}${n.endEst ? ' est' : ''}${n.scheduleParsed ? '' : ' unparsed'}${b.clipR ? ' clipr' : ''}${b.clipL ? ' clipl' : ''}`}
              style={{ left: b.x0, width: w }} {...pressable(() => onOpen(n.id))} aria-label={`${n.id} ${sLbl} → ${eLbl}`} title={`${n.id}\n${sLbl} → ${eLbl}\n${text.slice(0, 220)}`}>
              {w >= 28 && <span className="bt" style={off ? { marginLeft: off, maxWidth: `min(calc(100% - ${off}px), calc(var(--trackw) - 24px))` } : undefined}>{text}</span>}
              {rwy && !b.clipL && <span className="bts">{sLbl}</span>}
              {rwy && !b.clipR && <span className="bte">{eLbl}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CompactRow({ r, W, mode, onOpen }: { r: CRow; W: number; mode: TimeMode; onOpen: (id: string) => void }) {
  const t = useT();
  return (
    <div className={`tl-row cat-${r.cat}`} style={{ height: ROW_C }}>
      <div className={`tl-label${r.near ? ' near' : ''}`} title={r.label}>{r.label && <><i className="rdot" aria-hidden /><span className="rl">{r.label}</span></>}</div>
      <div className="tl-track" style={{ width: W }}>
        {r.bands.map((b, i) => {
          const w = Math.max(3, b.x1 - b.x0);
          const narrow = w < 96;
          const refDay = dayKey(Date.parse(b.iv.start), mode, b.tz);
          const sLbl = b.clipL ? `${t('nt.since')} ${shortTimeDay(b.iv.start, mode, b.tz, null)}` : shortTime(b.iv.start, mode, b.tz);
          const eLbl = b.iv.end == null ? (b.iv.estEnd ? t('nt.overdue') : 'PERM') : shortTimeDay(b.iv.end, mode, b.tz, refDay);
          return (
            <button key={b.n.id + i} className={`band cat-${b.n.category}${b.n.scheduleParsed ? '' : ' unparsed'}${b.n.endEst ? ' est' : ''}${b.clipR ? ' clipr' : ''}${narrow ? ' narrow' : ''}`}
              style={{ left: b.x0, width: w }} onClick={() => onOpen(b.n.id)}
              title={`${b.n.id} · ${shortSubject(b.n)}\n${sLbl} → ${eLbl}${b.n.endEst && b.iv.end ? ' EST' : ''}\n${b.n.text.slice(0, 160)}`}>
              <span className="bl s">{sLbl}</span>
              {!narrow && w > 200 && <span className="bl m">{b.n.relation === 'AREA' ? `${b.n.locations.join(' ')} ${shortSubject(b.n)}` : b.n.category === 'RWY_CLOSURE' || b.n.category === 'RWY_PARTIAL' || b.n.category === 'RWY' ? b.n.text.replace(/^RWY\s+\S+\s*/, '').slice(0, 30) : shortSubject(b.n)}</span>}
              <span className="bl e">{eLbl}{b.n.endEst && b.iv.end ? ' EST' : ''}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function shortTimeDay(iso: string, mode: TimeMode, tz: string, refDay: string | null) {
  const k = dayKey(iso, mode, tz);
  const tm = shortTime(iso, mode, tz);
  if (refDay && k === refDay) return tm;
  return `${k.slice(8, 10)}/${tm}`;
}

export function NotamDrawer({ id, onClose, focusIcao }: { id: string; onClose: () => void; focusIcao?: string }) {
  const t = useT();
  const f = useFmt();
  const feed = useLive(s => s.feeds.notam.data) as NotamFeed | null;
  const notice = feed?.notams.find(x => x.id === id && (!focusIcao || x.queriedFor === focusIcao));
  const now = useNow(30_000);
  const n = notice && atEstimatedEnd(notice, now);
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
      {needsVerification(n) ? <p className="note warn">{t(n.end && Date.parse(n.end) > now ? 'nt.estVerify' : 'nt.overdue')}</p> : n.category === 'RWY_CLOSURE' && n.end && <p className="note">{t('nt.ends')}: {t('nt.notConfirmed')}.</p>}
      <div className="raw-h">
        <h4>{t('nt.original')}</h4>
        {n.textFr && <Seg label={t('set.lang')} small value={fr ? 'fr' : 'en'} onChange={v => setFr(v === 'fr')} options={[{ v: 'en', label: t('nt.english') }, { v: 'fr', label: t('nt.french') }]} />}
      </div>
      <pre className="raw">{fr && n.textFr ? `${n.raw.split(/\n\s*FR:/)[0]}\n\nFR:\n${n.textFr}` : n.raw}</pre>
      {n.errors.length > 0 && <p className="small muted">{t('diagnostics')}: {n.errors.join('; ')}</p>}
    </Drawer>
  );
}

// ---------------------------------------------------------------- header pieces that follow the live range

/** Number of distinct notices with a period in the visible range. */
function InViewCount({ list, now }: { list: Notam[]; now: number }) {
  const t = useT();
  const { start, span } = useStore(useTimeline());
  const n = useMemo(() => new Set(list.filter(x => inRange(x, start, start + span * H, now)).map(x => x.id)).size, [list, start, span, now]);
  return <span className="tl-count" title={t('nt.inView', { n })} aria-label={t('nt.inView', { n })}>{n}</span>;
}

const viewTol = (pxh: number) => Math.max(60_000, (2 / pxh) * H);

function RangeLabel({ range, preset, pxh, mode, tz, lang }: { range: TimelineRange; preset: number; pxh: number; mode: TimeMode; tz: string; lang: Lang }) {
  const t = useT();
  const { start, span } = useStore(useTimeline());
  const now = Date.now();
  const custom = range === 'custom' || Math.abs(start - preset) > viewTol(pxh);
  const zone = mode === 'utc' ? 'UTC' : tzAbbrev(start, tz, lang === 'fr' ? 'fr-CA' : 'en-CA');
  return (
    <span className="tl-range" aria-live="polite">
      {relClock(start, now, mode, tz, lang)} — {relClock(start + span * H, now, mode, tz, lang)} · {zone} · {t(`nt.window.${custom ? 'custom' : range}`)}
    </span>
  );
}

function RangeSelect({ range, preset, pxh, onPick }: { range: TimelineRange; preset: number; pxh: number; onPick: (r: TimelineRange) => void }) {
  const t = useT();
  const start = useStore(useTimeline(), s => s.start);
  const value = range === 'custom' || Math.abs(start - preset) > viewTol(pxh) ? 'custom' : range;
  return (
    <select className="tl-select" value={value} onChange={e => onPick(e.target.value as TimelineRange)} aria-label={t('nt.rangeLbl')}>
      {RANGES.map(r => <option key={r} value={r}>{t(`nt.window.${r}`)}</option>)}
    </select>
  );
}

function CustomRange({ mode, tz, c0, c1, onApply, onClose }: { mode: TimeMode; tz: string; c0: number; c1: number; onApply: (from: number, to: number) => void; onClose: () => void }) {
  const t = useT();
  const timeline = useTimeline();
  const [from, setFrom] = useState(() => toLocalInput(timeline.getState().start, mode, tz));
  const [to, setTo] = useState(() => { const v = timeline.getState(); return toLocalInput(v.start + v.span * H, mode, tz); });
  const a = fromLocalInput(from, mode, tz), b = fromLocalInput(to, mode, tz);
  const bad = a == null || b == null || b <= a ? t('nt.rangeBad') : (b - a) / H > 14 * 24 ? t('nt.rangeLong') : a < c0 || b > c1 ? t('nt.rangeOut') : '';
  const zone = mode === 'utc' ? 'UTC' : tzAbbrev(Date.now(), tz);
  return (
    <form className="tl-custom" onSubmit={e => { e.preventDefault(); if (!bad && a != null && b != null) onApply(a, b); }}>
      <label>{t('nt.from')} <input type="datetime-local" value={from} min={toLocalInput(c0, mode, tz)} max={toLocalInput(c1, mode, tz)} onChange={e => setFrom(e.target.value)} /></label>
      <label>{t('nt.to')} <input type="datetime-local" value={to} min={toLocalInput(c0, mode, tz)} max={toLocalInput(c1, mode, tz)} onChange={e => setTo(e.target.value)} /></label>
      <span className="muted small">{zone}</span>
      <button type="submit" className="btn btn-sm tl-apply" disabled={!!bad}>{t('nt.apply')}</button>
      <button type="button" className="btn btn-sm btn-quiet" onClick={onClose}>{t('nt.cancel')}</button>
      {bad && <span className="small warn-text">{bad}</span>}
    </form>
  );
}

function SourceBanner({ feed, scope, demo, focused }: { feed: NotamFeed; scope: string[]; demo: boolean; focused: boolean }) {
  const t = useT();
  const prefs = usePersist(s => s.prefs);
  const alerts = usePersist(s => s.alerts);
  const setUi = useLive(s => s.setUi);
  const mode = prefs.timeMode;
  const tz = mode === 'utc' ? 'UTC' : prefs.homeTz;
  const times = scope.map(a => feed.perSite[a]).filter(s => s?.ok && s.fetchedAt).map(s => Date.parse(s!.fetchedAt!));
  const oldest = times.length ? Math.min(...times) : null;
  const failed = scope.filter(a => feed.perSite[a] && !feed.perSite[a].ok).length;
  const removed = alerts.filter(a => a.kind === 'notam-removed' && scope.includes(a.icao)).length;
  const fixture = demo || (feed as NotamFeed & { fixture?: boolean }).fixture === true;
  return (
    <div className={`tl-src${fixture ? ' demo' : ''}`} role="status">
      <b>{fixture ? t('nt.src.demo') : 'CFPS'}</b>
      {!fixture && <span>{t('nt.src.cfps')}</span>}
      {oldest != null && <span>{t('nt.src.checked', { t: `${clock(oldest, mode, tz)}${mode === 'local' ? ` ${tzAbbrev(oldest, tz)}` : ''}` })}</span>}
      <span>{prefs.refreshSec > 0 ? t('nt.src.refresh', { n: Math.max(1, Math.round(prefs.refreshSec / 60)) }) : t('nt.src.manual')}</span>
      {failed > 0 && <span className="warn-text">{t('nt.src.failed', { n: failed })}</span>}
      {removed > 0 && <span className="warn-text">{t('nt.src.removed', { n: removed })} {!focused && <button type="button" className="linkish" onClick={() => setUi({ modal: 'alerts' })}>{t('nt.src.review')}</button>}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- panel

export function NotamPanel({ views, focusIcao }: { views: AirportView[]; focusIcao?: string }) {
  const t = useT();
  // The regular chart stays mounted while an airport is open. Neither panning
  // nor changing a filter in the airport view should disturb that chart.
  const [timeline] = useState(() => createStore<TimelineView>(() => ({ start: 0, span: 48, at: null })));
  const saved = usePersist(s => s.prefs);
  const save = usePersist(s => s.patchPrefs);
  const [local, setLocal] = useState<Partial<Prefs>>({ notamCollapsed: [] });
  const prefs = focusIcao ? { ...saved, ...local } : saved;
  const patch = useCallback((change: Partial<Prefs>) => {
    if (focusIcao) setLocal(prev => ({ ...prev, ...change }));
    else save(change);
  }, [focusIcao, save]);
  const diagramId = focusIcao ? 'focus-notam-diagram-view' : 'notam-diagram-view';
  const feedState = useLive(s => s.feeds.notam);
  const sourceFeed = feedState.data as NotamFeed | null;
  const setUi = useLive(s => s.setUi);
  const [bucket, setBucket] = useState(() => Math.floor(Date.now() / MINUTE));
  useEffect(() => { const id = setInterval(() => setBucket(Math.floor(Date.now() / MINUTE)), 30_000); return () => clearInterval(id); }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => Date.now(), [bucket, sourceFeed]);
  const feed = useMemo(() => sourceFeed && ({ ...sourceFeed, notams: sourceFeed.notams.map(n => atEstimatedEnd(n, now)) }), [sourceFeed, now]);
  const mode = prefs.timeMode;
  const axisTz = mode === 'utc' ? 'UTC' : prefs.homeTz;
  const todayKey = dayKey(now, mode, axisTz);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const [c0, c1] = useMemo(() => canvasBounds(now, mode, axisTz), [todayKey, mode, axisTz]);
  const range = prefs.notamWindow;
  const span = spanHours(range, prefs.notamSpanH);
  const presetOf = useCallback((r: TimelineRange, at: number) => presetStart(r === 'custom' ? '6h' : r, at, mode, axisTz), [mode, axisTz]);
  const preset = presetOf(range, now);
  const rows: RowsMode = prefs.notamRows === 'compact' ? 'compact' : 'notam';

  // ---- size: the visible track always shows exactly one range
  const scroller = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    setBoxW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const lw = boxW > 0 && boxW < 720 ? 172 : rows === 'compact' ? 196 : 264;
  const trackW = Math.max(80, (boxW || 1100) - lw);
  const pxh = trackW / span;

  // ---- position
  const startRef = useRef(clampStart(preset, span, c0, c1));
  const [settled, setSettled] = useState(startRef.current);
  const [pos, setPos] = useState(0);
  const expectLeft = useRef<number | null>(null);
  const goTo = useCallback((s: number, spanH: number, moveInspection = true) => {
    const c = clampStart(s, spanH, c0, c1);
    startRef.current = c;
    moveView(timeline, c, spanH, moveInspection && prefs.notamDiagram);
    setSettled(c);
    setPos(p => p + 1);
  }, [timeline, c0, c1, prefs.notamDiagram]);
  const hasChart = feed != null;
  useLayoutEffect(() => {
    const sc = scroller.current;
    const s = clampStart(startRef.current, span, c0, c1);
    startRef.current = s;
    moveView(timeline, s, span, false);
    setSettled(s);
    if (!sc) return;
    const left = ((s - c0) / H) * pxh;
    expectLeft.current = Math.round(left);
    sc.scrollLeft = left;
  }, [timeline, pos, pxh, c0, c1, span, hasChart]);

  // follow the clock while the view sits on its preset (e.g. "Next 6 hours" moves on each hour)
  const lastPreset = useRef(preset);
  useEffect(() => {
    const prev = lastPreset.current;
    lastPreset.current = preset;
    if (prev !== preset && range !== 'custom' && Math.abs(startRef.current - prev) <= viewTol(pxh)) goTo(preset, span, false);
  }, [preset, range, pxh, span, goTo]);

  const raf = useRef(0);
  const settleT = useRef(0);
  const onScroll = useCallback(() => {
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      const sc = scroller.current;
      if (!sc) return;
      if (expectLeft.current != null && Math.abs(sc.scrollLeft - expectLeft.current) <= 1) return; // our own positioning
      expectLeft.current = null;
      const s = clampStart(c0 + (sc.scrollLeft / pxh) * H, span, c0, c1);
      startRef.current = s;
      moveView(timeline, s, span, prefs.notamDiagram);
      window.clearTimeout(settleT.current);
      const left = sc.scrollLeft;
      settleT.current = window.setTimeout(() => {
        // A delayed animation frame must not rebuild the chart midway through a swipe.
        if (!raf.current && sc.scrollLeft === left) setSettled(startRef.current);
      }, 180);
    });
  }, [timeline, c0, c1, pxh, span, prefs.notamDiagram]);
  useEffect(() => () => { cancelAnimationFrame(raf.current); window.clearTimeout(settleT.current); }, []);

  // mouse drag to pan (touch and trackpads pan natively)
  const drag = useRef<{ x: number; y: number; sl: number; st: number; moved: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || !scroller.current) return;
    if ((e.target as HTMLElement).closest('.tl-glabel, .tl-label, .tl-selection, .tl-selection-handle')) return;
    drag.current = { x: e.clientX, y: e.clientY, sl: scroller.current.scrollLeft, st: scroller.current.scrollTop, moved: false };
    const move = (ev: PointerEvent) => {
      const d = drag.current, sc = scroller.current;
      if (!d || !sc) return;
      const dx = ev.clientX - d.x, dy = ev.clientY - d.y;
      if (!d.moved && Math.hypot(dx, dy) < 5) return;
      d.moved = true;
      sc.classList.add('dragging');
      sc.scrollLeft = d.sl - dx;
      sc.scrollTop = d.st - dy;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      scroller.current?.classList.remove('dragging');
      if (drag.current?.moved) {
        const stop = (ev: Event) => { ev.stopPropagation(); ev.preventDefault(); };
        window.addEventListener('click', stop, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 0);
      }
      drag.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // ---- data
  const scopeAirports = focusIcao ? [focusIcao] : prefs.notamScope === 'selected' && prefs.selected ? [prefs.selected] : activeAirports(prefs);
  const scopeKey = scopeAirports.join();
  const diagramViews = views.filter(v => v.ap && scopeAirports.includes(v.icao));
  const vEnd = settled + span * H;
  // Temporary search narrows the current timeline. Saved categories, scope and diagram stay intact.
  const fr = prefs.lang === 'fr';
  const [query, setQuery] = useState('');
  const [surface, setSurface] = useState(false);
  const [activeOnly, setActiveOnly] = useState(false);
  const needle = searchTerms(query);
  const narrowed = !!needle || surface || activeOnly;
  const clearSearch = () => { setQuery(''); setSurface(false); setActiveOnly(false); };
  const { filtered, inView, hidden, counts, matches } = useMemo(() => {
    const scoped = (feed?.notams ?? []).filter(n => scopeAirports.includes(n.queriedFor) && liveIntervals(n, now).length > 0);
    const enabled = scoped.filter(n => prefs.notamFilters[n.category] && prefs.notamRelations[n.relation]);
    const terms = needle.split(/\s+/).filter(Boolean);
    const filtered = enabled.filter(n =>
      (!surface || ['RWY_CLOSURE', 'RWY_PARTIAL', 'RWY', 'TWY'].includes(n.category)) &&
      (!activeOnly || isActiveAt(n, now)) && matchesNotice(n, terms));
    const scopedIn = scoped.filter(n => inRange(n, settled, vEnd, now));
    const inView = filtered.filter(n => inRange(n, settled, vEnd, now));
    const counts = Object.fromEntries(NOTAM_CATS.map(c => [c, scopedIn.filter(n => n.category === c).length])) as Record<NotamCategory, number>;
    const hidden = scopedIn.filter(n => !prefs.notamFilters[n.category] || !prefs.notamRelations[n.relation]).length;
    const matches = new Set(inView.map(n => n.id)).size;
    return { filtered, inView, hidden, counts, matches };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, now, settled, vEnd, scopeKey, prefs.notamFilters, prefs.notamRelations, needle, surface, activeOnly]);

  const groups = useMemo(() => buildGroups(inView, scopeAirports, c0, c1, ms => ((ms - c0) / H) * pxh, mode, prefs.homeTz, c => translate(prefs.lang, `nt.cat.${c}`), rows, now, vEnd),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [inView, scopeKey, c0, c1, pxh, mode, prefs.homeTz, prefs.lang, rows, now, vEnd]);

  const transitions = useMemo(() => {
    const at = Date.now();
    const ev: Array<{ at: number; n: Notam; kind: 'start' | 'end' }> = [];
    const seen = new Set<string>();
    for (const n of filtered) {
      if (seen.has(n.id + n.queriedFor)) continue;
      seen.add(n.id + n.queriedFor);
      for (const iv of n.intervals) {
        const s = Date.parse(iv.start), e = iv.end ? Date.parse(iv.end) : null;
        if (s > at && s < vEnd) ev.push({ at: s, n, kind: 'start' });
        if (e && e > at && e < vEnd) ev.push({ at: e, n, kind: 'end' });
      }
    }
    return ev.filter(e => ['RWY_CLOSURE', 'RWY_PARTIAL', 'RWY', 'TWY', 'NAV'].includes(e.n.category)).sort((a, b) => a.at - b.at).slice(0, 40);
  }, [filtered, vEnd]);

  const openNotam = useMemo(() => (id: string) => useLive.getState().setUi({ drawer: { kind: 'notam', id } }), []);
  useLayoutEffect(() => {
    // An airport far down a long chart may no longer be in the results.
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [needle, surface, activeOnly, scopeKey]);
  const collapsed = prefs.notamCollapsed;
  const onToggle = useCallback((key: string) => {
    patch({ notamCollapsed: collapsed.includes(key) ? collapsed.filter(k => k !== key) : [...collapsed, key] });
  }, [collapsed, patch]);
  const catKey = views.map(v => `${v.icao}:${v.metar?.cat.cat ?? ''}`).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cats = useMemo(() => Object.fromEntries(views.map(v => [v.icao, v.metar?.cat.cat ?? null])) as Record<string, FlightCat | null>, [catKey]);
  const jumpTo = (key: string) => {
    const sc = scroller.current;
    const el = sc?.querySelector<HTMLElement>(`[data-g="${key}"]`);
    if (!sc || !el) return;
    if (collapsed.includes(key)) onToggle(key);
    sc.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    sc.scrollTo({ top: el.offsetTop, behavior: 'smooth' }); // offsetTop is relative to the chart body, just under the sticky axis
  };
  const toggleCat = (c: NotamCategory) => patch({ notamFilters: { ...prefs.notamFilters, [c]: !prefs.notamFilters[c] } });
  const activeRwyClosures = inView.filter(n => n.category === 'RWY_CLOSURE' && isActiveAt(n, Date.now())).length;

  const [customOpen, setCustomOpen] = useState(false);
  // the category chips are also the colour legend: open on wide screens, folded on phones
  const [filtersOpen, setFiltersOpen] = useState(() => prefs.experience === 'advanced' && window.innerWidth >= 900);
  useEffect(() => { setFiltersOpen(prefs.experience === 'advanced' && window.innerWidth >= 900); }, [prefs.experience]);
  const pickRange = (r: TimelineRange) => {
    if (r === 'custom') { setCustomOpen(true); return; }
    setCustomOpen(false);
    patch({ notamWindow: r });
    goTo(presetOf(r, Date.now()), SPAN_H[r]);
  };
  const stepBy = (dir: number) => goTo(startRef.current + dir * span * H, span);
  const toToday = () => goTo(presetOf(range, Date.now()), span);
  const toNow = () => {
    timeline.setState({ at: null });
    goTo(presetOf(range, Date.now()), span, false);
  };
  const toggleDiagram = () => {
    if (!prefs.notamDiagram) inspectAt(timeline, Math.max(Date.now(), startRef.current));
    patch({ notamDiagram: !prefs.notamDiagram });
  };
  const zone = mode === 'utc' ? 'UTC' : tzAbbrev(now, axisTz, prefs.lang === 'fr' ? 'fr-CA' : 'en-CA');

  return (
    <TimelineContext.Provider value={timeline}>
    <Panel id={focusIcao ? 'focus-notams' : 'notams'} className="ntpanel" fold foldOn={rows === 'compact' || prefs.notamDiagram || (!focusIcao && prefs.notamScope === 'selected')}
      title={<>{t('nt.title')} {feed && <InViewCount list={filtered} now={now} />}</>}
      sub={<RangeLabel range={range} preset={preset} pxh={pxh} mode={mode} tz={axisTz} lang={prefs.lang} />}
      actions={
        <>
          <div className="tl-nav keep" role="group" aria-label={t('nt.rangeLbl')}>
            <button className="btn btn-sm tl-step" onClick={() => stepBy(-1)} title={t('nt.prev')} aria-label={t('nt.prev')}><Icon.back /></button>
            <button className="btn btn-sm" onClick={toToday}>{t('nt.today')}</button>
            <button className="btn btn-sm tl-step" onClick={() => stepBy(1)} title={t('nt.next')} aria-label={t('nt.next')}><Icon.chevron /></button>
            <RangeSelect range={range} preset={preset} pxh={pxh} onPick={pickRange} />
            <button className={`icon-btn tl-cal${customOpen ? ' on' : ''}`} onClick={() => setCustomOpen(o => !o)} aria-pressed={customOpen} title={t('nt.pick')} aria-label={t('nt.pick')}><Icon.calendar /></button>
          </div>
          <button type="button" className={`btn btn-sm${prefs.notamDiagram ? ' on' : ''}`} aria-pressed={prefs.notamDiagram} aria-expanded={prefs.notamDiagram}
            aria-controls={diagramId} onClick={toggleDiagram} data-nt-diagram-toggle>{t('nt.diagram.toggle')}</button>
          <Seg label={t('nt.rows')} small value={rows} onChange={v => patch({ notamRows: v })} options={[{ v: 'notam', label: t('nt.rows.notam') }, { v: 'compact', label: t('nt.rows.compact') }]} />
          {!focusIcao && <Seg label={t('side.scope')} small value={prefs.notamScope} onChange={v => patch({ notamScope: v })} options={[{ v: 'all', label: t('nt.scope.all') }, { v: 'selected', label: `${t('nt.scope.sel')} (${prefs.selected})` }]} />}
        </>
      }>
      {customOpen && (
        <CustomRange mode={mode} tz={axisTz} c0={c0} c1={c1} onClose={() => setCustomOpen(false)}
          onApply={(a, b) => { const h = clampSpan((b - a) / H); patch({ notamWindow: 'custom', notamSpanH: h }); goTo(a, h); setCustomOpen(false); }} />
      )}
      <div className="nt-tools">
        <label className="nt-search">
          <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
            <circle cx="8.6" cy="8.6" r="5.8"/><path d="m13 13 4.2 4.2"/>
          </svg>
          <input type="search" value={query} spellCheck={false} autoComplete="off" maxLength={120}
            aria-label={fr ? 'Rechercher dans la chronologie' : 'Search the timeline'}
            placeholder={fr ? 'Aéroport, piste, identifiant ou texte' : 'Airport, runway, NOTAM ID or text'}
            onChange={e => setQuery(e.target.value)} />
        </label>
        <button className="btn btn-sm nt-quick" aria-pressed={activeOnly} onClick={() => setActiveOnly(!activeOnly)}>
          {fr ? 'Actifs maintenant' : 'Active now'}
        </button>
        <button className="btn btn-sm nt-quick" aria-pressed={surface} onClick={() => setSurface(!surface)}>RWY / TWY</button>
        <button className={`btn btn-sm nt-ftoggle${filtersOpen ? ' on' : ''}`} aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)}>
          <svg viewBox="0 0 16 16" aria-hidden width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <path d="M1 3h14M4 8h8M6.5 13h3"/>
          </svg>
          {t('nt.filters')}{hidden > 0 ? ` · ${t('nt.nHidden', { n: hidden })}` : ''}
        </button>
      </div>
      {narrowed && <div className="nt-search-info">
        <span role="status">{fr ? `Chronologie filtrée · ${matches} avis dans la période` : `Filtered timeline · ${matches} in range`}
          {prefs.notamDiagram && (fr ? ' · Plan non filtré' : ' · Diagram unchanged')}</span>
        <button className="linkish" onClick={clearSearch}>{fr ? 'Effacer la recherche' : 'Clear search'} <Icon.x /></button>
      </div>}
      {filtersOpen && <div className="filters" role="group" aria-label={t('nt.filters')}>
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
          <span className="hidden-note">{t('nt.hidden', { n: hidden })} <button className="linkish" onClick={() => { clearSearch(); patch({ notamFilters: Object.fromEntries(NOTAM_CATS.map(c => [c, true])) as Record<NotamCategory, boolean>, notamRelations: { AD: true, FIR: true, AREA: true } }); }}>{t('nt.showAll')}</button></span>
        )}
      </div>}
      {feed && <SourceBanner feed={feed} scope={scopeAirports} demo={prefs.demo} focused={!!focusIcao} />}
      {feedState.error && <p className="note warn">{feedState.lastOk ? t('refresh.failed', { t: new Date(feedState.lastOk).toISOString().slice(11, 16).replace(':', '') + 'Z' }) : t('refresh.failedNoneLong')} ({feedState.error === SOURCES_DOWN ? t('feed.down') : feedState.error})</p>}
      {feed && Object.entries(feed.perSite).filter(([k, s]) => !s.ok && scopeAirports.includes(k)).length > 0 && (
        <p className="note warn small" data-nt-failed>{Object.entries(feed.perSite).filter(([k, s]) => !s.ok && scopeAirports.includes(k)).map(([k, s]) => `${k}: ${s.error}${s.fetchedAt ? ` (${t('nt.kept', { t: new Date(s.fetchedAt).toISOString().slice(11, 16).replace(':', '') + 'Z' })})` : ''}`).join(' · ')}</p>
      )}
      {groups.length > 1 && (
        <div className="tl-jump" role="navigation" aria-label={t('nt.jump')}>
          <select className="tl-jump-select" aria-label={t('nt.jump')} value="" onChange={e => jumpTo(e.target.value)}>
            <option value="" disabled>{t('nt.jump')}…</option>
            {groups.map(g => <option key={g.key} value={g.key}>
              {g.title} · {t('nt.gCount', { n: g.count })}{g.closedNow.length ? ' · RWY CLSD' : ''}
            </option>)}
          </select>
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
      <div className={`tl-workspace${prefs.notamDiagram ? ' has-diagram' : ''}`}>
        {prefs.notamDiagram && <TimelineScrubber mode={mode} tz={axisTz} lang={prefs.lang} onNow={toNow} />}
        {prefs.notamDiagram && <TimelineDiagram diagramId={diagramId} focusIcao={focusIcao} views={diagramViews} feed={feed} mode={mode} tz={axisTz} lang={prefs.lang} onOpenNotam={openNotam} />}
        <div className="tl-chart-pane">
          <div className="tl-scroll" ref={scroller} tabIndex={0} aria-label={t('nt.title')} onScroll={onScroll} onPointerDown={onPointerDown}
            style={{ ['--lw' as string]: `${lw}px`, ['--trackw' as string]: `${trackW}px` }}>
            {feed ? (
              <div className="tl-wrap">
                <Chart groups={groups} c0={c0} c1={c1} pxh={pxh} lw={lw} vx={((settled - c0) / H) * pxh} vw={trackW} mode={mode} axisTz={axisTz} lang={prefs.lang} onOpen={openNotam}
                  collapsed={collapsed} onToggle={onToggle} cats={cats} rows={rows} now={now} inspect={prefs.notamDiagram} emptyMsg={t(feedState.error || scopeAirports.some(a => !feed.perSite[a]?.ok) ? 'nt.incomplete' : 'nt.emptyView')} />
              </div>
            ) : <p className="empty">{t(!scopeAirports.length ? 'side.noneMonitored' : feedState.error ? 'nt.incomplete' : 'loading')}</p>}
          </div>
          {feed && (() => {
            const empty = scopeAirports.filter(a => !groups.some(g => g.key === a) && feed.perSite[a]?.ok !== false);
            return empty.length > 0 && groups.length > 0 ? <p className="tl-empty small">{t('nt.noneFor', { x: empty.join(' · ') })}</p> : null;
          })()}
          <div className="tl-foot small muted">
            <span className="lgi"><i className="lg now" aria-hidden /> {t('nt.lg.now')}</span>
            <span>{zone} · {t('nt.lg.mid')}</span>
            <span className="lgi"><i className="lg est" aria-hidden /> {t('nt.lg.est')}</span>
            <span className="lgi"><i className="lg unparsed" aria-hidden /> {t('nt.lg.unparsed')}</span>
            {activeRwyClosures > 0 && <span>{t('nt.cat.RWY_CLOSURE')}: {activeRwyClosures}</span>}
            <span className="jsp" />
            <span>{t('nt.lg.past')} · {t('nt.lg.tap')}</span>
            <span className="lg-swipe">⇔ {t('nt.lg.swipe')}</span>
            {mode === 'local' && <span>{t('nt.localNote', { tz: prefs.homeTz })}</span>}
          </div>
        </div>
      </div>
      <details className="disc" open={prefs.showTransitions} onToggle={e => patch({ showTransitions: (e.currentTarget as HTMLDetailsElement).open })}>
        <summary><Icon.chevron />{t('nt.transitions')} <span className="muted">({transitions.length})</span></summary>
        <div className="disc-b">
          <ul className="transitions">
            {transitions.map((e, i) => {
              const tz = mode === 'utc' ? 'UTC' : airportTz(e.n.queriedFor);
              return (
                <li key={i}>
                  <span className="mono when">{relClock(e.at, Date.now(), mode, tz, prefs.lang)}</span>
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
    </TimelineContext.Provider>
  );
}
