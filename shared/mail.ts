// NOC email drafts in the National Operations Centre's house formats: GDP notification (written as already
// issued), declared-emergency notification and the hub update. Emails are English only; every wording rule
// here comes from the NOC's approved examples. Pure functions shared by the Emails view and the tests.

export type Greeting = 'Good morning' | 'Good afternoon' | 'Good evening' | 'Hello';
export const GREETINGS: Greeting[] = ['Good morning', 'Good afternoon', 'Good evening', 'Hello'];
/** Greeting for the local clock hour of drafting: morning before 12, afternoon before 17, then evening. */
export const greetingFor = (hour: number): Greeting => (hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening');

/** Field left empty (shown as a placeholder in the email and listed for the user). */
export type MissingKey = 'apt' | 'tier' | 'from' | 'to' | 'rate' | 'delay' | 'captured' | 'cs' | 'type' | 'orig' | 'dest' | 'time' | 'nature' | 'div' | 'hub';
export interface Draft {
  subject: string;
  body: string;
  missing: MissingKey[];
  /** fields holding something that is not a time (e.g. 'from', 'chg0', 'CYYZ.aarNextAt') */
  bad: string[];
}

const pad = (n: number) => String(n).padStart(2, '0');
/** A Zulu time as typed (1900, 19:00, 19, 930) → 'HHMM'; '' when empty; null when it is not a time. */
export function zulu(v: string | null | undefined): string | null {
  const d = String(v ?? '').replace(/\D/g, '');
  if (!d) return '';
  const s = d.length === 1 ? `0${d}00` : d.length === 2 ? `${d}00` : d.length === 3 ? `0${d}` : d;
  if (s.length !== 4) return null;
  return Number(s.slice(0, 2)) < 24 && Number(s.slice(2)) < 60 ? s : null;
}
const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(2));
const fromMin = (m: number) => { const x = ((m % 1440) + 1440) % 1440; return pad(Math.floor(x / 60)) + pad(x % 60); };
/** "a", "a and b", "a, b and c" (no Oxford comma, as in the NOC examples). */
export const andList = (a: string[]) => (a.length < 2 ? a[0] ?? '' : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
/** Free text as a sentence: capital first letter, final full stop. */
const sentence = (s: string) => { const x = s.trim(); if (!x) return ''; const c = x[0].toUpperCase() + x.slice(1); return /[.!?]$/.test(c) ? c : `${c}.`; };
const code = (s: string) => s.trim().toUpperCase();
const rwy = (s: string) => code(s).replace(/^RWY\s*/, '');

// ---------------------------------------------------------------- GDP / GS notification

export const GDP_REASONS = ['construction', 'staffing', 'volume', 'weather', 'low ceilings', 'snow', 'thunderstorms', 'winds', 'de-icing', 'runway closure', 'taxiway gridlock', 'equipment outage'];
export interface GdpMail {
  /** Ground Delay Program, or Ground Stop (no rate or average delay; the number of flights captured instead) */
  kind: 'gdp' | 'gs';
  apt: string; tier: string;
  captured: string;
  /** reasons ticked from GDP_REASONS, plus other reasons typed (comma-separated) */
  reasons: string[]; other: string;
  from: string; to: string;
  /** program rate from the start, then each change from a given time */
  rate: string; changes: Array<{ at: string; rate: string }>;
  delay: string;
}
export const emptyGdpMail = (): GdpMail => ({ kind: 'gdp', apt: '', tier: '', captured: '', reasons: [], other: '', from: '', to: '', rate: '', changes: [], delay: '' });

export function gdpMail(f: GdpMail, greeting: string): Draft {
  const missing: MissingKey[] = [], bad: string[] = [];
  const need = (v: string, ph: string, k: MissingKey) => { if (v) return v; missing.push(k); return ph; };
  const apt = need(code(f.apt), '[ICAO]', 'apt');
  const reasons = [...GDP_REASONS.filter(r => f.reasons.includes(r)), ...f.other.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)];
  const due = reasons.length ? `Due to ${andList(reasons)}, ` : '';
  const z0 = zulu(f.from), z1 = zulu(f.to);
  if (z0 === null) bad.push('from');
  if (z1 === null) bad.push('to');
  const tierIn = (f.tier ?? '').trim().replace(/^tier\s*/i, '');
  if (f.kind === 'gs') {
    // GS: the tier only when given; the flights captured in place of rate and delay
    const from = need(z0 ?? '', '[xxxx]', 'from'), to = need(z1 ?? '', '[xxxx]', 'to');
    const n = (f.captured ?? '').replace(/\D/g, '');
    const gs = `GS${tierIn ? ` Tier ${tierIn}` : ''}`;
    const captured = n ? `${n} ${n === '1' ? 'flight' : 'flights'}` : (missing.push('captured'), '[xx] flights');
    return {
      subject: `${apt} ${gs} – ${from}-${to}z`,
      body: `${greeting},\n\n${due}${apt} issued a ${gs} from ${from}-${to}z with ${captured} captured.`,
      missing, bad,
    };
  }
  const tier = need(tierIn, '[n]', 'tier');
  const from = need(z0 ?? '', '[xxxx]', 'from'), to = need(z1 ?? '', '[xxxx]', 'to');
  const r0 = need(f.rate.trim(), '[xx]', 'rate');
  const changes = f.changes.map((c, i) => { const at = zulu(c.at); if (at === null) bad.push(`chg${i}`); return { at: at ?? '', rate: c.rate.trim() }; }).filter(c => c.at && c.rate);
  let rate = `with a program rate of ${r0}.`;
  if (z0 && changes.length) {
    const rel = (t: string) => (toMin(t) - toMin(z0) + 1440) % 1440;
    const segs = [{ at: z0, rate: r0 }, ...changes.filter(c => rel(c.at) > 0).sort((a, b) => rel(a.at) - rel(b.at))];
    if (segs.length > 1) {
      const parts = segs.slice(0, -1).map((s, i) => {
        const win = `${s.at}-${fromMin(toMin(segs[i + 1].at) - 1)}z`;
        const first = i === 0 ? ({ 60: 'the first hour', 120: 'the first two hours', 180: 'the first three hours' } as Record<number, string>)[rel(segs[1].at)] : undefined;
        return first ? `${s.rate} for ${first} (${win})` : `${s.rate} from ${win}`;
      });
      rate = `with a program rate of ${parts.join(', ')}, then ${segs[segs.length - 1].rate} thereafter.`;
    }
  }
  const delay = need(f.delay.trim(), '[xx]', 'delay');
  return {
    subject: `${apt} GDP Tier ${tier} – ${from}-${to}z`,
    body: `${greeting},\n\n${due}${apt} issued a GDP Tier ${tier} from ${from}-${to}z ${rate}\nAverage delays of ${delay} minutes advertised.`,
    missing, bad,
  };
}

/** The GDP model's program (start/end ISO whole hours, end exclusive; rate; per-hour rates; "Tier n") as email fields. */
export function gdpFromModel(apt: string, m: { start: string; end: string; rate: number; byHour: Record<string, number>; tier: string | null }): Partial<GdpMail> {
  const s = Date.parse(m.start), e = Date.parse(m.end);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return {};
  const hhmm = (ms: number) => { const d = new Date(ms); return pad(d.getUTCHours()) + pad(d.getUTCMinutes()); };
  // rates are kept per clock hour; a program may start or end inside an hour
  const H = 3600_000;
  const rateAt = (ms: number) => { const h = Math.floor(ms / H) * H; const k = Object.keys(m.byHour).find(x => Date.parse(x) === h); return k ? m.byHour[k] : m.rate; };
  const changes: GdpMail['changes'] = [];
  let prev = rateAt(s);
  for (let h = Math.floor(s / H) * H + H; h < e; h += H) { const r = rateAt(h); if (r !== prev) { changes.push({ at: hhmm(h), rate: String(r) }); prev = r; } }
  return { kind: 'gdp', apt, from: hhmm(s), to: hhmm(e - 60_000), rate: String(rateAt(s)), changes, tier: m.tier?.match(/\d+\+?/)?.[0] ?? '' };
}

// ---------------------------------------------------------------- declared emergency

export type Declaration = 'emergency' | 'panpan' | 'none';
export type Outcome = 'return' | 'continue' | 'divert';
export const LANDING_WORDS = ['safely', 'without further incident', 'without further problems', 'without further event'];
export const ARFF_WORDS = ['on standby', 'in attendance'];
export const CLOSINGS = ['AVOPs advised.', 'AVOPS advised.', 'AVOPs notified.', 'AVOPS notified.'];
/** entities often notified; TOWER stands for the tower of the landing airport */
export const NOTIFIED = ['JRCC Halifax', 'JRCC Trenton', 'JRCC Victoria', 'TOWER', 'TSB'];
export const NATURES = ['an engine issue', 'a pressurization issue', 'a landing gear issue', 'a flap indication', 'a cracked windshield', 'smoke in the cockpit', 'a medical emergency', 'minimum fuel', 'a bird strike'];

export interface EmerMail {
  cs: string; type: string; orig: string; dest: string;
  decl: Declaration; time: string; approx: boolean;
  /** in the crew's words, as a noun phrase: "a pressurization issue" */
  nature: string;
  /** free sentence: other crew / ATC actions */
  actions: string;
  outcome: Outcome; divert: string;
  land: string; rwy: string; how: string; arff: string;
  rwyClosed: string; rwyUntil: string; impact: string; noImpact: boolean;
  notified: string[]; otherNotified: string; closing: string;
}
export const emptyEmerMail = (): EmerMail => ({
  cs: '', type: '', orig: '', dest: '', decl: 'emergency', time: '', approx: false, nature: '', actions: '',
  outcome: 'return', divert: '', land: '', rwy: '', how: 'safely', arff: '', rwyClosed: '', rwyUntil: '', impact: '', noImpact: true,
  notified: [], otherNotified: '', closing: 'AVOPs advised.',
});

/** Airport where the flight lands (origin on a return, destination if it continued, else the diversion). */
export const landingAirport = (f: EmerMail) => code(f.outcome === 'return' ? f.orig : f.outcome === 'continue' ? f.dest : f.divert);

export function emergencyMail(f: EmerMail, greeting: string): Draft {
  const missing: MissingKey[] = [], bad: string[] = [];
  const need = (v: string, ph: string, k: MissingKey) => { if (v) return v; missing.push(k); return ph; };
  const cs = need(code(f.cs), '[CALLSIGN]', 'cs'), type = need(code(f.type), '[TYPE]', 'type');
  const orig = need(code(f.orig), '[ORIG]', 'orig'), dest = need(code(f.dest), '[DEST]', 'dest');
  const z = zulu(f.time);
  if (z === null) bad.push('time');
  const at = `${f.approx ? 'at approximately' : 'at'} ${need(z ?? '', '[xxxx]', 'time')}Z`;
  const nature = need(f.nature.trim(), '[nature]', 'nature');
  const s1 = f.decl === 'none'
    ? `${cs} (${type}) ${orig}–${dest} reported ${nature} ${at}.`
    : `${cs} (${type}) ${orig}–${dest} declared ${f.decl === 'panpan' ? 'a PAN PAN' : 'an emergency'} ${at} due to ${nature}.`;
  const apt = f.outcome === 'return' ? orig : f.outcome === 'continue' ? dest : need(code(f.divert), '[ICAO]', 'div');
  let s2 = f.outcome === 'return' ? `The flight crew elected to return to ${apt}` : f.outcome === 'continue' ? `The flight crew continued to ${apt}` : `The aircraft diverted to ${apt}`;
  const land = zulu(f.land);
  if (land === null) bad.push('land');
  if (land) {
    s2 += `, landing ${f.how || 'safely'} at ${land}Z`;
    if (rwy(f.rwy)) s2 += ` on RWY ${rwy(f.rwy)}`;
    if (f.arff) s2 += ` with ARFF ${f.arff}`;
  }
  s2 += '.';
  const impact: string[] = [];
  const until = zulu(f.rwyUntil);
  if (until === null) bad.push('rwyUntil');
  if (rwy(f.rwyClosed)) impact.push(`${apt} RWY ${rwy(f.rwyClosed)} was closed for inspection${until ? ` until ${until}Z` : ''}.`);
  if (sentence(f.impact)) impact.push(sentence(f.impact));
  if (!impact.length && f.noImpact) impact.push('No operational impact.');
  const others = [...NOTIFIED.filter(n => f.notified.includes(n)).map(n => (n === 'TOWER' ? `${apt} Tower` : n)), ...f.otherNotified.split(',').map(s => s.trim()).filter(Boolean)];
  const close = `${others.length ? `${andList(others)} ${others.length > 1 ? 'were' : 'was'} notified. ` : ''}${f.closing || 'AVOPs advised.'}`;
  return { subject: '', body: `${greeting},\n\n${[s1, sentence(f.actions), s2, ...impact].filter(Boolean).join(' ')}\n\n${close}`, missing, bad };
}

// ---------------------------------------------------------------- hub update

export const HUB_ORDER = ['CYUL', 'CYYZ', 'CYYC', 'CYVR'];
/** added only when a significant operational impact was discussed */
export const HUB_EXTRAS = ['CYYT', 'CYHZ', 'CYWG', 'CYEG'];
export const CYYZ_MODES = ['LODO', 'LODO+15', 'TRIPLE', 'MINI TRIPLE'];
export const SESSIONS = ['East – Morning Operations', 'West – Morning Operations', 'Hub Operations', 'Strategic Planning Webinar'];
/** The call an email most likely follows, from the local time of drafting (calls at 0745, 1045, 1500 and 1945 Ottawa). */
export const sessionFor = (localMinutes: number) => SESSIONS[localMinutes < 600 ? 0 : localMinutes < 780 ? 1 : localMinutes < 1080 ? 2 : 3];
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
/** 2026-12-03 → 03DEC26 */
export const dateTag = (ymd: string) => { const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? `${m[3]}${MON[Number(m[2]) - 1]}${m[1].slice(2)}` : '[DDMMMYY]'; };

export interface HubSection { cfg: string; aar: string; aarNext: string; aarNextAt: string; mode: string; wip: string; wx: '' | 'VMC' | 'IMC'; wxText: string; tmi: string; cap: string }
export interface HubMail { session: string; date: string; extras: string[]; s: Record<string, HubSection>; to: string; cc: string }
export const emptyHubSection = (): HubSection => ({ cfg: '', aar: '', aarNext: '', aarNextAt: '', mode: '', wip: '', wx: '', wxText: '', tmi: '', cap: '' });
export const DEFAULT_TO = 'Berman, Marie-Pier; Directors Service Delivery; *MTTO; *MACCO';
export const DEFAULT_CC = 'NOC; Pruner Cameron; Shalamo Naz';

/** House notation: no "Config:" / "Ops:" prefix, AAR32 without a space, times 1800Z. */
export const notation = (s: string) => s.trim()
  .replace(/^(config|ops)\s*:\s*/i, '')
  .replace(/\bAAR\s+(\d)/gi, 'AAR$1')
  .replace(/\b(\d{4})\s?z\b/gi, '$1Z');

export function hubMail(f: HubMail): Draft {
  const bad: string[] = [], out: string[] = [];
  for (const a of [...HUB_ORDER, ...HUB_EXTRAS.filter(x => f.extras.includes(x))]) {
    const x = { ...emptyHubSection(), ...(f.s[a] ?? {}) };
    const aar = x.aar.replace(/\D/g, ''), next = x.aarNext.replace(/\D/g, ''), at = zulu(x.aarNextAt);
    if (at === null) bad.push(`${a}.aarNextAt`);
    const first = [notation(x.cfg), aar && `AAR${aar}`, next && `planned AAR${next}${at ? ` by ${at}Z` : ''}`, a === 'CYYZ' ? x.mode : ''].filter(Boolean).join(' ');
    const lines = [first, notation(x.wip), [x.wx, notation(x.wxText)].filter(Boolean).join(', '), notation(x.tmi), notation(x.cap)].filter(Boolean);
    if (lines.length) out.push(`${a}:\n${lines.map(l => `• ${l}`).join('\n')}`);
  }
  return { subject: `${f.session} – ${dateTag(f.date)}`, body: out.join('\n\n'), missing: out.length ? [] : ['hub'], bad };
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** Hub update text → HTML for Outlook: airport headings in bold, "• " lines as a real bulleted list. */
export function hubHtml(text: string): string {
  let h = '', ul = false;
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*[•*-]\s+(.*)/);
    if (m) { if (!ul) { h += '<ul style="margin:0 0 10px">'; ul = true; } h += `<li>${esc(m[1])}</li>`; continue; }
    if (ul) { h += '</ul>'; ul = false; }
    if (line.trim()) h += /^[A-Z0-9]{4}:$/.test(line.trim()) ? `<p style="margin:0"><b>${esc(line.trim())}</b></p>` : `<p style="margin:0 0 10px">${esc(line)}</p>`;
  }
  if (ul) h += '</ul>';
  return `<div style="font-family:Aptos,Calibri,sans-serif;font-size:11pt">${h}</div>`;
}
