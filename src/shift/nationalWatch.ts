import { inForce, type TmiContext } from '../../shared/canadianTmi';
import type { Attention } from '../derive';
import type { Summary } from '../overview';
import { blocks, findWindows, horizon, n, type Hub } from './impact';
import { Q } from './impactCapacity';
import { fresh, type L, z } from './model';

type Site = Summary & { tmi?: TmiContext };
export type Watch = {
  id: string;
  level: 'high' | 'watch' | 'gap' | 'low' | 'off';
  kind: 'tmi' | 'closure' | 'current' | 'main' | 'conditional' | 'demand' | 'weather' | 'none';
  from: number;
  until: number;
  reason: string;
  source: string;
  gap: string;
  conditional: boolean;
  peak: number | null;
};

const rank = { high: 0, watch: 1, gap: 2, low: 3, off: 4 };
const stamp = (text?: string | null) => text && Number.isFinite(Date.parse(text)) ? ' ' + z(text) : '';
const join = (...parts: string[]) => parts.filter(Boolean).join(' · ');

// Only show verbatim TAF cues. "BECMG" retains the uncertainty of the transition.
// A conditional period is never promoted to a prevailing forecast.
function cue(text: string, conditional: boolean) {
  const groups = text.split(' · ');
  const labels = groups.map(g => {
    const tokens = g.split(/\s+/);
    const wx = tokens.find(t => /^[+-]?[A-Z]{2,8}$/.test(t) && /SN|FZ|PL|IC|SG|TS|SQ|FC|GR|GS|VA|SS|DS|FG|^\+(?:SH)?RA/.test(t));
    const vis = g.match(/(?:^|\s)([0-2] \d+\/\d+SM|M?\d+\/\d+SM|[0-3]SM)\b/)?.[1];
    const shear = tokens.find(t => /^(?:LLWS|WS\d{3}\/\d{5}KT)$/.test(t));
    const wind = tokens.find(t => {
      const match = /^(?:VRB|\d{3}|\/{3})(\d{2,3})(?:G(\d{2,3}))?KT$/.exec(t);
      return match && Math.max(Number(match[1]), Number(match[2] ?? 0)) >= 25;
    });
    const cloud = tokens.find(t => t.endsWith('CB') || /^(?:BKN|OVC|VV)0(?:0\d|10)$/.test(t));
    const cat = tokens.find(t => /^(?:LIFR|IFR|MVFR)\??$/.test(t));
    const prefix = conditional ? g.match(/^(PROB\d*(?: TEMPO)?|TEMPO)\b/)?.[1] || 'TEMPO/PROB' :
      tokens.includes('BECMG') ? 'BECMG' : '';
    return [prefix, shear || wx || wind || vis || cloud || cat].filter(Boolean).join(' ');
  });
  return labels.filter(Boolean).join(' / ') || 'TAF';
}

function currentIssue(site: Site, hub: Hub, l: L) {
  for (const issue of [...site.issues].sort((a,b) => Number(b.level==='crit') - Number(a.level==='crit'))) {
    const {code, detail} = issue;
    if (issue.level==='info' || ['NOTAM','CFG','DATA','STALE','NOATIS','NONOTAM'].includes(code)) continue;
    const notam = ['CLSD','ADCLSD','ADRESTR','ADVERIFY','ILS'].includes(code);
    const atis = ['CAT23','LVP','ILS','XW','TW'].includes(code);
    const wx = !notam && code!=='CAT23' && code!=='LVP';
    if ((notam && !fresh(site,'NOTAM')) || (atis && !hub.atisStamp) || (wx && !hub.observed)) continue;
    const source = join(notam ? 'NOTAM' : '', atis ? hub.atisStamp : '', wx ? hub.observed.split(' · ')[0] : '');
    const labels: Partial<Record<Attention['code'], string>> = {
      IFR:'IFR', LIFR:'LIFR', CAT23:'CAT II/III', RVR1:'RVR', RVR2:'RVR',
      ADRESTR:l('Airport restrictions','Restrictions d’aérodrome'), ADVERIFY:l('Verify airport closure','Fermeture d’aérodrome à confirmer'),
      CLSD:l('RWY CLSD','Piste fermée'), ADCLSD:l('AD CLSD','Aérodrome fermé'), LVP:l('Low vis. procedures','Proc. faible visibilité'),
      SNOW:l('Snow','Neige'), WXUNK:l('Vis./ceiling not reported','Vis./plafond non signalés'), ILS:'ILS', TS:'TS/CB', FZ:l('FZ PRECIP / PL','Précip. verglaçantes / PL'),
      GUST:l('Strong gusts','Fortes rafales'),
      POSS_XW:l('Possible crosswind · runways unknown','Vent traversier possible · pistes inconnues'),
      XW:l('Crosswind','Vent traversier'), TW:l('Tailwind','Vent arrière'),
    };
    const label = labels[code];
    if (!label) continue;
    const reason = [label, detail?.replace(/^RWY /,'')].filter(Boolean).join(' ');
    return { source, reason, critical: issue.level==='crit' };
  }
}

function watchOne(h:Hub, site:Site | undefined, now:number, l:L, count:number): Watch {
  const base:Watch = { id:h.id, kind:'none', level:'off', from:now, until:0,
    reason:l('Outside watchlist','Hors suivi'), source:'', gap:'', conditional:false, peak:null };
  if (!site || !h.available) return base;
  const start = Math.ceil(now/Q)*Q, end = start + count*Q;
  const points = h.points.filter(p => p.at >= start && p.at < end);
  const tmi = site.tmi;
  const old = new Set(site.old);
  if (h.stale) old.add('AADC');
  const missing = new Set(site.missing);
  if (!h.observed) missing.add('METAR');
  if (!h.atisStamp || !h.config.includes('ARR ') || !h.config.includes('DEP ') ||
      site.issues.some(a=>a.code==='DATA')) missing.add('ATIS');
  if (points.length!==count || points.some((p,i)=>p.at!==start+i*Q || p.missing) || !h.taf) missing.add('TAF');
  if (!h.updated && !h.fetched || points.length!==count ||
      points.some((p,i)=>p.at!==start+i*Q || p.demand==null || p.fsm==null)) missing.add('AADC');
  if (tmi?.health==='stale') old.add('TMI');
  else if (!tmi || !['ok','demo'].includes(tmi.health) || tmi.reportGap) missing.add('TMI');
  if (!h.monitored) missing.delete('AADC');
  if ((site.v.closures ?? []).some(note=>note.schedule && !note.scheduleParsed)) missing.add('NOTAM');
  for (const key of old) missing.delete(key);
  const gap = join(
    !h.monitored ? l('Demand off','Demande hors suivi') : '',
    old.size ? l('Stale ','Périmé · ')+[...old].join(', ') : '',
    missing.size ? l('Incomplete ','Incomplet · ')+[...missing].join(', ') : '',
    tmi?.conflict ? l('GDP sources disagree','Divergence GDP') : '',
  );
  const entry = {...base, gap};
  const options:Watch[]=[];
  if (tmi?.health==='ok') {
    for (const notice of tmi.notices) {
      if (notice.icao!==h.id || !inForce(notice) || (tmi.conflict && notice.kind==='GDP')) continue;
      const from=Date.parse(notice.start), until=Date.parse(notice.until);
      if (!(from<end && until>now && until>from)) continue;
      const current = from<=now;
      options.push({...entry, kind:'tmi', level:current?'high':'watch', from:Math.max(from,now), until,
        reason:notice.kind+' '+(current ? l('in effect','en vigueur') : l('scheduled','prévu')),
        source:'ADV '+notice.number+stamp(notice.sent)});
    }
    for (const r of tmi.restrictions) {
      if (r.location!==h.id || !r.timed || r.conditional || !['active','scheduled'].includes(r.phase)) continue;
      const from=Date.parse(r.start), until=Date.parse(r.until);
      if (!(from<end && until>now && until>from)) continue;
      options.push({...entry, kind:'tmi', level:'watch', from:Math.max(from,now), until,
        reason:r.kind+' '+(from<=now ? l('in effect','en vigueur') : l('scheduled','prévu')),
        source:'NOC'+stamp(tmi.report?.sent)});
    }
  }
  if (fresh(site,'NOTAM')) for (const note of site.v.closures ?? []) {
    if (note.kind==='C' || !note.locations.includes(h.id) || note.relation!=='AD' ||
        note.category!=='RWY_CLOSURE' || (note.schedule && !note.scheduleParsed)) continue;
    for (const interval of note.intervals) {
      const from=Date.parse(interval.start), until=interval.end ? Date.parse(interval.end) : 0;
      if (!(from>now && from<end) || interval.end && !(until>from)) continue;
      const subject=note.subjects.filter(s=>s.startsWith('RWY ')).join(', ') || 'RWY';
      const estimate = interval.estEnd || (note.endEst && interval.end===note.end);
      options.push({...entry, kind:'closure', level:'watch', from, until, source:'NOTAM '+note.id+stamp(note.issued),
        reason:subject+l(' CLSD',' fermée')+(estimate?' · EST':'')});
    }
  }
  const issue = currentIssue(site,h,l);
  if (issue) options.push({...entry, kind:'current', level:issue.critical?'high':'watch', reason:issue.reason, source:issue.source});
  const taf = 'TAF '+h.taf;
  const adc = h.updated ? 'AADC '+h.updated : 'AADC '+l('retrieved ','reçu ')+h.fetched;
  if (h.monitored && !old.has('AADC')) for (const w of findWindows(points)) {
    const p = points.find(b=>b.at===w.at)!;
    const conditional = w.kind==='conditional';
    const kind = w.kind==='unknown' ? 'demand' : w.kind;
    const weather = kind!=='demand';
    const driver = weather ? cue(conditional?p.conditional:p.main,conditional) : '';
    options.push({...entry, from:w.from, until:w.until, peak:w.peak,
      level:w.kind==='main'?'high':'watch', kind, conditional,
      source:join(weather ? taf : '', adc.trim()), reason:join(driver, '+'+n(w.peak)+' ARR / 15 min')});
  }
  for (const b of blocks(points,p=>p.missing ? '' : p.hazard ? p.main : p.possible ? p.conditional : '')) {
    if (!b.text) continue;
    const conditional=!b.point.hazard;
    options.push({...entry, kind:'weather', level:'watch', from:b.from, until:b.until,
      source:taf, reason:cue(b.text,conditional), conditional});
  }
  // Prefer a coincident overage to weather alone, including a later quarter
  // in the same forecast. Immediate time-sensitive constraints retain priority.
  const priority = (w:Watch) => w.kind==='tmi' && w.from===now ? 0 : w.kind==='current' && w.level==='high' ? 1 :
    w.kind==='main' || w.kind==='conditional' ? 2 : w.kind==='demand' || w.kind==='tmi' || w.kind==='closure' ? 3 : w.kind==='current' ? 4 : 5;
  if (options.length) return options.sort((a,b)=>rank[a.level]-rank[b.level] ||
    priority(a)-priority(b) || a.from-b.from || (b.peak??0)-(a.peak??0))[0];
  if (gap) return { ...entry, level:'gap', reason:l('Check coverage','Vérifier les sources') };
  return {...entry, level:'low', reason:l('No signal detected','Aucun signal détecté'), source:join(taf,adc)};
}

/** The six-hour watch and shorter NOM list share one severity model.
 * Only live, published rates are used. Each airport contributes one finding. */
export function nationalWatch(impact:Hub[],sites:Site[],now:number,l:L,quarters=horizon):Watch[] {
  const count = Number.isInteger(quarters) && quarters>0 ? Math.min(horizon,quarters) : horizon;
  return impact.map(h=>watchOne(h,sites.find(s=>s.v.icao===h.id),now,l,count))
    .sort((a,b)=>rank[a.level]-rank[b.level] || a.from-b.from || (b.peak??0)-(a.peak??0));
}
