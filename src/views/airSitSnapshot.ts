import { detectRunways } from './airSitDetect';
import { frameCrop, frameFit, frameHeight, frameWidth } from './airSitFrameFit';
import { referenceFor, type XY } from './airSitRegistration';

const scanMax = 2240;
const safeSize = (w:number,h:number) => w>=240 && h>=240 && w<=6144 && h<=6144 && w*h<=16_000_000;

// Bound raster size before invoking the browser decoder. Never decode SVG or a URL.
function rasterHeader(bytes:ArrayBuffer,mime:string) {
  const d=new DataView(bytes);
  const u8=(i:number)=>d.getUint8(i), tag=(i:number)=>d.getUint32(i);
  const allow=(type:string)=>!mime || mime==='image/'+type;
  if(allow('png') && tag(0)===0x89504e47 && tag(4)===0x0d0a1a0a && tag(12)===0x49484452)
    return safeSize(tag(16),tag(20));
  if(allow('webp') && tag(0)===0x52494646 && tag(8)===0x57454250) {
    const le=(i:number)=>d.getUint16(i,true);
    if(tag(12)===0x56503858 && !(u8(20)&2))
      return safeSize(1+le(24)+65536*u8(26),1+le(27)+65536*u8(29));
    if(tag(12)===0x5650384c && u8(20)===47)
      return safeSize(1+(le(21)&16383),1+((d.getUint32(21,true)>>>14)&16383));
    if(tag(12)===0x56503820 && (tag(22)&0xffffff)===0x9d012a)
      return safeSize(le(26)&16383,le(28)&16383);
  }
  if(allow('jpeg') && d.getUint16(0)===0xffd8) {
    for(let i=2;i+9<d.byteLength && u8(i)===255;) {
      while(u8(i)===255) i++;
      const key=u8(i++), size=d.getUint16(i);
      if(size<2 || key===218 || key===217) return false;
      if(key>=192 && key<=195) return safeSize(d.getUint16(i+5),d.getUint16(i+3));
      i+=size;
    }
  }
  return false;
}

// Find solid magenta components with a dark rim. Use pixel centres, tolerating
// edge antialiasing and chroma subsampling, without accepting an affine warp.
export function snapshotFrame(rgba:Uint8ClampedArray,w:number,h:number) {
  if(!Number.isInteger(w)||!Number.isInteger(h)||!safeSize(w,h)||Math.max(w,h)>scanMax||rgba.length!==4*w*h) return null;
  const mask=new Uint8Array(w*h);
  for(let i=0;i<mask.length;i++) {
    const j=i*4, r=rgba[j], g=rgba[j+1], b=rgba[j+2];
    if(r>=160 && g<95 && b>=95 && r-g>=115 && b-g>=72 && r>=b-10 && rgba[j+3]>225) mask[i]=1;
  }
  const dark=(x:number,y:number)=>{
    const j=4*(Math.floor(y)*w+Math.floor(x));
    return rgba[j+3]>220 && rgba[j]+2*rgba[j+1]+rgba[j+2]<300;
  };
  const marks:(XY & {width:number;height:number})[]=[];
  const queue=new Int32Array(4096);
  for(let i=0;i<mask.length;i++) {
    if(!mask[i]) continue;
    let x0=i%w,x1=x0,y0=Math.floor(i/w),y1=y0, count=1;
    mask[i]=0; queue[0]=i;
    for(let n=0;n<count;n++) {
      const j=queue[n], x=j%w,y=Math.floor(j/w);
      x0=Math.min(x,x0); x1=Math.max(x,x1); y0=Math.min(y,y0); y1=Math.max(y,y1);
      for(const k of [x?j-1:-1,x<w-1?j+1:-1,j-w,j+w]) if(mask[k]) {
        if(count===queue.length) return null;
        mask[k]=0; queue[count++]=k;
      }
    }
    const width=x1-x0+1,height=y1-y0+1, x=x0+width/2,y=y0+height/2;
    if(Math.min(width,height)<4 || Math.abs(width-height)>Math.max(2,width*.2) || count<width*height*.8) continue;
    const edge=Math.max(width,height)*.6;
    if(x<edge||y<edge||x+edge>=w||y+edge>=h) continue;
    if(![-1,1].every(s=>[-.22,0,.22].filter(t=>dark(x+s*edge,y+t*height)).length>=2 &&
                          [-.22,0,.22].filter(t=>dark(x+t*width,y+s*edge)).length>=2)) continue;
    marks.push({x,y,width,height});
    if(marks.length>4) return null;
  }
  if(marks.length!==4) return null;
  marks.sort((a,b)=>a.y-b.y);
  const byX=(a:XY,b:XY)=>a.x-b.x;
  const [a,b]=marks.slice(0,2).sort(byX),[c,d]=marks.slice(2).sort(byX);
  const scale=(b.x-a.x+d.x-c.x)/(2*1052);
  const x=(a.x+c.x)/2-24*scale, y=(a.y+b.y+c.y+d.y)/4-616*scale;
  if(scale<.245 || x< -1 || y< -1 || x+frameWidth*scale>w+1 || y+frameHeight*scale>h+1) return null;
  for(const [i,p] of [a,b,c,d].entries()) {
    const dx=p.x-x-(i%2?1076:24)*scale, dy=p.y-y-(i<2?192:1040)*scale;
    if(Math.hypot(dx,dy)>1.7 || [p.width,p.height].some(s=>Math.abs(s-16*scale)>Math.max(2,3*scale))) return null;
  }
  return {x,y,scale};
}

export async function detectSnapshot(file:File, site:string):Promise<XY[]|null> {
  const ref=referenceFor(site);
  if(!ref || !file?.size || file.size>20*1024*1024) return null;
  let bitmap:ImageBitmap|undefined, canvas:HTMLCanvasElement|undefined;
  try {
    if(!rasterHeader(await file.slice(0,512*1024).arrayBuffer(),file.type)) return null;
    bitmap=await createImageBitmap(file);
    if(!safeSize(bitmap.width,bitmap.height)) return null;
    canvas=document.createElement('canvas');
    const shrink=Math.min(1,scanMax/Math.max(bitmap.width,bitmap.height));
    const w=canvas.width=Math.round(bitmap.width*shrink), h=canvas.height=Math.round(bitmap.height*shrink);
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    if(!ctx) return null;
    ctx.drawImage(bitmap,0,0,w,h);
    const frame=snapshotFrame(ctx.getImageData(0,0,w,h).data,w,h);
    if(!frame) return null;

    // Keep the detector's 20% toolbar exclusion in the original frame coordinates.
    const k=1000/frameWidth, width=canvas.width=1000, height=canvas.height=Math.round(k*frameHeight);
    const {left,top,right,bottom}=frameCrop, sx=bitmap.width/w,sy=bitmap.height/h;
    ctx.drawImage(bitmap,(frame.x+left*frame.scale)*sx,(frame.y+top*frame.scale)*sy,
      (right-left)*frame.scale*sx,(bottom-top)*frame.scale*sy,left*k,top*k,(right-left)*k,(bottom-top)*k);
    const rgba=ctx.getImageData(0,0,width,height).data, grey=new Uint8Array(width*height);
    for(let i=0;i<grey.length;i++) grey[i]=(rgba[4*i]+2*rgba[4*i+1]+rgba[4*i+2])/4;
    const marks=detectRunways(site,grey,width,height)?.map(p=>({x:(p.x+.5)/k,y:(p.y+.5)/k}));
    return marks && frameFit(ref,marks) ? marks : null;
  } catch { return null; }
  finally { bitmap?.close(); if(canvas) canvas.width=canvas.height=0; }
}
