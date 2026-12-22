import type { Notam } from '../shared/types';

// Use the original validity, so the last day of a standing restriction doesn't trigger a new warning.
export function restrictionTag(n: Notam) {
  const standing = n.perm || (n.end != null && Date.parse(n.end) - Date.parse(n.start) >= 7 * 86400_000);
  const text = n.text.replace(/\s+/g, ' ').trim();
  // Only shorten the exact rule. Keep qualifiers and exceptions from other notices intact.
  const span = /^AD NOT AVBL TO ACFT WITH WINGSPAN GREATER THAN (\d+(?:\.\d+)?)\s*(FT|M)\.?$/i.exec(text);
  const size = span && span[1] + ' ' + (span[2].toUpperCase() === 'FT' ? 'ft' : 'm');
  return {
    code: 'ADRESTR' as const,
    level: standing ? 'info' as const : 'warn' as const,
    notamId: n.id,
    detail: size ? 'Wingspan limit · ' + size : text,
    detailFr: size ? 'Envergure maximale · ' + size.replace('.', ',').replace('ft', 'pi') : n.textFr?.replace(/\s+/g, ' ').trim() || text,
  };
}
