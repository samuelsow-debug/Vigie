import { afterEach,describe,expect,it,vi } from 'vitest';
import { detectSnapshot, snapshotFrame } from '../src/views/airSitSnapshot';
import { referenceFor, type XY } from '../src/views/airSitRegistration';

const corners=[[24,192],[1076,192],[24,1040],[1076,1040]];
function shot(k=1,x=35,y=65,points=corners,border=true) {
  const w=Math.ceil(1100*k+100),h=Math.ceil(1088*k+100),data=new Uint8ClampedArray(w*h*4).fill(255);
  for(const [px,py] of points) {
    for(let j=Math.round(y+(py-11)*k);j<Math.round(y+(py+11)*k);j++)
      for(let i=Math.round(x+(px-11)*k);i<Math.round(x+(px+11)*k);i++) {
        const inside=Math.abs(i+.5-x-px*k)<8*k && Math.abs(j+.5-y-py*k)<8*k;
        if(inside || border) data.set(inside?[233,13,168,255]:[6,4,8,255],4*(j*w+i));
      }
  }
  return {data,w,h,find:()=>snapshotFrame(data,w,h)};
}

afterEach(()=>vi.unstubAllGlobals());

describe('Local NC-AirSit screenshot',()=>{
  it.each([.32,.51,.83,1,1.7])('recovers an offset frame at scale %s',k=>{
    const frame=shot(k).find()!;
    expect(Math.abs(frame.x-35)).toBeLessThan(.85);
    expect(Math.abs(frame.y-65)).toBeLessThan(.85);
    expect(Math.abs(frame.scale-k)).toBeLessThan(.001);
  });
  it('rejects missing, skewed, duplicated, unbordered and cropped sets',()=>{
    expect(shot(.6,35,65,corners.slice(0,3)).find()).toBeNull();
    expect(shot(.6,35,65,[...corners.slice(0,3),[1076,1060]]).find()).toBeNull();
    expect(shot(.6,35,65,[...corners,[440,300]]).find()).toBeNull();
    expect(shot(.6,35,65,corners,false).find()).toBeNull();
    expect(shot(.6,35,-25).find()).toBeNull(); // even though all four fiducials are visible
  });
  it('refuses invalid or oversized input before bitmap decoding',async()=>{
    const create=vi.fn(); vi.stubGlobal('createImageBitmap',create);
    const png=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,20,0,0,0,20,0]);
    for(const input of [new File([png],'large.png',{type:'image/png'}),new File(['<svg/>'],'fake.png',{type:'image/png'}),
      new File([png],'bad.jpg',{type:'image/jpeg'}),new File([],'empty.webp')])
      expect(await detectSnapshot(input,'CYUL')).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });
  it('returns only validated landmark coordinates and frees the decoded pixels',async()=>{
    const raw=shot(),ref=referenceFor('CYUL')!;
    const left=Math.min(...ref.ends.map(p=>p.x)),top=Math.min(...ref.ends.map(p=>p.y));
    const k=600/Math.max(...ref.ends.map(p=>Math.max(p.x-left,p.y-top)));
    const loc=(p:XY)=>({x:190+(p.x-left)*k,y:275+(p.y-top)*k});
    const field=(w:number,h:number)=>{
      const data=new Uint8ClampedArray(w*h*4).fill(36);
      for(const pair of ref.lines) {
        const [a,b]=pair.map(loc),u=b.x-a.x,v=b.y-a.y;
        for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
          const t=((x-a.x)*u+(y-a.y)*v)/(u*u+v*v);
          if(t>=0 && t<=1 && Math.abs((x-a.x)*v-(y-a.y)*u)<3.4*Math.hypot(u,v)) data.fill(150,4*(y*w+x),4*(y*w+x)+3);
        }
      }
      return {data};
    };
    const image={width:raw.w,height:raw.h,close:vi.fn()};
    const ctx={drawImage:vi.fn(),getImageData:(_x:number,_y:number,w:number,h:number)=>w===raw.w?raw:field(w,h)};
    const canvas={width:0,height:0,getContext:()=>ctx};
    vi.stubGlobal('createImageBitmap',async()=>image);
    vi.stubGlobal('document',{createElement:()=>canvas});
    const png=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,4,176,0,0,4,164]);
    const points=await detectSnapshot(new File([png],'sample.png',{type:'image/png'}),'CYUL');
    expect(image.close).toHaveBeenCalledOnce();
    expect(canvas.width).toBe(0);
    expect(ctx.drawImage.mock.calls[1].slice(1,5)).toEqual([97,280,976,808]);
    expect(points).toHaveLength(3);
    for(const [i,m] of ref.marks.entries()) {
      const p=points![i],expected=loc(m);
      expect(Math.hypot(p.x-expected.x*1.1,p.y-expected.y*1.1)).toBeLessThan(5);
    }
  });
});
