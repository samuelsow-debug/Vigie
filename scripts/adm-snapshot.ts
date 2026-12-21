// Airport-diagram snapshots (public/adm2/<ICAO>.json; 1.43, the fuller diagrams of 1.57): the monitored airports'
// runways, taxiways, aprons, buildings, stands and holding positions from OpenStreetMap through the public Overpass
// service, with the same extent and compaction as the app server, so the diagrams open at once even when Overpass
// is busy. (public/adm, the lighter copies of the earlier versions, is no longer written.)
//   npx tsx scripts/adm-snapshot.ts --build   during the Vercel build: best effort, four minutes at most.
//     Copies are kept in node_modules/.cache/vigie-adm2, which Vercel's build cache carries from one deployment to
//     the next: a copy under 7 days old is reused as is, an older one is refreshed, and kept if Overpass is busy;
//     the copies the app is serving in production carry over too (VIGIE_ADM_FROM, else the project's production
//     address on Vercel): Vercel sometimes builds with no cache at all, and OpenStreetMap is busy more often than
//     not — an airport fetched once stays published from one deployment to the next whatever happens to either.
//     An airport never fetched yet in the fuller form gets the lighter copy of the earlier versions if the build
//     cache still has it (node_modules/.cache/vigie-adm), else is left to the app server until a later build gets it.
//   npx tsx scripts/adm-snapshot.ts CYQB …    by hand, for given airports
// Data © OpenStreetMap contributors, ODbL 1.0 — see public/adm2/LICENSE.md. Never fails the build.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { ADM_AGENT as UA, ADM_OVERPASS, ADM_V, validAdm, admRadius, compactOverpass, overpassQuery, type AdmData } from '../shared/aerodrome';

const args = process.argv.slice(2);
const build = args.includes('--build');
const deadline = Date.now() + (build ? 240_000 : 30 * 60_000);
const defaults = [...readFileSync('src/store.ts', 'utf8').matchAll(/DEFAULT_AIRPORTS = \[([^\]]*)\]/g)][0]?.[1].match(/[A-Z0-9]{4}/g) ?? [];
const list = args.filter(a => !a.startsWith('--')).map(s => s.toUpperCase());
const todo = list.length ? list : [...new Set([...defaults, 'CYQB'])];
const db = JSON.parse(readFileSync('src/data/airports.json', 'utf8')) as { airports: Array<{ icao: string; lat: number; lon: number; runways: Array<{ ends: Array<{ lat: number | null; lon: number | null }> }> }> };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const CACHE = 'node_modules/.cache/vigie-adm2';
const OLD_CACHE = 'node_modules/.cache/vigie-adm';
const REUSE_DAYS = 7;
function copy(dir: string, icao: string): AdmData | null {
  try {
    const d = JSON.parse(readFileSync(`${dir}/${icao}.json`, 'utf8')) as AdmData;
    return d.v === ADM_V && validAdm(d, icao) ? d : null;
  } catch { return null; }
}
const newest = (a: AdmData | null, b: AdmData | null) => !a || (b && Date.parse(b.fetchedAt) > Date.parse(a.fetchedAt)) ? b : a;
const copies = new Map(todo.map(id => [id, newest(copy(CACHE, id), copy('data/adm-backup', id))]));
const cached = (icao: string) => copies.get(icao) ?? null;
const age = (d: AdmData) => (Date.now() - Date.parse(d.fetchedAt)) / 86400_000;
/** Where the app is in production (its static copies are public): on Vercel the project's production address. */
const LIVE = (process.env.VIGIE_ADM_FROM ?? (process.env.VERCEL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL || 'vigieaero.ca'}` : '')).replace(/\/$/, '');
/** The copy production is serving for an airport, or null (not there, or the address answers something else). */
async function live(icao: string): Promise<AdmData | null> {
  if (!LIVE) return null;
  try {
    const res = await fetch(`${LIVE}/adm2/${icao}.json`, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const d = (await res.json()) as AdmData;
    return validAdm(d, icao) ? d : null;
  } catch { return null; }
}

async function fetchOne(icao: string): Promise<AdmData> {
  const ap = db.airports.find(a => a.icao === icao);
  if (!ap) throw new Error('not in src/data/airports.json');
  const q = encodeURIComponent(overpassQuery(ap.lat, ap.lon, admRadius(ap)));
  const errors: string[] = [];
  for (let attempt = 0; attempt < (build ? 3 : 6); attempt++) {
    const left = deadline - Date.now();
    if (left < 5000) break;
    const base = ADM_OVERPASS;
    try {
      const res = await fetch(`${base}?data=${q}`, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(Math.min(build ? 40_000 : 90_000, left)) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = compactOverpass(JSON.parse(text), icao, undefined, [ap.lon, ap.lat]);
      if (!validAdm(d, icao)) throw new Error('no runway or taxiway mapped');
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
// no recent copy in the build cache (Vercel built without it, or a first build): what production is serving
// carries over when it is recent and in the fuller form, and stays at hand in case OpenStreetMap does not answer
const serving = new Map<string, AdmData>();
await Promise.all(queue.map(async icao => { const d = await live(icao); if (d) serving.set(icao, d); }));
for (const icao of [...queue]) {
  const d = serving.get(icao);
  if (!d || d.v !== ADM_V || age(d) >= REUSE_DAYS) continue;
  writeFileSync(`${CACHE}/${icao}.json`, JSON.stringify(d));
  keep(icao, d);
  queue.splice(queue.indexOf(icao), 1);
  console.log(`adm-snapshot ${icao}: copy of ${d.fetchedAt.slice(0, 10)} carried over from production`);
}
queue.sort((a, b) => (cached(a) ? Date.parse(cached(a)!.fetchedAt) : 0) - (cached(b) ? Date.parse(cached(b)!.fetchedAt) : 0));
// At most two simultaneous queries per build.
await Promise.all([0, 1].map(async () => {
  for (let icao = queue.shift(); icao; icao = queue.shift()) {
    try {
      const d = await fetchOne(icao);
      const previous = newest(cached(icao), serving.get(icao) ?? null);
      if (previous && newest(previous, d) === previous) { keep(icao, previous); continue; }
      writeFileSync(`${CACHE}/${icao}.json`, JSON.stringify(d));
      keep(icao, d);
      console.log(`adm-snapshot ${icao}: ${d.ways.length} ways, ${JSON.stringify(d).length} bytes`);
    } catch (e) {
      // the copy of the build cache, else the one production is serving (older than a week, or of the earlier form)
      const c = newest(cached(icao), serving.get(icao) ?? null);
      if (c) keep(icao, c);
      console.log(`adm-snapshot ${icao}: ${c ? `kept the copy of ${c.fetchedAt.slice(0, 10)}${c.v === ADM_V ? '' : ' (earlier form)'}` : 'skipped'} (${e instanceof Error ? e.message : String(e)})`);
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
