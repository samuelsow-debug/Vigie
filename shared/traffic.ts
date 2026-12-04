// Live traffic: shared shapes, altitude bands, emergency squawks and the demo aircraft (invented, labelled DEMO).

export interface TrafficAc {
  /** ICAO 24-bit address (hex) */ h: string;
  /** callsign */ c: string | null;
  /** registration */ r: string | null;
  /** ICAO type */ t: string | null;
  /** barometric altitude, ft, or 'gnd' */ a: number | 'gnd' | null;
  /** ground speed, kt */ gs: number | null;
  /** track, ° true */ trk: number | null;
  /** vertical rate, ft/min */ vr: number | null;
  sq: string | null;
  /** emergency status other than "none" */ em: string | null;
  lat: number;
  lon: number;
  /** seconds since the position was received */ age: number | null;
  /** position source: adsb_icao, mlat, tisb_…, adsr_…, mode_s, other */ src: string;
}

export interface TrafficResult {
  configured: boolean;
  fetchedAt: string | null;
  area: { lat: number; lon: number; r: number };
  ac: TrafficAc[];
  total: number;
  /** requests left today on the adsb.lol key, as adsb.lol reports it */
  quotaLeft?: number | null;
  /** quota reached: no request before this time */
  retryAt?: string;
  stale?: boolean;
  error?: string;
  source: string;
}

export type AltBand = 'gnd' | 'low' | 'mid' | 'high' | 'unk';
/** ground · below 10,000 ft · 10,000 ft to FL240 · FL250 and above */
export function altBand(a: TrafficAc['a']): AltBand {
  if (a === 'gnd') return 'gnd';
  if (a == null) return 'unk';
  return a < 10_000 ? 'low' : a < 24_500 ? 'mid' : 'high';
}

/** 7500 / 7600 / 7700, or an emergency the aircraft reports itself */
export function emergencyOf(x: Pick<TrafficAc, 'sq' | 'em'>): '7500' | '7600' | '7700' | 'other' | null {
  if (x.sq === '7500' || x.sq === '7600' || x.sq === '7700') return x.sq;
  if (x.em === 'unlawful') return '7500';
  if (x.em === 'nordo') return '7600';
  if (x.em) return 'other';
  return null;
}

/** Filter by the layer's choices: altitude ("high" = FL180 and above) and whether aircraft on the ground show. */
export function filterTraffic(list: TrafficAc[], o: { alt: 'all' | 'high' | 'low'; ground: boolean }): TrafficAc[] {
  return list.filter(x => {
    if (emergencyOf(x)) return true; // an emergency always shows
    if (x.a === 'gnd') return o.ground;
    if (o.alt === 'all') return true;
    if (x.a == null) return false;
    return o.alt === 'high' ? x.a >= 18_000 : x.a < 18_000;
  });
}

/** "FL350" at or above 18,000 ft (the Canadian southern-domestic transition altitude), else "8,500 ft"; "GND" on the ground. */
export function altLabel(a: TrafficAc['a'], lang: 'en' | 'fr'): string {
  if (a === 'gnd') return lang === 'fr' ? 'SOL' : 'GND';
  if (a == null) return '—';
  if (a >= 18_000) return `FL${String(Math.round(a / 100)).padStart(3, '0')}`;
  return `${(Math.round(a / 100) * 100).toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA')} ${lang === 'fr' ? 'pi' : 'ft'}`;
}

// ---------------------------------------------------------------- hover text (HTML, escaped)

export const esc = (s: string) => s.replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] as string);

export type T = (k: string, v?: Record<string, string | number>) => string;
const srcLabel = (s: string) => (/^adsb|^adsr/.test(s) ? 'ADS-B' : s === 'mlat' ? 'MLAT' : /^tisb/.test(s) ? 'TIS-B' : s === 'mode_s' ? 'Mode S' : s);
/** label altitude in hundreds of feet, as on a radar label: 350, 085, GND */
export const altHundreds = (a: TrafficAc['a']) => (a === 'gnd' ? 'GND' : a == null ? '' : String(Math.max(0, Math.round(a / 100))).padStart(3, '0'));

export function trafficTooltip(x: TrafficAc, t: T, lang: 'en' | 'fr'): string {
  const n = (v: number) => v.toLocaleString(lang === 'fr' ? 'fr-CA' : 'en-CA');
  const em = emergencyOf(x);
  const vr = x.vr == null || x.a === 'gnd' ? '' : Math.abs(x.vr) < 300 ? ` · ${t('tf.level')}` : ` · ${x.vr > 0 ? '↑' : '↓'} ${n(Math.abs(Math.round(x.vr / 100) * 100))} ${lang === 'fr' ? 'pi/min' : 'ft/min'}`;
  const lines = [
    `<b>${esc(x.c ?? x.h.toUpperCase())}</b>${x.r || x.t ? ` <span class="muted">${esc([x.r, x.t].filter(Boolean).join(' · '))}</span>` : ''}`,
    `${altLabel(x.a, lang)}${vr}`,
    [x.gs != null ? `${Math.round(x.gs)} kt` : null, x.trk != null ? `${t('tf.track')} ${String(Math.round(x.trk) % 360).padStart(3, '0')}°T` : null].filter(Boolean).join(' · '),
    [x.sq ? `${t('tf.squawk')} ${esc(x.sq)}` : null, srcLabel(x.src), x.age != null ? t('tf.ago', { s: Math.round(x.age) }) : null].filter(Boolean).join(' · '),
  ];
  if (em) lines.push(`<span class="ac-em-t">${t(`tf.em.${em}`)}</span>`);
  return lines.filter(Boolean).join('<br>');
}


// ---------------------------------------------------------------- demo aircraft (invented; callsigns start with DEMO)

const R = 3440.065;
function dest(lat: number, lon: number, brg: number, d: number): [number, number] {
  const la1 = (lat * Math.PI) / 180, lo1 = (lon * Math.PI) / 180, b = (brg * Math.PI) / 180, dr = d / R;
  const la2 = Math.asin(Math.sin(la1) * Math.cos(dr) + Math.cos(la1) * Math.sin(dr) * Math.cos(b));
  const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(dr) * Math.cos(la1), Math.cos(dr) - Math.sin(la1) * Math.sin(la2));
  return [(la2 * 180) / Math.PI, (lo2 * 180) / Math.PI];
}

/** Twelve invented aircraft around CYYZ and CYUL on circles, positions computed from the clock (the same in every browser). */
export function demoTraffic(now: number): TrafficAc[] {
  const spec: Array<[string, number, number, number, number, number | 'gnd', number, string, string, string | null]> = [
    // callsign, centre lat, lon, circle radius NM, period min, altitude, gs, type, squawk, phase seed
    ['DEMO101', 43.68, -79.63, 30, 22, 6000, 230, 'B38M', '2301', null],
    ['DEMO102', 43.68, -79.63, 45, 30, 11000, 280, 'A320', '2302', null],
    ['DEMO103', 43.68, -79.63, 60, 26, 24000, 360, 'E75L', '2303', null],
    ['DEMO104', 43.68, -79.63, 90, 40, 35000, 460, 'B789', '2304', null],
    ['DEMO105', 43.68, -79.63, 20, 18, 3000, 180, 'DH8D', '2305', null],
    ['DEMO106', 43.68, -79.63, 120, 55, 39000, 480, 'A333', '7700', null],
    ['DEMO201', 45.47, -73.74, 25, 20, 5000, 220, 'CRJ9', '3301', null],
    ['DEMO202', 45.47, -73.74, 50, 32, 16000, 300, 'A321', '3302', null],
    ['DEMO203', 45.47, -73.74, 80, 45, 33000, 450, 'B77W', '3303', null],
    ['DEMO204', 45.47, -73.74, 110, 60, 41000, 470, 'A20N', '3304', null],
  ];
  const out: TrafficAc[] = spec.map(([c, la, lo, rad, per, alt, gs, t, sq], i) => {
    const ang = ((now / 60_000 / per) * 360 + i * 47) % 360;
    const [lat, lon] = dest(la, lo, ang, rad);
    return {
      h: `d0${String(i).padStart(4, '0')}`, c, r: 'DEMO', t, a: alt, gs, trk: (ang + 90) % 360, vr: i % 3 === 0 ? 0 : i % 3 === 1 ? 1200 : -900,
      sq, em: null, lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5, age: 2, src: 'adsb_icao',
    };
  });
  // two on the ground
  out.push({ h: 'd0g001', c: 'DEMO301', r: 'DEMO', t: 'B38M', a: 'gnd', gs: 12, trk: 57, vr: null, sq: '1000', em: null, lat: 43.6766, lon: -79.6156, age: 3, src: 'adsb_icao' });
  out.push({ h: 'd0g002', c: 'DEMO302', r: 'DEMO', t: 'A220', a: 'gnd', gs: 0, trk: 237, vr: null, sq: '1000', em: null, lat: 45.4682, lon: -73.7397, age: 4, src: 'mlat' });
  return out;
}

// ---------------------------------------------------------------- Flightradar24 lookups (one aircraft, on request)

/** What a Flightradar24 "live flight positions full" record adds to an aircraft: flight, route, ETA, operator. */
export interface Fr24Flight {
  flight: string | null; callsign: string | null; type: string | null; reg: string | null;
  orig: string | null; dest: string | null; eta: string | null; painted: string | null; operating: string | null;
  /** FR24 position time (ISO) */
  at: string | null;
}
export interface Fr24Result {
  configured: boolean;
  found: boolean;
  flight: Fr24Flight | null;
  /** when FR24 was asked (ISO); a cached answer keeps its original time */
  fetchedAt: string | null;
  /** credits this answer cost when it was fetched (8 per flight returned, 1 for an empty answer); 0 if served from Vigie's copy */
  credits: number;
  cached: boolean;
  error: string | null;
}

/** Credits per call, from FR24's credit table: live flight positions full = 8 per flight returned; an empty answer = 1. */
export const FR24_CREDITS_FULL = 8;
export const FR24_CREDITS_EMPTY = 1;

/** ISO time → "0545Z" (UTC); null when absent or unreadable. */
export function zuluHhmm(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}Z`;
}

/** What to ask FR24 for: the callsign when it is valid (3–8 letters, digits or hyphens), else the registration. */
export function fr24Query(callsign: string | null | undefined, reg: string | null | undefined): { callsigns?: string; registrations?: string } | null {
  const cs = (callsign ?? '').trim().toUpperCase();
  if (/^[A-Z0-9-]{3,8}$/.test(cs)) return { callsigns: cs };
  const r = (reg ?? '').trim().toUpperCase();
  if (/^[A-Z0-9-]{2,12}$/.test(r)) return { registrations: r };
  return null;
}

// ---------------------------------------------------------------- arrivals / departures of one airport

export type Flow = 'all' | 'arr' | 'dep';
/** The aircraft that belong to the chosen airport's arrivals or departures: by callsign and/or ICAO hex address. */
export interface FlowSet { ids: Set<string>; hexes: Set<string>; origin: Map<string, string> }
export const emptyFlowSet = (): FlowSet => ({ ids: new Set(), hexes: new Set(), origin: new Map() });

/**
 * Keep only the aircraft of the arrivals or departures set (callsign or hex match). Until a set is known nothing is
 * kept, so "Arrivals" never shows every aircraft by mistake; an emergency always stays.
 */
export function flowFilter(list: TrafficAc[], flow: Flow, set: FlowSet | null): TrafficAc[] {
  if (flow === 'all') return list;
  return list.filter(x => Boolean(emergencyOf(x)) || (set != null && ((x.c != null && set.ids.has(x.c.toUpperCase())) || set.hexes.has(x.h.toLowerCase()))));
}

/** FAA AADC arrival list of one airport → callsigns (upper case) with their origin. */
export function aadcArrivals(data: { buckets?: Array<{ flights?: Array<{ acid?: string; origin?: string }> }> } | null | undefined): FlowSet {
  const s = emptyFlowSet();
  for (const b of data?.buckets ?? []) for (const f of b.flights ?? []) {
    const id = (f.acid ?? '').trim().toUpperCase();
    if (!id) continue;
    s.ids.add(id);
    if (f.origin) s.origin.set(id, f.origin);
  }
  return s;
}

/** Invented arrivals / departures for the demonstration aircraft (CYYZ and CYUL only). */
export function demoFlow(ap: string, flow: Exclude<Flow, 'all'>): FlowSet {
  const roles: Record<string, { arr: string[]; dep: string[] }> = {
    CYYZ: { arr: ['DEMO101', 'DEMO103', 'DEMO105'], dep: ['DEMO102', 'DEMO104', 'DEMO301'] },
    CYUL: { arr: ['DEMO201', 'DEMO203'], dep: ['DEMO202', 'DEMO204', 'DEMO302'] },
  };
  const s = emptyFlowSet();
  for (const c of roles[ap]?.[flow] ?? []) { s.ids.add(c); if (flow === 'arr') s.origin.set(c, 'DEMO'); }
  return s;
}

/** Box of about `nm` NM around a point, in Flightradar24's bounds order "north,south,west,east" (2 decimals). */
export function boxAround(lat: number, lon: number, nm = 200): string {
  const dLat = nm / 60, dLon = nm / (60 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  const r = (v: number) => (Math.round(v * 100) / 100).toFixed(2);
  return [r(Math.min(89.99, lat + dLat)), r(Math.max(-89.99, lat - dLat)), r(Math.max(-180, lon - dLon)), r(Math.min(180, lon + dLon))].join(',');
}

/** Result of one Flightradar24 airport query (light positions filtered inbound/outbound). */
export interface Fr24AirportResult {
  configured: boolean;
  ap: string; dir: 'in' | 'out';
  /** aircraft FR24 returned: ICAO hex (lower case) and callsign */
  ac: Array<{ h: string | null; c: string | null }>;
  fetchedAt: string | null;
  credits: number;
  cached: boolean;
  /** FR24 returned as many as the limit: there may be more */
  capped: boolean;
  limit: number;
  error: string | null;
}
/** Credits for "live flight positions light": 6 per flight returned (FR24 credit table). */
export const FR24_CREDITS_LIGHT = 6;
export const FR24_AIRPORT_LIMIT = 50;
