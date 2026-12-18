import {describe,it,expect} from 'vitest';
import type {DemandAirport} from '../shared/aadc';
import {blankRow,briefNotes,checkSheet,compare,csv,day,interval,parseSheet,type Sheet} from '../src/cpt';

const en=(a:string,_b:string)=>a;
const now=Date.parse('2026-02-01T11:45:00Z');
const row=(plan:string,fromZ:string,untilZ:string,dep='45')=>({
  ...blankRow(),plan,fromZ,untilZ,mode:'Test',aar:'39',dep,arrRwy:'06L/06R',depRwy:'06R'
});
const sheet:Sheet={date:day(now),rows:[row('A','1130','1200'),row('B','1300','1430'),row('C','1430','1900','32')]};
const start=Date.parse('2026-02-01T14:00:00Z');
const feed={
  rates:[{start:new Date(start).toISOString(),aar:44}],defaultAar:77,
  buckets:[0,1,2,3].map(i=>({start:new Date(start+i*900000).toISOString(),total:10+i})),
} as DemandAirport;
describe('CPT comparisons',()=>{
  it('preserves gaps and half hours while keeping the original published rate intact',()=>{
    const w=checkSheet(sheet,en).windows;
    expect(w.map(interval)).toEqual(['1130–1200Z','1200–1300Z','1300–1430Z','1430–1900Z']);
    const original=JSON.stringify(feed);
    const rows=compare(w,feed,[{start,plan:38}],now);
    expect(rows[1]).toMatchObject({fsm:null,vigie:null,demand:null,capacity:null});
    expect(rows[3]).toMatchObject({fsm:44,vigie:38,demand:21,capacity:19.5});
    expect(rows[4]).toMatchObject({fsm:44,vigie:38,demand:25,capacity:19.5});
    expect(rows[4].row?.dep).toBe('32');
    expect(JSON.stringify(feed)).toEqual(original);
  });
  it('keeps partial, missing or duplicate bins unknown, and treats zero as a valid plan',()=>{
    const w=checkSheet({...sheet,rows:[{...row('A','1400','1500'),aar:'0'}]},en).windows;
    const incomplete={...feed,buckets:feed.buckets.slice(0,3)};
    expect(compare(w,incomplete,[],now)[0]).toMatchObject({capacity:0,demand:null});
    expect(compare(w,{...feed,buckets:[...incomplete.buckets,feed.buckets[0]]},[],now)[0].demand).toBeNull();
    expect(compare([{...w[0],from:start+60000}],feed,[],now)[0].demand).toBeNull();
    expect(compare(w,null,[],now)[0]).toMatchObject({fsm:null,vigie:null,demand:null});
  });
  it('validates dates, ordering, ranges, duplicate intervals, runway text and formula input',()=>{
    for(const bad of [{fromZ:'1460'},{untilZ:'1130'},{aar:''},{dep:'-1'},{dep:'NaN'},{plan:'=BAD'},{arrRwy:'00'}])
      expect(checkSheet({...sheet,rows:[{...sheet.rows[0],...bad}]},en).error).toBeTruthy();
    expect(checkSheet({...sheet,date:'2026-02-30'},en).error).toBeTruthy();
    expect(checkSheet({...sheet,rows:[...sheet.rows,sheet.rows[1]]},en).error).toContain('overlap');
    const end=checkSheet({...sheet,rows:[row('X','2345','2400')]},en).windows[0];
    expect(interval(end)).toBe('2345–2400Z');
  });
  it('round trips the table with no implicit review, rejecting cross-airport and mixed dates',()=>{
    const data=csv('CYUL',{...sheet,reviewed:now});
    expect(parseSheet(data,'CYUL',en)).toEqual(sheet);
    expect(parseSheet(data.replaceAll(',','\t'),'CYUL',en)).toEqual(sheet);
    expect(()=>parseSheet(data,'CYYZ',en)).toThrow();
    expect(()=>parseSheet(data.replace(sheet.date,'2026-02-02'),'CYUL',en)).toThrow();
  });
  it('only offers the appropriate reviewed periods for each briefing',()=>{
    expect(briefNotes('CYUL',sheet,now,en)).toBe('');
    const s={...sheet,reviewed:now};
    const east=briefNotes('CYUL',s,now+3600000,en);
    expect(east).toContain('1200–1300Z · No CPT entry');
    expect(east).not.toContain('1130–1200Z');
    const national=briefNotes('CYUL',s,now+4*3600000,en);
    expect(national).toContain('DEP 32 (-13/h');
    expect(national).not.toContain('1300–1430Z');
    expect(briefNotes('CYUL',s,now+9*3600000,en)).toBe('');
    expect(briefNotes('CYUL',s,now+24*3600000,en)).toBe('');
  });
});
