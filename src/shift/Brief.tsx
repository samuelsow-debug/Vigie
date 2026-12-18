import { useState } from 'react';
import { summary } from '../components/WorkTools';
import { useT } from '../i18n';
import { HUBS, usePersist } from '../store';
import { upcoming, closureNotices, closureSubject, type Change, HOUR } from '../overview';
import { isActiveAt } from '../../shared/notam';
import { useShift } from './Provider';
import { callWindow, calls, currentPrograms, fresh, when, z, type Site, type L, type Note } from './model';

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
    (l(closureSubject(c.n), closureSubject(c.n, 'fr')) || c.n.id)
  );
}
export function activeClosures(r: Site, now: number, l: L, withId = false) {
  if (!fresh(r, 'NOTAM')) return [];
  return closureNotices(r.v).filter(n => isActiveAt(n, now)).map(n => {
    const subject = l(closureSubject(n), closureSubject(n, 'fr'));
    const state = n.schedule && !n.scheduleParsed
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
    ? 'ARR ' + (v.arr.join('/') || '—') + ' · DEP ' + (v.dep.join('/') || '—')
    : 'ARR — · DEP —';
  const metar = fresh(r, 'METAR') ? v.metar : null;
  const wx = metar ? [metar.cat.cat, metar.wx.join(' '), metar.vis?.raw].filter(Boolean).join(' ') : 'WX —';
  return (
    rwy +
    ' · AAR ' +
    (d.stale && !d.manual ? '—' : (d.rate ?? '—')) +
    (d.manual ? l(' (manual)', ' (manuel)') : '') +
    ' · ' +
    wx
  );
}
export function follow(n: Note, l: L) {
  return [
    n.fir,
    n.site,
    n.text,
    n.reason,
    n.partners,
    n.owner,
    n.next,
    n.done ? l('Closed', 'Terminé') : n.due ? when(n.due) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
export function Brief() {
  const { l, sites, now, b, demo } = useShift(),
    t = useT();
  const journal = usePersist((s) => s.journal);
  const [format, mode] = useState('oral'),
    [cut, select] = useState('auto'),
    [draft, edit] = useState<string | null>(null),
    [copied, copy] = useState('');
  const previous = callWindow(now).last,
    day = Math.floor(now / (24 * HOUR)) * 24 * HOUR;
  const since = cut === 'auto' ? previous : Number(cut);
  function generate() {
    const changes = journal.entries.filter((e) => Date.parse(e.at) >= since && Date.parse(e.at) <= now);
    const lines = [
      (demo ? 'DÉMO / DEMO · ' : '') +
        {
          oral: l('Operations brief', 'Point de situation'),
          email: l('National update', 'Situation nationale'),
          handover: l('Shift handover', 'Relève'),
        }[format] +
        ' · ' +
        when(now),
    ];
    const add = (id: string) => {
      const r = sites.find((r) => r.v.icao === id);
      if (!r) {
        lines.push('• ' + id + ' · ARR — · DEP — · AAR — · ' + l('Not monitored', 'Hors suivi'));
        return;
      }
      const { d } = r,
        missing = gaps(r, l);
      const impacts = [
        ...programs(r, l),
        ...activeClosures(r, now, l, true),
        ...(r.excess ? ['AADC ' + d.current!.total + ' / ' + d.current!.cap] : []),
        ...r.issues
          .filter((a) => !['CLSD', 'IFR', 'LIFR'].includes(a.code))
          .map((a) => [t(`att.${a.code}`), a.detail].filter(Boolean).join(' ')),
      ];
      const upcoming = outlook([r], now, 3).map((c) => z(c.at) + ' ' + eventText(c, l));
      if (
        !HUBS.includes(id) &&
        !impacts.length &&
        !upcoming.length &&
        !r.critical &&
        !r.issues.some((a) => a.code === 'LIFR' || a.code === 'IFR')
      )
        return;
      const detail = [
        ...impacts,
        ...upcoming.slice(0, format === 'oral' ? 1 : upcoming.length),
        ...(missing ? [l('Check ', 'À vérifier ') + missing] : []),
      ];
      lines.push(
        '• ' +
          id +
          ' · ' +
          situation(r, l) +
          (detail.length
            ? (format === 'oral' ? ' · ' : '\n   – ') + detail.join(format === 'oral' ? ' · ' : '\n   – ')
            : ''),
      );
    };
    HUBS.forEach(add);
    sites.filter((r) => !HUBS.includes(r.v.icao)).forEach((r) => add(r.v.icao));
    const scope = changes.filter((e) => HUBS.includes(e.icao) || lines.some((s) => s.startsWith('• ' + e.icao + ' ')));
    lines.push(
      '',
      l('Changes since ', 'Changements depuis ') +
        when(since) +
        (journal.start > since || !journal.start ? l(' (partial local history)', ' (historique local partiel)') : ''),
    );
    if (!scope.length) lines.push(l('No changes recorded.', 'Aucun changement enregistré.'));
    scope
      .slice(format === 'oral' ? -4 : 0)
      .forEach((e) => lines.push('• ' + z(e.at) + ' ' + e.icao + ' · ' + summary(e, t)));
    const notes = b.notes
      .filter((n) => !n.done || (format === 'handover' && n.updated >= since))
      .sort((a, b) => Number(a.done) - Number(b.done) || (a.due || Infinity) - (b.due || Infinity));
    if (notes.length)
      lines.push(
        '',
        l('Coordination and follow-up', 'Coordination et suivis'),
        ...notes.map((n) => '• ' + follow(n, l)),
      );
    return lines.join('\n');
  }
  const value = draft ?? generate();
  return (
    <section className="sd-box">
      <div className="sd-row">
        <h2>{l('National briefing', 'Briefing national')}</h2>
        <select
          aria-label="Format"
          value={format}
          onChange={(e) => {
            mode(e.target.value);
            copy('');
            edit(null);
          }}
          disabled={draft !== null}
        >
          <option value="oral">{l('Call', 'Appel')}</option>
          <option value="email">{l('Email', 'Courriel')}</option>
          <option value="handover">{l('Handover', 'Relève')}</option>
        </select>
        <label>
          {l('Since', 'Depuis')}{' '}
          <select
            value={cut}
            disabled={draft !== null}
            onChange={(e) => {
              select(e.target.value);
              copy('');
            }}
          >
            <option value="auto">Auto · {z(previous)}</option>
            {calls.map((c) => {
              const at = day + Number(c.slice(0, 2)) * HOUR + Number(c.slice(2)) * 60000;
              const ms = at > now ? at - 24 * HOUR : at;
              return (
                <option key={c} value={ms}>
                  {when(ms)}
                </option>
              );
            })}
          </select>
        </label>
        <button
          className="btn sd-primary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              copy(l('Copied', 'Copié'));
            } catch {
              copy(l('Select and copy the text below', 'Sélectionne et copie le texte ci-dessous'));
            }
          }}
        >
          {l('Copy', 'Copier')}
        </button>
      </div>
      <p role="status">
        {copied}{' '}
        {draft !== null
          ? l('Editing a frozen draft.', 'Brouillon figé en cours de modification.')
          : l(
              'Updates with the feeds until edited. Review before use.',
              'Actualisé jusqu’à la première modification. À vérifier avant utilisation.',
            )}
      </p>
      <textarea
        className="sd-brief"
        aria-label={l('Briefing text', 'Texte du briefing')}
        value={value}
        onChange={(e) => {
          copy('');
          edit(e.target.value);
        }}
      />
      {draft !== null && (
        <button
          className="btn"
          onClick={() => {
            edit(null);
            copy('');
          }}
        >
          {l('Discard edits and regenerate', 'Abandonner les modifications et régénérer')}
        </button>
      )}
    </section>
  );
}
