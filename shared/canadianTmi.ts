// NAV CANADA program messages as published in the Canadian section of the FAA advisory database.
// A program's rate is not the AADC arrival rate. A ground stop restricts departures.
export const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);
export function canadianListUrl(day: string) {
  return 'https://www.fly.faa.gov/adv/adv_list?advisoryCategory=All&whichAdvisories=Canadian&date=' + day
    + '&airflow=true&_airflow=on&ctop=true&_ctop=on&gStop=true&_gStop=on&gDelay=true&_gDelay=on&route=true&_route=on&other=true&_other=on';
}

export type ProgramKind = 'GDP' | 'GS';
export interface NoticeRef {
  icao: string; number: string; sent: string; url: string; kind: ProgramKind;
  action: 'issued' | 'proposed' | 'cancelled';
}
export interface ProgramNotice extends NoticeRef {
  start: string; until: string; // exclusive instants, UTC
  rates: number[]; scope: string; reason: string; extension: string;
  average: number | null; maximum: number | null;
  endsStop: boolean;
}
export interface Restriction {
  location: string; kind: 'APREQ' | 'MIT' | 'MINIT' | 'DTMI' | 'AFP' | 'CTOP';
  text: string; conditional: boolean; timed: boolean; start: string; until: string;
}
export interface NocReport {
  number: string; url: string; sent: string; start: string; until: string; entries: Restriction[];
}
export interface CanadianFeed {
  gaps: string[]; reports: NocReport[];
  date: string; checked: string | null;
  health: 'ok' | 'incomplete' | 'unavailable' | 'stale';
  notices: ProgramNotice[];
}
export type Phase = 'active' | 'scheduled' | 'proposed' | 'cancelled' | 'ended';
export type TimedNotice = ProgramNotice & { phase: Phase };
export interface TmiContext {
  health: CanadianFeed['health'] | 'loading' | 'demo';
  checked: string | null;
  notices: TimedNotice[];
  conflict: boolean;
  report?: NocReport;
  reportGap?: boolean;
  restrictions: (Restriction & { phase: 'active' | 'scheduled' | 'conditional' | 'reported' })[];
}

const H = 3600_000;
export function tmiContext(feed: CanadianFeed | null, icao: string, now: number, control: string | null, demo: boolean): TmiContext {
  const empty = { checked: null, notices: [], conflict: false, restrictions: [] };
  if (demo) return { ...empty, health: 'demo' };
  if (!feed) return { ...empty, health: 'loading' };
  const age = now - Date.parse(feed.checked ?? '');
  const stale = feed.date !== utcDay(now) || !Number.isFinite(age) || age > 5 * 60_000 || age < -60_000;
  const health = feed.health === 'ok' && stale ? 'stale' : feed.gaps.includes(icao) ? 'incomplete' : feed.health;
  if (health !== 'ok') return { ...empty, health, checked: feed.checked };
  const notices: TimedNotice[] = [];
  for (const n of feed.notices) {
    if (n.icao !== icao) continue;
    const phase = n.action === 'cancelled' ? 'cancelled' : now >= Date.parse(n.until) ? 'ended'
      : n.action === 'proposed' ? 'proposed' : now < Date.parse(n.start) ? 'scheduled' : 'active';
    if (phase === 'ended' && (n.action === 'proposed' || now - Date.parse(n.until) > 2 * H)) continue;
    if (phase === 'cancelled' && now - Date.parse(n.sent) > 3 * H) continue;
    notices.push({ ...n, phase });
  }
  const hasGdp = notices.some(n => n.kind === 'GDP' && n.phase === 'active');
  const saysNone = /^(?:no gdp\b|none$)/i.test(control ?? '');
  const saysGdp = /^(?:GDP|ground delay program)\b/i.test(control ?? '');
  const conflict = (hasGdp && saysNone) || (saysGdp && !notices.some(n => n.kind === 'GDP' && inForce(n)));
  const reportGap = feed.gaps.includes('NOC');
  const report = reportGap ? undefined : feed.reports.find(r => Date.parse(r.start) <= now && now < Date.parse(r.until));
  const restrictions: TmiContext['restrictions'] = [];
  for (const e of report?.entries ?? []) {
    if (e.location !== icao || now >= Date.parse(e.until)) continue;
    restrictions.push({ ...e, phase: e.conditional ? 'conditional' : now < Date.parse(e.start) ? 'scheduled'
      : e.timed ? 'active' : 'reported' });
  }
  return { health, checked: feed.checked, notices, conflict, restrictions, report, reportGap };
}
export const inForce = (n: TimedNotice) => n.phase === 'active' || n.phase === 'scheduled';

// Clip partial first/last hours, retain zero rates, and never extrapolate a missing stepped rate.
export function programsInHour(ctx: TmiContext, hour: number) {
  if (ctx.health !== 'ok') return [];
  return ctx.notices.filter(inForce).flatMap(n => {
    const from = Date.parse(n.start), to = Date.parse(n.until);
    if (from >= hour + H || to <= hour) return [];
    const index = Math.floor(hour / H) - Math.floor(from / H);
    const rate = n.kind === 'GDP' ? n.rates[n.rates.length === 1 ? 0 : index] ?? null : null;
    return [{ kind: n.kind, number: n.number, rate, partial: from > hour || to < hour + H }];
  });
}

// The briefing needs structured facts only. Keep FAA page markup, comments and external links out.
export function briefingTmi(ctx: TmiContext) {
  return { source: 'NAV CANADA via FAA', health: ctx.health, aadcConflict: ctx.conflict,
    nocRestrictions: ctx.restrictions.map(r => ({ ...r, sourceNumber: ctx.report?.number, outlookUntil: ctx.report?.until })),
    nocReportUnavailable: ctx.reportGap || undefined,
    notices: ctx.notices.map(n => ({
      kind: n.kind, number: n.number, status: n.phase, issuedUtc: n.sent,
      ...(n.phase === 'cancelled' || n.phase === 'ended' ? {} : {
        fromUtc: n.start, untilUtcExclusive: n.until, departureScope: n.scope,
        impactingCondition: n.reason, programRates: n.rates, averageDelayMin: n.average, maximumDelayMin: n.maximum,
        extensionProbability: n.extension || undefined,
      }),
    })),
  };
}
