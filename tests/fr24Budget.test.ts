import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { reserveFr24, settleFr24 } from '../server/fr24Budget';
import { fr24Lookup, fr24Airport, _resetFr24 } from '../server/fr24';

vi.mock('@vercel/blob', () => ({
  BlobNotFoundError: class extends Error {},
  BlobPreconditionFailedError: class extends Error {},
  head: vi.fn(), get: vi.fn(), put: vi.fn(),
}));
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-21T23:59:59Z'));
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('BLOB_STORE_ID','store_test');
  vi.stubEnv('BLOB_READ_WRITE_TOKEN','');
  vi.stubEnv('VIGIE_FR24_KEY','test');
  vi.stubEnv('VIGIE_FR24_DAILY_CREDITS','3000');
  vi.stubGlobal('fetch',vi.fn());
  vi.mocked(head).mockResolvedValue({ etag: 'one' } as never);
  vi.mocked(get).mockImplementation(async () => ({
    statusCode: 200, stream: new Response(JSON.stringify({day:'2026-12-21',used:0})).body,
  }) as never);
});
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetAllMocks(); _resetFr24();
});

it.each(['missing', 'offline', 'busy'])('sends no paid request with a %s shared counter', async mode => {
  if (mode === 'missing') vi.stubEnv('BLOB_STORE_ID','');
  if (mode === 'offline') vi.mocked(head).mockRejectedValue(new Error('offline'));
  if (mode === 'busy') vi.mocked(put).mockRejectedValue(new BlobPreconditionFailedError());
  expect((await fr24Lookup('ACA123',null)).error).toContain('paused');
  expect((await fr24Airport('CYUL','in','46,45,-74,-73')).error).toContain('paused');
  expect(fetch).not.toHaveBeenCalled();
  if (mode === 'busy') expect(put).toHaveBeenCalledTimes(6);
});

it('checks the remaining balance again after another server spends the credits', async () => {
  vi.mocked(put).mockImplementationOnce(async () => {
    vi.mocked(get).mockResolvedValueOnce({statusCode:200,stream:new Response(JSON.stringify({day:'2026-12-21',used:2999})).body} as never);
    throw new BlobPreconditionFailedError();
  });
  expect(await reserveFr24(8)).toBe(false);
  expect(put).toHaveBeenCalledTimes(1);
});

it('never refunds a previous day against the new budget', async () => {
  expect(await reserveFr24(300)).toBe(true);
  vi.advanceTimersByTime(2000);
  await settleFr24(300, 6, '2026-12-21');
  expect(put).toHaveBeenCalledTimes(1);
});
