// Live check of the runway alignment (1.44.1): for each monitored airport, the bundled runway ends (OurAirports)
// against the runways as drawn on the diagram (production snapshots, OpenStreetMap). No secret needed; run where
// the deployed app is reachable: npx tsx scripts/rw-align-check.ts [https://…]
import { readFileSync } from 'node:fs';
import { alignedEnds, runwaysOf, type AdmData } from '../shared/aerodrome';
const BASE = process.argv[2] ?? 'https://vigie-one-gamma.vercel.app';
const db = JSON.parse(readFileSync('src/data/airports.json', 'utf8')) as { airports: Array<{ icao: string; runways: Array<{ ends: Array<{ id: string; lat: number | null; lon: number | null; hdgTrue: number | null }> }> }> };
const idx = (await (await fetch(`${BASE}/adm2/index.json`)).json()) as Record<string, string>;
const m = (lat0: number) => (a: { lat: number | null; lon: number | null }, b: { lat: number | null; lon: number | null }) => Math.hypot((a.lon! - b.lon!) * 111_320 * Math.cos(lat0 * Math.PI / 180), (a.lat! - b.lat!) * 110_540);
for (const icao of Object.keys(idx)) {
  const d = (await (await fetch(`${BASE}/adm2/${icao}.json`)).json()) as AdmData;
  const ap = db.airports.find(a => a.icao === icao)!;
  const rs = runwaysOf(d, ap.runways);
  const lines = [`== ${icao}: ${rs.length} runways as drawn (${rs.map(r => `${r.name || '(no ref)'}:${r.ways.length}`).join(' ')})`];
  for (const rw of ap.runways) {
    const [a, b] = rw.ends;
    if (a?.lat == null || b?.lat == null) continue;
    const al = alignedEnds(rs, a, b);
    const dist = m(a.lat);
    lines.push(al ? `  ${a.id}/${b.id}: moved ${dist(a, al[0]).toFixed(0)} m / ${dist(b, al[1]).toFixed(0)} m; length ${dist(a, b).toFixed(0)} → ${dist(al[0], al[1]).toFixed(0)} m; heading ${a.hdgTrue} → ${al[0].hdgTrue!.toFixed(1)}`
      : `  ${a.id}/${b.id}: not on the diagram — bundled ends kept`);
  }
  console.log(lines.join('\n'));
}
