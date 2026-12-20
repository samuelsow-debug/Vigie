import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { Schedules, SchedulesApiError, type Schedule, type ScheduleQueueMessage } from '@vercel/schedules';
import { runScheduledBriefing, BRIEFING_NAMESPACE, BRIEFING_TOPIC, type BriefingPayload } from '../server/briefingSchedule';
import { GET, POST } from '../server/entries/wx';
import { BRIEFING_STORE_PATH, LEGACY_BRIEFING_STORE_PATH, readBriefingStore, transactBriefings } from '../server/briefingStore';
import { generateOperationalBriefing } from '../server/operationalBriefing';
import { emptyReviewedOperationalInputs, type ReviewedOperationalInputs } from '../shared/briefingInputs';
import { sessionToken } from '../server/http';
import type { BriefingScheduleInput } from '../shared/briefingSchedule';
import type { WeatherBriefing } from '../shared/weatherBriefing';

vi.mock('@vercel/blob', async original => ({ ...await original<typeof import('@vercel/blob')>(), get: vi.fn(), head: vi.fn(), put: vi.fn() }));
vi.mock('@vercel/schedules', async original => ({ ...await original<typeof import('@vercel/schedules')>(),
  Schedules: { list: vi.fn(), create: vi.fn(), delete: vi.fn() } }));
vi.mock('../server/operationalBriefing', () => ({ generateOperationalBriefing: vi.fn() }));

const now = Date.parse('2026-12-20T13:00:00Z');
const at = Date.parse('2026-12-23T12:45:00Z');
const input: BriefingScheduleInput = { name: 'First NOC call', repeat: 'once', date: '2026-12-23',
  time: '07:45', timezone: 'America/Toronto', language: 'en', enabled: true };
const report: WeatherBriefing = { version: 1, title: 'NOC weather briefing', generatedAt: new Date(at).toISOString(),
  forecastDate: '2026-12-23', language: 'en', text: 'Official fresh weather', warnings: [], sources: [], airports: [] };
let raw: Buffer | undefined;
let legacyRaw: string | undefined;
let version = 0;
const registered = new Map<string, Schedule>();
function reviewedInputs(): ReviewedOperationalInputs {
  return { version: 1, staffing: [{ id: 'staff-cyul-terminal-1', icao: 'CYUL', unit: 'terminal',
    from: '2026-12-23T12:00:00Z', to: '2026-12-23T21:00:00Z', available: 5, required: 7,
    status: 'limited', aarLimit: null, notes: 'Private staffing note', source: 'Reviewed staffing board', reviewedAt: 0 }], cpt: [] };
}

async function request(body?: unknown, headers: Record<string, string> = {}) {
  return new Request('https://vigieaero.ca/api/wx?what=briefings', {
    method: body === undefined ? 'GET' : 'POST', headers: {
      cookie: 'vigie_session=' + await sessionToken('test'), origin: 'https://vigieaero.ca',
      'content-type': 'application/json', 'x-vigie-briefing': '1', ...headers,
    }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
async function api(body?: unknown, headers: Record<string, string> = {}) {
  const response = await (body === undefined ? GET : POST)(await request(body, headers));
  return { status: response.status, data: await response.json() };
}
async function save() {
  const result = await api({ action: 'save', schedule: input });
  expect(result.status).toBe(200);
  return result.data.schedules[0];
}
async function event(): Promise<ScheduleQueueMessage<BriefingPayload>> {
  const s = (await readBriefingStore()).schedules[0];
  return { scheduleId: 'provider-id', executionId: 'test-occurrence', name: s.platformName!,
    namespace: BRIEFING_NAMESPACE, scheduledAt: new Date(at).toISOString(), expression: '2026-12-23T07:45',
    source: 'dynamic', payload: { id: s.id, revision: s.revision } };
}

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(now); raw = undefined; legacyRaw = undefined; version = 0; registered.clear();
  vi.stubEnv('VERCEL_ENV', 'production'); vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'vigieaero.ca');
  vi.stubEnv('VIGIE_DATA_KEY', Buffer.alloc(32, 7).toString('base64'));
  vi.stubEnv('VIGIE_PASSCODE', 'test'); vi.stubEnv('BLOB_STORE_ID', 'private-test'); vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
  vi.mocked(head).mockImplementation(async path => {
    const bytes = path === LEGACY_BRIEFING_STORE_PATH ? legacyRaw : raw;
    if (bytes === undefined) throw new BlobNotFoundError();
    return { etag: path === LEGACY_BRIEFING_STORE_PATH ? 'legacy' : String(version), size: Buffer.byteLength(bytes) } as any;
  });
  vi.mocked(get).mockImplementation(async path => {
    const bytes = path === LEGACY_BRIEFING_STORE_PATH ? (legacyRaw ? Buffer.from(legacyRaw) : undefined) : raw;
    return bytes === undefined ? null : { statusCode: 200, stream: new Response(new Uint8Array(bytes)).body!,
      blob: { size: bytes.length, etag: path === LEGACY_BRIEFING_STORE_PATH ? 'legacy' : String(version) } } as any;
  });
  vi.mocked(put).mockImplementation(async (name, body, options) => {
    expect(name).toBe(BRIEFING_STORE_PATH); expect(options.access).toBe('private');
    if ((raw !== undefined && options.ifMatch !== String(version)) || (raw === undefined && options.allowOverwrite !== false))
      throw new BlobPreconditionFailedError();
    expect(Buffer.isBuffer(body)).toBe(true);
    raw = Buffer.from(body as Uint8Array); version++;
    return {} as any;
  });
  vi.mocked(Schedules.list).mockImplementation(async () => ({ data: [...registered.values()], cursor: null }));
  vi.mocked(Schedules.create).mockImplementation(async p => {
    const value = { ...p, scheduleId: 'provider-id', projectId: 'project', ownerId: 'owner', namespace: p.namespace!,
      timezone: p.timezone!, target: { type: 'queue' as const, topic: p.target.topic }, state: 'active' as const,
      source: 'dynamic' as const, createdAt: Date.now(), updatedAt: Date.now() };
    registered.set(p.name, value); return value;
  });
  vi.mocked(Schedules.delete).mockImplementation(async p => { registered.delete(p.name); });
  vi.mocked(generateOperationalBriefing).mockResolvedValue(report);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('protected durable briefing schedules', () => {
  it('registers a one-time native schedule and never generates weather while saving', async () => {
    const s = await save();
    expect(s).toMatchObject({ ...input, revision: 1, nextRunAt: at });
    expect(Schedules.create).toHaveBeenCalledWith(expect.objectContaining({ namespace: BRIEFING_NAMESPACE,
      target: { topic: BRIEFING_TOPIC }, expression: { type: 'single', at: '2026-12-23T07:45' },
      timezone: 'America/Toronto', jitter: 15, payload: { id: s.id, revision: 1 } }));
    expect(generateOperationalBriefing).not.toHaveBeenCalled();
    expect((await api()).data.timingWindowMinutes).toBe(15);
    expect(JSON.stringify((await api()).data)).not.toContain('platformName');
    expect(vi.mocked(put).mock.calls.every(c => c[2].ifMatch || c[2].allowOverwrite === false)).toBe(true);
  });
  it('requires authenticated same-origin JSON mutations', async () => {
    expect((await api({ action: 'save', schedule: input }, { cookie: '' })).status).toBe(401);
    expect((await api({ action: 'save', schedule: input }, { origin: 'https://other.example' })).status).toBe(403);
    expect((await api({ action: 'save', schedule: input }, { 'content-type': 'text/plain' })).status).toBe(403);
    expect((await api({ action: 'save', schedule: input }, { 'x-vigie-briefing': '' })).status).toBe(403);
    expect((await api({ action: 'save', schedule: input }, { cookie: '', 'ce-type': 'com.vercel.queue.v2beta' })).status).toBe(401);
    expect(Schedules.create).not.toHaveBeenCalled(); expect(put).not.toHaveBeenCalled();
  });
  it('fails closed without private storage or on a preview deployment', async () => {
    vi.stubEnv('BLOB_STORE_ID', '');
    expect((await api()).data.available).toBe(false);
    expect((await api({ action: 'save', schedule: input })).status).toBe(503);
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect((await api({ action: 'save', schedule: input })).status).toBe(503);
    expect(Schedules.create).not.toHaveBeenCalled(); expect(put).not.toHaveBeenCalled();
  });
  it('does not save a misleading active schedule when the provider rejects registration', async () => {
    vi.mocked(Schedules.create).mockRejectedValue(new SchedulesApiError(403, 'disabled', { code: 'not_enabled' }));
    const result = await api({ action: 'save', schedule: input });
    expect(result.status).toBe(503); expect(result.data.code).toBe('scheduler_not_enabled');
    const state = await readBriefingStore();
    expect(state.schedules[0]).toMatchObject({ enabled: false, sync: 'error', nextRunAt: null });
    vi.setSystemTime(at);
    await runScheduledBriefing(await event());
    expect(generateOperationalBriefing).not.toHaveBeenCalled();
  });
  it('rejects stale device edits and invalid or expired input before registering another job', async () => {
    const s = await save();
    expect((await api({ action: 'save', schedule: { ...input, id: s.id, name: 'Updated' }, expectedRevision: 1 })).status).toBe(200);
    expect((await api({ action: 'pause', id: s.id, enabled: false, expectedRevision: 1 })).status).toBe(409);
    expect((await api({ action: 'save', schedule: { ...input, date: '2026-02-31' } })).status).toBe(400);
    expect((await api({ action: 'save', schedule: { ...input, date: '2026-12-19' } })).status).toBe(400);
    expect(Schedules.create).toHaveBeenCalledTimes(2);
  });
  it('makes paused and deleted schedules inert even when remote deletion is unavailable', async () => {
    const s = await save(); const message = await event();
    vi.mocked(Schedules.delete).mockRejectedValue(new Error('network'));
    expect((await api({ action: 'pause', id: s.id, expectedRevision: 1, enabled: false })).status).toBe(200);
    vi.setSystemTime(at); await runScheduledBriefing(message);
    expect(generateOperationalBriefing).not.toHaveBeenCalled();
    expect((await api({ action: 'delete', id: s.id, expectedRevision: 2 })).status).toBe(200);
    await runScheduledBriefing(message);
    expect((await readBriefingStore()).schedules).toHaveLength(0);
    expect(generateOperationalBriefing).not.toHaveBeenCalled();
  });
  it('surfaces native jobs removed outside Vigie instead of claiming they remain active', async () => {
    await save(); registered.clear();
    const state = (await api()).data;
    expect(state.schedules[0]).toMatchObject({ enabled: false, nextRunAt: null });
    expect(state.schedules[0].error).toContain('not active');
  });
  it('can generate and retain a manual report before any schedule exists, with a shared cooldown', async () => {
    const result = await api({ action: 'run', language: 'fr' });
    expect(result.status).toBe(200);
    expect(result.data.runs[0]).toMatchObject({ scheduleId: null, status: 'completed', briefing: report });
    expect(generateOperationalBriefing).toHaveBeenCalledWith('fr', now, 'today', emptyReviewedOperationalInputs());
    expect((await api({ action: 'run', language: 'en' })).status).toBe(429);
    expect(Schedules.create).not.toHaveBeenCalled();
  });
});

describe('private queued weather preparation', () => {
  it('prepares once, persists the result, and suppresses duplicate deliveries', async () => {
    await save(); const message = await event(); vi.setSystemTime(at + 1000);
    await runScheduledBriefing(message); await runScheduledBriefing(message);
    const state = await readBriefingStore();
    expect(generateOperationalBriefing).toHaveBeenCalledOnce();
    expect(state.runs).toHaveLength(1); expect(state.runs[0]).toMatchObject({ status: 'completed', scheduledFor: at, briefing: report });
    expect(state.schedules[0]).toMatchObject({ enabled: false, nextRunAt: null });
  });
  it('rejects a concurrent delivery while the first preparation owns its claim', async () => {
    await save(); const message = await event(); vi.setSystemTime(at + 1000);
    vi.mocked(generateOperationalBriefing).mockImplementation(async () => {
      await expect(runScheduledBriefing(message)).rejects.toMatchObject({ code: 'run_in_progress' });
      return report;
    });
    await runScheduledBriefing(message);
    expect(generateOperationalBriefing).toHaveBeenCalledOnce();
    expect((await readBriefingStore()).runs[0].status).toBe('completed');
  });
  it('keeps a completed recurring occurrence idempotent after its visible history is evicted', async () => {
    await api({ action: 'save', schedule: { ...input, repeat: 'daily' } });
    const message = await event(); vi.setSystemTime(at + 1000);
    await runScheduledBriefing(message);
    const completed = (await readBriefingStore()).runs[0];
    await transactBriefings(state => {
      state.runs = Array.from({ length: 30 }, (_, i) => ({ ...completed, id: 'newer-' + i,
        scheduleId: null, trigger: 'manual', startedAt: at + (i + 1) * 60_000, scheduledFor: at + (i + 1) * 60_000 }));
      return { changed: true, value: undefined };
    });
    vi.setSystemTime(at + 40 * 60_000);
    await runScheduledBriefing(message);
    expect(generateOperationalBriefing).toHaveBeenCalledOnce();
    expect((await readBriefingStore()).schedules[0].lastTerminalAt).toBe(at);
  });
  it('rejects old revisions, other topics/namespaces and malformed scheduled times', async () => {
    const s = await save(); const old = await event();
    await api({ action: 'save', schedule: { ...input, id: s.id, time: '08:00' }, expectedRevision: 1 });
    vi.setSystemTime(at + 1000);
    await runScheduledBriefing(old);
    await runScheduledBriefing({ ...old, namespace: 'another-app' });
    await runScheduledBriefing({ ...old, scheduledAt: 'not-a-date' });
    expect(generateOperationalBriefing).not.toHaveBeenCalled();
  });
  it('records missed preparations without generating a report for an hour-old occurrence', async () => {
    await save(); const message = await event(); vi.setSystemTime(at + 61 * 60_000);
    await runScheduledBriefing(message);
    expect(generateOperationalBriefing).not.toHaveBeenCalled();
    expect((await readBriefingStore()).runs[0]).toMatchObject({ status: 'missed', scheduledFor: at });
  });
  it('misses a previous NOC operating day even when delivery is less than an hour late', async () => {
    await api({ action: 'save', schedule: { ...input, time: '23:50' } });
    const message = { ...await event(), scheduledAt: '2026-12-24T04:50:00Z' };
    vi.setSystemTime(Date.parse('2026-12-24T05:05:00Z'));
    await runScheduledBriefing(message);
    expect(generateOperationalBriefing).not.toHaveBeenCalled();
    expect((await readBriefingStore()).runs[0]).toMatchObject({ status: 'missed' });
    expect((await readBriefingStore()).runs[0].error).toContain('operating day changed');
  });
  it('retains a failed report and permits bounded retry of the same occurrence', async () => {
    await save(); const message = await event(); vi.setSystemTime(at + 1000);
    vi.mocked(generateOperationalBriefing).mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(runScheduledBriefing(message)).rejects.toMatchObject({ code: 'generation_failed' });
    expect((await readBriefingStore()).runs[0].status).toBe('failed');
    await runScheduledBriefing(message);
    expect((await readBriefingStore()).runs).toHaveLength(1);
    expect((await readBriefingStore()).runs[0]).toMatchObject({ status: 'completed', attempts: 2 });
  });
});

describe('reviewed operational inputs and protected migration', () => {
  it('requires explicit review, stores server timestamps, and rejects stale-device updates', async () => {
    const inputs = reviewedInputs(); inputs.staffing[0].reviewedAt = now + 1_000_000;
    expect((await api({ action: 'saveInputs', inputs, expectedRevision: 0 })).status).toBe(400);
    expect(put).not.toHaveBeenCalled();
    const saved = await api({ action: 'saveInputs', inputs, expectedRevision: 0, confirmed: true });
    expect(saved.status).toBe(200); expect(saved.data.inputsRevision).toBe(1);
    expect(saved.data.reviewedInputs.staffing[0].reviewedAt).toBe(now);
    expect(raw!.includes('Private staffing note')).toBe(false);
    expect(vi.mocked(put).mock.calls.at(-1)![2].contentType).toBe('application/octet-stream');
    expect((await api({ action: 'saveInputs', inputs, expectedRevision: 0, confirmed: true })).status).toBe(409);
    expect((await readBriefingStore()).inputsRevision).toBe(1);
  });
  it('does not refresh an unchanged review stamp and stamps only changed content', async () => {
    const inputs = reviewedInputs();
    const first = await api({ action: 'saveInputs', inputs, expectedRevision: 0, confirmed: true });
    expect(first.status).toBe(200);
    vi.setSystemTime(now + 120_000);
    const same = await api({ action: 'saveInputs', inputs, expectedRevision: 1, confirmed: true });
    expect(same.data.inputsRevision).toBe(1);
    expect(same.data.reviewedInputs.staffing[0].reviewedAt).toBe(now);
    inputs.staffing[0].notes = 'Updated staffing note';
    const changed = await api({ action: 'saveInputs', inputs, expectedRevision: 1, confirmed: true });
    expect(changed.data.inputsRevision).toBe(2);
    expect(changed.data.reviewedInputs.staffing[0].reviewedAt).toBe(now + 120_000);
  });
  it('snapshots reviewed inputs at claim time and passes next-day planning to the generator', async () => {
    const inputs = reviewedInputs();
    expect((await api({ action: 'saveInputs', inputs, expectedRevision: 0, confirmed: true })).status).toBe(200);
    vi.mocked(generateOperationalBriefing).mockImplementation(async (_language, _for, planningDay, snapshot) => {
      expect(planningDay).toBe('tomorrow');
      expect(snapshot!.staffing[0].notes).toBe('Private staffing note');
      const changed = reviewedInputs(); changed.staffing[0].notes = 'Changed after preparation started';
      expect((await api({ action: 'saveInputs', inputs: changed, expectedRevision: 1, confirmed: true })).status).toBe(200);
      expect(snapshot!.staffing[0].notes).toBe('Private staffing note');
      return report;
    });
    const result = await api({ action: 'run', language: 'en', planningDay: 'tomorrow' });
    expect(result.status).toBe(200);
    expect(result.data.inputsRevision).toBe(2);
    expect(result.data.runs[0]).toMatchObject({ inputsRevision: 1, planningDay: 'tomorrow', status: 'completed' });
    expect(result.data.runs[0]).not.toHaveProperty('inputsSnapshot');
  });
  it('keeps the scheduled occurrence input snapshot through a retry after a later review', async () => {
    const inputs = reviewedInputs();
    await api({ action: 'saveInputs', inputs, expectedRevision: 0, confirmed: true });
    await api({ action: 'save', schedule: { ...input, planningDay: 'tomorrow' } });
    const message = await event(); vi.setSystemTime(at + 1000);
    vi.mocked(generateOperationalBriefing).mockRejectedValueOnce(new Error('temporary feed error'));
    await expect(runScheduledBriefing(message)).rejects.toMatchObject({ code: 'generation_failed' });
    inputs.staffing[0].notes = 'Newly reviewed after the first attempt';
    await api({ action: 'saveInputs', inputs, expectedRevision: 1, confirmed: true });
    await runScheduledBriefing(message);
    const call = vi.mocked(generateOperationalBriefing).mock.calls[1];
    expect(call[2]).toBe('tomorrow');
    expect(call[3]!.staffing[0].notes).toBe('Private staffing note');
    expect((await readBriefingStore()).runs[0].inputsRevision).toBe(1);
  });
  it('migrates weather-only history on the first write without adding operational plaintext', async () => {
    legacyRaw = JSON.stringify({ version: 1, schedules: [], retiredNames: [], runs: [{
      id: 'legacy-run', scheduleId: null, name: 'Earlier weather briefing', scheduledFor: now - 3_600_000,
      startedAt: now - 3_600_000, completedAt: now - 3_590_000, status: 'completed', trigger: 'manual', attempts: 1, briefing: report,
    }] });
    const original = legacyRaw;
    expect((await api()).data.runs[0].id).toBe('legacy-run');
    expect(raw).toBeUndefined();
    const saved = await api({ action: 'saveInputs', inputs: reviewedInputs(), expectedRevision: 0, confirmed: true });
    expect(saved.status).toBe(200); expect(saved.data.runs[0].id).toBe('legacy-run');
    expect(legacyRaw).toBe(original);
    expect(raw!.includes('Private staffing note')).toBe(false);
    expect(raw!.includes('Earlier weather briefing')).toBe(false);
    expect(vi.mocked(put).mock.calls.every(c => c[0] === BRIEFING_STORE_PATH)).toBe(true);
    legacyRaw = '{old file is now irrelevant';
    expect((await readBriefingStore()).runs[0].id).toBe('legacy-run');
  });
  it('refuses operational storage when the existing data key is missing', async () => {
    vi.stubEnv('VIGIE_DATA_KEY', '');
    const view = await api();
    expect(view.data.available).toBe(false); expect(view.data.code).toBe('encryption_unavailable');
    const saved = await api({ action: 'saveInputs', inputs: reviewedInputs(), expectedRevision: 0, confirmed: true });
    expect(saved.status).toBe(503); expect(saved.data.code).toBe('encryption_unavailable');
    expect(put).not.toHaveBeenCalled();
  });
  it('retains thirty substantial complete reports within the history response limit', async () => {
    await api({ action: 'saveInputs', inputs: reviewedInputs(), expectedRevision: 0, confirmed: true });
    await transactBriefings(state => {
      state.runs = Array.from({ length: 30 }, (_, i) => ({
        id: 'capacity-' + i, scheduleId: null, name: 'NOM operational briefing',
        scheduledFor: now - (i + 1) * 60_000, startedAt: now - (i + 1) * 60_000,
        completedAt: now - i * 60_000, status: 'completed', trigger: 'manual', attempts: 1,
        inputsRevision: 1, briefing: { ...report, text: 'A'.repeat(90_000) },
      }));
      return { changed: true, value: undefined };
    });
    const result = await api();
    expect(result.status).toBe(200); expect(result.data.runs).toHaveLength(30);
    expect(result.data.runs.every((run: { briefing: WeatherBriefing }) => run.briefing.text.length === 90_000)).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThan(3_500_000);
  });
  it('records an oversized preparation as a clear terminal failure without storing its report', async () => {
    await api({ action: 'saveInputs', inputs: reviewedInputs(), expectedRevision: 0, confirmed: true });
    vi.mocked(generateOperationalBriefing).mockResolvedValue({ ...report, text: 'A'.repeat(100_001) });
    const result = await api({ action: 'run', language: 'en' });
    expect(result.status).toBe(413); expect(result.data.code).toBe('storage_size_limit');
    const state = await readBriefingStore();
    expect(state.runs[0]).toMatchObject({ status: 'failed', attempts: 3 });
    expect(state.runs[0].error).toContain('protected storage limit');
    expect(state.runs[0]).not.toHaveProperty('briefing');
    expect(state.runs[0]).not.toHaveProperty('inputsSnapshot');
  });
});
