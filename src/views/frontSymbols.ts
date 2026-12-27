import type { FrontType } from '../../shared/fronts';

export const colors = {COLD:'#1975ff',WARM:'#f52d43',OCFNT:'#b854ec',STNRY:'#1975ff'};
export const triangle = 'M-8 0 L0 -11 L8 0 Z';
export const semicircle = 'M-8 0 A8 8 0 0 1 8 0 Z';

interface Point { x:number; y:number }

// Keep WPC vertex order. In screen coordinates the left normal is (dy,-dx).
// Measure from the original line start so panning never changes the phase
// of the stationary front's alternating colours and symbols.
export function frontSymbols(type:FrontType, points:Point[], width:number, height:number) {
  const segments = points.slice(1).map((p,i)=>{
    const a=points[i], dx=p.x-a.x, dy=p.y-a.y;
    return {a,dx,dy,length:Math.hypot(dx,dy)};
  });
  const length=segments.reduce((sum,s)=>sum+s.length,0);
  const paired=type==='STNRY' || type==='OCFNT';
  let count=Math.max(1,Math.round(length/(paired?28:36)));
  if (paired && count%2 && length>=38) count++;
  const step=length/count;
  const marks=[];
  let start=0, i=0;
  for (const s of segments) {
    if (!s.length) continue;
    while (i<count && (i+0.5)*step<start+s.length) {
      const index=i++;
      const t=((index+0.5)*step-start)/s.length;
      const x=s.a.x+s.dx*t, y=s.a.y+s.dy*t;
      if (length<16 || x< -14 || y< -14 || x>width+14 || y>height+14) continue;
      const warm=type==='WARM' || (paired && index%2===1);
      const opposite=type==='STNRY' && warm;
      marks.push({x,y,angle:Math.atan2(s.dy,s.dx)*180/Math.PI+(opposite?180:0),
        path:warm?semicircle:triangle, color:opposite?colors.WARM:colors[type]});
    }
    start+=s.length;
  }
  return {step,marks};
}
