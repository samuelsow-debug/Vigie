// NAV CANADA bilingual occurrence form, pasted as text → the emergency email's fields (1.42). The form arrives as
// "Label / Libellé: value" lines, or as a label line followed by its value (copied from a web form or an email);
// English and French labels are both recognised. What the email does not use is kept for reference.
import { emptyEmerMail, NOTIFIED, type Declaration, type EmerMail, type Outcome } from './mail';

export type OccKey = 'submittedBy' | 'title' | 'fir' | 'units' | 'eventType' | 'emergDetails' | 'location' | 'time' | 'ident' | 'acType' | 'acDetails'
  | 'rules' | 'phase' | 'approach' | 'runway' | 'impactOther' | 'impactDetails' | 'dep' | 'dest' | 'diversion' | 'divDest' | 'noFurther' | 'ldgTime'
  | 'injuries' | 'damage' | 'damageDetails' | 'actions' | 'other';

/** Labels, most specific first (a label is matched when the line's label contains one of these, accents ignored). */
const LABELS: Array<[OccKey, string[]]> = [
  ['divDest', ['diversion - new', 'new destination', 'aerodrome de deroutement']],
  ['ldgTime', ['time of landing', 'heure de l atterrissage', 'heure d atterrissage']],
  ['noFurther', ['without further incident', 'sans encombre', 'sans autre incident']],
  ['submittedBy', ['submitted by', 'soumis par']],
  ['title', ['event description', 'event title', 'titre de l']],
  ['emergDetails', ['a/c emergency details', 'aircraft emergency details', 'etat d urgence']],
  ['eventType', ['event type', 'type d evenement']],
  ['units', ['unit(s)', 'unite(s)', 'units', 'unites']],
  ['location', ['location of incident', 'location', 'lieu de l']],
  ['ident', ['aircraft ident', 'civil reg', 'identification d']],
  ['acType', ['aircraft type', 'type d aeronef']],
  ['acDetails', ['aircraft details', 'details sur l aeronef']],
  ['rules', ['flight rules', 'regles de vol']],
  ['phase', ['phase of flight', 'phase de vol']],
  ['approach', ['approach used', 'approche utilis']],
  ['runway', ['runway', 'piste']],
  ['impactOther', ['impact to other aircraft', 'incidence sur un autre']],
  ['impactDetails', ['impact details', 'details de l incidence']],
  ['dep', ['departure aerodrome', 'aerodrome de depart', 'departure']],
  ['dest', ['planned destination', 'destination prevu', 'destination']],
  ['diversion', ['diversion', 'deroutement']],
  ['injuries', ['injuries', 'blessures']],
  ['damageDetails', ['damage details', 'details des dommages']],
  ['damage', ['damage to aircraft', 'dommages']],
  ['actions', ['actions taken', 'mesures prises']],
  ['other', ['other details', 'autres details']],
  ['fir', ['fir']],
  ['time', ['time', 'heure']],
];
export const OCC_LABELS: Record<OccKey, string> = {
  submittedBy: 'Submitted by', title: 'Event title', fir: 'FIR', units: 'Unit(s)', eventType: 'Event type', emergDetails: 'A/C emergency details', location: 'Location',
  time: 'Time (Z)', ident: 'Aircraft ident', acType: 'Aircraft type', acDetails: 'Aircraft details', rules: 'Flight rules', phase: 'Phase of flight', approach: 'Approach used',
  runway: 'Runway', impactOther: 'Impact to other aircraft', impactDetails: 'Impact details', dep: 'Departure', dest: 'Planned destination', diversion: 'Diversion',
  divDest: 'Diversion aerodrome', noFurther: 'Landed without further incident', ldgTime: 'Time of landing (Z)', injuries: 'Injuries', damage: 'Damage', damageDetails: 'Damage details',
  actions: 'Actions taken', other: 'Other details',
};

const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[’'`]/g, ' ').replace(/\s+/g, ' ').trim();
function keyOf(label: string): OccKey | null {
  const l = fold(label).replace(/[?:*]+$/, '').trim();
  if (!l || l.length > 120) return null;
  for (const [k, keys] of LABELS) if (keys.some(x => (x === 'fir' ? /(^|[\s/])fir([\s/]|$)/.test(l) : l.includes(x)))) return k;
  return null;
}
/** ["High Specialty", "Other"] → High Specialty, Other; quotes and brackets of web-form exports removed. */
const clean = (v: string) => v.trim().replace(/^\[|\]$/g, '').replace(/"\s*,\s*"/g, ', ').replace(/^["']|["']$/g, '').trim();

/** Fields found in a pasted occurrence form (the first value of each label wins). */
export function parseOccurrence(text: string): Partial<Record<OccKey, string>> {
  const out: Partial<Record<OccKey, string>> = {};
  const lines = text.split(/\r?\n/).map(l => l.replace(/^[\s•\-*·]+/, '').trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    // "Label: value", "Label<TAB>value", or a label alone with its value on the next line
    let label = '', val = '';
    const tab = line.indexOf('\t');
    const colon = line.search(/:(?!\d)/); // not the colon of a time such as 19:00
    if (tab > 0) { label = line.slice(0, tab); val = line.slice(tab + 1); }
    else if (colon > 0) { label = line.slice(0, colon); val = line.slice(colon + 1); }
    else label = line;
    const k = keyOf(label);
    if (!k) continue;
    val = clean(val);
    if (!val) {
      const next = lines.slice(i + 1).find(Boolean) ?? '';
      if (next && !keyOf(next.split(/:(?!\d)|\t/)[0])) { val = clean(next); i = lines.indexOf(next, i + 1); }
    }
    if (val && out[k] == null) out[k] = val;
  }
  return out;
}

const yes = (v?: string) => /^(y|yes|o|oui|true)\b/i.test((v ?? '').trim());
const no = (v?: string) => /^(n|no|non|none|aucun|false)\b/i.test((v ?? '').trim());
const icao = (v?: string) => { const m = (v ?? '').toUpperCase().match(/\b[A-Z]{4}\b|\b[A-Z0-9]{3,4}\b/); return m ? m[0] : ''; };
const digits = (v?: string) => (v ?? '').replace(/\D/g, '').slice(0, 4);
/** "Medical Emergency - Cockpit Crew" → the nature as a noun phrase for "due to …". */
export function natureFrom(eventType: string): string {
  const e = fold(eventType);
  if (!e) return '';
  if (/medical/.test(e)) return /crew|cockpit|pilot|equipage/.test(e) ? 'a medical emergency involving a crew member' : 'a medical emergency on board';
  if (/smoke|fumee/.test(e)) return 'smoke in the cockpit';
  if (/odou?r|smell|odeur/.test(e)) return 'an odour in the cockpit';
  if (/fuel|carburant/.test(e)) return 'a fuel issue';
  if (/gear|train/.test(e)) return 'a landing gear issue';
  if (/hydraul/.test(e)) return 'a hydraulic issue';
  if (/engine|moteur/.test(e)) return 'an engine issue';
  if (/pressur/.test(e)) return 'a pressurization issue';
  if (/bird|oiseau/.test(e)) return 'a bird strike';
  if (/windshield|windscreen|pare-brise/.test(e)) return 'a cracked windshield';
  if (/flight control|commandes/.test(e)) return 'a flight control issue';
  return eventType.trim().replace(/^./, c => c.toLowerCase());
}
/** MAYDAY, PAN PAN, minimum fuel or crash, as written anywhere in the form; else a plain emergency. */
export function declarationFrom(text: string): Declaration {
  const t = fold(text);
  if (/\b(crash|crashed|accident|ecrase)/.test(t)) return 'crash';
  if (/\bmayday\b/.test(t)) return 'mayday';
  if (/\bpan[\s-]?pan\b/.test(t)) return 'panpan';
  if (/minimum fuel|min fuel|carburant minimum/.test(t)) return 'minfuel';
  return 'emergency';
}

/** The email fields an occurrence form gives (to merge over the current draft), and what is kept for reference. */
export function emerFromOccurrence(o: Partial<Record<OccKey, string>>, cur: EmerMail = emptyEmerMail()): Partial<EmerMail> {
  const all = [o.other, o.eventType, o.emergDetails, o.title].filter(Boolean).join(' ');
  const decl = declarationFrom(all);
  const dep = icao(o.dep), dest = icao(o.dest), divDest = icao(o.divDest);
  const forced = /forced landing|atterrissage force/.test(fold(all));
  const outcome: Outcome = decl === 'crash' ? 'crash' : forced ? 'forced' : yes(o.diversion) || divDest ? (divDest && divDest === dep ? 'return' : 'divert') : dep && dest && dep === dest ? 'return' : 'continue';
  const p: Partial<EmerMail> = { decl, outcome };
  if (o.ident) p.cs = o.ident.toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (o.acType) p.type = icao(o.acType) || o.acType.toUpperCase();
  if (dep) p.orig = dep;
  if (dest) p.dest = dest;
  if (divDest && outcome === 'divert') p.divert = divDest;
  if (digits(o.time)) p.time = digits(o.time);
  if (digits(o.ldgTime) && outcome !== 'crash') p.land = digits(o.ldgTime);
  const rw = (o.runway ?? '').toUpperCase().match(/\b\d{2}[LRC]?\b/) ?? (o.approach ?? '').toUpperCase().match(/\b\d{2}[LRC]?\b/);
  if (rw) p.rwy = rw[0];
  if (yes(o.noFurther)) p.how = 'without further incident';
  const nature = natureFrom(o.eventType ?? '');
  if (nature && !cur.nature) p.nature = nature;
  if (o.acDetails && !cur.services) {
    const d = o.acDetails.trim();
    p.services = /emergency services|ems|arff|ambulance|paramedic/i.test(d) && /airline/i.test(d) && /arrang/i.test(d) ? 'Emergency services were arranged by the airline.' : d;
  }
  if (decl === 'crash' && !p.services && !cur.services) p.services = 'Emergency services are on site.';
  // impact: other aircraft, damage, injuries
  const impact: string[] = [];
  if (yes(o.impactOther) && o.impactDetails) impact.push(o.impactDetails.trim());
  if (o.damage && !no(o.damage)) impact.push(o.damageDetails?.trim() || `Damage was reported (${o.damage.trim().toLowerCase()}).`);
  if (yes(o.injuries)) impact.push('Injuries were reported.');
  if (impact.length && !cur.impact) p.impact = impact.map(x => x.replace(/[.\s]+$/, '')).join('. ');
  // notifications named in "actions taken"
  const acts = fold(o.actions ?? '');
  const notified = new Set(cur.notified);
  if (/\bodm\b/.test(acts)) notified.add('ODM');
  for (const n of NOTIFIED) if (/^JRCC /.test(n) && acts.includes(fold(n))) notified.add(n);
  if (/\btsb\b|\bbst\b/.test(acts)) notified.add('TSB');
  if (/transport canada|transports canada/.test(acts)) notified.add('Transport Canada');
  p.notified = NOTIFIED.filter(n => notified.has(n));
  p.occ = (Object.keys(OCC_LABELS) as OccKey[]).filter(k => o[k]).map(k => [OCC_LABELS[k], o[k]!] as [string, string]);
  return p;
}
