// Fictional programs following the public FAA table layout.
import { describe, expect, it, vi } from 'vitest';
import { readIndex, readReport, readProgram, selectLatest } from '../server/canadianTmi';
import { briefingTmi, canadianListUrl, programsInHour, tmiContext, type CanadianFeed, type NoticeRef } from '../shared/canadianTmi';

const day = '2026-12-31';
const head = '<th>CANADIAN ADVISORIES FOR ' + day + '</th>';
const yr = '12/31/26';
const row = (n: number, element: string, title: string, at: string) =>
  '<tr><td><a href="/adv/adv_otherdis?adv_date=12312026&amp;advn=' + (6000 + n) + '">' + String(n).padStart(3, '0')
  + '</a></td><td>' + element + '</td><td>' + yr + '</td><td>' + title + '</td><td>' + yr + ' ' + at + '</td></tr>';
const c = 'CYUL/CZU';
const index = head + row(1,c,'CDM GROUND DELAY PROGRAM','21:45') + row(2,c,'CDM GROUND STOP','22:42')
  + row(3,'NOC','CDN ANS OUTLOOK','23:10') + row(4,'CZQX/CZQM','DOMESTIC STRUCTURE','23:15');
const [gdp,gs,noc] = readIndex(index, day);
const html = (num: string, loc: string, title: string, body: string) =>
  '<th class="header">NAV CANADA&nbsp;ADVZY&nbsp;' + num + '&nbsp;' + loc + '&nbsp;12/31/2026 ' + title + '</th><pre>' + body + '</pre>';
const message = (n: string, name: string, body: string) => html(n, c, name, 'CTL ELEMENT: CYUL\n' + body);
const delay = message('001','CDM GROUND DELAY PROGRAM', [
  'ARRIVALS ESTIMATED FOR: 31/2330Z - 01/0159Z', 'PROGRAM RATE: 0/20/32', 'DEP SCOPE: (TEST) CZY ZBW', ' CZU ZZZ',
  'AVERAGE DELAY: 36','MAXIMUM DELAY: 87','IMPACTING CONDITION: WX / FOG','COMMENTS: PRIVATE COMMENT',
].join('\n'));
const stop = message('002','CDM GROUND STOP', [
  'GROUND STOP PERIOD: 31/2300Z - 01/0030Z','DEP FACILITIES INCLUDED: (Manual) CZY',
  'NEW TOTAL, MAXIMUM, AVERAGE DELAYS: 95 / 34 / 12','PROBABILITY OF EXTENSION: MEDIUM',
].join('\n'));
const report = html('003','NOC','CDN ANS OUTLOOK', [
  'EVENT TIME: 31/2300 - 0230','1. CANADIAN OUTLOOK:', '- CYVR APREQS 2300-0030Z',
  '2. CANADIAN RESTRICTIONS:', '- CYYZ APREQS AS RQD','- CYUL APREQS 2330-0100Z', '- CZY MIT 2330-0000Z',
  '- CYYC DTMI 5 MINIT', '- CYVR MIT CANCELLED', '3. FAA RESTRICTIONS AFFECTING CANADA:', '- CYVR MIT 2315-0100Z',
].join('\n'));
const now = Date.parse('2026-12-31T23:45:00Z');
function sample(): CanadianFeed {
  return { date: day, checked: new Date(now).toISOString(), health: 'ok', gaps: [],
    notices: [readProgram(delay, gdp as NoticeRef), readProgram(stop, gs as NoticeRef)], reports: [readReport(report, noc)] };
}

describe('Canadian advisories', () => {
  it('constructs the Canadian query by UTC day and retains only operative titles or the NOC outlook', () => {
    expect(new URL(canadianListUrl(day)).searchParams.get('whichAdvisories')).toBe('Canadian');
    expect(readIndex(index, day).map(r => r.kind)).toEqual(['GDP','GS','NOC']);
    expect(gs.url).toBe('https://www.fly.faa.gov/adv/adv_otherdis?adv_date=12312026&advn=6002');
    expect(() => readIndex(index, '2027-01-01')).toThrow();
    expect(() => readIndex(index.replace('/adv/adv_otherdis','https://example.org/adv/adv_otherdis'), day)).toThrow();
    expect(() => readIndex(head + '<html>try again</html>', day)).toThrow();
    expect(readIndex(head + 'No advisories found', day)).toEqual([]);
  });
  it('processes a midnight crossover, zero rate and wrapped departure scope', () => {
    const [a, b] = sample().notices;
    expect(a).toMatchObject({ rates: [0,20,32], scope: '(TEST) CZY ZBW CZU ZZZ', average: 36, maximum: 87, until:'2027-01-01T02:00:00.000Z' });
    expect(b).toMatchObject({ rates: [], extension:'MEDIUM', average: 12, maximum: 34, until:'2027-01-01T00:30:00.000Z' });
    expect(() => readProgram(delay.replace('CTL ELEMENT: CYUL','CTL ELEMENT: CYVR'), gdp as NoticeRef)).toThrow();
    expect(() => readProgram(delay.replace('0/20/32','20/?/30'), gdp as NoticeRef)).toThrow();
    expect(() => readProgram(delay.replace('NAV CANADA','ATCSCC'), gdp as NoticeRef)).toThrow();
  });
  it('selects revisions, proposals and cancellations by airport and initiative, including same-minute replacements', () => {
    const revisions = index + row(6,c,'CDM GROUND DELAY PROGRAM', '23:20') + row(7,c,'CDM PROPOSED GROUND DELAY PROGRAM','23:20')
      + row(8,c,'CDM GS CNX','23:28') + row(9,'CYYZ/CZY','CDM GROUND STOP','23:29');
    expect(selectLatest(readIndex(revisions,day)).map(r => r.number)).toEqual(['009','008','007','006','003']);
    const last = selectLatest(readIndex(revisions + row(10,c,'CDM GROUND DELAY PROGRAM CNX','23:30'), day));
    expect(last.filter(r => r.kind==='GDP').map(r => [r.number,r.action])).toEqual([['010','cancelled']]);
  });
  it('keeps conditional, untimed, airport and centre restrictions distinct from confirmed windows', () => {
    const data = sample();
    const at = (s: string) => tmiContext(data,s,now,null,false).restrictions.map(r => [r.phase,r.kind]);
    expect(at('CYVR')).toEqual([]);
    expect(at('CYYZ')).toEqual([['conditional','APREQ']]);
    expect(at('CYYC')).toEqual([['reported','DTMI']]);
    expect(at('CYUL')).toEqual([['active','APREQ']]);
    expect(at('CZY')).toEqual([['active','MIT']]);
    expect(data.reports[0].until).toBe('2027-01-01T02:30:00.000Z');
  });
  it('does not count a proposal or ended program as active and flags a mismatched AADC status', () => {
    const feed = sample();
    expect(tmiContext(feed,'CYUL',now,'No GDP',false).conflict).toBe(true);
    feed.notices[0].action='proposed';
    feed.notices[1].until=new Date(now).toISOString();
    const c = tmiContext(feed,'CYUL',now,'No GDP',false);
    expect(c.notices.map(n=>n.phase)).toEqual(['proposed','ended']);
    expect(c.conflict).toBe(false);
    expect(programsInHour(c,Date.parse('2026-12-31T23:00Z'))).toEqual([]);
  });
  it('only includes public structured details in the analysis and recognizes partial hours', () => {
    const ctx = tmiContext(sample(),'CYUL',now,null,false);
    const forecast = briefingTmi(ctx);
    expect(forecast.notices).toHaveLength(2);
    expect(JSON.stringify(forecast)).not.toMatch(/COMMENTS|PRIVATE|<pre|https:/);
    expect(programsInHour(ctx, Date.parse('2026-12-31T23:00Z')).map(r=>[r.kind,r.rate,r.partial]))
      .toEqual([['GDP',0,true],['GS',null,false]]);
    expect(programsInHour(ctx, Date.parse('2027-01-01T00:00Z')).map(r=>r.rate)).toEqual([20,null]);
    expect(programsInHour(ctx, Date.parse('2027-01-01T02:00Z'))).toEqual([]);
  });
  it('suppresses stale, incomplete, wrong-day and demonstration states', () => {
    const data = sample();
    expect(tmiContext(data,'CYUL',now+301000,null,false).health).toBe('stale');
    expect(tmiContext(data,'CYUL',now,null,true).notices).toEqual([]);
    expect(tmiContext({ ...data, date: '2026-12-30' },'CYUL',now,null,false).notices).toEqual([]);
    expect(tmiContext({ ...data, gaps:['CYUL'] },'CYUL',now,null,false).health).toBe('incomplete');
    expect(tmiContext({ ...data, gaps:['NOC'] },'CYUL',now,null,false).restrictions).toEqual([]);
  });
  it('retains yesterday’s controls until expiry when the new UTC day has no rows, and checks for late cancellations', async () => {
    vi.resetModules();
    const { canadianFeed } = await import('../server/canadianTmi');
    vi.useFakeTimers();
    const after = Date.parse('2027-01-01T00:00:20Z');
    vi.setSystemTime(after - 40_000);
    const empty = (date: string) => head.replace(day, date) + '<tr><td>NO ADVISORIES MATCH YOUR SELECTION CRITERIA!</td></tr>';
    const onFetch = vi.fn(async (url: string) => {
      const date = new URL(url).searchParams.get('date');
      if (!date) return new Response(url.endsWith('6001') ? delay : stop);
      const last = row(1,c,'CDM GROUND DELAY PROGRAM','21:45') + row(2,c,'CDM GROUND STOP','22:42');
      const cnx = Date.now() >= after ? row(8,c,'CDM GS CNX','23:59') : '';
      return new Response(date === day ? head + last + cnx : empty(date));
    });
    vi.stubGlobal('fetch', onFetch);
    try {
      const first = await canadianFeed();
      expect(tmiContext(first,'CYUL',Date.now(),null,false).notices.map(n => n.phase)).toEqual(['active', 'active']);
      vi.advanceTimersByTime(40_000);
      const feed = await canadianFeed();
      expect(feed.health).toBe('ok');
      expect(tmiContext(feed,'CYUL',after,null,false).notices.map(n=>[n.kind,n.phase])).toEqual([['GS','cancelled'],['GDP','active']]);
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
  it('places undated early hours on the next day of an overnight NOC outlook', () => {
    const entry = readReport(report.replace('2330-0100Z','0030-0145Z'), noc).entries.find(e=>e.location==='CYUL');
    expect(entry).toMatchObject({start:'2027-01-01T00:30:00.000Z',until:'2027-01-01T01:45:00.000Z'});
  });
  it('loads both UTC days and retrieves only selected details once with an independent current-day cancellation', async () => {
    vi.resetModules();
    const { canadianFeed } = await import('../server/canadianTmi');
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const onFetch = vi.fn(async (url: string) => {
      const s = new URL(url).searchParams;
      const body = s.get('date') === day ? index + row(5,c,'CDM GS CNX','23:44')
        : s.has('date') ? head.replace(day, '2026-12-30')+'No advisories found'
        : s.get('advn')==='6003' ? report : delay;
      return new Response(body);
    });
    vi.stubGlobal('fetch', onFetch);
    try {
      const feed = await canadianFeed();
      expect(feed.health).toBe('ok');
      expect(feed.gaps).toEqual([]);
      expect(feed.notices.map(n=>n.action)).toEqual(['cancelled','issued']);
      expect(feed.reports).toHaveLength(1);
      await canadianFeed();
      expect(onFetch).toHaveBeenCalledTimes(4);
      vi.advanceTimersByTime(120000);
      onFetch.mockRejectedValue(new Error('offline'));
      expect((await canadianFeed()).health).toEqual('stale');
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
});
