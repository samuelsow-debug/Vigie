import { describe, expect, it } from 'vitest';
import { emptyFlowSet, roleOf, showFilter, TrailStore, type TrafficAc } from '../shared/traffic';
import { getAirport } from '../src/airports';
import { departureRoles, flewBefore, RoleMemory } from '../src/views/departures';
import { currentLeg, readLegs } from '../shared/flightLegs';

const yul = getAirport('CYUL')!, yyz = getAirport('CYYZ')!;
const ac: TrafficAc = { h:'abc123', c:'TST12', lat:45.53, lon:-73.675, trk:43, gs:185, vr:1600,
  a:2350, age:2, src:'adsb_icao', em:null, sq:null, t:null, r:null };
const known = { arr:null, dep:null };
const now = 200000;

it('assigns a low runway climb to its field and includes it in departure filters without requesting traces', () => {
  const result = departureRoles([ac], [yyz,yul], new TrailStore(), now, known);
  expect(result.probable.has(ac.h)).toBe(true);
  expect(result.dep?.airport?.get(ac.h)).toBe('CYUL');
  for (const filter of ['both','dep'] as const) expect(showFilter([ac], filter, result)).toEqual([ac]);
  expect(departureRoles([ac], [yyz], new TrailStore(), now, known).dep).toBeNull();
  expect(departureRoles([ac], [yul,{...yul,icao:'TEST'}], new TrailStore(), now, known).dep).toBeNull();
});
it.each<Partial<TrafficAc>>([{a:'gnd'},{a:9000},{vr:-200},{vr:null},{gs:10},{trk:225},{trk:null},{age:45},{sq:'7700'}])('rejects unsupported departure %j', change => {
  expect(departureRoles([{...ac,...change}], [yul], new TrailStore(), now, known).probable.size).toBe(0);
});
it('requires recent outbound history for a turned departure', () => {
  const turned = {...ac,trk:85};
  const trails = new TrailStore();
  expect(departureRoles([turned],[yul],trails,now,known).probable.size).toBe(0);
  trails.add([{...ac,lat:yul.lat,lon:yul.lon}],now-80000);
  expect(departureRoles([turned],[yul],trails,now,known).probable.has(ac.h)).toBe(true);
  expect(departureRoles([turned],[yul],trails,now+120000,known).probable.size).toBe(0);
});
it('does not call a training circuit or a missed approach a departure', () => {
  const at = (sec: number, a: TrafficAc['a'], lat: number) => ({ ...ac, a, lat, age: 0 , sec });
  const fly = (...pts: Array<ReturnType<typeof at>>) => {
    const s = new TrailStore();
    for (const p of pts) s.add([p], now - p.sec * 1000);
    return departureRoles([ac],[yul],s,now,known).probable.size;
  };
  expect(fly(at(240,1300,45.40), at(150,900,45.42), at(80,'gnd',45.465))).toBe(0); // touch-and-go
  expect(fly(at(180,2100,45.38), at(70,450,45.465))).toBe(0); // missed approach
  expect(fly(at(240,'gnd',45.46), at(80,'gnd',45.465), at(40,900,45.49))).toBe(1); // take-off
  expect(fly(at(420,1300,45.40), at(80,'gnd',45.465))).toBe(1); // landed too long ago to be a circuit
  const s = new TrailStore();
  s.add([{...ac,a:'gnd',lat:yul.lat,lon:yul.lon,age:0}], now-80000);
  expect(s.get(ac.h)[0].a).toBe('gnd');
  expect(flewBefore([{t:1,lat:0,lon:0},{t:2,lat:0,lon:0,a:1000}], ft => ft)).toBe(false); // unknown altitudes prove nothing
});
it('accepts a helicopter leaving the field slowly, only with a track from the field', () => {
  const heli = {...ac,gs:55,vr:350,a:700,hl:true as const,lat:yul.lat+0.03,lon:yul.lon,trk:0};
  const s = new TrailStore();
  expect(departureRoles([heli],[yul],s,now,known).probable.size).toBe(0);
  s.add([{...heli,a:'gnd',lat:yul.lat,lon:yul.lon}], now-80000);
  expect(departureRoles([heli],[yul],s,now,known).probable.has(heli.h)).toBe(true);
  expect(departureRoles([{...heli,hl:undefined}],[yul],s,now,known).probable.size).toBe(0);
});
it('keeps confirmed departures solid and preserves arrivals unless their reported origin matches the climb', () => {
  const dep = emptyFlowSet();
  dep.hexes.add(ac.h);
  expect(departureRoles([ac],[yul],new TrailStore(),now,{arr:null,dep}).probable.size).toBe(0);
  const from = (origin: string) => departureRoles([ac],[yyz,yul],new TrailStore(),now,known,undefined,{ legs: readLegs({
    CYYZ: { data: { buckets: [{ flights: [{ acid: ac.c!, origin, etd: 'A01/0001', eta: 'E01/0100', etdIso: '1970-01-01T00:01:00Z', etaIso: '1970-01-01T01:00:00Z' }] }] } } }) });
  expect(roleOf(ac,from('ORD'))).toBe('arr');
  const result = from('CYUL');
  expect(result.faa.has(ac.h)).toBe(true);
  expect(roleOf(ac,result)).toBe('dep');
});

it('matches simultaneous runway climbs across the default monitored airports using field elevation', () => {
  const airports = ['CYUL','CYYZ','CYYC','CYVR','CYYT','CYQM','CYHZ','CYOW','CYWG','CYEG','CYLW'].map(id => getAirport(id)!);
  const flights = airports.map((field, index) => {
    const end = field.runways[0].ends[0];
    const heading = end.hdgTrue! * Math.PI / 180;
    return { ...ac, h: (0xc00000 + index).toString(16), c: 'TEST' + index,
      a: field.elevFt! + 2400, trk: end.hdgTrue,
      lat: end.lat! + 6 * Math.cos(heading) / 60,
      lon: end.lon! + 6 * Math.sin(heading) / (60 * Math.cos(end.lat! * Math.PI / 180)) };
  });
  const result = departureRoles(flights, airports, new TrailStore(), now, known);
  expect(result.probable.size).toBe(airports.length);
  flights.forEach((x,i) => expect(result.dep?.airport?.get(x.h)).toBe(airports[i].icao));
});

describe('the FAA list is read leg by leg', () => {
  const at = Date.parse('2026-12-27T16:00:00Z');
  const iso = (min: number) => new Date(at + min * 60_000).toISOString();
  const leg = (etd: string, off: number, eta: string, on: number, origin = 'ORD') => readLegs({ CYYZ: { data: { buckets: [{ flights: [
    { acid: ac.c!, origin, etd: etd + '27/0000', eta: eta + '27/0000', etdIso: iso(off), etaIso: iso(on) }] }] } } });
  const place = (code: string) => { const a = getAirport(code); return a && { icao: a.icao, iata: a.iata, lat: a.lat, lon: a.lon }; };
  const cruise = { ...ac, a: 30000, vr: 0, lat: 43, lon: -83 };
  it.each([
    ['airborne', leg('A', -60, 'E', 30), true],
    ['already landed: the callsign now flies another leg', leg('A', -200, 'A', -90), false],
    ['listed for tonight', leg('L', 180, 'L', 270), false],
    ['arrival time long past', leg('A', -200, 'E', -45), false],
  ])('%s', (_name, legs, flying) => { expect(currentLeg(cruise, legs, at, place) != null).toBe(flying); });
  it('ignores blocked callsigns shared by many aircraft', () => {
    const legs = readLegs({ CYYZ: { data: { buckets: [{ flights: [{ acid: 'XXXXXXX', origin: 'PIT', etd: 'A', eta: 'E', etdIso: iso(-30), etaIso: iso(30) }] }] } } });
    expect(currentLeg({ ...cruise, c: 'XXXXXXX' }, legs, at, place)).toBeNull();
  });
  it('shows a flight to another listed airport as a departure from the selected origin', () => {
    const roles = (field: typeof yul) => departureRoles([{ ...cruise, lat: 44.8, lon: -76 }], [field], new TrailStore(), at, known, undefined, { legs: leg('A', -30, 'E', 40, 'CYUL') });
    expect(roleOf(cruise, roles(yul))).toBe('dep');
    expect(roleOf(cruise, roles(yyz))).toBe('arr');
  });
});

describe('roles estimated from the adsb.fi movement', () => {
  const role = (x: TrafficAc, field: typeof yul, memory?: RoleMemory, at = now) => {
    const r = departureRoles([x], [field], new TrailStore(), at, known, undefined, { memory });
    return { role: roleOf(x, r), probable: r.probable.has(x.h) };
  };
  it('a final approach is a probable arrival', () => {
    const end = yul.runways[0].ends[0], h = end.hdgTrue! * Math.PI / 180;
    const final = { ...ac, c: 'ACA400', a: 1900, vr: -700, gs: 140, trk: end.hdgTrue,
      lat: end.lat! - 5 * Math.cos(h) / 60, lon: end.lon! - 5 * Math.sin(h) / (60 * Math.cos(end.lat! * Math.PI / 180)) };
    expect(role(final, yul)).toEqual({ role: 'arr', probable: true });
  });
  it('keeps a departure after its climb, until it lands or changes callsign', () => {
    const memory = new RoleMemory();
    expect(role(ac, yul, memory).role).toBe('dep');
    const cruise = { ...ac, a: 35000, vr: 0, lat: 46.5, lon: -72 };
    expect(role(cruise, yul)).toEqual({ role: null, probable: false });
    expect(role(cruise, yul, memory, now + 300_000)).toEqual({ role: 'dep', probable: true });
    expect(role({ ...cruise, c: 'OTHER1' }, yul, memory, now + 330_000).role).toBeNull();
  });
  it('does not give Toronto Island an airliner, nor Toronto a Billy Bishop take-off', () => {
    const ytz = getAirport('CYTZ')!, end = ytz.runways[0].ends[0], h = end.hdgTrue! * Math.PI / 180;
    const off = { ...ac, c: 'POE2454', t: 'DH8D', a: 1500, trk: end.hdgTrue, vr: 1500,
      lat: end.lat! + 2.5 * Math.cos(h) / 60, lon: end.lon! + 2.5 * Math.sin(h) / (60 * Math.cos(end.lat! * Math.PI / 180)) };
    expect(role(off, ytz).role).toBe('dep');
    expect(role(off, yyz).role).not.toBe('dep');
    expect(role({ ...off, t: 'B738' }, ytz).role).toBeNull();
  });
  it('gives a climbing airliner between several fields to the hub, and leaves a low-cost or cargo one unknown', () => {
    const climb = { ...ac, c: 'TSC288', t: 'A21N', a: 14550, vr: 1664, gs: 387, trk: 113, lat: 45.075, lon: -73.365 }; // away from CYUL and CYMX
    expect(role(climb, yul)).toEqual({ role: 'dep', probable: true });
    expect(role({ ...climb, c: 'FDX288' }, yul).role).toBeNull();
  });
});
