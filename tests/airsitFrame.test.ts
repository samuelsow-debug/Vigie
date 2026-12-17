import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {airSitSites,referenceFor} from '../src/views/airSitRegistration';
import {forgetFrame,frameFit,framePoint,frameProposal,saveFrame} from '../src/views/airSitFrameFit';

describe('NC-AirSit integrated frame',()=>{
  const store=new Map<string,string>();
  beforeEach(()=>{
    store.clear();
    vi.stubGlobal('localStorage',{setItem:(k:string,v:string)=>store.set(k,v),getItem:(k:string)=>store.get(k),removeItem:(k:string)=>store.delete(k)});
  });
  afterEach(()=>vi.unstubAllGlobals());
  it('proposes CYUL and predicts the fourth pavement end',()=>{
    const ref=referenceFor('CYUL')!, p=frameProposal('CYUL');
    expect(p.kind).toBe('guide');
    expect(store.size).toBe(0);
    const fit=frameFit(ref,p.points)!;
    const fourth=framePoint(fit,ref.ends.find(x=>x.id==='06R')!);
    expect(Math.hypot(fourth.x-582,fourth.y-847)).toBeLessThan(6);
    expect(frameProposal('CYVR').points).toEqual([]);
  });
  it.each(airSitSites)('persists only reviewed points for %s',site=>{
    const ref=referenceFor(site)!;
    const x=Math.min(...ref.ends.map(p=>p.x)), y=Math.min(...ref.ends.map(p=>p.y));
    const k=650/Math.max(...ref.ends.map(p=>Math.max(p.x-x,p.y-y)));
    const points=ref.marks.map(p=>({x:165+(p.x-x)*k,y:295+(p.y-y)*k,id:'omit'}));
    expect(saveFrame(site,points)).toBe(true);
    expect(frameProposal(site)).toEqual({kind:'saved',points:points.map(({x,y})=>({x,y}))});
    expect([...store.values()][0]).not.toContain('omit');
    expect(frameProposal('ZZZZ').points.length).toBe(0);
    expect(forgetFrame(site)).toBe(true);
    expect(frameProposal(site).kind).not.toBe('saved');
  });
  it('refuses bad framing and storage data',()=>{
    const guide=frameProposal('CYUL').points;
    expect(saveFrame('CYUL',guide.map(p=>({...p,y:p.y-150})))).toBe(false);
    expect(saveFrame('CYUL',[guide[1],guide[0],guide[2]])).toBe(false);
    expect(saveFrame('CYUL',[guide[0],guide[1],guide[0]])).toBe(false);
    expect(saveFrame('CYUL',guide)).toBe(true);
    const [key]=store.keys();
    for(const raw of ['{','null',store.get(key)!.replace('06L','05L'),'[]','1'.repeat(1025)]) {
      store.set(key,raw);
      expect(frameProposal('CYUL').kind).toBe('guide');
    }
    vi.stubGlobal('localStorage',null);
    expect(frameProposal('CYUL').kind).toBe('guide');
    expect(saveFrame('CYUL',guide)).toBe(false);
  });
});
