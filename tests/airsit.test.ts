import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIRSIT_TTL, airSitRole, currentAirSit, parseAirSit, partitionTraffic } from '../shared/airsit';
import { airSit, handleTracks } from '../server/airsit';
import { sessionToken } from '../server/http';

const now = Date.UTC(2026, 11, 17, 14);
const iso = (age = 0) => new Date(now - age).toISOString();
const point = (age = 0, hex = 'CD1133', coordinates = [-73.8,45.6]) => ({
  type:'Feature', geometry:{type:'Point',coordinates}, properties:{
    icao24:hex, callsign:' DEMO123 ', aircraftType:'A320', origin:'CYOW', destination:'CYUL',
    observedAt:iso(age), groundSpeedKt:215, altitudeFt:5000, trackTrueDeg:263,
  },
});
const batch = (...features:unknown[]) => ({type:'FeatureCollection',observedAt:iso(),features});

describe('AirSit adapter contract', () => {
  it('keeps the latest point by ICAO address and parses coordinates in longitude/latitude order', () => {
    const snapshot = parseAirSit(batch(point(1000), point(2500,'cd1133',[-72,44])),now);
    expect(snapshot.aircraft).toHaveLength(1);
    const track = snapshot.aircraft[0];
    expect(track).toMatchObject({h:'cd1133',c:'DEMO123',t:'A320',lon:-73.8,lat:45.6,a:5000,gs:215,trk:263,observed:now-1000});
    expect(airSitRole(track,'CYUL')).toBe('arr');
    expect(airSitRole(track,'CYOW')).toBe('dep');
    expect(airSitRole(track,'CYVR')).toBeNull();
  });
  it('distinguishes an empty view from an invalid payload', () => {
    expect(parseAirSit(batch(),now).aircraft).toEqual([]);
    for (const invalid of [null,{}, {...batch(),stale:true}, {...batch(),observedAt:'14:00'}, {...batch(),observedAt:iso(-5000)},
      batch(point(0,'123456',[45,-123])),batch(point(0,'?')),batch(point(-5000)),batch({...point(),geometry:null})]) {
      expect(() => parseAirSit(invalid,now)).toThrow();
    }
  });
  it('drops expired points individually, even if the server keeps returning the same snapshot', () => {
    const snapshot = parseAirSit(batch(point(500),point(25000,'cd9911')),now);
    expect(currentAirSit(snapshot,now+5000)).toMatchObject({status:'ok',snapshot:{aircraft:[{h:'cd1133'}]}});
    expect(currentAirSit(snapshot,now+AIRSIT_TTL-500)).toEqual({status:'expired'});
    expect(currentAirSit(parseAirSit(batch(),now),now+AIRSIT_TTL)).toEqual({status:'expired'});
  });
  it('ignores unexpected labels and never invents a heading, speed or altitude', () => {
    const f = point();
    Object.assign(f.properties,{callsign:'<script>',trackTrueDeg:null,groundSpeedKt:-15,altitudeFt:'FL200',raw:'sensitive'});
    const row = parseAirSit(batch(f),now).aircraft[0];
    expect(row).toMatchObject({c:null,trk:null,gs:null,a:null});
    expect(JSON.stringify(row)).not.toContain('sensitive');
  });
  it('suppresses only matching ADS-B positions, always preserving emergency indications', () => {
    const [one,two] = parseAirSit(batch(point(),point(0,'ab2222')),now).aircraft;
    const emergency = {...two,sq:'7700'};
    const other = {...one,h:'aabbcc'};
    expect(partitionTraffic([one,other,emergency],[one,two])).toEqual({adsb:[other,emergency],air:[one]});
    expect(partitionTraffic([one],[]).adsb).toEqual([one]);
  });
});

describe('AirSit deployment boundary', () => {
  const request = (cookie='') => new Request('https://preview.example/api/tracks?what=airsit&url=https://example.invalid', {headers:{cookie}});
  beforeEach(() => {
    vi.useFakeTimers(); vi.setSystemTime(now);
    vi.stubEnv('VERCEL_ENV','preview');
    vi.stubEnv('VERCEL_BRANCH_URL','vigie-git-feature-analysis-questions-samuel-sows-projects.vercel.app');
    vi.stubEnv('VIGIE_PASSCODE','testpass');
    vi.stubEnv('VIGIE_AIRSIT_TOKEN','test-token');
    vi.stubEnv('VIGIE_AIRSIT_URL','https://example.navcanada.ca/positions');
    vi.stubGlobal('fetch',vi.fn(async () => Response.json(batch(point()))));
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  it('blocks unauthenticated requests', async () => {
    expect((await handleTracks(request())).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('requires a configured protected preview, never production or another branch', async () => {
    for (const [key,val] of [['VERCEL_ENV','production'],['VERCEL_BRANCH_URL','other'],['VIGIE_PASSCODE',''],['VIGIE_AIRSIT_URL','']]) {
      const before = process.env[key];
      vi.stubEnv(key,val);
      expect(await airSit()).toEqual({status:'off'});
      vi.stubEnv(key,before);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it('rejects workspace pages, unapproved hosts, HTTP and inline credentials', async () => {
    for (const url of ['https://spaces.navcanada.ca/workspace/airsit','https://badnavcanada.ca/feed','http://example.navcanada.ca/feed','https://test:pass@example.navcanada.ca']) {
      vi.stubEnv('VIGIE_AIRSIT_URL',url);
      expect(await airSit()).toEqual({status:'error'});
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it('ignores client URLs, guards tokens, uses no-store and shares concurrent loads', async () => {
    const cookie = 'vigie_session=' + await sessionToken('testpass');
    const [a,b] = await Promise.all([handleTracks(request(cookie)),handleTracks(request(cookie))]);
    expect(fetch).toHaveBeenCalledOnce();
    const [url,opts] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toEqual('https://example.navcanada.ca/positions');
    expect(opts).toMatchObject({redirect:'error',credentials:'omit',headers:{Authorization:'Bearer test-token'}});
    expect(a.headers.get('cache-control')).toMatch(/no-store/);
    expect(await a.json()).toMatchObject({status:'ok',snapshot:{aircraft:[{c:'DEMO123'}]}});
    expect(await b.text()).not.toMatch(/test-token|navcanada|testpass/i);
    vi.advanceTimersByTime(10000);
    vi.mocked(fetch).mockRejectedValueOnce(Error('internal service url'));
    expect(await airSit()).toEqual({status:'error'});
  });
  it('rejects a sign-in page without disclosing it', async () => {
    vi.stubEnv('VIGIE_AIRSIT_URL','https://example.navcanada.ca/not-a-feed');
    vi.mocked(fetch).mockResolvedValueOnce(new Response('<html>Sign in</html>'));
    expect(await airSit()).toEqual({status:'error'});
  });
});
