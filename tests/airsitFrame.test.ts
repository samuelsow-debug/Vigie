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
    expect(Math.hypot(fourth.x-577,fourth.y-838)).toBeLessThan(2);
    expect(frameProposal('CYVR').points).toEqual([]);
  });
  it('offers updated CYUL points for the original preset only and never silently saves',()=>{
    const original=[{x:255,y:780},{x:932,y:463},{x:655,y:345}];
    expect(saveFrame('CYUL',original)).toBe(true);
    const before=[...store.values()];
    const offered=frameProposal('CYUL');
    expect(offered.kind).toBe('guide');
    expect(offered.points).not.toEqual(original);
    expect([...store.values()]).toEqual(before);
    expect(saveFrame('CYUL',offered.points)).toBe(true);
    expect(frameProposal('CYUL')).toEqual({kind:'saved',points:offered.points});
    original[1].x+=1;
    expect(saveFrame('CYUL',original)).toBe(true);
    expect(frameProposal('CYUL')).toEqual({kind:'saved',points:original});
  });
  it('follows both CYUL centrelines near either end in the embedded reference view',()=>{
    const ref=referenceFor('CYUL')!, fit=frameFit(ref,frameProposal('CYUL').points)!;
    // Independent centreline samples in frame units. Compare across the axis,
    // since AirSit and Vigie can depict different pavement lengths.
    for(const [id,ax,ay,bx,by] of [
      ['06L',251.17,770.51,649.41,337.53], ['06R',576.84,837.54,928.47,455.27]
    ] as const) {
      const line=ref.lines.find(ends=>ends.some(e=>e.id===id))!;
      const dx=bx-ax,dy=by-ay;
      for(const end of line) {
        const p=framePoint(fit,end);
        expect(Math.abs(dx*(p.y-ay)-dy*(p.x-ax))/Math.hypot(dx,dy)).toBeLessThan(1);
      }
    }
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
