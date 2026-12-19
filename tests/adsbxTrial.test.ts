import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sessionToken } from '../server/http';
import { handleTracks } from '../server/airsit';

const url = 'https://preview.example/api/tracks?what=adsbx-trial';
const upstream = vi.fn();
async function request(method = 'POST', site = 'same-origin') {
  const cookie = 'vigie_session=' + await sessionToken('test-only');
  return handleTracks(new Request(url, {method, headers:{ cookie, 'x-vigie-trial':'CYUL', 'sec-fetch-site':site }}));
}
beforeEach(() => {
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('VERCEL_GIT_COMMIT_REF','adsbx-trial');
  vi.stubEnv('VIGIE_PASSCODE','test-only');
  vi.stubEnv('VIGIE_ADSBX_RAPIDAPI_KEY','test-secret');
  vi.stubGlobal('fetch',upstream);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
it('never charges on startup, cross-site requests, production or missing protection', async () => {
  expect((await handleTracks(new Request(url))).status).toBe(401);
  expect(await (await request('GET')).json()).toEqual({ready:true});
  expect((await request('POST','cross-site')).status).toBe(403);
  vi.stubEnv('VERCEL_ENV','production');
  expect((await request()).status).toBe(404);
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('VERCEL_GIT_COMMIT_REF','main');
  expect((await request()).status).toBe(404);
  vi.stubEnv('VERCEL_GIT_COMMIT_REF','adsbx-trial');
  vi.stubEnv('VIGIE_PASSCODE','');
  expect((await request()).status).toBe(403);
  expect(upstream).not.toHaveBeenCalled();
});
it('only sends the trial key to RapidAPI and blocks repeat requests',async () => {
  upstream.mockResolvedValueOnce(Response.json({now:Date.now(),ac:[{hex:'c00dce',lat:45.5,lon:-73.7,flight:'FLE9947'}]},
    {headers:{'x-ratelimit-requests-remaining':'9980'}}));
  const result = await (await request()).json();
  expect(result).toMatchObject({ac:[{c:'FLE9947'}],remaining:9980});
  expect(JSON.stringify(result)).not.toContain('test-secret');
  expect(upstream).toHaveBeenCalledWith('https://adsbexchange-com1.p.rapidapi.com/v2/lat/45.47/lon/-73.74/dist/50/',
    expect.objectContaining({redirect:'error',headers:expect.objectContaining({'x-rapidapi-key':'test-secret'})}));
  expect((await request()).status).toBe(429);
  expect(upstream).toHaveBeenCalledTimes(1);
});
