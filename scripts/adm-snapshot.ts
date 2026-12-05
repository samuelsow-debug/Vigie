// Airport-diagram snapshots (public/adm/<ICAO>.json, 1.43): the monitored airports' runways, taxiways, aprons and
// terminals from OpenStreetMap through the public Overpass service, with the same extent and compaction as the app
// server, so the diagrams open at once even when Overpass is busy.
//   npx tsx scripts/adm-snapshot.ts --build   during the Vercel build: best effort, about two minutes at most,
//                                             an airport that cannot be fetched is simply left to the server
//   npx tsx scripts/adm-snapshot.ts CYQB …    by hand, for given airports
// Data © OpenStreetMap contributors, ODbL 1.0 — see public/adm/LICENSE.md. Never fails the build.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { admRadius, compactOverpass, overpassQuery, type AdmData } from '../shared/aerodrome';

const INSTANCES = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const UA = 'Vigie (NOC operational awareness; airport diagram snapshot at build time)';
const args = process.argv.slice(2);
const build = args.includes('--build');
const deadline = Date.now() + (build ? 150_000 : 30 * 60_000);
const defaults = [...readFileSync('src/store.ts', 'utf8').matchAll(/DEFAULT_AIRPORTS = \[([^\]]*)\]/g)][0]?.[1].match(/[A-Z0-9]{4}/g) ?? [];
const list = args.filter(a => !a.startsWith('--')).map(s => s.toUpperCase());
const todo = list.length ? list : defaults;
const db = JSON.parse(readFileSync('src/data/airports.json', 'utf8')) as { airports: Array<{ icao: string; lat: number; lon: number; runways: Array<{ ends: Array<{ lat: number | null; lon: number | null }> }> }> };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function fetchOne(icao: string, lane: number): Promise<AdmData> {
  const ap = db.airports.find(a => a.icao === icao);
  if (!ap) throw new Error('not in src/data/airports.json');
  const q = encodeURIComponent(overpassQuery(ap.lat, ap.lon, admRadius(ap)));
  const errors: string[] = [];
  for (let attempt = 0; attempt < (build ? 3 : 6); attempt++) {
    const left = deadline - Date.now();
    if (left < 5000) break;
    const base = INSTANCES[(attempt + lane) % INSTANCES.length];
    try {
      const res = await fetch(`${base}?data=${q}`, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(Math.min(build ? 40_000 : 90_000, left)) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = compactOverpass(JSON.parse(text), icao);
      if (!d.ways.length) throw new Error('no runway or taxiway mapped');
      return d;
    } catch (e) {
      errors.push(`${new URL(base).host}: ${e instanceof Error ? e.message : String(e)}`);
      await sleep(Math.min(5000 * (attempt + 1), Math.max(0, deadline - Date.now() - 5000)));
    }
  }
  throw new Error(errors.join('; ') || 'out of time');
}

const done: Record<string, string> = {};
mkdirSync('public/adm', { recursive: true });
// two lanes, one per Overpass instance to start with (each instance allows a couple of queries at a time)
const queue = [...todo];
await Promise.all([0, 1].map(async lane => {
  for (let icao = queue.shift(); icao; icao = queue.shift()) {
    try {
      const d = await fetchOne(icao, lane);
      writeFileSync(`public/adm/${icao}.json`, JSON.stringify(d));
      done[icao] = d.fetchedAt.slice(0, 10);
      console.log(`adm-snapshot ${icao}: ${d.ways.length} ways, ${JSON.stringify(d).length} bytes`);
    } catch (e) { console.log(`adm-snapshot ${icao}: skipped (${e instanceof Error ? e.message : String(e)})`); }
  }
}));
writeFileSync('public/adm/index.json', JSON.stringify(done));
console.log(`adm-snapshot: ${Object.keys(done).length}/${todo.length} airports`);
