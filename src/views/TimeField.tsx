// A time typed by hand (HHMM, in UTC or the airport's local time, as the page shows) with its day, for the GDP
// model's program and the GDP evaluation's program and period. The end is exclusive: "1459" is read as 1500.
// An end field shows the last minute included ("until"): an end at 0000 shows 2359 of the day before, so the day
// and time on screen are the ones the user typed, and typing them again changes nothing (1.51: it used to show the
// next day, and each new "2359" moved the end one more day). An end typed without a day is the first time after
// the start, unless the day shown gives one within `rollover` hours (24 by default).
import { useEffect, useState } from 'react';
import { zonedToUtc } from '../../shared/notamTimeline';
import { addDays, parseClock, startOfDay, zonedParts, type TimeMode } from '../../shared/tz';
import { useT } from '../i18n';
import { useFmt } from '../ui';

const pad = (n: number) => String(n).padStart(2, '0');

function parts(ms: number, mode: TimeMode, tz: string) {
  if (mode === 'utc') { const d = new Date(ms); return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() }; }
  const p = zonedParts(ms, tz);
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute };
}
/** The last minute included in a period that ends (exclusive) at `ms`, as an end field shows it: an end on a whole
 *  hour is shown as hh59 of the hour before (0000 → 2359 the day before); any other end as it is. */
export function untilMs(ms: number, mode: TimeMode, tz: string) {
  return parts(ms, mode, tz).mi === 0 && ms % 60_000 === 0 ? ms - 60_000 : ms;
}

export function TimeField({ label, value, onChange, tz, now, min, end, id, rollover }: {
  label: string; value: number; onChange: (ms: number) => void; tz: string; now: number;
  /** values at or before this are refused (an end before its start) */
  min?: number;
  /** an end time: hh59 is read as the next minute */
  end?: boolean;
  /** an end typed earlier than `min` without a day moves to the next day when that keeps it within this many hours */
  rollover?: number;
  id?: string;
}) {
  const t = useT();
  const f = useFmt();
  const mode = f.mode;
  // an end shows its last included minute (and that minute's day)
  const shownMs = end ? untilMs(value, mode, tz) : value;
  const p = parts(shownMs, mode, tz);
  const shown = mode === 'utc' ? `${pad(p.h)}${pad(p.mi)}` : `${pad(p.h)}:${pad(p.mi)}`;
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => { setText(shown); setBad(null); }, [shown, value]);
  // days offered: two days back to tomorrow, plus the value's own day
  const today = startOfDay(now, mode, tz);
  const days = [-2, -1, 0, 1].map(n => addDays(today, n, mode, tz).getTime());
  const vDay = startOfDay(shownMs, mode, tz).getTime();
  if (!days.includes(vDay)) days.push(vDay);
  days.sort((a, b) => a - b);
  const at = (dayMs: number, h: number, mi: number) => {
    const d = parts(dayMs + 12 * 3600_000, mode, tz);
    let ms = zonedToUtc(d.y, d.mo, d.d, h, mi, mode, tz);
    if (end && mi === 59) ms += 60_000;
    return ms;
  };
  const commit = () => {
    const c = parseClock(text);
    if (!c) { setBad(t('tf.bad')); return; }
    let dayMs = vDay;
    if (c.day != null) {
      // the nearest day with that date (within about two weeks)
      const cands = Array.from({ length: 31 }, (_, i) => addDays(today, i - 15, mode, tz).getTime()).filter(x => parts(x + 12 * 3600_000, mode, tz).d === c.day);
      if (!cands.length) { setBad(t('tf.bad')); return; }
      dayMs = cands.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a));
    }
    let ms = at(dayMs, c.h, c.m);
    // an end typed without a day: the day shown when that keeps it after the start and within `rollover` hours,
    // otherwise the first such time after the start (2330 → 0059 is the next morning)
    if (end && min != null && c.day == null && (ms <= min || ms - min > (rollover ?? 24) * 3600_000)) {
      const d0 = startOfDay(min, mode, tz);
      const first = [0, 1, 2].map(n => at(addDays(d0, n, mode, tz).getTime(), c.h, c.m)).find(x => x > min);
      if (first != null) ms = first;
    }
    if (min != null && ms <= min) { setBad(t('tf.beforeStart')); return; }
    setBad(null);
    if (ms !== value) onChange(ms); else setText(shown);
  };
  const dayLabel = (ms: number) => f.date(new Date(ms + 12 * 3600_000).toISOString(), tz, { weekday: 'short', day: 'numeric' });
  return (
    <span className="gdp-f tf" data-tf={id}>
      <span>{label}</span>
      <span className="tf-row">
        <select aria-label={t('tf.day', { x: label })} value={vDay} onChange={e => { const ms = at(Number(e.target.value), p.h, p.mi); if (min != null && ms <= min) { setBad(t('tf.beforeStart')); return; } setBad(null); onChange(ms); }}>
          {days.map(d => <option key={d} value={d}>{dayLabel(d)}</option>)}
        </select>
        <input type="text" inputMode="numeric" autoComplete="off" spellCheck={false} aria-label={t('tf.time', { x: label })} aria-invalid={bad ? true : undefined}
          className={bad ? 'bad' : ''} value={text} onChange={e => { setText(e.target.value); setBad(null); }} onBlur={commit}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } else if (e.key === 'Escape') { setText(shown); setBad(null); } }} />
        <span className="tf-z">{mode === 'utc' ? 'Z' : f.zone(new Date(value).toISOString(), tz)}</span>
      </span>
      {bad && <small className="tf-bad" role="alert">{bad}</small>}
    </span>
  );
}
