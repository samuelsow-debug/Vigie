// ETA log: what Vigie saw of each arrival in successive FAA AADC readings. AADC marks controlled flights with a
// C-prefixed ETA (the CTA) but publishes neither the program delay nor the ETA before control (checked live
// 2026-11-30 on airports with GDPs; working back from ETD + ETE gave negative "delays"). So Vigie keeps the last
// ETA it saw before a flight became controlled, and measures delay = CTA − that ETA.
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
}
export type EtaLog = Record<string, EtaRec>;

export const etaKey = (acid: string, origin: string) => `${acid.toUpperCase()}|${origin.toUpperCase()}`;
const KEEP_MS = 36 * 3600_000;

/** Fold one AADC reading into the log (returns a new object). */
export function updateEtaLog(prev: EtaLog, d: DemandAirport, seenAt: number): EtaLog {
  const log: EtaLog = { ...prev };
  for (const b of d.buckets) for (const f of b.flights) {
    if (!f.acid || !f.etaIso) continue;
    const eta = Date.parse(f.etaIso);
    const k = etaKey(f.acid, f.origin);
    let r = log[k] ? { ...log[k] } : null;
    // same call sign and origin on another day = a new flight
    const ref = r ? r.cta ?? r.preEta ?? r.arrived : null;
    if (r && ref != null && Math.abs(eta - ref) > 12 * 3600_000) r = null;
    if (!r) r = { acid: f.acid, origin: f.origin, center: f.center, type: f.type, airline: f.airline, firstSeen: seenAt, lastSeen: seenAt, preEta: null, preAt: null, cta: null, ctlAt: null, etdRaw: f.etd, etaRaw: f.eta, etdMs: null, arrived: null };
    r.lastSeen = seenAt; r.center = f.center || r.center; r.etdRaw = f.etd; r.etaRaw = f.eta;
    r.etdMs = f.etdIso ? Date.parse(f.etdIso) : r.etdMs;
    const p = f.eta.charAt(0);
    if (p === 'C') {
      if (r.ctlAt == null) r.ctlAt = seenAt;
      r.cta = eta; // follows revisions
    } else if (p === 'A') {
      r.arrived = eta;
    } else if (r.ctlAt != null) {
      // control removed (program cancelled or flight released): back to an ordinary ETA
      r.ctlAt = null; r.cta = null; r.preEta = eta; r.preAt = seenAt;
    } else {
      r.preEta = eta; r.preAt = seenAt;
    }
    if (r.firstEta == null && p !== 'C' && p !== 'A') r.firstEta = r.preEta ?? eta;
    log[k] = r;
  }
  for (const [k, r] of Object.entries(log)) if (seenAt - r.lastSeen > KEEP_MS) delete log[k];
  return log;
}

/** Delay measured by Vigie: CTA − last ETA seen before control; null when Vigie did not see the flight before. */
export function measuredDelay(r: EtaRec): number | null {
  if (r.cta == null || r.ctlAt == null || r.preEta == null || r.preAt == null || r.preAt >= r.ctlAt) return null;
  return Math.max(0, Math.round((r.cta - r.preEta) / 60_000));
}

/** The log as evaluation rows: controlled flights carry the measured delay (or none, flagged); flights never
 *  controlled are exempt from the program (no delay). */
export function flightsFromLog(log: EtaLog): EvalFlight[] {
  return Object.entries(log).map(([k, r]) => {
    const controlled = r.ctlAt != null;
    const delay = controlled ? measuredDelay(r) : null;
    return {
      id: `log:${k}`, acid: r.acid, origin: r.origin.toUpperCase(), center: r.center.toUpperCase(), type: r.type,
      cta: r.cta, eta: r.arrived ?? r.preEta, ctd: null, etd: r.etdMs,
      delay, source: 'measured' as const, controlled,
      exempt: !controlled, cancelled: false, ctlType: controlled ? 'GDP' : '',
      arrived: r.arrived != null, unmeasured: controlled && delay == null,
    };
  });
}

/** The GDP model's inputs from the log: first ETA seen (schedule order) and last ETA before control, per flight. */
export function modelTimes(log: EtaLog | undefined): { order: Record<string, number>; pre: Record<string, number> } {
  const order: Record<string, number> = {}, pre: Record<string, number> = {};
  for (const [k, r] of Object.entries(log ?? {})) {
    if (r.firstEta != null) order[k] = r.firstEta;
    if (r.ctlAt != null && r.preEta != null && r.preAt != null && r.preAt < r.ctlAt) pre[k] = r.preEta;
  }
  return { order, pre };
}
