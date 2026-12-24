import type { Wind } from '../../shared/types';
import { windBand } from '../windScale';
import './windReading.css';

type Reading = Pick<Wind, 'speed' | 'gust' | 'missing'>;

// Retain the original direction, reference, units and variable sector.
export function WindReading({ wind, text, lang, label }: {
  wind?: Reading | null; text: string; lang: string; label?: boolean;
}) {
  const mean = windBand(wind?.speed, lang);
  if (!mean || wind?.missing) return <>—</>;
  const gust = wind?.gust ? windBand(wind.gust, lang, true) : null;
  const [start, peak, rest] = text.split(/(G\d+(?:\.\d+)?)/);
  return <span className="wind-reading" style={{ color: mean.color }} title={mean.title}>
    {start}{gust && peak && <span className="wind-reading" style={{ color: gust.color }} title={gust.title}>{peak}</span>}{rest}
    {label && start.trim() !== mean.label && <span className="wind-class"> · {mean.label}</span>}
  </span>;
}

export function WindTrack({ wind, lang, x, y, width }: {
  wind: Wind | null; lang: string; x: number; y: number; width: number;
}) {
  if (!wind || wind.missing || width <= 0) return null;
  const mean = windBand(wind.speed, lang);
  const peak = wind.gust ? windBand(wind.gust, lang, true) : null;
  return <g className="wind-track" onPointerDown={e => e.stopPropagation()}>
    {mean && <rect x={x} y={y} width={width} height={7} rx={1} style={{ fill: mean.color }}><title>{mean.title}</title></rect>}
    {peak && <rect x={x} y={y + 9} width={width} height={6} rx={1} style={{ fill: peak.color }}><title>{peak.title}</title></rect>}
  </g>;
}
