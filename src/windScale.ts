const bands = [
  [30, 'very-strong', 'Very strong', 'Très fort', '≥30'],
  [20, 'strong', 'Strong', 'Fort', '20–29'],
  [10, 'moderate', 'Moderate', 'Modéré', '10–19'],
  [2, 'light', 'Light', 'Faible', '2–9'],
  [0, 'calm', 'Calm', 'Calme', '0–1'],
] as const;

// Display categories only. Runway limits and capacity use the original observations.
export function windBand(kt: number | null | undefined, lang: string, gust = false) {
  if (kt == null || !Number.isFinite(kt) || kt < 0) return null;
  const [, key, en, fr, range] = bands.find(([min]) => kt >= min)!;
  const french = lang === 'fr';
  const label = french ? fr : en;
  const kind = french ? (gust ? 'Rafale' : 'Vent moyen') : (gust ? 'Gust' : 'Sustained wind');
  return { label, key, color: 'var(--wind-' + key + ')',
    title: kind + ' ' + kt + ' kt · ' + label + ' (' + range + ' kt)' };
}
