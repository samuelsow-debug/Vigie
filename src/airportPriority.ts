import type { AirportView } from './derive';

// Presentation priority only. Preserve the underlying observations and bell events.
const informational = new Set(['CYYT', 'CYHZ', 'CYOW', 'CYWG', 'CYEG']);
export const informationOnly = (icao: string) => informational.has(icao.toUpperCase());

export function priorityAttention(v: AirportView) {
  return informationOnly(v.icao) ? [] : v.attention;
}
