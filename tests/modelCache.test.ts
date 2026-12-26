import { afterEach, expect, it, vi } from 'vitest';
import { hour, maxAgeMs, refreshMs, type Forecast } from '../shared/modelForecast';

const blob = vi.hoisted(() => ({get: vi.fn(), put: vi.fn()}));
vi.mock('@vercel/blob', () => blob);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
  vi.resetAllMocks();
});

const now = Date.parse('2026-12-26T14:00Z');
const forecast: Forecast = { icao:'CYUL', model:'gfs', run:now,
  samples:[3,4,5].map(n => ({at:now+n*hour, rate:0, types:[]})) };

it('reuses private snapshots across cold starts without resetting their age', async () => {
  vi.stubEnv('BLOB_STORE_ID', 'test');
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(now);
  const load = vi.fn(async () => forecast);
  const first = await (await import('../server/modelCache')).modelSnapshot('CYUL','gfs',load);
  expect(first.fetchedAt).toBe(now);
  const [path, body, options] = blob.put.mock.calls[0];
  expect(path).toBe('vigie/models/v1/gfs/CYUL.json');
  expect(options.access).toBe('private');
  blob.get.mockImplementation(async () => ({statusCode:200, blob:{etag:'etag', size:body.length}, stream:body}));
  vi.resetModules();
  const {modelSnapshot} = await import('../server/modelCache');
  vi.setSystemTime(now+60_000);
  expect(await modelSnapshot('CYUL','gfs',load)).toEqual(first);
  expect(load).toHaveBeenCalledTimes(1);
  const offline = async () => { throw Error('timeout'); };
  vi.setSystemTime(now+refreshMs+1);
  expect(await modelSnapshot('CYUL','gfs',offline)).toMatchObject({stale:true, fetchedAt:now, issue:'timeout'});
  expect(blob.put).toHaveBeenCalledTimes(1);
  await expect(modelSnapshot('CYOW','gfs',offline)).rejects.toThrow();
  vi.setSystemTime(now+maxAgeMs+1);
  await expect(modelSnapshot('CYUL','gfs',offline)).rejects.toThrow();
  vi.setSystemTime(now+maxAgeMs+60_000);
  expect((await modelSnapshot('CYUL','gfs',load)).stale).toBe(false);
  expect(blob.put.mock.calls.at(-1)?.[2].ifMatch).toBe('etag');
});

it('deduplicates concurrent requests and works without storage', async () => {
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(now);
  vi.stubEnv('BLOB_STORE_ID', '');
  vi.stubEnv('BLOB_READ_WRITE_TOKEN', '');
  const {modelSnapshot} = await import('../server/modelCache');
  const load = vi.fn(async () => forecast);
  const get = () => modelSnapshot('CYUL','gfs',load);
  const [a,b] = await Promise.all([get(),get()]);
  expect(a).toEqual(b);
  expect(load).toHaveBeenCalledTimes(1);
  expect(blob.put).not.toHaveBeenCalled();
});
