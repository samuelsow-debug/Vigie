import { type Hub, span, width } from './impact';
import { Q } from './impactCapacity';
import { type Snapshot, changes, restorePoint, snapshot } from './impactHistory';
import { type L, type Site, z } from './model';
import type { Watch } from './nationalWatch';

export type ShiftChange = { id: string; text: string; source: string };
export type Coordination = { unit: string; question: string };

// Keep the same, sanitized UTC series as a call snapshot, independent of calls,
// private scenarios, flight lists or any operator notes. Only compare complete
// configurations, since another ATIS might have only one set of runways.
function visitRow(h: Hub) {
  const config = h.atisStamp.includes(' MAN') || !h.config.includes('ARR ') || !h.config.includes('DEP ')
    ? '' : h.config;
  return { ...h.snapshot, config };
}

type Category = { id: string; at: number; cat: string };
type Visit = Snapshot & { categories?: Category[] };

function observation(h: Hub, site?: Site) {
  const m = site?.v.metar;
  if (!h.observed || !m || m.station !== h.id || !m.cat.cat || m.cat.partial || m.errors.length) return null;
  const at = Date.parse(m.time);
  return Number.isFinite(at) ? { id:h.id, at, cat:m.cat.cat } : null;
}

export function visitSnapshot(hubs: Hub[], at: number, sites: Site[] = []): Visit | null {
  const active = hubs.filter(h => h.available);
  const point = snapshot(active.map(visitRow), at, true);
  if (!point) return null;
  const categories = active.flatMap(h => observation(h, sites.find(s=>s.v.icao===h.id)) ?? []);
  return { ...point, categories };
}

export function restoreVisit(raw:string | null, now:number): Visit | null {
  const point = restorePoint(raw, now);
  if (!point || !raw || point.call !== null) return null;
  const entries = JSON.parse(raw)?.categories;
  const categories: Category[] = [];
  if (Array.isArray(entries)) for (const {id} of point.rows) {
    const item = entries.find(e => e?.id === id);
    if (item && Number.isSafeInteger(item.at) && item.at > 0 && item.at <= point.at &&
        ['VFR','MVFR','IFR','LIFR'].includes(item.cat)) {
      categories.push({id,at:item.at,cat:item.cat});
    }
  }
  return {...point,categories};
}

// Compare one representative change per measure and hub, over exactly the
// upcoming eight quarters. A source disappearing is a gap, never a change.
export function visitChanges(previous: Visit | null, hubs: Hub[], sites: Site[], l: L) {
  const items: ShiftChange[] = [];
  let partial = false;
  if (!previous) return { items, partial };
  for (const h of hubs) {
    const id = h.id, start = h.points[0]?.at;
    if (!h.available || !start) { partial = true; continue; }
    const old = previous.rows.find(row => row.id === id);
    const lines = changes(old, visitRow(h), start, start + width * Q, l);
    const site = sites.find(s => s.v.icao === id);
    const tmi = site?.tmi;
    // A freshly published advisory may be new even when all rates are stable.
    // Only explicit issues and cancellations, never a proposed or inferred end.
    if (tmi?.health === 'ok' && !tmi.conflict && tmi.checked) {
      for (const notice of tmi.notices) {
        const sent = Date.parse(notice.sent);
        if (!(notice.icao === id && sent > previous.at && sent <= Date.parse(tmi.checked))) continue;
        if (notice.phase === 'cancelled' && notice.action === 'cancelled') {
          items.push({ id, text: notice.kind + l(' cancelled', ' annulé'), source: 'NAV CANADA · ' + z(sent) });
        } else if (notice.action === 'issued' && (notice.phase === 'active' || notice.phase === 'scheduled')) {
          const a = Date.parse(notice.start), b = Date.parse(notice.until);
          if (a < b) items.push({ id, text: notice.kind + ' · ' + span(a,b), source: 'NAV CANADA · ' + z(sent) });
        }
      }
    }
    const before = previous.categories?.find(c=>c.id===id);
    const obs = observation(h,site);
    if (before && obs && obs.at > before.at && obs.cat !== before.cat) {
      items.push({id,text:before.cat+' → '+obs.cat,source:h.observed.split(' · ')[0]});
    } else if (!before || !obs || obs.at < before.at) partial = true;
    for (const text of lines) {
      if (!text.includes('→')) { partial = true; continue; }
      const source = text.startsWith('RWY') ? h.atisStamp :
        text.startsWith('TAF') ? 'TAF ' + h.taf :
        'AADC ' + (h.updated || (h.fetched ? l('received ', 'reçu à ') + h.fetched : ''));
      items.push({ id, text, source: source.trim() });
    }
  }
  return { items, partial };
}

// The status is evidence type, not a probability or a forecast score.
export function evidence(w: Watch, l: L) {
  if (w.kind === 'none') return w.level === 'low' ? l('Available data', 'Données disponibles') : l('Incomplete', 'Incomplet');
  const basis = w.conditional ? l('Conditional', 'Conditionnel') :
    w.kind === 'current' ? l('Current', 'Situation actuelle') :
    w.kind === 'tmi' ? l('Advisory', 'Avis') :
    w.kind === 'closure' ? l('Published notice', 'Avis publié') :
    w.kind === 'demand' ? l('Projection', 'Projection') : l('Forecast', 'Prévision');
  return w.gap ? basis + l(' · partial data', ' · données partielles') : basis;
}

export function coordination(w: Watch, l: L): Coordination[] {
  const cmac = ['CYUL','CYYZ'].includes(w.id) ? l('CMAC East','CMAC Est') : l('CMAC West','CMAC Ouest');
  const asks: Coordination[] = [];
  const ask = (unit:string, question:string) => asks.push({ unit, question });
  if (w.kind === 'tmi') {
    ask('NTMU', l('Which flows are affected? When should the measure be reviewed?', 'Quels flux sont touchés ? Quand réévaluer la mesure ?'));
  } else if (w.kind === 'closure') {
    ask('ODM', l('Which runways and rates are available during the closure?', 'Quelles pistes et quels taux seront disponibles durant la fermeture ?'));
  } else if (w.kind === 'current') {
    ask('ODM', l('What is the operational impact? Is the current AAR sustainable?', 'Quel est l’impact opérationnel ? L’AAR actuel reste-t-il tenable ?'));
  } else if (w.kind === 'demand' || w.kind === 'main' || w.kind === 'conditional' || w.kind === 'weather') {
    if (w.kind !== 'demand') ask(cmac, w.conditional ?
      l('How likely is the TAF group, and for how long?', 'Quelle est la probabilité du groupe TAF et sa durée attendue ?') :
      l('How certain are the start and end times?', 'Quelle est la marge d’incertitude sur le début et la fin du phénomène ?'));
    ask('ODM', l('Which configuration and AAR can be sustained?', 'Quelle configuration et quel AAR peut-on maintenir ?'));
    if (w.kind !== 'weather') ask('NTMU',
      l('Could a TMI be needed? What delays would each option entail?', 'Faut-il envisager une TMI ? Quels délais prévoit-on par option ?'));
  } else if (w.level === 'gap') {
    ask('ODM / NTMU', l('Confirm missing inputs before assessing capacity.', 'Confirmer les données manquantes avant d’évaluer la capacité.'));
  }
  return asks;
}
