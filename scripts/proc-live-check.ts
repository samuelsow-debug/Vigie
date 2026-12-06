// Live check of the SID / STAR NOTAM reading (1.45): real CFPS NOTAMs through shared/procNotam.ts. Needs no secret;
// run where CFPS is reachable: npx tsx scripts/proc-live-check.ts [ICAO,…]
import { cfpsNotam } from '../server/sources';
import { parseNotam } from '../shared/notam';
import { procNotams, procSummary } from '../shared/procNotam';
import type { Notam } from '../shared/types';
const APS = (process.argv[2] ?? 'CYUL,CYYZ,CYYC,CYVR,CYYT,CYQM,CYHZ,CYOW,CYWG,CYEG,CYLW,CYQB,CYXE,CYQR,CYXU,CYTZ,CYYJ,CYQT,CYZF,CYXY,CYMM,CYQX,CYSJ,CYFC,CYDF,CYKF,CYAM,CYQG,CYXS,CYXX,CYKA,CYQL,CYXH,CYBL,CYGK,CYTS,CYYB,CYQY,CYCD,CYZV,CYPR,CYXJ,CYVO,CYUY,CYBG,CYHU,CYMX,CYND').split(',');
let n = 0, other = 0;
for (const icao of APS) {
  const nr = await cfpsNotam(icao);
  const ns = nr.value.items.map(item => { let raw = item.text; try { const j = JSON.parse(item.text); if (j && typeof j.raw === 'string') raw = j.raw; } catch {} return parseNotam(raw, { queriedFor: icao, source: 'cfps', issued: null }); })
    .filter((x): x is Notam => !!x && x.locations.includes(icao));
  const ps = procNotams(ns);
  for (const p of ps) { n++; console.log(`${icao} ${p.notam.id} Q=${p.notam.qcode} ${procSummary(p)} [${p.effect}] | ${p.notam.text.replace(/\s+/g, ' ').slice(0, 120)}`); }
  // procedure NOTAMs left out, to see what is not read as SID/STAR (approaches, mostly)
  for (const x of ns.filter(z => z.category === 'PROC' && !ps.some(p => p.notam.id === z.id))) { other++; console.log(`  (not SID/STAR) ${icao} ${x.id} Q=${x.qcode} | ${x.text.replace(/\s+/g, ' ').slice(0, 90)}`); }
}
console.log(`TOTAL SID/STAR ${n}; other procedure NOTAMs ${other}`);
