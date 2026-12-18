// Planning comparison only. No controlled time, advisory, or instruction is generated.
// Every option starts with the exact same AADC cohort and the selected capacity curve.
import { DEMAND_STATUSES, type DemandAirport } from '../../shared/aadc';
import { CANADA_CENTERS, flightState, inScope, parseScope, US_CONUS_ARTCC } from '../../shared/gdp';
import type { Analysis, Hub } from './impact';
import { Q } from './impactCapacity';

const minute = 60_000;
export const centers = [...CANADA_CENTERS, ...US_CONUS_ARTCC];
export type Assumptions = { scope:string; lead:number; limit:number };
export const defaults:Assumptions = { scope:'ALL', lead:15, limit:30 };
export type Option = 'base'|'apreq'|'gdp';
export type Comparison = {
  option:Option; delayed:number; ground:number; remaining:number;
  avg:number|null; max:number|null; groundMinutes:number; residualMinutes:number;
  clearAt:number|null;
};
type Arrival = { key:string; eta:number; bin:number; eligible:boolean };
type Reason = 'source'|'stale'|'incomplete'|'flights'|'duplicate'|'status'|'assumptions';
type Report = {
  reason:Reason|null;
  total:number|null;
  eligible:number;
  protectedBins:number;
  through:number;
  rows:Comparison[];
};

function wholeSlots(h:Hub,a:Analysis) {
  // Round down *cumulative* capacity, preserving fractional slots but never
  // carrying an unused whole slot. Additional coverage is for spill only.
  const capacities:number[]=[];
  let fraction=0, priority=0;
  const add=(cap:number,fixed:number)=>{
    fraction+=cap;
    const available=Math.floor(fraction+1e-9);
    fraction-=available;
    priority+=fixed;
    capacities.push(Math.max(0,available-priority));
    priority=Math.max(0,priority-available);
  };
  for (const row of (a.trial??a.reference).rows) add(row.cap!,0);
  // A two-hour cohort may recover later in the six-hour outlook. Never
  // continue through a gap or extrapolate the last known rate.
  for (const p of h.points.slice(a.index+a.points.length,a.index+24)) {
    const rate=p[a.choice];
    if (p.at!==a.from+capacities.length*Q || rate==null || p.demand==null) break;
    // After the selected period, the capacity is available only after
    // accommodating subsequent demand, including its own carry-over.
    add(rate/4,p.demand);
  }
  return capacities;
}

function distribute(option:Option, flights:Arrival[], capacity:number[], start:number, maxBins:number):Comparison {
  const places=capacity.slice();
  const held=new Map<Arrival,number>();
  if (option==='apreq') {
    // Only shift an eligible departure in an overloaded bin. Test whether a
    // future bin has room, including backlog, after removing this one flight.
    const due=places.map(()=>0);
    for (const f of flights) due[f.bin]++;
    let carry=0;
    for (let i=0;i<places.length;i++) {
      let excess=carry+due[i]-places[i];
      if (excess>0) {
        const candidates=flights.filter(f=>f.bin===i && f.eligible).reverse();
        for (const f of candidates) {
          let queue=excess-1;
          for (let j=i+1;j<=i+maxBins && j<places.length;j++) {
            queue+=due[j]-places[j];
            if (queue>=0) continue;
            held.set(f,j);
            due[j]++;
            excess--;
            break;
          }
          if (!excess || !held.has(f)) break;
        }
      }
      carry=Math.max(0,excess);
    }
  }
  const due=(f:Arrival)=>held.get(f)??f.bin;
  // GDP uses the project's exemption-first convention at quarter-hour
  // resolution. Same-bin priority is by current ETA, never by invented IGTA.
  const ordered=option==='gdp'
    ? [...flights.filter(f=>!f.eligible),...flights.filter(f=>f.eligible)]
    : flights.slice().sort((x,y)=>due(x)-due(y) || x.eta-y.eta);
  let delayed=0, ground=0, remaining=0, groundMinutes=0, residualMinutes=0, max=0;
  let clearAt:number|null=null;
  for (const f of ordered) {
    let slot=due(f);
    while (slot<places.length && !places[slot]) slot++;
    if (slot===places.length) { remaining++; continue; }
    places[slot]--;
    if (slot===f.bin) continue;
    const delay=(slot-f.bin)*15;
    const hold=option==='gdp' && f.eligible ? delay : (due(f)-f.bin)*15;
    delayed++;
    if (hold>0) ground++;
    groundMinutes+=hold;
    residualMinutes+=delay-hold;
    max=Math.max(max,delay);
    clearAt=Math.max(clearAt??0,start+(slot+1)*Q);
  }
  // A partially placed cohort must not masquerade as a low-delay scenario.
  return {
    option,delayed,ground,remaining,groundMinutes,residualMinutes,
    avg:remaining || !flights.length ? null : (groundMinutes+residualMinutes)/flights.length,
    max:remaining || !flights.length ? null : max,
    clearAt:remaining ? null : clearAt,
  };
}

export function compareStrategies(h:Hub, a:Analysis, data:DemandAirport|undefined, now:number,
  assumptions:Assumptions=defaults):Report {
  const total=a.points.every(p=>p.demand!=null) ? a.points.reduce((s,p)=>s+p.demand!,0) : null;
  function unavailable(reason:Reason):Report {
    return {reason,total,eligible:0,protectedBins:0,through:a.until,rows:[]};
  }
  if (!data || data.icao!==h.id || !h.available || !h.monitored) return unavailable('source');
  if (h.stale || !Number.isFinite(now) || (data.updated && !(Math.abs(now-Date.parse(data.updated))<=10*minute)) ||
      (!data.updated && !h.fetched)) return unavailable('stale');
  if (a.invalid || !a.points.length || !(a.trial??a.reference).complete || total==null ||
      a.from+Q*a.points.length!==a.until) return unavailable('incomplete');
  const {scope,lead,limit}=assumptions;
  if (!['ALL','CA',...centers].includes(scope) || ![0,15,30,45,60].includes(lead) ||
      ![15,30,45,60].includes(limit)) return unavailable('assumptions');
  const selected=parseScope(scope==='CA'?CANADA_CENTERS.join(' '):scope);
  const flights:Arrival[]=[];
  const seen=new Set<string>();
  let protectedBins=0;
  for (const [i,p] of a.points.entries()) {
    const records=data.buckets.filter(b=>Date.parse(b.start)===p.at);
    const b=records[0];
    if (p.at!==a.from+i*Q || records.length!==1 || b.total!==p.demand ||
        !Array.isArray(b.flights) || b.flights.length!==b.total) return unavailable('flights');
    if (DEMAND_STATUSES.some(s=>!Number.isSafeInteger(b.status?.[s]) || b.status[s]<0) ||
        DEMAND_STATUSES.reduce((s,key)=>s+b.status[key],0)!==b.total || b.status.arrived>0)
      return unavailable('status');
    // Unknown statuses, airborne, CTA and EDCT records cannot be selected as
    // newly controllable. Protect the whole bin when assignments are ambiguous.
    const fixed=b.status.irregular>0 ||
      b.flights.filter(f=>flightState(f)==='airborne').length!==b.status.active ||
      b.flights.filter(f=>f.eta.startsWith('C')).length!==b.status.edct ||
      b.flights.filter(f=>flightState(f)==='ground' && !f.eta.startsWith('C') &&
        Date.parse(f.etdIso??'')>=now).length>b.status.departing;
    if (fixed) protectedBins++;
    for (const f of b.flights) {
      const eta=Date.parse(f.etaIso??''), etd=Date.parse(f.etdIso??'');
      if (!f.acid.trim() || !f.origin.trim() || !(eta>=p.at && eta<p.at+Q)) return unavailable('flights');
      const key=(f.acid.trim()+' '+f.origin.trim()).toUpperCase();
      if (seen.has(key)) return unavailable('duplicate');
      seen.add(key);
      const state=flightState(f);
      if (state==='arrived') return unavailable('status');
      const eligible=!fixed && state==='ground' && !f.eta.startsWith('C') && !!f.etd &&
        etd>=now+lead*minute && etd<eta && inScope(f,selected);
      flights.push({key,eta,bin:i,eligible});
    }
  }
  flights.sort((x,y)=>x.eta-y.eta || x.key.localeCompare(y.key));
  const capacity=wholeSlots(h,a);
  const options:Option[]=['base','apreq','gdp'];
  return {
    reason:null, total, eligible:flights.filter(f=>f.eligible).length, protectedBins,
    through:a.from+Q*capacity.length,
    rows:options.map(option=>distribute(option,flights,capacity,a.from,limit/15)),
  };
}
