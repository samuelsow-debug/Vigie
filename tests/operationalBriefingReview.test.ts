// Invented operational data. Exercise the decision boundaries independently of
// exact report wording and the live source collector.
import { describe, expect, it } from 'vitest';
import { parseAtis } from '../shared/atis';
import { fields, type Row } from '../shared/cptFields';
import { emptyReviewedOperationalInputs, parseReviewedOperationalInputs } from '../shared/briefingInputs';
import { parseNotam } from '../shared/notam';
import { parseMetar } from '../shared/metar';
import {
  assessAirportOperations, buildOperationalBriefing, operationalReference,
  type OperationalBriefingInput, type OperationalDemand, type OperationalStation,
} from '../shared/operationalBriefing';
import { parseTaf } from '../shared/taf';
import { dayKey } from '../shared/tz';
import { BRIEFING_HUBS, briefingWindow, buildWeatherBriefing, type BriefingHub } from '../shared/weatherBriefing';

const NOW = Date.parse('2026-12-23T12:45:00Z');
const H = 3_600_000, Q = 15 * 60_000;
const iso = (at: number) => new Date(at).toISOString();
const at = (clock: string, date = '2026-12-23') => Date.parse(`${date}T${clock}:00Z`);
const row = (changes: Partial<Row> = {}): Row => ({
  ...Object.fromEntries(fields.map(k => [k, ''])), plan: 'Day plan', mode: 'Parallel',
  fromZ: '1000', untilZ: '2300', aar: '40', dep: '36', arrRwy: '06L', depRwy: '06R', ...changes,
} as Row);
const cpt = (changes: Partial<Row> = {}, dateUTC = '2026-12-23') => ({
  id: 'yyz-plan-' + dateUTC, icao: 'CYYZ', dateUTC, rows: [row(changes)], source: 'CPT.png',
});
const staff = (changes: Record<string, unknown> = {}) => ({
  id: 'tower', icao: 'CYYZ', unit: 'tower', from: iso(at('10:00')), to: iso(at('23:00')),
  available: 6, required: 6, status: 'adequate', aarLimit: null, source: 'Unit report', notes: '', ...changes,
});
const inputs = (staffing: unknown[] = [staff(), staff({ id: 'terminal', unit: 'terminal' })], plans: unknown[] = []) =>
  parseReviewedOperationalInputs({ version: 1, staffing, cpt: plans }, NOW);

function demand(): OperationalDemand {
  return { fetchedAt: iso(NOW), stale: false, data: { icao: 'CYYZ', updated: iso(NOW - 60_000), control: null,
    rates: Array.from({ length: 12 }, (_, i) => ({ start: iso(at('12:00') + i * H), aar: 48 })),
    buckets: Array.from({ length: 48 }, (_, i) => ({ start: iso(at('12:00') + i * Q), total: 8 })),
  } };
}
function station(changes: Partial<OperationalStation> = {}): OperationalStation {
  return { notams: [], notamAvailable: true, notamStale: false, notamFetchedAt: iso(NOW), demand: demand(), ...changes };
}
function fixture(changes: Partial<OperationalBriefingInput> = {}): OperationalBriefingInput {
  return { now: NOW, reference: NOW, planningDay: 'today',
    weather: buildWeatherBriefing({ now: NOW, language: 'en', stations: {} }),
    stations: { CYYZ: station() }, inputs: inputs(), ...changes };
}
function bulletin(text = 'LDG RWY 06L. DEP RWY 06R.', changes: Record<string, unknown> = {}) {
  return { ...parseAtis(`CYYZ ARR ATIS A 1230Z. ${text}`, { station: 'CYYZ', source: 'arinc', retrievedAt: iso(NOW), ref: new Date(NOW) }), ...changes };
}
function notice(text: string, options: { id?: string; qcode?: string; start?: string; end?: string; schedule?: string; airport?: string; kind?: string } = {}) {
  const { id = 'A1000/26', qcode = 'MRLC', start = '2612231300', end = '2612231500', schedule, airport = 'CYYZ', kind = 'N' } = options;
  return parseNotam(`(${id} NOTAM${kind}\nQ) CZYZ/Q${qcode}/IV/NBO/A/000/999/4339N07938W005\nA) ${airport}\nB) ${start}\nC) ${end}\n${schedule ? 'D) ' + schedule + '\n' : ''}E) ${text})`,
    { queriedFor: 'CYYZ', source: 'cfps' })!;
}

describe('operational rate provenance', () => {
  it('withholds the planning limit only during the scheduled airport closure and reports local times', () => {
    const n = notice('AD CLSD FOR MAINT', { qcode: 'FALC', schedule: 'DAILY 1315-1345' });
    const input = fixture({ stations: { CYYZ: station({ notams: [n] }) } });
    const a = assessAirportOperations('CYYZ', input);
    expect(a.capacity.filter(p => p.airportClosed)).toMatchObject([
      { from: at('13:15'), to: at('13:45'), planningCeiling: null, publishedAar: 48 },
    ]);
    expect(a.capacity.filter(p => !p.airportClosed).every(p => p.planningCeiling != null)).toBe(true);
    expect(a.demandComparison.compared).toBe(a.demandComparison.expected - 2);
    expect(buildOperationalBriefing(input).text).toContain('Airport closure notice for 08:15–08:45');
    expect(buildOperationalBriefing({ ...input, weather: { ...input.weather, language: 'fr' } }).text)
      .toContain('Avis de fermeture de l’aérodrome pour 08:15–08:45');
  });
  it('does not treat an aircraft-specific restriction as closure of the airport', () => {
    const n = notice('AD CLSD TO NON-SKED ACFT', { qcode: 'FALC' });
    const input = fixture({ stations: { CYYZ: station({ notams: [n] }) } });
    expect(assessAirportOperations('CYYZ', input).capacity.every(p => p.planningCeiling != null)).toBe(true);
    expect(buildOperationalBriefing(input).text).toContain('restrictions on some flights');
  });
  it('takes the lowest applicable explicit limit, keeps DEP separate and preserves an explicit zero', () => {
    const i = fixture({ inputs: inputs([staff({ aarLimit: 32 }), staff({ id: 'terminal', unit: 'terminal', aarLimit: 28 })], [cpt({ dep: '10' })]) });
    const a = assessAirportOperations('CYYZ', i);
    expect(a.currentAar).toBe(48);
    expect(a.capacity.every(p => p.publishedAar === 48 && p.cptAar === 40 && p.towerLimit === 32 && p.terminalLimit === 28 && p.planningCeiling === 28)).toBe(true);
    i.inputs!.staffing[1].aarLimit = 0;
    expect(assessAirportOperations('CYYZ', i).capacity.every(p => p.planningCeiling === 0)).toBe(true);
  });

  it('does not turn an unstaffed or short-staffed unit into a guessed airport AAR', () => {
    const i = fixture({ inputs: inputs([staff({ available: 0, required: 6, status: 'unavailable' }),
      staff({ id: 'terminal', unit: 'terminal', available: 2, required: 6, status: 'limited' })]) });
    const a = assessAirportOperations('CYYZ', i);
    expect(a.capacity.every(p => p.planningCeiling === 48 && p.needsAssessment)).toBe(true);
    expect(a.capacity.every(p => p.towerLimit === null && p.terminalLimit === null)).toBe(true);
    i.stations.CYYZ!.demand = undefined;
    expect(assessAirportOperations('CYYZ', i).capacity.every(p => p.planningCeiling === null)).toBe(true);
  });

  it('does not use an isolated staffing cap as a complete airport capacity plan', () => {
    const a = assessAirportOperations('CYYZ', fixture({ stations: { CYYZ: station({ demand: undefined }) },
      inputs: inputs([staff({ aarLimit: 20 })]) }));
    expect(a.capacity.every(p => p.towerLimit === 20 && p.planningCeiling === null)).toBe(true);
    expect(a.demandComparison.compared).toBe(0);
  });

  it('does not calculate a percentage reduction for weather or taxiway restrictions', () => {
    const i = fixture({ stations: { CYYZ: station({ notams: [notice('TWY B CLSD.', { qcode: 'MXLC' })] }) } });
    const taf = parseTaf('TAF CYYZ 231140Z 2312/2418 09020G30KT 1SM -SN OVC004', new Date(NOW))!;
    i.weather = buildWeatherBriefing({ now: NOW, language: 'en', stations: { CYYZ: { metar: null, metarSource: null, taf, tafSource: 'awc' } } });
    const a = assessAirportOperations('CYYZ', i);
    expect(a.weatherRisks).toEqual(expect.arrayContaining(['winter', 'low', 'wind']));
    expect(a.capacity.every(p => p.planningCeiling === 48 && p.needsAssessment)).toBe(true);
  });
});

describe('dated planning windows and source freshness', () => {
  it.each([
    ['2026-12-24T02:00:00Z', '2026-12-24'],
    ['2027-11-07T04:30:00Z', '2027-11-08'],
    ['2027-03-14T05:30:00Z', '2027-03-15'],
    ['2027-01-01T02:00:00Z', '2027-01-01'],
  ])('targets the next Toronto calendar day from %s, independent of UTC midnight or DST', (delivery, target) => {
    const reference = operationalReference(Date.parse(delivery), 'tomorrow');
    expect(dayKey(reference, 'local', 'America/Toronto')).toBe(target);
    for (const icao of BRIEFING_HUBS) expect(briefingWindow(icao, reference).date).toBe(target);
  });

  it('never extends today’s AAR, staffing or CPT into tomorrow', () => {
    const reference = operationalReference(NOW, 'tomorrow');
    const a = assessAirportOperations('CYYZ', fixture({ reference, planningDay: 'tomorrow', inputs: inputs(undefined, [cpt()]) }));
    expect(a.from).toBe(at('10:00', '2026-12-24'));
    expect(a.to).toBe(at('23:00', '2026-12-24'));
    expect(a.currentAar).toBe(48); // Current reference is retained as context.
    expect(a.staffing).toEqual([]);
    expect(a.capacity.every(p => p.publishedAar === null && p.cptAar === null && p.planningCeiling === null)).toBe(true);
    expect(a.demandComparison.compared).toBe(0);
    expect(a.lines.join(' ')).toContain('context only');
  });

  it('uses a reviewed next-day CPT at its own date without comparing it to today’s ATIS', () => {
    const reference = operationalReference(NOW, 'tomorrow');
    const a = assessAirportOperations('CYYZ', fixture({ reference, planningDay: 'tomorrow',
      stations: { CYYZ: station({ bulletins: [bulletin('LDG RWY 24R. DEP RWY 23.')] }) },
      inputs: inputs([staff({ from: iso(at('10:00', '2026-12-24')), to: iso(at('23:00', '2026-12-24')), aarLimit: 28 }),
        staff({ id: 'terminal', unit: 'terminal', from: iso(at('10:00', '2026-12-24')), to: iso(at('23:00', '2026-12-24')) })], [cpt({ aar: '32' }, '2026-12-24')]),
    }));
    expect(a.capacity.every(p => p.cptAar === 32 && p.planningCeiling === 28 && !p.cptConflict)).toBe(true);
  });

  it('ends at each hub’s local 18:00, including western UTC rollover, and does not add an overnight tail', () => {
    const reference = operationalReference(NOW, 'tomorrow');
    const expected: Record<BriefingHub, [string, string]> = {
      CYUL: ['2026-12-24T10:00:00.000Z', '2026-12-24T23:00:00.000Z'],
      CYYZ: ['2026-12-24T10:00:00.000Z', '2026-12-24T23:00:00.000Z'],
      CYYC: ['2026-12-24T11:00:00.000Z', '2026-12-25T00:00:00.000Z'],
      CYVR: ['2026-12-24T12:00:00.000Z', '2026-12-25T01:00:00.000Z'],
    };
    for (const icao of BRIEFING_HUBS) {
      const a = assessAirportOperations(icao, fixture({ reference, planningDay: 'tomorrow' }));
      expect([iso(a.from), iso(a.to)]).toEqual(expected[icao]);
      expect(a.capacity.every(p => p.from >= a.from && p.to <= a.to)).toBe(true);
    }
    const ended = assessAirportOperations('CYYZ', fixture({ now: at('23:01') }));
    expect(ended.capacity).toEqual([]);
    expect(ended.demandComparison.expected).toBe(0);
    expect(ended.lines.join(' ')).toMatch(/horizon has ended/);
  });

  it.each(['old-publication', 'old-retrieval', 'future-publication', 'future-retrieval', 'undated', 'refresh-failed', 'wrong-airport'])
  ('excludes unverified AADC values: %s', reason => {
    const d = demand();
    if (reason === 'old-publication') d.data.updated = iso(NOW - 11 * 60_000);
    if (reason === 'old-retrieval') d.fetchedAt = iso(NOW - 11 * 60_000);
    if (reason === 'future-publication') d.data.updated = iso(NOW + 1);
    if (reason === 'future-retrieval') d.fetchedAt = iso(NOW + 1);
    if (reason === 'undated') d.data.updated = null;
    if (reason === 'refresh-failed') d.stale = true;
    if (reason === 'wrong-airport') d.data.icao = 'CYUL';
    const a = assessAirportOperations('CYYZ', fixture({ stations: { CYYZ: station({ demand: d }) } }));
    expect(a.demandFresh).toBe(false);
    expect(a.currentAar).toBeNull();
    expect(a.capacity.every(p => p.publishedAar === null && p.planningCeiling === null)).toBe(true);
    expect(a.demandComparison.compared).toBe(0);
    expect(a.warnings.join(' ')).toMatch(/AADC/);
  });

  it('rejects duplicate or misaligned quarter demand and hourly rates without treating their gaps as zero', () => {
    const d = demand();
    d.data.buckets = [{ start: iso(at('13:00')), total: 10 }, { start: iso(at('13:00')), total: 10 },
      { start: iso(at('13:15') + 1), total: 10 }, { start: iso(at('13:30')), total: 0 }];
    const a = assessAirportOperations('CYYZ', fixture({ stations: { CYYZ: station({ demand: d }) } }));
    expect(a.demandComparison.compared).toBe(1);
    expect(a.demandComparison.above).toBe(0);
    d.data.rates.push({ start: iso(at('13:00')), aar: 48 });
    const b = assessAirportOperations('CYYZ', fixture({ stations: { CYYZ: station({ demand: d }) } }));
    expect(b.capacity.find(p => p.from <= at('13:30') && at('13:30') < p.to)!.planningCeiling).toBeNull();
    expect(b.demandComparison.compared).toBe(0);
  });
});

describe('configuration conflicts and NOTAM periods', () => {
  it('withholds the combined CPT ceiling during a physical closure, including reciprocal and lowercase runway ends', () => {
    const a = assessAirportOperations('CYYZ', fixture({ inputs: inputs(undefined, [cpt({ arrRwy: 'rwy 06l' })]),
      stations: { CYYZ: station({ notams: [notice('RWY 24R/06L CLSD.')] }) } }));
    const during = a.capacity.filter(p => p.from < at('15:00') && p.to > at('13:00'));
    expect(during.every(p => p.cptConflict && p.planningCeiling === null && p.cptAar === 40 && p.publishedAar === 48)).toBe(true);
    expect(a.capacity.find(p => p.from <= at('15:30') && at('15:30') < p.to)!.planningCeiling).toBe(40);
  });

  it('does not mistake holding bays, taxi restrictions or another airport’s closure for a closed CPT runway', () => {
    const notams = [notice('HOLDING BAY RWY 06L CLSD.', { id: 'A1001/26', qcode: 'MULC' }),
      notice('RWY 06L/24R CLSD TO ACFT WITH WINGSPAN ABOVE 52M.', { id: 'A1002/26' }),
      notice('RWY 06L/24R CLSD.', { id: 'A1003/26', airport: 'CYUL' })];
    const a = assessAirportOperations('CYYZ', fixture({ inputs: inputs(undefined, [cpt()]), stations: { CYYZ: station({ notams }) } }));
    expect(a.notams.map(n => n.id)).toEqual(['A1001/26', 'A1002/26']);
    expect(a.capacity.every(p => !p.cptConflict && p.planningCeiling === 40)).toBe(true);
  });

  it('honours cancellations, actual scheduled intervals and resolved or overnight-only closures', () => {
    const notams = [notice('RWY 06L/24R CLSD.'),
      notice('CNL.', { id: 'A1001/26', kind: 'C A1000/26' }),
      notice('TWY B CLSD.', { id: 'A1002/26', qcode: 'MXLC', start: '2612230000', end: '2612252300', schedule: 'DLY 0200-0400' }),
      notice('RWY 06R/24L CLSD.', { id: 'A1003/26', start: '2612230800', end: '2612231000' }),
      notice('TWY C CLSD.', { id: 'A1004/26', qcode: 'MXLC', start: '2612230000', end: '2612252300', schedule: 'DLY 1500-1600' })];
    const a = assessAirportOperations('CYYZ', fixture({ inputs: inputs(undefined, [cpt()]), stations: { CYYZ: station({ notams }) } }));
    expect(a.notams.map(n => n.id)).toEqual(['A1004/26']);
    expect(a.lines.join(' ')).toContain('1500Z–1600Z');
    expect(a.capacity.every(p => !p.cptConflict)).toBe(true);
  });

  it('keeps unparsed schedules and stale NOTAMs as uncertain constraints rather than verified availability', () => {
    const a = assessAirportOperations('CYYZ', fixture({ stations: { CYYZ: station({
      notamStale: true, notams: [notice('RWY 06L/24R CLSD.', { start: '2612230000', end: '2612242300', schedule: 'SR-SS' })],
    }) }, inputs: inputs(undefined, [cpt()]) }));
    expect(a.warnings.join(' ')).toMatch(/NOTAM retrieval missing or stale/);
    expect(a.warnings.join(' ')).toMatch(/possible constraint/);
    expect(a.lines.join(' ')).toContain('schedule uncertain');
    expect(a.capacity.every(p => p.needsAssessment)).toBe(true);
  });

  it('keeps a full runway closure visible when more than five relevant notices require a concise selection', () => {
    const notams = Array.from({ length: 5 }, (_, i) => notice(`TWY ${String.fromCharCode(65 + i)} CLSD.`,
      { id: `A200${i}/26`, qcode: 'MXLC' }));
    notams.push(notice('RWY 06L/24R CLSD.', { id: 'A2005/26' }));
    const a = assessAirportOperations('CYYZ', fixture({ stations: { CYYZ: station({ notams }) } }));
    expect(a.notams).toHaveLength(6);
    expect(a.lines.some(line => line.includes('A2005/26') && line.includes('RWY 06L/24R CLSD'))).toBe(true);
  });

  it('compares current CPT only against a verified current ATIS, including explicitly stated departures', () => {
    const i = fixture({ inputs: inputs(undefined, [cpt({ arrRwy: '06l' })]),
      stations: { CYYZ: station({ bulletins: [bulletin('LDG RWY 06L. DEP RWY 05.')] }) } });
    const a = assessAirportOperations('CYYZ', i);
    expect(a.atisStale).toBe(false);
    expect(a.capacity[0].cptConflict).toBe(true);
    expect(a.capacity[0].planningCeiling).toBeNull();
    i.stations.CYYZ!.bulletins = [bulletin('LDG RWY 06L.')];
    expect(assessAirportOperations('CYYZ', i).capacity[0].cptConflict).toBe(false);
  });

  it.each(['old-broadcast', 'future-broadcast', 'old-retrieval', 'future-retrieval', 'undated-retrieval'])
  ('does not use %s ATIS to invalidate a dated plan', reason => {
    const b = bulletin('LDG RWY 24R. DEP RWY 23.', { source: 'custom' });
    if (reason === 'old-broadcast') b.broadcastTime = iso(NOW - 91 * 60_000);
    if (reason === 'future-broadcast') b.broadcastTime = iso(NOW + 5 * 60_000);
    if (reason === 'old-retrieval') b.retrievedAt = iso(NOW - 91 * 60_000);
    if (reason === 'future-retrieval') b.retrievedAt = iso(NOW + 1);
    if (reason === 'undated-retrieval') b.retrievedAt = '';
    const a = assessAirportOperations('CYYZ', fixture({ inputs: inputs(undefined, [cpt()]), stations: { CYYZ: station({ bulletins: [b] }) } }));
    expect(a.atisStale).toBe(true);
    expect(a.capacity.every(p => !p.cptConflict && p.planningCeiling === 40)).toBe(true);
  });
});

describe('operational coverage and report meaning', () => {
  it('recognizes complete staffing coverage across adjacent records with equal limits', () => {
    const a = assessAirportOperations('CYYZ', fixture({ inputs: inputs([
      staff({ to: iso(at('14:00')) }), staff({ id: 'tower-later', from: iso(at('14:00')) }),
      staff({ id: 'terminal', unit: 'terminal', to: iso(at('16:00')) }),
      staff({ id: 'terminal-later', unit: 'terminal', from: iso(at('16:00')) }),
    ]) }));
    expect(a.warnings.join(' ')).not.toContain('staffing coverage is incomplete');
  });

  it('flags real staffing gaps and does not extend a limit across an uncovered interval', () => {
    const a = assessAirportOperations('CYYZ', fixture({ inputs: inputs([
      staff({ to: iso(at('14:00')), aarLimit: 30 }), staff({ id: 'tower-later', from: iso(at('15:00')), aarLimit: 30 }),
      staff({ id: 'terminal', unit: 'terminal' }),
    ]) }));
    expect(a.warnings.join(' ')).toContain('staffing coverage is incomplete');
    const gap = a.capacity.find(p => p.from <= at('14:30') && at('14:30') < p.to)!;
    expect(gap.towerLimit).toBeNull();
    expect(gap.planningCeiling).toBe(48);
    expect(gap.needsAssessment).toBe(true);
  });

  it('reports partial YYZ CPT coverage without extending its rate through the gap', () => {
    const a = assessAirportOperations('CYYZ', fixture({ inputs: inputs(undefined, [cpt({ fromZ: '1300', untilZ: '1400' })]) }));
    const gap = a.capacity.find(p => p.from <= at('14:30') && at('14:30') < p.to)!;
    expect(gap.cptAar).toBeNull();
    expect(gap.planningCeiling).toBe(48);
    expect(a.warnings.join(' ')).toMatch(/CPT.*(?:incomplete|gap|cover)/i);
  });

  it('prorates an explicit intra-quarter rate change and never invents a delay or TMI', () => {
    const d = demand();
    d.data.buckets = [{ start: iso(at('13:00')), total: 8 }];
    const plans = [{ ...cpt(), rows: [row({ fromZ: '1300', untilZ: '1305', aar: '12' }), row({ fromZ: '1305', untilZ: '1400', aar: '24' })] }];
    const a = assessAirportOperations('CYYZ', fixture({ inputs: inputs(undefined, plans), stations: { CYYZ: station({ demand: d }) } }));
    expect(a.demandComparison.compared).toBe(1);
    expect(a.demandComparison.peak).toEqual({ at: at('13:00'), demand: 8, capacity: 5 });
    expect(a.lines.join(' ')).toContain('no delay or TMI is inferred');
  });

  it('preserves conditional weather language and data gaps in English and French', () => {
    for (const language of ['en', 'fr'] as const) {
      const taf = parseTaf('TAF CYYZ 231140Z 2312/2418 09005KT P6SM SCT050 PROB30 TEMPO 2313/2316 1/2SM FZFG VV002', new Date(NOW))!;
      const weather = buildWeatherBriefing({ now: NOW, language, stations: { CYYZ: { metar: null, metarSource: null, taf, tafSource: 'awc' } } });
      const result = buildOperationalBriefing(fixture({ weather, inputs: emptyReviewedOperationalInputs(), stations: {} }));
      expect(result.airports.map(a => a.icao)).toEqual([...BRIEFING_HUBS]);
      expect(result.text).toContain(language === 'en' ? '30% chance of a temporary change to' : 'PROB30 TEMPO');
      if (language === 'en') expect(result.text).not.toMatch(/\b(?:TEMPO|PROB30|FZFG|BECMG|IFR|VFR)\b/);
      expect(result.backgroundText).toContain('30%');
      expect(result.backgroundText).toContain(language === 'en' ? 'no automatic percentage reduction' : 'aucune réduction automatique en pourcentage');
      expect(result.warnings.some(w => w.includes(language === 'en' ? 'AADC rates/demand unavailable' : 'Taux/demande AADC'))).toBe(true);
    }
  });
});

describe('concise posted operational briefings', () => {
  const hub = (text: string, icao = 'CYYZ') => text.split(`\n${icao}\n`)[1]?.split('\n\n')[0] ?? '';

  it('posts only weather, expected AAR and demand/capacity while retaining detailed evidence in the background', () => {
    const notams = Array.from({ length: 6 }, (_, i) => notice(`TWY ${String.fromCharCode(65 + i)} CLSD.`,
      { id: `A200${i}/26`, qcode: 'MXLC' }));
    const result = buildOperationalBriefing(fixture({ inputs: inputs([staff({ aarLimit: 30 }), staff({ id: 'terminal', unit: 'terminal' })]),
      stations: { CYYZ: station({ notams }) } }));
    expect(result.text.match(/^• /gm)).toHaveLength(12);
    for (const icao of BRIEFING_HUBS) {
      expect(hub(result.text, icao).split('\n').map(line => line.split(' — ')[0])).toEqual([
        '• Weather', '• Arrival rate', '• Demand',
      ]);
    }
    expect(result.text).not.toMatch(/A200\d\/26|NOTAM A|available\/required|Capacity interpretation|Sources:/);
    expect(hub(result.text)).toContain('taxiway restrictions');
    expect(hub(result.text)).toContain('Up to 30 arrivals per hour');
    expect(hub(result.text)).toContain('tower staffing limit');
    expect(result.backgroundText).toContain('A2000/26');
    expect(result.backgroundText).toContain('available/required');
    expect(result.operationalSources?.find(s => s.kind === 'NOTAM')?.raw).toContain('A2005/26');
  });

  it('keeps an explicit zero and the limiting unit while preserving published AAR in supporting analysis', () => {
    const result = buildOperationalBriefing(fixture({ inputs: inputs([
      staff({ aarLimit: 32 }), staff({ id: 'terminal', unit: 'terminal', aarLimit: 0 }),
    ], [cpt({ dep: '10' })]) }));
    expect(hub(result.text)).toContain('The arrival limit is zero');
    expect(hub(result.text)).toContain('terminal staffing limit');
    expect(hub(result.text)).not.toContain('10 arrivals per hour');
    expect(result.backgroundText).toContain('Published AAR: 48/h');
    expect(result.backgroundText).toContain('CPT 40');
    expect(result.backgroundText).toContain('TERM ≤0');
  });

  it('identifies the uncertain CPT conflict interval instead of posting its rate as usable', () => {
    const result = buildOperationalBriefing(fixture({ inputs: inputs(undefined, [cpt()]),
      stations: { CYYZ: station({ notams: [notice('RWY 06L/24R CLSD.')] }) } }));
    const text = hub(result.text);
    expect(text).toContain('unconfirmed from 08:00 to 10:00');
    expect(text).toContain('a mismatch between the capacity plan and the runway configuration');
    expect(text).toContain('Up to 40 arrivals per hour from 10:00 to 18:00 (capacity plan)');
    expect(text).not.toContain('Up to 40 arrivals per hour from 08:00 to 10:00');
  });

  it('does not present today’s current rate as tomorrow’s expected AAR', () => {
    const reference = operationalReference(NOW, 'tomorrow');
    const weather = buildWeatherBriefing({ now: NOW, scheduledFor: reference, language: 'en', stations: {} });
    const result = buildOperationalBriefing(fixture({ reference, planningDay: 'tomorrow', weather, inputs: inputs(undefined, [cpt()]) }));
    expect(hub(result.text)).toContain('Arrival rate — No arrival rate is confirmed for this period');
    expect(hub(result.text)).toContain('not enough information to compare demand with capacity');
    expect(hub(result.text)).not.toContain('48/h');
    expect(result.backgroundText).toContain('Published AAR: 48/h');
  });

  it('limits no-excess language to evaluated periods and exposes partial or unavailable coverage', () => {
    const d = demand();
    d.data.buckets = [{ start: iso(at('13:00')), total: 8 }];
    const partial = buildOperationalBriefing(fixture({ stations: { CYYZ: station({ demand: d }) } }));
    expect(hub(partial.text)).toContain('Demand is within the planned limit for the one 15-minute period');
    expect(hub(partial.text)).toContain('Data cover only 1 of 41 periods');
    d.data.buckets = [];
    const missing = buildOperationalBriefing(fixture({ stations: { CYYZ: station({ demand: d }) } }));
    expect(hub(missing.text)).toContain('not enough information to compare demand with capacity');
    expect(hub(missing.text)).not.toContain('Demand is within');
    expect(hub(missing.text)).not.toMatch(/balanced|within capacity/i);
  });

  it('distinguishes a final incomplete quarter from an ended daytime horizon', () => {
    const result = buildOperationalBriefing(fixture({ now: at('22:55') })); // 17:55 local at CYYZ.
    const demandLine = hub(result.text).split('\n').find(line => line.startsWith('• Demand —'))!;
    expect(demandLine).toMatch(/no complete 15-minute period/i);
    expect(demandLine).not.toContain('ended');
  });

  it('shows the largest comparable quarter-hour imbalance without inventing delays', () => {
    const d = demand();
    d.data.buckets = [{ start: iso(at('13:00')), total: 15 }, { start: iso(at('13:15')), total: 20 }];
    const result = buildOperationalBriefing(fixture({ stations: { CYYZ: station({ demand: d }) } }));
    expect(hub(result.text)).toContain('Demand exceeds the planned limit in 2 of 2');
    expect(hub(result.text)).toContain('starting at 08:00');
    expect(hub(result.text)).toContain('08:15 to 08:30, with 20 arrivals expected against a planned limit of 12');
    expect(hub(result.text)).not.toMatch(/\bGDP\b|\bAPREQ\b|\bEDCT\b|\d+[- ]minute delay/);
  });

  it('keeps a routine four-hub briefing short despite detailed source material', () => {
    const weather = buildWeatherBriefing({ now: NOW, language: 'en', stations: Object.fromEntries(BRIEFING_HUBS.map(icao => [icao, {
      metar: parseMetar(`${icao} 231200Z 24005KT P6SM SCT050 00/M04 A3000`, new Date(NOW)), metarSource: 'awc',
      taf: parseTaf(`TAF ${icao} 231140Z 2312/2418 24005KT P6SM SCT050`, new Date(NOW)), tafSource: 'awc',
    }])) });
    const result = buildOperationalBriefing(fixture({ weather }));
    expect(result.text.trim().split(/\s+/).length).toBeLessThan(450);
    expect(result.backgroundText!.length).toBeGreaterThan(result.text.length);
  });
});

describe('partial runway closures in the briefing', () => {
  it('lists a partial closure ahead of lesser notices instead of dropping it past the eight shown', () => {
    const others = Array.from({ length: 9 }, (_, k) => notice('RWY 15L/33R CLSD TO LDG.', { id: `A20${k}0/26`, start: '2612231200' }));
    const partial = notice('RWY 05/23 FIRST 1000FT CLSD.', { id: 'A3000/26' });
    expect(partial.category).toBe('RWY_PARTIAL');
    const a = assessAirportOperations('CYYZ', fixture({ stations: { CYYZ: station({ notams: [...others, partial] }) } }));
    expect(a.notams[0].id).toBe('A3000/26');
  });
});
