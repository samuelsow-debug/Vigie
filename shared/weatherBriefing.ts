import { describeWx } from './elements';
import { categorize, ceilingOf } from './flightcat';
import { parseMetar } from './metar';
import { parseTaf } from './taf';
import { dayKey, shortTime, tzAbbrev, tzOffsetMin } from './tz';
import type { Conditions, Metar, SourceStatus, Taf } from './types';

export type BriefingLanguage = 'en' | 'fr';
export const BRIEFING_HUBS = ['CYUL', 'CYYZ', 'CYYC', 'CYVR'] as const;
export type BriefingHub = typeof BRIEFING_HUBS[number];
export const BRIEFING_ZONES: Record<BriefingHub, string> = {
  CYUL: 'America/Toronto', CYYZ: 'America/Toronto',
  CYYC: 'America/Edmonton', CYVR: 'America/Vancouver',
};
const HOUR = 3_600_000;
const MINUTE = 60_000;
type Phenomenon = 'winter' | 'convection' | 'low' | 'wind' | 'rain' | 'quiet' | 'missing';

export interface BriefingSource {
  icao: string;
  kind: 'METAR' | 'TAF';
  provider: string;
  time: string | null;
  fetchedAt: string | null;
  validFrom?: string;
  validTo?: string;
  raw: string;
  url: string;
  stale: boolean;
}
export interface AirportWeatherBrief {
  icao: BriefingHub;
  timezone: string;
  localDate: string;
  startup: { from: string; to: string; kind: 'observed' | 'forecast' | 'mixed' | 'missing'; text: string };
  current: string;
  daytime: string[];
  phenomenon: Phenomenon;
  impact: string | null;
  warnings: string[];
  sources: BriefingSource[];
}
export interface WeatherBriefing {
  version: 1;
  title: string;
  generatedAt: string;
  forecastDate: string;
  language: BriefingLanguage;
  text: string;
  /** Detailed reasoning/evidence, shown only on request in the NOM reader. */
  backgroundText?: string;
  warnings: string[];
  sources: BriefingSource[];
  airports: AirportWeatherBrief[];
  operationalSources?: OperationalBriefingSource[];
}
export interface OperationalBriefingSource {
  icao: string;
  kind: 'ATIS' | 'NOTAM' | 'AADC' | 'STAFFING' | 'CPT';
  provider: string;
  time: string | null;
  raw: string;
  url?: string;
  stale: boolean;
}
export interface BriefingObservation { raw: string; time: string; source: string; fetchedAt?: string }
export interface BriefingStationWx {
  metar: Metar | null;
  metarSource: string | null;
  recent?: BriefingObservation[];
  taf: Taf | null;
  tafSource: string | null;
  errors?: string[];
}
export interface WeatherBriefingInput {
  now: number;
  scheduledFor?: number;
  language: BriefingLanguage;
  stations: Record<string, BriefingStationWx | undefined>;
  history?: Record<string, BriefingObservation[]>;
  sources?: SourceStatus[];
  historyFetchedAt?: string;
  historyFailed?: boolean;
}

/** The operating date is the NOC's Toronto calendar date. Each hub's own clock
 * defines its 05–06 startup and the end of the daytime briefing at 18:00. */
export function briefingWindow(icao: BriefingHub, reference: number) {
  const date = dayKey(reference, 'local', 'America/Toronto');
  const timezone = BRIEFING_ZONES[icao];
  const calendar = Date.parse(date + 'T12:00:00Z');
  const offset = tzOffsetMin(calendar, timezone);
  const midnight = Date.parse(date + 'T00:00:00Z') - offset * MINUTE;
  return { date, timezone, from: midnight + 5 * HOUR, to: midnight + 6 * HOUR, end: midnight + 18 * HOUR };
}

const textFor = (lang: BriefingLanguage, en: string, fr: string) => lang === 'fr' ? fr : en;
const iso = (n: number) => new Date(n).toISOString();
const validTime = (n: number) => Number.isFinite(n);
const zoneLabel = (time: number | string, timezone: string) => {
  const date = typeof time === 'number' ? time : Date.parse(time);
  if (date >= Date.UTC(2026, 10, 1)) {
    if (timezone === 'America/Vancouver') return 'PCT';
    if (timezone === 'America/Edmonton') return 'ABT';
  }
  return tzAbbrev(time, timezone);
};
const sourceName = (source: string | null) => source === 'cfps' ? 'NAV CANADA CFPS' : source === 'awc' ? 'NOAA AWC' : 'Official source';
const sourceUrl = (icao: string, kind: 'METAR' | 'TAF', source: string | null) => source === 'cfps'
  ? `https://plan.navcanada.ca/weather/api/alpha/?site=${icao}&alpha=${kind.toLowerCase()}`
  : `https://aviationweather.gov/api/data/${kind.toLowerCase()}?ids=${icao}&format=raw${kind === 'METAR' ? '&hours=24' : ''}`;
const span = (from: number, to: number, timezone: string) =>
  `${shortTime(from, 'local', timezone)}–${shortTime(to, 'local', timezone)} ${zoneLabel(from, timezone)} (${shortTime(from, 'utc', 'UTC')}–${shortTime(to, 'utc', 'UTC')}${dayKey(from, 'utc', 'UTC') !== dayKey(to, 'utc', 'UTC') ? ' +1d' : ''})`;

export function conditionsText(cond: Conditions, lang: BriefingLanguage): string {
  const cat = categorize(cond);
  const parts: string[] = [cat.partial && cat.cat === 'VFR' ? textFor(lang, 'category unknown', 'catégorie inconnue') : cat.cat ?? textFor(lang, 'category unknown', 'catégorie inconnue')];
  if (cat.partial) parts[0] += textFor(lang, ' (partial)', ' (partielle)');
  if (cond.vis?.sm != null) parts.push(`${cond.vis.plus ? '>' : cond.vis.minus ? '<' : ''}${cond.vis.sm}SM`);
  else parts.push(textFor(lang, 'VIS missing', 'VIS manquante'));
  const unknownCeiling = cond.clouds.some(c => ['BKN', 'OVC', 'VV'].includes(c.cover) && c.baseFt == null);
  if (unknownCeiling) parts.push(textFor(lang, 'CIG unknown', 'CIG inconnu'));
  else if (cond.ceilingFt != null) parts.push(`CIG ${cond.ceilingFt.toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA')} ft`);
  else if (cond.clouds.length || cond.cavok) parts.push(textFor(lang, 'no ceiling reported', 'aucun plafond signalé'));
  if (cond.wx.length) parts.push(cond.wx.join(' '));
  const w = cond.wind;
  if (w && !w.missing) parts.push(w.calm ? textFor(lang, 'calm', 'calme') : `${w.variable ? 'VRB' : w.dir == null ? '???' : String(w.dir).padStart(3, '0') + '°T'}/${w.speed}${w.gust != null ? 'G' + w.gust : ''}kt`);
  return parts.join(', ');
}

export interface WeatherBriefingPeriod { from: number; to: number; cond: Conditions; kind: 'prevailing' | 'transition' | 'tempo' | 'prob'; prob?: number; probTempo?: boolean; changeEnd?: number }
type Period = WeatherBriefingPeriod;
export function briefingWeatherPeriods(taf: Taf, from: number, to: number): Period[] {
  const result: Period[] = [];
  // Keep the BECMG uncertainty window, then carry its resulting state forward
  // without printing the same conditions a second time.
  for (let i = 0; i < taf.prevailing.length; i++) {
    const s = taf.prevailing[i], before = taf.prevailing[i - 1];
    let end = Date.parse(s.to);
    if (s.transition && taf.prevailing[i + 1]?.groupIdx === s.groupIdx) end = Date.parse(taf.prevailing[++i].to);
    const start = Math.max(from, Date.parse(s.from));
    end = Math.min(to, end);
    if (end <= start) continue;
    // The period opens inside a BECMG: the change may not have happened yet, so the conditions before it still count.
    if (s.transition && Date.parse(s.from) < start && Date.parse(s.to) > start && before)
      result.push({ from: start, to: Math.min(to, Date.parse(s.to)), cond: before.cond, kind: 'prevailing' });
    result.push({ from: start, to: end, cond: s.cond,
      kind: s.transition && Date.parse(s.to) > start ? 'transition' : 'prevailing',
      ...(s.transition ? { changeEnd: Math.min(to, Date.parse(s.to)) } : {}) });
  }
  for (const g of taf.groups) {
    if (g.kind !== 'TEMPO' && g.kind !== 'PROB') continue;
    const start = Math.max(from, Date.parse(g.from)), end = Math.min(to, Date.parse(g.to));
    if (end <= start) continue;
    // An overlay may cross an FM/BECMG change. Inherit each underlying period,
    // not the parser's snapshot of the prevailing state at the group's start.
    for (const base of taf.prevailing) {
      const a = Math.max(start, Date.parse(base.from)), b = Math.min(end, Date.parse(base.to));
      if (b <= a) continue;
      const stated = g.stated;
      const clouds = stated.cavok ? [] : stated.clouds ?? base.cond.clouds;
      const cond: Conditions = { ...base.cond, ...stated, clouds,
        wind: stated.wind ?? null,
        wx: stated.nsw || stated.cavok ? [] : stated.wx ?? base.cond.wx,
        vis: stated.cavok ? { sm: 6.2, plus: true, minus: false, raw: 'CAVOK' } : stated.vis ?? base.cond.vis,
        ceilingFt: ceilingOf(clouds), cavok: stated.cavok ?? false };
      result.push({ from: a, to: b, cond, kind: g.kind === 'TEMPO' ? 'tempo' : 'prob', prob: g.prob, probTempo: g.probTempo });
    }
  }
  // Recombine identical overlay slices after rebasing them. This keeps a single
  // TEMPO interval when an underlying wind change does not alter its stated effects.
  const combined: Period[] = [];
  for (const p of result) {
    const previous = combined.findLast(x => x.kind === p.kind && x.prob === p.prob && x.probTempo === p.probTempo &&
      x.kind !== 'transition' && x.to === p.from && JSON.stringify(x.cond) === JSON.stringify(p.cond));
    if (previous) previous.to = p.to;
    else combined.push(p);
  }
  return combined.sort((a, b) => a.from - b.from || (a.kind === 'prevailing' ? -1 : 1));
}
const periods = briefingWeatherPeriods;

/** Category/phenomena are enough for the call summary. Keep only operationally
 * material wind, and never turn incomplete ceiling/visibility into clean VFR. */
function conciseConditions(cond: Conditions, lang: BriefingLanguage): string {
  const category = categorize(cond);
  if (lang === 'en') {
    const names = { VFR: 'visual flying conditions', MVFR: 'marginal visual conditions',
      IFR: 'instrument conditions', LIFR: 'very low ceilings or visibility' };
    const parts = [!category.cat || (category.partial && category.cat === 'VFR')
      ? 'unknown flying conditions' : names[category.cat] + (category.partial ? ' (partial report)' : '')];
    if (cond.wx.length) parts[0] += ' with ' + new Intl.ListFormat('en').format(cond.wx.map(code => describeWx(code)));
    const w = cond.wind;
    if (w && !w.missing && (w.speed >= 20 || (w.gust ?? 0) >= 25)) {
      const direction = w.variable ? 'variable winds' : w.dir == null ? 'winds of unknown direction' : `winds from ${w.dir}° true`;
      parts.push(`${direction} at ${w.speed} knots${w.gust != null ? ', gusting to ' + w.gust + ' knots' : ''}`);
    }
    if (cond.shear) parts.push(`low-level wind shear (${cond.shear})`);
    return parts.join(', ');
  }
  const result = [category.partial && category.cat === 'VFR' || !category.cat
    ? textFor(lang, 'category unknown', 'catégorie inconnue')
    : category.cat + (category.partial ? textFor(lang, ' (partial)', ' (partielle)') : '')];
  if (cond.wx.length) result.push(cond.wx.join('/'));
  const wind = cond.wind;
  if (wind && !wind.missing && (wind.speed >= 20 || (wind.gust ?? 0) >= 25)) {
    result.push(`${wind.variable ? 'VRB' : wind.dir == null ? '???' : String(wind.dir).padStart(3, '0') + '°T'} ${wind.speed}${wind.gust != null ? 'G' + wind.gust : ''}kt`);
  }
  if (cond.shear) result.push(cond.shear);
  return result.join(', ');
}

function concisePeriods(list: Period[], from: number, timezone: string, lang: BriefingLanguage): string {
  const clock = (at: number) => shortTime(at, 'local', timezone);
  // Collapse cosmetic changes (e.g. SCT040 to SCT050) without suppressing a
  // category, weather or material wind change. Conditional periods stay separate.
  const merged: Array<Period & { description: string }> = [];
  for (const p of list) {
    const description = conciseConditions(p.cond, lang);
    const previous = p.kind === 'prevailing' || p.kind === 'transition'
      ? merged.findLast(x => x.kind === 'prevailing' && x.to === p.from) : undefined;
    if (previous && previous.description === description) previous.to = p.to;
    else merged.push({ ...p, description });
  }
  return merged.sort((a, b) => a.from - b.from || (a.kind === 'prevailing' ? -1 : 1)).map(p => {
    if (lang === 'en') {
      const range = `between ${clock(p.from)} and ${clock(p.to)}`;
      if (p.kind === 'tempo') return `Expect temporary changes to ${p.description} ${range}`;
      if (p.kind === 'prob') {
        const chance = p.prob == null ? 'a chance' : `a ${p.prob}% chance`;
        return `There is ${chance} of ${p.probTempo ? 'a temporary change to ' : ''}${p.description} ${range}`;
      }
      if (p.kind === 'transition') return `Expect a change to ${p.description} between ${clock(p.from)} and ${clock(p.changeEnd!)}`;
      return `Expect ${p.description}${p.from > from ? ' from ' + clock(p.from) : ''}`;
    }
    if (p.kind === 'tempo') return `TEMPO ${clock(p.from)}–${clock(p.to)} ${p.description}`;
    if (p.kind === 'prob') return `PROB${p.prob ?? '?'}${p.probTempo ? ' TEMPO' : ''} ${clock(p.from)}–${clock(p.to)} ${p.description}`;
    if (p.kind === 'transition') return `BECMG ${clock(p.from)}–${clock(p.changeEnd!)} ${p.description}`;
    return `${p.from > from ? `${textFor(lang, 'from', 'dès')} ${clock(p.from)} ` : ''}${p.description}`;
  }).join(lang === 'en' ? '. ' : '; ');
}

/** Short spoken/copyable weather line, derived from retained evidence rather
 * than trimming the detailed narrative. Times are airport local. A complex TAF
 * may exceed the usual 40–65 words so conditional hazards are not discarded. */
export function conciseAirportWeather(weather: AirportWeatherBrief, now: number, lang: BriefingLanguage): string {
  const t = (en: string, fr: string) => textFor(lang, en, fr);
  const from = Date.parse(weather.startup.from), to = Date.parse(weather.startup.to), end = from + 13 * HOUR;
  const source = weather.sources.find(s => s.kind === 'TAF');
  const parsed = source ? parseTaf(source.raw, new Date(now)) : null;
  const taf = parsed && parsed.station === weather.icao && Date.parse(parsed.issued) <= now &&
    Date.parse(parsed.validTo) > now && Date.parse(parsed.validTo) > Date.parse(parsed.validFrom) ? parsed : null;
  const observed = weather.sources.filter(s => s.kind === 'METAR').flatMap(s => {
    const m = parseMetar(s.raw, new Date(now));
    return m && m.station === weather.icao && Date.parse(m.time) >= from && Date.parse(m.time) <= Math.min(now, to) ? [m] : [];
  }).sort((a, b) => a.time.localeCompare(b.time));
  const snapshots = observed.map(m => ({ time: Date.parse(m.time), description: conciseConditions(m, lang) }))
    .filter((m, i, all) => !i || m.description !== all[i - 1].description);
  const startupForecast = taf && now < to ? periods(taf, Math.max(from, now), to) : [];
  const startup: string[] = [];
  if (snapshots.length) {
    const partial = observed[0] && Date.parse(observed[0].time) > from + 20 * MINUTE ||
      now >= to && Date.parse(observed.at(-1)!.time) < to - 20 * MINUTE;
    if (lang === 'en') {
      const reports = snapshots.map(m => `${m.description} at ${shortTime(m.time, 'local', weather.timezone)}`);
      startup.push(`${partial ? 'Partial reports' : 'Reports'} showed ${reports.join(', then ')}`);
    } else startup.push(`observé${partial ? ' (partiel)' : ''} ${snapshots.map((m, i) => `${i ? shortTime(m.time, 'local', weather.timezone) + ' ' : ''}${m.description}`).join(' → ')}`);
  }
  if (startupForecast.length) {
    const forecast = concisePeriods(startupForecast, Math.max(from, now), weather.timezone, lang);
    startup.push(lang === 'en' ? `05:00–06:00 forecast — ${forecast}` : `${snapshots.length ? 'suite prévue' : 'prévu'} ${forecast}`);
  }
  const lines = [lang === 'en'
    ? (startup.length ? startup.join('. ') + '.' : 'No weather information for 05:00–06:00.')
    : `05–06 ${startup.length ? startup.join('; ') : 'situation indisponible'}.`];
  const latest = weather.sources.find(s => s.kind === 'METAR');
  const latestMetar = latest && !latest.stale ? parseMetar(latest.raw, new Date(now)) : null;
  if (latestMetar && latestMetar.station === weather.icao && now >= to && now < end &&
      Date.parse(latestMetar.time) <= now && now - Date.parse(latestMetar.time) <= 90 * MINUTE) {
    const latestDescription = conciseConditions(latestMetar, lang);
    const forecastNow = taf ? periods(taf, now, now + MINUTE) : [];
    if (!forecastNow.some(p => conciseConditions(p.cond, lang) === latestDescription))
      lines.push(lang === 'en' ? `At ${shortTime(latestMetar.time, 'local', weather.timezone)}, the airport reported ${latestDescription}.`
        : `Dernier ${shortTime(latestMetar.time, 'local', weather.timezone)}: ${latestDescription}.`);
  }
  const dayFrom = Math.max(to, now);
  if (dayFrom >= end) lines.push(t('Daytime window ended.', 'Période de jour terminée.'));
  else {
    const daytime = taf ? periods(taf, dayFrom, end) : [];
    lines.push(daytime.length ? `${lang === 'en' ? 'Daytime forecast — ' : 'Journée: '}${concisePeriods(daytime, dayFrom, weather.timezone, lang)}.`
      : t('Daytime forecast unavailable.', 'Prévisions de jour indisponibles.'));
    if (daytime.length && taf) {
      if (Date.parse(taf.validFrom) > dayFrom) lines.push(t('The forecast does not cover the start of this period.', 'Prévisions antérieures manquantes.'));
      if (Date.parse(taf.validTo) < end) lines.push(`${t('The forecast ends at', 'Prévisions jusqu’à')} ${shortTime(taf.validTo, 'local', weather.timezone)}.`);
      if (source?.stale) lines.push(t('The forecast is out of date.', 'TAF ancien.'));
      if (taf.errors.length) lines.push(t('Some forecast details could not be read.', 'Décodage des prévisions incomplet.'));
    }
  }
  if (!latest) lines.push(t('No current weather report is available.', 'METAR actuel indisponible.'));
  else if (latest.stale && now < end && now >= from) lines.push(t('The latest weather report is out of date.', 'METAR actuel ancien.'));
  return lines.join(' ');
}

function periodText(p: Period, timezone: string, lang: BriefingLanguage) {
  const when = span(p.from, p.kind === 'transition' ? p.changeEnd! : p.to, timezone);
  const label = p.kind === 'tempo' ? textFor(lang, 'TEMPO (intermittent)', 'TEMPO (intermittent)')
    : p.kind === 'prob' ? `PROB${p.prob ?? '?'}${p.probTempo ? ' TEMPO' : ''} (${p.prob ?? '?'}%)`
      : p.kind === 'transition' ? textFor(lang, 'BECMG, then prevailing', 'BECMG, puis dominant')
        : textFor(lang, 'Prevailing', 'Dominant');
  return `${when}: ${label} — ${conditionsText(p.cond, lang)}.`;
}

function phenomenonFor(list: Conditions[]): Phenomenon {
  if (list.some(c => c.wx.some(w => /TS|FC/.test(w)))) return 'convection';
  if (list.some(c => c.wx.some(w => /SN|SG|PL|FZ/.test(w)))) return 'winter';
  if (list.some(c => ['IFR', 'LIFR'].includes(categorize(c).cat ?? ''))) return 'low';
  if (list.some(c => c.wind && (c.wind.speed >= 20 || (c.wind.gust ?? 0) >= 25))) return 'wind';
  if (list.some(c => c.wx.some(w => /RA|DZ/.test(w)))) return 'rain';
  if (list.some(c => categorize(c).cat === 'MVFR')) return 'low';
  if (list.some(c => categorize(c).partial)) return 'missing';
  return 'quiet';
}

function airportBrief(icao: BriefingHub, input: WeatherBriefingInput): AirportWeatherBrief {
  const { now, language: lang } = input;
  const window = briefingWindow(icao, input.scheduledFor ?? now);
  const station = input.stations[icao];
  const warnings: string[] = [], sources: BriefingSource[] = [];
  const warn = (en: string, fr: string) => warnings.push(textFor(lang, en, fr));
  const refreshFailed = (kind: 'METAR' | 'TAF', provider: string | null) =>
    input.sources?.some(s => s.source === (provider === 'cfps' ? 'cfps-wx' : `awc-${kind.toLowerCase()}`) && !s.ok) ?? false;
  const provenance = (kind: 'METAR' | 'TAF', provider: string | null, time: string, raw: string, extra: Partial<BriefingSource> = {}) => {
    const status = input.sources?.find(s => s.source === (provider === 'cfps' ? 'cfps-wx' : `awc-${kind.toLowerCase()}`));
    return { icao, kind, provider: sourceName(provider), time, fetchedAt: status?.fetchedAt ?? null,
      raw, url: sourceUrl(icao, kind, provider), stale: false, ...extra } satisfies BriefingSource;
  };
  const candidates: BriefingObservation[] = station?.metar ? [{ raw: station.metar.raw, time: station.metar.time, source: station.metarSource ?? 'awc' }] : [];
  candidates.push(...(station?.recent ?? []), ...(input.history?.[icao] ?? []));
  const seen = new Set<string>();
  const observations = candidates.flatMap(item => {
    const m = parseMetar(item.raw, new Date(now));
    if (!m || m.station !== icao || !validTime(Date.parse(m.time)) || Date.parse(m.time) > now || seen.has(m.time)) return [];
    seen.add(m.time);
    return [{ metar: m, source: item.source, fetchedAt: item.fetchedAt ?? (input.history?.[icao]?.includes(item) ? input.historyFetchedAt : undefined) }];
  }).sort((a, b) => Date.parse(a.metar.time) - Date.parse(b.metar.time));
  const latest = observations.at(-1);
  let current = textFor(lang, 'Latest METAR unavailable.', 'Dernier METAR indisponible.');
  if (latest) {
    const aged = now - Date.parse(latest.metar.time) > 90 * MINUTE;
    const refreshError = refreshFailed('METAR', latest.source);
    const stale = aged || refreshError;
    current = `${shortTime(latest.metar.time, 'utc', 'UTC')}${stale ? textFor(lang, ' STALE', ' ANCIEN') : ''}: ${conditionsText(latest.metar, lang)}.`;
    sources.push(provenance('METAR', latest.source, latest.metar.time, latest.metar.raw, { stale, ...(latest.fetchedAt ? { fetchedAt: latest.fetchedAt } : {}) }));
    if (aged) warn('Latest METAR is over 90 minutes old.', 'Le dernier METAR date de plus de 90 minutes.');
    if (refreshError) warn('METAR refresh failed; the last retrieved report is retained.', 'Actualisation METAR échouée; dernier bulletin récupéré conservé.');
    if (latest.metar.errors.length || latest.metar.cat.partial) warn('METAR decoding is incomplete; check the original.', 'Décodage METAR incomplet; consulter le texte original.');
  } else warn('No current official METAR verified.', 'Aucun METAR officiel actuel vérifié.');

  let taf = station?.taf ?? null;
  if (taf && (taf.station !== icao || !validTime(Date.parse(taf.issued)) || Date.parse(taf.issued) > now || Date.parse(taf.validTo) <= now || Date.parse(taf.validTo) <= Date.parse(taf.validFrom))) {
    warn('TAF expired, future-dated or invalid; not used for the outlook.', 'TAF expiré, daté dans le futur ou invalide; exclu des prévisions.');
    taf = null;
  }
  if (taf) {
    const aged = now - Date.parse(taf.issued) > 6 * HOUR;
    const refreshError = refreshFailed('TAF', station?.tafSource ?? null);
    const stale = aged || refreshError;
    sources.push(provenance('TAF', station?.tafSource ?? null, taf.issued, taf.raw,
      { validFrom: taf.validFrom, validTo: taf.validTo, stale }));
    if (aged) warn('TAF issue is over 6 hours old; check for amendments.', 'TAF émis il y a plus de 6 heures; vérifier les amendements.');
    if (refreshError) warn('TAF refresh failed; the last retrieved forecast is retained.', 'Actualisation TAF échouée; dernière prévision récupérée conservée.');
    if (taf.errors.length) warn('TAF decoding is incomplete; check the original.', 'Décodage TAF incomplet; consulter le texte original.');
    if (Date.parse(taf.validTo) < window.end) warn(`TAF coverage ends at ${shortTime(taf.validTo, 'local', window.timezone)} local, before 18:00.`, `Le TAF se termine à ${shortTime(taf.validTo, 'local', window.timezone)} locales, avant 18:00.`);
    if (Date.parse(taf.validFrom) > Math.max(window.to, now)) warn('TAF does not cover the start of the daytime outlook.', 'Le TAF ne couvre pas le début de la période de jour.');
  } else warn('Usable official TAF unavailable; daytime conditions cannot be established.', 'TAF officiel exploitable indisponible; conditions de jour non établies.');

  const observedStartup = observations.filter(o => Date.parse(o.metar.time) >= window.from && Date.parse(o.metar.time) <= window.to);
  const startupParts: string[] = [];
  if (observedStartup.length) {
    // Retain meaningful SPECI changes between the endpoints (including an
    // intervening low-visibility period that recovered before 06:00).
    const selected = observedStartup.filter((o, i, all) => i === 0 || i === all.length - 1 ||
      conditionsText(o.metar, lang) !== conditionsText(all[i - 1].metar, lang));
    for (const o of selected) {
      startupParts.push(`${shortTime(o.metar.time, 'local', window.timezone)} ${textFor(lang, 'observed', 'observé')}: ${conditionsText(o.metar, lang)}`);
      if (!sources.some(s => s.kind === 'METAR' && s.time === o.metar.time)) sources.push(provenance('METAR', o.source, o.metar.time, o.metar.raw,
        o.fetchedAt ? { fetchedAt: o.fetchedAt } : {}));
    }
  }
  // A newer TAF is never used retrospectively to reconstruct an unobserved startup.
  const startupForecast = taf && now < window.to
    ? periods(taf, Math.max(window.from, now), window.to) : [];
  if (startupForecast.length) startupParts.push(...startupForecast.map(p => `${textFor(lang, 'Forecast', 'Prévu')} ${periodText(p, window.timezone, lang)}`));
  let kind: AirportWeatherBrief['startup']['kind'] = observedStartup.length ? (startupForecast.length ? 'mixed' : 'observed') : startupForecast.length ? 'forecast' : 'missing';
  if (now < window.to) warn('Startup is not complete; later startup observations are not yet due.', 'Démarrage non terminé; les observations suivantes ne sont pas encore dues.');
  const expectedEnd = Math.min(now, window.to);
  if (now >= window.from && (!observedStartup.length || Date.parse(observedStartup[0].metar.time) > window.from + 20 * MINUTE ||
      (now >= window.to && Date.parse(observedStartup.at(-1)!.metar.time) < expectedEnd - 20 * MINUTE))) {
    warn('Startup observation coverage is incomplete; missing periods are not reconstructed.', 'Couverture des observations au démarrage incomplète; périodes manquantes non reconstituées.');
  }
  if (!startupParts.length) {
    kind = 'missing';
    startupParts.push(textFor(lang, 'Startup baseline unavailable.', 'Situation au démarrage indisponible.'));
  }
  const dayPeriods = taf ? periods(taf, Math.max(window.to, Date.parse(taf.validFrom)), window.end) : [];
  const daytime = dayPeriods.map(p => periodText(p, window.timezone, lang));
  if (!daytime.length) daytime.push(textFor(lang, 'Daytime forecast unavailable.', 'Prévisions de jour indisponibles.'));
  const significant = [...dayPeriods.map(p => p.cond), ...startupForecast.map(p => p.cond), ...observedStartup.map(o => o.metar)];
  const phenomenon = taf && dayPeriods.length ? phenomenonFor(significant) : 'missing';
  let impact: string | null = null;
  if (phenomenon === 'winter') impact = textFor(lang, 'Operational watch (inference): de-icing and surface-treatment workload may affect throughput.', 'Vigilance opérationnelle (déduction) : le dégivrage et le traitement des surfaces peuvent affecter le débit.');
  if (phenomenon === 'convection') impact = textFor(lang, 'Operational watch (inference): convection may affect arrival routes and sequencing.', 'Vigilance opérationnelle (déduction) : la convection peut affecter les routes d’arrivée et le séquencement.');
  if (phenomenon === 'wind') impact = textFor(lang, 'Operational watch (inference): stronger winds or gusts may affect sequencing.', 'Vigilance opérationnelle (déduction) : les vents forts ou les rafales peuvent affecter le séquencement.');
  if (phenomenon === 'low') impact = textFor(lang, 'Operational watch (inference): low ceiling/visibility periods may affect arrival capacity.', 'Vigilance opérationnelle (déduction) : les périodes de bas plafond/visibilité peuvent affecter la capacité d’arrivée.');
  if (dayPeriods.some(p => p.kind === 'tempo' || p.kind === 'prob' || p.kind === 'transition')) warn('TEMPO is intermittent; PROB is conditional; BECMG timing is a window.', 'TEMPO est intermittent; PROB est conditionnel; BECMG indique une plage de transition.');
  if (input.historyFailed && now >= window.from && !observedStartup.length) warn('Official METAR history retrieval failed.', 'Récupération de l’historique METAR officiel échouée.');
  return { icao, timezone: window.timezone, localDate: window.date,
    startup: { from: iso(window.from), to: iso(window.to), kind, text: startupParts.join('; ') },
    current, daytime, phenomenon, impact, warnings, sources };
}

/** A source-led deterministic brief. It never extrapolates a forecast, invents
 * runway configuration/AAR, uses model calls, or treats TEMPO/PROB as prevailing. */
export function buildWeatherBriefing(input: WeatherBriefingInput): WeatherBriefing {
  if (!validTime(input.now) || (input.scheduledFor != null && !validTime(input.scheduledFor))) throw Error('Invalid briefing time');
  const lang = input.language;
  const forecastDate = dayKey(input.scheduledFor ?? input.now, 'local', 'America/Toronto');
  const airports = BRIEFING_HUBS.map(id => airportBrief(id, input));
  const title = textFor(lang, 'NOC weather briefing', 'Briefing météo NOC');
  const headings: Record<Phenomenon, string> = lang === 'fr' ? {
    winter: 'Neige / précipitations hivernales', convection: 'Convection', low: 'Bas plafonds / visibilité',
    wind: 'Vents forts / rafales', rain: 'Pluie / bruine', quiet: 'Conditions de jour favorables', missing: 'Données insuffisantes',
  } : {
    winter: 'Snow / wintry precipitation', convection: 'Convection', low: 'Low ceilings / visibility',
    wind: 'Stronger winds / gusts', rain: 'Rain / drizzle', quiet: 'Favourable daytime conditions', missing: 'Insufficient data',
  };
  const lines = [`${title} — ${forecastDate}`, `${textFor(lang, 'As of', 'À')} ${iso(input.now).slice(0, 16).replace('T', ' ')}Z`,
    textFor(lang, 'Startup 05:00–06:00 local; daytime outlook through 18:00 local. Winds true.', 'Démarrage 05:00–06:00 locales; prévisions de jour jusqu’à 18:00 locales. Vents vrais.')];
  const order: Phenomenon[] = ['convection', 'winter', 'low', 'wind', 'rain', 'quiet', 'missing'];
  for (const group of order) {
    const members = airports.filter(a => a.phenomenon === group);
    if (!members.length) continue;
    lines.push('', headings[group]);
    for (const a of members) {
      lines.push(`• ${a.icao} — ${textFor(lang, 'Startup', 'Démarrage')} 05:00–06:00 ${zoneLabel(a.startup.from, a.timezone)}: ${a.startup.text}`,
        `  ${textFor(lang, 'Latest', 'Dernier')} METAR ${a.current}`,
        ...a.daytime.map(t => `  ${t}`));
      if (a.impact) lines.push(`  ${a.impact}`);
    }
  }
  const uncertainty = textFor(lang, 'TEMPO is intermittent; PROB is conditional; BECMG timing is a window.', 'TEMPO est intermittent; PROB est conditionnel; BECMG indique une plage de transition.');
  const warnings = airports.flatMap(a => a.warnings.filter(w => w !== uncertainty).map(w => `${a.icao}: ${w}`));
  if (airports.some(a => a.warnings.includes(uncertainty))) warnings.push(uncertainty);
  if (warnings.length) lines.push('', textFor(lang, 'Data / uncertainty', 'Données / incertitudes'), ...warnings.map(w => `• ${w}`));
  lines.push('', textFor(lang, 'Sources (observation / issue times)', 'Sources (heures d’observation / d’émission)'));
  for (const a of airports) {
    const latest = a.sources.find(s => s.kind === 'METAR'), taf = a.sources.find(s => s.kind === 'TAF');
    lines.push(`${a.icao}: METAR ${latest?.time ? shortTime(latest.time, 'utc', 'UTC') : '—'} / TAF ${taf?.time ? shortTime(taf.time, 'utc', 'UTC') : '—'}; ${[...new Set(a.sources.map(s => s.provider))].join(', ') || '—'}`);
  }
  return { version: 1, title, generatedAt: iso(input.now), forecastDate, language: lang,
    text: lines.join('\n'), warnings, sources: airports.flatMap(a => a.sources), airports };
}
