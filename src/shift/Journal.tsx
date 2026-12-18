import { useState } from 'react';
import { useShift } from './Provider';
import { blank, kinds, isoInput, when, z, type Note } from './model';
import { secret } from './pair';

function PairControls() {
  const { l, pair, connect, sync } = useShift();
  const [key, change] = useState('');
  return (
    <details className="sd-box">
      <summary>
        {l('Connect my PC and iPad', 'Relier mon PC et mon iPad')}{' '}
        {pair
          ? '· ' +
            (sync > 0
              ? l('Received ', 'Reçu à ') + z(sync)
              : sync < 0
                ? l('Unavailable', 'Indisponible')
                : l('Waiting', 'En attente'))
          : ''}
      </summary>
      <p>
        {l(
          'Open the log on both devices. Create a private code here and enter it on the second device. Keep both pages open.',
          'Ouvre le journal sur les deux appareils. Crée un code privé ici et saisis-le sur le second appareil. Garde les deux pages ouvertes.',
        )}
      </p>
      <p>
        {l(
          'Only open entries and those closed in the last 24 h are exchanged every 30 s. Encrypted transit via a temporary relay (3 min). Latest edit wins. Local copies remain on each browser.',
          'Toutes les 30 s, les entrées ouvertes et celles terminées depuis moins de 24 h transitent chiffrées par un relais temporaire (3 min). La dernière modification prévaut. Les copies locales restent dans chaque navigateur.',
        )}
      </p>
      {pair ? (
        <div className="sd-row">
          {pair.slot === 'a' && <code>{pair.secret.match(/.{4}/g)?.join(' ')}</code>}
          <button
            className="btn"
            onClick={() => {
              connect(null);
              change('');
            }}
          >
            {l('Disconnect', 'Déconnecter')}
          </button>
          {sync < 0 && (
            <strong role="alert">
              {sync === -2
                ? l('Log too large', 'Journal trop volumineux')
                : l('Relay unavailable. Retrying.', 'Relais indisponible. Nouvel essai en cours.')}
            </strong>
          )}
        </div>
      ) : (
        <div className="sd-row">
          <button className="btn" onClick={() => connect({ secret: secret(), slot: 'a' })}>
            {l('Create code', 'Créer un code')}
          </button>
          <input
            type="password"
            aria-label="Code"
            placeholder={l('Private code', 'Code privé')}
            autoComplete="off"
            value={key}
            onChange={(e) => change(e.target.value.toLowerCase().replace(/\s/g, ''))}
          />
          <button
            className="btn"
            disabled={!/^[a-f0-9]{32}$/.test(key)}
            onClick={() => connect({ secret: key, slot: 'b' })}
          >
            {l('Join', 'Relier')}
          </button>
        </div>
      )}
    </details>
  );
}
export function Journal({ fir = false }: { fir?: boolean }) {
  const { l, now, b, draft: n, edit, write, open, sites, demo } = useShift();
  const [filter, search] = useState(''),
    [all, toggle] = useState(false),
    [form, show] = useState(false);
  const labels = {
    decision: l('Decision', 'Décision'),
    action: l('Action', 'Action'),
    staff: l('Staffing', 'Effectifs'),
    sector: l('Sector', 'Secteur'),
    weather: l('Convection / weather', 'Convection / météo'),
    route: l('Reroute', 'Réacheminement'),
    border: l('Cross-border', 'Transfrontalier'),
  };
  const list = b.notes
    .filter(
      (r) =>
        (all || !r.done) &&
        (!fir || r.fir || !['decision', 'action'].includes(r.kind)) &&
        [r.site, r.fir, r.owner, r.text, r.partners, labels[r.kind]]
          .join(' ')
          .toLowerCase()
          .includes(filter.trim().toLowerCase()),
    )
    .sort(
      (a, b) => Number(a.done) - Number(b.done) || (a.due || Infinity) - (b.due || Infinity) || b.updated - a.updated,
    );
  const text = (
    key: 'site' | 'fir' | 'text' | 'reason' | 'owner' | 'partners' | 'next',
    label: string,
    placeholder = '',
  ) => (
    <label className={['text', 'reason', 'next'].includes(key) ? 'sd-wide' : ''}>
      {label}
      <input
        type="text"
        maxLength={key === 'site' || key === 'fir' ? 80 : 600}
        required={key === 'text' || (key === 'fir' && fir)}
        placeholder={placeholder}
        value={n[key]}
        list={key === 'site' ? 'sd-airports' : key === 'fir' ? 'sd-firs' : undefined}
        onChange={(e) =>
          edit({ ...n, [key]: key === 'site' || key === 'fir' ? e.target.value.toUpperCase() : e.target.value })
        }
      />
    </label>
  );
  const begin = (val: Note) => {
    edit(val);
    show(true);
    window.scrollTo(0, 0);
  };
  const conflict = n.id && b.notes.find((r) => r.id === n.id && r.updated > n.updated);
  const visible = form || JSON.stringify(n) !== JSON.stringify(blank());
  return (
    <div className="sd-stack">
      <section className="sd-box">
        <div className="sd-row">
          <h2>{fir ? l('FIR constraints', 'Contraintes FIR') : l('NOM log', 'Journal NOM')}</h2>
          {!visible && (
            <button
              className="btn sd-primary"
              onClick={() =>
                begin({
                  ...blank(),
                  kind: fir ? 'sector' : 'decision',
                  due: Math.ceil((now + 1800000) / 60000) * 60000,
                })
              }
            >
              + {fir ? l('Constraint', 'Contrainte') : l('New entry', 'Nouvelle entrée')}
            </button>
          )}
        </div>
        <p>
          {fir
            ? l(
                'Manual reports only. Record the affected sector, airports and coordination. No staffing feed.',
                'Signalements manuels. Indique le secteur, les aéroports touchés et la coordination. Aucun flux d’effectifs.',
              )
            : l(
                'Stored in this browser. Open entries go into the handover.',
                'Enregistré dans ce navigateur. Les entrées ouvertes figurent dans la relève.',
              )}
        </p>
        {visible && (
          <form
            className="sd-fields"
            onSubmit={(e) => {
              e.preventDefault();
              if (!n.text.trim() || conflict || (fir && !n.fir.trim())) return;
              write({ ...n, text: n.text.trim() });
              show(false);
              edit(blank());
              search('');
              if (n.done) toggle(true);
            }}
          >
            <datalist id="sd-airports">
              {sites.map((r) => (
                <option key={r.v.icao}>{r.v.icao}</option>
              ))}
            </datalist>
            <datalist id="sd-firs">
              {['CZQX', 'CZQM', 'CZUL', 'CZYZ', 'CZWG', 'CZEG', 'CZVR'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </datalist>
            <label>
              Type
              <select value={n.kind} onChange={(e) => edit({ ...n, kind: e.target.value as Note['kind'] })}>
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {labels[k]}
                  </option>
                ))}
              </select>
            </label>
            {text('site', l('Airports', 'Aéroports'), 'CYUL, CYYZ')}
            {text('fir', l('FIR / sector', 'FIR / secteur'), 'CZUL')}
            <label>
              {l('Review (UTC)', 'Suivi (UTC)')}
              <input
                type="datetime-local"
                value={n.due ? isoInput(n.due) : ''}
                onChange={(e) => edit({ ...n, due: Date.parse(e.target.value + 'Z') || 0 })}
              />
            </label>
            {text('text', l('Decision or constraint', 'Décision ou contrainte'))}
            {text('reason', l('Reason and impact', 'Motif et incidence'))}
            {text('owner', l('Owner', 'Responsable'))}
            {text('partners', l('Coordinated with', 'Coordination avec'))}
            {text('next', l('Commitment / next action', 'Engagement ou prochaine action'))}
            <div className="sd-wide sd-row">
              <button className="btn sd-primary" type="submit" disabled={!n.text.trim() || !!conflict}>
                {l('Save', 'Enregistrer')}
              </button>
              <button
                className="btn"
                type="button"
                onClick={() => {
                  show(false);
                  edit(blank());
                }}
              >
                {l('Cancel', 'Annuler')}
              </button>
              {conflict && (
                <button type="button" className="btn" onClick={() => edit(conflict)}>
                  {l('Modified elsewhere · reload', 'Modification externe · recharger')}
                </button>
              )}
            </div>
          </form>
        )}
      </section>
      <section className="sd-box">
        <div className="sd-row">
          <h3>
            {l('Follow-up', 'Suivis')} · {list.length}
          </h3>
          <input
            type="search"
            aria-label={l('Filter entries', 'Filtrer les entrées')}
            placeholder={l('FIR, airport, owner…', 'FIR, aéroport, responsable…')}
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
          <label>
            <input type="checkbox" checked={all} onChange={(e) => toggle(e.target.checked)} />{' '}
            {l('Include closed', 'Inclure les suivis terminés')}
          </label>
        </div>
        {!list.length && <p>{l('No matching entries.', 'Aucune entrée correspondante.')}</p>}
        {list.map((r) => (
          <article key={r.id} className="sd-item">
            <div className="sd-row">
              <strong>{[r.fir, r.site, labels[r.kind]].filter(Boolean).join(' · ')}</strong>
              <small>{when(r.created)}</small>
              <span className={!r.done && r.due && r.due <= now ? 'sd-attn' : ''}>
                {r.done ? l('Closed', 'Terminé') : r.due ? l('Due ', 'Suivi ') + when(r.due) : ''}
              </span>
            </div>
            <h3>{r.text}</h3>
            <p>{[r.reason, r.partners, r.owner].filter(Boolean).join(' · ')}</p>
            {r.next && <p>→ {r.next}</p>}
            <div className="sd-row">
              <button className="btn btn-sm" disabled={visible} onClick={() => begin(r)}>
                {l('Edit', 'Modifier')}
              </button>
              <button className="btn btn-sm" disabled={n.id === r.id} onClick={() => write({ ...r, done: !r.done })}>
                {r.done ? l('Reopen', 'Rouvrir') : l('Close', 'Terminer')}
              </button>
              {fir && (
                <button className="btn btn-sm" onClick={() => open('brief')}>
                  {l('Handover', 'Relève')} →
                </button>
              )}
            </div>
          </article>
        ))}
      </section>
      {!fir && !demo && <PairControls />}
    </div>
  );
}
