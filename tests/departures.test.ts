import { expect, it } from 'vitest';
import { emptyFlowSet, roleOf, showFilter, traceCandidates, TrailStore, type TrafficAc } from '../shared/traffic';
import { getAirport } from '../src/airports';
import { departureRoles, flewBefore } from '../src/views/departures';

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
  expect(traceCandidates([ac], x=>roleOf(x,known),new Set(),yul,25)).toEqual([]);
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
  const dep = emptyFlowSet(), arr = emptyFlowSet();
  dep.hexes.add(ac.h);
  expect(departureRoles([ac],[yul],new TrailStore(),now,{arr:null,dep}).probable.size).toBe(0);
  arr.ids.add(ac.c!);
  arr.airport!.set(ac.c!, 'CYYZ');
  arr.origin.set(ac.c!, 'KORD');
  const classify = () => departureRoles([ac],[yyz,yul],new TrailStore(),now,{arr,dep:null});
  expect(roleOf(ac,classify())).toBe('arr');
  arr.origin.set(ac.c!, 'CYUL');
  const result = classify();
  expect(result.faa.has(ac.h)).toBe(true);
  expect(roleOf(ac,result)).toBe('dep');
  expect(arr.ids.has(ac.c!)).toBe(true);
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
