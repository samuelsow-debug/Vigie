import { describe,it,expect,vi,afterEach,beforeEach } from 'vitest';
import { saveProfile, restoredPoints, getProfile, forgetProfile } from '../src/views/airSitProfile';
import { airSitSites, referenceFor } from '../src/views/airSitRegistration';

const samples=[1,2,3].map(k=>Uint8Array.from({length:1600},(_,i)=>i%7<k?150:40));
function points(site:string){
  const {marks}=referenceFor(site)!;
  const left=Math.min(...marks.map(p=>p.x)), top=Math.min(...marks.map(p=>p.y));
  const k=490/Math.max(...marks.map(p=>Math.max(p.x-left,p.y-top)));
  return marks.map(p=>({x:195+(p.x-left)*k,y:244+(p.y-top)*k}));
}
const storage=new Map<string,string>();
beforeEach(()=>{
  storage.clear();
  vi.stubGlobal('localStorage',{
    getItem:(key:string)=>storage.get(key)??null,
    setItem:(key:string,value:string)=>storage.set(key,value),
    removeItem:(key:string)=>storage.delete(key),
  });
});
afterEach(()=>vi.unstubAllGlobals());

describe('Local alignment memory',()=>{
  it('round-trips all nine sites independently and forgets one at a time',()=>{
    for (const site of airSitSites) expect(saveProfile(site,1280,800,points(site),samples)).toBe(true);
    expect(storage.size).toBe(9);
    for (const site of airSitSites){
      const profile=getProfile(site)!;
      const actual=restoredPoints(profile,1280,800,()=>samples)!;
      expect(actual).toHaveLength(3);
      points(site).forEach(({x,y},i)=>{
        expect(actual[i].x).toBeCloseTo(x);
        expect(actual[i].y).toBeCloseTo(y);
      });
      expect(forgetProfile(site)).toBe(true);
      expect(getProfile(site)).toBeNull();
    }
  });
  it('needs three matching signatures and checks the scaled image',()=>{
    const saved=points('CYUL');
    saveProfile('CYUL',1280,800,saved,samples);
    const p=getProfile('CYUL')!;
    const blank=new Uint8Array(1600);
    expect(restoredPoints(p,1280,800,()=>[samples[0],samples[1],blank])).toBeNull();
    expect(restoredPoints(p,1280,800,()=>samples.slice().reverse())).toBeNull();
    expect(restoredPoints(p,1920,1200,pts=>Math.abs(pts[0].x-saved[0].x*1.5)<.1?samples:[blank,blank,blank])).toHaveLength(3);
  });
  it('ignores invalid, incompatible and cross-site entries',()=>{
    saveProfile('CYUL',1280,800,points('CYUL'),samples);
    const [[key,raw]]=storage;
    storage.set(key.replace('CYUL','CYOW'),raw);
    expect(getProfile('CYOW')).toBeNull();
    for(const value of ['{',raw.replace('06L','99R'),raw.replace('1280','0'),'x'.repeat(5000)]){
      storage.set(key,value);
      expect(getProfile('CYUL')).toBeNull();
    }
  });
  it('leaves manual use available when browser storage is blocked',()=>{
    vi.stubGlobal('localStorage',undefined);
    expect(saveProfile('CYUL',1280,800,points('CYUL'),samples)).toBe(false);
    expect(getProfile('CYUL')).toBeNull();
    expect(forgetProfile('CYUL')).toBe(false);
  });
});
