import { randomUUID } from 'node:crypto';
import { Schedules, SchedulesApiError, type Schedule, type ScheduleQueueMessage } from '@vercel/schedules';
import { briefingExpression, briefingWallTime, MAX_BRIEFING_RUNS, MAX_BRIEFING_SCHEDULES,
  nextBriefingRun, parseBriefingSchedule, validBriefingId, type BriefingPlanningDay, type BriefingScheduleInput } from '../shared/briefingSchedule';
import { dayKey, zonedParts } from '../shared/tz';
import { BriefingError, briefingProduction, briefingStateView, briefingStorageConfigured, readBriefingStore,
  transactBriefings, type BriefingStore, type StoredBriefingRun, type StoredBriefingSchedule } from './briefingStore';
import { errorJson, guard, json } from './http';
import { generateOperationalBriefing } from './operationalBriefing';
import { emptyReviewedOperationalInputs, parseReviewedOperationalInputs } from '../shared/briefingInputs';

export const BRIEFING_NAMESPACE = 'vigie-weather';
export const BRIEFING_TOPIC = 'vigie-weather-briefings';
export interface BriefingPayload { id: string; revision: number; }
const leaseMs = 3 * 60_000;
const maxDelayMs = 60 * 60_000;

function serviceFailure(error: unknown): BriefingError {
  if (error instanceof BriefingError) return error;
  const code = error instanceof SchedulesApiError ? error.code : '';
  if (code === 'not_enabled') return new BriefingError(503, 'scheduler_not_enabled', 'Scheduled briefings are not enabled for this Vigie deployment. Enable Vercel Schedules and Queues.');
  if (code === 'unauthorized' || code === 'forbidden') return new BriefingError(503, 'scheduler_access', 'The briefing scheduler cannot access this deployment. Check its Vercel scheduling connection.');
  if (code === 'schedule_limit_exceeded' || code === 'feature_blocked') return new BriefingError(409, 'schedule_limit', 'The hosting schedule allowance has been reached. Remove an unused schedule or review the hosting limits.');
  if (code === 'schedule_single_at_passed' || code === 'single_at_in_past') return new BriefingError(400, 'date_passed', 'That preparation time has passed. Choose a future time.');
  return new BriefingError(503, 'scheduler_unavailable', 'The briefing scheduler is temporarily unavailable. Refresh and try again.');
}

async function platformSchedules(): Promise<Schedule[]> {
  const all: Schedule[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5; page++) {
    const result = await Schedules.list({ namespace: BRIEFING_NAMESPACE, limit: 100, ...(cursor ? { cursor } : {}) });
    all.push(...result.data);
    if (!result.cursor) return all;
    cursor = result.cursor;
  }
  throw serviceFailure(null);
}

function matchingPlatform(s: StoredBriefingSchedule, p: Schedule | undefined) {
  const expression = briefingExpression(s);
  return Boolean(p && p.state === 'active' && p.source === 'dynamic' && p.timezone === s.timezone &&
    p.target.type === 'queue' && p.target.topic === BRIEFING_TOPIC && p.expression.type === expression.type &&
    (expression.type === 'single' ? p.expression.type === 'single' && p.expression.at.slice(0, 16) === expression.at :
      p.expression.type === 'cron' && p.expression.cron === expression.cron));
}

async function responseState() {
  let state: BriefingStore;
  try { state = await readBriefingStore(); }
  catch (error) { const e = serviceFailure(error); return json({ ...briefingStateView({ version: 1, schedules: [], runs: [], retiredNames: [] }, false, e.message), code: e.code }); }
  try {
    const registered = await platformSchedules();
    const view = briefingStateView(state);
    view.schedules = view.schedules.map(s => {
      const saved = state.schedules.find(t => t.id === s.id)!;
      if (!s.enabled || saved.sync !== 'ready') return s;
      // A completed one-time schedule remains active at the provider for a while.
      if (s.repeat === 'once' && s.nextRunAt === null) return s;
      if (!matchingPlatform(saved, registered.find(p => p.name === saved.platformName)))
        return { ...s, enabled: false, nextRunAt: null, error: 'This schedule is not active on the server. Edit and save it to restore preparation.' };
      if (s.nextRunAt !== null && Date.now() - s.nextRunAt > 20 * 60_000 &&
          !state.runs.some(r => r.scheduleId === s.id && r.scheduleRevision === s.revision && r.scheduledFor === s.nextRunAt))
        return { ...s, error: 'The scheduled briefing has not arrived. Generate a current briefing and check the schedule.' };
      return s;
    });
    return json(view);
  } catch (error) { const e = serviceFailure(error); return json({ ...briefingStateView(state, false, e.message), code: e.code }); }
}

function checkedSchedule(state: BriefingStore, id: unknown, expected: unknown) {
  if (!validBriefingId(id) || !Number.isSafeInteger(expected) || (expected as number) < 1)
    throw new BriefingError(400, 'invalid_revision', 'Refresh the schedule before changing it.');
  const schedule = state.schedules.find(s => s.id === id);
  if (!schedule) throw new BriefingError(404, 'not_found', 'That schedule no longer exists. Refresh the list.');
  if (schedule.revision !== expected) throw new BriefingError(409, 'revision_conflict', 'This schedule changed on another device. Refresh before editing it.');
  return schedule;
}

function retire(state: BriefingStore, name?: string) {
  if (!name || state.retiredNames.includes(name)) return;
  if (state.retiredNames.length >= 64) throw new BriefingError(503, 'cleanup_pending', 'Old schedules are still being removed. Refresh and try again shortly.');
  state.retiredNames.push(name);
}

/** Old platform jobs are harmless immediately: the durable revision is checked before every run. */
async function cleanRetired() {
  const names = (await readBriefingStore()).retiredNames.slice(0, 12);
  const removed: string[] = [];
  for (const name of names) {
    try { await Schedules.delete({ name, namespace: BRIEFING_NAMESPACE }); removed.push(name); }
    catch (error) { if (error instanceof SchedulesApiError && ['not_found', 'schedule_single_at_passed'].includes(error.code ?? '')) removed.push(name); }
  }
  if (removed.length) await transactBriefings(state => {
    state.retiredNames = state.retiredNames.filter(n => !removed.includes(n));
    return { changed: true, value: undefined };
  });
}

async function retireCreated(name: string) {
  await transactBriefings(state => { retire(state, name); return { changed: true, value: undefined }; });
  await cleanRetired().catch(() => {});
}

async function saveSchedule(input: unknown, expectedRevision: unknown) {
  let value: BriefingScheduleInput;
  try { value = parseBriefingSchedule(input); }
  catch (error) { throw new BriefingError(400, 'invalid_schedule', error instanceof Error ? error.message : 'Invalid schedule'); }
  const now = Date.now();
  const nextRunAt = nextBriefingRun(value, now);
  if (value.enabled && nextRunAt === null) throw new BriefingError(400, 'date_passed', 'Choose a future preparation time. Times skipped by a clock change are unavailable.');
  if (value.enabled) {
    try { await platformSchedules(); }
    catch (error) { throw serviceFailure(error); }
  }
  await cleanRetired().catch(() => {});
  const saved = await transactBriefings(state => {
    const previous = value.id ? checkedSchedule(state, value.id, expectedRevision) : undefined;
    if (!previous && state.schedules.length >= MAX_BRIEFING_SCHEDULES)
      throw new BriefingError(400, 'schedule_limit', `Keep at most ${MAX_BRIEFING_SCHEDULES} briefing schedules.`);
    const id = previous?.id ?? randomUUID();
    const revision = (previous?.revision ?? 0) + 1;
    retire(state, previous?.platformName);
    const item: StoredBriefingSchedule = { ...value, id, revision, nextRunAt,
      createdAt: previous?.createdAt ?? now, updatedAt: now, sync: value.enabled ? 'pending' : 'ready',
      ...(value.enabled ? { platformName: `wx-${id}-${revision}` } : {}) };
    state.schedules = state.schedules.filter(s => s.id !== id).concat(item);
    return { changed: true, value: item };
  });
  if (!saved.enabled) { await cleanRetired().catch(() => {}); return; }
  try {
    const platform = await Schedules.create({ name: saved.platformName!, namespace: BRIEFING_NAMESPACE,
      expression: briefingExpression(saved), timezone: saved.timezone, jitter: 15,
      target: { topic: BRIEFING_TOPIC }, payload: { id: saved.id, revision: saved.revision } satisfies BriefingPayload });
    if (!matchingPlatform(saved, platform)) throw serviceFailure(null);
    const accepted = await transactBriefings(state => {
      const item = state.schedules.find(s => s.id === saved.id && s.revision === saved.revision && s.sync === 'pending');
      if (!item) return { changed: false, value: false };
      item.sync = 'ready';
      return { changed: true, value: true };
    });
    if (!accepted) {
      await retireCreated(saved.platformName!);
      throw new BriefingError(409, 'revision_conflict', 'This schedule changed during setup. Refresh the list.');
    }
  } catch (error) {
    const problem = serviceFailure(error);
    // A timeout can mean the provider accepted creation. Reject its payload locally
    // and retain its exact name for cleanup; never retry by creating a second job.
    await transactBriefings(state => {
      const item = state.schedules.find(s => s.id === saved.id && s.revision === saved.revision);
      if (item) { item.sync = 'error'; item.enabled = false; item.nextRunAt = null; item.error = problem.message; }
      retire(state, saved.platformName);
      return { changed: true, value: undefined };
    });
    await cleanRetired().catch(() => {});
    throw problem;
  }
  await cleanRetired().catch(() => {});
}

function appendRun(state: BriefingStore, run: StoredBriefingRun) {
  state.runs = [run, ...state.runs].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_BRIEFING_RUNS);
}

async function finishRun(run: StoredBriefingRun, language: 'en' | 'fr') {
  try {
    const briefing = await generateOperationalBriefing(language, run.scheduledFor, run.planningDay ?? 'today', run.inputsSnapshot ?? emptyReviewedOperationalInputs());
    await transactBriefings(state => {
      const current = state.runs.find(r => r.id === run.id && r.startedAt === run.startedAt && r.status === 'running');
      if (!current) return { changed: false, value: undefined };
      current.status = 'completed'; current.completedAt = Date.now(); current.briefing = briefing;
      delete current.inputsSnapshot;
      const s = state.schedules.find(s => s.id === run.scheduleId && s.revision === run.scheduleRevision);
      if (s && run.trigger === 'scheduled') s.lastTerminalAt = Math.max(s.lastTerminalAt ?? 0, run.scheduledFor);
      if (s?.repeat === 'once' && run.trigger === 'scheduled') { s.enabled = false; s.nextRunAt = null; }
      return { changed: true, value: undefined };
    });
  } catch (error) {
    const sizeError = error instanceof BriefingError && error.code === 'storage_size_limit' ? error : null;
    await transactBriefings(state => {
      const current = state.runs.find(r => r.id === run.id && r.startedAt === run.startedAt && r.status === 'running');
      if (!current) return { changed: false, value: undefined };
      current.status = 'failed'; current.completedAt = Date.now();
      current.error = sizeError?.message ?? 'The briefing could not be prepared. Generate a fresh briefing when the service is available.';
      if (sizeError) current.attempts = 3;
      if (run.trigger === 'manual' || run.attempts >= 3 || sizeError) delete current.inputsSnapshot;
      const s = state.schedules.find(s => s.id === run.scheduleId && s.revision === run.scheduleRevision);
      if (s && run.trigger === 'scheduled' && (run.attempts >= 3 || sizeError)) {
        s.lastTerminalAt = Math.max(s.lastTerminalAt ?? 0, run.scheduledFor);
        if (s.repeat === 'once') { s.enabled = false; s.nextRunAt = null; s.error = current.error; }
      }
      return { changed: true, value: undefined };
    });
    if (sizeError) throw sizeError;
    throw new BriefingError(503, 'generation_failed', 'The briefing could not be prepared. Please try again.');
  }
}

async function runNow(id: unknown, revision: unknown, selectedLanguage: unknown, selectedDay: unknown) {
  const now = Date.now();
  const result = await transactBriefings(state => {
    if (state.runs.some(r => r.trigger === 'manual' && now - r.startedAt < 60_000))
      throw new BriefingError(429, 'run_limit', 'Wait one minute before preparing another manual briefing.');
    const s = id !== undefined ? checkedSchedule(state, id, revision) : undefined;
    const language = s?.language ?? selectedLanguage;
    if (language !== 'en' && language !== 'fr') throw new BriefingError(400, 'invalid_language', 'Select English or French.');
    const planningDay = s ? s.planningDay ?? 'today' : selectedDay ?? 'today';
    if (planningDay !== 'today' && planningDay !== 'tomorrow') throw new BriefingError(400, 'invalid_planning_day', 'Select the briefing day.');
    const run: StoredBriefingRun = { id: randomUUID(), scheduleId: s?.id ?? null, name: s?.name ?? 'NOM operational briefing',
      scheduledFor: now, startedAt: now, status: 'running', trigger: 'manual', attempts: 1,
      planningDay: planningDay as BriefingPlanningDay, inputsRevision: state.inputsRevision ?? 0,
      inputsSnapshot: state.reviewedInputs ?? emptyReviewedOperationalInputs(),
      ...(s ? { scheduleRevision: s.revision } : {}) };
    appendRun(state, run);
    return { changed: true, value: { run, language: language as 'en' | 'fr' } };
  });
  await finishRun(result.run, result.language);
}

async function saveReviewedInputs(inputs: unknown, revision: unknown, confirmed: unknown) {
  if (confirmed !== true) throw new BriefingError(400, 'review_required', 'Review and confirm the operational inputs before saving them for briefings.');
  if (!Number.isSafeInteger(revision) || (revision as number) < 0)
    throw new BriefingError(400, 'invalid_revision', 'Refresh the reviewed inputs before saving.');
  await transactBriefings(state => {
    if ((state.inputsRevision ?? 0) !== revision)
      throw new BriefingError(409, 'inputs_revision_conflict', 'Operational inputs changed on another device. Refresh before saving.');
    const previous = state.reviewedInputs ?? emptyReviewedOperationalInputs();
    let parsed;
    try { parsed = parseReviewedOperationalInputs(inputs, Date.now(), previous); }
    catch (error) { throw new BriefingError(400, 'invalid_inputs', error instanceof Error ? error.message : 'Invalid operational inputs'); }
    const changed = JSON.stringify(previous) !== JSON.stringify(parsed);
    if (changed) { state.reviewedInputs = parsed; state.inputsRevision = (state.inputsRevision ?? 0) + 1; }
    return { changed, value: undefined };
  });
}

function occurrenceMatches(s: StoredBriefingSchedule, at: number) {
  const date = dayKey(at, 'local', s.timezone);
  if (s.repeat === 'once' && date !== s.date) return false;
  if (s.repeat === 'weekly' && !s.days?.includes(zonedParts(at, s.timezone).weekday)) return false;
  return briefingWallTime(date, s.time, s.timezone) === at;
}

/** Called only through the private Queue SDK wrapper. At-least-once deliveries share a durable claim. */
export async function runScheduledBriefing(message: ScheduleQueueMessage<BriefingPayload>) {
  if (!briefingProduction() || !briefingStorageConfigured()) throw new Error('Scheduled briefing infrastructure unavailable');
  if (message?.namespace !== BRIEFING_NAMESPACE || message.source !== 'dynamic' ||
      !validBriefingId(message.payload?.id) || !Number.isSafeInteger(message.payload?.revision) ||
      typeof message.executionId !== 'string' || message.executionId.length > 256) return;
  const at = Date.parse(message.scheduledAt);
  const now = Date.now();
  if (!Number.isFinite(at) || at > now + 60_000) return;
  const claim = await transactBriefings(state => {
    const s = state.schedules.find(s => s.id === message.payload!.id && s.revision === message.payload!.revision);
    if (!s || s.platformName !== message.name || !s.enabled || s.sync === 'error' || !occurrenceMatches(s, at)) return { changed: false, value: null };
    // UI history is intentionally short. A terminal occurrence must stay
    // idempotent even after its report has aged out of the visible run list.
    if (at <= (s.lastTerminalAt ?? 0)) return { changed: false, value: null };
    // Creation is saved pending before the remote call. A very fast dispatch must
    // retry until its successful registration is committed, not silently disappear.
    if (s.sync !== 'ready') throw new BriefingError(503, 'setup_pending', 'Briefing schedule setup is still in progress.');
    const existing = state.runs.find(r => r.trigger === 'scheduled' &&
      (r.executionId === message.executionId || (r.scheduleId === s.id && r.scheduleRevision === s.revision && r.scheduledFor === at)));
    if (existing?.status === 'completed' || existing?.status === 'missed' || (existing?.status === 'failed' && existing.attempts >= 3)) return { changed: false, value: null };
    if (existing?.status === 'running' && now - existing.startedAt < leaseMs)
      throw new BriefingError(503, 'run_in_progress', 'Briefing preparation is already in progress.');
    state.lastCheckedAt = now;
    s.nextRunAt = nextBriefingRun(s, Math.max(now, at));
    const crossedDay = dayKey(at, 'local', 'America/Toronto') !== dayKey(now, 'local', 'America/Toronto');
    const late = now - at > maxDelayMs || crossedDay;
    const run: StoredBriefingRun = { id: existing?.id ?? randomUUID(), scheduleId: s.id, scheduleRevision: s.revision,
      executionId: message.executionId, name: s.name, scheduledFor: at, startedAt: now,
      status: late ? 'missed' : 'running', trigger: 'scheduled', attempts: Math.min(3, (existing?.attempts ?? 0) + 1),
      planningDay: existing?.planningDay ?? s.planningDay ?? 'today', inputsRevision: existing?.inputsRevision ?? state.inputsRevision ?? 0,
      ...(!late ? { inputsSnapshot: existing?.inputsSnapshot ?? state.reviewedInputs ?? emptyReviewedOperationalInputs() } : {}),
      ...(late ? { completedAt: now, error: crossedDay
        ? 'The NOC operating day changed before preparation began. Generate a briefing for the current day.'
        : 'The scheduled preparation was more than an hour late. Generate a current briefing.' } : {}) };
    state.runs = state.runs.filter(r => r.id !== run.id);
    appendRun(state, run);
    if (late) s.lastTerminalAt = Math.max(s.lastTerminalAt ?? 0, at);
    if (late && s.repeat === 'once') { s.enabled = false; s.error = run.error; }
    return { changed: true, value: late ? null : { run, language: s.language } };
  });
  if (claim) await finishRun(claim.run, claim.language);
  // A cancelled provider job may still be delivered after a transient delete
  // failure. Revisit its durable tombstone once connectivity has recovered.
  await cleanRetired().catch(() => {});
}

export async function handleBriefingSchedules(req: Request): Promise<Response> {
  if (!briefingProduction()) {
    if (req.method !== 'GET') return errorJson('Scheduling is available on the protected live Vigie site.', 503);
    return json(briefingStateView({ version: 1, schedules: [], runs: [], retiredNames: [] }, false, 'Scheduling is available on the protected live Vigie site.'));
  }
  const denied = await guard(req);
  if (denied) return denied;
  if (req.method === 'GET') return responseState();
  if (req.method !== 'POST') return errorJson('Unsupported method', 405);
  if (req.headers.get('origin') !== new URL(req.url).origin || req.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      req.headers.get('x-vigie-briefing') !== '1') return errorJson('Invalid briefing request', 403);
  try {
    const raw = await req.text();
    if (Buffer.byteLength(raw) > 131_072) return errorJson('Briefing request too large', 413);
    let body: Record<string, unknown>;
    try { body = JSON.parse(raw); } catch { return errorJson('Invalid briefing request'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return errorJson('Invalid briefing request');
    if (body.action !== 'saveInputs' && Buffer.byteLength(raw) > 4096) return errorJson('Briefing request too large', 413);
    if (body.action === 'save') await saveSchedule(body.schedule, body.expectedRevision);
    else if (body.action === 'pause') {
      if (typeof body.enabled !== 'boolean') return errorJson('Invalid schedule state');
      const state = await readBriefingStore();
      const s = checkedSchedule(state, body.id, body.expectedRevision);
      await saveSchedule({ ...s, enabled: body.enabled }, body.expectedRevision);
    } else if (body.action === 'delete') {
      await transactBriefings(state => {
        const s = checkedSchedule(state, body.id, body.expectedRevision);
        retire(state, s.platformName);
        state.schedules = state.schedules.filter(t => t.id !== s.id);
        return { changed: true, value: undefined };
      });
      await cleanRetired().catch(() => {});
    } else if (body.action === 'run') await runNow(body.id, body.expectedRevision, body.language, body.planningDay);
    else if (body.action === 'saveInputs') await saveReviewedInputs(body.inputs, body.expectedRevision, body.confirmed);
    else return errorJson('Invalid briefing action');
    return responseState();
  } catch (error) {
    const e = serviceFailure(error);
    return json({ error: e.message, code: e.code }, { status: e.status });
  }
}
