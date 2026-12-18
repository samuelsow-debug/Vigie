import { useState } from 'react';
import { HUBS } from '../store';
import { HOUR } from '../overview';
import { useShift } from './Provider';
import { ArchiveReview } from './ArchiveReview';
import { codes, enabled, outstanding, when, type Rules, type Signal, isoInput } from './model';

export function Alerts() {
  const { l, b, set, labels, log, demo } = useShift();
  const [history, show] = useState(false),
    [error, fail] = useState(false);
  const signals = history ? b.signals : outstanding(b);
  const patch = (p: Partial<Rules>) => set((v) => ({ ...v, rules: { ...v.rules, ...p } }));
  const ack = (s: Signal) =>
    set((v) => ({ ...v, signals: v.signals.map((a) => (a.id === s.id ? { ...a, ack: !a.ack } : a)) }));
  return (
    <div className="sd-columns">
      <section className="sd-box">
        <div className="sd-row">
          <h2>
            {l('To review', 'À examiner')} · {outstanding(b).length}
          </h2>
          <label>
            <input type="checkbox" checked={history} onChange={(e) => show(e.target.checked)} />{' '}
            {l('History', 'Historique')} · 24 h
          </label>
        </div>
        <p>
          {l(
            'Times indicate detection. Check the current feed before acting.',
            'Heures de détection. Vérifie les données actuelles avant toute action.',
          )}
        </p>
        {!signals.length && <p>{l('No alerts in this list.', 'Aucune alerte dans cette liste.')}</p>}
        {signals.map((s) => (
          <article className="sd-item" key={s.id}>
            <div className="sd-row">
              <strong>
                {s.site} · {labels[s.code]}
              </strong>
              <small>{when(s.at)}</small>
            </div>
            <p>{s.detail}</p>
            <div className="sd-row">
              <button className="btn btn-sm" onClick={() => ack(s)}>
                {s.ack ? l('Reopen', 'Rouvrir') : l('Acknowledge', 'Acquitter')}
              </button>
              <button className="btn btn-sm" onClick={() => log(s.site, labels[s.code] + ' · ' + s.detail)}>
                {l('Follow up', 'Créer un suivi')}
              </button>
              {!enabled(b, s) && <small>{l('Disabled', 'Désactivé')}</small>}
            </div>
          </article>
        ))}
      </section>
      <section className="sd-box">
        <h2>{l('Watch rules', 'Règles de veille')}</h2>
        <p>
          {l(
            'While Vigie is open, as readings arrive. Acknowledging a reminder leaves the action open.',
            'Tant que Vigie est ouvert, au fil des actualisations. Un rappel acquitté laisse le suivi ouvert.',
          )}
        </p>
        {codes.map((c) => (
          <div key={c} className="sd-row sd-item">
            <label>
              <input
                type="checkbox"
                checked={!b.rules.off.includes(c)}
                onChange={(e) =>
                  patch({ off: e.target.checked ? b.rules.off.filter((k) => k !== c) : [...b.rules.off, c] })
                }
              />{' '}
              {labels[c]}
            </label>
            {c === 'rate' && (
              <label>
                ≥{' '}
                <select value={b.rules.drop} onChange={(e) => patch({ drop: +e.target.value })}>
                  {[5, 10, 15, 20, 25, 30, 40, 50].map((x) => (
                    <option value={x} key={x}>
                      {x}%
                    </option>
                  ))}
                </select>
              </label>
            )}
            {c === 'visibility' && (
              <label>
                ≤{' '}
                <select value={b.rules.vis} onChange={(e) => patch({ vis: +e.target.value })}>
                  {[0.25, 0.5, 1, 2, 3, 5].map((x) => (
                    <option value={x} key={x}>
                      {x} SM
                    </option>
                  ))}
                </select>
              </label>
            )}
            {c === 'over' && (
              <label>
                +{' '}
                <select value={b.rules.minutes} onChange={(e) => patch({ minutes: +e.target.value })}>
                  {[30, 60, 90, 120, 180, 360].map((x) => (
                    <option value={x} key={x}>
                      {x} min
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        ))}
        {!demo && (
          <div className="sd-item">
            <button
              className="btn"
              onClick={async () => {
                fail(false);
                if (b.rules.desktop) {
                  patch({ desktop: false });
                  return;
                }
                try {
                  if ('Notification' in window && (await Notification.requestPermission()) === 'granted') {
                    patch({ desktop: true });
                    return;
                  }
                } catch {}
                fail(true);
              }}
            >
              {b.rules.desktop
                ? l('Turn off browser notifications', 'Désactiver les notifications du navigateur')
                : l('Enable browser notifications', 'Activer les notifications du navigateur')}
            </button>
            {error && (
              <p>
                {l(
                  'Browser notifications unavailable. Alerts stay here.',
                  'Notifications du navigateur indisponibles. Les alertes restent ici.',
                )}
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

export function Post() {
  const { l, now, b, set, hub } = useShift();
  const [site, select] = useState(hub);
  const cutoff = Math.floor(now / HOUR) * HOUR;
  const [hour, choose] = useState(cutoff - HOUR);
  const id = site + '-' + hour;
  const entry = b.reviews[id] ?? { planned: '', actual: '', recovery: '', lesson: '', measure: '' };
  const rows = b.bins.filter((x) => x.site === site && x.hour < cutoff).sort((a, b) => b.hour - a.hour);
  const delta = (a: number | undefined, b: number | null) =>
    a == null || b == null ? '—' : (a > b ? '+' : '') + Math.round((a - b) * 10) / 10;
  const change = (field: keyof typeof entry, text: string) =>
    set((p) => ({ ...p, reviews: { ...p.reviews, [id]: { ...entry, [field]: text } } }));
  const reviewed = Object.keys(b.reviews)
    .filter((k) => k.startsWith(site + '-') && Object.values(b.reviews[k]).some(Boolean))
    .sort()
    .reverse();
  return (
    <div className="sd-stack">
      <ArchiveReview site={site} onSiteChange={select}/>
      <section className="sd-box">
        <div className="sd-row">
          <h2>{l('Forecast and arrivals', 'Prévisions et arrivées')}</h2>
          <select aria-label="ICAO" value={site} onChange={(e) => select(e.target.value)}>
            {HUBS.map((h) => (
              <option key={h}>{h}</option>
            ))}
          </select>
        </div>
        <p>
          {l(
            'First complete hourly forecast captured within 60 min of the hour while Vigie is open. AADC arrivals require four completed bins and may be revised. The gap is not a delay measurement.',
            'Première prévision horaire complète captée dans les 60 min précédentes lorsque Vigie est ouvert. Les arrivées AADC exigent quatre tranches complètes et peuvent être révisées. L’écart ne mesure pas le retard.',
          )}
        </p>
        {!rows.length ? (
          <p>
            {l(
              'Waiting for the first recorded hour to finish.',
              'En attente de la fin de la première heure enregistrée.',
            )}
          </p>
        ) : (
          <div className="sd-table sd-history">
            <table>
              <thead>
                <tr>
                  {[
                    'UTC',
                    l('Captured', 'Relevé'),
                    l('Demand', 'Demande'),
                    l('Capacity', 'Capacité'),
                    l('Arrived', 'Arrivées'),
                    'Δ ' + l('Demand', 'Demande'),
                    'Δ ' + l('Capacity', 'Capacité'),
                  ].map((x) => (
                    <th key={x}>{x}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.hour}>
                    <td>
                      <button className="btn btn-sm" aria-pressed={x.hour === hour} onClick={() => choose(x.hour)}>
                        {when(x.hour)}
                      </button>
                    </td>
                    <td>{when(x.at)}</td>
                    <td>{x.total}</td>
                    <td>
                      {x.cap ?? '—'}
                      {x.manual ? ' *' : ''}
                    </td>
                    <td>{x.arrived ?? '—'}</td>
                    <td>{delta(x.arrived, x.total)}</td>
                    <td>{delta(x.arrived, x.cap)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <small>{l('7 days on this device · * manual rate', '7 jours sur cet appareil · * taux manuel')}</small>
      </section>
      <section className="sd-box">
        <div className="sd-row">
          <h2>
            {site} · {l('Post-ops review', 'Retour d’expérience')}
          </h2>
          <label>
            UTC{' '}
            <input
              type="datetime-local"
              value={isoInput(hour)}
              max={isoInput(cutoff - HOUR)}
              step={3600}
              onChange={(e) => {
                const ms = Date.parse(e.target.value + 'Z');
                if (ms < cutoff) choose(Math.floor(ms / HOUR) * HOUR);
              }}
            />
          </label>
          {!!reviewed.length && (
            <select
              aria-label={l('Previous entries', 'Bilans précédents')}
              value=""
              onChange={(e) => {
                if (e.target.value) choose(+e.target.value);
              }}
            >
              <option value="">{l('Saved entries', 'Bilans enregistrés')}</option>
              {reviewed.map((key) => (
                <option key={key} value={key.slice(5)}>
                  {when(+key.slice(5))}
                </option>
              ))}
            </select>
          )}
        </div>
        <p>
          {l('Manual entries · saved on this device', 'Saisie manuelle · enregistrement automatique sur cet appareil')}
        </p>
        <div className="sd-fields">
          <label>
            TMI
            <input value={entry.measure} maxLength={80} onChange={(e) => change('measure', e.target.value)} />
          </label>
          <label>
            {l('Recovery time', 'Heure de résorption')} UTC
            <input type="datetime-local" value={entry.recovery} onChange={(e) => change('recovery', e.target.value)} />
          </label>
          {(['planned', 'actual'] as const).map((k) => (
            <label key={k}>
              {k === 'planned'
                ? l('Predicted average delay', 'Retard moyen prévu')
                : l('Observed average delay', 'Retard moyen observé')}{' '}
              (min)
              <input
                type="number"
                min={0}
                value={entry[k]}
                onChange={(e) => {
                  if (+e.target.value >= 0) change(k, e.target.value);
                }}
              />
            </label>
          ))}
          {entry.actual && entry.planned && (
            <strong className="sd-wide">Δ {delta(+entry.actual, +entry.planned)} min</strong>
          )}
          <label className="sd-wide">
            {l('Effect of the measure and lessons', 'Effet de la mesure et leçons à retenir')}
            <textarea
              rows={3}
              maxLength={1500}
              value={entry.lesson}
              onChange={(e) => change('lesson', e.target.value)}
            />
          </label>
        </div>
      </section>
    </div>
  );
}
