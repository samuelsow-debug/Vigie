// Airport-diagram snapshots (public/adm2/<ICAO>.json; 1.43, the fuller diagrams of 1.57): the monitored airports'
// runways, taxiways, aprons, buildings, stands and holding positions from OpenStreetMap through the public Overpass
// service, with the same extent and compaction as the app server, so the diagrams open at once even when Overpass
// is busy. (public/adm, the lighter copies of the earlier versions, is no longer written.)
//   npx tsx scripts/adm-snapshot.ts --build   during the Vercel build: best effort, four minutes at most.
//     Copies are kept in node_modules/.cache/vigie-adm2, which Vercel's build cache carries from one deployment to
//     the next: a copy under 7 days old is reused as is, an older one is refreshed, and kept if Overpass is busy;
//     an airport never fetched yet in the fuller form gets the lighter copy of the earlier versions if the build
//     cache still has it (node_modules/.cache/vigie-adm), else is left to the app server until a later build gets it.
//   npx tsx scripts/adm-snapshot.ts CYQB …    by hand, for given airports
// Data © OpenStreetMap contributors, ODbL 1.0 — see public/adm2/LICENSE.md. Never fails the build.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { ADM_V, admRadius, compactOverpass, overpassQuery, type AdmData } from '../shared/aerodrome';

const INSTANCES = ['https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass-api.de/api/interpreter'];
const UA = 'Vigie (NOC operational awareness; airport diagram snapshot at build time)';
const args = process.argv.slice(2);
const build = args.includes('--build');
const deadline = Date.now() + (build ? 240_000 : 30 * 60_000);
const defaults = [...readFileSync('src/store.ts', 'utf8').matchAll(/DEFAULT_AIRPORTS = \[([^\]]*)\]/g)][0]?.[1].match(/[A-Z0-9]{4}/g) ?? [];
const list = args.filter(a => !a.startsWith('--')).map(s => s.toUpperCase());
const todo = list.length ? list : defaults;
const db = JSON.parse(readFileSync('src/data/airports.json', 'utf8')) as { airports: Array<{ icao: string; lat: number; lon: number; runways: Array<{ ends: Array<{ lat: number | null; lon: number | null }> }> }> };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const CACHE = 'node_modules/.cache/vigie-adm2';
const OLD_CACHE = 'node_modules/.cache/vigie-adm';
const REUSE_DAYS = 7;
const cached = (icao: string): AdmData | null => {
  try { const d = JSON.parse(readFileSync(`${CACHE}/${icao}.json`, 'utf8')) as AdmData; return d.ways?.length && d.v === ADM_V ? d : null; } catch { return null; }
};
const age = (d: AdmData) => (Date.now() - Date.parse(d.fetchedAt)) / 86400_000;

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
      const d = compactOverpass(JSON.parse(text), icao, undefined, [ap.lon, ap.lat]);
      if (!d.ways.some(w => w.k === 'rwy' || w.k === 'twy')) throw new Error('no runway or taxiway mapped');
      return d;
    } catch (e) {
      errors.push(`${new URL(base).host}: ${e instanceof Error ? e.message : String(e)}`);
      await sleep(Math.min(5000 * (attempt + 1), Math.max(0, deadline - Date.now() - 5000)));
    }
  }
  throw new Error(errors.join('; ') || 'out of time');
}

const done: Record<string, string> = {};
mkdirSync('public/adm2', { recursive: true });
mkdirSync(CACHE, { recursive: true });
const keep = (icao: string, d: AdmData) => { writeFileSync(`public/adm2/${icao}.json`, JSON.stringify(d)); done[icao] = d.fetchedAt.slice(0, 10); };
// recent copies as they are; the others fetched, never fetched first, then the oldest
const queue: string[] = [];
for (const icao of todo) {
  const c = cached(icao);
  if (c && age(c) < REUSE_DAYS) { keep(icao, c); console.log(`adm-snapshot ${icao}: copy of ${c.fetchedAt.slice(0, 10)} reused`); } else queue.push(icao);
}
queue.sort((a, b) => (cached(a) ? Date.parse(cached(a)!.fetchedAt) : 0) - (cached(b) ? Date.parse(cached(b)!.fetchedAt) : 0));
// two lanes, one per Overpass instance to start with (each instance allows a couple of queries at a time)
await Promise.all([0, 1].map(async lane => {
  for (let icao = queue.shift(); icao; icao = queue.shift()) {
    try {
      const d = await fetchOne(icao, lane);
      writeFileSync(`${CACHE}/${icao}.json`, JSON.stringify(d));
      keep(icao, d);
      console.log(`adm-snapshot ${icao}: ${d.ways.length} ways, ${JSON.stringify(d).length} bytes`);
    } catch (e) {
      const c = cached(icao);
      if (c) keep(icao, c);
      console.log(`adm-snapshot ${icao}: ${c ? `kept the copy of ${c.fetchedAt.slice(0, 10)}` : 'skipped'} (${e instanceof Error ? e.message : String(e)})`);
    }
  }
}));
// an airport OpenStreetMap has not answered for since the fuller form (1.57): the lighter copy of the earlier
// versions, still in the build cache, is published meanwhile — the app draws it and asks its server for the fuller one
for (const icao of todo) {
  if (done[icao]) continue;
  try {
    const d = JSON.parse(readFileSync(`${OLD_CACHE}/${icao}.json`, 'utf8')) as AdmData;
    if (d.ways?.length) { keep(icao, d); console.log(`adm-snapshot ${icao}: earlier form of ${d.fetchedAt.slice(0, 10)} published meanwhile`); }
  } catch { /* never fetched before either */ }
}
writeFileSync('public/adm2/index.json', JSON.stringify(done));
console.log(`adm-snapshot: ${Object.keys(done).length}/${todo.length} airports`);
