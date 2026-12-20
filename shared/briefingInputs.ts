import { fields, type Row } from './cptFields';
import type { BriefingHub } from './weatherBriefing';

export const STAFFING_HUBS = ['CYUL', 'CYYZ', 'CYYC', 'CYVR'] as const;
export const STAFFING_UNITS = ['tower', 'terminal'] as const;
export const STAFFING_STATUSES = ['adequate', 'limited', 'unavailable', 'unknown'] as const;
export type StaffingUnit = typeof STAFFING_UNITS[number];
export type StaffingStatus = typeof STAFFING_STATUSES[number];
export const MAX_STAFFING_PERIODS = 64;
export const MAX_REVIEWED_CPT_PLANS = 14;

export interface StaffingPeriod {
  id: string;
  icao: BriefingHub;
  unit: StaffingUnit;
  /** Explicit reviewed effective times, always normalized to ISO UTC. */
  from: string;
  to: string;
  available: number | null;
  required: number | null;
  status: StaffingStatus;
  /** Only an explicitly reported arrival-rate restriction; never calculated from headcount. */
  aarLimit: number | null;
  notes: string;
  source: string;
  reviewedAt: number;
}
export interface ReviewedCptPlan {
  id: string;
  icao: 'CYYZ';
  dateUTC: string;
  rows: Row[];
  source: string;
  reviewedAt: number;
}
export interface ReviewedOperationalInputs {
  version: 1;
  staffing: StaffingPeriod[];
  cpt: ReviewedCptPlan[];
}
export interface OperationalInputsDraft {
  version: 1;
  staffing: Array<Omit<StaffingPeriod, 'reviewedAt'>>;
  cpt: Array<Omit<ReviewedCptPlan, 'reviewedAt'>>;
}

/** An OCR response is an unreviewed transcription. Dates and times stay as
 * printed; the operator must establish their effective UTC interval. */
export interface StaffingScanRow {
  icao: BriefingHub | '';
  unit: StaffingUnit | '';
  date: string;
  from: string;
  until: string;
  timeBasis: string;
  available: string;
  required: string;
  status: StaffingStatus | '';
  aarLimit: string;
  notes: string;
}
export interface StaffingScan { rows: StaffingScanRow[] }

export const emptyReviewedOperationalInputs = (): ReviewedOperationalInputs => ({ version: 1, staffing: [], cpt: [] });
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9-]{1,80}$/.test(value);
const reviewTime = (value: unknown, now: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= now;
const isDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const t = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
};
function plain(value: unknown, label: string, max: number, required = false) {
  if (typeof value !== 'string') throw Error(`${label} must be plain text`);
  const text = value.trim();
  if (text.length > max || /[\x00-\x1f<>]/.test(text) || (required && !text)) throw Error(`Check ${label}`);
  return text;
}
function source(value: unknown) {
  const text = plain(value, 'source label', 160, true);
  if (/^(?:data:|https?:|[A-Za-z]:[\\/]|[\\/])/i.test(text)) throw Error('Use a source label or filename, not a full path or image');
  return text;
}
function count(value: unknown, label: string) {
  if (value === null || value === '') return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 500) throw Error(`${label} must be 0–500 or unknown`);
  return value;
}
function timestamp(value: unknown) {
  if (typeof value !== 'string' || !isDate(value.slice(0, 10)) ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) throw Error('Use explicit effective times with a timezone');
  const at = Date.parse(value);
  if (!Number.isFinite(at)) throw Error('Invalid effective time');
  return new Date(at).toISOString();
}
const cptMinute = (value: string, end = false) => end && value === '2400' ? 1440
  : /^(?:[01]\d|2[0-3])[0-5]\d$/.test(value) ? Number(value.slice(0, 2)) * 60 + Number(value.slice(2)) : -1;

export function cptPlanWindows(plan: Pick<ReviewedCptPlan, 'dateUTC' | 'rows'>) {
  const midnight = Date.parse(plan.dateUTC + 'T00:00:00Z');
  return plan.rows.map(row => ({ from: midnight + cptMinute(row.fromZ) * 60_000,
    to: midnight + cptMinute(row.untilZ, true) * 60_000, row }));
}

function normalize(value: unknown): OperationalInputsDraft {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.staffing) || value.staffing.length > MAX_STAFFING_PERIODS ||
      !Array.isArray(value.cpt) || value.cpt.length > MAX_REVIEWED_CPT_PLANS) throw Error('Invalid operational briefing inputs');
  const ids = new Set<string>();
  const id = (v: unknown) => {
    if (!validId(v) || ids.has(v)) throw Error('Use a distinct identifier for each input');
    ids.add(v); return v;
  };
  const staffing: OperationalInputsDraft['staffing'] = value.staffing.map((row: unknown) => {
    if (!record(row) || !STAFFING_HUBS.some(h => h === row.icao) || !STAFFING_UNITS.some(u => u === row.unit) ||
        !STAFFING_STATUSES.some(s => s === row.status)) throw Error('Check staffing airport, unit and status');
    const from = timestamp(row.from), to = timestamp(row.to);
    const duration = Date.parse(to) - Date.parse(from);
    if (duration <= 0 || duration > 7 * 86_400_000) throw Error('Staffing end must follow its start, within seven days');
    return { id: id(row.id), icao: row.icao as BriefingHub, unit: row.unit as StaffingUnit, from, to,
      available: count(row.available, 'Available staffing'), required: count(row.required, 'Required staffing'),
      status: row.status as StaffingStatus, aarLimit: count(row.aarLimit, 'Explicit AAR restriction'),
      notes: plain(row.notes ?? '', 'staffing notes', 1000), source: source(row.source) };
  });
  for (const airport of STAFFING_HUBS) for (const unit of STAFFING_UNITS) {
    const periods = staffing.filter(r => r.icao === airport && r.unit === unit).sort((a, b) => a.from.localeCompare(b.from));
    if (periods.some((r, i) => i > 0 && r.from < periods[i - 1].to)) throw Error(`${airport} ${unit} staffing periods overlap`);
  }
  const cpt: OperationalInputsDraft['cpt'] = value.cpt.map((plan: unknown) => {
    if (!record(plan) || plan.icao !== 'CYYZ' || !isDate(plan.dateUTC) || !Array.isArray(plan.rows) || !plan.rows.length || plan.rows.length > 40)
      throw Error('Use a CYYZ CPT plan with one UTC date and 1–40 periods');
    const rows: Row[] = plan.rows.map((value: unknown, index: number) => {
      if (!record(value)) throw Error('Invalid CPT row');
      const row = {} as Row;
      for (const field of fields) {
        const v = value[field] ?? '';
        if (typeof v !== 'string') throw Error('CPT values must be reviewed text');
        const cell = v.trim();
        if (cell.length > 50 || /[",\t\r\n<>]|^[=+@-]/.test(cell)) throw Error(`Check CPT row ${index + 1}`);
        row[field] = cell;
      }
      const from = cptMinute(row.fromZ), to = cptMinute(row.untilZ, true);
      if (from < 0 || to <= from) throw Error('CPT periods use HHMM UTC, end after start, through 2400');
      if (!row.plan || !row.mode) throw Error('Review the CPT plan name and mode');
      for (const value of [row.aar, row.dep]) if (!/^\d{1,3}(?:\.\d)?$/.test(value) || Number(value) > 500) throw Error('Review separate CPT AAR and DEP rates, each 0–500');
      for (const value of [row.arrRwy, row.depRwy]) if (value && !value.split('/').every(r => /^(?:RWY\s*)?(?:0[1-9]|[12]\d|3[0-6])[LCR]?$/i.test(r.trim())))
        throw Error('Use runway ends separated by / in the CPT plan');
      for (const value of [row.mrs, row.intervalSec, row.dpd, row.primary, row.secondary]) if (value && !/^\d{1,4}(?:\.\d{1,3})?$/.test(value)) throw Error('Review CPT spacing and interval values');
      return row;
    });
    return { id: id(plan.id), icao: 'CYYZ', dateUTC: plan.dateUTC, rows, source: source(plan.source) };
  });
  const cptWindows = cpt.flatMap(cptPlanWindows).sort((a, b) => a.from - b.from);
  if (cptWindows.some((r, i) => i > 0 && r.from < cptWindows[i - 1].to)) throw Error('Selected CYYZ CPT periods overlap; retain the applicable plan for each period');
  return { version: 1, staffing, cpt };
}

/** Validate stored reviewed data without renewing its review timestamps. */
export function isReviewedOperationalInputs(value: unknown, now = Date.now()): value is ReviewedOperationalInputs {
  try {
    const draft = normalize(value);
    const data = value as ReviewedOperationalInputs;
    return Number.isFinite(now) && data.staffing.every((r, i) => reviewTime(r.reviewedAt, now) && sameStaffing(draft.staffing[i], r)) &&
      data.cpt.every((r, i) => reviewTime(r.reviewedAt, now) && sameCpt(draft.cpt[i], r));
  } catch { return false; }
}

const sameStaffing = (a: Omit<StaffingPeriod, 'reviewedAt'>, b: StaffingPeriod) =>
  (['id', 'icao', 'unit', 'from', 'to', 'available', 'required', 'status', 'aarLimit', 'notes', 'source'] as const).every(k => a[k] === b[k]);
const sameCpt = (a: Omit<ReviewedCptPlan, 'reviewedAt'>, b: ReviewedCptPlan) =>
  a.id === b.id && a.icao === b.icao && a.dateUTC === b.dateUTC && a.source === b.source && a.rows.length === b.rows.length &&
  a.rows.every((r, i) => fields.every(k => r[k] === b.rows[i][k]));

/** Called only for the user's explicit Save for briefings action. Model-supplied
 * review flags are ignored. Unchanged content keeps its original review age. */
export function parseReviewedOperationalInputs(value: unknown, now: number, previous?: ReviewedOperationalInputs): ReviewedOperationalInputs {
  if (!reviewTime(now, now)) throw Error('Invalid review time');
  if (previous && !isReviewedOperationalInputs(previous, now)) throw Error('Previously reviewed inputs are invalid');
  const draft = normalize(value);
  return { version: 1,
    staffing: draft.staffing.map(r => {
      const old = previous?.staffing.find(p => p.id === r.id);
      return { ...r, reviewedAt: old && sameStaffing(r, old) ? old.reviewedAt : now };
    }),
    cpt: draft.cpt.map(r => {
      const old = previous?.cpt.find(p => p.id === r.id);
      return { ...r, reviewedAt: old && sameCpt(r, old) ? old.reviewedAt : now };
    }),
  };
}
