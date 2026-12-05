// NAV CANADA bilingual occurrence form → emergency email fields (1.42). Invented occurrences.
import { describe, expect, it } from 'vitest';
import { emergencyMail, emptyEmerMail } from '../shared/mail';
import { declarationFrom, emerFromOccurrence, natureFrom, parseOccurrence } from '../shared/occurrence';

const FORM = [
  'Submitted by / Soumis par: someone@example.com',
  'Event Description or Title / Description ou titre de l’événement: test',
  'FIR: Moncton',
  'Unit(s) / Unité(s): ["High Specialty", "Halifax Tower"]',
  'Event Type / Type d’événement: Medical Emergency - Cockpit Crew',
  'Location of Incident / Lieu de l’Incident: YHZ',
  'Time / Heure (zulu): 00:30',
  'Aircraft Ident/Civil Reg / Identification d’aéronef: TST924',
  'Aircraft Type / Type d’aéronef: B789',
  'Aircraft Details / Détails sur l’aéronef: Emergency services arranged by airline.',
  'Flight Rules / Règles de vol: IFR',
  'Phase of Flight / Phase de vol: Enroute',
  'Impact to Other Aircraft / Incidence sur un autre aéronef?: No',
  'Departure Aerodrome / Aérodrome de départ: MMUN',
  'Planned Destination / Aérodrome de destination prévu: EGCC',
  'Diversion? / Déroutement?: Yes',
  'Diversion - New Destination / Aérodrome de déroutement: CYHZ',
  'Aircraft Landed without Further Incident? / L’aéronef a-t-il atterri sans encombre?: Yes',
  'Time of Landing / Heure de l’atterrissage (zulu): 0112',
  'Injuries / Blessures: No',
  'Damage to Aircraft or Infrastructure / Dommages: None',
  'Actions Taken to Date / Mesures prises: ["Contacted ODM", "JRCC Halifax advised"]',
  'Other Details / Autres détails: TST924 declared a MAYDAY due to a sick crew member.',
].join('\n');

describe('occurrence form import', () => {
  it('reads every field of the bilingual form ("Label / Libellé: value")', () => {
    const o = parseOccurrence(FORM);
    expect(o).toMatchObject({ fir: 'Moncton', units: 'High Specialty, Halifax Tower', eventType: 'Medical Emergency - Cockpit Crew', location: 'YHZ', time: '00:30', ident: 'TST924', acType: 'B789',
      rules: 'IFR', phase: 'Enroute', impactOther: 'No', dep: 'MMUN', dest: 'EGCC', diversion: 'Yes', divDest: 'CYHZ', noFurther: 'Yes', ldgTime: '0112', injuries: 'No', damage: 'None' });
    expect(Object.keys(o)).toHaveLength(23);
  });
  it('turns it into the email: MAYDAY from the details, diversion, crew medical, airline EMS, ODM and JRCC notified', () => {
    const p = emerFromOccurrence(parseOccurrence(FORM));
    expect(p).toMatchObject({ cs: 'TST924', type: 'B789', orig: 'MMUN', dest: 'EGCC', decl: 'mayday', outcome: 'divert', divert: 'CYHZ', time: '0030', land: '0112', how: 'without further incident',
      nature: 'a medical emergency involving a crew member', services: 'Emergency services were arranged by the airline.', notified: ['ODM', 'JRCC Halifax'] });
    expect(p.impact).toBeUndefined();
    const d = emergencyMail({ ...emptyEmerMail(), ...p }, 'Good evening');
    expect(d.body).toBe('Good evening,\n\nTST924 (B789) MMUN–EGCC declared a MAYDAY at 0030Z due to a medical emergency involving a crew member. The aircraft diverted to CYHZ, landing without further incident at 0112Z. Emergency services were arranged by the airline. No operational impact.\n\nThe ODM and JRCC Halifax were notified. AVOPs advised.');
    expect(p.occ!.map(([k]) => k)).toContain('Other details');
  });
  it('French labels, label on one line and value on the next, tab-separated', () => {
    const fr = 'Identification d’aéronef\nTST1\nType d’aéronef\tDH8D\nAérodrome de départ : CYQB\nAérodrome de destination prévu : CYUL\nHeure (zulu) : 1445\nDéroutement? : Non\nAutres détails : PAN PAN, perte d’instruments';
    const o = parseOccurrence(fr);
    expect(o).toMatchObject({ ident: 'TST1', acType: 'DH8D', dep: 'CYQB', dest: 'CYUL', time: '1445', diversion: 'Non' });
    const p = emerFromOccurrence(o);
    expect(p).toMatchObject({ decl: 'panpan', outcome: 'continue' });
  });
  it('return when the diversion aerodrome is the departure; damage, injuries and impact on others go to the impact line', () => {
    const p = emerFromOccurrence(parseOccurrence('Aircraft Ident: TST2\nDeparture Aerodrome: CYVR\nPlanned Destination: KSAN\nDiversion?: Yes\nDiversion - New Destination: CYVR\nInjuries: Yes\nDamage to Aircraft or Infrastructure: Aircraft\nDamage Details: Tire damage on the left main gear\nImpact to Other Aircraft?: Yes\nImpact Details: Two arrivals held for 10 minutes'));
    expect(p.outcome).toBe('return');
    expect(p.impact).toBe('Two arrivals held for 10 minutes. Tire damage on the left main gear. Injuries were reported');
  });
  it('declaration and nature wording', () => {
    expect(['MAYDAY declared', 'pan-pan', 'advised minimum fuel', 'aircraft crashed', 'accident', 'declared emergency'].map(declarationFrom)).toEqual(['mayday', 'panpan', 'minfuel', 'crash', 'crash', 'emergency']);
    expect(['Medical Emergency - Passenger', 'Smoke/Fumes', 'Landing gear', 'Engine failure', ''].map(natureFrom)).toEqual(['a medical emergency on board', 'smoke in the cockpit', 'a landing gear issue', 'an engine issue', '']);
    const c = emerFromOccurrence(parseOccurrence('Aircraft Ident: CFTST\nOther Details: aircraft crashed short of the runway'));
    expect(c).toMatchObject({ decl: 'crash', outcome: 'crash', services: 'Emergency services are on site.' });
    expect(emerFromOccurrence(parseOccurrence('Aircraft Ident: CGTST\nOther Details: forced landing in a field')).outcome).toBe('forced');
  });
  it('nothing recognised in unrelated text', () => {
    expect(parseOccurrence('Hello,\nplease see below.\nThanks')).toEqual({});
  });
});
