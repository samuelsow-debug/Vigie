import { describe, expect, it } from 'vitest';
import { parseMetar } from '../shared/metar';
import { parseTaf } from '../shared/taf';
import type { Summary } from '../src/overview';
import { confidence, type WxRecord } from '../src/shift/confidence';

const at = (hhmm:string) => Date.parse('2026-12-18T'+hhmm+':00Z');
const now = at('14:20');
const ref = new Date(now);
const vfr = '24012KT P6SM SCT040';
const low = '24012KT 2SM -SN OVC008';
const metar = (body:string, stamp='181400') => 'SPECI CYYZ '+stamp+'Z '+body+' M02/M03 A2978';
const taf = (body:string, stamp='181140') => 'TAF CYYZ '+stamp+'Z 1812/1912 '+body;
function row(current:string, forecast:string, history:string[] = []) {
  const recent = history.map(raw=>({raw,time:parseMetar(raw,ref)!.time,source:'awc'}));
  return { v: {icao:'CYYZ', wx:{ recent }, metar:parseMetar(current,ref), taf:parseTaf(forecast,ref) },
    missing:[], old:[] } as unknown as Summary;
}
const sample = (taf:string, metar='', id='CYYZ', stamp='13:05'): WxRecord => ({taf,metar,id,at:at(stamp)});

describe('Observation versus previously issued forecast',()=>{
  it('compares the prevailing segment at observation time instead of the current segment',()=>{
    const r = row(metar(vfr),taf(vfr+' FM181415 '+low));
    expect(confidence(r,now)).toMatchObject({state:'aligned',obs:'VFR',forecast:'VFR'});
    r.v.metar = parseMetar(metar(vfr,'181415'),ref);
    expect(confidence(r,now)).toMatchObject({state:'better',obs:'VFR',forecast:'IFR'});
  });

  it('does not validate an observation with a later TAF or a same-minute amendment',()=>{
    for (const stamp of ['181400','181415']) {
      const r = row(metar(low),taf(low,stamp));
      expect(confidence(r,now)).toMatchObject({state:'missing',forecast:null});
      const archive = [sample(taf(vfr)),sample(taf(low),'','CYUL')];
      expect(confidence(r,now,archive)).toMatchObject({state:'worse',forecast:'VFR',archived:true,
        issued:'2026-12-18T11:40:00.000Z'});
    }
  });

  it('reports early deterioration only when consecutive reports document the shift',()=>{
    const t = taf(vfr+' FM181430 '+low);
    expect(confidence(row(metar(low),t),now).state).toBe('worse');
    expect(confidence(row(metar(low),t,[metar(low,'181300')]),now).state).toBe('worse');
    const check = confidence(row(metar(low),t,[metar(vfr,'181300')]),now);
    expect(check).toMatchObject({state:'early',changeAt:at('14:30')});
    expect(check.trend.map(m=>m.cat)).toEqual(['VFR','IFR']);
  });

  it('does not infer onset from a different driver or a distant transition',()=>{
    const check = (next:string)=>confidence(row(metar('25004KT 10SM BKN007'),taf(vfr+next),[metar(vfr,'181300')]),now);
    expect(check(' FM181500 24012KT 2SM -SN SCT030').state).toBe('worse');
    expect(check(' FM182200 '+low).state).toBe('worse');
  });

  it('distinguishes an unmet improvement from an active BECMG window',()=>{
    const t = taf(low+' BECMG 1813/1815 P6SM NSW SCT050');
    expect(confidence(row(metar(low),t,[metar(low,'181230')]),now)).toMatchObject({state:'transition',transition:'1300Z–1500Z'});
    const late = confidence(row(metar(low,'181515'),t,[metar(low)]),at('15:20'));
    expect(late).toMatchObject({state:'late',changeAt:at('15:00')});
    const earlyFM = taf(low+' FM181345 '+vfr);
    expect(confidence(row(metar(low),earlyFM),now).state).toBe('worse');
    expect(confidence(row(metar(low),earlyFM,[metar(low,'181300')]),now)).toMatchObject({state:'late',changeAt:at('13:45')});
  });

  it('reports matching explicitly stated elements for active temporary and probabilistic groups',()=>{
    for (const group of ['TEMPO','PROB40','PROB30 TEMPO']) {
      const t = taf(vfr+' '+group+' 1814/1816 2SM -SN OVC009');
      const check = confidence(row(metar(low),t),now);
      expect(check).toMatchObject({state:'conditional',obs:'IFR',forecast:'VFR'});
      expect(check.matches).toEqual([{group:group+' 1400Z–1600Z',cues:['VIS IFR','CIG IFR','-SN'],explains:true}]);
    }
    const wxOnly = confidence(row(metar('24012KT 10SM -SN SCT040'),taf(vfr+' TEMPO 1813/1816 -SN')),now);
    expect(wxOnly).toMatchObject({state:'conditional',matches:[{cues:['-SN'],explains:false}]});
  });

  it('cannot attribute a category difference to a wind-only, partial or expired group',()=>{
    for (const group of ['TEMPO 1813/1816 22014KT','TEMPO 1813/1816 -SN','PROB40 1813/1814 2SM -SN OVC007']) {
      const check = confidence(row(metar(low),taf(vfr+' '+group)),now);
      expect(check.state).toBe('worse');
    }
    const different = confidence(row(metar('25020KT 2SM BR BKN020'),taf(low)),now);
    expect(different.state).toBe('different');
  });

  it('flags wind or gust threshold crossings separately from the category',()=>{
    const m = metar('24012G32KT 10SM SCT040');
    expect(confidence(row(m,taf(vfr)),now)).toMatchObject({state:'different',windCrossing:{observed:32,expected:12}});
    expect(confidence(row(m,taf(vfr+' TEMPO 1813/1816 23020G30KT')),now))
      .toMatchObject({state:'conditional',matches:[{cues:['≥25 KT']}]});
    expect(confidence(row(metar('/////KT 10SM SCT040'),taf(vfr)),now).windCrossing).toBeNull();
  });

  it('does not resolve an incomplete category as VFR',()=>{
    for (const m of ['24012KT P6SM','24012KT P6SM BKN///','24012KT ////SM OVC004','24012KT P6SM VV///']) {
      expect(confidence(row(metar(m),taf(vfr)),now).state).toBe('missing');
    }
    expect(confidence(row(metar('27010KT CAVOK'),taf('27010KT CAVOK')),now).state).toBe('aligned');
  });

  it('omits untrusted reports, out-of-validity, stale, cancelled and mismatched stations',()=>{
    const r = row(metar(low),taf(vfr));
    for (const id of ['TAF','METAR']) {
      expect(confidence({...r,old:[id]},now).state).toBe('missing');
      expect(confidence({...r,missing:[id]},now).state).toBe('missing');
    }
    expect(confidence(row(metar(vfr,'181410'),taf(vfr)),at('14:01')).state).toBe('missing');
    expect(confidence(row(metar(vfr),taf('CNL')),now,[sample(taf(vfr))]).state).toBe('missing');
    expect(confidence(row(metar(vfr),taf(vfr).replace('1812/1912','1815/1915')),now).state).toBe('missing');
    expect(confidence(row(metar(vfr),taf(vfr).replace('CYYZ','CYUL')),now).state).toBe('missing');
    r.v.metarStale=true;
    expect(confidence(r,now)).toMatchObject({state:'missing',trend:[]});
    expect(confidence(undefined,now).state).toBe('missing');
  });
});

describe('Weather history',()=>{
  it('deduplicates observations by time with source precedence and ignores unrelated archives',()=>{
    const r = row(metar(low),taf(vfr),[metar(vfr,'181300'),metar(low,'181300'),metar(low),metar(vfr,'181430')]);
    const archive = [sample('',metar(low,'181300')),sample('',metar(low,'181200')),sample('',metar(vfr,'181210'),'CYVR'),
      sample('',metar(vfr,'181230'),'CYYZ','15:20'),sample('',metar(vfr,'180100'))];
    expect(confidence(r,now,archive).trend.map(m=>m.cat)).toEqual(['IFR','VFR','IFR']);
  });

  it('uses common valid times when comparing runs and detects the first exact minute change',()=>{
    const history=[sample(taf(vfr+' FM181613 '+low)),sample('TAF XXX'),sample(taf(low,'180940'))];
    const r = row(metar(vfr),taf(vfr+' FM181635 '+low,'181340'));
    const check = confidence(r,now,history);
    expect(check.revision).toMatchObject({old:'2026-12-18T11:40:00.000Z',from:at('16:13'),to:at('16:35')});
    expect(check.revision?.before).toContain('IFR');
    expect(check.revision?.after).toContain('VFR');
  });

  it('tracks conditional revisions even if the prevailing category has not changed',()=>{
    const history=[sample(taf(vfr+' PROB30 1816/1817 1SM SN VV006'))];
    const r = row(metar(vfr),taf(vfr+' PROB40 1816/1817 1SM SN VV006','181340'));
    const check = confidence(r,now,history);
    expect(check.revision?.before).toContain('PROB30');
    expect(check.revision?.after).toContain('PROB40');
  });

  it('never treats a fresh issue header as a forecast change or compares non-overlapping periods',()=>{
    const r = row(metar(vfr),taf(vfr,'181340'));
    expect(confidence(r,now,[sample(taf(vfr))]).revision).toMatchObject({before:'',after:''});
    expect(confidence(r,now,[sample(taf(vfr).replace('1812/1912','1812/1814'))]).revision).toBeNull();
    expect(confidence(r,now,[sample(taf(vfr,'181340'))]).revision).toBeNull();
    expect(confidence(r,now,[sample(taf(vfr).replace('CYYZ','CYUL'))]).revision).toBeNull();
  });
});
