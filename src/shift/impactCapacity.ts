import { ownRateAt, type AarPlan, type DemandAirport } from '../../shared/aadc';
import { checkSheet, day, type Sheet } from '../cpt';
import type { Summary } from '../overview';

export const Q = 900_000;
const H = 4 * Q;
export type Slot = {
  at: number;
  demand: number | null;
  active: number | null;
  fsm: number | null;
  manual: number | null;
  cpt: number | null;
  plan: string | null;
  dep: number | null;
};
export type Choice = 'fsm' | 'manual' | 'cpt';
export type Scenario = { from: number; until: number; aar: number };
export type Flow = {
  rows: { at: number; rate: number | null; cap: number | null; excess: number | null; queue: number | null }[];
  peak: number | null;
  peakAt: number | null;
  clearAt: number | null;
  complete: boolean;
};

const validRate = (n: number | null | undefined): n is number =>
  n != null && Number.isFinite(n) && n >= 0 && n <= 500;

// Require one publication on the exact UTC boundary. A duplicate or a
// misaligned record makes that interval ambiguous, even if the values agree.
function indexed<T extends { start: string }>(records: T[], step: number) {
  const map = new Map<number, T | null>();
  for (const record of records) {
    const t = Date.parse(record.start);
    const at = Math.floor(t / step) * step;
    map.set(at, t === at && !map.has(at) ? record : null);
  }
  return map;
}

// Manual periods can change at any minute. Weight a fully specified bin by
// duration, never filling uncovered minutes with a published or default AAR.
function manualRate(spec: AarPlan, at: number) {
  const end = at + Q;
  const cuts = (spec.periods ?? []).flatMap(p => [Date.parse(p.from), Date.parse(p.to)])
    .filter(t => t > at && t < end).sort((a, b) => a - b);
  let from = at, sum = 0;
  for (const to of [...cuts, end]) {
    if (to === from) continue;
    const rate = ownRateAt(spec, from);
    if (!validRate(rate)) return null;
    sum += rate * (to - from);
    from = to;
  }
  return sum / Q;
}

export function makeSlots(
  row: Summary | undefined, data: DemandAirport | undefined, spec: AarPlan,
  sheet: Sheet | undefined, start: number, count: number, now: number,
): Slot[] {
  if (!Number.isSafeInteger(start) || start % Q || !Number.isSafeInteger(count) || count <= 0 ||
      !Number.isFinite(new Date(now).getTime())) return [];
  const d = row?.d;
  const fresh = (stamp: string | null | undefined) => stamp == null || Math.abs(now - Date.parse(stamp)) <= 10 * 60_000;
  const source = data && d?.available && d.covered && !d.stale && row?.includeDemand !== false &&
    (!data.icao || data.icao === row?.v?.icao) && fresh(d.fetchedAt) && fresh(data.updated) ? data : undefined;
  const buckets = indexed(source?.buckets ?? [], Q);
  const rates = indexed(source?.rates ?? [], H);
  const windows = sheet?.reviewed && Number.isFinite(sheet.reviewed) && sheet.date === day(now)
    ? checkSheet(sheet, en => en).windows : [];

  return Array.from({ length: count }, (_, i) => {
    const at = start + i * Q;
    const b = buckets.get(at);
    const demand = b && Number.isSafeInteger(b.total) && b.total >= 0 ? b.total : null;
    const active = b?.status?.active;
    const fsm = rates.get(Math.floor(at / H) * H)?.aar;
    // Do not extend a plan across a gap, midnight, or an intra-bin switch.
    const c = windows.find(w => w.from <= at && w.to >= at + Q)?.row;
    return {
      at, demand,
      active: demand != null && active != null && Number.isSafeInteger(active) && active >= 0 && active <= demand ? active : null,
      fsm: validRate(fsm) ? fsm : null,
      manual: manualRate(spec, at),
      cpt: c ? Number(c.aar) : null,
      plan: c ? c.plan.trim() + ' · ' + c.mode.trim() : null,
      dep: c ? Number(c.dep) : null,
    };
  });
}

/** Fluid arrival queue, initially empty. A gap invalidates the carry and all
 * horizon metrics, but independent demand and capacity comparisons survive. */
export function simulateFlow(slots: Slot[], choice: Choice, test?: Scenario): Flow {
  const scenario = test && validRate(test.aar) && Number.isSafeInteger(test.from) &&
    Number.isSafeInteger(test.until) && test.from < test.until ? test : undefined;
  let queue = 0, peak = 0, complete = slots.length > 0;
  let peakAt: number | null = null, clearAt: number | null = null;
  const rows = slots.map((slot, i) => {
    const { at, demand } = slot;
    const value = scenario && scenario.from <= at && at < scenario.until ? scenario.aar : slot[choice];
    const rate = validRate(value) ? value : null;
    const cap = rate == null ? null : rate / 4;
    const net = cap != null && demand != null && Number.isSafeInteger(demand) && demand >= 0 ? demand - cap : null;
    if (net == null || !Number.isSafeInteger(at) || at % Q || (i > 0 && at !== slots[i - 1].at + Q)) {
      complete = false;
    } else if (complete) {
      // Avoid floating-point residue when a fractional AAR drains the queue.
      queue = Math.max(0, queue + net);
      if (net < 0 && queue < 1e-12) queue = 0;
      if (queue > peak) { peak = queue; peakAt = at + Q; }
      if (queue > 0) clearAt = null;
      else if (peak > 0 && clearAt == null) clearAt = at + Q;
    }
    return { at, rate, cap, excess: net == null ? null : Math.max(0, net), queue: complete ? queue : null };
  });
  return { rows, peak: complete ? peak : null, peakAt: complete ? peakAt : null, clearAt: complete ? clearAt : null, complete };
}
