import { describe,it,expect,vi,afterEach } from 'vitest';
import { windFromDisplay } from '../server/aeroWind';
import { useAeroView, handleWx } from '../server/airfieldWeather';
import { sessionToken } from '../server/http';
import { arrivalWinds, fieldRows, trueWind } from '../shared/airfield';

const now=Date.parse('2026-12-17T17:58:00Z');
const rows=[['Runway','+/- Wind','Cross Wind'],['05','-3kts G-8kts','4kts G10kts'],['23','+3kts G+8kts','4kts G10kts'],
  ['06L','+2kts G6kts','5kts G12kts'],['15R','','4kts'],['17L','-2kts G-3kts','3kts G9kts'],['17R','',''],
  ['11','',''],['35L','',''],['08L','',''],['08R','',''],['26R','',''],['26L','',''],['24L','','']];
const source=(icao:string,notes:string[]=[])=>['NC-Aeroview - '+icao,icao+' - Test Airport','180° 05kts G13kts','Altimeter: 30.19',
  'Wind Data Last Updated at 2026-12-17 17:56Z','Altimeter and Runway Data Last Updated at 2026-12-17 17:49Z',
  'ATIS Message','Last Updated 2026-12-17 17:54Z',...notes].join('\n');
const prefers=(ends:string,label:string)=>'Please note, for runway '+ends+' the preferred wind is the '+label+' wind. (please see tab above)';
const north=source('CYYZ',[prefers('06L/R, 24L/R and 33L/R,','South field')]);
const south=source('CYYZ',[prefers('05, 15L/R and 23,','North field')]);
const wind=(s='North field',text=north)=>windFromDisplay('CYYZ',s,text,rows,now);

describe('NC-AeroView wind display',()=>{
  it('uses the magnetic rose and wind timestamp, rounds only when displaying, and includes reported gusts',()=>{
    const w=wind()!;
    expect(w).toMatchObject({from:180,reference:'M',speedKt:5,gustKt:13,observedAt:'2026-12-17T17:56:00Z',runways:['05','15R','23']});
    expect(trueWind(w,-10)?.dir).toBe(170);
    expect(w.peaks?.['05']).toEqual({crossKt:10,tailKt:8});
    expect(w.peaks?.['23']).toEqual({crossKt:10,tailKt:0});
    expect(w.peaks?.['15R']).toEqual({crossKt:null,tailKt:null});
    expect(w.peaks?.['06L']).toBeUndefined();
  });
  it('keeps separate fields on parallel or intersecting arrivals with individual METAR fallback',()=>{
    const w1=wind()!,w2=wind('South field',south)!;
    const ends=['05','06L','24L','23','33L'];
    const report={icao:'CYYZ',winds:[w1,w2],aids:[],rvr:[]};
    const mapped=fieldRows(report,ends,[],ends,now);
    const groups=arrivalWinds(ends,mapped,-10,null);
    expect(groups.map(g=>[g.wind?.station,g.runways])).toEqual([['North field',['05','23']],['South field',['06L','24L']],[undefined,['33L']]]);
    expect(arrivalWinds(ends,mapped,-10,'2026-12-17T17:57:00Z')).toEqual([{runways:ends,wind:null}]);
  });
  it('checks each hub and keeps single-field observations limited to listed ends',()=>{
    expect(windFromDisplay('CYYC','North field',source('CYYC',[prefers('08, 11, 26, 29, and 35L/R,','South field')]),rows,now)?.runways).toEqual(['17L','17R']);
    expect(windFromDisplay('CYYC','South field',source('CYYC',[prefers('17L/R,','North field')]),rows,now)?.runways).toEqual(['11','35L']);
    expect(windFromDisplay('CYVR','RWY 26R',source('CYVR',[prefers('08L','Rwy 08L'),prefers('08R, 13, 26L, and 31,','South field')]),rows,now)?.runways).toEqual(['26R']);
    expect(windFromDisplay('CYVR','South field',source('CYVR',[prefers('08L','Rwy 08L'),prefers('26R','Rwy 26R')]),rows,now)?.runways).toEqual(['08R','26L']);
    expect(windFromDisplay('CYUL','CYUL',source('CYUL').replace('180° 05kts G13kts','CALM'),rows,now)).toMatchObject({speedKt:0,runways:['06L','24L']});
  });
  it.each([
    ['CYHZ',['05','14','23','32']],['CYYT',['10','16','28','34']],
    ['CYWG',['13','18','31','36']],['CYOW',['04','07','14','22','25','32']],['CYEG',['02','12','20','30']],
  ] as [string,string[]][])('uses a single magnetic field wind for %s, including the gust', (id,ends)=>{
    const display=[rows[0],...ends.map(end=>[end,'-4kts G-8kts','3kts G10kts']),['09','+1kts','1kts']];
    const w=windFromDisplay(id,id,source(id),display,now);
    expect(w).toMatchObject({station:id,reference:'M',from:180,speedKt:5,gustKt:13,runways:ends});
    expect(w?.peaks?.[ends[0]]).toEqual({crossKt:10,tailKt:8});
    expect(windFromDisplay(id,id,source('CYYZ'),display,now)).toBeNull();
    expect(windFromDisplay(id,id,source(id,[prefers('09,','North field')]),display,now)).toBeNull();
  });
  it('rejects wrong stations, changed assignments, timestamps, malformed gusts and missing readings',()=>{
    for (const text of [south,north.replace('06L/R','06R'),north.replace('17:56Z','17:52Z'),north.replace('17:56Z','18:02Z'),
      north.replace('Wind Data','Extra'),north.replace('G13','G01'),north.replaceAll('CYYZ','CYVR')]) expect(wind('North field',text)).toBeNull();
    expect(wind('South field',south.replace('180° 05kts G13kts','VRB 04kts'))?.from).toBe('VRB');
  });
});
describe('AeroView deployment scope',()=>{
  const live=new URL('https://vigieaero.ca/api/wx?what=airfield&ids=CYYZ');
  const preview='vigie-git-feature-airfield-observations-samuel-sows-projects.vercel.app';
  function production() {
    vi.stubEnv('VERCEL_ENV','production');
    vi.stubEnv('VIGIE_AIRFIELD_URL','');
    vi.stubEnv('VIGIE_AEROVIEW_DISABLED','');
    vi.stubEnv('VIGIE_PASSCODE','test-scope');
  }
  afterEach(()=>{vi.unstubAllEnvs();});
  it('limits production to the protected site and respects an explicit provider and the off switch',()=>{
    production();
    expect(useAeroView(live)).toBe(true);
    expect(useAeroView(new URL('https://www.vigieaero.ca'))).toBe(true);
    for (const url of ['https://unrelated.vercel.app','https://vigieaero.ca.example.org','http://vigieaero.ca']) {
      expect(useAeroView(new URL(url))).toBe(false);
    }
    vi.stubEnv('VIGIE_AIRFIELD_URL','https://feed.example.org/{icao}');
    expect(useAeroView(live)).toBe(false);
    vi.stubEnv('VIGIE_AIRFIELD_URL','');
    vi.stubEnv('VIGIE_AEROVIEW_DISABLED','1');
    expect(useAeroView(live)).toBe(false);
  });
  it('never reads from an unprotected site or an unrelated deployment',async()=>{
    production();
    vi.stubEnv('VIGIE_PASSCODE','');
    expect(useAeroView(live)).toBe(false);
    expect(await (await handleWx(new Request(live))).json()).toEqual({configured:false,airports:{}});
    vi.stubEnv('VERCEL_ENV','development');
    vi.stubEnv('VIGIE_PASSCODE','test-scope');
    expect(useAeroView(live)).toBe(false);
    vi.stubEnv('VERCEL_ENV','preview');
    vi.stubEnv('VERCEL_BRANCH_URL','unrelated.vercel.app');
    expect(useAeroView(live)).toBe(false);
    vi.stubEnv('VERCEL_BRANCH_URL','vigie-git-feature-analysis-questions-samuel-sows-projects.vercel.app');
    expect(useAeroView(live)).toBe(true);
    vi.stubEnv('VERCEL_BRANCH_URL',preview);
    expect(useAeroView(new URL('https://'+preview))).toBe(true);
    expect((await handleWx(new Request(live))).status).toBe(401);
  });
  it('guards even cached observations and returns no data for unsupported airports',async()=>{
    production();
    for (const cookie of ['', 'vigie_session='+'0'.repeat(64)]) {
      const response=await handleWx(new Request(live,{headers:{cookie}}));
      expect(response.status).toBe(401);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
    const cookie='vigie_session='+await sessionToken('test-scope');
    const response=await handleWx(new Request(live.href.replace('CYYZ','CYQM,CYLW'),{headers:{cookie}}));
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({aeroView:true,configured:false,airports:{}});
  });
});
