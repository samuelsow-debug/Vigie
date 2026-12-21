import { arrivalRunways, departureRunways, selectArrivalBulletin } from './atis';
import { cptPlanWindows, emptyReviewedOperationalInputs, type ReviewedOperationalInputs, type StaffingPeriod } from './briefingInputs';
import { categorize } from './flightcat';
import { parseMetar } from './metar';
import { airportRestriction, explicitClosedRunways, extractRsc, needsVerification, resolveNotamSet } from './notam';
import { parseTaf } from './taf';
import { addDays, dayKey, shortTime, startOfDay } from './tz';
import type { AtisBulletin, Conditions, Notam } from './types';
import { BRIEFING_HUBS, BRIEFING_ZONES, briefingWeatherPeriods, briefingWindow, conciseAirportWeather,
  type AirportWeatherBrief, type BriefingHub, type BriefingLanguage,
  type OperationalBriefingSource, type WeatherBriefing } from './weatherBriefing';

const MIN = 60_000, HOUR = 60 * MIN, Q = 15 * MIN;
export interface OperationalDemand {
  fetchedAt: string;
  stale: boolean;
  data: { icao: string; updated: string | null; control: string | null;
    rates: Array<{ start: string; aar: number | null }>;
    buckets: Array<{ start: string; total: number }> };
}
export interface OperationalStation {
  bulletins?: AtisBulletin[];
  notams: Notam[];
  notamAvailable: boolean;
  notamStale: boolean;
  notamFetchedAt: string | null;
  notamParseErrors?: number;
  demand?: OperationalDemand;
}
export interface OperationalBriefingInput {
  now: number;
  reference: number;
  planningDay: 'today' | 'tomorrow';
  weather: WeatherBriefing;
  stations: Partial<Record<BriefingHub, OperationalStation>>;
  inputs?: ReviewedOperationalInputs;
}
export type OperationalWeatherRisk = 'convection' | 'winter' | 'low' | 'wind' | 'rain';
export interface CapacityPeriod {
  from: number;
  to: number;
  publishedAar: number | null;
  cptAar: number | null;
  towerLimit: number | null;
  terminalLimit: number | null;
  /** An upper bound from explicit published/planned rates, not a newly declared AAR. */
  planningCeiling: number | null;
  airportClosed: boolean;
  cptConflict: boolean;
  needsAssessment: boolean;
}
export interface OperationalAssessment {
  icao: BriefingHub;
  from: number;
  to: number;
  currentAar: number | null;
  atis: AtisBulletin | null;
  atisStale: boolean;
  demandFresh: boolean;
  notams: Notam[];
  staffing: StaffingPeriod[];
  capacity: CapacityPeriod[];
  demandComparison: { expected: number; compared: number; above: number;
    firstAbove: number | null; peak: { at: number; demand: number; capacity: number } | null };
  weatherRisks: OperationalWeatherRisk[];
  lines: string[];
  warnings: string[];
  sources: OperationalBriefingSource[];
}

const tr = (language: BriefingLanguage, en: string, fr: string) => language === 'fr' ? fr : en;
const finiteTime = (t: number) => Number.isFinite(t) && Number.isFinite(new Date(t).getTime());
const validRate = (r: unknown): r is number => typeof r === 'number' && Number.isFinite(r) && r >= 0 && r <= 500;
const overlaps = (a: number, b: number, c: number, d: number) => a < d && c < b;
const clippedText = (s: string, length: number) => s.length <= length ? s : s.slice(0, length - 1) + '…';
const excerpt = (s: string, n: number) => clippedText(s.replace(/\s+/g, ' ').trim(), n);
const iso = (t: number) => new Date(t).toISOString();
const number = (n: number) => String(Math.round(n * 10) / 10);
const clock = (t: number, icao: BriefingHub) => shortTime(t, 'local', BRIEFING_ZONES[icao]);
const range = (from: number, to: number, icao: BriefingHub) =>
  `${clock(from, icao)}–${clock(to, icao)} local (${shortTime(from, 'utc', 'UTC')}–${shortTime(to, 'utc', 'UTC')}${dayKey(from, 'utc', 'UTC') !== dayKey(to, 'utc', 'UTC') ? ' +1d' : ''})`;

/** Target the following Ottawa calendar day, including an Ottawa evening that
 * already falls on the next UTC date and the eastern DST transitions. */
export function operationalReference(scheduledFor: number, planningDay: 'today' | 'tomorrow'): number {
  if (!finiteTime(scheduledFor)) throw Error('Invalid planning time');
  return planningDay === 'tomorrow'
    ? +addDays(startOfDay(scheduledFor, 'local', 'America/Toronto'), 1, 'local', 'America/Toronto') + 12 * HOUR
    : scheduledFor;
}

function uniqueIndex<T extends { start: string }>(items: T[], step: number): Map<number, T | null> {
  const index = new Map<number, T | null>();
  for (const item of items) {
    const t = Date.parse(item.start);
    if (!finiteTime(t)) continue;
    const boundary = Math.floor(t / step) * step;
    index.set(boundary, t === boundary && !index.has(boundary) ? item : null);
  }
  return index;
}

function weatherRisks(cond: Conditions): OperationalWeatherRisk[] {
  const risks: OperationalWeatherRisk[] = [];
  if (cond.wx.some(w => /TS|FC/.test(w))) risks.push('convection');
  if (cond.wx.some(w => /SN|SG|PL|FZ/.test(w))) risks.push('winter');
  if (['MVFR', 'IFR', 'LIFR'].includes(categorize(cond).cat ?? '')) risks.push('low');
  if (cond.wind && (cond.wind.speed >= 20 || (cond.wind.gust ?? 0) >= 25)) risks.push('wind');
  if (cond.wx.some(w => /RA|DZ/.test(w)) && !risks.includes('winter')) risks.push('rain');
  return risks;
}
function weatherWindows(weather: AirportWeatherBrief, from: number, to: number, now: number) {
  const result: Array<{ from: number; to: number; risks: OperationalWeatherRisk[] }> = [];
  const source = weather.sources.find(s => s.kind === 'TAF');
  const taf = source ? parseTaf(source.raw, new Date(now)) : null;
  if (taf && taf.station === weather.icao && Date.parse(taf.issued) <= now && Date.parse(taf.validTo) > now) {
    for (const p of briefingWeatherPeriods(taf, from, to)) result.push({ from: p.from, to: p.to, risks: weatherRisks(p.cond) });
    // until a BECMG ends, the conditions before it may still apply
    taf.prevailing.forEach((s, i) => {
      const a = Math.max(from, Date.parse(s.from)), b = Math.min(to, Date.parse(s.to));
      if (s.transition && i > 0 && b > a) result.push({ from: a, to: b, risks: weatherRisks(taf.prevailing[i - 1].cond) });
    });
  }
  const latest = weather.sources.find(s => s.kind === 'METAR');
  const metar = latest && !latest.stale ? parseMetar(latest.raw, new Date(now)) : null;
  if (metar && metar.station === weather.icao && Date.parse(metar.time) <= now && now - Date.parse(metar.time) <= 90 * MIN && from <= now && now < to)
    result.push({ from: now, to: Math.min(to, now + Q), risks: weatherRisks(metar) });
  return result;
}

function relevantNotam(n: Notam, icao: BriefingHub, from: number, to: number) {
  if (!n.locations.includes(icao)) return false;
  if (airportRestriction(n)) return activeDuring(n, from, to);
  if (!['RWY_CLOSURE', 'RWY_PARTIAL', 'RWY', 'TWY', 'RSC', 'NAV', 'LIGHTING', 'PROC'].includes(n.category) &&
      !(n.category === 'AD' && /\b(?:AD|AIRPORT|AERODROME)\b.*\b(?:CLSD|CLOSED|RESTRICTED|NOT AVBL)\b/i.test(n.text))) return false;
  // A renamed taxiway or an unrelated UHF frequency is not an AAR restriction.
  if (n.category === 'TWY' && !/\b(?:CLSD|CLOSED|RESTRICT|NOT AVBL|WINGSPAN|WIDTH|NARROW|WORK|WIP)\b/i.test(n.text)) return false;
  if (['NAV', 'LIGHTING'].includes(n.category) && !/\b(?:ILS|LOC|GP|DME|GLIDE|APCH|APPROACH|RNAV|RNP|CAT|ALS|PAPI|RVR|RWY)\b/i.test(n.text)) return false;
  return n.intervals.some(i => overlaps(from, to, Date.parse(i.start), i.end ? Date.parse(i.end) : Infinity));
}
function notamPriority(n: Notam) {
  if (airportRestriction(n) === 'full') return -1;
  if (n.category === 'RWY_CLOSURE') return 0;
  if (n.category === 'RWY_PARTIAL') return 1;
  if (n.category === 'TWY' && /\b(?:CLSD|CLOSED)\b/i.test(n.text)) return 1;
  const priority: Partial<Record<Notam['category'], number>> = { RSC: 2, RWY: 3, AD: 3, NAV: 4, LIGHTING: 4, PROC: 5, TWY: 6 };
  return priority[n.category] ?? 7;
}
function activeDuring(n: Notam, from: number, to: number) {
  return n.intervals.some(i => overlaps(from, to, Date.parse(i.start), i.end ? Date.parse(i.end) : Infinity));
}
function runwayEnds(runways: string[]) {
  const ends = new Set<string>();
  for (const r of runways.flatMap(s => s.replace(/RWY\s*/gi, '').split('/'))) {
    const m = /^(\d{2})([LCR]?)$/.exec(r.trim());
    if (!m) continue;
    ends.add(m[0]);
    const opposite = (Number(m[1]) + 17) % 36 + 1;
    ends.add(String(opposite).padStart(2, '0') + (m[2] === 'L' ? 'R' : m[2] === 'R' ? 'L' : m[2]));
  }
  return ends;
}
function closedEnds(n: Notam) {
  if (n.category !== 'RWY_CLOSURE') return new Set<string>();
  const explicit = explicitClosedRunways(n.text);
  return runwayEnds(explicit.length ? explicit : n.subjects.filter(s => s.startsWith('RWY ')));
}
const namedRunways = (s: string) => s.toUpperCase().split('/').map(r => r.replace(/RWY\s*/g, '').trim()).filter(Boolean);
function coversPeriod(rows: StaffingPeriod[], unit: 'tower' | 'terminal', from: number, to: number) {
  let until = from;
  for (const row of rows.filter(s => s.unit === unit).sort((a, b) => a.from.localeCompare(b.from))) {
    if (Date.parse(row.from) > until) break;
    until = Math.max(until, Date.parse(row.to));
  }
  return until >= to;
}
function sameCapacity(a: CapacityPeriod, b: CapacityPeriod) {
  return a.to === b.from && (['publishedAar', 'cptAar', 'towerLimit', 'terminalLimit', 'planningCeiling', 'airportClosed', 'cptConflict', 'needsAssessment'] as const).every(k => a[k] === b[k]);
}
const sourceLabel = (source: string) => source === 'aeroview' ? 'NC-AeroView' : source === 'arinc' ? 'ARINC' : source;

export function assessAirportOperations(icao: BriefingHub, input: OperationalBriefingInput): OperationalAssessment {
  const { now } = input, lang = input.weather.language;
  const t = (en: string, fr: string) => tr(lang, en, fr);
  const window = briefingWindow(icao, input.reference);
  const from = Math.max(window.from, Math.min(window.end, now)), to = window.end;
  const reviewed = input.inputs ?? emptyReviewedOperationalInputs();
  const station = input.stations[icao];
  const weather = input.weather.airports.find(a => a.icao === icao)!;
  const lines: string[] = [], warnings: string[] = [], sources: OperationalBriefingSource[] = [];
  const warn = (en: string, fr: string) => warnings.push(t(en, fr));
  const selected = selectArrivalBulletin((station?.bulletins ?? []).filter(b => b.station === icao && b.headerStation === icao), { now: new Date(now), staleMin: 90 }).selected;
  const broadcastAt = Date.parse(selected?.broadcastTime ?? ''), retrievedAt = Date.parse(selected?.retrievedAt ?? '');
  const atisStale = !finiteTime(broadcastAt) || broadcastAt > now || now - broadcastAt > 90 * MIN ||
    !finiteTime(retrievedAt) || retrievedAt > now || now - retrievedAt > 90 * MIN;
  const atis = selected;
  const arr = atis ? arrivalRunways(atis) : [], dep = atis ? departureRunways(atis) : [];
  const fresh = (stamp: string | null | undefined) => {
    const at = Date.parse(stamp ?? '');
    return finiteTime(at) && at <= now && now - at <= 10 * MIN;
  };
  const demand = station?.demand;
  const demandFresh = Boolean(demand && demand.data.icao === icao && !demand.stale && fresh(demand.fetchedAt) && fresh(demand.data.updated));
  const rates = uniqueIndex(demandFresh ? demand!.data.rates : [], HOUR);
  const buckets = uniqueIndex(demandFresh ? demand!.data.buckets : [], Q);
  const publishedAt = (at: number) => {
    const rate = rates.get(Math.floor(at / HOUR) * HOUR)?.aar;
    return validRate(rate) ? rate : null;
  };
  const currentAar = publishedAt(now);
  lines.push(`${t('Current reference', 'Référence actuelle')}: ARR ${arr.join('/') || '—'} / DEP ${dep.join('/') || '—'}${atis ? `; ATIS ${atis.letter} ${shortTime(atis.broadcastTime!, 'utc', 'UTC')}${atisStale ? t(' STALE', ' ANCIEN') : ''}` : t('; ATIS unavailable', '; ATIS indisponible')}. ${t('Published AAR', 'AAR publié')}: ${currentAar == null ? t('unavailable', 'indisponible') : `${currentAar}/h`}.`);
  if (atis) sources.push({ icao, kind: 'ATIS', provider: sourceLabel(atis.source), time: atis.broadcastTime, raw: atis.raw, stale: atisStale });
  if (atisStale) warn('No current arrival configuration verified; do not carry a stale ATIS forward.', 'Aucune configuration actuelle d’arrivée vérifiée; ne pas prolonger un ATIS ancien.');
  if (atis?.arrInferred) warn('Arrival runway is inferred from an ATIS approach statement; verify the configuration.', 'Piste d’arrivée déduite de la procédure ATIS; vérifier la configuration.');
  if (input.planningDay === 'tomorrow') lines.push(t('Current AAR, ATIS and METAR are context only; tomorrow requires dated forecast, rate and configuration coverage.', 'AAR, ATIS et METAR actuels fournis à titre de contexte; demain exige des prévisions, taux et configurations datés.'));
  if (demand) sources.push({ icao, kind: 'AADC', provider: 'FAA AADC', time: demand.data.updated, stale: !demandFresh,
    url: `https://www.fly.faa.gov/aadc/`, raw: JSON.stringify({ fetchedAt: demand.fetchedAt, updated: demand.data.updated, control: demand.data.control,
      rates: demand.data.rates.filter(r => overlaps(from, to, Date.parse(r.start), Date.parse(r.start) + HOUR)),
      demand: demand.data.buckets.filter(b => overlaps(from, to, Date.parse(b.start), Date.parse(b.start) + Q)) }, null, 2) });
  if (!demandFresh) warn('Fresh, timestamped AADC rates/demand unavailable; rate gaps remain unknown.', 'Taux/demande AADC récents et horodatés indisponibles; les lacunes restent inconnues.');

  const notams = resolveNotamSet(station?.notams ?? [], new Date(now)).active.filter(n => relevantNotam(n, icao, from, to))
    .sort((a, b) => notamPriority(a) - notamPriority(b) || a.start.localeCompare(b.start));
  const notamFresh = Boolean(station?.notamAvailable && !station.notamStale && station.notamFetchedAt &&
    now - Date.parse(station.notamFetchedAt) >= 0 && now - Date.parse(station.notamFetchedAt) <= 15 * MIN);
  if (!notamFresh) warn('NOTAM retrieval missing or stale; runway/taxiway availability is unverified.', 'NOTAM manquants ou anciens; disponibilité des pistes/voies de circulation non vérifiée.');
  if (station?.notamParseErrors) warn(`${station.notamParseErrors} NOTAM item(s) could not be decoded; check the official list.`, `${station.notamParseErrors} NOTAM non décodé(s); consulter la liste officielle.`);
  if (notams.some(n => !n.scheduleParsed || n.errors.length)) warn('At least one NOTAM schedule/field needs review; its broad validity is a possible constraint, not confirmed continuous activity.', 'Au moins un horaire/champ NOTAM exige vérification; sa validité globale représente une contrainte possible, non une activité continue confirmée.');
  if (notams.length) {
    for (const n of notams.slice(0, 8)) {
      if (n.category === 'RSC') {
        const reports = extractRsc(n);
        if (reports.length) {
          lines.push(`NOTAM ${n.id}: ${reports.map(r => `RSC ${r.rwy} ${r.codes || excerpt(r.desc, 45)}`).join('; ')}. ${t('Reported surface condition; check each runway’s validity in the original.', 'État de surface rapporté; vérifier la validité de chaque piste dans l’original.')}`);
          continue;
        }
      }
      const intervals = n.intervals.filter(i => overlaps(from, to, Date.parse(i.start), i.end ? Date.parse(i.end) : Infinity));
      const when = intervals.slice(0, 2).map(i => range(Math.max(from, Date.parse(i.start)), Math.min(to, i.end ? Date.parse(i.end) : to), icao)).join('; ');
      lines.push(`NOTAM ${n.id} ${when}${!n.scheduleParsed ? t(' (schedule uncertain)', ' (horaire incertain)') : ''}: ${excerpt(lang === 'fr' && n.textFr ? n.textFr : n.text, 240)}${needsVerification(n) ? t(' [after the estimated end, verify]', ' [après la fin estimée, à confirmer]') : n.endEst ? ' [EST]' : ''}`);
    }
    if (notams.length > 8) lines.push(t(`${notams.length - 8} additional relevant NOTAMs; consult the linked official list.`, `${notams.length - 8} autres NOTAM pertinents; consulter la liste officielle liée.`));
  } else if (notamFresh && from < to) lines.push(t('No decoded runway/taxiway or approach restriction overlaps the remaining daytime window.', 'Aucune restriction piste/voie de circulation/approche décodée ne recoupe la période de jour restante.'));
  if (station?.notamAvailable) sources.push({ icao, kind: 'NOTAM', provider: 'NAV CANADA CFPS', time: station.notamFetchedAt,
    url: `https://plan.navcanada.ca/weather/api/alpha/?site=${icao}&alpha=notam`, stale: !notamFresh,
    raw: notams.length ? notams.map(n => `${n.id} | ${n.intervals.map(i => `${i.start} / ${i.end ?? (i.estEnd ? 'EST — verify' : 'PERM')}`).join('; ')}\n${n.raw}`).join('\n\n') : t('No matching decoded restrictions in the analysis window.', 'Aucune restriction décodée correspondante dans la période analysée.') });

  const staffing = reviewed.staffing.filter(s => s.icao === icao && overlaps(from, to, Date.parse(s.from), Date.parse(s.to)));
  const staffingCoverage = (unit: 'tower' | 'terminal', at: number, end: number) => staffing.find(s => s.unit === unit && Date.parse(s.from) <= at && Date.parse(s.to) >= end);
  for (const unit of ['tower', 'terminal'] as const) {
    const entries = staffing.filter(s => s.unit === unit).sort((a, b) => a.from.localeCompare(b.from));
    const label = unit === 'tower' ? 'TWR' : t('Terminal', 'Terminale');
    if (!entries.length && from < to) lines.push(`${label}: ${t('staffing not provided for this planning window.', 'effectifs non fournis pour cette période.')}`);
    for (const row of entries.slice(0, 4)) {
      const status = { adequate: t('adequate reported', 'adéquats déclarés'), limited: t('limited', 'limités'), unavailable: t('unavailable', 'indisponibles'), unknown: t('status unknown', 'statut inconnu') }[row.status];
      lines.push(`${label} ${range(Math.max(from, Date.parse(row.from)), Math.min(to, Date.parse(row.to)), icao)}: ${row.available ?? '?'}/${row.required ?? '?'} ${t('available/required', 'disponibles/requis')}; ${status}${row.aarLimit == null ? '' : `; ${t('explicit AAR limit', 'limite AAR explicite')} ${row.aarLimit}/h`}${row.notes ? ` — ${excerpt(row.notes, 180)}` : ''}.`);
      if (row.status === 'adequate' && row.available != null && row.required != null && row.available < row.required)
        warn(`${label} staffing status conflicts with the entered headcount; reconfirm.`, `Le statut d’effectifs ${label} contredit les nombres saisis; reconfirmer.`);
    }
    if (entries.length > 4) lines.push(`${label}: ${t(`${entries.length - 4} additional effective periods in reviewed inputs.`, `${entries.length - 4} autres périodes dans les données validées.`)}`);
  }
  if (staffing.some(s => now - s.reviewedAt > 24 * HOUR)) warn('Staffing was reviewed more than 24 hours ago; reconfirm the effective plan.', 'Effectifs validés il y a plus de 24 heures; reconfirmer le plan applicable.');
  if (staffing.length) sources.push({ icao, kind: 'STAFFING', provider: [...new Set(staffing.map(s => s.source))].join('; '),
    time: iso(Math.max(...staffing.map(s => s.reviewedAt))), stale: staffing.some(s => now - s.reviewedAt > 24 * HOUR), raw: JSON.stringify(staffing, null, 2) });
  const plans = icao === 'CYYZ' ? reviewed.cpt.filter(p => cptPlanWindows(p).some(w => overlaps(from, to, w.from, w.to))) : [];
  const cpt = plans.flatMap(plan => cptPlanWindows(plan).map(w => ({ ...w, plan })));
  if (icao === 'CYYZ' && from < to) {
    if (!cpt.length) lines.push(t('YYZ CPT: no reviewed, dated plan covers this window.', 'CPT YYZ : aucun plan daté et validé ne couvre cette période.'));
    for (const w of cpt.filter(w => overlaps(from, to, w.from, w.to)).slice(0, 5)) lines.push(
      `CPT ${range(Math.max(from, w.from), Math.min(to, w.to), icao)}: ${w.row.plan} / ${w.row.mode}; AAR ${w.row.aar}, DEP ${w.row.dep}; ARR ${w.row.arrRwy || '?'} / DEP ${w.row.depRwy || '?'} (${t('reviewed plan', 'plan validé')}).`);
    if (cpt.length > 5) lines.push(t('Additional CPT periods are retained in the reviewed plan.', 'Les autres périodes CPT figurent dans le plan validé.'));
    let coveredUntil = from;
    for (const w of [...cpt].sort((a, b) => a.from - b.from)) {
      if (w.from > coveredUntil) break;
      coveredUntil = Math.max(coveredUntil, w.to);
    }
    if (cpt.length && coveredUntil < to) warn('Reviewed CPT coverage is incomplete; outside its dated periods only independently published rates or explicit limits are shown.', 'Couverture CPT validée incomplète; hors de ses périodes datées, seuls les taux publiés indépendamment ou limites explicites sont présentés.');
    if (cpt.some(w => !w.row.arrRwy || !w.row.depRwy)) warn('A reviewed CPT period has an incomplete runway configuration; confirm the planned arrivals and departures.', 'Une période CPT validée présente une configuration de pistes incomplète; confirmer les arrivées et départs prévus.');
    if (plans.some(p => now - p.reviewedAt > 24 * HOUR)) warn('CPT review is more than 24 hours old; reconfirm the plan.', 'Validation CPT de plus de 24 heures; reconfirmer le plan.');
    if (plans.length) sources.push({ icao, kind: 'CPT', provider: [...new Set(plans.map(p => p.source))].join('; '), time: iso(Math.max(...plans.map(p => p.reviewedAt))),
      raw: JSON.stringify(plans, null, 2), stale: plans.some(p => now - p.reviewedAt > 24 * HOUR) });
  }

  const risks = weather ? weatherWindows(weather, from, to, now) : [];
  const weatherRiskSet = [...new Set(risks.flatMap(r => r.risks))];
  const cuts = new Set([from, to]);
  for (let t = Math.ceil(from / HOUR) * HOUR; t < to; t += HOUR) cuts.add(t);
  for (const s of staffing) { cuts.add(Math.max(from, Date.parse(s.from))); cuts.add(Math.min(to, Date.parse(s.to))); }
  for (const w of cpt) if (overlaps(from, to, w.from, w.to)) { cuts.add(Math.max(from, w.from)); cuts.add(Math.min(to, w.to)); }
  for (const n of notams) for (const i of n.intervals) if (overlaps(from, to, Date.parse(i.start), i.end ? Date.parse(i.end) : Infinity)) {
    cuts.add(Math.max(from, Date.parse(i.start))); cuts.add(Math.min(to, i.end ? Date.parse(i.end) : to));
  }
  for (const r of risks) { cuts.add(r.from); cuts.add(r.to); }
  const boundaries = [...cuts].filter(x => from <= x && x <= to).sort((a, b) => a - b);
  const capacity: CapacityPeriod[] = [];
  for (let i = 1; i < boundaries.length; i++) {
    const a = boundaries[i - 1], b = boundaries[i];
    if (a >= b) continue;
    const tower = staffingCoverage('tower', a, b), terminal = staffingCoverage('terminal', a, b);
    const cp = cpt.find(w => w.from <= a && w.to >= b);
    const notices = notams.filter(n => activeDuring(n, a, b));
    const runwayConflict = cp && notices.some(n => [...closedEnds(n)].some(r => [...namedRunways(cp.row.arrRwy), ...namedRunways(cp.row.depRwy)].includes(r)));
    const currentMismatch = cp && !atisStale && a <= now && now < b && (
      cp.row.arrRwy && arr.length && namedRunways(cp.row.arrRwy).sort().join('/') !== [...arr].sort().join('/') ||
      cp.row.depRwy && dep.length && namedRunways(cp.row.depRwy).sort().join('/') !== [...dep].sort().join('/'));
    const cptConflict = Boolean(runwayConflict || currentMismatch);
    const publishedAar = publishedAt(a), cptAar = cp && validRate(Number(cp.row.aar)) ? Number(cp.row.aar) : null;
    const towerLimit = tower?.aarLimit ?? null, terminalLimit = terminal?.aarLimit ?? null;
    const explicit = [publishedAar, cptAar, towerLimit, terminalLimit].filter(validRate);
    // A staffing cap alone is not a full airport plan. A conflicting CPT cannot
    // establish a rate for its stated runway configuration. Independent limits
    // are ceilings: never sum or compound their reductions.
    const airportClosed = notices.some(n => airportRestriction(n) === 'full');
    const planningCeiling = airportClosed || cptConflict || (publishedAar == null && cptAar == null) ? null : Math.min(...explicit);
    const staffUncertain = [tower, terminal].some(s => !s || s.status !== 'adequate' || (s.available != null && s.required != null && s.available < s.required) || now - s.reviewedAt > 24 * HOUR);
    const needsAssessment = cptConflict || staffUncertain || !notamFresh || Boolean(station?.notamParseErrors) || notices.length > 0 ||
      risks.some(r => r.risks.length && overlaps(a, b, r.from, r.to)) || (weather?.warnings.length ?? 1) > 0 ||
      (a <= now && now < b && atisStale) ||
      (cp != null && (!cp.row.arrRwy || !cp.row.depRwy || now - cp.plan.reviewedAt > 24 * HOUR));
    const period = { from: a, to: b, publishedAar, cptAar, towerLimit, terminalLimit, planningCeiling, airportClosed, cptConflict, needsAssessment };
    const previous = capacity.at(-1);
    if (previous && sameCapacity(previous, period)) previous.to = b;
    else capacity.push(period);
  }
  if (capacity.some(p => p.cptConflict)) warn('CPT configuration conflicts with a runway closure or the configuration reported by the current arrival ATIS; its combined planning rate is withheld for the affected interval.', 'Configuration CPT en conflit avec une fermeture de piste ou la configuration de l’ATIS d’arrivée actuel; taux combiné de planification non établi pour la période concernée.');
  if (from < to && (!coversPeriod(staffing, 'tower', from, to) || !coversPeriod(staffing, 'terminal', from, to)))
    warn('Tower and/or terminal staffing coverage is incomplete; uncovered periods are not assumed adequate.', 'Couverture d’effectifs tour et/ou terminale incomplète; les périodes non couvertes ne sont pas présumées adéquates.');
  for (const p of capacity.filter(p => p.publishedAar != null || p.cptAar != null || p.towerLimit != null || p.terminalLimit != null).slice(0, 6)) {
    const values = [p.publishedAar == null ? '' : `${t('published', 'publié')} ${p.publishedAar}`,
      p.cptAar == null ? '' : `CPT ${p.cptAar}`, p.towerLimit == null ? '' : `TWR ≤${p.towerLimit}`, p.terminalLimit == null ? '' : `TERM ≤${p.terminalLimit}`].filter(Boolean).join('; ');
    lines.push(`${t('Capacity', 'Capacité')} ${range(p.from, p.to, icao)}: ${values}/h → ${p.planningCeiling == null ? t('combined limit unverified', 'limite combinée non vérifiée') : `${t('planning ceiling', 'plafond de planification')} ≤${number(p.planningCeiling)}/h`}${p.needsAssessment ? t(' (unit assessment required).', ' (évaluation des unités requise).') : '.'}`);
  }
  if (capacity.length > 6) lines.push(t('Additional capacity transitions follow the explicit rate and effective-period sources.', 'Les autres transitions de capacité suivent les taux et périodes explicites dans les sources.'));
  if (from >= to) lines.push(t('The 18:00 local daytime horizon has ended; use the following-day briefing for the next startup.', 'La période de jour jusqu’à 18:00 locales est terminée; consulter le briefing du lendemain pour le prochain démarrage.'));

  const comparison: OperationalAssessment['demandComparison'] = { expected: 0, compared: 0, above: 0, firstAbove: null, peak: null };
  for (let at = Math.ceil(from / Q) * Q; at + Q <= to; at += Q) {
    comparison.expected++;
    const bucket = buckets.get(at);
    if (!bucket || !Number.isSafeInteger(bucket.total) || bucket.total < 0) continue;
    const pieces = capacity.filter(p => overlaps(at, at + Q, p.from, p.to));
    if (!pieces.length || pieces.some(p => p.planningCeiling == null) || pieces[0].from > at || pieces.at(-1)!.to < at + Q) continue;
    const cap = pieces.reduce((sum, p) => sum + p.planningCeiling! * (Math.min(at + Q, p.to) - Math.max(at, p.from)) / HOUR, 0);
    comparison.compared++;
    if (bucket.total > cap) {
      comparison.above++;
      comparison.firstAbove ??= at;
      if (!comparison.peak || bucket.total - cap > comparison.peak.demand - comparison.peak.capacity) comparison.peak = { at, demand: bucket.total, capacity: cap };
    }
  }
  if (comparison.peak) lines.push(t(
    `Demand exceeds the known planning ceiling in ${comparison.above}/${comparison.compared} comparable 15-minute periods; largest difference ${range(comparison.peak.at, comparison.peak.at + Q, icao)}: ${comparison.peak.demand} arrivals vs ≤${number(comparison.peak.capacity)} planned. Reconcile rates and demand with the units; no delay or TMI is inferred.`,
    `Demande supérieure au plafond connu dans ${comparison.above}/${comparison.compared} quarts d’heure comparables; plus grand écart ${range(comparison.peak.at, comparison.peak.at + Q, icao)} : ${comparison.peak.demand} arrivées pour ≤${number(comparison.peak.capacity)} prévues. Rapprocher taux et demande avec les unités; aucun retard ni TMI déduit.`));
  else if (comparison.compared) lines.push(t(`No excess against the known ceiling in ${comparison.compared} comparable 15-minute periods; unquantified constraints may still reduce capacity.`, `Aucun dépassement du plafond connu dans ${comparison.compared} quarts d’heure comparables; les contraintes non chiffrées peuvent encore réduire la capacité.`));
  if (comparison.compared < comparison.expected) warn(`Demand/capacity comparison covers ${comparison.compared}/${comparison.expected} complete 15-minute periods; gaps are unknown, not zero.`, `Comparaison demande/capacité sur ${comparison.compared}/${comparison.expected} quarts d’heure complets; les lacunes restent inconnues, non nulles.`);
  if (weatherRiskSet.length || notams.length || staffing.some(s => s.status !== 'adequate' || s.available != null && s.required != null && s.available < s.required))
    lines.push(t('Confirm the feasible AAR with tower/terminal after weather, surface restrictions and staffing are reconciled; no automatic percentage reduction is applied.', 'Confirmer l’AAR réalisable avec la tour/terminale après rapprochement météo, restrictions au sol et effectifs; aucune réduction automatique en pourcentage.'));
  return { icao, from, to, currentAar, atis, atisStale, demandFresh, notams, staffing, capacity, demandComparison: comparison,
    weatherRisks: weatherRiskSet, lines, warnings, sources };
}

/** Keep the posted AAR useful without presenting an unquantified constraint as
 * a numerical reduction. Only explicit, dated rates establish a planning limit. */
function conciseCapacity(a: OperationalAssessment, input: OperationalBriefingInput): string {
  const t = (en: string, fr: string) => tr(input.weather.language, en, fr);
  if (a.from >= a.to) return t('Daytime window ended.', 'Période de jour terminée.');
  const english = input.weather.language === 'en';
  const localRange = (from: number, to: number) => `${clock(from, a.icao)}–${clock(to, a.icao)}`;
  const basis = (p: CapacityPeriod) => p.planningCeiling == null ? ''
    : p.terminalLimit === p.planningCeiling ? t('terminal staffing limit', 'limite TERM')
    : p.towerLimit === p.planningCeiling ? t('tower staffing limit', 'limite TWR')
    : p.cptAar === p.planningCeiling ? t('capacity plan', 'CPT') : t('published rate', 'publié');
  const bands: Array<{ from: number; to: number; rate: number | null; basis: string }> = [];
  for (const p of a.capacity) {
    const previous = bands.at(-1), source = basis(p);
    if (previous && previous.to === p.from && previous.rate === p.planningCeiling && previous.basis === source) previous.to = p.to;
    else bands.push({ from: p.from, to: p.to, rate: p.planningCeiling, basis: source });
  }
  const known = bands.filter((b): b is typeof b & { rate: number } => b.rate != null);
  let rates: string;
  if (!known.length) rates = t('No arrival rate is confirmed for this period', 'Non confirmé pour cette période');
  else if (english && bands.length <= 3) rates = bands.map(b => {
    const when = `from ${clock(b.from, a.icao)} to ${clock(b.to, a.icao)}`;
    if (b.rate == null) return `The rate is unconfirmed ${when}`;
    const limit = b.rate === 0 ? 'The arrival limit is zero' : `Up to ${number(b.rate)} ${b.rate === 1 ? 'arrival' : 'arrivals'} per hour`;
    return `${limit} ${when} (${b.basis})`;
  }).join('. ');
  else if (bands.length <= 3) rates = bands.map(b => b.rate == null
    ? `${t('unconfirmed', 'non confirmé')} ${localRange(b.from, b.to)}`
    : `≤${number(b.rate)}/h ${localRange(b.from, b.to)} (${b.basis})`).join('; ');
  else {
    const low = Math.min(...known.map(b => b.rate)), high = Math.max(...known.map(b => b.rate));
    const lowest = known.find(b => b.rate === low)!;
    if (english) {
      const limits = low === high ? number(low) : `${number(low)} to ${number(high)}`;
      const sources = [...new Set(known.map(b => b.basis))].join(', ');
      rates = `Hourly limits are ${limits} arrivals (${sources}). The lowest limit is ${number(low)} per hour from ${clock(lowest.from, a.icao)} to ${clock(lowest.to, a.icao)}`;
      if (known.length !== bands.length) rates += '. Some periods have no confirmed rate';
    } else {
      rates = `limites connues ${number(low)}${low === high ? '' : '–' + number(high)}/h (${[...new Set(known.map(b => b.basis))].join('/')}); minimum ≤${number(low)}/h ${localRange(lowest.from, lowest.to)}`;
      if (known.length !== bands.length) rates += '; autres périodes non confirmées';
    }
  }

  const issues: string[] = [];
  if (a.capacity.some(p => p.cptConflict)) issues.push(t('a mismatch between the capacity plan and the runway configuration', 'conflit CPT/configuration'));
  const riskLabels: Record<OperationalWeatherRisk, string> = {
    convection: t('thunderstorms', 'TS'), winter: t('snow or ice', 'neige/glace'), low: t('low ceilings or poor visibility', 'CIG/VIS bas'),
    wind: t('strong winds', 'vents forts'), rain: t('wet surfaces', 'surfaces mouillées'),
  };
  const primaryRisk = (['convection', 'winter', 'low', 'wind', 'rain'] as const).find(r => a.weatherRisks.includes(r));
  if (primaryRisk) issues.push(riskLabels[primaryRisk]);
  if (a.notams.some(needsVerification)) issues.push(t('a restriction past its estimated end that needs confirmation', 'restriction à confirmer après sa fin estimée'));
  if (a.capacity.some(p => p.airportClosed)) {
    const windows = a.capacity.filter(p => p.airportClosed).map(p => localRange(p.from, p.to)).join(', ');
    rates = t(`Airport closure notice for ${windows}. Verify the times before planning. `, `Avis de fermeture de l’aérodrome pour ${windows}. Vérifier les heures. `) + rates;
  } else if (a.notams.some(n => airportRestriction(n) === 'partial')) issues.push(t('restrictions on some flights', 'restrictions pour certains vols'));
  else if (a.notams.some(n => n.category === 'RWY_CLOSURE' || n.category === 'RWY_PARTIAL')) issues.push(t('runway restrictions', 'restrictions RWY'));
  else if (a.notams.some(n => n.category === 'TWY')) issues.push(t('taxiway restrictions', 'restrictions TWY'));
  else if (a.notams.length) issues.push(t('ground or approach restrictions', 'restrictions sol/approche'));
  if (a.staffing.some(s => s.aarLimit == null && (s.status === 'limited' || s.status === 'unavailable' || s.available != null && s.required != null && s.available < s.required)))
    issues.push(t('staffing constraints', 'contraintes d’effectifs'));
  const unconfirmed: string[] = [];
  if (!coversPeriod(a.staffing, 'tower', a.from, a.to) || !coversPeriod(a.staffing, 'terminal', a.from, a.to) ||
      a.staffing.some(s => s.status === 'unknown' || input.now - s.reviewedAt > 24 * HOUR)) unconfirmed.push(t('staffing', 'effectifs'));
  const notamSource = a.sources.find(s => s.kind === 'NOTAM');
  if (!notamSource || notamSource.stale) unconfirmed.push(t('restrictions', 'restrictions'));
  if (a.atisStale && a.from <= input.now && input.now < a.to) unconfirmed.push(t('runway configuration', 'configuration'));
  if (a.icao === 'CYYZ' && !a.sources.some(s => s.kind === 'CPT')) unconfirmed.push(t('Toronto’s capacity plan', 'CPT'));
  if (english) {
    const notes = [rates + '.'];
    if (issues.length) notes.push(`Factors that may affect the rate include ${new Intl.ListFormat('en').format(issues)}.`);
    if (unconfirmed.length) notes.push(`We still need to confirm ${new Intl.ListFormat('en').format(unconfirmed)}.`);
    if (a.capacity.some(p => p.needsAssessment) && !issues.length && !unconfirmed.length)
      notes.push('The local team still needs to confirm the rate.');
    return notes.join(' ');
  }
  if (unconfirmed.length) issues.push(`${unconfirmed.join('/')} ${t('unconfirmed', 'non confirmés')}`);
  const provisional = a.capacity.some(p => p.needsAssessment);
  return `${rates}.${issues.length ? ` ${t('Provisional', 'Provisoire')}: ${issues.join(', ')}.`
    : provisional ? t(' Unit confirmation pending.', ' Confirmation des unités requise.') : ''}`;
}

function conciseDemand(a: OperationalAssessment, language: BriefingLanguage): string {
  const t = (en: string, fr: string) => tr(language, en, fr), c = a.demandComparison;
  if (a.from >= a.to) return t('Daytime window ended.', 'Période de jour terminée.');
  if (!c.expected) return t('No complete 15-minute period remains.', 'Aucun quart d’heure complet restant.');
  if (language === 'en') {
    if (!c.compared) return 'There is not enough information to compare demand with capacity.';
    const coverage = c.compared < c.expected ? ` Data cover only ${c.compared} of ${c.expected} periods.` : '';
    if (!c.peak) return `Demand is within the planned limit for ${c.compared === 1 ? 'the one 15-minute period' : 'all ' + c.compared + ' 15-minute periods'} we could assess.${coverage}`;
    const start = clock(c.peak.at, a.icao), end = clock(c.peak.at + Q, a.icao);
    return `Demand exceeds the planned limit in ${c.above} of ${c.compared} 15-minute periods, starting at ${clock(c.firstAbove!, a.icao)}. The biggest gap is from ${start} to ${end}, with ${c.peak.demand} ${c.peak.demand === 1 ? 'arrival' : 'arrivals'} expected against a planned limit of ${number(c.peak.capacity)}.${coverage}`;
  }
  if (!c.compared) return 'Comparaison indisponible : demande ou capacité réalisable manquante.';
  const coverage = c.compared < c.expected ? ` Couverture ${c.compared}/${c.expected} quarts d’heure.` : '';
  if (c.peak) return `Au-dessus du plan dans ${c.above}/${c.compared} quarts d’heure, dès ${clock(c.firstAbove!, a.icao)}; écart maximal ${clock(c.peak.at, a.icao)}–${clock(c.peak.at + Q, a.icao)} : ${c.peak.demand} arrivées pour ≤${number(c.peak.capacity)} de capacité.` + coverage;
  return `Aucun dépassement de la limite de planification connue dans ${c.compared} quarts d’heure évalués.` + coverage;
}

/** Three decision-focused bullets per hub. Detailed analysis and evidence stay
 * in the collapsed background, with published/planned rate provenance intact. */
export function buildOperationalBriefing(input: OperationalBriefingInput): WeatherBriefing {
  if (!finiteTime(input.now) || !finiteTime(input.reference)) throw Error('Invalid briefing time');
  const lang = input.weather.language, t = (en: string, fr: string) => tr(lang, en, fr);
  const operations = BRIEFING_HUBS.map(icao => assessAirportOperations(icao, input));
  const title = t('NOC planning briefing', 'Briefing de planification NOC');
  const lines = [`${title} — ${input.weather.forecastDate}${input.planningDay === 'tomorrow' ? t(' (next day)', ' (lendemain)') : ''}`,
    `${t('Prepared', 'Préparé')} ${iso(input.now).slice(0, 16).replace('T', ' ')}Z`,
    t('Startup 05:00–06:00 at each airport; daytime through 18:00 local. Operational analysis covers the remaining window. Winds true.', 'Démarrage 05:00–06:00 à chaque aéroport; journée jusqu’à 18:00 locales. Analyse opérationnelle sur la période restante. Vents vrais.'),
    '', t('Weather priorities', 'Priorités météo')];
  const riskLabels: Record<OperationalWeatherRisk, string> = {
    convection: t('Thunderstorms/convection: arrival-path, ramp and flow disruption possible', 'Orages/convection : perturbations possibles des trajectoires, aires de trafic et flux'),
    winter: t('Snow/ice/freezing precipitation: surface condition, removal and de-icing exposure', 'Neige/glace/précipitations verglaçantes : état des surfaces, déneigement et dégivrage'),
    low: t('Low ceiling/visibility: approach and spacing constraints possible', 'Bas plafonds/visibilité : contraintes possibles d’approche et d’espacement'),
    wind: t('Strong winds/gusts: configuration feasibility to confirm', 'Vents forts/rafales : faisabilité de configuration à confirmer'),
    rain: t('Rain/drizzle: wet-surface and visibility effects to monitor', 'Pluie/bruine : surveiller les effets sur surfaces et visibilité'),
  };
  let grouped = false;
  for (const risk of ['convection', 'winter', 'low', 'wind', 'rain'] as const) {
    const ids = operations.filter(a => a.weatherRisks.includes(risk)).map(a => a.icao);
    if (ids.length) { grouped = true; lines.push(`• ${ids.join(' / ')} — ${riskLabels[risk]}.`); }
  }
  if (!grouped) lines.push(t('• No shared material phenomenon identified in the available remaining-period data; check the coverage gaps below.', '• Aucun phénomène commun majeur identifié dans les données disponibles de la période restante; consulter les lacunes ci-dessous.'));
  for (const a of operations) {
    const weather = input.weather.airports.find(w => w.icao === a.icao)!;
    lines.push('', a.icao, `• ${a.lines[0]}`, `• ${t('Startup', 'Démarrage')} 05:00–06:00 local: ${weather.startup.text}`,
      `• ${t('Latest', 'Dernier')} METAR ${weather.current}`, ...weather.daytime.map(s => `• ${s}`), ...a.lines.slice(1).map(s => `• ${s}`));
  }
  const warnings = [...input.weather.warnings, ...operations.flatMap(a => a.warnings.map(w => `${a.icao}: ${w}`))];
  lines.push('', t('Capacity interpretation', 'Interprétation de la capacité'),
    t('Published AAR, reviewed CPT and explicit unit limits are kept separate. The planning ceiling is the lowest applicable explicit rate; it is not a declared AAR. Weather/closures/headcount do not generate an invented rate. A runway change is not predicted from wind alone.',
      'AAR publié, CPT validé et limites explicites des unités restent distincts. Le plafond de planification est le plus bas taux explicite applicable; ce n’est pas un AAR déclaré. Météo/fermetures/effectifs ne produisent aucun taux inventé. Aucun changement de piste n’est déduit du vent seul.'));
  if (warnings.length) lines.push('', t('Data / uncertainty', 'Données / incertitudes'), ...warnings.map(w => `• ${w}`));
  lines.push('', t('Sources: official METAR/TAF, NAV CANADA NOTAM, arrival ATIS, FAA AADC, and explicitly reviewed staffing/CPT. Observation, issue and review times are retained in source details.',
    'Sources : METAR/TAF officiels, NOTAM NAV CANADA, ATIS d’arrivée, AADC FAA et effectifs/CPT explicitement validés. Heures d’observation, d’émission et de validation conservées dans les détails.'));
  // Full raw feeds remain available at their official links; keep history small
  // enough for the protected 30-report response, without persisting flight rows.
  const sourceNote = t('\n[Source excerpt; open the official source or reviewed inputs for the complete record.]', '\n[Extrait; consulter la source officielle ou les données validées pour le texte complet.]');
  const operationalSources = operations.flatMap(a => a.sources).map(s => ({ ...s, raw: s.raw.length > 1800 ? s.raw.slice(0, 1800) + sourceNote : s.raw }));
  const summary = [lines[0], `${t('Prepared', 'Préparé')} ${iso(input.now).slice(11, 16)}Z · ${t('Times below are local to each airport. The outlook runs until 18:00.', 'Heures locales des aéroports; perspectives jusqu’à 18:00.')}`];
  for (const a of operations) {
    const weather = input.weather.airports.find(w => w.icao === a.icao)!;
    summary.push('', a.icao,
      `• ${t('Weather —', 'Météo:')} ${conciseAirportWeather(weather, input.now, lang)}`,
      `• ${t('Arrival rate —', 'AAR prévu:')} ${conciseCapacity(a, input)}`,
      `• ${t('Demand —', 'Demande/capacité:')} ${conciseDemand(a, lang)}`);
  }
  return { ...input.weather, title, generatedAt: iso(input.now), text: summary.join('\n'), backgroundText: lines.join('\n'), warnings, operationalSources };
}
