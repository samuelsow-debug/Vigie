import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { _resetAILedger, budgetStatus, reserveAI, setBudget } from '../server/aiLedger';

vi.mock('@vercel/blob', async original => ({
  ...await original<typeof import('@vercel/blob')>(), get: vi.fn(), head: vi.fn(), put: vi.fn(),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-18T23:50Z'));
  for (const key of ['VERCEL', 'VERCEL_ENV', 'BLOB_STORE_ID', 'BLOB_READ_WRITE_TOKEN', 'VIGIE_AI_LOCAL_LEDGER'])
    vi.stubEnv(key, '');
  _resetAILedger();
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });

describe('shared AI cost control', () => {
  it('reserves the maximum before use and applies at most one usage settlement', async () => {
    expect(await budgetStatus()).toMatchObject({ dailyUSD: 2, monthlyUSD: 10, dayCalls: 0, available: true });
    const settle = await reserveAI(1.5);
    await expect(reserveAI(0.51)).rejects.toMatchObject({ status: 402 });
    expect(await budgetStatus()).toMatchObject({ dayUsedUSD: 1.5, monthUsedUSD: 1.5, dayCalls: 1 });
    await Promise.all([settle(0.12), settle(0.05)]);
    await reserveAI(1.88);
    expect(await budgetStatus()).toMatchObject({ dayUsedUSD: 2, monthUsedUSD: 2, monthCalls: 2 });
    await expect(reserveAI(0.000001)).rejects.toMatchObject({ status: 402 });
  });

  it('carries missing usage conservatively and never lets invalid inputs widen a cap', async () => {
    for (const n of [null, '1', 0.009, NaN, -1, Infinity, 5.01]) {
      await expect(setBudget(n as number, 2)).rejects.toMatchObject({ status: 400 });
    }
    await expect(setBudget(1, 25.01)).rejects.toMatchObject({ status: 400 });
    await expect(reserveAI(NaN)).rejects.toMatchObject({ status: 503 });
    await expect(reserveAI(0)).rejects.toMatchObject({ status: 503 });
    const settle = await reserveAI(0.003);
    await expect(settle(NaN)).rejects.toMatchObject({ status: 503 });
    await setBudget(0.29, 0.13);
    await reserveAI(0.127);
    await expect(reserveAI(0.0000001)).rejects.toMatchObject({ status: 402 });
    expect(await budgetStatus()).toMatchObject({ dayUsedUSD: 0.13, dayCalls: 2 });
    vi.setSystemTime(new Date('2027-01-01T00:00Z'));
    await reserveAI(0.000123);
    await reserveAI(0.0000001);
    expect((await budgetStatus()).dayUsedUSD).toBe(0.000124);
  });

  it('enforces UTC rollovers without applying an older settlement to a new day or month', async () => {
    await setBudget(2, 2.5);
    const yesterday = await reserveAI(2);
    vi.setSystemTime(new Date('2026-12-19T00:00Z'));
    await expect(reserveAI(1)).rejects.toMatchObject({ status: 402 });
    await yesterday(0.5);
    const december = await reserveAI(2);
    expect(await budgetStatus()).toMatchObject({ day: '2026-12-19', dayCalls: 1, dayUsedUSD: 2, monthUsedUSD: 2.5 });
    vi.setSystemTime(new Date('2027-01-01T00:00Z'));
    await reserveAI(0.2);
    await december(0.1);
    expect(await budgetStatus()).toMatchObject({ month: '2027-01', dayCalls: 1, monthCalls: 1, monthlyUSD: 2.5, monthUsedUSD: 0.2 });
  });

  it('blocks daily and monthly call bursts, even with zero usage', async () => {
    for (let day = 1; day <= 13; day++) {
      vi.setSystemTime(new Date(Date.UTC(2027, 0, day)));
      for (let count = 0; count < (day === 13 ? 6 : 12); count++) {
        const settle = await reserveAI(0.001);
        await settle(0);
      }
      await expect(reserveAI(0.001)).rejects.toMatchObject({ status: 429 });
    }
    expect(await budgetStatus()).toMatchObject({ monthCalls: 150, monthUsedUSD: 0, dayCalls: 6 });
  });

  it('supports an immediate pause, settings throttling, and automatic monthly reset', async () => {
    await setBudget(0, 10);
    await expect(reserveAI(0.1)).rejects.toMatchObject({ status: 402 });
    await setBudget(5, 0);
    await expect(reserveAI(0.1)).rejects.toMatchObject({ status: 402 });
    for (let n = 1; n <= 18; n++) await setBudget(1, n);
    await expect(setBudget(1, 18)).resolves.toMatchObject({ monthlyUSD: 18 });
    await expect(setBudget(1, 19)).rejects.toMatchObject({ status: 429 });
    vi.setSystemTime(new Date('2027-01-01T00:00Z'));
    await expect(setBudget(1, 19)).resolves.toMatchObject({ monthlyUSD: 19 });
  });
});

// Model atomic creation and compare-and-swap across multiple request handlers.
function useBlob() {
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('BLOB_STORE_ID', 'mock-store');
  const mock = { text: '', version: 0 };
  vi.mocked(head).mockImplementation(async () => {
    if (!mock.version) throw new BlobNotFoundError();
    return { etag: String(mock.version), size: mock.text.length } as Awaited<ReturnType<typeof head>>;
  });
  vi.mocked(get).mockImplementation(async () => mock.version ? {
    statusCode: 200, stream: new Response(mock.text).body,
    blob: { size: mock.text.length, etag: '"' + mock.version + '"' },
  } as Awaited<ReturnType<typeof get>> : null);
  vi.mocked(put).mockImplementation(async (_path, body, options) => {
    if (mock.version ? options.ifMatch !== String(mock.version) : options.allowOverwrite !== false)
      throw new BlobPreconditionFailedError();
    mock.version++;
    mock.text = String(body);
    return { etag: String(mock.version) } as Awaited<ReturnType<typeof put>>;
  });
  return mock;
}

describe('private ledger on Vercel', () => {
  it('fails closed in production and preview when private storage is absent', async () => {
    vi.stubEnv('VIGIE_AI_LOCAL_LEDGER', '1');
    for (const target of ['production', 'preview']) {
      vi.stubEnv('VERCEL_ENV', target);
      expect((await budgetStatus()).available).toBe(false);
      await expect(reserveAI(0.1)).rejects.toMatchObject({ status: 503 });
      await expect(setBudget(1, 2)).rejects.toMatchObject({ status: 503 });
    }
    expect(put).not.toHaveBeenCalled();
  });

  it('reads fresh private data and uses the metadata version for updates with at most two normal writes', async () => {
    const blob = useBlob();
    const settle = await reserveAI(0.25);
    expect(put).toHaveBeenCalledWith('vigie/ai/budget-v1.json', expect.any(String),
      expect.objectContaining({ access: 'private', addRandomSuffix: false, allowOverwrite: false }));
    expect(get).toHaveBeenCalledWith('vigie/ai/budget-v1.json', { access: 'private', useCache: false });
    expect(vi.mocked(head).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(get).mock.invocationCallOrder[0]);
    _resetAILedger();
    await settle(0.05);
    await settle(0);
    await setBudget(2, 10);
    expect(vi.mocked(put).mock.calls[1][2]).toMatchObject({ ifMatch: '1' });
    expect(await budgetStatus()).toMatchObject({ available: true, dayCalls: 1, dayUsedUSD: 0.05 });
    expect(blob.version).toBe(2);
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('rechecks the allowance after a concurrent writer wins the last available reservation', async () => {
    useBlob();
    await setBudget(1, 5);
    const requests = await Promise.allSettled([reserveAI(0.6), reserveAI(0.6)]);
    expect(requests.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(requests.find(r => r.status === 'rejected')).toMatchObject({ reason: { status: 402 } });
    expect(await budgetStatus()).toMatchObject({ dayCalls: 1, dayUsedUSD: 0.6 });
  });

  it('merges concurrent settlements and does not silently reset an altered ledger', async () => {
    const blob = useBlob();
    const [one, two] = await Promise.all([reserveAI(0.1), reserveAI(0.1)]);
    await Promise.all([one(0.01), two(0.02)]);
    expect(await budgetStatus()).toMatchObject({ dayCalls: 2, dayUsedUSD: 0.03 });
    blob.text = blob.text.replace('"amount":10000', '"amount":0');
    expect((await budgetStatus()).available).toBe(false);
    await expect(reserveAI(0.3)).rejects.toMatchObject({ status: 503 });
    expect(blob.version).toBe(4);
  });

  it('bounds retries and keeps a reservation if settlement fails', async () => {
    useBlob();
    const settle = await reserveAI(0.4);
    vi.mocked(put).mockClear().mockRejectedValue(new BlobPreconditionFailedError());
    await expect(settle(0.01)).rejects.toMatchObject({ status: 503 });
    expect(put).toHaveBeenCalledTimes(3);
    expect(await budgetStatus()).toMatchObject({ dayCalls: 1, dayUsedUSD: 0.4 });
    vi.mocked(get).mockResolvedValue(null);
    await expect(reserveAI(0.3)).rejects.toMatchObject({ status: 503 });
    expect(put).toHaveBeenCalledTimes(3);
  });
});
