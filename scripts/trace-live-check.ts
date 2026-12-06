// Live check of past trails (1.46.1): asks adsb.lol (anonymously, no key) for the aircraft near CYYZ, then the
// server's trace lookup for three airborne ones, and prints what a map would draw. Run: npx tsx scripts/trace-live-check.ts
import { ADSB_BASE, normalizeAdsb, traces } from '../server/traffic';
import { trailPieces } from '../shared/traffic';

const r = await fetch(`${ADSB_BASE}/v2/point/43.68/-79.63/40`, { headers: { accept: 'application/json' } });
const { ac } = normalizeAdsb(await r.json());
const air = ac.filter(x => typeof x.a === 'number' && x.a < 15000).slice(0, 3);
console.log(`point: HTTP ${r.status}, ${ac.length} aircraft, asking traces for ${air.map(x => `${x.c ?? '?'} (${x.h})`).join(', ')}`);
const t = await traces(air.map(x => x.h));
console.log(`traces: asked=${t.asked} trails=${t.traces.length} none=${t.none.length} skipped=${t.skipped.length} quotaLeft=${t.quotaLeft ?? '?'} error=${t.error ?? '-'}`);
const now = Date.now();
for (const x of t.traces) {
  const pts = x.pts.map(([tt, lat, lon]) => ({ t: tt, lat, lon }));
  const cur = air.find(a => a.h === x.h)!;
  const pieces = trailPieces(pts, 5 * 60_000, now, cur);
  console.log(`  ${x.h}: ${pts.length} points, from ${Math.round((now - pts[0].t) / 1000)} s ago to ${Math.round((now - pts[pts.length - 1].t) / 1000)} s ago; 5-min trail pieces: ${pieces.map(p => p.length).join('+') || 'none'}`);
}
const again = await traces(air.map(x => x.h));
console.log(`same aircraft again: asked=${again.asked} (shared copy)`);
