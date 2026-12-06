// Looks for the same flight listed twice in one FAA AADC reading (call sign with and without a leading zero in the
// flight number, same origin). Run: npx tsx scripts/dup-check.ts CYVR CYYZ
import { aadcAirport } from '../server/sources';
const norm = (a: string) => a.toUpperCase().replace(/^([A-Z]{3})0+(?=\d)/, '$1');
for (const icao of process.argv.slice(2)) {
  const r = await aadcAirport(icao);
  const d = r.value as { buckets: Array<{ flights: Array<Record<string, string>> }> };
  const fl = d.buckets.flatMap(b => b.flights);
  const m = new Map<string, Array<Record<string, string>>>();
  for (const f of fl) { const k = `${norm(f.acid)}|${f.origin}`; m.set(k, [...(m.get(k) ?? []), f]); }
  const dups = [...m.values()].filter(v => v.length > 1);
  console.log(`${icao}: ${fl.length} flights in this reading, ${dups.length} listed more than once`);
  for (const v of dups) console.log('  ' + v.map(f => `${f.acid} ${f.origin} ${f.type} etd=${f.etd} eta=${f.eta} ctr=${f.center} airline=${f.airline}`).join('  ||  '));
  const kal = fl.filter(f => /^KAL0*7\d$/.test(f.acid));
  for (const f of kal) console.log(`  [KAL] ${f.acid} ${f.origin} ${f.type} etd=${f.etd} eta=${f.eta}`);
}
