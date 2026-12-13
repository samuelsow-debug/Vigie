// Browser-side ETA log per airport (IndexedDB). Every AADC reading is folded in, so that when a flight becomes
// controlled Vigie still knows the ETA it had just before, and can measure its program delay. Kept 36 h.
import { get, set } from 'idb-keyval';
import { create } from 'zustand';
import type { DemandAirport } from '../shared/aadc';
import { updateEtaLog, type EtaLog } from '../shared/etaLog';

const key = (icao: string) => `vigie.etalog.${icao}`;

interface EtaState { logs: Record<string, EtaLog>; since: Record<string, number>; set: (icao: string, log: EtaLog, since: number) => void }
export const useEtaLogs = create<EtaState>(s => ({ logs: {}, since: {}, set: (icao, log, since) => s(st => ({ logs: { ...st.logs, [icao]: log }, since: { ...st.since, [icao]: since } })) }));

// The GDP model and an AADC refresh can start together. Both must wait for the same initial read
// so neither an empty log nor the older result from IndexedDB can replace the merged history.
const loads = new Map<string, Promise<boolean>>();
async function readLog(icao: string) {
  try {
    const v = await get<{ log: EtaLog; since: number }>(key(icao));
    if (v?.log) useEtaLogs.getState().set(icao, v.log, v.since);
    return true;
  } catch { return false; } // Keep this session in memory. A failed read may hide a valid log.
}
function ensure(icao: string) {
  if (!loads.has(icao)) loads.set(icao, readLog(icao));
  return loads.get(icao)!;
}

/** Fold an AADC reading for one airport into its log and save it. */
export async function recordReading(icao: string, d: DemandAirport, seenAt: number) {
  const canSave = await ensure(icao);
  const st = useEtaLogs.getState();
  const prev = st.logs[icao] ?? {};
  const since = Object.keys(prev).length ? st.since[icao] ?? seenAt : seenAt;
  const next = updateEtaLog(prev, d, seenAt);
  st.set(icao, next, since);
  if (canSave) {
    try { await set(key(icao), { log: next, since }); } catch { /* keep in memory */ }
  }
}

export async function loadEtaLog(icao: string) { await ensure(icao); }

