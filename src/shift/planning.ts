import type { Conditions, TafGroup } from '../../shared/types';
import { getAirport } from '../airports';
import { visText, wxText } from '../decode';
import { translate } from '../i18n';
import { closureNotices, closureSubject, HOUR } from '../overview';
import type { Lang } from '../store';
import { activeClosures, eventText, gaps, outlook, programs, situation } from './facts';
import { fresh, z, type L, type Site } from './model';
import type { Morning } from './schedule';

export const east = ['CYYZ', 'CYUL', 'CYHZ', 'CYYT'];
export function stations(scope: Morning, sites: Site[]) {
  if (scope === 'east') return east;
  const ids = new Set(['CYVR', 'CYYC', ...east, ...sites.map(r => r.v.icao).filter(id => /^C[A-Z]{3}$/.test(id))]);
  // Keep the coastal endpoints even if the user adds an outlying airport.
  const lon = (id: string) => id === 'CYVR' ? -181 : id === 'CYYT' ? 181 : getAirport(id)?.lon ?? -60;
  return [...ids].sort((a, b) => lon(a) - lon(b) || a.localeCompare(b));
}

const winter = (c: Partial<Conditions>) => c.wx?.some(w => /SN|FZ|PL|IC|SG/.test(w));
const convective = (c: Partial<Conditions>) => c.wx?.some(w => /TS|SQ|FC/.test(w)) || c.clouds?.some(c => c.type === 'CB');
function significant(c: Partial<Conditions>) {
  return winter(c) || convective(c) || (c.ceilingFt ?? Infinity) <= 1000 ||
    (c.vis?.sm ?? Infinity) <= 3 || (c.wind?.gust ?? c.wind?.speed ?? 0) >= 25;
}

// Keep the first material change and the worst subsequent window. Never turn
// an overlay into prevailing conditions or repeat inherited weather as a new event.
export function weatherWindows(site: Site, start: number, end: number) {
  const taf = site.v.taf;
  if (!taf || !fresh(site, 'TAF')) return [];
  const candidates = taf.groups.filter(g => {
    if (Date.parse(g.to) <= start || Date.parse(g.from) >= end) return false;
    return significant(g.stated) || (g.stated.clouds && (g.cond.ceilingFt ?? Infinity) <= 1000);
  }).sort((a,b) => Date.parse(a.from) - Date.parse(b.from));
  // A BECMG and its subsequent FM often state the same material conditions.
  // Keep distinct probability windows even when the weather codes match.
  const signature = (g: TafGroup) => JSON.stringify([
    g.stated.wx, !g.stated.vis?.plus && (g.stated.vis?.sm ?? Infinity) <= 6 ? g.stated.vis?.raw : null,
    g.stated.clouds && (g.cond.ceilingFt ?? Infinity) <= 1000 ? g.cond.ceilingFt : null,
    (g.stated.wind?.gust ?? g.stated.wind?.speed ?? 0) >= 25 ? g.stated.wind : null,
    !!convective(g.stated),
  ]);
  const found = candidates.filter((g,i) => {
    const prev = candidates[i - 1];
    return !prev || g.kind !== 'FM' || prev.to !== g.from || ['TEMPO','PROB'].includes(prev.kind) ||
      signature(prev) !== signature(g);
  });
  const score = (g: TafGroup) => (g.cat.cat === 'LIFR' ? 8 : g.cat.cat === 'IFR' ? 4 : 0) +
    (g.stated.wx?.some(w => /TS|FZ/.test(w)) ? 4 : winter(g.stated) ? 2 : 0);
  if (found.length < 3) return found;
  return [found[0], found.slice(1).reduce((a,b) => score(b) > score(a) ? b : a)];
}

function weather(c: Partial<Conditions>, lang: Lang, l: L) {
  const parts: string[] = [];
  if (c.wx?.length) parts.push(wxText({ wx: c.wx }, lang, false).toLowerCase());
  if (c.vis && !c.vis.plus && c.vis.sm != null && c.vis.sm <= 6)
    parts.push(l('visibility of ', 'une visibilité de ') + visText(c.vis, false, lang).replace(' SM', c.vis.sm === 1 ? l(' mile',' mille') : l(' miles',' milles')));
  if (c.ceilingFt != null && c.ceilingFt <= 3000)
    parts.push(l('a ceiling of ', 'un plafond de ') + c.ceilingFt + l(' feet', ' pieds'));
  if (c.wind && (c.wind.gust ?? c.wind.speed) >= 25)
    parts.push((c.wind.gust ? l('gusts to ', 'des rafales à ') : l('winds of ', 'des vents de ')) +
      (c.wind.gust ?? c.wind.speed) + l(' knots', ' nœuds'));
  if (convective(c) && !c.wx?.some(w => /TS/.test(w))) parts.push(l('convective activity', 'activité convective'));
  return parts.length > 1 ? parts.slice(0, -1).join(', ') + l(' and ', ' et ') + parts.at(-1) : parts.join('');
}

function forecast(g: TafGroup, lang: Lang, l: L, now: number) {
  const start = z(g.from), end = z(g.to);
  const underway = Date.parse(g.from) <= now;
  const block = underway ? l('until ', 'jusqu’à ') + end : l('between ' + start + ' and ' + end, 'entre ' + start + ' et ' + end);
  const detail = weather({ ...g.stated, ceilingFt: g.stated.clouds ? g.cond.ceilingFt : null }, lang, l);
  if (g.kind === 'PROB') return l('There is a ', 'La probabilité est de ') + g.prob +
    l(' percent chance of ', ' % pour ') + detail + ' ' + block + '.';
  if (g.kind === 'TEMPO') return l('The forecast calls for periods of ', 'On prévoit par moments ') + detail + ' ' + block + '.';
  if (g.kind === 'BECMG') return l('The forecast indicates ', 'On prévoit ') + detail + ' ' +
    (underway ? l('by ', 'd’ici ') + end : block) + '.';
  return l('The forecast calls for ', 'On prévoit ') + detail + (underway ? '' : l(' from ', ' à partir de ') + start) + '.';
}

function spokenClosures(r: Site, now: number, start: number, end: number, l: L) {
  if (!fresh(r, 'NOTAM')) return [];
  return closureNotices(r.v).flatMap(n => {
    const label = l(closureSubject(n), closureSubject(n, 'fr')).replace(/\bRWY\b/g, l('Runway', 'Piste'));
    if (!label || (n.schedule && !n.scheduleParsed)) return [];
    return n.intervals.flatMap(i => {
      const from = Date.parse(i.start), to = i.end ? Date.parse(i.end) : Infinity;
      if (from >= end || to <= start) return [];
      const estimated = i.estEnd || (n.endEst && i.end === n.end);
      const ongoing = from <= now;
      const until = i.end && to <= end ? l(' until ', ' jusqu’à ') + z(i.end) : '';
      const finish = i.estEnd ? l(', past the NOTAM’s estimated end, to be verified', ', au-delà de la fin estimée du NOTAM, à confirmer')
        : estimated && until ? l(' (estimated)', ' (heure estimée)') : '';
      if (ongoing) return [label + l(' is closed', ' est fermée') + until + finish + '.'];
      return [label + l(' is scheduled to close at ', ' devrait fermer à ') + z(i.start) + until + finish + '.'];
    });
  });
}

export function prepareCall(scope: Morning, sites: Site[], now: number, call: number, lang: Lang) {
  const l: L = (en,fr) => lang === 'fr' ? fr : en;
  const start = Math.max(call, now), end = start + 10 * HOUR;
  const notes: string[] = [], spoken: string[] = [], checks: string[] = [];
  const ids = stations(scope, sites);
  const weatherReports: string[] = [];
  let coverageGap = false, trafficRisk = false;
  for (const id of ids) {
    const r = sites.find(r => r.v.icao === id);
    if (!r) {
      checks.push(id + l(' · not monitored', ' · hors suivi'));
      continue;
    }
    const { v, d } = r;
    const m = fresh(r, 'METAR') ? v.metar : null;
    const atis = fresh(r, 'ATIS') ? v.atis : null;
    if (m?.raw) weatherReports.push(m.raw);
    if (fresh(r, 'TAF') && v.taf?.raw) weatherReports.push(v.taf.raw);
    const rate = d.manual || (!d.stale && fresh(r, 'AADC')) ? d.rate : null;
    const observed = m && significant(m) ? weather(m, lang, l) : '';
    const windows = weatherWindows(r, start, end);
    const wx = windows.map(g => forecast(g, lang, l, now));
    const snow = [m, ...windows.map(g => g.stated)].some(c => c?.wx?.some(w => /SN|FZRA|FZDZ/.test(w)));
    const closures = spokenClosures(r, now, start, end, l);
    const upcoming = outlook([r], now, (end-now)/HOUR)
      .filter(c => 'n' in c).map(c => z(c.at) + ' ' + eventText(c, l));
    const measures = [...programs(r, l), ...r.tmi.notices.filter(n => n.phase === 'proposed')
      .map(n => n.kind + l(' proposed ', ' proposé ') + z(n.start) + '–' + z(n.until))];
    const alerts = r.issues.filter(a => ['CAT23','RVR1','RVR2','ILS','XW','TW'].includes(a.code))
      .map(a => [translate(lang,'att.' + a.code), a.detail].filter(Boolean).join(' '));
    const rows = !d.stale && fresh(r, 'AADC') ? d.rows.filter(p =>
      Date.parse(p.start) + HOUR > start && Date.parse(p.start) < end && p.cap != null) : [];
    const peak = rows.sort((a,b) => (b.total - b.cap!) - (a.total - a.cap!))[0];
    const single = !!atis && !atis.arrInferred && v.arr.length === 1 && v.dep.length === 1 &&
      v.arr[0] === v.dep[0] && ['CYYZ','CYUL','CYYC','CYVR'].includes(id);
    const attention = r.tmi.conflict || observed || wx.length || closures.length || measures.length ||
      alerts.length || r.excess || peak?.over || single;
    const stamps = [
      m && m.type + ' ' + z(m.time),
      atis?.broadcastTime && 'ATIS ' + (atis.letter ?? '') + ' ' + z(atis.broadcastTime),
      fresh(r,'TAF') && v.taf && 'TAF ' + z(v.taf.issued),
      !d.stale && fresh(r, 'AADC') && d.fetchedAt && 'AADC ' + z(d.fetchedAt),
    ].filter(Boolean).join(' · ');
    const miss = gaps(r,l).split(', ').filter(s => s && s !== l('NOC restrictions','restrictions NOC'));
    if (rate == null && !miss.includes('AAR')) miss.push('AAR');
    if (atis?.arrInferred) miss.push(l('inferred ARR', 'ARR déduite'));
    if (r.tmi.reportGap) coverageGap = true;
    if (miss.length) checks.push(id + ' · ' + miss.join(', '));
    const facts = [id + ' · ' + situation(r,l), stamps, ...measures,
      r.tmi.conflict ? l('Conflicting GDP information. Confirm with NTMU.', 'Données GDP contradictoires. Confirmer avec la NTMU.') : '',
      ...activeClosures(r,now,l,true), ...upcoming, ...alerts,
      m?.ceilingFt != null && m.ceilingFt <= 3000 ? 'CIG ' + m.ceilingFt + ' ft' : '',
      ...windows.map(g => 'TAF ' + g.raw),
      r.excess && d.current && fresh(r, 'AADC') && d.current.start !== peak?.start
        ? l('Current demand / capacity ', 'Demande / capacité actuelle ') + d.current.total + '/' + d.current.cap : '',
      peak ? l('Demand / capacity ', 'Demande / capacité ') + z(peak.start) + ' · ' + peak.total + '/' + peak.cap : '',
      single ? l('Confirm the planned configuration and sustainable AAR.', 'Confirmer la configuration prévue et l’AAR soutenable.') : '',
    ].filter(Boolean);
    notes.push(facts.join('\n   '));
    if (!attention) continue;
    trafficRisk ||= Boolean(r.tmi.conflict || measures.length || r.excess || peak?.over || single);
    const city = v.ap?.city || id;
    const arr = atis && !atis.arrInferred ? v.arr.join(l(' and ', ' et ')) : '';
    const dep = atis ? v.dep.join(l(' and ', ' et ')) : '';
    const config = arr && dep ? ([...v.arr].sort().join() === [...v.dep].sort().join()
      ? l('Arrivals and departures are on ', 'Arrivées et départs sur ') + arr
      : l('Arrivals are on ', 'Arrivées sur ') + arr + l(', departures on ', ', départs sur ') + dep) + '.' : '';
    const capacity = rate != null ? (d.manual ? l('The manual rate is ', 'Le taux manuel est ') :
      l('The posted arrival rate is ', 'Le taux d’arrivée affiché est ')) + rate + '.' : '';
    const confirmed = r.tmi.conflict ? [l('Please confirm the GDP status with NTMU', 'Veuillez confirmer le statut du GDP avec la NTMU')] : measures;
    const spokenAlerts = alerts.map(text => {
      const match = /^(XWIND|TAILWIND) (\S+) (≤?[\d.]+)\/[\d.]+ kt$/.exec(text);
      if (!match) return text + '.';
      const direction = match[1] === 'XWIND' ? l('crosswind','vent de travers') : l('tailwind','vent arrière');
      return l('The ', 'Le ') + direction + l(' on runway ', ' sur la piste ') + match[2] +
        l(' is ', ' est de ') + match[3].replace('≤', l('up to ', 'jusqu’à ')) + l(' knots.', ' nœuds.');
    });
    const constraints = [...closures, ...spokenAlerts, ...confirmed.map(s => s + '.')];
    const current = r.excess && d.current && fresh(r, 'AADC') && d.current.cap != null && d.current.start !== peak?.start
      ? l('Demand this hour is ', 'La demande pour cette heure est de ') + d.current.total +
        l(' against a capacity of ', ' pour une capacité de ') + d.current.cap + '.' : '';
    const flow = peak?.over ? l('At ', 'À ') + z(peak.start) + l(', projected demand is ', ', la demande prévue est de ') +
      peak.total + l(' against a capacity of ', ' pour une capacité de ') + peak.cap + '.' : '';
    const ask = single ? l('Can you confirm the configuration for the next arrival bank and the rate you can sustain?',
      'Pouvez-vous confirmer la configuration et le taux soutenable pour la prochaine pointe d’arrivées ?') :
      snow ? l('Will de-icing or snow removal affect the rate, and if so, when?',
        'Le dégivrage ou le déneigement risque-t-il de réduire le taux, et à quel moment ?') :
      observed || wx.length ? l('Do you expect any impact on capacity or delays?', 'Prévoyez-vous une baisse de capacité ou des retards ?') :
      l('What delays or restrictions do you anticipate?', 'Prévoyez-vous des retards ou des restrictions ?');
    spoken.push([city + '.', config, capacity, observed && l('The latest report shows ', 'Le dernier bulletin indique ') + observed + '.',
      ...constraints, current, ...wx, flow, ask].filter(Boolean).join(' '));
  }
  if (coverageGap) checks.push(l('Confirm NOC restrictions with NTMU.', 'Confirmer les restrictions NOC avec la NTMU.'));
  if (!spoken.length) checks.push(l('No speaking items identified. Verify coverage before the call.', 'Aucun point à soulever détecté. Vérifier les sources avant l’appel.'));
  const intro = scope === 'east'
    ? l('Good morning. We’ll focus on Eastern operations and any expected delays.', 'Bonjour. Faisons le point sur les opérations dans l’Est et les retards prévus.')
    : l('Good morning. We’ll review potential delays across Canada, from Vancouver to St. John’s.', 'Bonjour. Passons en revue les retards possibles au Canada, de Vancouver à St. John’s.');
  const closing = l('Any other constraints that could affect the network? Please advise the NOC if the outlook changes.',
    'D’autres contraintes risquent-elles de toucher le réseau ? Veuillez informer le CNO de tout changement.');
  const script = [intro, ...spoken, trafficRisk && l('NTMU, if a measure is needed, what option do you recommend, with what scope, duration and expected delays?',
    'NTMU, si une mesure est nécessaire, que recommandez-vous ? Précisez la portée, la durée et les retards prévus.'), closing]
    .filter(Boolean).join('\n\n');
  return { ids, weatherReports, notes: notes.join('\n\n'), script, checks };
}
