// Browser-side ETA log per airport (IndexedDB). Every AADC reading is folded in, so that when a flight becomes
// controlled Vigie still knows the ETA it had just before, and can measure its program delay. Kept 36 h.
import { del, get, set } from 'idb-keyval';
import { create } from 'zustand';
import type { DemandAirport } from '../shared/aadc';
import { updateEtaLog, type EtaLog } from '../shared/etaLog';

const key = (icao: string) => `vigie.etalog.${icao}`;

interface EtaState { logs: Record<string, EtaLog>; since: Record<string, number>; set: (icao: string, log: EtaLog, since: number) => void }
export const useEtaLogs = create<EtaState>(s => ({ logs: {}, since: {}, set: (icao, log, since) => s(st => ({ logs: { ...st.logs, [icao]: log }, since: { ...st.since, [icao]: since } })) }));

const loaded = new Set<string>();
async function ensure(icao: string) {
  if (loaded.has(icao)) return;
  loaded.add(icao);
  try {
    const v = (await get(key(icao))) as { log: EtaLog; since: number } | undefined;
    if (v?.log) useEtaLogs.getState().set(icao, v.log, v.since);
  } catch { /* storage unavailable: keep in memory only */ }
}

/** Fold an AADC reading for one airport into its log and save it. */
export async function recordReading(icao: string, d: DemandAirport, seenAt: number) {
  await ensure(icao);
  const st = useEtaLogs.getState();
  const prev = st.logs[icao] ?? {};
  const since = st.since[icao] ?? seenAt;
  const next = updateEtaLog(prev, d, seenAt);
  st.set(icao, next, Object.keys(prev).length ? since : seenAt);
  try { await set(key(icao), { log: next, since: Object.keys(prev).length ? since : seenAt }); } catch { /* ignore */ }
}

export async function loadEtaLog(icao: string) { await ensure(icao); }

/** Forget everything recorded for one airport on this device (asked for by the user). The next reading starts a new log. */
export async function clearEtaLog(icao: string) {
  loaded.add(icao);
  useEtaLogs.setState(st => ({ logs: { ...st.logs, [icao]: {} }, since: Object.fromEntries(Object.entries(st.since).filter(([k]) => k !== icao)) }));
  try { await del(key(icao)); } catch { /* storage unavailable: memory is cleared all the same */ }
}
