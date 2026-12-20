import { useState } from 'react';
import { summary } from '../components/WorkTools';
import { useT } from '../i18n';
import { HUBS, usePersist } from '../store';
import { useShift } from './Provider';
import { isFirNote, when, z, type L, type Note } from './model';
import { planningDay } from './schedule';
import { activeClosures, eventText, gaps, outlook, programs, situation } from './facts';
import { CallBrief } from './CallBrief';
import { ImpactPins } from './ImpactBrief';
import { Webinar } from '../webinar/Webinar';
export { activeClosures, eventText, gaps, outlook, programs, situation } from './facts';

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
function GeneralBrief() {
  const { l, sites, now, b, demo } = useShift(),
    t = useT();
  const journal = usePersist((s) => s.journal);
  const [format, mode] = useState('oral'),
    [cut, select] = useState('auto'),
    [draft, edit] = useState<string | null>(null),
    [copied, copy] = useState('');
  const { history } = planningDay(now);
  const previous = history.at(-1)!.at;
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
    const notes = b.notes.filter(isFirNote)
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
            {history.map(({ at }) => <option key={at} value={at}>{when(at)}</option>)}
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

export function Brief() {
  const { l, now, callScope, selectCall } = useShift();
  const { date, today } = planningDay(now);
  // Keep the chosen brief stable while a call is in progress.
  const [initial] = useState<NonNullable<typeof callScope>>(() => now < today[0].at + 30 * 60000 ? 'east' :
    now < today[1].at + 30 * 60000 ? 'national' : 'general');
  const scope = callScope ?? initial;
  const options = [
    ['east', l('Eastern', 'Est'), today[0]],
    ['national', l('National', 'National'), today[1]],
    ['webinar', l('Webinar email', 'Courriel du webinaire'), null],
    ['general', l('General / handover', 'Général / relève'), null],
  ] as const;
  return <>
    <div className="sd-row call-scopes" role="group" aria-label={l('Planning call', 'Téléconférence')}>
      {options.map(([id, label, call]) => <button className="btn" key={id} aria-pressed={scope === id}
        onClick={() => selectCall(id)}>{label}{call && ' · ' + call.et + ' ET / ' + z(call.at)}</button>)}
    </div>
    {scope !== 'webinar' && <ImpactPins scope={scope}/>}
    {scope === 'webinar' && <Webinar />}
    {(scope === 'east' || scope === 'national') && <CallBrief scope={scope} date={date} call={today[scope === 'east' ? 0 : 1]} />}
    <div hidden={scope !== 'general'}><GeneralBrief /></div>
  </>;
}
