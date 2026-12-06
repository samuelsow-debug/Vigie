// Diagnostic: model a GDP on the live FAA AADC data with the parameters of an advisory (text file given as the
// first argument), print Vigie's figures and the spread of delays, and the same under alternative assumptions.
// Only meaningful on data read BEFORE the program is issued: once the AADC shows the program's CTAs, this script
// (which has no ETA log) models from them and says so (1.47; the 2026-12-06 CYYZ run was made after issuance).
// Run: npx tsx scripts/gdp-compare.ts advisory.txt [medium%]
import { readFileSync } from 'node:fs';
import { aadcAirport } from '../server/sources';
import { faaRateAt, type DemandAirport } from '../shared/aadc';
import { parseAdvisory } from '../shared/advisory';
import { modelGdp, parseScope, type GdpParams } from '../shared/gdp';

const adv = parseAdvisory(readFileSync(process.argv[2], 'utf8'))!;
const pct = Number(process.argv[3] ?? 10) / 100;
const icao = adv.airport!;
const d = (await aadcAirport(icao)).value as DemandAirport;
const H = 3600_000, start = Date.parse(adv.start), end = Date.parse(adv.end);
console.log(`${icao} ${adv.start}→${adv.end} rates ${adv.rates.join('/')} ADL ${adv.adl} mode ${adv.mode} FSM avg ${adv.avgDelay} max ${adv.maxDelay}; AADC updated ${d.updated}, FAA AAR now ${faaRateAt(d, Date.now())}, default ${d.defaultAar}`);
const base: GdpParams = {
  start, end, rates: adv.rates, afterRate: h => faaRateAt(d, h), popups: 0, popupShare: pct,
  scope: parseScope(adv.scope.join(' ')), now: Date.now(), asOf: adv.adl ? Date.parse(adv.adl) : null,
};
const z = (ms: number | null) => (ms == null ? '—' : new Date(ms).toISOString().slice(11, 16).replace(':', '') + 'Z');
const run = (label: string, p: GdpParams) => {
  const r = modelGdp(d, p);
  const ds = r.flights.filter(f => f.controlled).map(f => f.delay).sort((a, b) => a - b);
  const q = (x: number) => ds[Math.min(ds.length - 1, Math.floor(x * ds.length))];
  const mean = ds.reduce((a, x) => a + x, 0) / (ds.length || 1);
  const sd = Math.sqrt(ds.reduce((a, x) => a + (x - mean) ** 2, 0) / (ds.length || 1));
  console.log(`\n[${label}] in window ${r.inWindow}, controlled ${r.controlled} (exempt airborne ${r.exempt.airborne}, out of scope ${r.exempt.scope}, arrived ${r.exempt.arrived}); total ${r.totalDelay}, avg ${r.avgDelay?.toFixed(1)}, max ${r.maxDelay}, sd ${sd.toFixed(1)}; p50 ${q(.5)} p90 ${q(.9)}; spill ${r.spill} (last slot ${z(r.lastSlot)}); timed out ${r.timedOut}; reserved ${r.reserved.length}`);
  if (r.ctaNoPre) console.log(`  !! ${r.ctaNoPre} of ${r.controlled} controlled flights are modelled from a CTA (program already in the AADC data, no ETA from before control): delays understated — NOT comparable with FSM`);
  console.log('  hours: ' + r.hours.map(h => `${z(h.start)} dem ${h.demand} rate ${h.rate} ctl ${h.controlled} avg ${h.avgDelay == null ? '—' : Math.round(h.avgDelay)}`).join(' | '));
  const top = r.flights.filter(f => f.controlled).sort((a, b) => b.delay - a.delay).slice(0, 6);
  console.log('  largest: ' + top.map(f => `${f.acid} ${f.center} eta ${z(f.erta)} slot ${z(f.slot)} +${f.delay}`).join(' · '));
  return r;
};
run('Vigie as today (after the end: FAA AAR)', base);
run('after the end: the program rate continues (program flights only)', { ...base, afterRate: () => adv.rates[adv.rates.length - 1], afterProgramOnly: true });
run('no pop-up reserve', { ...base, popupShare: null });
run('pop-ups 20%', { ...base, popupShare: 0.2 });
