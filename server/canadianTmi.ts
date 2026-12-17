// Read only Canadian database rows, then re-create same-origin FAA links from the date and numeric ID.
// Dates are chosen server-side. No upstream URL, title, markup, or raw comments come from the client.
import { canadianListUrl, utcDay, type CanadianFeed, type NocReport, type NoticeRef, type ProgramNotice, type Restriction } from '../shared/canadianTmi';
import { cached, fetchUpstream, mapLimit } from './http';

const DAY = 86400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const plain = (s: string) => s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ' ')
  .replace(/&nbsp;|&#160;|\u00a0/gi, ' ').replace(/&amp;/gi, '&').replace(/&#45;|&[nm]dash;|[–—−]/gi, '-')
  .replace(/&#39;|&apos;/gi, "'").replace(/\r/g, '').trim();
const oneLine = (s: string) => plain(s).replace(/\s+/g, ' ').trim();
type Ref = NoticeRef | (Omit<NoticeRef, 'kind'> & { kind: 'NOC' });
const dayLabel = (date: string) => date.slice(5, 7) + '/' + date.slice(8) + '/' + date.slice(2, 4);
const dayId = (date: string) => date.slice(5, 7) + date.slice(8) + date.slice(0, 4);
function classify(title: string) {
  const kind: Ref['kind'] | null = /\b(?:GROUND DELAY PROGRAM|GDP)\b/.test(title) ? 'GDP'
    : /\b(?:GROUND ?STOP|GS)\b/.test(title) ? 'GS' : /\bCDN ANS OUTLOOK\b/.test(title) ? 'NOC' : null;
  const action: Ref['action'] = /\b(?:CNX|CANCEL\w*|CXL)\b/.test(title) ? 'cancelled' :
    /\b(?:PROPOS\w*|POSSIBLE|POTENTIAL|PLANNED)\b/.test(title) ? 'proposed' : 'issued';
  return { kind, action };
}

export function readIndex(html: string, date: string): Ref[] {
  const result: Ref[] = [];
  const heading = 'CANADIAN ADVISORIES FOR ' + date;
  if (!oneLine(html).toUpperCase().includes(heading)) throw Error('Wrong advisory date or section');
  let recognized = 0;
  for (const row of html.split(/<tr\b[^>]*>/i).slice(1)) {
    const cells = Array.from(row.split(/<\/tr>/i)[0].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi), m => m[1]);
    const [number, element, day, title, sent] = cells.map(c => oneLine(c).toUpperCase());
    if (!/^\d+$/.test(number ?? '')) continue;
    if (cells.length !== 5 || day !== dayLabel(date) || !sent.startsWith(day + ' ') || !/ (?:[01]\d|2[0-3]):[0-5]\d$/.test(sent)) throw Error('Bad advisory row');
    recognized++;
    const { kind, action } = classify(title);
    if (!kind) continue;
    const icao = element.split('/')[0];
    if (kind === 'NOC' ? icao !== 'NOC' : !/^C[A-Z0-9]{3}$/.test(icao)) continue;
    const href = /\bhref\s*=\s*["']([^"']+)/i.exec(cells[0])?.[1]?.replace(/&amp;/gi, '&') ?? '';
    const u = new URL(href, 'https://www.fly.faa.gov/adv/');
    const id = u.searchParams.get('advn') ?? '';
    if (u.origin !== 'https://www.fly.faa.gov' || u.pathname !== '/adv/adv_otherdis' ||
      u.searchParams.get('adv_date') !== dayId(date) || !/^\d{1,6}$/.test(id)) throw Error('Bad advisory link');
    const url = 'https://www.fly.faa.gov/adv/adv_otherdis?adv_date=' + dayId(date) + '&advn=' + id;
    result.push({ number, icao, kind, action, sent: date + 'T' + sent.slice(-5) + ':00.000Z', url });
  }
  if (!recognized && !/NO (?:CANADIAN )?ADVISORIES (?:FOUND|FOR|WERE|HAVE|MATCH YOUR SELECTION CRITERIA)/i.test(oneLine(html))) throw Error('No usable advisory table');
  return result;
}

function message(html: string, ref: Ref) {
  const header = Array.from(html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi), m => oneLine(m[1]).toUpperCase())
    .find(h => /^NAV CANADA ADVZY /.test(h));
  const m = header?.match(/^NAV CANADA ADVZY (\d+) ([A-Z0-9]+)(?:\/\S+)? (\d{2})\/(\d{2})\/(\d{4}) (.+)$/);
  const content = /<pre\b[^>]*>([\s\S]*?)<\/pre>/i.exec(html)?.[1];
  if (!m || +m[1] !== +ref.number || m[2] !== ref.icao || m[5] + '-' + m[3] + '-' + m[4] !== ref.sent.slice(0,10)
    || classify(m[6]).kind !== ref.kind || classify(m[6]).action !== ref.action || !content) throw Error('Advisory identity mismatch');
  return plain(content).toUpperCase();
}

function dated(day: string, hm: string, ref: string) {
  if (!/^(?:[01]\d|2[0-3])[0-5]\d$/.test(hm) && hm !== '2400') throw Error('Invalid time');
  const base = Date.parse(ref);
  const d = new Date(base);
  for (const offset of [0, 1, -1]) {
    const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, +day);
    if (new Date(ms).getUTCDate() === +day && Math.abs(ms - base) < 5 * DAY)
      return ms + (+hm.slice(0,2) * 60 + +hm.slice(2)) * 60_000;
  }
  throw Error('Invalid date');
}
const rangeRe = /(?:(\d\d)\/)?(\d{4})Z?\s*-\s*(?:(\d\d)\/)?(\d{4})Z?\b/;
function period(s: string, ref: string, inclusive: boolean) {
  const m = rangeRe.exec(s);
  if (!m) throw Error('Missing program period');
  const from = dated(m[1] ?? ref.slice(8,10), m[2], ref);
  let to = dated(m[3] ?? utcDay(from).slice(8,10), m[4], iso(from));
  if (!m[3] && to < from) to += DAY;
  if (inclusive && m[4] !== '2400') to += 60_000;
  if (to <= from || to - from > 2 * DAY) throw Error('Invalid program duration');
  return { start: iso(from), until: iso(to) };
}

export function readProgram(html: string, ref: NoticeRef): ProgramNotice {
  const text = message(html, ref);
  const fields = new Map<string, string>();
  let last = '';
  for (const line of text.split('\n')) {
    const kv = /^([A-Z][A-Z ,./()_-]{1,70}):\s*(.*)$/.exec(line.trim());
    if (kv) { last = kv[1].trim().replace(/\s+/g, ' '); fields.set(last, kv[2].trim()); }
    else if (last && line.trim()) fields.set(last, fields.get(last) + ' ' + line.trim());
  }
  const field = (...labels: string[]) => labels.map(n => fields.get(n)).find(Boolean) ?? '';
  if (field('CTL ELEMENT').split(/\s/)[0] !== ref.icao) throw Error('Different control element');
  const gdp = ref.kind === 'GDP';
  const window = gdp ? field('ARRIVALS ESTIMATED FOR', 'ANTICIPATED ARRIVALS ESTIMATED FOR', 'CUMULATIVE PROGRAM PERIOD', 'ANTICIPATED CUMULATIVE PROGRAM PERIOD', 'PROGRAM PERIOD')
    : field('GROUND STOP PERIOD','ANTICIPATED GROUND STOP PERIOD','GS PERIOD');
  const time = ref.action === 'cancelled' ? { start: ref.sent, until: ref.sent } : period(window, ref.sent, gdp);
  const rate = field('PROGRAM RATE','ANTICIPATED PROGRAM RATE');
  if (gdp && ref.action !== 'cancelled' && !/^\d{1,3}(?:\s*\/\s*\d{1,3})*$/.test(rate)) throw Error('Invalid program rate');
  const delay = field('NEW TOTAL, MAXIMUM, AVERAGE DELAYS').split('/').map(s => s.trim());
  const minutes = (s?: string) => s && /^\d+(?:\s*MIN\w*)?$/.test(s) ? parseInt(s, 10) : null;
  const scope = [field('DEP SCOPE', 'DEP FACILITIES INCLUDED', 'DEPARTURE FACILITIES INCLUDED'),
    field('ADDITIONAL DEP FACILITIES INCLUDED'), field('CANADIAN DEP ARPTS INCLUDED')].filter(Boolean).join(' ').slice(0,500);
  return { ...ref, ...time, scope, rates: gdp && rate ? rate.split('/').map(Number) : [],
    average: minutes(field('AVERAGE DELAY','ANTICIPATED AVERAGE DELAY') || delay[2]),
    maximum: minutes(field('MAXIMUM DELAY','ANTICIPATED MAXIMUM DELAY') || delay[1]),
    extension: field('PROBABILITY OF EXTENSION').slice(0,50), reason: field('IMPACTING CONDITION', 'REASON').slice(0,120),
    endsStop: gdp && ref.action === 'issued' && /\b(?:GS|GROUND ?STOP)\s+(?:IS\s+)?(?:CNX|CANCELLED|CANCELED)\b/.test(field('COMMENTS')),
  };
}

// Only the Canadian Restrictions section of an NOC outlook. Never derive an airport restriction from a
// mention in a forecast, FAA restrictions, an outage, a runway table, or a centre covering the airport.
export function readReport(html: string, ref: Ref): NocReport {
  const text = message(html, ref);
  const win = period(text.match(/EVENT TIME:\s*([^\n]+)/)?.[1] ?? '', ref.sent, false);
  const section = text.split(/^\s*\d+\.\s*CANADIAN RESTRICTIONS\s*:/m)[1]?.split(/^\s*\d+\.\s*[A-Z]/m)[0];
  if (section == null) throw Error('Missing restrictions section');
  const entries: Restriction[] = [];
  for (const line of section.split('\n')) {
    const s = line.trim().replace(/^[-•*]\s*/, '').replace(/\s+/g,' ');
    const m = /^(C[A-Z0-9]{3}|CZ[A-Z])\s*[-:]?\s+(APREQS?|MIT|MINIT|DTMI|AFP|CTOP|\d+\s+(?:MIT|MINIT))\b/.exec(s);
    if (!m || /\b(?:NIL|NONE|NO|CNX|CANCEL\w*|ENDED|LIFTED|EXPIRED|NOT|REMOVED|RELEASED)\b/.test(s)) continue;
    const kind = m[2].replace(/^\d+\s+/, '').replace(/APREQS/, 'APREQ') as Restriction['kind'];
    const timed = rangeRe.test(s);
    const conditional = /\b(?:AS RQD|AS REQ\w*|AS NEEDED|IF|MAY|POSS\w*|EXPECT\w*|PROPOS\w*|ANTICIPATED|PLANNED|POTENTIAL|LIKELY|TBC|TBD)\b/.test(s);
    let span = timed ? period(s, win.start, false) : win;
    // An overnight outlook may give only HHMM for a restriction starting after 0000Z.
    if (timed && !rangeRe.exec(s)?.[1] && utcDay(Date.parse(win.until)) !== win.start.slice(0, 10)
      && span.until <= win.start && Date.parse(span.start) + DAY < Date.parse(win.until)) {
      span = { start: iso(Date.parse(span.start) + DAY), until: iso(Date.parse(span.until) + DAY) };
    }
    entries.push({ ...span, timed, conditional, location: m[1], kind, text: s.slice(0,145) });
  }
  return { number: ref.number, sent: ref.sent, url: ref.url, ...win, entries };
}

export function selectLatest(rows: Ref[]) {
  const seen = new Set<string>();
  let reports = 0;
  return [...rows].sort((a,b) => b.sent.localeCompare(a.sent) || +b.number - +a.number).filter(r => {
    if (r.kind === 'NOC') return r.action === 'issued' && ++reports <= 2;
    const key = r.icao + '/' + r.kind;
    if (seen.has(key)) return false;
    const k = r.action === 'proposed' ? key + '/proposal' : key;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });
}

export async function canadianFeed(now = Date.now(), force = false): Promise<CanadianFeed> {
  const date = utcDay(now);
  const feed: CanadianFeed = { date, health: 'ok', checked: null, notices: [], reports: [], gaps: [] };
  const lists = await Promise.all([date, utcDay(now - DAY)].map(async day => {
    try {
      // At 0000Z fetch the closed day again in case a late cancellation followed the last poll.
      return await cached((day === date ? 'tmi:index:' : 'tmi:previous:') + day, day === date ? 75_000 : 1800_000,
        async () => readIndex((await fetchUpstream(canadianListUrl(day), { timeoutMs: 4800, accept: 'text/html' })).text, day),
        { force: day === date && force, staleMaxMs: 15 * 60_000 });
    } catch { return null; }
  }));
  if (!lists[0] || !lists[1]) return { ...feed, health: lists[0] ? 'incomplete' : 'unavailable' };
  feed.checked = iso(lists[0].fetchedAt);
  if (lists.some(r => r?.stale)) return { ...feed, health: 'stale' };
  const refs = selectLatest([...lists[0].value, ...lists[1].value]);
  const results = await mapLimit(refs.slice(0, 16), 4, async r => {
    try {
      if (r.action === 'cancelled' && r.kind !== 'NOC') {
        // The Canadian index already establishes a cancellation. Never restore a superseded program.
        return { ...r, start: r.sent, until: r.sent, scope: '', rates: [], reason: '', extension: '', average: null, maximum: null, endsStop: false } as ProgramNotice;
      }
      const response = await cached('tmi:message:' + r.url, 6 * 3600_000, async () => {
        const html = (await fetchUpstream(r.url, { timeoutMs: 3400, accept: 'text/html' })).text;
        return r.kind === 'NOC' ? readReport(html, r) : readProgram(html, r);
      }, { staleMaxMs: 0 });
      return response.value;
    } catch { return null; }
  });
  for (const [i, ref] of refs.entries()) {
    const value = results[i];
    if (!value) {
      if (ref.kind !== 'NOC' || !feed.reports.some(r => Date.parse(r.start) <= now && now < Date.parse(r.until))) feed.gaps.push(ref.icao);
    } else if ('entries' in value) feed.reports.push(value);
    else feed.notices.push(value);
  }
  feed.notices = feed.notices.filter(n => n.kind !== 'GS' || !feed.notices.some(g => g.icao === n.icao && g.endsStop && g.sent >= n.sent));
  return feed;
}
