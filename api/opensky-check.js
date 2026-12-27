export const config = { runtime: 'edge', regions: ['fra1'] };
let run;
async function check() {
  const start = Date.now();
  let phase = 'connect';
  try {
    const r = await fetch('https://opensky-network.org/api/states/all?lamin=41&lamax=84&lomin=-142&lomax=-52', {
      signal: AbortSignal.timeout(18000), headers: { accept: 'application/json', 'user-agent': 'Vigie traffic map' }
    });
    const headersMs = Date.now() - start;
    if (!r.ok) return { status: r.status, headersMs };
    phase = 'decode';
    const j = await r.json();
    return { status: r.status, headersMs, totalMs: Date.now()-start, age: Math.round(Date.now()/1000-j.time), valid: Array.isArray(j.states) };
  } catch(e) {
    return { phase, elapsedMs:Date.now()-start, reason: e.name, code: String(e.cause?.code || '').slice(0,32) };
  }
}
export default async function handler() {
  if (Date.now()>Date.parse('2026-12-27T05:10:00Z')) return new Response(null,{status:410});
  run ??= check();
  return Response.json({region:process.env.VERCEL_REGION,...await run}, {headers:{'Cache-Control':'public, s-maxage=600'}});
}
