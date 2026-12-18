import { useState } from 'react';
import { HUBS } from '../store';
import { HOUR } from '../overview';
import { useShift, type Desk } from './Provider';
import { when, z, simulate } from './model';

const num = (s: string) => (s.trim() !== '' && Number.isFinite(+s) && +s >= 0 && +s <= 500 ? +s : null);
const round = (n: number) => Math.round(n * 10) / 10;
const rates = (ctx: Desk, id: string, first: number) => {
  const d = ctx.sites.find((r) => r.v.icao === id)?.d;
  const rows = Array.from({ length: 6 }, (_, i) => {
    const hour = first + i * HOUR;
    const p = d && !d.stale ? d.rows.find((p) => Date.parse(p.start) === hour) : null;
    return { hour, demand: String(p?.total ?? ''), cap: String(p?.cap ?? '') };
  });
  return { id, rows, aar: '', gdp: rows[0].cap, mit: rows[0].cap, manual: !!d?.manual };
};
export function Scenario() {
  const ctx = useShift(),
    { now, l, hub, log } = ctx;
  const create = (ids: string[]) => {
    const first = (Math.floor(now / HOUR) + 1) * HOUR;
    return { stamp: now, first, plans: ids.map((id) => rates(ctx, id, first)) };
  };
  const [{ stamp, first, plans }, set] = useState(() => create([hub]));
  const [duration, span] = useState(2),
    [horizon, range] = useState(6),
    [cause, reason] = useState('AAR');
  const causes = { AAR: 'AAR', closure: l('Extended closure', 'Fermeture prolongée'), wx: l('Weather', 'Météo') };
  const models = [l('No measure', 'Sans mesure'), 'GDP', 'MIT'];
  const run = plans.map((p) => {
    const slots = p.rows
      .slice(0, horizon)
      .map((r, i) => ({ hour: r.hour, demand: num(r.demand), cap: num(i < duration && p.aar !== '' ? p.aar : r.cap) }));
    const valid = slots.every((r) => r.demand != null && r.cap != null) && num(p.gdp) != null && num(p.mit) != null;
    return {
      id: p.id,
      result: valid
        ? [null, num(p.gdp), num(p.mit)].map((limit) =>
            simulate(
              slots.map((r) => ({ hour: r.hour, demand: r.demand!, cap: r.cap! })),
              limit,
              duration,
            ),
          )
        : null,
    };
  });
  const complete = run.every((r) => r.result);
  return (
    <div className="sd-stack">
      <section className="sd-box">
        <div className="sd-row">
          <h2>{l('What if…', 'Et si…')}</h2>
          <button className="btn" onClick={() => set(create(plans.map((p) => p.id)))}>
            {l('Reset from AADC', 'Réinitialiser depuis AADC')}
          </button>
        </div>
        <p>
          {l('Frozen inputs', 'Valeurs figées')} · {when(stamp)} · {l('Starts', 'Début')} {when(first)} ·{' '}
          {l('Test only. Live rates are unchanged.', 'Simulation uniquement. Les taux en service restent inchangés.')}
        </p>
        <div className="sd-row">
          {HUBS.map((id) => (
            <button
              className="btn"
              key={id}
              aria-pressed={plans.some((p) => p.id === id)}
              disabled={plans.length === 1 && plans[0].id === id}
              onClick={() =>
                set({
                  first,
                  stamp,
                  plans: plans.some((p) => p.id === id)
                    ? plans.filter((p) => p.id !== id)
                    : [...plans, rates(ctx, id, first)],
                })
              }
            >
              {id}
            </button>
          ))}
        </div>
        <div className="sd-row sd-spaced">
          <select aria-label="Scénario / scenario" value={cause} onChange={(e) => reason(e.target.value)}>
            {Object.entries(causes).map(([k, x]) => (
              <option key={k} value={k}>
                {x}
              </option>
            ))}
          </select>
          <label>
            {l('Duration', 'Durée')}{' '}
            <select value={duration} onChange={(e) => span(+e.target.value)}>
              {Array.from({ length: horizon }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1} h
                </option>
              ))}
            </select>
          </label>
          <label>
            Horizon{' '}
            <select
              value={horizon}
              onChange={(e) => {
                range(+e.target.value);
                span(Math.min(duration, +e.target.value));
              }}
            >
              {[2, 3, 4, 5, 6].map((n) => (
                <option value={n} key={n}>
                  {n} h
                </option>
              ))}
            </select>
          </label>
        </div>
        <p>
          {l(
            'Enter the resulting AAR for the initial period. Leave it blank to keep the hourly profile. Set the GDP and MIT release limits in flights/h.',
            'Indique l’AAR résultant pendant la durée choisie. Un champ vide conserve le profil horaire. Saisis les débits GDP et MIT en vols/h.',
          )}
        </p>
        <details>
          <summary>{l('How the comparison works', 'Méthode de comparaison')}</summary>
          <p>
            {l(
              'Uniform hourly flows with no initial queue. GDP holds excess upstream on the ground. MIT holds it upstream en route. The residual demand queues at arrival capacity. After the limit ends, the upstream queue joins arrivals. Delay is the area under the queues within this horizon.',
              'Flux uniformes par heure, sans file initiale. Le GDP retient l’excédent au sol, le MIT en route. Le reste attend selon la capacité d’arrivée. À la fin de la mesure, la file amont rejoint les arrivées. Le cumul représente l’aire sous les files sur cet horizon.',
            )}
          </p>
          <p>
            {l(
              'All flows assumed eligible. No slot assignment, spacing conversion, exemptions or propagation between hubs. Equal release rates move the same wait to different locations.',
              'Tous les flux sont supposés admissibles. Aucun calcul de créneaux, de conversion des espacements, d’exemptions ou de propagation entre les hubs. À débit égal, seule la répartition de l’attente change.',
            )}
          </p>
        </details>
      </section>
      {plans.map((p, index) => {
        const change = (patch: Partial<typeof p>) =>
          set({ stamp, first, plans: plans.map((q) => (q === p ? { ...q, ...patch } : q)) });
        const input = (name: string, value: string, on: (s: string) => void, placeholder = '—') => (
          <input
            aria-label={p.id + ' ' + name}
            type="number"
            min={0}
            max={500}
            step="any"
            placeholder={placeholder}
            value={value}
            onChange={(e) => on(e.target.value)}
          />
        );
        const result = run[index].result;
        return (
          <section className="sd-box" key={p.id}>
            <div className="sd-row sd-inputs">
              <h2>
                {p.id}
                {p.manual ? ' *' : ''}
              </h2>
              {(['aar', 'gdp', 'mit'] as const).map((k) => (
                <label key={k}>
                  {k === 'aar' ? l('Test AAR', 'AAR simulé') : k.toUpperCase() + ' / h'}{' '}
                  {input(k, p[k], (s) => change({ [k]: s }), k === 'aar' ? l('Profile', 'Profil') : '—')}
                </label>
              ))}
            </div>
            <div className="sd-table sd-inputs">
              <table>
                <thead>
                  <tr>
                    <th>UTC</th>
                    {p.rows.slice(0, horizon).map((r, i) => (
                      <th key={r.hour} className={i < duration ? 'sd-color' : ''}>
                        {z(r.hour)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(['demand', 'cap'] as const).map((field) => (
                    <tr key={field}>
                      <th>{field === 'demand' ? l('Demand', 'Demande') : l('Capacity', 'Capacité')}</th>
                      {p.rows.slice(0, horizon).map((r, i) => (
                        <td key={r.hour}>
                          {field === 'cap' && i < duration && p.aar !== '' ? (
                            <strong>{p.aar}</strong>
                          ) : (
                            input(field + ' ' + z(r.hour), r[field], (value) =>
                              change({ rows: p.rows.map((q) => (q === r ? { ...q, [field]: value } : q)) }),
                            )
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {p.manual && <p>* {l('Manual rate in use', 'Taux manuel en service')}</p>}
            {!result ? (
              <p className="sd-attn">
                {l(
                  'Fill missing demand, capacity and both limits (0–500).',
                  'Complète la demande, la capacité et les deux débits manquants (0–500).',
                )}
              </p>
            ) : (
              <>
                <div className="sd-table">
                  <table>
                    <thead>
                      <tr>
                        {[
                          l('Measure', 'Mesure'),
                          l('Peak queue', 'File max.'),
                          l('Ground min', 'Sol min'),
                          l('En route min', 'Route min'),
                          l('Arrival min', 'Arrivée min'),
                          l('Queue clears', 'Résorption'),
                        ].map((k) => (
                          <th key={k}>{k}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.map((r, i) => (
                        <tr key={i}>
                          <th>{models[i]}</th>
                          <td>{round(r.peak)}</td>
                          <td>{i === 1 ? round(r.ground) : 0}</td>
                          <td>{i === 2 ? round(r.ground) : 0}</td>
                          <td>{round(r.air)}</td>
                          <td>
                            {r.cleared
                              ? when(r.cleared)
                              : !r.peak
                                ? '—'
                                : l('Remaining ', 'Solde ') + round(r.remaining)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <button
                  className="btn btn-sm"
                  onClick={() =>
                    log(
                      p.id,
                      'Simulation' +
                        ' · ' +
                        causes[cause as keyof typeof causes] +
                        ' · ' +
                        when(first) +
                        ' · ' +
                        duration +
                        'h · AAR ' +
                        (p.aar ||
                          p.rows
                            .slice(0, duration)
                            .map((r) => r.cap)
                            .join('/')) +
                        ' · ' +
                        result.map((r, i) => models[i] + ' ' + Math.round(r.total) + ' min').join(' / ') +
                        ' (' +
                        horizon +
                        'h)',
                    )
                  }
                >
                  {l('Prepare log entry', 'Préparer une entrée au journal')} →
                </button>
              </>
            )}
          </section>
        );
      })}
      {plans.length > 1 && complete && (
        <section className="sd-box">
          <h2>{l('Cumulative delay across selected hubs', 'Retard cumulé des hubs sélectionnés')}</h2>
          <div className="sd-row">
            {models.map((m, i) => (
              <strong key={m}>
                {m} · {Math.round(run.reduce((n, r) => n + r.result![i].total, 0))} min
              </strong>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
