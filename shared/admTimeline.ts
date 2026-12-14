// The diagram is an inspection of the current NOTAM set at an exact instant, not a forecast of runway use.
import { admClosures, type AdmData, type BundledRunway } from './aerodrome';
import { isActiveAt } from './notam';
import type { Notam } from './types';

const MIN = 60_000;
export function inspectionBounds(start: number, spanHours: number, now: number) {
  return { min: Math.max(Math.ceil(now / MIN), Math.ceil(start / MIN)) * MIN,
    max: Math.floor((start + spanHours * 3600_000) / MIN) * MIN };
}
export function inspectionCursor(cursor: number | null, start: number, spanHours: number, now: number): number | null {
  if (cursor == null || cursor < now) return null;
  const { min, max } = inspectionBounds(start, spanHours, now);
  return max < min ? null : Math.max(min, Math.min(max, cursor));
}
export function diagramAt(d: AdmData | null, notices: Notam[], at: number, bundled?: BundledRunway[]) {
  const active = notices.filter(n => ['RWY_CLOSURE', 'RWY', 'TWY'].includes(n.category) && isActiveAt(n, at));
  // Unparsed schedules/invalid fields must not be displayed as precisely timed closures.
  const reliable = active.filter(n => n.scheduleParsed && !n.errors?.length);
  const closures = admClosures(d, reliable, at, 0, bundled);
  // An unresolved partial closure is NOT a confirmed closure of the entire taxiway.
  const mapped = closures.filter(c => c.lines.length > 0 && c.part !== 'unplaced');
  const other = active.filter(n => !mapped.some(c => c.notam === n.id) ||
    closures.some(c => c.notam === n.id && (!c.lines.length || c.part === 'unplaced')));
  return { mapped, other };
}
