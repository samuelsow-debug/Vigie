import { describe, expect, it } from 'vitest';
import { parseTaf } from '../shared/taf';
import { getAirport } from '../src/airports';
import { callWindow, planningDay } from '../src/shift/schedule';
import { prepareCall, stations } from '../src/shift/planning';
import { type Site, z } from '../src/shift/model';

const now = Date.parse('2026-12-18T11:00:00Z');
const call = Date.parse('2026-12-18T12:45:00Z');

function fixture(id: string, taf = '05005KT P6SM BKN060'): Site {
  return {
    old: [], missing: [], issues: [], excess: false,
    v: {
      icao: id, ap: getAirport(id), arr: ['06L'], dep: ['06R'], closures: [],
      atis: { broadcastTime: new Date(now).toISOString(), letter: 'B' },
      metar: { time: new Date(now).toISOString(), type: 'METAR', cat: { cat: 'VFR' }, wx: [], vis: { raw: '15SM', sm: 15 } },
      taf: parseTaf('TAF ' + id + ' 180840Z 1809/1906 ' + taf, new Date(now)),
    },
    d: { stale: false, rate: 32, rows: [] },
    tmi: { health: 'ok', notices: [], restrictions: [] },
  } as unknown as Site;
}

describe('Planning teleconferences', () => {
  it('uses Toronto clock changes for both morning calls and the next day', () => {
    expect(planningDay(now).today.map(c => z(c.at))).toEqual(['1245Z','1545Z','2000Z','2245Z']);
    expect(planningDay(Date.parse('2026-07-20T10:00Z')).today.map(c => z(c.at))).toEqual(['1145Z','1445Z','1900Z','2145Z']);
    expect(z(callWindow(Date.parse('2027-03-14T02:00Z')).next)).toBe('1145Z');
    expect(z(callWindow(Date.parse('2026-11-01T02:00Z')).next)).toBe('1245Z');
    expect(callWindow(call)).toEqual({ last: call, next: call + 3 * 3600000 });
  });
  it('orders the four eastern airports and keeps national coverage west to east independent of menu order', () => {
    const rows = ['CYYT','CYUL','CYWG','CYVR','CYHZ','CYEG','CYOW','CYYZ','CYYC'].map(id => fixture(id));
    expect(stations('east', rows)).toEqual(['CYYZ','CYUL','CYHZ','CYYT']);
    expect(stations('national', rows)).toEqual(['CYVR','CYYC','CYEG','CYWG','CYYZ','CYOW','CYUL','CYHZ','CYYT']);
    const briefs = prepareCall('east', rows, now, call, 'en');
    expect(briefs.notes).toContain('CYHZ · ARR 06L · DEP 06R · AAR 32');
    expect(briefs.notes).not.toContain('CYVR');
    expect(briefs.script).not.toContain('Halifax');
  });
  it('preserves overlapping TEMPO and PROB, skips completed windows and keeps caveats separate', () => {
    const ul = fixture('CYUL','07005KT P6SM OVC050 TEMPO 1811/1816 4SM -SN FM181900 11010KT 1 1/2SM -SN OVC012');
    const hz = fixture('CYHZ','16006KT P6SM BKN020 PROB30 1809/1812 BKN008 FM181200 18008KT P6SM SCT020');
    const yt = fixture('CYYT','16006KT P6SM BKN020 PROB30 1813/1815 BKN008');
    yt.tmi.reportGap = true;
    const brief = prepareCall('east',[hz,ul,yt],now,call,'en');
    expect(brief.script).toContain('periods of light snow');
    expect(brief.script).toContain('1½ miles');
    expect(brief.script).toContain('1900Z');
    expect(brief.script).toContain('30 percent');
    expect(brief.script).not.toContain('Halifax');
    expect(brief.checks.join(' ')).toContain('CYYZ');
    expect(brief.checks.join(' ')).toContain('NOC restrictions');
    expect(brief.script).not.toContain('NOC restrictions');
    expect(prepareCall('east',[ul],now,call,'fr').script).toContain('neige faible');
  });
  it('identifies an inferred arrival and a GDP conflict without announcing either as confirmed', () => {
    const item = fixture('CYUL');
    item.v.atis!.arrInferred = true;
    item.tmi.conflict = true;
    const brief = prepareCall('east',[item],now,call,'en');
    expect(brief.notes).toContain('ARR 06L (inferred)');
    expect(brief.script).not.toContain('06L');
    expect(brief.script).toContain('confirm the GDP status with NTMU');
  });
  it('never presents stale weather, ATIS or demand as current and prompts for missing rates', () => {
    const item = fixture('CYYZ','07005KT P6SM OVC050 TEMPO 1811/1816 4SM -SN');
    item.old = ['TAF','METAR','ATIS','AADC'];
    item.d.stale = true;
    const brief = prepareCall('east',[item],now,call,'en');
    expect(brief.notes).toContain('ARR — · DEP — · AAR — · WX —');
    expect(brief.script).not.toMatch(/snow|06L|32|Toronto/);
    expect(brief.checks[0]).toContain('AAR');
  });
});
