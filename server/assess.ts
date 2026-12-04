// "Ask Claude": a written assessment of demand against capacity for one airport, from the capacity check the browser
// computed (live METAR/TAF/ATIS/RSC/NOTAM/AADC data and the hour-by-hour check) and the ATFM Policy Manual extracts,
// which the server adds itself from the sealed file — the browser never sends or receives the manual's text here.
// Anthropic Messages API, key in ANTHROPIC_API_KEY (server only). Advisory: the ODM / NOC decide through CDM.
import type { AtfmData } from '../shared/capacity';

/** The FSM notions the assessment leans on, paraphrased from the FAA FSM User's Guide (v13). */
const FSM_NOTES = `FSM notions (FAA Flight Schedule Monitor User's Guide v13, paraphrased):
- Evaluating demand vs capacity (ch. 7): when arrival demand exceeds the AAR a TMI may be needed; an excess absorbed in the next hour rarely needs one, several hours significantly over the AAR may. A GDP, a Ground Stop, or both may be necessary.
- Airborne holding model (ch. 18): expected airborne delay = ASLOT − ETA when flights take arrival slots at the program rate. If average and maximum delays are minimal, airborne holding can be a valid option instead of a GDP.
- Ground Stop (glossary, ch. 19–20): holds flights at their departure airports for a specified time; a GS can be extended, reduced in scope, purged, or followed by a GDP when the constraint lasts.
- GDP (glossary): assigns ground delay (EDCTs) before departure; revision and compression adjust it as conditions change.`;

export interface AssessBody {
  lang?: 'en' | 'fr';
  icao?: string;
  /** what the browser computed and the live data it used */
  check?: unknown;
}

function rowsText(data: AtfmData, icao: string): string {
  const ap = data.airports[icao];
  if (!ap) return '';
  const h = ap.headers;
  const lines = ap.rows.map(r => `- ${r.arr} | dep ${r.dep} | ${h.visual}: ${r.cells.visual} | ${h.vmc}: ${r.cells.vmc} | ${h.imc}: ${r.cells.imc} | ${h.cat23}: ${r.cat23Raw || '(blank)'}${r.note ? ` | note: ${r.note}` : ''}`);
  const winter = ap.winter.map(w => `- Typical winter storm: ${w.label}: AAR ${w.aar}`);
  return [`Appendix ${ap.appendix} — ${ap.name} arrival rates (AAR), pp. ${ap.pages}:`, ...lines, ...winter, ...ap.notes.map(n => `- ${n}`), data.rateNote,
    ...(ap.vigieNotes ?? []).map(n => `- (Vigie reading) ${n}`)].join('\n');
}

export function assessPrompt(data: AtfmData, icao: string, lang: 'en' | 'fr'): string {
  const xw = data.crosswind.airports[icao];
  const m = data.crosswind.mats;
  const ex = data.excerpts;
  const R = data.rules;
  const matrix = data.matrix.map(r => `- ${r.situation}. Examples: ${r.examples.join('; ')}. TMI issues: ${r.issues.join(' ')} Points for consideration: ${r.points.join(' ')}`).join('\n');
  return [
    `You support a NAV CANADA National Operations Centre (NOC) manager. Assess arrival demand against capacity at ${icao} for the hours given, in the light of the ATFM Policy Manual extracts below, the weather, runway availability, runway surface condition and any other condition in the data.`,
    'Rules:',
    '- Use only the data and extracts given here. Do not invent rates, flights, weather or procedures. Say when data is missing, stale or ambiguous.',
    '- The manual\'s rates are for estimating purposes only; the hour-by-hour check is Vigie\'s deterministic reading of them (weather category from METAR/TAF, crosswind criteria, closures, AADC demand, airborne-holding model slot − ETA). Point out where you disagree with it and why.',
    `- Follow the manual's principles: least restrictive TMI consistent with safety; spikes looked at for recovery in the following ${R.spikeRecoveryMin}-minute periods; ${R.holdMin}–${R.holdMax} min airborne holding communicated by advisory; APREQ when the delay is ${R.apreqMaxDelayMin} min or less and the constraint ${Math.round((R.apreqMaxConstraintMin / 60) * 10) / 10} h or less; sustained excess over ${R.sustainedMin} min typically requires a TMI; Ground Stop when holding is saturated or will be, or arrivals cannot be accepted. Quote page references when you rely on them.`,
    '- This is advisory input to CDM. The ACC Operational Duty Manager determines the need for a TMI; the NOC coordinates. Never present the result as a decision.',
    `- Answer in ${lang === 'fr' ? 'French (Canadian usage, aviation terms as used at NAV CANADA)' : 'English'}. Use these sections with short headings: Situation; Capacity by hour (rate, why); Demand vs capacity; Options (least restrictive first, with trade-offs and timing); Suggested course of action; What to watch (triggers to revise). Keep it under about 450 words. Plain text with simple "-" bullets; no tables.`,
    '',
    `=== ${data.source} — extracts ===`,
    rowsText(data, icao),
    '',
    `Crosswind criteria (${xw ? xw.ref : m.ref}):`,
    ...(xw ? [String(xw.text)] : (Array.isArray(m.text) ? m.text : [m.text])).map(t => `- ${t}`),
    '',
    ex.advisories, ex.apreq, ex.holding, ex.metering, ex.gdp, ex.gs, ex.policies, ex.need, ex.odm, ex.hotline, ex.decision, ex.diversion,
    '',
    `Appendix J — TMI Matrix:\n${matrix}`,
    '',
    `Appendix E — Factors impacting published AAR: ${data.factors.join('; ')}.`,
    '',
    FSM_NOTES,
  ].filter(x => x != null).join('\n');
}

export async function askClaude(o: { key: string; model: string; system: string; check: unknown; icao: string }): Promise<{ ok: true; text: string; model: string; usage?: unknown } | { ok: false; status: number; error: string }> {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': o.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    signal: AbortSignal.timeout(55_000),
    body: JSON.stringify({
      model: o.model,
      max_tokens: 1800,
      system: [{ type: 'text', text: o.system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: `Live data and Vigie's capacity check for ${o.icao} (JSON; times UTC):\n${JSON.stringify(o.check)}` }],
    }),
  });
  const j = await r.json().catch(() => ({})) as { content?: Array<{ type: string; text?: string }>; error?: { message?: string }; model?: string; usage?: unknown };
  if (!r.ok) return { ok: false, status: r.status, error: `Anthropic API ${r.status}: ${j.error?.message ?? 'request failed'}` };
  const text = (j.content ?? []).filter(c => c.type === 'text').map(c => c.text ?? '').join('').trim();
  if (!text) return { ok: false, status: 502, error: 'the Anthropic API returned no text' };
  return { ok: true, text, model: j.model ?? o.model, usage: j.usage };
}
