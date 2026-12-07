// ETA log: what Vigie saw of each arrival in successive FAA AADC readings. AADC marks controlled flights with a
// C-prefixed ETA (the CTA) but publishes neither the program delay nor the ETA before control (checked live
// 2026-11-30 on airports with GDPs; working back from ETD + ETE gave negative "delays"). So Vigie keeps the last
// ETA it saw before a flight became controlled, and measures delay = CTA − that ETA. The C prefix disappears when
// the flight takes off (1.47.1): control and the CTA are kept through the flight.
import type { DemandAirport } from './aadc';
import type { EvalFlight } from './gdpEval';

export interface EtaRec {
  acid: string; origin: string; center: string; type: string; airline: string;
  firstSeen: number; lastSeen: number;
  /** last ETA seen while the flight was not controlled, and when it was seen */
  preEta: number | null; preAt: number | null;
  /** first ETA seen while not controlled (1.37): the GDP model's stand-in for FSM's IGTA (schedule order) */
  firstEta?: number | null;
  /** controlled time of arrival (C-prefixed ETA) and when control was first seen */
  cta: number | null; ctlAt: number | null;
  etdRaw: string; etaRaw: string; etdMs: number | null;
  arrived: number | null;
  /** other spellings of the call sign this flight was listed under (KAL71 for KAL071) */
  aka?: string[];
  /** (1.47.1 only, no longer read) */
  gnd?: boolean;
  /** last time the flight was seen on the ground (before departure), and first time it was seen airborne or landed
   *  (1.48). A flight never seen controlled had no program delay only if Vigie watched it up to its departure. */
  gndAt?: number | null; offAt?: number | null;
}
export type EtaLog = Record<string, EtaRec>;

export const etaKey = (acid: string, origin: string) => `${acid.toUpperCase()}|${origin.toUpperCase()}`;
const KEEP_MS = 36 * 3600_000;

// The same flight can appear in the AADC under two spellings of its call sign — the flight number with and without
// leading zeros (seen 2026-12-06 at CYVR: KAL71 with ETA 1848Z in earlier readings, then KAL071 arriving 1852Z, same
// origin RKSI; the later readings list KAL071 only). Such records, same origin and within 3 h, are one flight.
/** Longest gap between the last sighting on the ground and the first one airborne for the flight to count as watched
 *  up to its departure (readings come every 2–5 minutes while Vigie is open). */
export const WATCH_GAP_MS = 20 * 60_000;
/** Vigie saw the flight on the ground until it left (or it has not left yet): what it saw of its control is complete. */
export const watched = (r: EtaRec) => r.gndAt != null && (r.offAt == null || r.offAt - r.gndAt <= WATCH_GAP_MS);

/** Call sign without the leading zeros of its flight number (ICAO three-letter designator + digits). */
export const acidNorm = (acid: string) => acid.toUpperCase().replace(/^([A-Z]{3})0+(?=\d)/, '$1');
export const SAME_FLIGHT_MS = 3 * 3600_000;
/** Two listings under the same call sign and origin with arrival times further apart than this are two flights. */
export const TWIN_MS = 3600_000;
const refTime = (r: EtaRec) => r.cta ?? r.arrived ?? r.preEta ?? r.firstEta ?? null;
const sameFlight = (a: EtaRec, b: EtaRec) => {
  if (a.acid.toUpperCase() === b.acid.toUpperCase() || acidNorm(a.acid) !== acidNorm(b.acid) || a.origin.toUpperCase() !== b.origin.toUpperCase()) return false;
  const ta = refTime(a), tb = refTime(b);
  return ta != null && tb != null && Math.abs(ta - tb) <= SAME_FLIGHT_MS;
};

/** Fold the record of another spelling (`old`) into `keep`: `keep` stays the current state; the history is merged. */
function mergeRec(keep: EtaRec, old: EtaRec): EtaRec {
  const m: EtaRec = { ...keep, firstSeen: Math.min(keep.firstSeen, old.firstSeen) };
  m.aka = [...new Set([...(keep.aka ?? []), ...(old.aka ?? []), old.acid])].filter(a => a.toUpperCase() !== keep.acid.toUpperCase());
  if (old.firstEta != null && (m.firstEta == null || old.firstSeen < keep.firstSeen)) m.firstEta = old.firstEta; // schedule order: first seen
  const limit = m.ctlAt ?? Infinity; // the last ETA seen before control, whichever spelling it was seen under
  if (old.preEta != null && old.preAt != null && old.preAt < limit && (m.preEta == null || m.preAt == null || m.preAt >= limit || old.preAt > m.preAt)) { m.preEta = old.preEta; m.preAt = old.preAt; }
  if (m.etdMs == null) m.etdMs = old.etdMs;
  if (old.gndAt != null && (m.gndAt == null || old.gndAt > m.gndAt)) m.gndAt = old.gndAt;
  if (old.offAt != null && (m.offAt == null || old.offAt < m.offAt)) m.offAt = old.offAt;
  if (!m.center) m.center = old.center;
  return m;
}

/** One record per flight: spellings of the same call sign (same origin, within 3 h) merged into the one seen last. */
export function dedupeLog(log: EtaLog | undefined): EtaLog {
  const recs = Object.values(log ?? {});
  const rank = (r: EtaRec) => [r.lastSeen, r.ctlAt != null ? 1 : 0, r.acid.length];
  const better = (a: EtaRec, b: EtaRec) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i]; return a.acid > b.acid; };
  const out: EtaLog = {};
  const used = new Set<EtaRec>();
  for (const r of recs) {
    if (used.has(r)) continue;
    const group = [r, ...recs.filter(o => o !== r && !used.has(o) && sameFlight(r, o))];
    group.forEach(g => used.add(g));
    const keep = group.reduce((a, b) => (better(a, b) ? a : b));
    const merged = group.filter(g => g !== keep).reduce((a, g) => mergeRec(a, g), keep);
    out[etaKey(merged.acid, merged.origin)] = merged;
  }
  return out;
}

/** Fold one AADC reading into the log (returns a new object). */
export function updateEtaLog(prev: EtaLog, d: DemandAirport, seenAt: number): EtaLog {
  const log: EtaLog = { ...prev };
  const seenNow = new Set<string>();
  // Two flights listed at once under the same call sign and origin (a second rotation the same day, or a duplicate
  // flight plan): the log has one record per call sign and origin and cannot tell them apart. It keeps neither,
  // rather than mixing their times; the model then works from the listed times of both.
  const listed = new Map<string, number[]>();
  for (const b of d.buckets) for (const f of b.flights) {
    if (!f.acid || !f.etaIso) continue;
    const k = etaKey(f.acid, f.origin);
    listed.set(k, [...(listed.get(k) ?? []), Date.parse(f.etaIso)]);
  }
  const twins = new Set([...listed].filter(([, v]) => Math.max(...v) - Math.min(...v) > TWIN_MS).map(([k]) => k));
  for (const b of d.buckets) for (const f of b.flights) {
    if (!f.acid || !f.etaIso) continue;
    const eta = Date.parse(f.etaIso);
    const k = etaKey(f.acid, f.origin);
    seenNow.add(k);
    if (twins.has(k)) { delete log[k]; continue; }
    let r = log[k] ? { ...log[k] } : null;
    if (!r) {
      // the same flight under another spelling of its call sign (renamed between readings): carry its history over
      const probe = { acid: f.acid, origin: f.origin, cta: null, arrived: null, preEta: eta, firstEta: null } as unknown as EtaRec;
      const sib = Object.entries(log).find(([ok, o]) => !seenNow.has(ok) && sameFlight(probe, o));
      if (sib) { r = { ...sib[1], acid: f.acid, aka: [...new Set([...(sib[1].aka ?? []), sib[1].acid])].filter(a => a.toUpperCase() !== f.acid.toUpperCase()) }; delete log[sib[0]]; }
    }
    const p = f.eta.charAt(0), dp = f.etd.charAt(0);
    // same call sign and origin on another day = a new flight
    const ref = r ? r.cta ?? r.preEta ?? r.arrived : null;
    if (r && ref != null && Math.abs(eta - ref) > 12 * 3600_000) r = null;
    // … and so is one listed as still to come, well after the flight on record has landed (a second rotation)
    if (r && r.arrived != null && p !== 'A' && eta - r.arrived > TWIN_MS) r = null;
    if (!r) r = { acid: f.acid, origin: f.origin, center: f.center, type: f.type, airline: f.airline, firstSeen: seenAt, lastSeen: seenAt, preEta: null, preAt: null, cta: null, ctlAt: null, etdRaw: f.etd, etaRaw: f.eta, etdMs: null, arrived: null };
    r.lastSeen = seenAt; r.center = f.center || r.center; r.etdRaw = f.etd; r.etaRaw = f.eta;
    r.etdMs = f.etdIso ? Date.parse(f.etdIso) : r.etdMs;
    // departed: an actual or estimated airborne time (prefixes checked against the FAA status counts, see gdp.ts)
    const air = dp === 'A' || dp === 'E';
    if (!air && p !== 'A') r.gndAt = seenAt; else if (r.offAt == null) r.offAt = seenAt;
    if (p === 'C') {
      if (r.ctlAt == null) r.ctlAt = seenAt;
      r.cta = eta; // follows revisions
    } else if (p === 'A') {
      r.arrived = eta;
    } else if (r.ctlAt != null) {
      // The AADC drops the C prefix when a controlled flight takes off: its ETA becomes an ordinary airborne
      // estimate (verified live 2026-12-06 at CYYZ: ACA1038 from DEN, etd T06/2053 eta C06/2345 at 2045Z, then
      // etd A06/2050 eta E06/2334 at 2107Z; and against an FSM list at CYVR, where flights Vigie had forgotten
      // carried program delays). The flight is still controlled and keeps its CTA. Only a flight still on the
      // ground that loses the prefix has had its control removed (program cancelled or purged, flight released).
      if (!air) { r.ctlAt = null; r.cta = null; r.preEta = eta; r.preAt = seenAt; }
    } else {
      r.preEta = eta; r.preAt = seenAt;
    }
    if (r.firstEta == null && p !== 'C' && p !== 'A') r.firstEta = r.preEta ?? eta;
    log[k] = r;
  }
  for (const [k, r] of Object.entries(log)) if (seenAt - r.lastSeen > KEEP_MS) delete log[k];
  return dedupeLog(log); // also heals logs kept before 1.46.5
}

/** Delay measured by Vigie: CTA − last ETA seen before control; null when Vigie did not see the flight before. */
export function measuredDelay(r: EtaRec): number | null {
  if (r.cta == null || r.ctlAt == null || r.preEta == null || r.preAt == null || r.preAt >= r.ctlAt) return null;
  return Math.max(0, Math.round((r.cta - r.preEta) / 60_000));
}

/** The log as evaluation rows. A flight seen controlled carries the measured delay (or none, flagged `unmeasured`,
 *  when Vigie first saw it already controlled). A flight watched up to its departure and never controlled had no
 *  program delay: 0 (`exempt`). Any other flight — first seen airborne, not watched up to its departure, or kept
 *  from a version before 1.48 — is `unseen`: whether it was controlled is unknown, so it has no figure. */
export function flightsFromLog(log: EtaLog): EvalFlight[] {
  return Object.entries(dedupeLog(log)).map(([k, r]) => {
    const controlled = r.ctlAt != null;
    const unseen = !controlled && !watched(r);
    const delay = controlled ? measuredDelay(r) : unseen ? null : 0;
    return {
      id: `log:${k}`, acid: r.acid, origin: r.origin.toUpperCase(), center: r.center.toUpperCase(), type: r.type,
      cta: r.cta, eta: r.arrived ?? r.preEta, ctd: null, etd: r.etdMs,
      delay, source: 'measured' as const, controlled,
      exempt: !controlled && !unseen, cancelled: false, ctlType: controlled ? 'GDP' : '',
      ...(unseen ? { unseen: true } : {}),
      arrived: r.arrived != null, unmeasured: controlled && delay == null,
      ...(r.aka?.length ? { aka: r.aka } : {}),
    };
  });
}

/** The GDP model's inputs from the log: first ETA seen (schedule order) and last ETA before control, per flight. */
export function modelTimes(log: EtaLog | undefined): { order: Record<string, number>; pre: Record<string, number> } {
  const order: Record<string, number> = {}, pre: Record<string, number> = {};
  for (const [k, r] of Object.entries(dedupeLog(log))) {
    if (r.firstEta != null) order[k] = r.firstEta;
    if (r.ctlAt != null && r.preEta != null && r.preAt != null && r.preAt < r.ctlAt) pre[k] = r.preEta;
  }
  return { order, pre };
}
