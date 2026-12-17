import { describe,expect,it } from 'vitest';
import { airSitSites, matchingPatches, referenceFor, registerImage, transform } from '../src/views/airSitRegistration';

describe('AirSit image overlay',()=>{
  it.each(airSitSites)('matches three distinct ends and predicts another end at %s',site=>{
    const {marks,ends}=referenceFor(site)!;
    const left=Math.min(...ends.map(p=>p.x)), top=Math.min(...ends.map(p=>p.y));
    const k=450/Math.max(...ends.map(p=>Math.max(p.x-left,p.y-top)));
    const px=({x,y}:{x:number;y:number})=>({x:Math.round(210+(x-left)*k),y:Math.round(240+(y-top)*k)});
    const fit=registerImage(marks,marks.map(px),1200,800)!;
    expect(new Set(marks.map(p=>p.id)).size).toBe(3);
    const other=ends.find(p=>!marks.includes(p))!;
    const pt=px(other);
    const pred=transform(fit.a,fit.b,{x:pt.x-fit.src.x,y:pt.y-fit.src.y});
    expect(k*Math.hypot(pred.x+fit.dst.x-other.x,pred.y+fit.dst.y-other.y)).toBeLessThan(2);
  });
  it('refuses insufficient control points, wrong direction, tiny, rotated and displaced references',()=>{
    const {marks}=referenceFor('CYUL')!;
    const p=[{x:140,y:308},{x:469,y:155},{x:335,y:95}];
    expect(registerImage(marks,p,640,360)).toBeTruthy();
    for (const pts of [p.slice(0,2),[p[1],p[0],p[2]],[p[0],p[0],p[2]], [p[0],p[1],{x:338,y:121}],
        p.map(({x,y})=>({x:x/4+100,y:y/4+100})),p.map(({x,y})=>({x:500-y,y:x/2+95})),
        [p[0],p[1],{x:NaN,y:85}], [p[0],p[1],{x:334,y:54}]]){
      expect(registerImage(marks,pts,640,360)).toBeNull();
    }
    expect(referenceFor('ZZZZ')).toBeNull();
  });
  it('requires texture, allows an occluded point and rejects drift of two landmarks',()=>{
    const a=Uint8Array.from({length:1600},(_,i)=>i%5?80:232);
    const b=Uint8Array.from({length:1600},(_,i)=>(i+2)%5?80:232);
    const blank=new Uint8Array(1600);
    expect(matchingPatches([blank,blank,blank],[blank,blank,blank])).toBe(false);
    expect(matchingPatches([a,a,a],[b,a,a])).toBe(true);
    expect(matchingPatches([a,a,a],[b,a,a],3)).toBe(false);
    expect(matchingPatches([a,a,a],[blank,blank,blank].map(p=>p.fill(80)))).toBe(false);
    expect(matchingPatches([a,a,a],[a,b,b])).toBe(false);
  });
});
