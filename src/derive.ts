import { restrictionTag } from './restriction';
// Per-airport view model: joins weather, the selected arrival ATIS, runway geometry and NOTAMs.
import { blocks, ilsImpacts, type IlsImpact } from '../shared/ils';
import { procNotams, type ProcNotam } from '../shared/procNotam';
import { useEffect, useMemo, useState } from 'react';
import { arrivalRunways, departureRunways } from '../shared/atis';
import { airportRestriction, needsVerification, atEstimatedEnd, isActiveAt } from '../shared/notam';
import { parseRvr, worstBand, type Rvr } from '../shared/rvr';
import { ageMinutes } from '../shared/tz';
import type { AtisBulletin, Metar, Notam, RscReport, Taf } from '../shared/types';
import { checkRunwayWind, guessCondition, hasTailwind, limitsFor, lowVisMet, maxCross, runwayWind, worseStatus, type CondGuess, type LimitCtx, type LimitSettings, type LimitStatus, type RunwayWind, type SurfaceCond, type WindCheck } from '../shared/wind';
import { rvrFtFor } from '../shared/rvr';
import { loadXwRules, useXwRules } from './xwRules';
import { allEnds, findEnd, getAirport, type Airport } from './airports';
import { selectionFor, type AtisFeed, type NotamFeed } from './api';
import { activeAirports, useLive, usePersist, type Alert } from './store';

export interface StationWxView {
  metar: Metar | null; metarSource: string | null; taf: Taf | null; tafSource: string | null;
  recent: Array<{ raw: string; time: string; source: string }>; alternates: Array<{ kind: string; source: string; raw: string; time: string }>; errors: string[];
}

export type Attention = { code: 'IFR' | 'LIFR' | 'XW' | 'TW' | 'CLSD' | 'CFG' | 'STALE' | 'NOATIS' | 'GUST' | 'POSS_XW' | 'POSS_TW' | 'CAT23' | 'RVR1' | 'RVR2' | 'TS' | 'FZ' | 'NOTAM' | 'NONOTAM' | 'DATA' | 'ILS' | 'ADCLSD' | 'ADRESTR' | 'ADVERIFY' | 'SNOW' | 'LVP' | 'WXUNK'; level: 'info' | 'warn' | 'crit'; detail?: string; detailFr?: string; notamId?: string };

export interface AirportView {
  icao: string;
  ap: Airport | null;
  tz: string;
  wx: StationWxView | null;
  metar: Metar | null;
  metarAge: number | null;
  metarStale: boolean;
  taf: Taf | null;
  tafExpired: boolean;
  atis: AtisBulletin | null;
  atisReason: string;
  atisConsidered: ReturnType<typeof selectionFor>['considered'];
  atisAge: number | null;
  atisStale: boolean;
  arr: string[];
  dep: string[];
  inUse: string[];
  /** RVR groups of the METAR, decoded (runways in use first) */
  rvr: Rvr[];
  rsc: RscReport[];
  winds: RunwayWind[];
  windsInUse: boolean;
  worstXw: RunwayWind | null;
  tail: RunwayWind[];
  closuresNow: Notam[];
  /** every runway-closure NOTAM for the airport (to judge another time than now) */
  closures: Notam[];
  airportClosures: Notam[];
  /** runway and taxiway NOTAMs of the airport (closures and restrictions), for the airport diagram */
  movement: Notam[];
  /** ILS / CAT II-III / low-visibility support items out of service per the aerodrome NOTAMs (1.44), any time */
  ils: IlsImpact[];
  /** SID / STAR NOTAMs of the aerodrome (1.45) */
  procNotams: ProcNotam[];
  nextClosure: { n: Notam; start: string; end: string | null } | null;
  /** the NOTAMs of this airport could not be retrieved at the last refresh (1.55): the source's error, and when the
   *  ones still shown were received (null = none are shown: closures are not known) */
  notamIssue: { error: string; since: string | null } | null;
  restrictions: number;
  attention: Attention[];
  /** the first answer has not come yet: an empty card is being loaded, it is not out of date */
  pending: boolean;
  unknownRunways: string[];
  alerts: Alert[];
  atisErrors: Record<string, string>;
  atisNotes: Record<string, string>;
  /** runway wind limits for this airport (global values with the airport's own on top) */
  limits: LimitSettings;
  /** surface condition chosen by the user in the calculator (absent = automatic per runway) */
  condOverride: SurfaceCond | null;
  /** limit checks for the runways in `winds` (in use when known, otherwise every end) */
  assess: WindAssessment;
  /** worst limit status over the runways in use ('unknown' when no runway in use is known) */
  windStatus: LimitStatus;
}

export interface WindAssessment { checks: WindCheck[]; status: LimitStatus; worstCross: WindCheck | null; worstTail: WindCheck | null }

const RANK: Record<LimitStatus, number> = { unknown: 0, ok: 1, near: 2, over: 3 };

/** Both end identifiers of the physical runway an end belongs to (RSC is reported on one end only). */
export const runwayEndIds = (ap: Airport | null, id: string) => findEnd(ap, id)?.runway.ends.map(e => e.id) ?? [id];

/** Surface condition for one runway end: the user's choice, or the stricter of RSC and present precipitation. */
export function condFor(v: { ap: Airport | null; rsc: RscReport[]; metar: Metar | null }, id: string, override: SurfaceCond | null): CondGuess & { manual: boolean } {
  const auto = guessCondition(v.rsc, runwayEndIds(v.ap, id), v.metar?.wx ?? []);
  return override ? { cond: override, from: auto.from, detail: auto.detail, manual: true } : { ...auto, manual: false };
}

/** Surface condition of one runway end with what else the criteria look at: the low-visibility clause (METAR
 *  visibility and the RVR reported for that runway; `visSm` replaces the METAR's at a forecast time, where no RVR is
 *  known) and trace-depth contamination (from the RSC, not when the surface was chosen by hand). */
export function condCtx(v: { ap: Airport | null; rsc: RscReport[]; metar: Metar | null }, id: string, override: SurfaceCond | null, limits: LimitSettings, visSm?: number | null): { g: CondGuess & { manual: boolean }; ctx: LimitCtx } {
  const g = condFor(v, id, override);
  const forecast = visSm !== undefined;
  const vis = forecast ? visSm : v.metar?.vis?.sm ?? null;
  const rvr = forecast || !v.metar ? null : rvrFtFor(v.metar.rvr ?? [], runwayEndIds(v.ap, id));
  return { g, ctx: { lowVis: lowVisMet(limits.lowVis, vis, rvr), trace: !g.manual && g.trace === true } };
}

/** Judges each runway's components against the limits and picks the worst crosswind and tailwind cases. */
export function assessWinds(winds: RunwayWind[], v: { ap: Airport | null; rsc: RscReport[]; metar: Metar | null }, limits: LimitSettings, override: SurfaceCond | null): WindAssessment {
  const checks = winds.map(w => { const { g, ctx } = condCtx(v, w.runway, override, limits); return checkRunwayWind(w, limits, g.cond, ctx); });
  const pick = (k: 'cross' | 'tail') => {
    let best: WindCheck | null = null;
    for (const c of checks) {
      const a = c[k], b = best?.[k];
      const val = (x: typeof a) => x.value ?? x.worst ?? -1;
      if (!b || RANK[a.status] > RANK[b.status] || (RANK[a.status] === RANK[b.status] && val(a) > val(b))) best = c;
    }
    return best;
  };
  return { checks, status: checks.reduce<LimitStatus>((s, c) => worseStatus(s, c.status), 'unknown'), worstCross: pick('cross'), worstTail: pick('tail') };
}

export function buildAirportView(icao: string, opts: {
  wx: Record<string, StationWxView> | null; atis: AtisFeed | null; notam: NotamFeed | null; alerts: Alert[];
  staleMetarMin: number; staleAtisMin: number; now: number;
  limits: LimitSettings; condOverride?: SurfaceCond | null;
  /** nothing has come yet from the weather and ATIS feeds, and nothing has failed: the first load, or a locked session */
  pending?: boolean;
}): AirportView {
  const ap = getAirport(icao);
  const tz = ap?.tz ?? 'UTC';
  const wx = opts.wx?.[icao] ?? null;
  const metar = wx?.metar ?? null;
  const metarAge = ageMinutes(metar?.time, opts.now);
  const metarStale = metarAge == null || metarAge > opts.staleMetarMin;
  const taf = wx?.taf && !wx.taf.cancelled ? wx.taf : null; // a cancelled TAF forecasts nothing
  const tafExpired = Boolean(taf && Date.parse(taf.validTo) <= opts.now);
  const sel = selectionFor(icao, opts.atis);
  const atis = sel.selected;
  const atisAge = ageMinutes(atis?.broadcastTime, opts.now);
  const atisStale = atis == null || atisAge == null || atisAge > opts.staleAtisMin;
  const arr = atis ? arrivalRunways(atis) : [];
  const dep = atis ? departureRunways(atis) : [];
  const inUse = [...new Set([...arr, ...dep])];
  // Sanity check against the runway database: a runway that does not exist here signals bad or misattributed data.
  const unknownRunways = ap ? inUse.filter(r => !findEnd(ap, r)) : [];
  const rsc = opts.notam?.rsc?.[icao] ?? [];

  // Wind components: in-use runways when known, otherwise every runway end (clearly labelled as such).
  const ends = inUse.length ? inUse.map(r => ({ id: r, f: findEnd(ap, r) })) : allEnds(ap).map(e => ({ id: e.end.id, f: e }));
  const winds = ends.map(e => runwayWind(metar?.wind ?? null, e.id, e.f?.end.hdgTrue ?? null));
  const worstXw = maxCross(winds.filter(w => w.uncertainty !== 'no-geometry' && w.uncertainty !== 'missing'));
  const tail = winds.filter(hasTailwind);
  const condOverride = opts.condOverride ?? null;
  const assess = assessWinds(winds, { ap, rsc, metar }, opts.limits, condOverride);
  const windStatus: LimitStatus = inUse.length ? assess.status : 'unknown';

  const notams = (opts.notam?.notams ?? []).filter(n => n.locations.includes(icao) && n.relation === 'AD').map(n => atEstimatedEnd(n, opts.now));
  const closures = notams.filter(n => n.category === 'RWY_CLOSURE');
  const closuresNow = closures.filter(n => isActiveAt(n, opts.now));
  let nextClosure: AirportView['nextClosure'] = null;
  for (const n of closures) for (const iv of n.intervals) {
    if (Date.parse(iv.start) > opts.now && (!nextClosure || iv.start < nextClosure.start)) nextClosure = { n, start: iv.start, end: iv.end };
  }
  const restrictions = notams.filter(n => ['RWY_PARTIAL', 'RWY', 'TWY', 'NAV'].includes(n.category) && isActiveAt(n, opts.now)).length;
  const ils = ilsImpacts(notams, allEnds(ap).map(e => e.end.id));
  const procN = procNotams(notams);

  const alerts = opts.alerts.filter(a => a.icao === icao);
  const attention: Attention[] = [];
  const cat = metar?.cat.cat;
  if (cat === 'LIFR') attention.push({ code: 'LIFR', level: 'crit' });
  else if (cat === 'IFR') attention.push({ code: 'IFR', level: 'warn' });
  if (atis?.cat23.reported) attention.push({ code: 'CAT23', level: 'crit' });
  // RVR (METAR) on the runways in use, or on every reported runway when the ATIS does not give them: below 2,600 ft
  // is under CAT I (reduced-visibility range), below 1,200 ft the CAT II/III range. Weather only — not a statement of procedures.
  const rvrAll = (metar?.rvr ?? []).map(parseRvr).filter((r): r is Rvr => r != null);
  const rvr = [...rvrAll.filter(r => inUse.includes(r.rwy)), ...rvrAll.filter(r => !inUse.includes(r.rwy))];
  const wr = worstBand(rvrAll, inUse.length && rvrAll.some(r => inUse.includes(r.rwy)) ? inUse : []);
  if (wr.rvr && (wr.band === 'belowCat1' || wr.band === 'belowCat2')) {
    const r = wr.rvr;
    attention.push({ code: wr.band === 'belowCat2' ? 'RVR2' : 'RVR1', level: wr.band === 'belowCat2' ? 'crit' : 'warn', detail: `${r.rwy} ${r.minMod === 'M' ? '<' : ''}${r.min}${r.max != null ? `–${r.max}` : ''} ${r.unit}` });
  }
  // the whole aerodrome closed now: to everyone, or only to some traffic
  const airportClosures = notams.filter(n => airportRestriction(n) === 'full');
  const active = airportClosures.filter(n => isActiveAt(n, opts.now));
  if (active.some(n => n.scheduleParsed && !needsVerification(n))) attention.push({ code: 'ADCLSD', level: 'crit' });
  else if (active.length) attention.push({ code: 'ADVERIFY', level: 'warn' });
  else for (const n of notams) {
    if (airportRestriction(n) === 'partial' && isActiveAt(n, opts.now)) attention.push(restrictionTag(n));
  }
  if (closuresNow.length) attention.push({ code: 'CLSD', level: !atisStale && closuresNow.some(n => n.scheduleParsed && !needsVerification(n) && n.subjects.some(s => s.startsWith('RWY') && s.slice(4).split('/').some(r => inUse.includes(r)))) ? 'crit' : 'warn', detail: closuresNow.flatMap(n => n.subjects.filter(s => s.startsWith('RWY'))).join(', ') });
  // the ILS (or glide path) of an arrival runway in use out now; CAT II/III taken away matters when it is in use or visibility is low
  const ilsNow = ils.filter(x => isActiveAt(x.notam, opts.now) && x.rwys.some(r => arr.includes(r)) && (blocks(x.effect) === 'ils' || ((x.effect === 'cat23' || x.effect === 'cat3') && (atis?.cat23.reported || cat === 'LIFR'))));
  if (ilsNow.length) attention.push({ code: 'ILS', level: atis?.cat23.reported || cat === 'LIFR' ? 'crit' : 'warn', detail: ilsNow.map(x => `${x.item} ${x.rwys.filter(r => arr.includes(r)).join(' ')} ${x.cond}`).join(', ') });
  if (alerts.some(a => a.kind === 'config')) attention.push({ code: 'CFG', level: 'warn' });
  if (alerts.some(a => a.kind.startsWith('notam'))) attention.push({ code: 'NOTAM', level: 'warn' });
  if (metar && (metar.wx.some(w => /TS/.test(w)) || metar.clouds.some(c => c.type === 'CB'))) attention.push({ code: 'TS', level: 'warn' });
  if (metar && metar.wx.some(w => /FZ|PL/.test(w))) attention.push({ code: 'FZ', level: 'warn' });
  const snow = metar?.wx.filter(w => /SN|SG/.test(w) && !w.startsWith('VC')) ?? [];
  if (snow.length) attention.push({ code: 'SNOW', level: 'warn', detail: snow.join(' ') });
  if (atis?.lvp) attention.push({ code: 'LVP', level: 'warn' });
  // fog, snow or an obscured sky with neither visibility nor ceiling reported: no category is not good weather
  if (metar && !metarStale && metar.cat.partial && (metar.cat.cat == null || metar.cat.cat === 'VFR') && (metar.wx.some(w => /FG|SN|FZ|DS|SS/.test(w)) || metar.clouds.some(c => c.cover === 'VV')))
    attention.push({ code: 'WXUNK', level: 'warn' });
  if (!opts.pending && !atis) attention.push({ code: 'NOATIS', level: 'info' });
  // Without a configuration these are possible components, never confirmed exceedances.
  if (!metarStale && metar?.wind && !metar.wind.missing && (metar.wind.gust ?? 0) >= 30)
    attention.push({ code: 'GUST', level: 'warn', detail: metar.wind.gust + ' kt' });
  if (inUse.length || (!opts.pending && !metarStale)) {
    for (const [code, k] of [['XW', 'cross'], ['TW', 'tail']] as const) {
      const c = k === 'cross' ? assess.worstCross : assess.worstTail;
      const x = c?.[k];
      if (c && x && (x.status === 'over' || x.status === 'near')) {
        if (!inUse.length && x.status !== 'over') continue;
        attention.push({ code: inUse.length ? code : code === 'XW' ? 'POSS_XW' : 'POSS_TW',
          level: inUse.length ? (x.status === 'over' ? 'crit' : 'warn') : k === 'tail' ? 'info' : 'warn', detail: `${c.runway} ${x.value != null && x.why !== 'sector' && x.why !== 'vrb' ? x.value : `≤${x.worst}`}/${x.limit} kt` });
      }
    }
  }
  // (before the first answer nothing is out of date yet: it has not been received)
  if (!opts.pending && (metarStale || (atis && atisStale))) attention.push({ code: 'STALE', level: 'warn' });
  // NOTAMs not retrieved: "no closure shown" would otherwise read as "no closure"
  const site = opts.notam?.perSite?.[icao];
  // (a failed airport with a time has NOTAMs from then: the server's last good copy, or the ones Vigie kept)
  const notamIssue = site && !site.ok ? { error: site.error ?? '', since: site.fetchedAt ?? null } : null;
  if (notamIssue) attention.push({ code: 'NONOTAM', level: 'warn', detail: notamIssue.error });
  if (unknownRunways.length) attention.push({ code: 'DATA', level: 'crit', detail: unknownRunways.join(' ') });
  return {
    icao, ap, tz, wx, metar, metarAge, metarStale, taf, tafExpired, atis, atisReason: sel.reason, atisConsidered: sel.considered, atisAge, atisStale,
    arr, dep, inUse, rvr, unknownRunways, rsc, winds, windsInUse: inUse.length > 0, worstXw, tail, closuresNow, closures, airportClosures, movement: notams.filter(n => ['RWY_CLOSURE', 'RWY_PARTIAL', 'RWY', 'TWY'].includes(n.category)), ils, procNotams: procN, nextClosure, notamIssue, restrictions, attention, alerts,
    atisErrors: opts.atis?.stations[icao]?.errors ?? {}, atisNotes: opts.atis?.stations[icao]?.notes ?? {},
    limits: opts.limits, condOverride, assess, windStatus, pending: Boolean(opts.pending),
  };
}

/** Ticks every 30 s so ages and "now" markers stay current without refetching. */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(id); }, [intervalMs]);
  return now;
}

export function useAirportViews(): AirportView[] {
  const wx = useLive(s => s.feeds.wx.data) as { stations: Record<string, StationWxView> } | null;
  const atis = useLive(s => s.feeds.atis.data) as AtisFeed | null;
  const notam = useLive(s => s.feeds.notam.data) as NotamFeed | null;
  const pending = useLive(s => !s.feeds.wx.data && !s.feeds.wx.error && !s.feeds.atis.data && !s.feeds.atis.error);
  const alerts = usePersist(s => s.alerts);
  const manual = usePersist(s => s.manualAtis);
  const prefs = usePersist(s => s.prefs);
  const rwyCond = useLive(s => s.ui.rwyCond);
  const now = useNow();
  // the manual's additions to the crosswind limits (low-visibility clause, trace depth), once the passcode is in
  const xwRules = useXwRules(s => s.rules);
  const authRequired = useLive(s => s.ui.authRequired);
  useEffect(() => { if (!authRequired) loadXwRules(); }, [authRequired]);
  return useMemo(
    () => activeAirports(prefs).map(icao => buildAirportView(icao, {
      wx: wx?.stations ?? null, atis, notam, alerts, staleMetarMin: prefs.staleMetarMin, staleAtisMin: prefs.staleAtisMin, now,
      limits: limitsFor(icao, prefs.windLimits, prefs.windLimitsAp, xwRules), condOverride: rwyCond[icao] ?? null, pending,
    })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wx, atis, notam, pending, alerts, manual, prefs.demo, prefs.airports, prefs.paused, prefs.staleMetarMin, prefs.staleAtisMin, prefs.atisSources, prefs.atisOrder, prefs.windLimits, prefs.windLimitsAp, xwRules, rwyCond, now],
  );
}
