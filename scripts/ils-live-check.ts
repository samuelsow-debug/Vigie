// Live check of the ILS / CAT II-III NOTAM reading (1.44): real CFPS NOTAMs through shared/ils.ts with each
// airport's runway ends. Needs no secret; run where CFPS is reachable: npx tsx scripts/ils-live-check.ts [ICAO,…]
import { readFileSync } from 'node:fs';
import { cfpsNotam } from '../server/sources';
import { parseNotam } from '../shared/notam';
import { ilsImpacts } from '../shared/ils';
const db = JSON.parse(readFileSync('src/data/airports.json', 'utf8')) as { airports: Array<{ icao: string; runways: Array<{ ends: Array<{ id: string }> }> }> };
const APS = (process.argv[2] ?? 'CYUL,CYYZ,CYYC,CYVR,CYYT,CYQM,CYHZ,CYOW,CYWG,CYEG,CYLW,CYQB,CYXE,CYQR,CYXU,CYTZ,CYYJ,CYQT,CYZF,CYXY,CYMM,CYQX,CYSJ,CYFC,CYDF,CYKF,CYAM,CYQG,CYXS,CYXX,CYKA,CYQL,CYXH,CYBL,CYGK,CYTS,CYYB,CYQY,CYCD,CYZV,CYPR,CYXJ,CYVO,CYUY,CYBG,CYHU,CYMX,CYND').split(',');
let n = 0;
for (const icao of APS) {
  const ap = db.airports.find(a => a.icao === icao);
  const ends = ap ? ap.runways.flatMap(r => r.ends.map(e => e.id)) : [];
  const nr = await cfpsNotam(icao);
  const ns = nr.value.items.map(item => { let raw = item.text; try { const j = JSON.parse(item.text); if (j && typeof j.raw === 'string') raw = j.raw; } catch {} return parseNotam(raw, { queriedFor: icao, source: 'cfps', issued: null }); }).filter(Boolean) as any[];
  for (const x of ilsImpacts(ns.filter(z => z.locations.includes(icao)), ends)) { n++; console.log(`${icao} ${x.notam.id} ${x.effect} ${x.item} [${x.rwys.join(' ')}] ${x.cond} | ${x.notam.text.replace(/\s+/g, ' ').slice(0, 110)}`); }
}
console.log('TOTAL', n);
