import { describe, expect, it } from 'vitest';
import { briefingExpression, briefingWallTime, nextBriefingRun, parseBriefingSchedule, type BriefingScheduleInput } from '../shared/briefingSchedule';

const sample: BriefingScheduleInput = {
  name: 'First NOC call', repeat: 'weekly', days: [3], time: '07:45', timezone: 'America/Toronto', language: 'en', enabled: true,
};

describe('scheduled briefing local clocks', () => {
  it('resolves the requested Wednesday at 07:45 EST and then the following week', () => {
    const at = Date.parse('2026-12-23T12:45:00Z');
    expect(nextBriefingRun(sample, Date.parse('2026-12-20T13:00Z'))).toBe(at);
    expect(nextBriefingRun(sample, at)).toBe(Date.parse('2026-12-30T12:45:00Z'));
    expect(briefingExpression(sample)).toEqual({ type: 'cron', cron: '45 7 * * 3' });
  });
  it('keeps the Eastern wall clock through spring and fall daylight changes', () => {
    const daily = { ...sample, repeat: 'daily' as const };
    expect(nextBriefingRun(daily, Date.parse('2027-03-13T13:00Z'))).toBe(Date.parse('2027-03-14T11:45Z'));
    expect(nextBriefingRun(daily, Date.parse('2027-11-06T12:00Z'))).toBe(Date.parse('2027-11-07T12:45Z'));
    expect(nextBriefingRun({ ...daily, timezone: 'UTC' }, Date.parse('2027-03-13T08:00Z'))).toBe(Date.parse('2027-03-14T07:45Z'));
  });
  it('skips nonexistent spring minutes and uses the first repeated autumn minute once', () => {
    expect(briefingWallTime('2027-03-14', '02:30', 'America/Toronto')).toBeNull();
    expect(nextBriefingRun({ ...sample, repeat: 'daily', time: '02:30' }, Date.parse('2027-03-13T08:00Z'))).toBe(Date.parse('2027-03-15T06:30Z'));
    expect(briefingWallTime('2027-11-07', '01:30', 'America/Toronto')).toBe(Date.parse('2027-11-07T05:30Z'));
    expect(nextBriefingRun({ ...sample, repeat: 'daily', time: '01:30' }, Date.parse('2027-11-07T05:30Z'))).toBe(Date.parse('2027-11-08T06:30Z'));
    expect(nextBriefingRun({ ...sample, days: [0], time: '02:30' }, Date.parse('2027-03-13T08:00Z'))).toBe(Date.parse('2027-03-21T06:30Z'));
  });
  it('expires one-time schedules and never rolls them to another date', () => {
    const once = { ...sample, repeat: 'once' as const, date: '2026-12-23' };
    expect(nextBriefingRun(once, Date.parse('2026-12-23T12:44Z'))).toBe(Date.parse('2026-12-23T12:45Z'));
    expect(nextBriefingRun(once, Date.parse('2026-12-23T12:45Z'))).toBeNull();
    expect(nextBriefingRun({ ...once, enabled: false }, Date.parse('2026-12-20T12:45Z'))).toBeNull();
    expect(briefingExpression(once)).toEqual({ type: 'single', at: '2026-12-23T07:45' });
  });
  it('rejects invalid dates, unsupported zones and injected schedule fields', () => {
    expect(() => parseBriefingSchedule({ ...sample, repeat: 'once', date: '2026-02-31' })).toThrow('valid date');
    expect(() => parseBriefingSchedule({ ...sample, time: '24:01' })).toThrow('valid preparation');
    expect(() => parseBriefingSchedule({ ...sample, timezone: 'America/Vancouver' })).toThrow('Eastern');
    expect(() => parseBriefingSchedule({ ...sample, days: [7] })).toThrow('weekday');
    expect(() => parseBriefingSchedule({ ...sample, planningDay: 'next-week' })).toThrow('briefing day');
    expect(parseBriefingSchedule({ ...sample, planningDay: 'tomorrow' }).planningDay).toBe('tomorrow');
    expect(parseBriefingSchedule({ ...sample, days: [3, 1, 3], name: '  Call  ', platformName: 'other-job', nextRunAt: 1 })).toEqual({ ...sample, days: [1, 3], name: 'Call' });
  });
});
