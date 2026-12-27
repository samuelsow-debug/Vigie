import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sessionToken } from '../server/http';
import { handleTracks } from '../server/trafficRoute';

const url = 'https://preview.example/api/tracks?what=adsbx&lat=45.47&lon=-73.74';
const upstream = vi.fn();
async function request(method = 'POST', site = 'same-origin', target = url) {
  const cookie = 'vigie_session=' + await sessionToken('test-only');
  return handleTracks(new Request(target, {method, headers:{ cookie, 'x-vigie-snapshot':'adsbx', 'sec-fetch-site':site }}));
}
beforeEach(() => {
  vi.stubEnv('VERCEL_ENV','production');
  vi.stubEnv('VIGIE_PASSCODE','test-only');
  vi.stubEnv('VIGIE_ADSBX_RAPIDAPI_KEY','test-secret');
  vi.stubGlobal('fetch',upstream);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
it('never charges on startup, cross-site requests, invalid coordinates or missing protection', async () => {
  expect((await handleTracks(new Request(url))).status).toBe(401);
  expect((await request('GET')).status).toBe(403);
  expect((await request('POST','cross-site')).status).toBe(403);
  for (const bad of ['91','NaN','']) {
    expect((await request('POST','same-origin',url.replace('45.47',bad))).status).toBe(400);
  }
  vi.stubEnv('VIGIE_ADSBX_RAPIDAPI_KEY','');
  expect((await request()).status).toBe(503);
  vi.stubEnv('VIGIE_PASSCODE','');
  expect((await request()).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});
it('only sends the snapshot key to RapidAPI and blocks repeat requests',async () => {
  upstream.mockResolvedValueOnce(Response.json({now:Date.now(),ac:[{hex:'c00dce',lat:45.5,lon:-73.7,flight:'FLE9947'}]},
    {headers:{'x-ratelimit-requests-remaining':'9980'}}));
  const result = await (await request()).json();
  expect(result).toMatchObject({ac:[{c:'FLE9947'}],remaining:9980});
  expect(JSON.stringify(result)).not.toContain('test-secret');
  expect(upstream).toHaveBeenCalledWith('https://adsbexchange-com1.p.rapidapi.com/v2/lat/45.470/lon/-73.740/dist/50/',
    expect.objectContaining({redirect:'error',headers:expect.objectContaining({'x-rapidapi-key':'test-secret'})}));
  expect((await request()).status).toBe(429);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it.each([
  ['Invalid API key', 'invalidKey'],
  ['You are not subscribed to this API.', 'subscription'],
  ['Forbidden', 'provider'],
])('distinguishes upstream 403 responses without exposing provider details (%s)', async (message, error) => {
  vi.resetModules();
  const { adsbx } = await import('../server/adsbx');
  upstream.mockResolvedValueOnce(Response.json({message: message + ' test-secret'}, {status:403}));
  const cookie = 'vigie_session=' + await sessionToken('test-only');
  const result = await adsbx(new Request(url, {method:'POST', headers:{
    cookie, 'x-vigie-snapshot':'adsbx', 'sec-fetch-site':'same-origin',
  }}));
  expect(result.status).toBe(502);
  expect(await result.json()).toEqual({error, status:403});
});
