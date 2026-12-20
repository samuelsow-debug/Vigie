import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { BRIEFING_TIMING_WINDOW_MINUTES, MAX_BRIEFING_RUNS, MAX_BRIEFING_SCHEDULES, parseBriefingSchedule,
  validBriefingId, type BriefingRun, type BriefingSchedule, type BriefingScheduleState } from '../shared/briefingSchedule';
import { env } from './http';
import { emptyReviewedOperationalInputs, isReviewedOperationalInputs, type ReviewedOperationalInputs } from '../shared/briefingInputs';

export const BRIEFING_STORE_PATH = 'vigie/operational-briefings/state-v2.bin';
export const LEGACY_BRIEFING_STORE_PATH = 'vigie/weather-briefings/state-v1.json';
const maxBytes = 8_000_000;
const maxStoredBytes = 4_000_000;
// The history API returns the complete 30-report window. Keep that response
// comfortably below the platform body limit, including reviewed inputs.
const maxReportBytes = 100_000;
const maxInputsBytes = 140_000;
const magic = Buffer.from('VGB2');
export interface StoredBriefingSchedule extends BriefingSchedule {
  sync: 'pending' | 'ready' | 'error';
  platformName?: string;
  /** Durable terminal occurrence watermark, independent of the short display history. */
  lastTerminalAt?: number;
}
export interface StoredBriefingRun extends BriefingRun {
  executionId?: string;
  scheduleRevision?: number;
  trigger: 'scheduled' | 'manual';
  attempts: number;
  inputsSnapshot?: ReviewedOperationalInputs;
}
export interface BriefingStore {
  version: 1;
  schedules: StoredBriefingSchedule[];
  runs: StoredBriefingRun[];
  retiredNames: string[];
  lastCheckedAt?: number;
  reviewedInputs?: ReviewedOperationalInputs;
  inputsRevision?: number;
}

export class BriefingError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export function briefingProduction() {
  return env('VERCEL_ENV') === 'production' && Boolean(env('VIGIE_PASSCODE')?.trim()) &&
    ['vigieaero.ca', 'www.vigieaero.ca'].includes(env('VERCEL_PROJECT_PRODUCTION_URL') ?? '');
}
export function briefingStorageConfigured() {
  return Boolean(env('BLOB_STORE_ID')?.trim() || env('BLOB_READ_WRITE_TOKEN')?.trim());
}
const unavailable = () => new BriefingError(503, 'storage_unavailable', 'Private briefing storage is unavailable. Check the Vigie Blob connection.');
const tooLarge = () => new BriefingError(413, 'storage_size_limit', 'The briefing exceeds the protected storage limit. Reduce imported operational detail and try again.');
const fresh = (): BriefingStore => ({ version: 1, schedules: [], runs: [], retiredNames: [] });
const validTime = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const validPlatformName = (v: unknown): v is string => typeof v === 'string' && /^wx-[A-Za-z0-9-]{1,100}$/.test(v);

function encryptionKey() {
  const key = Buffer.from(env('VIGIE_DATA_KEY') ?? '', 'base64');
  if (key.length !== 32) throw new BriefingError(503, 'encryption_unavailable', 'Protected briefing storage needs the Vigie data key.');
  return hkdfSync('sha256', key, 'vigie-briefing-v2', 'operational-briefings', 32);
}

/** Same authenticated-encryption pattern as the existing operational archive. */
export function sealBriefingState(state: BriefingStore): Buffer {
  const raw = JSON.stringify(state);
  decode(raw);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  cipher.setAAD(Buffer.from(BRIEFING_STORE_PATH));
  const encrypted = Buffer.concat([cipher.update(gzipSync(raw)), cipher.final()]);
  const bytes = Buffer.concat([magic, iv, cipher.getAuthTag(), encrypted]);
  if (bytes.length > maxStoredBytes) throw tooLarge();
  return bytes;
}

export function openBriefingState(bytes: Buffer): BriefingStore {
  if (bytes.length < 33 || bytes.length > maxStoredBytes || !bytes.subarray(0, 4).equals(magic)) throw unavailable();
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), bytes.subarray(4, 16));
  decipher.setAAD(Buffer.from(BRIEFING_STORE_PATH));
  decipher.setAuthTag(bytes.subarray(16, 32));
  const decrypted = Buffer.concat([decipher.update(bytes.subarray(32)), decipher.final()]);
  return decode(gunzipSync(decrypted, { maxOutputLength: maxBytes }).toString('utf8'));
}

function decode(raw: string): BriefingStore {
  if (Buffer.byteLength(raw) > maxBytes) throw tooLarge();
  const state = JSON.parse(raw) as BriefingStore;
  if (state?.version !== 1 || !Array.isArray(state.schedules) || state.schedules.length > MAX_BRIEFING_SCHEDULES ||
      !Array.isArray(state.runs) || state.runs.length > MAX_BRIEFING_RUNS ||
      !Array.isArray(state.retiredNames) || state.retiredNames.length > 64 || state.retiredNames.some(n => !validPlatformName(n))) throw unavailable();
  if ((state.reviewedInputs !== undefined && !isReviewedOperationalInputs(state.reviewedInputs)) ||
      (state.inputsRevision !== undefined && (!Number.isSafeInteger(state.inputsRevision) || state.inputsRevision < 0))) throw unavailable();
  if (state.reviewedInputs && Buffer.byteLength(JSON.stringify(state.reviewedInputs)) > maxInputsBytes) throw tooLarge();
  const ids = new Set<string>();
  for (const s of state.schedules) {
    parseBriefingSchedule(s);
    if (!validBriefingId(s.id) || ids.has(s.id) || !validTime(s.createdAt) || !validTime(s.updatedAt) ||
        !Number.isSafeInteger(s.revision) || s.revision < 1 || !['pending', 'ready', 'error'].includes(s.sync) ||
        (s.platformName !== undefined && !validPlatformName(s.platformName)) ||
        (s.lastTerminalAt !== undefined && !validTime(s.lastTerminalAt)) ||
        (s.nextRunAt !== null && !validTime(s.nextRunAt))) throw unavailable();
    ids.add(s.id);
  }
  for (const run of state.runs) {
    if (!validBriefingId(run.id) || (run.scheduleId !== null && !validBriefingId(run.scheduleId)) ||
        typeof run.name !== 'string' || run.name.length > 80 || !validTime(run.scheduledFor) || !validTime(run.startedAt) ||
        !['running', 'completed', 'failed', 'missed'].includes(run.status) ||
        (run.completedAt !== undefined && !validTime(run.completedAt)) || !['scheduled', 'manual'].includes(run.trigger) ||
        !Number.isInteger(run.attempts) || run.attempts < 1 || run.attempts > 3 ||
        (run.planningDay !== undefined && run.planningDay !== 'today' && run.planningDay !== 'tomorrow') ||
        (run.inputsSnapshot !== undefined && !isReviewedOperationalInputs(run.inputsSnapshot)) ||
        (run.inputsRevision !== undefined && (!Number.isSafeInteger(run.inputsRevision) || run.inputsRevision < 0)) ||
        (run.briefing && (run.briefing.version !== 1 || typeof run.briefing.text !== 'string'))) throw unavailable();
    if ((run.briefing && (run.briefing.text.length > 100_000 || Buffer.byteLength(JSON.stringify(run.briefing)) > maxReportBytes)) ||
        (run.inputsSnapshot && Buffer.byteLength(JSON.stringify(run.inputsSnapshot)) > maxInputsBytes)) throw tooLarge();
  }
  return state;
}

async function readFile(path: string) {
  const meta = await head(path).catch(error => {
    if (error instanceof BlobNotFoundError) return null;
    throw error;
  });
  if (meta && (!meta.etag || meta.size > maxStoredBytes)) throw unavailable();
  const file = await get(path, { access: 'private', useCache: false });
  if (!file && !meta) return null;
  if (!file || !meta) throw new BlobPreconditionFailedError();
  if (file.statusCode !== 200 || !file.blob.etag || file.blob.size > maxStoredBytes) throw unavailable();
  return { bytes: Buffer.from(await new Response(file.stream).arrayBuffer()), etag: meta.etag };
}

async function read() {
  if (!briefingStorageConfigured()) throw unavailable();
  encryptionKey();
  const current = await readFile(BRIEFING_STORE_PATH);
  if (current) return { state: openBriefingState(current.bytes), etag: current.etag };
  // Weather-only history from the initial scheduler is read once into the new
  // protected format on its first write. Never write operational inputs or
  // reports to the old plaintext file, and never fall back after a v2 read error.
  const legacy = await readFile(LEGACY_BRIEFING_STORE_PATH);
  return { state: legacy ? decode(legacy.bytes.toString('utf8')) : fresh(), etag: null };
}

export async function readBriefingStore(): Promise<BriefingStore> {
  try { return (await read()).state; }
  catch (error) { if (error instanceof BriefingError) throw error; throw unavailable(); }
}

/** Conditional writes keep edits, duplicate deliveries and completed reports from overwriting each other. */
export async function transactBriefings<T>(change: (state: BriefingStore) => { changed: boolean; value: T }): Promise<T> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const { state, etag } = await read();
      const result = change(state);
      if (result.changed) {
        const body = sealBriefingState(state);
        // No cache or process-memory substitute for private durable state.
        await put(BRIEFING_STORE_PATH, body, { access: 'private', addRandomSuffix: false, contentType: 'application/octet-stream',
          ...(etag ? { ifMatch: etag } : { allowOverwrite: false }) });
      }
      return result.value;
    } catch (error) {
      if (error instanceof BriefingError) throw error;
      if (!(error instanceof BlobPreconditionFailedError)) throw unavailable();
    }
  }
  throw new BriefingError(409, 'storage_conflict', 'Another briefing update is in progress. Refresh and try again.');
}

export function briefingStateView(state: BriefingStore, available = true, reason?: string): BriefingScheduleState {
  return {
    available, ...(reason ? { reason } : {}), timingWindowMinutes: BRIEFING_TIMING_WINDOW_MINUTES,
    schedules: state.schedules.map(({ sync, platformName: _platform, lastTerminalAt: _terminal, ...s }) => ({ ...s,
      enabled: s.enabled && sync === 'ready', nextRunAt: sync === 'ready' ? s.nextRunAt : null,
      ...(sync === 'pending' ? { error: 'Schedule setup is in progress. Refresh shortly.' } : {}) })),
    runs: [...state.runs].sort((a, b) => b.startedAt - a.startedAt).map(({ executionId: _execution,
      scheduleRevision: _revision, trigger: _trigger, attempts: _attempts, inputsSnapshot: _inputs, ...run }) => run),
    reviewedInputs: state.reviewedInputs ?? emptyReviewedOperationalInputs(), inputsRevision: state.inputsRevision ?? 0,
    ...(state.lastCheckedAt ? { lastCheckedAt: state.lastCheckedAt } : {}),
  };
}
