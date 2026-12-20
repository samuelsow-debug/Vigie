import { dayKey, tzOffsetMin } from '../../shared/tz';
import { HOUR } from '../overview';

// Planning conferences use the Toronto wall clock. The offset at noon on the
// target date also covers both clock-change Sundays (all calls are after 07:00).
const zone = 'America/Toronto';
const day = 24 * HOUR;
const clocks = ['0745', '1045', '1500', '1745', '1945'] as const;
export type Morning = 'east' | 'national';

export function planningDay(now: number) {
  const date = dayKey(now, 'local', zone);
  const calendar = Date.parse(date + 'T00:00:00Z');
  const times = (offset: number) => {
    const base = calendar + offset * day;
    const origin = base - tzOffsetMin(base + 12 * HOUR, zone) * 60000;
    return clocks.map(et => ({ et, at: origin + Number(et.slice(0, 2)) * HOUR + Number(et.slice(2)) * 60000,
      planningDay: et === '1945' ? 'tomorrow' as const : 'today' as const }));
  };
  const today = times(0);
  const history = [...times(-1), ...today].filter(c => c.at <= now).slice(-clocks.length);
  const nextCall = today.find(c => c.at > now) ?? times(1)[0];
  return { date, today, history, nextCall };
}

export function callWindow(now: number) {
  const { history, nextCall } = planningDay(now);
  return { last: history.at(-1)!.at, next: nextCall.at };
}
