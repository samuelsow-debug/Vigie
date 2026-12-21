import { upcoming, closureNotices, closureSubject, type Change, HOUR } from '../overview';
import { isActiveAt, needsVerification } from '../../shared/notam';
import { currentPrograms, fresh, when, z, type Site, type L } from './model';

export function eventText(c: Change, l: L) {
  if (c.kind === 'taf') return 'TAF ' + c.group.kind + (c.group.prob ?? '') + ' · ' + c.group.cat.cat;
  if (c.kind === 'demand') return l('Demand', 'Demande') + ' ' + c.demand + ' / ' + c.capacity;
  return (
    (c.kind === 'start'
      ? l('Closure', 'Fermeture')
      : c.kind === 'estimate'
        ? l('Estimated end', 'Fin estimée')
        : l('Scheduled end', 'Fin prévue')) +
    ' · ' +
    (l(closureSubject(c.n), closureSubject(c.n, 'fr')) || c.n.id) +
    (c.verify ? l(' · after estimated end, verify', ' · après la fin estimée, à confirmer') : '')
  );
}
export function activeClosures(r: Site, now: number, l: L, withId = false) {
  if (!fresh(r, 'NOTAM')) return [];
  return closureNotices(r.v).filter(n => isActiveAt(n, now)).map(n => {
    const subject = l(closureSubject(n), closureSubject(n, 'fr'));
    const state = needsVerification(n)
      ? l('CLSD · estimated end passed, verify', 'Fermée · fin estimée dépassée, à confirmer')
      : n.schedule && !n.scheduleParsed
      ? l('Check schedule', 'Horaire à vérifier')
      : 'CLSD';
    return [subject, state, (withId || !subject) && n.id].filter(Boolean).join(' ');
  });
}
export function outlook(sites: Site[], now: number, hours: number) {
  return upcoming(sites, now, hours).filter((c) => !('n' in c) || fresh(c.row, 'NOTAM'));
}
export function programs(r: Site, l: L) {
  const names = {
    active: l('active', 'en vigueur'),
    scheduled: l('scheduled', 'prévu'),
    conditional: l('conditional', 'conditionnel'),
    reported: l('reported', 'signalé'),
  };
  return [
    ...currentPrograms(r).map(
      (n) =>
        n.kind +
        ' ' +
        names[n.phase as 'active' | 'scheduled'] +
        ' ' +
        z(n.start) +
        '–' +
        when(n.until) +
        (n.reason ? ' · ' + n.reason : ''),
    ),
    ...r.tmi.restrictions.map((n) => n.kind + ' ' + names[n.phase] + ' · ' + n.text),
  ];
}
export function gaps(r: Site, l: L) {
  return [
    ...new Set([
      ...r.missing,
      ...r.old,
      ...(r.tmi.health !== 'ok' || r.tmi.conflict ? ['TMI'] : []),
      ...(r.tmi.reportGap ? [l('NOC restrictions', 'restrictions NOC')] : []),
    ]),
  ].join(', ');
}
export function situation(r: Site, l: L) {
  const { v, d } = r;
  const rwy = fresh(r, 'ATIS')
    ? 'ARR ' + (v.arr.join('/') || '—') + (v.atis?.arrInferred ? l(' (inferred)', ' (déduite)') : '') + ' · DEP ' + (v.dep.join('/') || '—')
    : 'ARR — · DEP —';
  const metar = fresh(r, 'METAR') ? v.metar : null;
  const wx = metar ? [metar.cat.cat, metar.wx.join(' '), metar.vis?.raw].filter(Boolean).join(' ') : 'WX —';
  return (
    rwy +
    ' · AAR ' +
    ((!fresh(r, 'AADC') || d.stale) && !d.manual ? '—' : (d.rate ?? '—')) +
    (d.manual ? l(' (manual)', ' (manuel)') : '') +
    ' · ' +
    wx
  );
}
