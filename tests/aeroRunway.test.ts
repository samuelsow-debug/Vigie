import { describe, expect, it } from 'vitest';
import { runwayFromDisplay } from '../server/aeroRunway';
import { fieldRows, parseFieldReport } from '../shared/airfield';

const now=Date.parse('2026-12-17T19:20:00Z');
const legend=['Operational','Not in Use','Not Applicable','Unknown'].map((label,i)=>({label,color:'rgb('+i+', 4, 3)'}));
const badge=(label:string,i:number)=>({label,color:legend[i]?.color ?? 'rgb(120, 120, 120)'});
const table=()=>({
  airport:'CYUL', updated:'2026-12-17 19:14Z', legend:legend.map(b=>({...b})),
  headers:['Runway','+/- Wind','Cross Wind','RVR A','RVR B','Light Setting','NAVAID Status'],
  rows:[
    {cells:['06L','','',"6000'+",'1200 ft','4',''],badges:[badge('LOC',1),badge('GP',1),badge('DME',0)]},
    {cells:['24R','','','<600','','3',''],badges:[badge('LOC',0),badge('GP',3),badge('DME',2)]},
    {cells:['06R','','','','','1',''],badges:[badge('LOC',0)]},
  ],
});
const read=(input:ReturnType<typeof table>)=>runwayFromDisplay('CYUL',input,now);
const empty={rvr:[],aids:[]};

describe('NC-AeroView runway display',()=>{
  it('maps two-channel tables by name and never treats light settings as RVR C',()=>{
    const {rvr,aids}=read(table());
    expect(rvr).toEqual([
      {runway:'06L',ft:['>6000','1200',null],observedAt:'2026-12-17T19:14:00Z'},
      {runway:'24R',ft:['<600',null,null],observedAt:'2026-12-17T19:14:00Z'},
    ]);
    expect(aids.map(a=>a.status)).toEqual([{LOC:'notInUse',GP:'notInUse',DME:'operational'},
      {LOC:'operational',GP:'unknown',DME:'notApplicable'},{LOC:'operational'}]);
  });
  it('preserves positions, including a report with only C and a malformed value on A',()=>{
    const data=table();
    data.headers.splice(3,0,'RVR C');
    for(const row of data.rows) row.cells.splice(3,0,'2200');
    data.rows[1].cells[4]='N/A';
    expect(read(data).rvr.map(r=>r.ft)).toEqual([['>6000','1200','2200'],[null,null,'2200'],[null,null,'2200']]);
    data.headers[3]='RVR B';
    expect(read(data).rvr[0].ft).toEqual(['>6000',null,null]);
  });
  it('ignores ambiguous, missing and misaligned ends, with no copying to the reciprocal end',()=>{
    const data=table();
    data.rows.push(data.rows[1]);
    data.rows[2].cells.pop();
    const valid=read(data);
    expect(valid.aids.map(a=>a.runway)).toEqual(['06L']);
    expect(valid.rvr.map(r=>r.runway)).toEqual(['06L']);
    data.headers[6]='Other';
    expect(read(data).aids).toEqual([]);
    expect(read(data).rvr).toEqual(valid.rvr);
  });
  it('decodes each badge independently against the rendered legend, without assuming a colour',()=>{
    const data=table();
    data.legend.reverse();
    data.rows[0].badges=[badge('DME',0),badge('GP',5),badge('LOC',1)];
    expect(read(data).aids[0].status).toEqual({LOC:'notInUse',GP:'unknown',DME:'operational'});
    data.rows[0].badges.push(badge('DME',1));
    expect(read(data).aids[0].status.DME).toBe('unknown');
    data.legend[0].color=data.legend[1].color;
    expect(read(data).aids[0].status.LOC).toBe('unknown');
    data.legend=[];
    expect(read(data).aids[1].status.LOC).toBe('unknown');
    expect(read(data).rvr).toHaveLength(2);
  });
  it.each([
    ['CYHZ','23',['RVR A','RVR B'],['>6000','1600',null]],
    ['CYYT','28',['RVR A','RVR B','RVR C'],['>6000','1600','1200']],
    ['CYOW','07',['RVR A'],['>6000',null,null]],
    ['CYWG','36',['RVR A','RVR B'],['>6000','1600',null]],
    ['CYEG','02',['RVR A'],['>6000',null,null]],
  ] as [string,string,string[],(string|null)[]][])('reads only labelled channels and known ends at %s',(id,end,channels,ft)=>{
    const sample=table();
    sample.airport=id;
    sample.headers=['Runway','+/- Wind','Cross Wind', ...channels,'Light Setting','NAVAID Status'];
    const row={cells:[end,'+6kts','2kts',...["6000'+",'1600','1200'].slice(0,channels.length),'3',''],badges:[badge('LOC',0)]};
    sample.rows=[row,{...row,cells:['06L',...row.cells.slice(1)]}];
    const {rvr,aids}=runwayFromDisplay(id,sample,now);
    expect(rvr).toEqual([{runway:end,ft,observedAt:'2026-12-17T19:14:00Z'}]);
    expect(aids.map(a=>a.runway)).toEqual([end]);
  });
  it('requires a supported airport and a valid runway clock',()=>{
    expect(runwayFromDisplay('CYVR',table(),now)).toEqual(empty);
    expect(runwayFromDisplay('CYHZ',{...table(),airport:'CYHZ'},now)).toEqual(empty);
    expect(runwayFromDisplay('CYUL',null,now)).toEqual(empty);
    for (const updated of ['','2026-12-17 19:21Z','2026-12-17 19:14','2026-02-30 19:14Z']) {
      expect(read({...table(),updated})).toEqual(empty);
    }
  });
  it('hides an expired table on both data types independently of the wind clock',()=>{
    const result=read({...table(),updated:'2026-12-17 19:10Z'});
    const report=parseFieldReport({icao:'CYUL',...result,winds:[{station:'Test',runways:['06L'],from:230,
      speedKt:11,observedAt:'2026-12-17T19:19:00Z',reference:'M'}]},'CYUL');
    expect(fieldRows(report,['06L'],[],['06L'],now)[0]).toMatchObject({rvr:null,aids:null,rvrOld:true,aidsOld:true,wind:{speedKt:11}});
  });
});
