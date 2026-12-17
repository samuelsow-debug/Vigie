import { describe,expect,it } from 'vitest';
import { referenceFor, airSitSites, type XY } from '../src/views/airSitRegistration';
import { detectRunways } from '../src/views/airSitDetect';

function draw(grey:Uint8Array, w:number,h:number,a:XY,b:XY,radius:number,value:number) {
  const dx=b.x-a.x,dy=b.y-a.y;
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const t=((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy);
    if (t>=0 && t<=1 && Math.abs((x-a.x)*dy-(y-a.y)*dx)<radius*Math.hypot(dx,dy))
      grey[y*w+x]=value;
  }
}

function field(site:string,light=false) {
  const ref=referenceFor(site)!;
  const w=920,h=640;
  const grey=new Uint8Array(w*h).fill(light?220:36);
  const left=Math.min(...ref.ends.map(p=>p.x)), top=Math.min(...ref.ends.map(p=>p.y));
  const k=422/Math.max(...ref.ends.map(p=>Math.max(p.x-left,p.y-top)));
  const px=(p:XY)=>({x:190+(p.x-left)*k,y:162+(p.y-top)*k});
  for (const [a,b] of ref.lines) draw(grey,w,h,px(a),px(b),3.2,light?55:140);
  return {grey,w,h,expected:ref.marks.map(px)};
}

describe('AirSit runway proposals',()=>{
  it.each(airSitSites)('finds the north-up layout of %s',site=>{
    const {grey,w,h,expected}=field(site);
    const marks=detectRunways(site,grey,w,h);
    expect(marks).not.toBeNull();
    for(const [i,p] of marks!.entries()) expect(Math.hypot(p.x-expected[i].x,p.y-expected[i].y)).toBeLessThan(4);
  });
  it('separates nearby bright labels from the end of pavement',()=>{
    const {grey,w,h,expected}=field('CYYT');
    const p=expected[2];
    draw(grey,w,h,{x:p.x+4,y:p.y},{x:p.x+17,y:p.y-1},3,248);
    const last=detectRunways('CYYT',grey,w,h)![2];
    expect(Math.hypot(last.x-p.x,last.y-p.y)).toBeLessThan(4);
  });
  it('also finds dark runways on a light background',()=>{
    const {grey,w,h}=field('CYUL',true);
    expect(detectRunways('CYUL',grey,w,h)).toHaveLength(3);
  });
  it('rejects other airports, an incomplete scene and a blank image',()=>{
    const {grey,w,h}=field('CYUL');
    for (const site of airSitSites) if(site!=='CYUL') expect(detectRunways(site,grey,w,h)).toBeNull();
    grey.fill(36,300*w);
    expect(detectRunways('CYUL',grey,w,h)).toBeNull();
    expect(detectRunways('CYUL',grey.fill(0),w,h)).toBeNull();
  });
});
