// Upstream adapters. Each returns raw source messages plus metadata; parsing is done by shared/.
import { XMLParser } from 'fast-xml-parser';
import { parseAadc } from '../shared/aadc';
import { parseNmsNat } from '../shared/tracks';
import { faaNavaidsToWire, faaPointsToWire, type FaaNavdata } from '../shared/navdata';
import { compactOverpass, overpassQuery, type AdmData } from '../shared/aerodrome';
import { cached, env, fetchUpstream, fetchUpstreamBytes, mapLimit, UpstreamError } from './http';

// ---------------------------------------------------------------- aviationweather.gov (NOAA AWC) Data API
// Public, documented: https://aviationweather.gov/data/api/  (rate-limited; we batch stations)

export interface RawWx { station: string; raw: string; source: string; time?: string; }

export async function awcMetars(ids: string[], force = false) {
  const url = `https://aviationweather.gov/api/data/metar?ids=${ids.join(',')}&format=json&hours=3`;
  return cached(`awc:metar:${ids.join(',')}`, 60_000, async () => {
    const r = await fetchUpstream(url, { accept: 'application/json' });
    if (!r.text.trim()) return [] as RawWx[];
    const arr = JSON.parse(r.text) as Array<{ icaoId: string; rawOb: string; reportTime?: string; name?: string }>;
    return arr.filter(x => x.rawOb).map(x => ({ station: x.icaoId, raw: x.rawOb, source: 'awc', time: x.reportTime }));
  }, { force });
}

/** Station name, position and country (documented AWC Data API). */
export async function awcStation(icao: string) {
  const url = `https://aviationweather.gov/api/data/stationinfo?ids=${icao}&format=json`;
  return cached(`awc:station:${icao}`, 24 * 3600_000, async () => {
    const r = await fetchUpstream(url, { accept: 'application/json', timeoutMs: 6000 });
    const arr = r.text.trim() ? JSON.parse(r.text) as Array<{ icaoId?: string; site?: string; lat?: number; lon?: number; elev?: number; state?: string; country?: string }> : [];
    const x = arr.find(a => a.icaoId === icao) ?? null;
    return x ? { icao, name: x.site ?? icao, lat: Number(x.lat), lon: Number(x.lon), elevM: x.elev ?? null, state: x.state ?? null, country: x.country ?? null } : null;
  });
}

/** PIREPs within `nm` of the airport over the last `hours` (documented AWC Data API). */
export async function awcPireps(icao: string, nm = 100, hours = 3, force = false) {
  const url = `https://aviationweather.gov/api/data/pirep?id=${icao}&distance=${nm}&age=${hours}&format=json`;
  return cached(`awc:pirep:${icao}:${nm}:${hours}`, 3 * 60_000, async () => {
    const r = await fetchUpstream(url, { accept: 'application/json' });
    const arr = r.text.trim() ? JSON.parse(r.text) as Array<{ rawOb?: string; obsTime?: number }> : [];
    return arr.filter(x => x.rawOb).map(x => ({ raw: String(x.rawOb), time: x.obsTime ? new Date(x.obsTime * 1000).toISOString() : null }));
  }, { force });
}

/** METARs (latest per station) and TAFs of the stations around a point (documented AWC Data API, bbox =
 *  minLat,minLon,maxLat,maxLon — verified live 2026-12-04). Distance filtering is left to the caller. */
export async function awcAround(lat: number, lon: number, nm: number, force = false) {
  const dLat = nm / 60, dLon = nm / 60 / Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const bbox = [lat - dLat, lon - dLon, lat + dLat, lon + dLon].map(x => x.toFixed(2)).join(',');
  return cached(`awc:around:${bbox}`, 5 * 60_000, async () => {
    const get = async (kind: 'metar' | 'taf') => {
      const r = await fetchUpstream(`https://aviationweather.gov/api/data/${kind}?bbox=${bbox}&format=json`, { accept: 'application/json', timeoutMs: 8000 });
      return r.text.trim() ? JSON.parse(r.text) as Array<{ icaoId?: string; name?: string; lat?: number; lon?: number; rawOb?: string; rawTAF?: string; obsTime?: number; fltCat?: string }> : [];
    };
    const [m, t] = await Promise.all([get('metar'), get('taf').catch(() => [])]);
    const latest = new Map<string, { id: string; name: string; lat: number; lon: number; raw: string; time: number; cat: string | null }>();
    for (const x of m) {
      if (!x.icaoId || !x.rawOb) continue;
      const cur = latest.get(x.icaoId);
      if (!cur || (x.obsTime ?? 0) > cur.time) latest.set(x.icaoId, { id: x.icaoId, name: x.name ?? x.icaoId, lat: Number(x.lat), lon: Number(x.lon), raw: x.rawOb, time: x.obsTime ?? 0, cat: x.fltCat ?? null });
    }
    const tafs = t.filter(x => x.icaoId && x.rawTAF).map(x => ({ id: x.icaoId!, name: x.name ?? x.icaoId!, lat: Number(x.lat), lon: Number(x.lon), raw: x.rawTAF! }));
    return { metars: [...latest.values()], tafs };
  }, { force });
}

export interface AwcWarning { raw: string; from: number; to: number; coords: Array<{ lat: number; lon: number }>; area: boolean; hazard: string | null }
/** International SIGMETs (Canadian FIRs included) and US SIGMETs/AIRMETs with their areas (documented AWC Data API). */
export async function awcWarnings(force = false) {
  return cached('awc:warnings', 5 * 60_000, async () => {
    const get = async (path: string) => { const r = await fetchUpstream(`https://aviationweather.gov/api/data/${path}?format=json`, { accept: 'application/json' }); return r.text.trim() ? JSON.parse(r.text) as Array<Record<string, unknown>> : []; };
    const [intl, us] = await Promise.all([get('isigmet'), get('airsigmet').catch(() => [])]);
    const conv = (x: Record<string, unknown>, raw: unknown): AwcWarning => ({
      raw: String(raw ?? '').trim(), from: Number(x.validTimeFrom) * 1000, to: Number(x.validTimeTo) * 1000,
      coords: Array.isArray(x.coords) ? (x.coords as Array<{ lat: number; lon: number }>).map(c => ({ lat: Number(c.lat), lon: Number(c.lon) })) : [],
      area: x.geom == null || x.geom === 'AREA', hazard: (x.hazard as string) ?? null,
    });
    return [...intl.map(x => conv(x, x.rawSigmet)), ...us.map(x => conv(x, x.rawAirSigmet))].filter(w => w.raw && w.coords.length);
  }, { force });
}

export async function awcTafs(ids: string[], force = false) {
  const url = `https://aviationweather.gov/api/data/taf?ids=${ids.join(',')}&format=json`;
  return cached(`awc:taf:${ids.join(',')}`, 5 * 60_000, async () => {
    const r = await fetchUpstream(url, { accept: 'application/json' });
    if (!r.text.trim()) return [] as RawWx[];
    const arr = JSON.parse(r.text) as Array<{ icaoId: string; rawTAF: string; issueTime?: string }>;
    return arr.filter(x => x.rawTAF).map(x => ({ station: x.icaoId, raw: x.rawTAF, source: 'awc', time: x.issueTime }));
  }, { force });
}

// ---------------------------------------------------------------- NAV CANADA CFPS (public "Weather and NOTAM" back end)
// Undocumented JSON used by https://plan.navcanada.ca/wxrecall/ — no login. One site and one product per request.

export interface CfpsItem {
  type: string; pk: string; location: string | null; startValidity: string | null; endValidity: string | null; text: string; hasError?: boolean;
}

async function cfps(site: string, alpha: string, extra = '', ttl = 60_000, force = false) {
  const url = `https://plan.navcanada.ca/weather/api/alpha/?site=${site}&alpha=${alpha}${extra}`;
  return cached(`cfps:${alpha}:${site}${extra}`, ttl, async () => {
    const r = await fetchUpstream(url, { accept: 'application/json', timeoutMs: 9000 });
    const j = JSON.parse(r.text) as { meta?: { now?: string; messages?: unknown[] }; data?: CfpsItem[] };
    return { items: (j.data ?? []).filter(d => d.type === alpha), meta: j.meta ?? {}, url };
  }, { force });
}

export const cfpsMetar = (site: string, force = false) => cfps(site, 'metar', '&metar_choice=3', 60_000, force);
export const cfpsTaf = (site: string, force = false) => cfps(site, 'taf', '', 5 * 60_000, force);
export const cfpsNotam = (site: string, force = false) => cfps(site, 'notam', '', 2 * 60_000, force);
export const cfpsAirmet = (site: string, force = false) => cfps(site, 'airmet', '', 5 * 60_000, force);
export const cfpsUpperWind = (site: string, force = false) => cfps(site, 'upperwind', '', 30 * 60_000, force);

/** GFA (Graphic Area Forecast) frame lists for the region of `site`: clouds & weather and icing, turbulence &
 *  freezing level. Same CFPS back end and request form as the products above (verified live 2026-12-04). */
export async function cfpsGfa(site: string, force = false) {
  const url = `https://plan.navcanada.ca/weather/api/alpha/?site=${site}&image=GFA/CLDWX&image=GFA/TURBC`;
  return cached(`cfps:gfa:${site}`, 10 * 60_000, async () => {
    const r = await fetchUpstream(url, { accept: 'application/json', timeoutMs: 9000 });
    const j = JSON.parse(r.text) as { data?: CfpsItem[] };
    return { items: (j.data ?? []).filter(d => d.type === 'image'), url };
  }, { force });
}

/** One GFA chart (PNG), by the image id of its frame. Charts do not change once issued (an amendment is a new id). */
export async function cfpsImage(id: number) {
  const url = `https://plan.navcanada.ca/weather/images/${id}.image`;
  return cached(`cfps:img:${id}`, 6 * 3600_000, async () => {
    const r = await fetchUpstreamBytes(url, { accept: 'image/*', timeoutMs: 9000 });
    if (!/^image\//.test(r.contentType)) throw new UpstreamError(`not an image (${r.contentType || 'no type'})`);
    return { data: r.base64, mediaType: r.contentType.split(';')[0], bytes: r.bytes };
  });
}

// ---------------------------------------------------------------- ECCC City Page Weather (MSC Datamart, open licence)
// https://dd.weather.gc.ca/today/citypage_weather/{PROV}/{HH}/{timestamp}_MSC_CitypageWeather_{code}_{lang}.xml

export const ECCC_CITY: Record<string, { prov: string; code: string; city: string }> = {
  CYUL: { prov: 'QC', code: 's0000635', city: 'Montréal' },
  CYYZ: { prov: 'ON', code: 's0000458', city: 'Toronto' },
  CYYC: { prov: 'AB', code: 's0000047', city: 'Calgary' },
  CYVR: { prov: 'BC', code: 's0000141', city: 'Vancouver' },
};

async function latestCitypageUrl(prov: string, code: string, lang: 'en' | 'fr'): Promise<string> {
  const now = new Date();
  for (let back = 0; back < 4; back++) {
    const hh = String((now.getUTCHours() - back + 24) % 24).padStart(2, '0');
    const dir = `https://dd.weather.gc.ca/today/citypage_weather/${prov}/${hh}/`;
    let listing: string;
    try { listing = (await fetchUpstream(dir, { timeoutMs: 7000 })).text; } catch (e) { if (e instanceof UpstreamError && e.status === 404) continue; throw e; }
    const re = new RegExp(`(\\d{8}T\\d{6}\\.\\d{3}Z_MSC_CitypageWeather_${code}_${lang}\\.xml)`, 'g');
    const files = [...new Set([...listing.matchAll(re)].map(m => m[1]))].sort();
    if (files.length) return dir + files[files.length - 1];
  }
  throw new UpstreamError(`no city page file found for ${code}`);
}

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', textNodeName: '#text', parseTagValue: false, isArray: n => ['forecast', 'hourlyForecast', 'wind', 'event', 'dateTime', 'accumulation'].includes(n) });
const txt = (v: unknown): string | null => {
  if (v == null) return null;
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'object' && '#text' in (v as object)) return String((v as { '#text': unknown })['#text']).trim() || null;
  return null;
};
const numOrNull = (v: unknown) => { const s = txt(v); if (s == null || s === '') return null; const n = Number(s); return isNaN(n) ? null : n; };

export interface CityForecast {
  city: string; code: string; lang: string; url: string; issued: string | null;
  periods: Array<{
    name: string; label: string; summary: string | null; abbr: string | null; pop: number | null; tempClass: string | null; temp: number | null;
    windText: string | null; winds: Array<{ speed: number | null; gust: number | null; dir: string | null; bearing: number | null; rank: string | null }>;
    precipText: string | null; precipTypes: string[]; accum: Array<{ name: string | null; amount: string | null; units: string | null }>;
  }>;
  hourly: Array<{ t: string; cond: string | null; temp: number | null; lop: number | null; lopCat: string | null; windSpd: number | null; windDir: string | null; gust: number | null }>;
  warnings: Array<{ type: string | null; priority: string | null; description: string | null }>;
}

export async function ecccCity(icao: string, lang: 'en' | 'fr', force = false) {
  const c = ECCC_CITY[icao];
  if (!c) throw new UpstreamError(`no ECCC city mapping for ${icao}`);
  return cached(`eccc:${c.code}:${lang}`, 15 * 60_000, async (): Promise<CityForecast> => {
    const url = await latestCitypageUrl(c.prov, c.code, lang);
    const body = (await fetchUpstream(url, { timeoutMs: 8000 })).text;
    const doc = xml.parse(body).siteData;
    const fg = doc?.forecastGroup ?? {};
    const issueDt = (fg.dateTime ?? []).find((d: Record<string, string>) => d['@name'] === 'forecastIssue' && d['@zone'] === 'UTC');
    const ts = txt(issueDt?.timeStamp);
    const issued = ts ? `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(8, 10)}:${ts.slice(10, 12)}:00Z` : null;
    const periods = (fg.forecast ?? []).map((f: Record<string, any>) => ({
      name: txt(f.period) ?? '',
      label: f.period?.['@textForecastName'] ?? '',
      summary: txt(f.textSummary),
      abbr: txt(f.abbreviatedForecast?.textSummary),
      pop: numOrNull(f.abbreviatedForecast?.pop),
      tempClass: f.temperatures?.temperature?.['@class'] ?? null,
      temp: numOrNull(f.temperatures?.temperature),
      windText: txt(f.winds?.textSummary),
      winds: (f.winds?.wind ?? []).map((w: Record<string, any>) => ({ speed: numOrNull(w.speed), gust: numOrNull(w.gust), dir: txt(w.direction), bearing: numOrNull(w.bearing), rank: w['@rank'] ?? null })),
      precipText: txt(f.precipitation?.textSummary),
      precipTypes: ([] as unknown[]).concat(f.precipitation?.precipType ?? []).map(txt).filter(Boolean) as string[],
      accum: (f.precipitation?.accumulation ?? []).map((a: Record<string, any>) => ({ name: txt(a.name), amount: txt(a.amount), units: a.amount?.['@units'] ?? null })),
    }));
    const hourly = (doc?.hourlyForecastGroup?.hourlyForecast ?? []).map((h: Record<string, any>) => {
      const t = String(h['@dateTimeUTC'] ?? '');
      return {
        t: `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(8, 10)}:${t.slice(10, 12)}:00Z`,
        cond: txt(h.condition), temp: numOrNull(h.temperature), lop: numOrNull(h.lop), lopCat: h.lop?.['@category'] ?? null,
        windSpd: numOrNull(h.wind?.speed), windDir: txt(h.wind?.direction), gust: numOrNull(h.wind?.gust),
      };
    });
    const ev = ([] as any[]).concat(doc?.warnings?.event ?? []);
    const warnings = ev.map(e => ({ type: e['@type'] ?? null, priority: e['@priority'] ?? e['@alertColourLevel'] ?? null, description: e['@description'] ?? null }));
    return { city: c.city, code: c.code, lang, url, issued, periods, hourly, warnings };
  }, { force, staleMaxMs: 6 * 3600_000 });
}

// ---------------------------------------------------------------- ATIS adapters
// None of these are assumed to work without configuration except atis.guru (public site).

export interface AtisFetch { source: string; bulletins: string[]; note?: string; url?: string; }

function headersFromEnv(name: string): Record<string, string> {
  const v = env(name);
  if (!v) return {};
  try { return JSON.parse(v); } catch { return {}; }
}

/** Extract bulletin-looking strings from an arbitrary JSON/text payload (for configured custom endpoints). */
export function extractBulletins(payload: string): string[] {
  const t = payload.trim();
  const out: string[] = [];
  const looks = (s: string) => /\b(ATIS|INFO|INFORMATION)\b/i.test(s) && /\b(RWY|RUNWAY)/i.test(s);
  if (t.startsWith('{') || t.startsWith('[')) {
    const walk = (v: unknown) => {
      if (typeof v === 'string') { if (looks(v)) out.push(v); }
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    try { walk(JSON.parse(t)); } catch { /* not JSON */ }
  } else if (looks(t)) {
    // plain text; may hold several bulletins separated by blank lines
    for (const part of t.split(/\n\s*\n/)) if (looks(part)) out.push(part.trim());
  }
  return [...new Set(out)];
}

async function templateSource(source: string, envUrl: string, envHeaders: string, icao: string, force: boolean): Promise<AtisFetch | null> {
  const tpl = env(envUrl);
  if (!tpl) return null;
  const url = tpl.replace('{icao}', icao).replace('{ICAO}', icao);
  const r = await cached(`atis:${source}:${icao}`, 60_000, async () => (await fetchUpstream(url, { headers: headersFromEnv(envHeaders), timeoutMs: 8000 })).text, { force, staleMaxMs: 3 * 3600_000 });
  return { source, bulletins: extractBulletins(r.value), url: new URL(url).origin, ...(r.stale ? { note: `stale copy (${r.error})` } : {}) };
}

export async function atisGuru(icao: string, force = false): Promise<AtisFetch> {
  const url = `https://atis.guru/atis/${icao}`;
  const r = await cached(`atis:atisguru:${icao}`, 90_000, async () => (await fetchUpstream(url, { timeoutMs: 8000, accept: 'text/html' })).text, { force, staleMaxMs: 3 * 3600_000 });
  const html = r.value;
  // Bulletins are only extractable when present in the server-rendered HTML.
  const texts: string[] = [];
  for (const m of html.matchAll(/<(pre|code|p|div)[^>]*>([^<]{40,})<\/\1>/g)) {
    const t = m[2].replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
    if (/\b(ATIS|INFO|INFORMATION)\b/.test(t) && /\b(RWY|RUNWAY)/.test(t)) texts.push(t);
  }
  const note = texts.length ? undefined : /No ATIS available/i.test(html)
    ? 'atis.guru page has no bulletin in its server-rendered HTML (content loads in the browser); none extracted'
    : 'no bulletin found in page';
  return { source: 'atisguru', bulletins: [...new Set(texts)], url, ...(note ? { note } : {}) };
}

export const ATIS_SOURCES = ['aeroview', 'arinc', 'custom', 'atisguru'] as const;
export type AtisSourceId = (typeof ATIS_SOURCES)[number];

// ARINC Web D-ATIS (subscription). The session id is a credential: it is read from the server
// environment only (ARINC_SESSION_ID) and never sent to the browser.
const ARINC_DEFAULT = 'https://webdatis.arinc.net/cgi-bin/datis/get_datis?station={icao}&sessionId={session}&products=DATIS&arrdep=ARR';

export async function arincDatis(icao: string, force = false): Promise<AtisFetch | null> {
  const session = env('ARINC_SESSION_ID');
  const tpl = env('ARINC_DATIS_URL') ?? (session ? ARINC_DEFAULT : null);
  if (!tpl) return null;
  const url = tpl.replace(/\{icao\}/gi, icao).replace(/\{session\}/gi, session ?? '');
  const r = await cached(`atis:arinc:${icao}`, 60_000, async () => (await fetchUpstream(url, { headers: headersFromEnv('ARINC_HEADERS'), timeoutMs: 8000, accept: 'text/plain,text/html' })).text, { force, staleMaxMs: 3 * 3600_000 });
  const text = r.value.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
  const looksAtis = /\bATIS\b/.test(text) && /\b(RWY|RWYS|RUNWAY)/.test(text);
  let note: string | undefined;
  if (!looksAtis) {
    note = /session|login|log in|expired|invalid|unauthori/i.test(text)
      ? 'ARINC rejected the session (expired or invalid) — update ARINC_SESSION_ID'
      : text ? `no D-ATIS bulletin in ARINC response: "${text.slice(0, 80)}"` : 'empty ARINC response';
  }
  return { source: 'arinc', bulletins: looksAtis ? [text] : [], url: 'https://webdatis.arinc.net', ...(r.stale ? { note: `stale copy (${r.error})` } : note ? { note } : {}) };
}

export function atisSourceConfigured(s: AtisSourceId): boolean {
  if (s === 'aeroview') return Boolean(env('AEROVIEW_ATIS_URL'));
  if (s === 'arinc') return Boolean(env('ARINC_SESSION_ID') || env('ARINC_DATIS_URL'));
  if (s === 'custom') return Boolean(env('ATIS_CUSTOM_URL'));
  return env('ATISGURU_DISABLED') !== '1';
}

export async function fetchAtis(s: AtisSourceId, icao: string, force = false): Promise<AtisFetch | null> {
  if (s === 'aeroview') return templateSource('aeroview', 'AEROVIEW_ATIS_URL', 'AEROVIEW_HEADERS', icao, force);
  if (s === 'arinc') return arincDatis(icao, force);
  if (s === 'custom') return templateSource('custom', 'ATIS_CUSTOM_URL', 'ATIS_CUSTOM_HEADERS', icao, force);
  if (env('ATISGURU_DISABLED') === '1') return null;
  return atisGuru(icao, force);
}

// ---------------------------------------------------------------- FAA ATCSCC Airport Arrival Demand Chart (public JSON)

const AADC = 'https://www.fly.faa.gov/aadc/api/airports';

/** Airports the AADC covers (a JSON array of identifiers). */
export async function aadcList(force = false) {
  return cached('aadc:list', 6 * 3600_000, async () => {
    const r = await fetchUpstream(AADC, { accept: 'application/json', timeoutMs: 8000 });
    const j = JSON.parse(r.text);
    if (!Array.isArray(j)) throw new UpstreamError('unexpected AADC airport list');
    return j.map(String);
  }, { force, staleMaxMs: 7 * 24 * 3600_000 });
}

export async function aadcAirport(icao: string, force = false) {
  const url = `${AADC}/${encodeURIComponent(icao)}`;
  return cached(`aadc:${icao}`, 2 * 60_000, async () => {
    const r = await fetchUpstream(url, { accept: 'application/json', timeoutMs: 12000 });
    let j: unknown;
    try { j = JSON.parse(r.text); } catch { throw new UpstreamError('AADC returned non-JSON'); }
    const d = parseAadc(j);
    if (d.icao && d.icao !== icao) throw new UpstreamError(`AADC answered for ${d.icao}, not ${icao}`);
    return { ...d, url };
  }, { force, staleMaxMs: 3600_000 });
}

// ---------------------------------------------------------------- FAA airspace boundaries (ArcGIS, public domain)

export async function faaBoundaries(kind: 'ARTCC' | 'FIR') {
  const where = kind === 'ARTCC' ? "TYPE_CODE='ARTCC'" : "TYPE_CODE IN ('FIR','CTA','OCA','UTA','UIR')";
  const url = `https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/Boundary_Airspace/FeatureServer/0/query?where=${encodeURIComponent(where)}&outFields=IDENT,NAME,TYPE_CODE,LOCAL_TYPE,LEVEL_,COUNTRY,UPPER_DESC,UPPER_VAL,LOWER_DESC,LOWER_VAL&returnGeometry=true&geometryPrecision=3&maxAllowableOffset=0.01&outSR=4326&f=geojson`;
  return cached(`faa:${kind}`, 24 * 3600_000, async () => {
    const r = await fetchUpstream(url, { accept: 'application/geo+json', timeoutMs: 15000 });
    const gj = JSON.parse(r.text);
    if (!gj || gj.type !== 'FeatureCollection') throw new UpstreamError('unexpected FAA response');
    return gj as GeoJSON.FeatureCollection;
  }, { staleMaxMs: 7 * 24 * 3600_000 });
}

// ---------------------------------------------------------------- FAA enroute points and navaids (ArcGIS, public domain)

const FAA_AIS = 'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services';
type EsriFeature = { attributes: Record<string, unknown>; geometry?: { x: number; y: number } | null };

/** Every feature of an FAA AIS layer matching `where`, 1,000 per page (the service maximum), four pages at a time. */
async function esriAll(service: string, where: string, outFields: string, geometry: boolean): Promise<EsriFeature[]> {
  const url = (extra: Record<string, string>) => `${FAA_AIS}/${service}/FeatureServer/0/query?${new URLSearchParams({ where, f: 'json', ...extra })}`;
  const parse = (text: string) => {
    let j: { count?: number; features?: EsriFeature[]; error?: { message?: string } };
    try { j = JSON.parse(text); } catch { throw new UpstreamError(`FAA ${service}: non-JSON answer`); }
    if (j.error) throw new UpstreamError(`FAA ${service}: ${j.error.message ?? 'error'}`);
    return j;
  };
  const n = parse((await fetchUpstream(url({ returnCountOnly: 'true' }), { accept: 'application/json', timeoutMs: 12000 })).text).count;
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new UpstreamError(`FAA ${service}: no record count`);
  const pages = Array.from({ length: Math.ceil(n / 1000) }, (_, i) => i * 1000);
  const got = await mapLimit(pages, 4, async off => parse((await fetchUpstream(url({
    outFields, returnGeometry: String(geometry), outSR: '4326', geometryPrecision: '5', orderByFields: 'OBJECTID', resultOffset: String(off), resultRecordCount: '1000',
  }), { accept: 'application/json', timeoutMs: 15000 })).text).features ?? []);
  return got.flat();
}

/** Date the FAA last loaded a layer (AIRAC cycle), from the layer description; null when not given. */
async function esriUpdated(service: string): Promise<string | null> {
  try {
    const j = JSON.parse((await fetchUpstream(`${FAA_AIS}/${service}/FeatureServer/0?f=json`, { accept: 'application/json', timeoutMs: 8000 })).text);
    const t = Number(j?.editingInfo?.dataLastEditDate ?? j?.editingInfo?.lastEditDate);
    return Number.isFinite(t) && t > 0 ? new Date(t).toISOString().slice(0, 10) : null;
  } catch { return null; }
}

/** Points and navaids charted on the FAA enroute low/high charts (US and Alaska; this includes the Canadian points
 *  near the border those charts show). Reloaded every 12 h; the FAA updates the layers each AIRAC cycle. */
export async function faaNavdata(force = false) {
  return cached('faa:navdata', 12 * 3600_000, async (): Promise<FaaNavdata> => {
    const charted = 'US_LOW=1 OR US_HIGH=1 OR AK_LOW=1 OR AK_HIGH=1';
    const [pts, sys, comps, updated] = await Promise.all([
      esriAll('DesignatedPoints', charted, 'IDENT,TYPE_CODE,REPATC,COUNTRY,US_LOW,US_HIGH,AK_LOW,AK_HIGH,LATITUDE,LONGITUDE', true),
      esriAll('NAVAIDSystem', charted, 'GLOBAL_ID,IDENT,CLASS_TXT,NAME_TXT,COUNTRY,STATUS,CHANNEL,US_LOW,US_HIGH,AK_LOW,AK_HIGH', true),
      esriAll('NavaidComponents', 'FREQUENCY IS NOT NULL OR CHANNEL IS NOT NULL', 'NAVSYS_ID,FREQUENCY,CHANNEL', false),
      esriUpdated('DesignatedPoints'),
    ]);
    const points = faaPointsToWire(pts), navaids = faaNavaidsToWire(sys, comps);
    if (!points.length) throw new UpstreamError('FAA DesignatedPoints: no charted point returned');
    return { updated, points, navaids };
  }, { force, staleMaxMs: 14 * 24 * 3600_000 });
}

// ---------------------------------------------------------------- Airport diagrams (OpenStreetMap via Overpass)

/** Public Overpass instances, tried in turn (the main one is often at capacity). */
export const OVERPASS = [
  ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 15000],
  ['https://overpass-api.de/api/interpreter', 10000],
] as const; // 25 s in all, inside the 30 s function limit
/** Runways, taxiways, aprons, buildings, stands and holding positions around an airport, compacted; kept a week (layouts rarely change). */
const lastFresh = new Map<string, number>();
/** force: a refresh asked for by a user — OpenStreetMap is asked again, ten minutes apart at the least for one airport. */
export async function aerodromeDiagram(icao: string, lat: number, lon: number, r: number, force = false) {
  if (force) { if (Date.now() - (lastFresh.get(icao) ?? -Infinity) < 600_000) force = false; else lastFresh.set(icao, Date.now()); }
  return cached(`adm2:${icao}:${lat.toFixed(4)},${lon.toFixed(4)},${Math.round(r)}`, 7 * 24 * 3600_000, async (): Promise<AdmData> => {
    const q = encodeURIComponent(overpassQuery(lat, lon, r));
    const errors: string[] = [];
    for (const [base, timeoutMs] of OVERPASS) {
      try {
        const res = await fetchUpstream(`${base}?data=${q}`, { accept: 'application/json', timeoutMs });
        let j: unknown;
        try { j = JSON.parse(res.text); } catch { throw new UpstreamError('not JSON (instance busy)'); }
        const d = compactOverpass(j, icao, undefined, [lon, lat]);
        if (!d.ways.some(w => w.k === 'rwy' || w.k === 'twy')) throw new UpstreamError('no runway or taxiway mapped here');
        return d;
      } catch (e) { errors.push(`${new URL(base).host}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    throw new UpstreamError(errors.join('; '));
  }, { force, staleMaxMs: 60 * 24 * 3600_000 });
}

// ---------------------------------------------------------------- Organised tracks (FAA NOTAM Management Service)

export const NAT_FEED_URL = 'https://nms.aim.faa.gov/datanat/nat.json';

/** Current NAT track messages (Gander and Shanwick) as published by the FAA NMS, parsed into tracks. */
export async function natTracks(force = false) {
  return cached('nms:nat', 5 * 60_000, async () => {
    const r = await fetchUpstream(NAT_FEED_URL, { accept: 'application/json', timeoutMs: 10000 });
    let j: unknown;
    try { j = JSON.parse(r.text); } catch { throw new UpstreamError('NAT feed returned non-JSON'); }
    try { return parseNmsNat(j); } catch (e) { throw new UpstreamError(e instanceof Error ? e.message : String(e)); }
  }, { force, staleMaxMs: 12 * 3600_000 });
}

// ---------------------------------------------------------------- WMS time dimensions (ECCC GeoMet)

export async function wmsTimes(layer: string) {
  const url = `https://geo.weather.gc.ca/geomet?service=WMS&version=1.3.0&request=GetCapabilities&layer=${encodeURIComponent(layer)}`;
  return cached(`wms:${layer}`, 3 * 60_000, async () => {
    const t = (await fetchUpstream(url, { timeoutMs: 9000, accept: 'text/xml' })).text;
    const dim = (name: string) => {
      const m = new RegExp(`<Dimension[^>]*name="${name}"[^>]*>([^<]+)</Dimension>`).exec(t);
      const def = new RegExp(`<Dimension[^>]*name="${name}"[^>]*default="([^"]+)"`).exec(t);
      if (!m) return null;
      const [start, end, step] = m[1].trim().split('/');
      return { start, end, step, default: def?.[1] ?? null };
    };
    return { layer, time: dim('time'), referenceTime: dim('reference_time') };
  });
}
