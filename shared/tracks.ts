// Organised track messages — North Atlantic (NAT OTS) and Pacific (PACOTS) — parsed into drawable tracks.
//
// Live NAT source: FAA NOTAM Management Service public feed https://nms.aim.faa.gov/datanat/nat.json
// (one record per message part: icao_id CZQX/EGGX, start/end_datetime, part_no, condition_message = the
// track message text as issued). Format verified against the live feed on 2026-11-30 (CZQX eastbound set
// T–Z valid 0100–0800Z, EGGX westbound set A–E valid 1130–1900Z, TMI 334).
//
// Only positions written as coordinates in the message are drawn. Named fixes (oceanic entry/exit points,
// domestic fixes) have no coordinates in the message; they are listed, never placed on the map by guesswork.
// A named fix between two coordinates is reported, and that segment is flagged as not drawn exactly.

export type TrackSystem = 'NAT' | 'PACOTS' | 'OTHER';
export type TrackDir = 'east' | 'west';

export interface TrackPoint {
  /** latitude, degrees north */
  lat: number;
  /** longitude for display: unwrapped along the track (may be < -180 for Pacific tracks) */
  lon: number;
  /** the coordinate as written in the message */
  token: string;
  /** named fixes between the previous coordinate and this one (positions unknown) */
  via: string[];
}

export interface Track {
  system: TrackSystem;
  id: string;
  dir: TrackDir;
  /** every route token as written */
  route: string[];
  points: TrackPoint[];
  /** named fixes before the first / after the last coordinate */
  entry: string[];
  exit: string[];
  eastLevels: number[];
  westLevels: number[];
  /** levels without a direction (TDM "LVLS"/"LEVELS" lines) */
  levels: number[];
  nar: string[];
  eurRts: string | null;
  pbcs: boolean;
}

export interface TrackSet {
  system: TrackSystem;
  /** issuing unit: CZQX (Gander), EGGX (Shanwick), KZAK, RJJJ … or null when not stated */
  issuer: string | null;
  notam: string | null;
  validFrom: string | null;
  validTo: string | null;
  tmi: string | null;
  tracks: Track[];
  remarks: string[];
  /** parts received / parts the message says it has (NAT-1/3 → 3) */
  parts: number;
  partsExpected: number | null;
  /** last update of the message in the feed (ISO), when known */
  updated: string | null;
  /** where it came from */
  origin: 'feed' | 'pasted' | 'demo';
  raw: string;
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

/** A position token → lat/lon, or null. Accepts the NAT form (57/20, 5730/50: north / west), ICAO (46N050W,
 *  4630N05000W, 40N160E) and ARINC 424 short forms (5720N = 57N 020W, 57N20 = 57N 120W). */
export function parseCoord(tok: string): { lat: number; lon: number } | null {
  const t = tok.trim().toUpperCase();
  let m = /^(\d{2})(\d{2})?\/(\d{2,3})(\d{2})?$/.exec(t);
  if (m) {
    const lat = Number(m[1]) + Number(m[2] ?? 0) / 60, lon = Number(m[3]) + Number(m[4] ?? 0) / 60;
    return lat <= 90 && lon <= 180 ? { lat, lon: -lon } : null;
  }
  m = /^(\d{2})(\d{2})?([NS])(\d{2,3})(\d{2})?([EW])$/.exec(t);
  if (m) {
    const lat = (Number(m[1]) + Number(m[2] ?? 0) / 60) * (m[3] === 'S' ? -1 : 1);
    const lon = (Number(m[4]) + Number(m[5] ?? 0) / 60) * (m[6] === 'W' ? -1 : 1);
    return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
  }
  // ARINC 424 5-character forms
  const sign = (c: string) => ({ N: [1, -1], E: [1, 1], S: [-1, 1], W: [-1, -1] } as Record<string, number[]>)[c];
  m = /^(\d{2})(\d{2})([NESW])$/.exec(t);
  if (m) { const [a, b] = sign(m[3]); return { lat: a * Number(m[1]), lon: b * Number(m[2]) }; }
  m = /^(\d{2})([NESW])(\d{2})$/.exec(t);
  if (m) { const [a, b] = sign(m[2]); return { lat: a * Number(m[1]), lon: b * (100 + Number(m[3])) }; }
  return null;
}

const isFix = (t: string) => /^[A-Z]{2,5}$/.test(t);

/** Unwrap longitudes so a track never jumps across the antimeridian, then shift the whole track by 360°
 *  so it sits closest to North America (display only). */
function unwrap(pts: TrackPoint[]): TrackPoint[] {
  if (!pts.length) return pts;
  const out = pts.map(p => ({ ...p }));
  for (let i = 1; i < out.length; i++) {
    while (out[i].lon - out[i - 1].lon > 180) out[i].lon -= 360;
    while (out[i].lon - out[i - 1].lon < -180) out[i].lon += 360;
  }
  const mean = out.reduce((a, p) => a + p.lon, 0) / out.length;
  const k = Math.round((-100 - mean) / 360);
  if (k) out.forEach(p => { p.lon += 360 * k; });
  return out;
}

function nums(s: string): number[] {
  return s.split(/\s+/).map(x => /^F?(\d{3})$/.exec(x)).filter(Boolean).map(m => Number(m![1]));
}

/** Resolve "NOV 30/0100Z" to ISO, choosing the year that puts it closest to the reference time. */
function natTime(mon: string, day: string, hhmm: string, ref: Date): string | null {
  const mi = MONTHS.indexOf(mon.toUpperCase());
  if (mi < 0) return null;
  const y = ref.getUTCFullYear();
  const cands = [y - 1, y, y + 1].map(yy => Date.UTC(yy, mi, Number(day), Number(hhmm.slice(0, 2)), Number(hhmm.slice(2, 4))));
  const best = cands.reduce((a, b) => (Math.abs(b - ref.getTime()) < Math.abs(a - ref.getTime()) ? b : a));
  return new Date(best).toISOString();
}
const tdmTime = (s: string) => new Date(Date.UTC(2000 + Number(s.slice(0, 2)), Number(s.slice(2, 4)) - 1, Number(s.slice(4, 6)), Number(s.slice(6, 8)), Number(s.slice(8, 10)))).toISOString();

export interface ParseOpts {
  ref?: Date;
  issuer?: string | null;
  notam?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  updated?: string | null;
  parts?: number;
  origin?: TrackSet['origin'];
}

/** Parse one track message (all parts joined, in order). Works for NAT OTS messages and ICAO TDM-style
 *  Pacific track messages; any line with two or more coordinates is treated as a track route. */
export function parseTrackMessage(text: string, opts: ParseOpts = {}): TrackSet {
  const ref = opts.ref ?? new Date();
  const lines = text.replace(/\r/g, '').split('\n').map(l => l.trim());
  const set: TrackSet = {
    system: 'OTHER', issuer: opts.issuer ?? null, notam: opts.notam ?? null,
    validFrom: opts.validFrom ?? null, validTo: opts.validTo ?? null, tmi: null, tracks: [], remarks: [],
    parts: opts.parts ?? 1, partsExpected: null, updated: opts.updated ?? null, origin: opts.origin ?? 'pasted', raw: text,
  };
  const pbcs = new Set<string>();
  let cur: Track | null = null;
  let pendingId: string | null = null;
  let mode: 'tracks' | 'remarks' | 'pbcs' | 'rts' = 'tracks';
  let routeOpen = false;
  let tdm = false;
  let pendingLevels: number[] = [];

  const startTrack = (id: string, toks: string[]) => {
    const t: Track = { system: 'OTHER', id, dir: 'east', route: [], points: [], entry: [], exit: [], eastLevels: [], westLevels: [], levels: [], nar: [], eurRts: null, pbcs: false };
    t.levels.push(...pendingLevels);
    pendingLevels = [];
    set.tracks.push(t);
    cur = t;
    routeOpen = true;
    addRoute(t, toks);
  };
  const addRoute = (t: Track, toks: string[]) => { t.route.push(...toks.filter(Boolean)); };

  for (const line of lines) {
    if (!line) { routeOpen = false; if (mode === 'rts') mode = 'tracks'; continue; }
    const up = line.toUpperCase();
    let m: RegExpExecArray | null;

    if ((m = /^NAT-(\d+)\/(\d+)\s+TRACKS/.exec(up))) { set.system = 'NAT'; set.partsExpected = Number(m[2]); continue; }
    if ((m = /^([A-Z]{3})\s+(\d{1,2})\/(\d{4})Z\s+TO\s+([A-Z]{3})\s+(\d{1,2})\/(\d{4})Z/.exec(up))) {
      if (!opts.validFrom) set.validFrom = natTime(m[1], m[2], m[3], ref);
      if (!opts.validTo) set.validTo = natTime(m[4], m[5], m[6], ref);
      continue;
    }
    if ((m = /^\(?TDM\s+TRK\s+([A-Z0-9]+)\b/.exec(up))) { tdm = true; pendingId = m[1]; pendingLevels = []; cur = null; mode = 'tracks'; continue; }
    // TDM: levels are given before the route
    if (tdm && pendingId && (m = /^(?:LVLS|LEVELS)\s*[:/]?\s*(.*)$/.exec(up))) { pendingLevels.push(...nums(m[1])); continue; }
    if (tdm && (m = /^(\d{10})\s+(\d{10})\b/.exec(up))) {
      if (!opts.validFrom) set.validFrom = set.validFrom ?? tdmTime(m[1]);
      if (!opts.validTo) set.validTo = set.validTo ?? tdmTime(m[2]);
      continue;
    }
    if (/^REMARKS\b/.test(up)) { mode = 'remarks'; routeOpen = false; continue; }
    if (/^(END OF PART|PART [A-Z]+ OF [A-Z]+ PARTS)/.test(up)) { routeOpen = false; continue; }

    if (mode === 'remarks' || mode === 'pbcs') {
      if ((m = /TMI IS (\d+[A-Z]?)/.exec(up))) set.tmi = m[1];
      if (/PBCS TRACKS AS FOLLOWS/.test(up)) mode = 'pbcs';
      else if (/END OF PBCS/.test(up)) mode = 'remarks';
      else if (mode === 'pbcs' && (m = /^TRACK\s+([A-Z0-9]+)$/.exec(up))) pbcs.add(m[1]);
      set.remarks.push(line);
      continue;
    }
    if ((m = /TMI IS (\d+[A-Z]?)/.exec(up))) set.tmi = m[1];
    if (/^RTS\//.test(up)) { mode = 'rts'; routeOpen = false; continue; }
    if (/^RMK\//.test(up)) { mode = 'tracks'; routeOpen = false; set.remarks.push(line.replace(/\)\s*$/, '')); continue; }
    if (mode === 'rts') continue;
    if ((m = /^(?:TRACK|TRK)\s+([A-Z0-9]+)[.:]?$/.exec(up))) { pendingId = m[1]; cur = null; continue; }

    const toks = up.replace(/[-)]+$/, '').split(/\s+/);
    const coordCount = toks.filter(x => parseCoord(x)).length;
    if (coordCount >= 2) {
      if (/^[A-Z]$/.test(toks[0])) startTrack(toks[0], toks.slice(1));
      else {
        const lead = /^(?:FLEX\s+ROUTE|ROUTE)\s*:?\s*/.exec(up) ? toks.filter(x => !/^(FLEX|ROUTE|:)$/.test(x)) : toks;
        startTrack(pendingId ?? String(set.tracks.length + 1), lead);
      }
      pendingId = null;
      continue;
    }
    const c = cur as Track | null;
    if (c) {
      if ((m = /^(EAST|WEST)\s+(?:LVLS|LEVELS)\s*(.*)$/.exec(up))) { routeOpen = false; (m[1] === 'EAST' ? c.eastLevels : c.westLevels).push(...nums(m[2])); continue; }
      if ((m = /^(?:LVLS|LEVELS|FLS?)\s*[:/]?\s*(.*)$/.exec(up))) { routeOpen = false; c.levels.push(...nums(m[1])); continue; }
      if ((m = /^EUR RTS\s+(.*)$/.exec(up))) { routeOpen = false; c.eurRts = m[1].trim(); continue; }
      if ((m = /^NAR\s+(.*)$/.exec(up))) { routeOpen = false; c.nar = m[1].replace(/-+$/, '').split(/\s+/).filter(x => x && x !== 'NIL'); continue; }
      // a wrapped route line (fixes/coordinates only) continues the route
      if (routeOpen && toks.every(x => isFix(x) || parseCoord(x))) { addRoute(c, toks); continue; }
    }
    routeOpen = false;
  }

  for (const t of set.tracks) {
    const pts: TrackPoint[] = [];
    let via: string[] = [];
    let seenCoord = false;
    for (const tok of t.route) {
      const c = parseCoord(tok);
      if (c) { pts.push({ ...c, token: tok, via: seenCoord ? via : [] }); if (!seenCoord) t.entry = via; via = []; seenCoord = true; }
      else if (isFix(tok)) via.push(tok);
    }
    t.exit = via;
    t.points = unwrap(pts);
    t.pbcs = pbcs.has(t.id);
    const e = t.eastLevels.length, w = t.westLevels.length;
    if (e && !w) t.dir = 'east';
    else if (w && !e) t.dir = 'west';
    else t.dir = t.points.length >= 2 && t.points[t.points.length - 1].lon < t.points[0].lon ? 'west' : 'east';
    t.system = set.system !== 'OTHER' ? set.system : systemOf(set.issuer, t, tdm);
  }
  if (set.system === 'OTHER' && set.tracks.length) set.system = set.tracks[0].system;
  return set;
}

function systemOf(issuer: string | null, t: Track, tdm: boolean): TrackSystem {
  if (issuer && /^(CZQX|EGGX|BIRD|LPPO|KZNY|CZQM)$/.test(issuer)) return 'NAT';
  if (issuer && /^(KZAK|RJJJ|KZOA|KZAN|PAZA|KZSE)$/.test(issuer)) return 'PACOTS';
  if (t.route.some(x => /^\d{2}(\d{2})?\/\d{2,3}(\d{2})?$/.test(x))) return 'NAT';
  // tracks across the Pacific: any position west of 150°W or east of 120°E
  if (t.points.some(p => { const l = ((p.lon + 540) % 360) - 180; return l > 120 || l < -150; })) return 'PACOTS';
  return tdm ? 'PACOTS' : 'OTHER';
}

// ---------------------------------------------------------------- FAA NMS nat.json

export interface NmsNatRecord {
  icao_id?: string; location_code?: string; notam_number_formatted?: string; last_updated?: string;
  start_datetime?: string; end_datetime?: string; part_no?: number; transaction_type?: string; condition_message?: string;
}

/** "291357" (DDHHMM) → ISO, month/year taken from the reference date (rolled back a month if needed). */
function ddhhmm(s: string | undefined, ref: Date): string | null {
  if (!s || !/^\d{6}$/.test(s)) return null;
  const d = Number(s.slice(0, 2)), h = Number(s.slice(2, 4)), mi = Number(s.slice(4, 6));
  let t = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), d, h, mi);
  if (t - ref.getTime() > 2 * 86400_000) t = Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth() - 1, d, h, mi);
  return new Date(t).toISOString();
}

/** Group the feed's records by message (issuer + NOTAM number + validity), join parts in order, parse. */
export function parseNmsNat(records: unknown, now = new Date()): TrackSet[] {
  if (!Array.isArray(records)) throw new Error('unexpected NAT feed (not an array)');
  const groups = new Map<string, NmsNatRecord[]>();
  for (const r of records as NmsNatRecord[]) {
    if (!r || typeof r.condition_message !== 'string') continue;
    if (r.transaction_type && r.transaction_type !== 'NAT_TRACK') continue;
    const k = [r.icao_id ?? r.location_code ?? '', r.notam_number_formatted ?? '', r.start_datetime ?? '', r.end_datetime ?? ''].join('|');
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out: TrackSet[] = [];
  for (const recs of groups.values()) {
    recs.sort((a, b) => (a.part_no ?? 0) - (b.part_no ?? 0));
    const first = recs[0];
    const vf = first.start_datetime ? new Date(first.start_datetime) : now;
    const updated = recs.map(r => ddhhmm(r.last_updated, vf)).filter(Boolean).sort().pop() ?? null;
    out.push(parseTrackMessage(recs.map(r => r.condition_message).join('\n'), {
      ref: vf, issuer: first.icao_id ?? first.location_code ?? null, notam: first.notam_number_formatted ?? null,
      validFrom: first.start_datetime ? new Date(first.start_datetime).toISOString() : null,
      validTo: first.end_datetime ? new Date(first.end_datetime).toISOString() : null,
      updated, parts: recs.length, origin: 'feed',
    }));
  }
  return out.sort((a, b) => (a.validFrom ?? '').localeCompare(b.validFrom ?? ''));
}

export type SetStatus = 'active' | 'upcoming' | 'expired' | 'unknown';
export function setStatus(s: Pick<TrackSet, 'validFrom' | 'validTo'>, now = Date.now()): SetStatus {
  const a = s.validFrom ? Date.parse(s.validFrom) : NaN, b = s.validTo ? Date.parse(s.validTo) : NaN;
  if (isNaN(a) || isNaN(b)) return 'unknown';
  return now < a ? 'upcoming' : now >= b ? 'expired' : 'active';
}

/** Level band as written: 340–400 when consecutive flight levels, else the list. */
export function levelText(lv: number[]): string {
  if (!lv.length) return 'NIL';
  const s = [...lv].sort((a, b) => a - b);
  const consecutive = s.every((x, i) => i === 0 || x - s[i - 1] === 10);
  return consecutive && s.length > 2 ? `${s[0]}–${s[s.length - 1]}` : s.join(' ');
}
