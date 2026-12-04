// AAR by hour for a GDP (model and evaluation): one field per clock hour of the program, the first and last
// possibly partial; hours that differ from the program rate are marked. Keys are the clock hours (ISO).
import { useT } from '../i18n';

export function programHours(start: number, end: number): number[] {
  const H = 3600_000;
  const out: number[] = [];
  for (let h = Math.floor(start / H) * H; h < end; h += H) out.push(h);
  return out;
}

export function AarByHour({ start, end, rate, byHour, onChange, z }: {
  start: number; end: number; rate: number; byHour: Record<string, number>;
  onChange: (byHour: Record<string, number>) => void;
  /** time label */
  z: (ms: number) => string;
}) {
  const t = useT();
  const hours = programHours(start, end);
  if (!hours.length) return null;
  const at = (h: number) => byHour[new Date(h).toISOString()] ?? rate;
  const changed = hours.filter(h => at(h) !== rate).length;
  const set = (h: number, n: number) => {
    const k = new Date(h).toISOString();
    const next = { ...byHour };
    if (n > 0 && n !== rate) next[k] = n; else delete next[k];
    onChange(next);
  };
  return (
    <div className="gde-aar" data-ge-aar>
      <div className="gde-aar-h">
        <span className="small"><b>{t('ge.aarByHour')}</b> · {t('ge.aarHint', { r: rate })}</span>
        {changed > 0 && <button className="btn btn-sm btn-quiet" onClick={() => onChange({})}>{t('ge.aarReset', { r: rate })}</button>}
      </div>
      <div className="gdp-hours">
        {hours.map(h => {
          const v = at(h);
          const label = z(Math.max(h, start));
          return (
            <label key={h} className={`gdp-f sm${v !== rate ? ' changed' : ''}`}>
              <span>{label}</span>
              <input type="number" min={1} max={120} inputMode="numeric" value={v} aria-label={t('ge.aarAt', { h: label })} onChange={e => set(h, Number(e.target.value))} />
            </label>
          );
        })}
      </div>
    </div>
  );
}
