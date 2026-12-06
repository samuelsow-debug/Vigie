// Watches the FAA AADC arrival list of an airport and reports what happens to controlled (C-prefixed) ETAs between
// readings: which flights lose the C prefix, and what their departure time looked like before and after.
// Run: npx tsx scripts/ctl-transitions.ts CYYZ [readings=5] [seconds between=150]
import { aadcAirport } from '../server/sources';

const icao = process.argv[2] ?? 'CYYZ', n = Number(process.argv[3] ?? 5), every = Number(process.argv[4] ?? 150) * 1000;
type F = { acid: string; origin: string; etd: string; eta: string };
const read = async () => {
  const d = (await aadcAirport(icao, true)).value as { updated: string; control: string | null; buckets: Array<{ flights: F[] }> };
  return { updated: d.updated, control: d.control, fl: d.buckets.flatMap(b => b.flights) };
};
const tab = (fl: F[]) => {
  const m: Record<string, number> = {};
  for (const f of fl) { const k = `etd ${f.etd.charAt(0) || '-'} / eta ${f.eta.charAt(0) || '-'}`; m[k] = (m[k] ?? 0) + 1; }
  return Object.entries(m).sort().map(([k, v]) => `${k}: ${v}`).join(' · ');
};
let prev = await read();
console.log(`${icao} updated ${prev.updated} control ${JSON.stringify(prev.control)} — ${prev.fl.length} flights\n  ${tab(prev.fl)}`);
for (let i = 1; i < n; i++) {
  await new Promise(r => setTimeout(r, every));
  const cur = await read();
  const was = new Map(prev.fl.map(f => [`${f.acid}|${f.origin}`, f]));
  const lost = cur.fl.filter(f => { const p = was.get(`${f.acid}|${f.origin}`); return p && p.eta.charAt(0) === 'C' && f.eta.charAt(0) !== 'C'; });
  console.log(`reading ${i + 1}, updated ${cur.updated}: ${lost.length} flights lost the C prefix`);
  for (const f of lost) { const p = was.get(`${f.acid}|${f.origin}`)!; console.log(`  ${f.acid} ${f.origin}: etd ${p.etd} → ${f.etd} ; eta ${p.eta} → ${f.eta}`); }
  prev = cur;
}
console.log(`end: ${tab(prev.fl)}`);
