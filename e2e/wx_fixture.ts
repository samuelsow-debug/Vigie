// Prints a weather feed (same shape as /api/wx) built from the METARs and TAFs given on stdin as JSON
// {"metar": {"XXXX": "METAR ..."}, "taf": {"XXXX": "TAF ..."}}, for browser tests that answer /api/wx themselves.
// Usage: echo '{...}' | npx tsx e2e/wx_fixture.ts
import { parseMetar } from '../shared/metar';
import { parseTaf } from '../shared/taf';

let input = '';
process.stdin.on('data', d => { input += d; });
process.stdin.on('end', () => {
  const { metar = {}, taf = {} } = JSON.parse(input) as { metar?: Record<string, string>; taf?: Record<string, string> };
  const now = new Date();
  const stations: Record<string, unknown> = {};
  for (const id of new Set([...Object.keys(metar), ...Object.keys(taf)])) {
    const m = metar[id] ? parseMetar(metar[id], now) : null;
    const t = taf[id] ? parseTaf(taf[id], now) : null;
    stations[id] = { metar: m, metarSource: m ? 'test' : null, recent: m ? [{ raw: m.raw, time: m.time, source: 'test' }] : [], taf: t, tafSource: t ? 'test' : null, alternates: [], errors: [] };
  }
  process.stdout.write(JSON.stringify({ generatedAt: now.toISOString(), stations, sources: [{ source: 'test', ok: true, fetchedAt: now.toISOString() }] }));
});
