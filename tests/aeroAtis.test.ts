import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromAeroDisplay } from '../server/aeroAtis';
import { handleHealth, makeAtis } from '../server/handlers';
import { sessionToken } from '../server/http';
import { arrivalRunways, departureRunways, parseAtis, selectArrivalBulletin } from '../shared/atis';

const now = new Date('2026-12-18T00:20:00Z');
const page = (bulletin: string, stamp = '2026-12-18 00:10Z') =>
  ['Home','NC-Aeroview - CYUL','SIGN IN','CYUL - Test','Wind Data Last Updated at 2026-12-18 00:19Z',
   'ATIS Message','','Last Updated '+stamp,'',bulletin,'Runway\t','+/- Wind','RVR A','06L'].join('\n');
const text = 'CYUL ARR ATIS D 2355Z 30007KT 15SM. LDG RWY IFR 24R AND 24L AND VFR 24L DEP RWY 24L.';
const av = fromAeroDisplay('CYUL',page(text),now)!;
const ar = (s:string) => parseAtis('CYUL '+s,{ station:'CYUL', ref:now, source:'arinc', retrievedAt:'2026-12-18T00:01:00Z' });
const select = (list:typeof av[]) => selectArrivalBulletin(list,{now,staleMin:75,sourceOrder:['arinc','aeroview']});

describe('AeroView and ARINC arrival selection',()=>{
  afterEach(()=>vi.unstubAllEnvs());
  it('uses only the displayed ATIS, dates the broadcast across midnight and never substitutes a page time',()=>{
    expect(av.raw).toBe(text);
    expect(fromAeroDisplay('CYUL',page(text+'\nMAP\nWIND'),now)?.raw).toBe(text);
    const nested=page(text).replace('Home\n','').replace('Runway\t','Runway\n\t').replace('Last Updated 2026','Last Updated\u00a02026');
    expect(fromAeroDisplay('CYUL',nested,now)?.raw).toBe(text);
    expect(av.broadcastTime).toBe('2026-12-17T23:55:00.000Z');
    expect(arrivalRunways(av)).toEqual(['24R','24L']);
    expect(departureRunways(av)).toEqual(['24L']);
    const yesterday = fromAeroDisplay('CYUL',page(text,'2026-12-17 00:09Z'),now)!;
    expect(select([yesterday]).reason).toMatch(/stale/);
  });
  it('refuses mismatched pages or headers, missing time, departures and malformed or future timestamps',()=>{
    for (const sample of [page(text).replace(' - CYUL',' - CYYZ'),page(text.replace('CYUL','CYYZ')),
      page(text.replace('ARR','DEP')),page(text.replace('2355Z','')),page(text.replace('2355Z','0015Z')),
      page(text,'2026-12-18 00:35Z'),page(text,'2026-02-30 00:10Z'),page(text).replace('ATIS Message','')]) {
      expect(fromAeroDisplay('CYUL',sample,now)).toBeNull();
    }
  });
  it('uses the latest valid broadcast regardless of arrival order or retrieval time, including combined bulletins',()=>{
    for (const [time,expected] of [['2350','aeroview'],['2355','aeroview'],['0005','arinc']]) {
      const b=ar('ARR ATIS F '+time+'Z LDG RWY 06L.');
      for(const pair of [[av,b],[b,av]]) expect(select(pair).selected?.source).toBe(expected);
    }
    const combined=ar('ATIS G 0012Z LDG AND DEP RWY 06R.');
    expect(select([av,combined]).selected).toBe(combined);
    expect(select([av,ar('DEP ATIS E 0005Z DEP RWY 24L.')]).selected).toBe(av);
    expect(select([av,ar('ARR ATIS H 0010Z DEP RWY 24L.')]).selected).toBe(av);
    expect(select([av,ar('ARR ATIS Z 0025Z LDG RWY 06L.')]).selected).toBe(av);
    expect(select([av,ar('ARR ATIS E 2220Z LDG RWY 24L.')]).selected).toBe(av);
    expect(select([ar('ARR ATIS F 0005Z LDG RWY 06L.')]).selected?.source).toBe('arinc');
  });
  it('serves the website ATIS only on the authenticated production origins, with no shared cache',async()=>{
    const provider=vi.fn(async()=>({CYUL:av}));
    const get=makeAtis(provider);
    const req=(origin:string,cookie='')=>new Request(origin+'/api/atis?ids=CYUL&src=aeroview',{headers:{cookie}});
    const live='https://vigieaero.ca';
    vi.stubEnv('VERCEL_ENV','production');
    vi.stubEnv('VIGIE_AEROVIEW_DISABLED','');
    vi.stubEnv('AEROVIEW_ATIS_URL','');
    vi.stubEnv('VIGIE_PASSCODE','');
    expect((await (await get(req(live))).json()).stations.CYUL.bulletins).toEqual([]);
    vi.stubEnv('VIGIE_PASSCODE','sample-only');
    expect((await get(req(live))).status).toBe(401);
    const cookie='vigie_session='+await sessionToken('sample-only');
    for(const host of ['http://vigieaero.ca','https://vigieaero.ca.example.org','https://unrelated.vercel.app']) {
      expect((await (await get(req(host,cookie))).json()).stations.CYUL.bulletins).toEqual([]);
    }
    expect(provider).not.toHaveBeenCalled();
    for(const host of [live,'https://www.vigieaero.ca']) {
      const r=await get(req(host,cookie));
      expect(r.headers.get('cache-control')).toBe('private, no-store');
      expect((await r.json()).stations.CYUL.bulletins).toEqual([av]);
      expect((await (await handleHealth(req(host,cookie))).json()).atis.aeroview).toBe(true);
    }
    vi.stubEnv('VIGIE_AEROVIEW_DISABLED','1');
    expect((await (await handleHealth(req(live,cookie))).json()).atis.aeroview).toBe(false);
    expect((await (await get(req(live,cookie))).json()).stations.CYUL.bulletins).toEqual([]);
    expect(provider).toHaveBeenCalledTimes(2);
  });
  it('requires the designated preview, checks authentication first and honours source switches',async()=>{
    const provider=vi.fn(async()=>({CYUL:av}));
    const get=makeAtis(provider);
    const req=(src='aeroview')=>new Request('https://test.example/api/atis?ids=CYUL&src='+src);
    vi.stubEnv('VERCEL_ENV','preview');
    vi.stubEnv('VIGIE_PASSCODE','');
    vi.stubEnv('VERCEL_BRANCH_URL','different');
    expect((await (await get(req())).json()).stations.CYUL.bulletins).toHaveLength(0);
    vi.stubEnv('VERCEL_BRANCH_URL','vigie-git-feature-analysis-questions-samuel-sows-projects.vercel.app');
    vi.stubEnv('VIGIE_PASSCODE','example');
    expect((await get(req())).status).toBe(401);
    vi.stubEnv('VIGIE_PASSCODE','');
    await get(req(''));
    expect(provider).not.toHaveBeenCalled();
    const result=await get(req());
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect((await result.json()).stations.CYUL.bulletins[0]).toEqual(av);
    provider.mockRejectedValueOnce(Error('display unavailable'));
    expect((await (await get(req())).json()).stations.CYUL.bulletins).toEqual([]);
  });
});
