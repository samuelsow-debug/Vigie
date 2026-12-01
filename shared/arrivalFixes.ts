// Arrival fixes ("bedposts") of the hubs, for the map.
// WHICH fixes: the user's own list for an airport if they edited it; else the NOC bedposts below (CYYZ, CYUL); else
// the FAA AADC list (live with the demand data, or the lists read on 2026-12-01 ~1215Z).
// WHERE: public-domain FAA data only, as published:
//   - FAA NASR 28-day subscription, FIX_BASE.csv, effective 2026-11-26 (current cycle when read);
//   - FAA AIS "DesignatedPoint" feature service (records loaded 2015 from the ADDE source; still served in 2026).
// The official Canadian source for fix coordinates is the CFS (Section C), a licensed NAV CANADA product, so it is
// not copied here: a position missing from the FAA data can be typed in by the user from their own CFS (kept in
// that browser only). Positions are never guessed. Display only — not for navigation.

/** Bedposts as used by the NOC — given by Sammy on 2026-12-01 (CYYZ, CYUL). Other airports fall back to the AADC
 *  list. `spoken` is the name said on frequency where it differs; `dir` the arrivals the fix serves. */
export type BedpostDir = 'NW' | 'S/SE' | 'W' | 'SW' | 'N/NW';
/** `fix`: the point actually drawn when the bedpost is an arrival procedure rather than a fix (CARTR = the CARTER
 *  FIVE arrival, reference point LATTS); `proc`: that procedure; `code`: its chart code. */
export interface Bedpost { name: string; spoken?: string; dir?: BedpostDir; fix?: string; proc?: string; code?: string }
export const NOC_BEDPOSTS: Record<string, Bedpost[]> = {
  // CYYZ: the ten are arrivals (STARs). The chart codes printed on the CAP charts the NOC linked (29 OCT 2026) tie
  // five of them to one of the five AADC fixes: BOXUM.DUVOS4, NUBER.NAKBO6, RAGID.UDNOX5, LINNG.VERKO1, IMEBA.VIBLI6.
  // They are drawn at that AADC fix; the points named DUVOS, NAKBO, UDNOX, VERKO and VIBLI lie elsewhere (VERKO is
  // 6 NM from the airport) and are drawn as small secondary points when their position is known.
  CYYZ: [
    { name: 'BOXUM', proc: 'BOXUM SEVEN', code: 'BOXUM.BOXUM7' },
    { name: 'DUVOS', proc: 'DUVOS FOUR', code: 'BOXUM.DUVOS4', fix: 'BOXUM' },
    { name: 'IMEBA' },
    { name: 'LINNG' },
    { name: 'NAKBO', proc: 'NAKBO SIX', code: 'NUBER.NAKBO6', fix: 'NUBER' },
    { name: 'NUBER' },
    { name: 'RAGID', proc: 'RAGID SIX', code: 'RAGID.RAGID6' },
    { name: 'UDNOX', proc: 'UDNOX FIVE', code: 'RAGID.UDNOX5', fix: 'RAGID' },
    { name: 'VERKO', proc: 'VERKO ONE', code: 'LINNG.VERKO1', fix: 'LINNG' },
    { name: 'VIBLI', proc: 'VIBLI SIX', code: 'IMEBA.VIBLI6', fix: 'IMEBA' },
  ],
  CYUL: [
    { name: 'ALOET', dir: 'NW' },
    { name: 'CARTR', spoken: 'CARTER', dir: 'S/SE', proc: 'CARTER FIVE', fix: 'LATTS' },
    { name: 'HABBS', dir: 'W' },
    { name: 'IMPAC', spoken: 'IMPACT', dir: 'SW', proc: 'IMPACT FOUR', fix: 'ART' },
    { name: 'LFLER', spoken: 'LAFLEUR', dir: 'N/NW', proc: 'LAFLEUR SEVEN', fix: 'EMPEK' },
    { name: 'OMBRE' },
  ],
};

export const AADC_FIXES_20261201: Record<string, string[]> = {
  CYUL: ['IKLUK', 'VIDGO', 'LATTS', 'HABBS'],
  CYYZ: ['BOXUM', 'LINNG', 'NUBER', 'RAGID', 'IMEBA'],
  CYYC: ['EBGAL', 'BIRKO', 'ADVOX', 'IGVEP'],
  CYVR: ['CASDY', 'LIBOG', 'EGRET', 'VITEV', 'KEINN'],
};

export type FixSource = 'nasr' | 'dp';
export const FIX_SOURCE_LABEL: Record<FixSource | 'user' | 'noc', string> = {
  nasr: 'FAA NASR, 26 NOV 2026',
  dp: 'FAA AIS Designated Points (2015 record)',
  user: 'user', // translated in the app
  noc: 'noc', // translated in the app (positions served from the VIGIE_BEDPOST_POS server setting)
};

/** Coordinates exactly as the FAA publishes them (DD-MM-SS.ssH DDD-MM-SS.ssH). */
export const FAA_FIXES: Record<string, { dms: string; src: FixSource }> = {
  // CYUL (NOC bedposts ALOET, HABBS, OMBRE; AADC also lists VIDGO, LATTS). CARTR is NOT here: the only CARTR in the
  // FAA data is a US fix in Utah (41-33N 112-02W), a different point with the same name.
  ALOET: { dms: '45-46-24.143N 074-29-04.711W', src: 'dp' },
  EMPEK: { dms: '45-54-59.09N 074-20-41.15W', src: 'nasr' }, // start of LAFLEUR SEVEN (LFLER)
  ART: { dms: '43-57-07.674N 076-03-52.657W', src: 'nasr' }, // Watertown VORTAC (NASR NAV_BASE), start of IMPACT FOUR (IMPAC)
  OMBRE: { dms: '45-44-46.00N 072-45-41.00W', src: 'dp' },
  VIDGO: { dms: '46-02-45.62N 074-29-46.93W', src: 'nasr' },
  LATTS: { dms: '44-51-29.78N 073-32-29.26W', src: 'nasr' },
  HABBS: { dms: '45-12-19.00N 074-25-02.00W', src: 'nasr' },
  // CYYZ
  IMEBA: { dms: '44-14-58.00N 079-03-16.00W', src: 'nasr' },
  LINNG: { dms: '43-18-09.89N 079-21-17.27W', src: 'dp' },
  NUBER: { dms: '43-27-28.00N 080-22-39.00W', src: 'dp' },
  // CYYC
  EBGAL: { dms: '50-41-49.20N 113-22-19.20W', src: 'dp' },
  BIRKO: { dms: '51-28-33.00N 113-15-49.20W', src: 'dp' },
  ADVOX: { dms: '51-34-40.80N 114-35-15.00W', src: 'dp' },
  IGVEP: { dms: '50-42-28.20N 114-39-28.80W', src: 'dp' },
  // CYVR
  CASDY: { dms: '49-04-25.44N 123-58-19.88W', src: 'dp' },
  LIBOG: { dms: '49-27-48.00N 123-58-60.00W', src: 'dp' },
  EGRET: { dms: '48-42-41.86N 122-30-34.01W', src: 'nasr' },
  VITEV: { dms: '49-28-15.00N 122-10-24.60W', src: 'dp' },
  KEINN: { dms: '49-48-58.50N 123-43-56.01W', src: 'dp' },
};

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** FAA "DD-MM-SS.ssH DDD-MM-SS.ssH" → { lat, lon }. */
export function faaDms(s: string): { lat: number; lon: number } {
  const m = /^(\d{1,2})-(\d{1,2})-(\d{1,2}(?:\.\d+)?)([NS])\s+(\d{1,3})-(\d{1,2})-(\d{1,2}(?:\.\d+)?)([EW])$/.exec(s.trim());
  if (!m) throw new Error(`bad FAA coordinate: ${s}`);
  const lat = (Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600) * (m[4] === 'S' ? -1 : 1);
  const lon = (Number(m[5]) + Number(m[6]) / 60 + Number(m[7]) / 3600) * (m[8] === 'W' ? -1 : 1);
  return { lat: r6(lat), lon: r6(lon) };
}

/** A five-letter fix name (AADC also lists "OTHER" and short codes, which are not fixes). */
export const isFixName = (s: string) => /^[A-Z]{5}$/.test(s) && s !== 'OTHER';

/**
 * A position typed by the user: decimal degrees ("45.2053 -74.4172", "45.2053, -74.4172") or degrees/minutes/seconds
 * with hemisphere letters in the usual forms ("N45 12 19 W074 25 02", "451219N 0742502W", "45°12'19\"N 74°25'02\"W",
 * "4512.3N 07425.0W"). Returns null when it cannot be read unambiguously.
 */
export function parseLatLon(input: string): { lat: number; lon: number } | null {
  const s = input.toUpperCase().replace(/[°º'’′"”″]/g, ' ').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  const dec = /^(-?\d{1,2}(?:\.\d+)?) (-?\d{1,3}(?:\.\d+)?)$/.exec(s);
  if (dec) return ok(Number(dec[1]), Number(dec[2]));
  // split into a latitude part and a longitude part around the hemisphere letters
  const m = /^([NS])?\s?([\d. ]+?)\s?([NS])? ([EW])?\s?([\d. ]+?)\s?([EW])?$/.exec(s);
  if (!m) return null;
  const hLat = m[1] ?? m[3], hLon = m[4] ?? m[6];
  if (!hLat || !hLon || (m[1] && m[3]) || (m[4] && m[6])) return null;
  const lat = part(m[2], 'lat'), lon = part(m[5], 'lon');
  if (lat == null || lon == null) return null;
  return ok(lat * (hLat === 'S' ? -1 : 1), lon * (hLon === 'W' ? -1 : 1));
}

/** "45 12 19" | "45 12.3" | "451219" | "4512.3" | "45.2053" → degrees. Packed forms are read by their length
 *  (latitude: DDMM, DDMMSS; longitude: DDMM, DDDMM, DDMMSS, DDDMMSS). */
function part(txt: string, kind: 'lat' | 'lon'): number | null {
  const t = txt.trim();
  const sp = t.split(' ');
  if (sp.length >= 2 && sp.length <= 3) {
    const [d, mi, se = 0] = sp.map(Number);
    if ([d, mi, se].some(x => !Number.isFinite(x)) || mi >= 60 || se >= 60) return null;
    return d + mi / 60 + se / 3600;
  }
  if (sp.length !== 1 || !/^\d+(\.\d+)?$/.test(t)) return null;
  const [int, frac] = t.split('.');
  const f = frac ? `.${frac}` : '';
  if (int.length <= (kind === 'lat' ? 2 : 3)) return Number(t); // decimal degrees
  const forms: Record<number, [number, 'dm' | 'dms']> = kind === 'lat' ? { 4: [2, 'dm'], 6: [2, 'dms'] } : { 4: [2, 'dm'], 5: [3, 'dm'], 6: [2, 'dms'], 7: [3, 'dms'] };
  const form = forms[int.length];
  if (!form) return null;
  const [dd, how] = form, d = Number(int.slice(0, dd));
  if (how === 'dm') { const mi = Number(int.slice(dd) + f); return mi < 60 ? d + mi / 60 : null; }
  const mi = Number(int.slice(dd, dd + 2)), se = Number(int.slice(dd + 2) + f);
  return mi < 60 && se < 60 ? d + mi / 60 + se / 3600 : null;
}

function ok(lat: number, lon: number) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat: r6(lat), lon: r6(lon) } : null;
}

/** Great-circle distance in nautical miles. */
export function distNm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface PlacedFix { name: string; lat: number; lon: number; src: FixSource | 'user' | 'noc' }

/** Where each fix goes: the user's own entry first, then the FAA data; names with neither are returned as missing. */
export function placeFixes(names: string[], user: Record<string, { lat: number; lon: number }> = {}): { placed: PlacedFix[]; missing: string[] } {
  const placed: PlacedFix[] = [], missing: string[] = [];
  for (const n of names.filter(isFixName)) {
    const u = user[n];
    if (u) { placed.push({ name: n, lat: u.lat, lon: u.lon, src: 'user' }); continue; }
    const f = FAA_FIXES[n];
    if (f) placed.push({ name: n, ...faaDms(f.dms), src: f.src });
    else missing.push(n);
  }
  return { placed, missing };
}

/** Arrivals over each fix in the `minutes` starting with the current 15-minute AADC bucket. */
export function fixCounts(buckets: Array<{ start: string; fix: Record<string, number> }>, fromMs: number, minutes = 60): Record<string, number> {
  const out: Record<string, number> = {};
  const from15 = Math.floor(fromMs / 900_000) * 900_000, to = from15 + minutes * 60_000; // whole quarters, current one included
  for (const b of buckets) {
    const t = Date.parse(b.start);
    if (t < from15 || t >= to) continue;
    for (const [k, v] of Object.entries(b.fix)) out[k] = (out[k] ?? 0) + v;
  }
  return out;
}

export type ListSource = 'user' | 'noc' | 'live' | 'snapshot';

/** The bedpost list for an airport and where it comes from. */
export function bedpostList(icao: string, userLists: Record<string, string[]>, liveAadc: string[] | null): { list: Bedpost[]; from: ListSource } | null {
  const u = userLists[icao];
  if (u && u.length) return { list: u.map(name => NOC_BEDPOSTS[icao]?.find(b => b.name === name) ?? { name }), from: 'user' };
  if (NOC_BEDPOSTS[icao]) return { list: NOC_BEDPOSTS[icao], from: 'noc' };
  const live = (liveAadc ?? []).filter(isFixName);
  if (live.length) return { list: live.map(name => ({ name })), from: 'live' };
  const snap = AADC_FIXES_20261201[icao];
  return snap ? { list: snap.map(name => ({ name })), from: 'snapshot' } : null;
}

/** "BOXUM, DUVOS IMEBA;linng" → ['BOXUM','DUVOS','IMEBA','LINNG']; anything that is not a five-letter name → bad. */
export function parseNameList(input: string): { names: string[]; bad: string[] } {
  const toks = input.toUpperCase().split(/[\s,;/]+/).filter(Boolean);
  const names: string[] = [], bad: string[] = [];
  for (const t of toks) (isFixName(t) ? (names.includes(t) ? null : names.push(t)) : bad.push(t));
  return { names, bad };
}

/** Pasted lines "NAME position" (one per line, e.g. from the CFS) → positions, with the lines that could not be read. */
export function parsePositionLines(text: string): { ok: Array<{ name: string; lat: number; lon: number }>; bad: string[] } {
  const ok: Array<{ name: string; lat: number; lon: number }> = [], bad: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([A-Za-z]{5})\b[\s:,;-]*(.+)$/.exec(line);
    const p = m ? parseLatLon(m[2]) : null;
    if (m && p && isFixName(m[1].toUpperCase())) ok.push({ name: m[1].toUpperCase(), ...p });
    else bad.push(line);
  }
  return { ok, bad };
}

/** Where each bedpost goes, looked up by the point it stands for (`fix`, else its name): the user's own entry, then the
 *  NOC positions from the server, then the FAA data. Bedposts with none of these are returned as missing. */
export function placeBedposts(list: Bedpost[], user: Record<string, { lat: number; lon: number }> = {}, noc: Record<string, { lat: number; lon: number }> = {}):
  { placed: Array<Bedpost & { point: string; lat: number; lon: number; src: PlacedFix['src'] }>; missing: string[] } {
  const placed: Array<Bedpost & { point: string; lat: number; lon: number; src: PlacedFix['src'] }> = [], missing: string[] = [];
  for (const b of list) {
    if (!isFixName(b.name)) continue;
    const point = b.fix ?? b.name;
    const u = user[point], n = noc[point], f = FAA_FIXES[point];
    if (u) placed.push({ ...b, point, ...u, src: 'user' });
    else if (n) placed.push({ ...b, point, lat: n.lat, lon: n.lon, src: 'noc' });
    else if (f) placed.push({ ...b, point, ...faaDms(f.dms), src: f.src });
    else missing.push(b.name);
  }
  return { placed, missing };
}

/** NOC positions from the server setting: { "NAME": { "lat": 44.0, "lon": -80.0 }, … } — names and numbers checked. */
export function parseNocPositions(raw: unknown): Record<string, { lat: number; lon: number }> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('expected an object of NAME: { lat, lon }');
  const out: Record<string, { lat: number; lon: number }> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const name = k.toUpperCase();
    const o = v as { lat?: unknown; lon?: unknown };
    if (!/^[A-Z]{2,5}$/.test(name) || typeof o?.lat !== 'number' || typeof o?.lon !== 'number' || Math.abs(o.lat) > 90 || Math.abs(o.lon) > 180) throw new Error(`bad entry ${k}`);
    out[name] = { lat: r6(o.lat), lon: r6(o.lon) };
  }
  return out;
}

/** Position of a named waypoint (the user's entry › NOC server positions › FAA data), or null. */
export function pointPos(name: string, user: Record<string, { lat: number; lon: number }> = {}, noc: Record<string, { lat: number; lon: number }> = {}): { lat: number; lon: number; src: PlacedFix['src'] } | null {
  if (user[name]) return { ...user[name], src: 'user' };
  if (noc[name]) return { ...noc[name], src: 'noc' };
  const f = FAA_FIXES[name];
  return f ? { ...faaDms(f.dms), src: f.src } : null;
}
