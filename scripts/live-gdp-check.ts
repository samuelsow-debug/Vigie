// Live check of the GDP model against the FAA AADC feed (run where the FAA site is reachable).
// Usage: npx esbuild scripts/live-gdp-check.ts --bundle --platform=node --format=esm --outfile=/tmp/gdp-check.mjs
//        node /tmp/gdp-check.mjs CYUL "<facilities>" [CYYZ "<facilities>" …]
// Models a 3-hour program from the next whole hour at (AAR − 8) and prints the results and warnings.
import { parseAadc } from '../shared/aadc';
import { impactOf, modelGdp, parseScope } from '../shared/gdp';

const H = 3600_000;
const args = process.argv.slice(2);
for (let i = 0; i + 1 < args.length; i += 2) {
  const icao = args[i], scopeText = args[i + 1];
  const r = await fetch(`https://www.fly.faa.gov/aadc/api/airports/${icao}`);
  const d = parseAadc(await r.json());
  const now = Date.now();
  const start = Math.ceil(now / H) * H, end = start + 3 * H;
  const aar = d.rates.find(x => Date.parse(x.start) === start)?.aar ?? d.defaultAar ?? 30;
  const rate = Math.max(4, aar - 8);
  const res = modelGdp(d, { start, end, rates: [rate], afterRate: () => aar, popups: 0, scope: parseScope(scopeText), now });
  const centres = [...new Set(d.buckets.flatMap(b => b.flights.map(f => f.center)))].sort();
  console.log(`${icao} control=${d.control} AAR=${aar} flights=${d.buckets.reduce((s, b) => s + b.flights.length, 0)} centres=${centres.join(' ')}`);
  console.log(`  ${new Date(start).toISOString().slice(11, 16)}Z +3h at ${rate}: in window ${res.inWindow}, controlled ${res.controlled}, exempt ${JSON.stringify(res.exempt)}, avg ${res.avgDelay?.toFixed(1)} (${impactOf(res.avgDelay)?.name}), max ${res.maxDelay}, past end ${res.spill}`);
  console.log(`  warnings: ${res.warnings.map(w => w.code + (w.n != null ? `:${w.n}` : '') + (w.x ? `:${w.x}` : '')).join(', ') || 'none'}`);
}
