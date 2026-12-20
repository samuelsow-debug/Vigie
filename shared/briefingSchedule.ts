import { dayKey, tzOffsetMin, zonedParts } from './tz';
import type { WeatherBriefing } from './weatherBriefing';
import type { ReviewedOperationalInputs } from './briefingInputs';

export const BRIEFING_TIMEZONES = ['America/Toronto', 'UTC'] as const;
export const MAX_BRIEFING_SCHEDULES = 12;
export const MAX_BRIEFING_RUNS = 30;
export const BRIEFING_TIMING_WINDOW_MINUTES = 15;
export type BriefingPlanningDay = 'today' | 'tomorrow';

export interface BriefingScheduleInput {
  id?: string;
  name: string;
  timezone: string;
  time: string;
  repeat: 'once' | 'daily' | 'weekly';
  date?: string;
  /** Sunday = 0, Saturday = 6. */
  days?: number[];
  language: 'en' | 'fr';
  planningDay?: BriefingPlanningDay;
  enabled: boolean;
}

export interface BriefingSchedule extends BriefingScheduleInput {
  id: string;
  createdAt: number;
  updatedAt: number;
  revision: number;
  nextRunAt: number | null;
  error?: string;
}

export interface BriefingRun {
  id: string;
  scheduleId: string | null;
  name: string;
  scheduledFor: number;
  startedAt: number;
  completedAt?: number;
  status: 'running' | 'completed' | 'failed' | 'missed';
  briefing?: WeatherBriefing;
  error?: string;
  planningDay?: BriefingPlanningDay;
  inputsRevision?: number;
}

export interface BriefingScheduleState {
  available: boolean;
  reason?: string;
  code?: string;
  schedules: BriefingSchedule[];
  runs: BriefingRun[];
  lastCheckedAt?: number;
  timingWindowMinutes: number;
  reviewedInputs: ReviewedOperationalInputs;
  inputsRevision: number;
}

export type BriefingScheduleAction =
  | { action: 'save'; schedule: BriefingScheduleInput; expectedRevision?: number }
  | { action: 'pause'; id: string; enabled: boolean; expectedRevision: number }
  | { action: 'delete'; id: string; expectedRevision: number }
  | { action: 'saveInputs'; inputs: ReviewedOperationalInputs; expectedRevision: number; confirmed: true }
  | { action: 'run'; id?: string; expectedRevision?: number; language?: 'en' | 'fr'; planningDay?: BriefingPlanningDay };

const dayMs = 86_400_000;
const minute = 60_000;
export const validBriefingId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(v);

function validDate(date: unknown): date is string {
  if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date)) return false;
  const value = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === date;
}

/** Validate and copy only supported user-editable fields. */
export function parseBriefingSchedule(value: unknown): BriefingScheduleInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid schedule');
  const v = value as Record<string, unknown>;
  if (v.id !== undefined && !validBriefingId(v.id)) throw Error('Invalid schedule identifier');
  if (typeof v.name !== 'string' || !v.name.trim() || v.name.trim().length > 80 || /[\x00-\x1f]/.test(v.name)) throw Error('Enter a schedule name of 1–80 characters');
  if (typeof v.timezone !== 'string' || !BRIEFING_TIMEZONES.some(tz => tz === v.timezone)) throw Error('Select Eastern Time or UTC');
  if (typeof v.time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.time)) throw Error('Enter a valid preparation time');
  if (v.repeat !== 'once' && v.repeat !== 'daily' && v.repeat !== 'weekly') throw Error('Invalid repeat setting');
  if (v.language !== 'en' && v.language !== 'fr') throw Error('Select English or French');
  if (v.planningDay !== undefined && v.planningDay !== 'today' && v.planningDay !== 'tomorrow') throw Error('Select the briefing day');
  if (typeof v.enabled !== 'boolean') throw Error('Invalid schedule state');
  if (v.repeat === 'once' && !validDate(v.date)) throw Error('Enter a valid date');
  if (v.repeat === 'weekly' && (!Array.isArray(v.days) || !v.days.length || v.days.length > 7 || v.days.some(d => !Number.isInteger(d) || d < 0 || d > 6))) throw Error('Select at least one weekday');
  return {
    ...(v.id ? { id: v.id as string } : {}), name: v.name.trim(), timezone: v.timezone,
    time: v.time, repeat: v.repeat, language: v.language, enabled: v.enabled,
    ...(v.planningDay !== undefined ? { planningDay: v.planningDay } : {}),
    ...(v.repeat === 'once' ? { date: v.date as string } : {}),
    ...(v.repeat === 'weekly' ? { days: [...new Set(v.days as number[])].sort((a, b) => a - b) } : {}),
  };
}

/**
 * Return the first occurrence of a wall-clock minute. A skipped spring-forward
 * time has no result; an autumn repeated time is used once, at its first occurrence.
 */
export function briefingWallTime(date: string, time: string, timezone: string): number | null {
  if (!validDate(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) || !BRIEFING_TIMEZONES.some(tz => tz === timezone)) return null;
  const wall = Date.parse(date + 'T' + time + ':00Z');
  const offsets = new Set([-36, -24, -12, 0, 12, 24, 36].map(h => tzOffsetMin(wall + h * 3_600_000, timezone)));
  const [hour, minuteOfHour] = time.split(':').map(Number);
  const matches = [...offsets].map(offset => wall - offset * minute).filter(at => {
    const p = zonedParts(at, timezone);
    return dayKey(at, 'local', timezone) === date && p.hour === hour && p.minute === minuteOfHour;
  });
  return matches.length ? Math.min(...matches) : null;
}

/** Next nominal preparation time strictly after `after`, following calendar days. */
export function nextBriefingRun(schedule: BriefingScheduleInput, after: number): number | null {
  if (!schedule.enabled || !Number.isFinite(after)) return null;
  if (schedule.repeat === 'once') {
    const at = briefingWallTime(schedule.date ?? '', schedule.time, schedule.timezone);
    return at !== null && at > after ? at : null;
  }
  const calendar = Date.parse(dayKey(after, 'local', schedule.timezone) + 'T00:00:00Z');
  // A weekly Sunday occurrence can fall in a DST gap: allow the next week too.
  for (let offset = 0; offset < 16; offset++) {
    const date = new Date(calendar + offset * dayMs);
    if (schedule.repeat === 'weekly' && !schedule.days?.includes(date.getUTCDay())) continue;
    const at = briefingWallTime(date.toISOString().slice(0, 10), schedule.time, schedule.timezone);
    if (at !== null && at > after) return at;
  }
  return null;
}

export function briefingExpression(schedule: BriefingScheduleInput) {
  if (schedule.repeat === 'once') return { type: 'single' as const, at: schedule.date + 'T' + schedule.time };
  const [hour, minuteOfHour] = schedule.time.split(':').map(Number);
  return { type: 'cron' as const, cron: `${minuteOfHour} ${hour} * * ${schedule.repeat === 'weekly' ? schedule.days!.join(',') : '*'}` };
}
