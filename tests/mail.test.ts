import { describe, expect, it } from 'vitest';
import {
  andList, dateTag, emergencyMail, emptyEmerMail, mailtoLink, emptyGdpMail, emptyHubSection, gdpFromModel, gdpMail, greetingFor,
  hubHtml, hubMail, notation, sessionFor, zulu, type EmerMail, type GdpMail, type HubMail,
} from '../shared/mail';

const gdp = (p: Partial<GdpMail>) => ({ ...emptyGdpMail(), ...p });
const emer = (p: Partial<EmerMail>) => ({ ...emptyEmerMail(), ...p });

describe('helpers', () => {
  it('reads Zulu times as typed', () => {
    expect(zulu('1900')).toBe('1900');
    expect(zulu('19:00')).toBe('1900');
    expect(zulu('19')).toBe('1900');
    expect(zulu('930')).toBe('0930');
    expect(zulu('')).toBe('');
    expect(zulu('2460')).toBeNull();
    expect(zulu('12345')).toBeNull();
  });
  it('joins lists without an Oxford comma', () => {
    expect(andList(['a'])).toBe('a');
    expect(andList(['a', 'b'])).toBe('a and b');
    expect(andList(['a', 'b', 'c'])).toBe('a, b and c');
  });
  it('greets by local hour', () => {
    expect([greetingFor(7), greetingFor(12), greetingFor(16), greetingFor(17), greetingFor(23)]).toEqual(['Good morning', 'Good afternoon', 'Good afternoon', 'Good evening', 'Good evening']);
  });
  it('picks the call from the time of drafting and formats the date', () => {
    expect(sessionFor(8 * 60)).toBe('East – Morning Operations');
    expect(sessionFor(11 * 60)).toBe('West – Morning Operations');
    expect(sessionFor(15 * 60 + 30)).toBe('Hub Operations');
    expect(sessionFor(20 * 60)).toBe('Strategic Planning Webinar');
    expect(dateTag('2026-12-03')).toBe('03DEC26');
  });
});

describe('GDP notification (NOC approved examples)', () => {
  it('segmented rate — CYUL Tier 2, 22 then 26', () => {
    const d = gdpMail(gdp({ apt: 'cyul', tier: '2', reasons: ['volume', 'construction', 'staffing'], from: '1900', to: '2359', rate: '22', changes: [{ at: '2000', rate: '26' }], delay: '33' }), 'Good afternoon');
    expect(d.subject).toBe('CYUL GDP Tier 2 – 1900-2359z');
    expect(d.body).toBe('Good afternoon,\n\nDue to construction, staffing and volume, CYUL issued a GDP Tier 2 from 1900-2359z with a program rate of 22 for the first hour (1900-1959z), then 26 thereafter.\nAverage delays of 33 minutes advertised.');
    expect(d.missing).toEqual([]);
  });
  it('single rate — CYUL Tier 2, 26', () => {
    const d = gdpMail(gdp({ apt: 'CYUL', tier: 'Tier 2', reasons: ['construction', 'volume'], from: '1930', to: '2159', rate: '26', delay: '23' }), 'Good afternoon');
    expect(d.body).toBe('Good afternoon,\n\nDue to construction and volume, CYUL issued a GDP Tier 2 from 1930-2159z with a program rate of 26.\nAverage delays of 23 minutes advertised.');
  });
  it('three segments, across midnight, and typed reasons', () => {
    const d = gdpMail(gdp({ apt: 'CYYZ', tier: '1', reasons: ['weather'], other: 'LLWS', from: '2300', to: '0359', rate: '40', changes: [{ at: '0300', rate: '50' }, { at: '0100', rate: '44' }], delay: '61' }), 'Hello');
    expect(d.body).toContain('Due to weather and llws, CYYZ issued a GDP Tier 1 from 2300-0359z with a program rate of 40 for the first two hours (2300-0059z), 44 from 0100-0259z, then 50 thereafter.');
  });
  it('marks what is missing and what is not a time', () => {
    const d = gdpMail(gdp({ from: '25', changes: [{ at: '99', rate: '30' }] }), 'Hello');
    expect(d.missing).toEqual(['apt', 'tier', 'from', 'to', 'rate', 'delay']);
    expect(d.bad).toEqual(['from', 'chg0']);
    expect(d.subject).toBe('[ICAO] GDP Tier [n] – [xxxx]-[xxxx]z');
  });
  it('takes the GDP model program', () => {
    const m = gdpFromModel('CYUL', { start: '2026-12-03T19:00:00.000Z', end: '2026-12-04T00:00:00.000Z', rate: 26, byHour: { '2026-12-03T19:00:00.000Z': 22, '2026-12-03T22:00:00.000Z': 30 }, tier: 'Tier 2' });
    expect(m).toEqual({ kind: 'gdp', apt: 'CYUL', from: '1900', to: '2359', rate: '22', changes: [{ at: '2000', rate: '26' }, { at: '2200', rate: '30' }, { at: '2300', rate: '26' }], tier: '2' });
    // a program from 1915 to 2330: the 1900 hour's rate applies from 1915, changes on the clock hours
    const p = gdpFromModel('CYUL', { start: '2026-12-03T19:15:00.000Z', end: '2026-12-03T23:30:00.000Z', rate: 26, byHour: { '2026-12-03T19:00:00.000Z': 22, '2026-12-03T22:00:00.000Z': 30 }, tier: 'Tier 2' });
    expect(p).toMatchObject({ from: '1915', to: '2329', rate: '22', changes: [{ at: '2000', rate: '26' }, { at: '2200', rate: '30' }, { at: '2300', rate: '26' }] });
  });
  it('carries the advertised average delay when the program came from an advisory (1.55)', () => {
    const prog = { start: '2026-12-03T19:00:00.000Z', end: '2026-12-03T22:00:00.000Z', rate: 30, byHour: {}, tier: 'Tier 1' };
    expect(gdpFromModel('CYYZ', prog, 37.6)).toMatchObject({ apt: 'CYYZ', from: '1900', to: '2159', rate: '30', tier: '1', delay: '38' });
    expect('delay' in gdpFromModel('CYYZ', prog)).toBe(false);          // unknown: the field typed by hand is left alone
    expect('delay' in gdpFromModel('CYYZ', prog, null)).toBe(false);
  });
});

describe('GS notification', () => {
  it('flights captured in place of rate and delay', () => {
    const d = gdpMail(gdp({ kind: 'gs', apt: 'CYUL', reasons: ['taxiway gridlock'], from: '1918', to: '2300', captured: '15' }), 'Good afternoon');
    expect(d.subject).toBe('CYUL GS – 1918-2300z');
    expect(d.body).toBe('Good afternoon,\n\nDue to taxiway gridlock, CYUL issued a GS from 1918-2300z with 15 flights captured.');
    expect(d.missing).toEqual([]);
  });
  it('tier only when given; one flight; missing count', () => {
    expect(gdpMail(gdp({ kind: 'gs', apt: 'CYYZ', tier: '1', from: '2000', to: '2030', captured: '1' }), 'Hello').body).toBe('Hello,\n\nCYYZ issued a GS Tier 1 from 2000-2030z with 1 flight captured.');
    expect(gdpMail(gdp({ kind: 'gs', apt: 'CYYZ', from: '2000', to: '2030' }), 'Hello').missing).toEqual(['captured']);
  });
});

describe('emergency: wording of the in-flight emergency notice tool (1.42)', () => {
  it('MAYDAY, diversion, emergency services sentence, after-landing paragraph, ODM first and capitalised', () => {
    const d = emergencyMail(emer({ cs: 'tst96', type: 'crj9', orig: 'cyul', dest: 'cyqy', decl: 'mayday', approx: true, time: '2335', nature: 'a flight control issue', outcome: 'divert', divert: 'cyqb', land: '2350', landApprox: true, services: 'ARFF met the aircraft on landing.', after: 'After a brief period to assess brake temperatures, the aircraft taxied under its own power to the gate.', notified: ['TOWER', 'ODM'], noImpactText: 'No significant impact to {apt} operations.' }), 'Hello');
    expect(d.body).toBe('Hello,\n\nTST96 (CRJ9) CYUL–CYQY declared a MAYDAY at approximately 2335Z due to a flight control issue. The aircraft diverted to CYQB, landing safely at approximately 2350Z. ARFF met the aircraft on landing. No significant impact to CYQB operations.\n\nAfter a brief period to assess brake temperatures, the aircraft taxied under its own power to the gate.\n\nThe ODM and CYQB Tower were notified. AVOPs advised.');
    expect(d.subject).toBe('TST96 MAYDAY CYUL–CYQY');
  });
  it('minimum fuel then emergency: the nature is optional; forced landing with its place, no runway', () => {
    const d = emergencyMail(emer({ cs: 'CGABC', type: 'BE20', orig: 'ZZZZ', dest: 'CYXS', decl: 'minfuel', time: '2121', outcome: 'forced', loc: 'in a field near CYXS', services: 'Emergency services are on site.', noImpact: false }), 'Hello');
    expect(d.body).toBe('Hello,\n\nCGABC (BE20) ZZZZ–CYXS advised of minimum fuel and shortly after declared an emergency at 2121Z. The flight crew performed a forced landing in a field near CYXS. Emergency services are on site.\n\nAVOPs advised.');
    expect(d.missing).toEqual([]);
    expect(d.subject).toBe('CGABC MINIMUM FUEL ZZZZ–CYXS');
  });
  it('crash: no cause asserted, where the aircraft came to rest, no landing time, airport authority and JRCC', () => {
    const d = emergencyMail(emer({ cs: 'CFTST', type: 'C172', orig: 'CYOW', dest: 'CYND', decl: 'crash', outcome: 'return', time: '1930', loc: 'short of RWY 09 at CYND', land: '1931', notified: ['JRCC Trenton'], services: 'Emergency services are on site.', noImpact: false }), 'Good evening');
    expect(d.body).toBe('Good evening,\n\nCFTST (C172) CYOW–CYND was involved in a crash at 1930Z. The aircraft came to rest short of RWY 09 at CYND. Emergency services are on site.\n\nJRCC Trenton was notified. AVOPs advised.');
    const withNature = emergencyMail(emer({ cs: 'CFTST', type: 'C172', orig: 'CYOW', dest: 'CYND', decl: 'crash', time: '1930', nature: 'an engine issue' }), 'Hello');
    expect(withNature.body).toContain('reported an engine issue and was involved in a crash at 1930Z. The aircraft came to rest [location].');
    expect(withNature.subject).toBe('CFTST CRASH CYOW–CYND');
  });
  it('other outcome as a free sentence; airport authority of the landing airport', () => {
    const d = emergencyMail(emer({ cs: 'TST1', type: 'A320', orig: 'CYVR', dest: 'CYYZ', time: '1200', nature: 'a hydraulic issue', outcome: 'custom', custom: 'the flight crew elected to hold to burn fuel before returning to CYVR' }), 'Hello');
    expect(d.body).toContain('due to a hydraulic issue. The flight crew elected to hold to burn fuel before returning to CYVR. No operational impact.');
    const a = emergencyMail(emer({ cs: 'TST1', type: 'A320', orig: 'CYVR', dest: 'CYYZ', time: '1200', nature: 'x', notified: ['AIRPORT', 'Transport Canada'] }), 'Hello');
    expect(a.body).toContain('The CYVR airport authority and Transport Canada were notified.');
  });
  it('mailto link for the email app: recipients by ; or ,, subject and body encoded', () => {
    expect(mailtoLink('a@x.ca; b@x.ca', 'c@x.ca', 'TST1 MAYDAY', 'Hello,\n\nLine & more')).toBe('mailto:a@x.ca,b@x.ca?cc=c%40x.ca&subject=TST1%20MAYDAY&body=Hello%2C%0A%0ALine%20%26%20more');
    expect(mailtoLink('', '', '', 'x')).toBe('mailto:?body=x');
  });
});

describe('declared emergency (NOC examples)', () => {
  it('emergency, return, ARFF, notified entities', () => {
    const d = emergencyMail(emer({ cs: 'pvl7678', type: 'dh8d', orig: 'cyhz', dest: 'cyyt', time: '2120', nature: 'a pressurization issue', actions: 'after reaching FL250, the flight crew descended the aircraft to 10,000 feet', land: '2205', rwy: 'RWY 23', how: 'without further event', arff: 'in attendance', notified: ['TOWER', 'JRCC Halifax'] }), 'Good evening');
    expect(d.body).toBe('Good evening,\n\nPVL7678 (DH8D) CYHZ–CYYT declared an emergency at 2120Z due to a pressurization issue. After reaching FL250, the flight crew descended the aircraft to 10,000 feet. The flight crew elected to return to CYHZ, landing without further event at 2205Z on RWY 23 with ARFF in attendance. No operational impact.\n\nJRCC Halifax and CYHZ Tower were notified. AVOPs advised.');
    expect(d.subject).toBe('PVL7678 EMERGENCY CYHZ–CYYT');
  });
  it('PAN PAN at approximately, continued, runway closure replaces "no impact"', () => {
    const d = emergencyMail(emer({ cs: 'PSC702', type: 'SF34', orig: 'CYQB', dest: 'CYHU', decl: 'panpan', approx: true, time: '2255', nature: 'sparks emanating from the engine', outcome: 'continue', land: '2305', rwyClosed: '06', rwyUntil: '2322', closing: 'AVOPS notified.' }), 'Good evening');
    expect(d.body).toBe('Good evening,\n\nPSC702 (SF34) CYQB–CYHU declared a PAN PAN at approximately 2255Z due to sparks emanating from the engine. The flight crew continued to CYHU, landing safely at 2305Z. CYHU RWY 06 was closed for inspection until 2322Z.\n\nAVOPS notified.');
  });
  it('reported only, diversion, nothing notified, no impact line when unticked', () => {
    const d = emergencyMail(emer({ cs: 'PAG1510', type: 'DH8C', orig: 'CYWG', dest: 'CKZ3', decl: 'none', time: '2010', nature: 'left engine issues', outcome: 'divert', divert: 'cyth', land: '2043', how: 'without further problems', noImpact: false }), 'Good afternoon');
    expect(d.body).toBe('Good afternoon,\n\nPAG1510 (DH8C) CYWG–CKZ3 reported left engine issues at 2010Z. The aircraft diverted to CYTH, landing without further problems at 2043Z.\n\nAVOPs advised.');
  });
  it('placeholders for missing fields', () => {
    const d = emergencyMail(emer({ outcome: 'divert' }), 'Hello');
    expect(d.missing).toEqual(['cs', 'type', 'orig', 'dest', 'time', 'nature', 'div']);
    expect(d.body).toContain('[CALLSIGN] ([TYPE]) [ORIG]–[DEST] declared an emergency at [xxxx]Z due to [nature]. The aircraft diverted to [ICAO].');
  });
});

describe('hub update', () => {
  const base = (s: HubMail['s'], extras: string[] = []): HubMail => ({ session: 'Strategic Planning Webinar', date: '2026-12-03', extras, s, to: '', cc: '' });
  it('fixed order, bullet order, house notation, empty sections left out', () => {
    const d = hubMail(base({
      CYVR: { ...emptyHubSection(), cfg: '26L/26R', aar: '38', wx: 'IMC', wxText: '-RA fm 2000z', cap: 'Capacity meets demand' },
      CYYZ: { ...emptyHubSection(), cfg: 'Config: 24R/23', aar: '60', aarNext: '66', aarNextAt: '1800', mode: 'LODO', tmi: 'Ops: APREQs 1600z-1800z', cap: 'short-term overages handled with APREQs' },
      CYUL: { ...emptyHubSection(), cfg: '24L/24R', aar: 'AAR 36', wip: 'TWY A clsd', wx: 'VMC' },
      CYHZ: { ...emptyHubSection(), cfg: '05/23', tmi: 'GDP 1900-2359z, AAR 32' },
    }));
    expect(d.subject).toBe('Strategic Planning Webinar – 03DEC26');
    expect(d.body).toBe([
      'CYUL:', '• 24L/24R AAR36', '• TWY A clsd', '• VMC', '',
      'CYYZ:', '• 24R/23 AAR60 planned AAR66 by 1800Z LODO', '• APREQs 1600Z-1800Z', '• short-term overages handled with APREQs', '',
      'CYVR:', '• 26L/26R AAR38', '• IMC, -RA fm 2000Z', '• Capacity meets demand',
    ].join('\n'));
  });
  it('an extra airport appears only once added; mode only for CYYZ', () => {
    const s = { CYHZ: { ...emptyHubSection(), cfg: '05/23' }, CYUL: { ...emptyHubSection(), cfg: '06L/06R', mode: 'TRIPLE' } };
    expect(hubMail(base(s)).body).toBe('CYUL:\n• 06L/06R');
    expect(hubMail(base(s, ['CYHZ'])).body).toBe('CYUL:\n• 06L/06R\n\nCYHZ:\n• 05/23');
    expect(hubMail(base({})).missing).toEqual(['hub']);
  });
  it('notation and HTML for Outlook', () => {
    expect(notation('Config: AAR 40 fm 1800 z')).toBe('AAR40 fm 1800Z');
    expect(hubHtml('CYUL:\n• 24L <x>\n\nCYYZ:\n• 05')).toBe('<div style="font-family:Aptos,Calibri,sans-serif;font-size:11pt"><p style="margin:0"><b>CYUL:</b></p><ul style="margin:0 0 10px"><li>24L &lt;x&gt;</li></ul><p style="margin:0"><b>CYYZ:</b></p><ul style="margin:0 0 10px"><li>05</li></ul></div>');
  });
});
