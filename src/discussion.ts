// Rule-based outlook + short meteorologist-style discussion for the hub airports.
// Principles: aerodrome conditions come only from the TAF and only within its validity; the ECCC city forecast
// is used for temperatures, precipitation timing and broader trends and is always labelled as such; nothing is
// extrapolated, and uncertainty (TEMPO/PROB, end of TAF, day 2–3) is stated explicitly.
import { CAT_ORDER, worse } from '../shared/flightcat';
import { describeWx } from '../shared/elements';
import type { Conditions, FlightCat, Metar, Taf, Wind } from '../shared/types';
import { addDays, shortTime, startOfDay, tzAbbrev } from '../shared/tz';
import { components } from '../shared/wind';
import type { Airport } from './airports';
import type { Lang } from './store';
import { metresAfter } from './decode';

export interface CityPeriod { name: string; label: string; summary: string | null; abbr: string | null; pop: number | null; tempClass: string | null; temp: number | null; winds: Array<{ speed: number | null; gust: number | null; dir: string | null; bearing: number | null }>; precipTypes: string[]; }
export interface CityForecast { city: string; issued: string | null; periods: CityPeriod[]; hourly: Array<{ t: string; cond: string | null; temp: number | null; lop: number | null; windSpd: number | null; windDir: string | null; gust: number | null }>; warnings: Array<{ type: string | null; priority: string | null; description: string | null; url?: string | null }>; fetchedAt?: string; url?: string; }

export type Period = 'full' | 'night' | 'morning' | 'afternoon' | 'evening' | 'day';
const PERIOD_H: Record<Period, [number, number]> = { full: [0, 24], night: [0, 6], morning: [6, 12], afternoon: [12, 18], evening: [18, 24], day: [6, 18] };

export interface OutlookResult {
  window: [number, number];
  temp: string; precip: string; wind: string; ifr: string; sig: string;
  worstCat: FlightCat | null;
  discussion: string[];
  confidence: 'high' | 'mod' | 'low' | 'none';
  tafCovers: 'full' | 'partial' | 'none';
  tafValidTo: string | null;
  cityIssued: string | null;
  notes: string[];
}

const KMH_KT = 0.539957;
const L = (lang: Lang, en: string, fr: string) => (lang === 'fr' ? fr : en);
const kt = (kmh: number | null | undefined) => (kmh == null ? null : Math.round(kmh * KMH_KT));

function windPhrase(w: Wind | null, lang: Lang): string {
  if (!w) return '—';
  if (w.calm) return L(lang, 'calm', 'calme');
  const g = w.gust ? L(lang, ` gusting ${w.gust}`, ` en rafales à ${w.gust}`) : '';
  if (w.variable || w.dir == null) return L(lang, `variable ${w.speed} kt${g}`, `variable ${w.speed} kt${g}`);
  return `${String(w.dir).padStart(3, '0')}° ${w.speed} kt${g}`;
}

const precipKind = (cond: string | null | undefined): string | null => {
  if (!cond) return null;
  const c = cond.toLowerCase();
  if (/thunder|orage/.test(c)) return 'ts';
  if (/freezing|verglaçant/.test(c)) return 'fz';
  if (/ice pellet|grésil|granules/.test(c)) return 'pl';
  if (/flurr|averses de neige/.test(c)) return 'flurries';
  if (/snow|neige/.test(c)) return 'snow';
  if (/drizzle|bruine/.test(c)) return 'dz';
  if (/rain|shower|pluie|averse/.test(c)) return 'rain';
  return null;
};
const KIND_TXT: Record<string, [string, string]> = {
  ts: ['thunderstorms', 'orages'], fz: ['freezing precipitation', 'précipitations verglaçantes'], pl: ['ice pellets', 'grésil'],
  flurries: ['flurries', 'averses de neige'], snow: ['snow', 'neige'], dz: ['drizzle', 'bruine'], rain: ['rain', 'pluie'],
};

/** Map ECCC periods to (dayOffset, night) relative to the issue day. */
function mapPeriods(periods: CityPeriod[]): Array<{ p: CityPeriod; day: number; night: boolean }> {
  const out: Array<{ p: CityPeriod; day: number; night: boolean }> = [];
  let day = 0;
  periods.forEach((p, i) => {
    const night = /night|tonight|soir|nuit/i.test(`${p.label} ${p.name}`) || p.tempClass === 'low';
    if (i > 0 && !night) day += 1;
    out.push({ p, day, night });
  });
  return out;
}

export function buildOutlook(o: {
  icao: string; ap: Airport | null; metar: Metar | null; taf: Taf | null; city: CityForecast | null; dayIdx: number; period: Period; lang: Lang; mode: 'utc' | 'local'; now: number;
  /** add metres after statute miles (Settings → Visibility) */
  metres?: boolean;
}): OutlookResult {
  const { lang, ap, taf, metar, city, now } = o;
  const tz = ap?.tz ?? 'UTC';
  const day0 = startOfDay(now, 'local', tz);
  const dayStart = addDays(day0, o.dayIdx, 'local', tz).getTime();
  const [h0, h1] = PERIOD_H[o.period];
  let ws = dayStart + h0 * 3600_000;
  const we = dayStart + h1 * 3600_000;
  if (ws < now && we > now) ws = now;
  const past = we <= now;
  const abbr = tzAbbrev(ws, tz, lang === 'fr' ? 'fr-CA' : 'en-CA');
  const T = (ms: number | string) => {
    const m = typeof ms === 'string' ? Date.parse(ms) : ms;
    return o.mode === 'utc' ? shortTime(m, 'utc', tz) : `${shortTime(m, 'local', tz)} ${abbr}`;
  };
  const notes: string[] = [];
  /** heights with the thousands separator of the language, as everywhere else in Vigie ("3,800 ft", "3 800 pi") */
  const ft = (n: number) => new Intl.NumberFormat(lang === 'fr' ? 'fr-CA' : 'en-CA').format(n);

  // ---------------- TAF within window (never beyond validity)
  let tafCovers: OutlookResult['tafCovers'] = 'none';
  let worstPrev: { cat: FlightCat; from: number; to: number; cond: Conditions } | null = null;
  let worstOvl: { cat: FlightCat; from: number; to: number; kind: string; prob?: number; cond: Conditions; raw: string } | null = null;
  const tafWinds: Array<{ at: number; w: Wind }> = [];
  const tafWx = new Set<string>();
  let tafCb = false;
  let firstLowering: { at: number; cat: FlightCat; cond: Conditions } | null = null;
  let improving: { at: number; cat: FlightCat } | null = null;
  if (taf) {
    const vf = Date.parse(taf.validFrom), vt = Date.parse(taf.validTo);
    const cs = Math.max(ws, vf), ce = Math.min(we, vt, Date.parse(taf.validTo));
    if (ce > cs) tafCovers = cs <= ws + 60_000 && ce >= we - 60_000 ? 'full' : 'partial';
    let prevCat: FlightCat | null = null;
    for (const s of taf.prevailing) {
      const a = Math.max(Date.parse(s.from), cs), b = Math.min(Date.parse(s.to), ce);
      if (b <= a) continue;
      const c = s.cat.cat;
      if (c && (!worstPrev || CAT_ORDER.indexOf(c) > CAT_ORDER.indexOf(worstPrev.cat))) worstPrev = { cat: c, from: a, to: b, cond: s.cond };
      if (c && prevCat && CAT_ORDER.indexOf(c) > CAT_ORDER.indexOf(prevCat) && !firstLowering) firstLowering = { at: a, cat: c, cond: s.cond };
      if (c && prevCat && CAT_ORDER.indexOf(c) < CAT_ORDER.indexOf(prevCat) && firstLowering && !improving) improving = { at: a, cat: c };
      prevCat = c ?? prevCat;
      if (s.cond.wind) tafWinds.push({ at: a, w: s.cond.wind });
      s.cond.wx.forEach(w => tafWx.add(w));
      if (s.cond.clouds.some(cl => cl.type === 'CB')) tafCb = true;
    }
    if (!firstLowering && worstPrev && metar?.cat.cat && o.dayIdx === 0 && CAT_ORDER.indexOf(worstPrev.cat) > CAT_ORDER.indexOf(metar.cat.cat)) firstLowering = { at: worstPrev.from, cat: worstPrev.cat, cond: worstPrev.cond };
    for (const g of taf.groups) {
      if (g.kind !== 'TEMPO' && g.kind !== 'PROB') continue;
      const a = Math.max(Date.parse(g.from), cs), b = Math.min(Date.parse(g.to), ce);
      if (b <= a) continue;
      g.cond.wx.forEach(w => tafWx.add(w));
      if (g.cond.clouds.some(cl => cl.type === 'CB')) tafCb = true;
      const c = g.cat.cat;
      if (c && (!worstOvl || CAT_ORDER.indexOf(c) > CAT_ORDER.indexOf(worstOvl.cat))) worstOvl = { cat: c, from: a, to: b, kind: g.kind, prob: g.prob, cond: g.cond, raw: g.raw };
    }
  }

  // ---------------- City forecast (regional) — periods and hourly
  const mapped = city ? mapPeriods(city.periods) : [];
  const issuedDay = city?.issued ? Math.round((startOfDay(Date.parse(city.issued), 'local', tz).getTime() - day0.getTime()) / 86400_000) : 0;
  const forDay = mapped.filter(m => m.day + issuedDay === o.dayIdx);
  const dayP = forDay.find(m => !m.night)?.p ?? null;
  const nightP = forDay.find(m => m.night)?.p ?? null;
  const hours = (city?.hourly ?? []).filter(h => { const x = Date.parse(h.t); return x >= ws && x < we; });
  const wetHours = hours.filter(h => (h.lop ?? 0) >= 50 || precipKind(h.cond));
  const kinds = new Set(wetHours.map(h => precipKind(h.cond)).filter(Boolean) as string[]);
  const temps = hours.map(h => h.temp).filter((x): x is number => x != null);

  // ---------------- fields
  let temp = '—';
  if (temps.length >= 3) temp = `${Math.min(...temps)}° → ${Math.max(...temps)}°C`;
  else if (dayP?.temp != null || nightP?.temp != null) {
    const hi = dayP?.temp, lo = nightP?.temp;
    temp = [hi != null ? L(lang, `high ${hi}°`, `max ${hi}°`) : null, lo != null ? L(lang, `low ${lo}°`, `min ${lo}°`) : null].filter(Boolean).join(' · ') + 'C';
  }

  // "None expected" only when a forecast covers the period and shows none: with no city forecast and no TAF the
  // line is "—" (not known), and precipitation in the TAF is never placed after a "none expected".
  const tafPrecip = [...tafWx].filter(w => !/^[-+]?(VC|BL|DR|MI|BC|PR)/.test(w) && /(DZ|RA|SN|SG|IC|PL|GR|GS|UP)/.test(w));
  const cityKnown = hours.length > 0 || dayP != null || nightP != null;
  const noneTxt = cityKnown ? L(lang, 'none expected', 'aucune prévue') : tafCovers !== 'none' ? L(lang, 'none in the TAF', 'aucune au TAF') : '—';
  let precip = noneTxt;
  let cityDry = true;
  if (wetHours.length) {
    const k = [...kinds].map(x => KIND_TXT[x][lang === 'fr' ? 1 : 0]).join(L(lang, ' and ', ' et ')) || L(lang, 'precipitation', 'précipitations');
    precip = `${k} ${T(Date.parse(wetHours[0].t))}–${T(Date.parse(wetHours[wetHours.length - 1].t) + 3600_000)}`;
    cityDry = false;
  } else if (!hours.length && (dayP || nightP)) {
    const p = (o.period === 'night' || o.period === 'evening') ? nightP ?? dayP : dayP ?? nightP;
    const k = precipKind(p?.abbr) ?? (p?.precipTypes[0] ? precipKind(p.precipTypes[0]) : null);
    precip = k ? `${KIND_TXT[k][lang === 'fr' ? 1 : 0]}${p?.pop ? ` ${p.pop}%` : ''}` : (p?.abbr ?? noneTxt);
    cityDry = !k && !p?.abbr;
  }
  if (tafWx.size) {
    const codes = `TAF ${[...tafWx].slice(0, 4).join(' ')}`;
    precip = cityDry && tafPrecip.length ? (cityKnown ? `${codes} (${L(lang, 'city forecast: none', 'prévision urbaine : aucune')})` : codes) : `${precip} · ${codes}`;
  }

  let wind = '—';
  if (tafWinds.length) {
    const first = tafWinds[0].w, last = tafWinds[tafWinds.length - 1].w;
    const maxG = Math.max(...tafWinds.map(x => x.w.gust ?? x.w.speed));
    wind = first === last || windPhrase(first, lang) === windPhrase(last, lang) ? windPhrase(first, lang) : `${windPhrase(first, lang)} → ${windPhrase(last, lang)}`;
    if (maxG >= 25) wind += L(lang, ` (max gust ${maxG})`, ` (rafale max ${maxG})`);
  } else {
    const ws2 = [...(dayP?.winds ?? []), ...(nightP?.winds ?? [])].filter(w => w.speed != null);
    const hw = hours.filter(h => h.windSpd != null);
    if (hw.length) {
      const mx = Math.max(...hw.map(h => h.windSpd!)), mg = Math.max(0, ...hw.map(h => h.gust ?? 0));
      wind = `${hw[0].windDir ?? ''} ${kt(hw[0].windSpd)}→${hw[hw.length - 1].windDir ?? ''} ${kt(hw[hw.length - 1].windSpd)} kt${mg ? L(lang, ` gust ${kt(mg)}`, ` rafales ${kt(mg)}`) : ''} · max ${kt(mx)} kt (${L(lang, 'city', 'ville')})`;
    } else if (ws2.length) {
      const top = ws2.reduce((a, b) => ((b.speed ?? 0) > (a.speed ?? 0) ? b : a));
      wind = `${top.dir ?? ''} ${kt(top.speed)} kt${top.gust ? L(lang, ` gust ${kt(top.gust)}`, ` rafales ${kt(top.gust)}`) : ''} (${L(lang, 'city', 'ville')})`;
    }
  }

  let ifr = '';
  if (tafCovers === 'none') ifr = L(lang, 'no TAF for this period', 'aucun TAF pour cette période');
  else if (worstPrev) {
    ifr = `${worstPrev.cat} ${T(worstPrev.from)}–${T(worstPrev.to)}`;
    if (worstOvl && CAT_ORDER.indexOf(worstOvl.cat) > CAT_ORDER.indexOf(worstPrev.cat)) ifr += ` · ${worstOvl.kind === 'PROB' ? `PROB${worstOvl.prob}` : 'TEMPO'} ${worstOvl.cat}`;
    if (tafCovers === 'partial') ifr += ` (${L(lang, 'TAF ends', 'fin du TAF')} ${T(taf!.validTo)})`;
  }
  const worstCat = worse(worstPrev?.cat ?? null, null);

  const sigs: string[] = [];
  if (tafCb || [...tafWx].some(w => /TS/.test(w)) || kinds.has('ts') || /thunder|orage/i.test(`${dayP?.summary ?? ''} ${nightP?.summary ?? ''}`)) sigs.push(L(lang, 'convection (TS/CB)', 'convection (TS/CB)'));
  if ([...tafWx].some(w => /FZ|PL/.test(w)) || kinds.has('fz') || kinds.has('pl')) sigs.push(L(lang, 'freezing precipitation', 'précipitations verglaçantes'));
  if ([...tafWx].some(w => /\+SN|BLSN/.test(w))) sigs.push(L(lang, 'heavy or blowing snow', 'neige forte ou poudrerie'));
  const maxGust = Math.max(0, ...tafWinds.map(x => x.w.gust ?? 0));
  if (maxGust >= 30) sigs.push(L(lang, `gusts ${maxGust} kt`, `rafales ${maxGust} kt`));
  if (o.dayIdx <= 1 && city?.warnings?.length) sigs.push(...city.warnings.map(w => w.description ?? '').filter(Boolean));
  const sig = sigs.join(' · '); // empty: nothing significant (the row is not shown)

  // ---------------- confidence
  let confidence: OutlookResult['confidence'] = 'high';
  if (tafCovers === 'none' && !cityKnown) confidence = 'none'; // nothing forecast for this period reached Vigie
  else if (o.dayIdx >= 2 || tafCovers === 'none') confidence = 'low';
  else if (tafCovers === 'partial' || worstOvl?.kind === 'PROB' || o.dayIdx === 1) confidence = 'mod';

  // ---------------- discussion
  const d: string[] = [];
  if (past) {
    d.push(L(lang, 'This period has already passed.', 'Cette période est déjà écoulée.'));
    return { window: [ws, we], temp, precip, wind, ifr, sig, worstCat, discussion: d, confidence, tafCovers, tafValidTo: taf?.validTo ?? null, cityIssued: city?.issued ?? null, notes };
  }
  const s1: string[] = [];
  if (o.dayIdx === 0 && metar) {
    const layer = metar.ceilingFt != null ? L(lang, `a ${ft(metar.ceilingFt)} ft ceiling`, `un plafond à ${ft(metar.ceilingFt)} pi`) : L(lang, 'no ceiling', 'aucun plafond');
    const wxs = metar.wx.length ? `, ${metar.wx.map(w => describeWx(w, lang)).join(', ')}` : '';
    s1.push(L(lang, `Currently ${metar.cat.cat ?? '—'} with ${layer}${wxs}; wind ${windPhrase(metar.wind, lang)}.`, `Actuellement ${metar.cat.cat ?? '—'} avec ${layer}${wxs}; vent ${windPhrase(metar.wind, lang)}.`));
  }
  if (wetHours.length) {
    const k = [...kinds].map(x => KIND_TXT[x][lang === 'fr' ? 1 : 0]).join(L(lang, ' and ', ' et ')) || L(lang, 'precipitation', 'des précipitations');
    s1.push(L(lang, `The city forecast brings ${k} from about ${T(Date.parse(wetHours[0].t))}, easing by ${T(Date.parse(wetHours[wetHours.length - 1].t) + 3600_000)}.`, `La prévision urbaine annonce ${k} à partir d’environ ${T(Date.parse(wetHours[0].t))}, diminuant vers ${T(Date.parse(wetHours[wetHours.length - 1].t) + 3600_000)}.`));
  } else if (!hours.length && (dayP?.summary || nightP?.summary)) {
    const p = (o.period === 'night' || o.period === 'evening') ? nightP ?? dayP : dayP ?? nightP;
    if (p?.abbr) s1.push(L(lang, `The city forecast for ${p.label || p.name} calls for ${p.abbr.toLowerCase()}${p.pop ? ` (${p.pop}% chance of precipitation)` : ''}.`, `La prévision urbaine pour ${p.label || p.name} annonce : ${p.abbr.toLowerCase()}${p.pop ? ` (probabilité de précipitations ${p.pop} %)` : ''}.`));
  }
  if (s1.length) d.push(s1.join(' '));

  if (tafCovers !== 'none' && taf) {
    const s2: string[] = [];
    if (firstLowering) {
      const c = firstLowering.cond;
      const why = [c.ceilingFt != null ? L(lang, `ceilings near ${ft(c.ceilingFt)} ft`, `plafonds vers ${ft(c.ceilingFt)} pi`) : null, c.vis?.sm != null && c.vis.sm < 6 ? `${c.vis.sm < 1 ? c.vis.sm.toFixed(2).replace(/0+$/, '') : c.vis.sm} SM${metresAfter(c.vis.sm, lang, Boolean(o.metres))}` : null, c.wx.length ? c.wx.map(w => describeWx(w, lang)).join(', ') : null].filter(Boolean).join(L(lang, ' and ', ' et '));
      s2.push(L(lang, `The TAF lowers conditions to ${firstLowering.cat} around ${T(firstLowering.at)}${why ? ` with ${why}` : ''}`, `Le TAF abaisse les conditions à ${firstLowering.cat} vers ${T(firstLowering.at)}${why ? ` avec ${why}` : ''}`) + (improving ? L(lang, `, improving to ${improving.cat} after ${T(improving.at)}.`, `, s’améliorant à ${improving.cat} après ${T(improving.at)}.`) : '.'));
    } else if (worstPrev) {
      s2.push(L(lang, `The TAF keeps prevailing conditions ${worstPrev.cat === 'VFR' ? 'VFR' : `at worst ${worstPrev.cat}`} through this period.`, `Le TAF maintient des conditions dominantes ${worstPrev.cat === 'VFR' ? 'VFR' : `au pire ${worstPrev.cat}`} pendant cette période.`));
    }
    if (worstOvl && (!worstPrev || CAT_ORDER.indexOf(worstOvl.cat) > CAT_ORDER.indexOf(worstPrev.cat))) {
      const lbl = worstOvl.kind === 'PROB' ? `PROB${worstOvl.prob}` : 'TEMPO';
      const ph = worstOvl.cond.wx.map(w => describeWx(w, lang)).join(', ');
      s2.push(L(lang, `${lbl} allows ${worstOvl.cat}${ph ? ` in ${ph}` : ''} ${T(worstOvl.from)}–${T(worstOvl.to)} — a ${worstOvl.kind === 'PROB' ? 'possibility' : 'temporary fluctuation'}, not the prevailing forecast.`, `${lbl} permet ${worstOvl.cat}${ph ? ` (${ph})` : ''} ${T(worstOvl.from)}–${T(worstOvl.to)} — ${worstOvl.kind === 'PROB' ? 'une possibilité' : 'une fluctuation temporaire'}, non la prévision dominante.`));
    }
    if (tafWinds.length >= 2) {
      const a = tafWinds[0].w, b = tafWinds[tafWinds.length - 1].w;
      if (windPhrase(a, lang) !== windPhrase(b, lang)) s2.push(L(lang, `Wind ${windPhrase(a, lang)} becoming ${windPhrase(b, lang)} by ${T(tafWinds[tafWinds.length - 1].at)}.`, `Vent ${windPhrase(a, lang)} devenant ${windPhrase(b, lang)} vers ${T(tafWinds[tafWinds.length - 1].at)}.`));
    }
    if (s2.length) d.push(s2.join(' '));
  }

  // operational significance (facts only — no thresholds applied)
  const ops: string[] = [];
  const strongest = tafWinds.reduce<Wind | null>((m, x) => (!m || (x.w.gust ?? x.w.speed) > (m.gust ?? m.speed) ? x.w : m), null);
  if (strongest && ap && strongest.dir != null && (strongest.gust ?? strongest.speed) >= 15) {
    const ends = ap.runways.flatMap(r => r.ends).filter(e => e.hdgTrue != null);
    const comps = ends.map(e => ({ id: e.id, c: components(strongest.dir!, strongest.gust ?? strongest.speed, e.hdgTrue!) })).filter(x => x.c.head >= 0);
    comps.sort((x, y) => x.c.cross - y.c.cross);
    if (comps.length) {
      const best = comps[0], worst = comps[comps.length - 1];
      ops.push(L(lang, `At the strongest forecast wind (${windPhrase(strongest, lang)}), runway ${best.id} is best aligned (≈${Math.round(best.c.cross)} kt crosswind${strongest.gust ? ' in gusts' : ''})${worst.id !== best.id && worst.c.cross - best.c.cross >= 5 ? `; ${worst.id} would see ≈${Math.round(worst.c.cross)} kt` : ''}.`, `Au vent prévu le plus fort (${windPhrase(strongest, lang)}), la piste ${best.id} est la mieux alignée (≈${Math.round(best.c.cross)} kt de travers${strongest.gust ? ' en rafales' : ''})${worst.id !== best.id && worst.c.cross - best.c.cross >= 5 ? `; ${worst.id} aurait ≈${Math.round(worst.c.cross)} kt` : ''}.`));
    }
  }
  if (worstPrev && (worstPrev.cat === 'IFR' || worstPrev.cat === 'LIFR')) ops.push(L(lang, `Instrument conditions are forecast ${T(worstPrev.from)}–${T(worstPrev.to)}; expect approach and spacing effects during that window.`, `Des conditions aux instruments sont prévues ${T(worstPrev.from)}–${T(worstPrev.to)}; prévoir des effets sur les approches et l’espacement pendant cette période.`));
  if (sigs.some(s => /freezing|vergla/.test(s))) ops.push(L(lang, 'Freezing precipitation raises de-icing demand and can degrade runway surface conditions.', 'Les précipitations verglaçantes accroissent la demande de dégivrage et peuvent dégrader l’état des pistes.'));
  if (sigs.some(s => /convection/.test(s))) ops.push(L(lang, 'Convection may bring short-notice deviations and ramp closures (lightning).', 'La convection peut entraîner des déroutements à court préavis et des fermetures d’aire de trafic (foudre).'));
  if (ops.length) d.push(ops.join(' '));

  // limits and uncertainty
  const u: string[] = [];
  if (tafCovers === 'none') u.push(L(lang, 'No aerodrome forecast covers this period: ceiling and visibility are not forecast here, and the city forecast is not an aerodrome forecast.', 'Aucune prévision d’aérodrome ne couvre cette période : plafond et visibilité ne sont pas prévus ici, et la prévision urbaine n’est pas une prévision d’aérodrome.'));
  else if (tafCovers === 'partial' && taf) u.push(L(lang, `The TAF ends at ${T(taf.validTo)}; beyond that only the city forecast is available.`, `Le TAF se termine à ${T(taf.validTo)}; au-delà, seule la prévision urbaine est disponible.`));
  if (o.dayIdx >= 2) u.push(L(lang, 'Day 2–3 guidance is regional and less certain.', 'Les indications des jours 2–3 sont régionales et moins certaines.'));
  if (!city) u.push(L(lang, 'City forecast unavailable.', 'Prévision urbaine indisponible.'));
  if (u.length) d.push(u.join(' '));
  if (!d.length) d.push(L(lang, 'No significant change expected in the available forecasts.', 'Aucun changement significatif dans les prévisions disponibles.'));

  return { window: [ws, we], temp, precip, wind, ifr: ifr || '—', sig, worstCat, discussion: d, confidence, tafCovers, tafValidTo: taf?.validTo ?? null, cityIssued: city?.issued ?? null, notes };
}
