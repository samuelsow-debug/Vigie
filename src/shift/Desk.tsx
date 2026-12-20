import { informationOnly } from '../airportPriority';
import { AirportFocusButton } from '../components/AirportFocusButton';
import { useState, useEffect, useRef } from 'react';
import { useT } from '../i18n';
import { Icon, NavIcon } from '../ui';
import { HUBS, usePersist, useLive } from '../store';
import { HOUR } from '../overview';
import { tabs, useShift } from './Provider';
import { currentPrograms, when, z, outstanding } from './model';
import { planningDay } from './schedule';
import { WorkTools } from '../components/WorkTools';
import { activeClosures, outlook, eventText, Brief, gaps, situation, programs, follow } from './Brief';
import { Journal } from './Journal';
import { Alerts, Post } from './Review';
import { Scenario } from './Scenario';
import { Impact } from './Impact';
import { NationalWatch } from './NationalWatch';
import { NomWatch } from './NomWatch';
import { PlanningBriefings } from '../views/ScheduledWeatherBriefings';

function Now() {
  const { l, now, b, sites, open, choose, focusImpact, log } = useShift(),
    t = useT();
  const [hours, span] = useState(3);
  const ahead = useRef<HTMLElement>(null);
  const go = (id: string, view: 'ops' | 'notams' | 'demand' | 'wx') => {
    useLive
      .getState()
      .setUi({ focusAirport: view === 'ops' || view === 'wx' ? id : null, mobileDetail: view === 'wx' });
    usePersist
      .getState()
      .patchPrefs({
        view,
        selected: id,
        ...(view === 'notams' ? { notamScope: 'selected' } : {}),
        ...(view === 'demand' ? { demandSel: id, demandMode: 'demand' } : {}),
      });
  };
  const actions = b.notes.filter((n) => !n.done).sort((a, b) => (a.due || Infinity) - (b.due || Infinity));
  const events = outlook(sites, now, hours);
  const scores = sites
    .map((r) => {
      const id = r.v.icao,
        issues = r.issues.filter(a => a.code !== 'CLSD')
          .map(a => [t(`att.${a.code}`), a.detail].filter(Boolean).join(' '));
      const load = r.excess ? 'AADC ' + r.d.current!.total + ' / ' + r.d.current!.cap : '';
      const pressure = [load, ...programs(r, l), ...issues, ...activeClosures(r, now, l)].filter(Boolean);
      const next = events.find((c) => c.row.v.icao === id);
      const priority = informationOnly(id) ? (pressure.length || next ? 1 : 0) :
        r.critical || currentPrograms(r).some((n) => n.phase === 'active')
          ? 4
          : r.excess
            ? 3
            : pressure.length
              ? 2
              : next
                ? 1
                : 0;
      return { r, id, pressure, next, priority };
    })
    .filter((x) => x.priority || HUBS.includes(x.id))
    .sort(
      (a, b) =>
        b.priority - a.priority ||
        (HUBS.includes(a.id) ? HUBS.indexOf(a.id) : 4) - (HUBS.includes(b.id) ? HUBS.indexOf(b.id) : 4),
    );
  const pending = HUBS.filter((id) => !sites.some((s) => s.v.icao === id));
  const upcoming = [
    ...events.map((c) => ({
      ms: Date.parse(c.at),
      site: c.row.v.icao,
      text: eventText(c, l),
      notamId: 'n' in c ? c.n.id : null,
      view: (c.kind === 'demand' ? 'demand' : c.kind === 'taf' ? 'wx' : 'notams') as 'demand' | 'wx' | 'notams',
    })),
    ...sites.flatMap((r) =>
      currentPrograms(r).map((n) => ({
        ms: Date.parse(n.phase === 'scheduled' ? n.start : n.until),
        site: r.v.icao,
        text:
          n.kind +
          ' · ' +
          (n.phase === 'scheduled' ? l('Scheduled start', 'Début prévu') : l('Scheduled end', 'Fin prévue')),
        view: 'demand' as const,
        notamId: null,
      })),
    ),
  ]
    .filter((n) => n.ms > now && n.ms <= now + hours * HOUR)
    .sort((a, b) => a.ms - b.ms);
  return (
    <div className="sd-columns sd-priorities">
      <section className="sd-box sd-airports">
        <div className="sd-row">
          <h2>{l('Airport priorities', 'Priorités par aéroport')}</h2>
          <small>{l('4 hubs + exceptions', '4 hubs et exceptions')}</small>
        </div>
        <div className="sd-jump">
          <button className="btn btn-sm" onClick={() => {
            ahead.current?.focus({ preventScroll: true });
            ahead.current?.scrollIntoView({ block: 'start' });
          }}>{l('Ahead', 'À venir')} · {upcoming.length} ↓</button>
          <button className="btn btn-sm" onClick={() => open('log')}>
            {l('Open actions', 'Suivis ouverts')} · {actions.length} <Icon.chevron/>
          </button>
        </div>
        {pending.length > 0 && (
          <p>
            {l('Not monitored', 'Hors suivi')} · {pending.join(', ')}
          </p>
        )}
        {scores.map(({ id, priority, r, pressure, next }) => {
          const missing = gaps(r, l);
          const due = actions.find((a) => a.due && a.site.includes(id));
          return (
            <article key={id} className="sd-item sd-airport" aria-labelledby={'sd-' + id}>
              <div className="sd-row sd-status">
                <h3 id={'sd-' + id} className="sd-id">{id}</h3>
                {(pressure[0] || next) && <b className={priority >= 4 ? 'sd-red' : priority > 1 ? 'sd-attn' : 'sd-color'}>
                  {pressure[0] || (next ? z(next.at) + ' · ' + eventText(next, l) : '')}
                </b>}
                {missing && (
                  <small>
                    {l('Check', 'À vérifier')} · {missing}
                  </small>
                )}
                {due && (
                  <small>
                    {l('Follow-up', 'Suivi')} {when(due.due)}
                  </small>
                )}
              </div>
              <div className="sd-config">{situation(r, l)}</div>
              {pressure.length > 1 && <p>{pressure.slice(1).join(' · ')}</p>}
              {next && pressure.length > 0 && (
                <p>
                  → {when(next.at)} · {eventText(next, l)}
                </p>
              )}
              <div className="sd-actions" role="group" aria-label={id}>
                <AirportFocusButton icao={id} compact />
                <button onClick={() => go(id, 'ops')}>{t('nav.ops')}</button>
                <button onClick={() => go(id, 'notams')}>NOTAM</button>
                <button onClick={() => go(id, 'wx')}>WX</button>
                {HUBS.includes(id) && <button onClick={() => { focusImpact(id); open('impact'); }}>{t('find.impact')}</button>}
                {HUBS.includes(id) && (
                  <button
                    onClick={() => {
                      choose(id);
                      open('scenario');
                    }}
                  >
                    {l('Simulate', 'Simuler')}
                  </button>
                )}
                <button
                  className="sd-follow"
                  onClick={() => log(id, pressure.join(' · ').slice(0, 550), next ? Date.parse(next.at) : undefined)}
                >
                  + {l('Follow-up', 'Suivi')}
                </button>
              </div>
            </article>
          );
        })}
      </section>
      <div className="sd-stack">
        <section className="sd-box sd-ahead" ref={ahead} tabIndex={-1} aria-labelledby="sd-ahead-title">
          <div className="sd-row">
            <h2 id="sd-ahead-title">{l('Ahead', 'À venir')}</h2>
            <select aria-label="Horizon" value={hours} onChange={(e) => span(+e.target.value)}>
              {[1, 3, 6, 12].map((h) => (
                <option key={h} value={h}>
                  + {h} h
                </option>
              ))}
            </select>
          </div>
          {!upcoming.length && (
            <p>
              {l(
                'No transitions identified in available data.',
                'Aucune transition repérée dans les données disponibles.',
              )}
            </p>
          )}
          {upcoming.map((e, i) => (
            <button key={i} className="sd-time" title={e.notamId ?? undefined} onClick={() => {
              go(e.site, e.view);
              if (e.notamId) useLive.getState().setUi({ drawer: { kind: 'notam', id: e.notamId } });
            }}>
              <time>
                {z(e.ms)}
                {Math.floor(e.ms / 86400000) > Math.floor(now / 86400000) ? ' +1' : ''}
              </time>
              <b>{e.site}</b>
              <span>{e.text}</span>
              <Icon.chevron/>
            </button>
          ))}
        </section>
        <section className="sd-box">
          <div className="sd-row">
            <h2>
              {l('Open actions', 'Suivis ouverts')} · {actions.length}
            </h2>
            <button className="btn btn-sm" onClick={() => open('log')}>
              {l('NOM log', 'Journal NOM')} <Icon.chevron/>
            </button>
          </div>
          {!actions.length && <p>{l('Select + Follow-up at an airport to add an action.', 'Choisissez + Suivi sous un aéroport pour ajouter une action.')}</p>}
          {actions.slice(0, 5).map((n) => (
            <p key={n.id} className={n.due && n.due <= now ? 'sd-attn' : ''}>
              {follow(n, l)}
            </p>
          ))}
        </section>
      </div>
    </div>
  );
}

export default function Shift() {
  const { l, tab, open, openNextCall, selectCall, b, now, ready, volatile, hub, sites } = useShift();
  const [visited, visit] = useState<Set<string>>(new Set());
  useEffect(() => {
    // Follow-up and simulation can start several screens down the airport list.
    window.scrollTo(0, 0);
    visit((old) => (old.has(tab) ? old : new Set([...old, tab])));
  }, [tab]);
  const labels = {
    now: l('Priorities', 'Priorités'),
    impact: l('Weather & capacity', 'Météo et capacité'),
    planning: l('Planning briefings', 'Briefings de planification'),
    log: l('NOM log', 'Journal NOM'),
    scenario: l('What if', 'Scénarios'),
    brief: l('Briefing', 'Briefing'),
    fir: 'FIR',
    alerts: l('Alerts', 'Alertes'),
    post: l('Post-ops', 'Bilan'),
  };
  const total = outstanding(b).length;
  const { nextCall } = planningDay(now);
  if (!ready)
    return (
      <div className="sd-box">
        {l(
          'Waiting for a protected session. Use Refresh to retry.',
          'En attente d’une session protégée. Utilise Actualiser pour réessayer.',
        )}
      </div>
    );
  return (
    <div className="sd">
      <header className="sd-row sd-header">
        <h1>{l('Shift desk', 'Quart NOC')}</h1>
        {tab !== 'planning' && <WorkTools views={sites.map((s) => s.v)} />}
        {tab === 'now' && (
          <button className="btn btn-sm sd-webinar" onClick={() => {
            selectCall('webinar');
            open('brief');
          }}>
            <NavIcon.mail/>{l('Webinar email', 'Courriel du webinaire')}
          </button>
        )}
        <button className="btn sd-next" onClick={openNextCall}>
          <Icon.calendar/>{l('Next call', 'Prochain appel')}
          <span>{nextCall.et} ET / {z(nextCall.at)}</span>
          {nextCall.planningDay === 'tomorrow' && <small>{l('Next-day planning', 'Planification du lendemain')}</small>}
          <Icon.chevron/>
        </button>
      </header>
      <nav className="sd-tabs" aria-label={l('Shift desk', 'Quart NOC')}>
        {tabs.map((k) => (
          <button
            key={k}
            aria-current={tab === k ? 'page' : undefined}
            onClick={() => {
              open(k);
            }}
          >
            {labels[k]}
            {k === 'alerts' && total > 0 && <span>{total}</span>}
          </button>
        ))}
      </nav>
      {volatile && (
        <p role="alert" className="sd-attn">
          {l(
            'Local save failed. Changes only in memory.',
            'Échec de sauvegarde locale. Modifications en mémoire seulement.',
          )}
        </p>
      )}
      {tab === 'now' && <><NationalWatch/><NomWatch/><Now /></>}
      {tab === 'impact' && <Impact />}
      <div hidden={tab !== 'planning'}>{(tab === 'planning' || visited.has('planning')) && <PlanningBriefings />}</div>
      {tab === 'log' && <Journal />}
      {tab === 'fir' && <Journal fir />}
      <div hidden={tab !== 'scenario'}>{(tab === 'scenario' || visited.has('scenario')) && <Scenario key={hub} />}</div>
      <div hidden={tab !== 'brief'}>{(tab === 'brief' || visited.has('brief')) && <Brief />}</div>
      {tab === 'alerts' && <Alerts />}
      {tab === 'post' && <Post />}
    </div>
  );
}
