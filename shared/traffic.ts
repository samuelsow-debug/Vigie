// Live traffic: shared shapes, altitude bands, emergency squawks and the demo aircraft (invented, labelled DEMO).

import { acidNorm } from './etaLog';

export const CANADA_BOX = '41,84,-142,-52';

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
  /** National snapshot observation time in milliseconds UTC. */ observedAt?: number;
  /** seconds since the position was received */ age: number | null;
  /** the altitude is geometric (GPS): no barometric altitude was received */ ag?: true;
  /** the aircraft reports itself as a rotorcraft (emitter category A7) */ hl?: true;
  /** position source: adsb_icao, mlat, tisb_…, adsr_…, mode_s, other */ src: string;
}

export interface TrafficResult {
  configured: boolean;
  fetchedAt: string | null;
  area: { lat: number; lon: number; r: number; box?: string; canada?: boolean; adsbFi?: boolean; requestedRegions?: number; openSky?: boolean; openSkyStatus?: number; openSkyFailure?: 'timeout' | 'network' | 'invalid'; publicAdsb?: boolean; regions?: { lat: number; lon: number; r: number }[] };
  ac: TrafficAc[];
  total: number;
  /** more aircraft than Vigie keeps: some are missing */
  truncated?: boolean;
  /** Remaining OpenSky credits or requests reported by adsb.lol for its applicable rate-limit window. */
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
  if (x.em && !priorityOf(x)) return 'other';
  return null;
}
/** Statuses the aircraft reports that are not emergencies: a medical flight (MEDEVAC) or minimum fuel. */
export function priorityOf(x: Pick<TrafficAc, 'em'>): 'lifeguard' | 'minfuel' | null {
  return x.em === 'lifeguard' || x.em === 'minfuel' ? x.em : null;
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
    `${altLabel(x.a, lang)}${x.ag ? ` (${t('tf.geom')})` : ''}${vr}`,
    [x.gs != null ? `${Math.round(x.gs)} kt` : null, x.trk != null ? `${t('tf.track')} ${String(Math.round(x.trk) % 360).padStart(3, '0')}°T` : null].filter(Boolean).join(' · '),
    [x.sq ? `${t('tf.squawk')} ${esc(x.sq)}` : null, srcLabel(x.src), x.observedAt != null ? new Date(x.observedAt).toISOString().slice(11, 19) + 'Z' : x.age != null ? t('tf.ago', { s: Math.round(x.age) }) : null].filter(Boolean).join(' · '),
  ];
  const pr = priorityOf(x);
  if (pr) lines.push(`<b>${t(`tf.pr.${pr}`)}</b>`);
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

/** What the traffic layer shows: everything, arrivals, departures, or both (1.46). */
export type Flow = 'all' | 'arr' | 'dep' | 'both';
export type Role = 'arr' | 'dep';
/**
 * The aircraft that belong to the arrivals or departures: by callsign and/or ICAO hex address, with the origin of an
 * arrival (FAA list) and the airport each belongs to (several when all monitored airports are covered).
 */
export interface FlowSet { ids: Set<string>; hexes: Set<string>; origin: Map<string, string>; airport?: Map<string, string> }
export const emptyFlowSet = (): FlowSet => ({ ids: new Set(), hexes: new Set(), origin: new Map(), airport: new Map() });
/** Several sets as one (all monitored airports). */
export function mergeFlowSets(sets: Array<{ ap: string; set: FlowSet }>): FlowSet {
  const out = emptyFlowSet();
  for (const { ap, set } of sets) {
    for (const id of set.ids) { out.ids.add(id); out.airport!.set(id, set.airport?.get(id) ?? ap); }
    for (const h of set.hexes) { out.hexes.add(h); out.airport!.set(h, set.airport?.get(h) ?? ap); }
    for (const [k, v] of set.origin) out.origin.set(k, v);
  }
  return out;
}
const spelt = new WeakMap<Set<string>, { size: number; by: Map<string, string> }>();
/** The callsign as a set spells it: KAL71 and KAL071 are the same flight. */
export function idIn(ids: Set<string>, callsign: string | null | undefined): string | null {
  const c = callsign?.trim().toUpperCase();
  if (!c) return null;
  if (ids.has(c)) return c;
  let m = spelt.get(ids);
  if (!m || m.size !== ids.size) { m = { size: ids.size, by: new Map([...ids].map(id => [acidNorm(id), id])) }; spelt.set(ids, m); }
  const id = m.by.get(acidNorm(c));
  return id && ids.has(id) ? id : null;
}
const inSet = (x: TrafficAc, set: FlowSet | null) => set != null && (idIn(set.ids, x.c) != null || set.hexes.has(x.h.toLowerCase()));
/** The role of an aircraft from the confirmed sets (FAA arrival list, Flightradar24); null when unknown. */
export function roleOf(x: TrafficAc, sets: { arr: FlowSet | null; dep: FlowSet | null }): Role | null {
  return inSet(x, sets.arr) ? 'arr' : inSet(x, sets.dep) ? 'dep' : null;
}
/** The airport an aircraft arrives at / departs from, as its set says. */
export function roleAirport(x: TrafficAc, set: FlowSet | null): string | null {
  if (!set?.airport) return null;
  const id = idIn(set.ids, x.c);
  return (id ? set.airport.get(id) : undefined) ?? set.airport.get(x.h.toLowerCase()) ?? null;
}
/**
 * What to draw for a choice: everything, or only the arrivals / departures / both. Until a set is known nothing is
 * kept for it, so "Arrivals" never shows every aircraft by mistake; an emergency always stays.
 */
export function showFilter(list: TrafficAc[], show: Flow, sets: { arr: FlowSet | null; dep: FlowSet | null }): TrafficAc[] {
  if (show === 'all') return list;
  return list.filter(x => {
    if (emergencyOf(x)) return true;
    const r = roleOf(x, sets);
    return show === 'both' ? r != null : r === show;
  });
}

/**
 * Keep only the aircraft of the arrivals or departures set (callsign or hex match). Until a set is known nothing is
 * kept, so "Arrivals" never shows every aircraft by mistake; an emergency always stays.
 */
export function flowFilter(list: TrafficAc[], flow: Flow, set: FlowSet | null): TrafficAc[] {
  if (flow === 'all') return list;
  return list.filter(x => Boolean(emergencyOf(x)) || inSet(x, set));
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
export function demoFlow(ap: string, flow: Role): FlowSet {
  const roles: Record<string, { arr: string[]; dep: string[] }> = {
    CYYZ: { arr: ['DEMO101', 'DEMO103', 'DEMO105'], dep: ['DEMO102', 'DEMO104', 'DEMO301'] },
    CYUL: { arr: ['DEMO201', 'DEMO203'], dep: ['DEMO202', 'DEMO204', 'DEMO302'] },
  };
  const s = emptyFlowSet();
  for (const c of roles[ap]?.[flow] ?? []) { s.ids.add(c); s.airport!.set(c, ap); if (flow === 'arr') s.origin.set(c, 'DEMO'); }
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

// ---------------------------------------------------------------- history trails (1.46)

export interface TrailPt {
  t: number; lat: number; lon: number;
  /** altitude received with the position, ft or 'gnd'; absent when unknown (past traces) */ a?: number | 'gnd';
}
export const TRAIL_KEEP_MS = 10 * 60_000;
/** a gap longer than this breaks the trail (the aircraft was out of view or the feed paused) */
export const TRAIL_GAP_MS = 3 * 60_000;

/**
 * Positions seen since the map opened, per aircraft (ICAO hex), kept 10 minutes. Built in the browser from each
 * refresh of the live feed: a trail starts when the map opens and is as detailed as the refresh interval.
 */
export class TrailStore {
  private m = new Map<string, TrailPt[]>();
  /** add a refresh: each aircraft's position at the time it was received (fetch time minus its age) */
  add(list: TrafficAc[], fetchedAt: number): void {
    for (const x of list) {
      if (!Number.isFinite(x.lat) || !Number.isFinite(x.lon)) continue;
      const t = fetchedAt - Math.max(0, x.age ?? 0) * 1000;
      const k = x.h.toLowerCase(), a = this.m.get(k) ?? [];
      const last = a[a.length - 1];
      if (last && t <= last.t) continue; // same report again, or older
      if (last && last.lat === x.lat && last.lon === x.lon) { last.t = t; if (x.a != null) last.a = x.a; continue; } // not moved: keep one point
      a.push({ t, lat: x.lat, lon: x.lon, ...(x.a != null ? { a: x.a } : {}) });
      this.m.set(k, a);
    }
    this.prune(fetchedAt);
  }
  prune(now: number): void {
    for (const [k, a] of this.m) {
      const keep = a.filter(p => now - p.t <= TRAIL_KEEP_MS);
      if (keep.length) this.m.set(k, keep.slice(-120)); else this.m.delete(k);
    }
  }
  /** merge a past trail (adsb.lol recent trace, or the invented demo past) with what this map has seen */
  seed(hex: string, past: TrailPt[], now: number): void {
    const k = hex.toLowerCase();
    const all = [...past, ...(this.m.get(k) ?? [])].filter(p => Number.isFinite(p.t) && Number.isFinite(p.lat) && Number.isFinite(p.lon)).sort((a, b) => a.t - b.t);
    const out: TrailPt[] = [];
    for (const p of all) { const l = out[out.length - 1]; if (l && p.t - l.t < 1000) continue; out.push(p); }
    if (out.length) this.m.set(k, out);
    this.prune(now);
  }
  get(hex: string): TrailPt[] { return this.m.get(hex.toLowerCase()) ?? []; }
  get size(): number { return this.m.size; }
  clear(): void { this.m.clear(); }
}

/**
 * The trail to draw over the last `windowMs`, ending at the aircraft's current position, in pieces split where the
 * feed lost the aircraft for more than 3 minutes.
 */
export function trailPieces(pts: TrailPt[], windowMs: number, now: number, current?: { lat: number; lon: number }): TrailPt[][] {
  const inWin = pts.filter(p => now - p.t <= windowMs);
  const out: TrailPt[][] = [];
  let cur: TrailPt[] = [];
  const flush = () => { if (cur.length >= 2) out.push(cur); cur = []; };
  for (const p of inWin) {
    if (cur.length && p.t - cur[cur.length - 1].t > TRAIL_GAP_MS) flush();
    cur.push(p);
  }
  const last = cur[cur.length - 1];
  if (current && last && (last.lat !== current.lat || last.lon !== current.lon)) cur.push({ t: now, lat: current.lat, lon: current.lon });
  flush();
  return out;
}

/** A trail piece cut by age into thirds of the window (oldest first), to fade it: [[points, 0|1|2], …]. */
export function fadeThirds(piece: TrailPt[], windowMs: number, now: number): Array<{ ll: Array<[number, number]>; band: 0 | 1 | 2 }> {
  const bandOf = (p: TrailPt): 0 | 1 | 2 => { const a = now - p.t; return a > (2 * windowMs) / 3 ? 0 : a > windowMs / 3 ? 1 : 2; };
  const out: Array<{ ll: Array<[number, number]>; band: 0 | 1 | 2 }> = [];
  for (let i = 1; i < piece.length; i++) {
    const b = bandOf(piece[i]), seg: [number, number] = [piece[i].lat, piece[i].lon];
    const prev = out[out.length - 1];
    if (prev && prev.band === b) prev.ll.push(seg);
    else out.push({ band: b, ll: [[piece[i - 1].lat, piece[i - 1].lon], seg] });
  }
  return out;
}

// ---------------------------------------------------------------- past trails at opening (1.46.1)

/** At most this many aircraft get their past trail from adsb.lol when the map opens (1 request each). */
export const TRACE_MAX = 25;
/** points of a past trail kept at least this far apart */
export const TRACE_STEP_MS = 8_000;

export interface TraceResult {
  configured: boolean;
  /** past trail of each aircraft asked: [time ms, lat, lon] over the last 10 minutes, oldest first */
  traces: Array<{ h: string; pts: Array<[number, number, number]> }>;
  /** aircraft adsb.lol has no recent trace for (404) */
  none: string[];
  /** upstream requests made for this answer (the others came from the 2-minute shared copy) */
  asked: number;
  /** aircraft not asked: over the per-minute guard of the server */
  skipped: string[];
  quotaLeft?: number | null;
  retryAt?: string;
  error?: string;
  source: string;
}

/**
 * readsb trace (adsb.lol /1/trace/recent/{hex}) → trail points over the last `keepMs`, oldest first.
 * Entries are [seconds after timestamp, lat, lon, altitude, gs, track, flags, …]; flags & 2 marks the start of a new
 * leg (a landing then a take-off), so only the current leg is kept. Points are thinned to one every 8 s.
 */
export function traceToTrail(j: unknown, now: number, keepMs = TRAIL_KEEP_MS): TrailPt[] {
  const o = j && typeof j === 'object' ? (j as { timestamp?: unknown; trace?: unknown }) : null;
  const ts = typeof o?.timestamp === 'number' && Number.isFinite(o.timestamp) ? o.timestamp : null;
  if (ts == null || !Array.isArray(o?.trace)) return [];
  let pts: TrailPt[] = [];
  for (const e of o.trace as unknown[]) {
    if (!Array.isArray(e)) continue;
    const [dt, lat, lon, , , , flags] = e as [unknown, unknown, unknown, unknown, unknown, unknown, unknown];
    if (typeof dt !== 'number' || typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (typeof flags === 'number' && (flags & 2)) pts = []; // a new leg starts here
    pts.push({ t: Math.round((ts + dt) * 1000), lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5 });
  }
  const recent = pts.filter(p => now - p.t <= keepMs && p.t <= now + 60_000);
  const out: TrailPt[] = [];
  recent.forEach((p, i) => { const l = out[out.length - 1]; if (!l || p.t - l.t >= TRACE_STEP_MS || i === recent.length - 1) out.push(p); });
  return out;
}

/**
 * Which aircraft get a past trail at opening: emergencies, then arrivals, then departures (coloured ones only),
 * airborne, not already asked, nearest the reference point first, up to `max`.
 */
export function traceCandidates(list: TrafficAc[], role: (x: TrafficAc) => Role | null, asked: Set<string>, ref: { lat: number; lon: number }, max: number): string[] {
  const rank = (x: TrafficAc) => (emergencyOf(x) ? 0 : role(x) === 'arr' ? 1 : role(x) === 'dep' ? 2 : 9);
  const d2 = (x: TrafficAc) => (x.lat - ref.lat) ** 2 + ((x.lon - ref.lon) * Math.cos((ref.lat * Math.PI) / 180)) ** 2;
  return list
    .filter(x => x.a !== 'gnd' && rank(x) < 9 && /^[0-9a-f]{6}$/.test(x.h) && !asked.has(x.h))
    .sort((a, b) => rank(a) - rank(b) || d2(a) - d2(b))
    .slice(0, Math.max(0, max))
    .map(x => x.h);
}

/** The invented past of the demonstration aircraft (their circles, one point a refresh back 10 minutes). */
export function demoPast(now: number, everyMs = 30_000): Map<string, TrailPt[]> {
  const out = new Map<string, TrailPt[]>();
  for (let k = Math.floor(TRAIL_KEEP_MS / everyMs); k >= 1; k--) {
    const t = now - k * everyMs;
    for (const x of demoTraffic(t)) {
      if (x.a === 'gnd') continue;
      const a = out.get(x.h) ?? [];
      a.push({ t: t - 2000, lat: x.lat, lon: x.lon });
      out.set(x.h, a);
    }
  }
  return out;
}
