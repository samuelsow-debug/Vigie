import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { createHash, randomUUID } from 'node:crypto';
import { env } from './http';

// Shared across all callers and providers. Persist only UTC dates, limits, and
// accounting entries. A request is charged its ceiling before it can be sent.
const path = 'vigie/ai/budget-v1.json';
const unit = 1_000_000; // integer microdollars
const limits = { maxDailyUSD: 5, maxMonthlyUSD: 25, maxDayCalls: 12, maxMonthCalls: 150 };
const maxEdits = 20;
const maxBytes = 32_768;
const maxAmount = Math.floor(Number.MAX_SAFE_INTEGER / limits.maxMonthCalls);

export interface Budget {
  available: boolean;
  day: string; month: string;
  dailyUSD: number; monthlyUSD: number;
  dayUsedUSD: number; monthUsedUSD: number;
  dayCalls: number; monthCalls: number;
  maxDayCalls: number; maxMonthCalls: number;
  maxDailyUSD: number; maxMonthlyUSD: number;
}
export class BudgetError extends Error {
  constructor(public readonly status: 400 | 402 | 429 | 503, message: string) {
    super(message);
    this.name = 'BudgetError';
  }
}
const unavailable = () => new BudgetError(503, 'AI budget unavailable');
type Entry = { id: string; day: string; amount: number };
type Ledger = { day: string; daily: number; monthly: number; edits: number; entries: Entry[] };
const today = () => new Date().toISOString().slice(0, 10);
const fresh = (day: string): Ledger => ({ day, daily: 2 * unit, monthly: 10 * unit, edits: 0, entries: [] });
const whole = (n: number, max: number) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const validDay = (d: string) => typeof d === 'string' && /^\d{4}-\d\d-\d\d$/.test(d)
  && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
const digest = (s: Ledger) => createHash('sha256').update(JSON.stringify(s)).digest('hex');

function decode(raw: string): Ledger {
  const { state, checksum } = JSON.parse(raw) as { state: Ledger; checksum: string };
  if (!state || !validDay(state.day) || !whole(state.daily, limits.maxDailyUSD * unit)
      || !whole(state.monthly, limits.maxMonthlyUSD * unit) || !whole(state.edits, maxEdits)
      || !Array.isArray(state.entries) || state.entries.length > limits.maxMonthCalls
      || checksum !== digest(state)) throw unavailable();
  const ids = new Set<string>();
  const counts = new Map<string, number>();
  for (const e of state.entries) {
    if (!e || !validDay(e.day) || e.day > state.day || e.day.slice(0, 7) !== state.day.slice(0, 7)
        || !whole(e.amount, maxAmount) || typeof e.id !== 'string' || e.id.length !== 36
        || ids.has(e.id)) throw unavailable();
    ids.add(e.id);
    const count = (counts.get(e.day) ?? 0) + 1;
    if (count > limits.maxDayCalls) throw unavailable();
    counts.set(e.day, count);
  }
  return state;
}

function roll(s: Ledger, day: string) {
  if (s.day > day) throw unavailable(); // never turn clock skew into new spending capacity
  if (s.day.slice(0, 7) !== day.slice(0, 7)) {
    s.entries = [];
    s.edits = 0;
  }
  s.day = day;
}

function view(s: Ledger, available = true): Budget {
  const daily = s.entries.filter(e => e.day === s.day);
  const total = (entries: Entry[]) => entries.reduce((sum, e) => sum + e.amount, 0) / unit;
  return {
    available, day: s.day, month: s.day.slice(0, 7), ...limits,
    dailyUSD: s.daily / unit, monthlyUSD: s.monthly / unit,
    dayUsedUSD: total(daily), monthUsedUSD: total(s.entries),
    dayCalls: daily.length, monthCalls: s.entries.length,
  };
}

// Never substitute process memory for shared accounting on a deployment.
let memory: string | undefined;
export function _resetAILedger() { memory = undefined; }
const local = () => !env('VERCEL_ENV') && env('VERCEL') !== '1' && env('NODE_ENV') !== 'production'
  && (env('VITEST') === 'true' || env('VIGIE_AI_LOCAL_LEDGER') === '1');

async function read() {
  if (!env('BLOB_STORE_ID')?.trim() && !env('BLOB_READ_WRITE_TOKEN')?.trim()) throw unavailable();
  // Obtain the API version before reading the fresh payload. A simultaneous
  // write then invalidates our ifMatch instead of being silently lost.
  const meta = await head(path).catch(error => {
    if (error instanceof BlobNotFoundError) return null;
    throw error;
  });
  if (meta && (!meta.etag || meta.size > maxBytes)) throw unavailable();
  const file = await get(path, { access: 'private', useCache: false });
  if (!file && !meta) return { state: fresh(today()), etag: null };
  if (!file || !meta) throw new BlobPreconditionFailedError();
  if (file.statusCode !== 200 || file.blob.size > maxBytes || !file.blob.etag) throw unavailable();
  const raw = await new Response(file.stream).text();
  if (raw.length > maxBytes) throw unavailable();
  return { state: decode(raw), etag: meta.etag };
}

// Every retry rechecks the limits against the new version. No PUT is needed
// for status reads, repeated settings, or refused reservations.
async function transact(change: (state: Ledger) => boolean): Promise<Budget> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const useMemory = local();
      const { state, etag } = useMemory
        ? { state: memory ? decode(memory) : fresh(today()), etag: null }
        : await read();
      roll(state, today());
      if (change(state)) {
        const body = JSON.stringify({ state, checksum: digest(state) });
        if (useMemory) memory = body;
        else await put(path, body, {
          access: 'private', addRandomSuffix: false, contentType: 'application/json',
          ...(etag ? { ifMatch: etag } : { allowOverwrite: false }),
        });
      }
      return view(state);
    } catch (error) {
      if (error instanceof BudgetError) throw error;
      if (!(error instanceof BlobPreconditionFailedError)) throw unavailable();
    }
  }
  throw unavailable();
}

export async function budgetStatus(): Promise<Budget> {
  try { return await transact(() => false); }
  catch { return view(fresh(today()), false); }
}

export async function setBudget(dailyUSD: number, monthlyUSD: number): Promise<Budget> {
  const cap = (usd: number, max: number) => {
    const cents = Math.round(usd * 100);
    if (!whole(cents, max * 100) || cents / 100 !== usd) throw new BudgetError(400, 'Invalid budget limits');
    return cents * 10_000;
  };
  const daily = cap(dailyUSD, limits.maxDailyUSD), monthly = cap(monthlyUSD, limits.maxMonthlyUSD);
  return transact(s => {
    if (s.daily === daily && s.monthly === monthly) return false;
    if (s.edits >= maxEdits) throw new BudgetError(429, 'Monthly limit on budget changes reached');
    s.daily = daily;
    s.monthly = monthly;
    s.edits++;
    return true;
  });
}

function micros(usd: number) {
  if (!Number.isFinite(usd) || usd < 0) throw unavailable();
  // Exact microdollar prices can acquire a fractional bit in binary (e.g.
  // 0.000123 × 1e6). Round up only if the original really had sub-micro units.
  const nearest = Math.round(usd * unit);
  const amount = nearest / unit === usd ? nearest : Math.ceil(usd * unit);
  if (!whole(amount, maxAmount)) throw unavailable();
  return amount;
}

export async function reserveAI(maxUSD: number): Promise<(actualUSD: number) => Promise<void>> {
  const amount = micros(maxUSD);
  if (!amount) throw unavailable();
  const id = randomUUID();
  const reserved = await transact(s => {
    const daily = s.entries.filter(e => e.day === s.day);
    if (daily.length >= limits.maxDayCalls || s.entries.length >= limits.maxMonthCalls)
      throw new BudgetError(429, 'AI request limit reached');
    const total = (rows: Entry[]) => rows.reduce((sum, e) => sum + e.amount, 0);
    if (total(daily) + amount > s.daily || total(s.entries) + amount > s.monthly)
      throw new BudgetError(402, 'AI budget limit reached');
    s.entries.push({ id, day: s.day, amount });
    return true;
  });

  // Keep the full reservation when usage is missing or the result is ambiguous.
  // The first reported usage wins, even across overlapping callbacks.
  let settlement: Promise<void> | undefined;
  return actualUSD => settlement ??= (async () => {
    const actual = micros(actualUSD);
    if (actual === amount) return;
    await transact(s => {
      if (s.day.slice(0, 7) !== reserved.month) return false;
      const charge = s.entries.find(e => e.id === id);
      if (!charge || charge.amount !== amount) throw unavailable();
      charge.amount = actual;
      return true;
    });
  })();
}
