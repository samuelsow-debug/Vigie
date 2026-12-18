import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {airSitSites,referenceFor,transform} from '../src/views/airSitRegistration';
import {forgetFrame,frameFit,framePoint,frameProposal,saveFrame} from '../src/views/airSitFrameFit';

describe('NC-AirSit integrated frame',()=>{
  const store=new Map<string,string>();
  const lastEmbedded=[{x:251,y:771},{x:927,y:456},{x:654,y:334}];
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
    expect(Math.hypot(fourth.x-580,fourth.y-842)).toBeLessThan(2);
    expect(frameProposal('CYVR').points).toEqual([]);
  });
  it.each([
    {preset:'external',original:[{x:255,y:780},{x:932,y:463},{x:655,y:345}]},
    {preset:'embedded',original:lastEmbedded},
  ])('offers a review of the old $preset CYUL preset without overwriting manual points',({original})=>{
    expect(saveFrame('CYUL',original)).toBe(true);
    const before=[...store.values()];
    const offered=frameProposal('CYUL');
    expect(offered.kind).toBe('guide');
    expect(offered.points).not.toEqual(original);
    expect([...store.values()]).toEqual(before);
    expect(saveFrame('CYUL',offered.points)).toBe(true);
    expect(frameProposal('CYUL')).toEqual({kind:'saved',points:offered.points});
    const adjusted=original.map((p,i)=>i===1?{...p,x:p.x+1}:p);
    expect(saveFrame('CYUL',adjusted)).toBe(true);
    expect(frameProposal('CYUL')).toEqual({kind:'saved',points:adjusted});
  });
  it('corrects both CYUL centrelines without rotating or rescaling the frame',()=>{
    const ref=referenceFor('CYUL')!, fit=frameFit(ref,frameProposal('CYUL').points)!;
    const prev=frameFit(ref,lastEmbedded)!;
    expect(fit.a).toBeCloseTo(prev.a,8);
    expect(fit.b).toBeCloseTo(prev.b,8);
    // In the 1152 × 1536 reference view the 976-unit crop spanned 920 px.
    // Compare the measured perpendicular offsets at both ends of each axis.
    const scale=(920/976)/Math.hypot(prev.a,prev.b);
    const shift=transform(fit.a*scale,fit.b*scale,{x:prev.src.x-fit.src.x,y:prev.src.y-fit.src.y});
    for(const [dx,dy,near,far] of [
      [380,-412,3.88,4.02], // 06L / 24R
      [339,-365,4.25,4.23], // 06R / 24L
    ]) {
      const across=(dx*shift.y-dy*shift.x)/Math.hypot(dx,dy);
      for(const offset of [near,far]) expect(Math.abs(offset+across)).toBeLessThan(.6);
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
