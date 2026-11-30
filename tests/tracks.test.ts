// Track message parsing. NAT records below are the live FAA NMS feed (nms.aim.faa.gov/datanat/nat.json) as read
// on 2026-11-30 ~0435Z: Gander eastbound T–Z (0100–0800Z) and Shanwick westbound A–E (1130–1900Z), TMI 334.
// The Pacific message is CONSTRUCTED to the ICAO TDM layout (no live PACOTS message was available to test).
import { describe, expect, it } from 'vitest';
import { levelText, parseCoord, parseNmsNat, parseTrackMessage, setStatus } from '../shared/tracks';
import { NAT_FEED } from './fixtures/nat-feed';


describe('coordinates', () => {
  it('reads NAT, half-degree, ICAO and ARINC 424 forms', () => {
    expect(parseCoord('48/50')).toEqual({ lat: 48, lon: -50 });
    expect(parseCoord('4730/50')).toEqual({ lat: 47.5, lon: -50 });
    expect(parseCoord('46N050W')).toEqual({ lat: 46, lon: -50 });
    expect(parseCoord('4630N05030W')).toEqual({ lat: 46.5, lon: -50.5 });
    expect(parseCoord('40N160E')).toEqual({ lat: 40, lon: 160 });
    expect(parseCoord('5720N')).toEqual({ lat: 57, lon: -20 });
    expect(parseCoord('57N20')).toEqual({ lat: 57, lon: -120 });
    expect(parseCoord('NICSO')).toBeNull();
    expect(parseCoord('340')).toBeNull();
  });
});

describe('NAT feed (live message of 2026-11-30)', () => {
  const sets = parseNmsNat(NAT_FEED, new Date('2026-11-30T04:35:00Z'));
  const gander = sets.find(s => s.issuer === 'CZQX')!;
  const shanwick = sets.find(s => s.issuer === 'EGGX')!;

  it('joins the parts of each message and keeps validity from the feed', () => {
    expect(sets).toHaveLength(2);
    expect(gander).toMatchObject({ system: 'NAT', parts: 3, partsExpected: 3, tmi: '334', notam: 'CZQX1130/26', validFrom: '2026-11-30T01:00:00.000Z', validTo: '2026-11-30T08:00:00.000Z', updated: '2026-11-29T13:58:00.000Z' });
    expect(gander.tracks.map(t => t.id)).toEqual(['T', 'U', 'V', 'W', 'X', 'Y', 'Z']);
    expect(shanwick.tracks.map(t => t.id)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(shanwick).toMatchObject({ parts: 2, partsExpected: 2, tmi: '334' });
  });

  it('draws only the coordinates and lists the named fixes at each end', () => {
    const t = gander.tracks[0];
    expect(t.points.map(p => [p.lat, p.lon])).toEqual([[48, -50], [50, -40], [52, -30], [53, -20]]);
    expect(t).toMatchObject({ entry: ['NICSO'], exit: ['MALOT', 'GISTI'], dir: 'east', nar: ['N285B', 'N271B'], eurRts: 'EAST NIL', pbcs: true });
    expect(levelText(t.eastLevels)).toBe('340–400');
    const u = gander.tracks[1];
    expect(u.points[0]).toMatchObject({ lat: 47.5, lon: -50, token: '4730/50' });
    const z = gander.tracks[6];
    expect(z).toMatchObject({ pbcs: false, nar: [], entry: ['DOVEY'], exit: ['BEDRA', 'NASBA'] });
    expect(levelText(z.eastLevels)).toBe('350 360 380 390 400');
    expect(z.points[0]).toMatchObject({ lat: 42, lon: -60 });
  });

  it('reads westbound tracks in flight order and finds no PBCS track when none is assigned', () => {
    const a = shanwick.tracks[0];
    expect(a).toMatchObject({ dir: 'west', entry: ['GOMUP'], exit: ['DORYY'], westLevels: [340, 350, 360, 370, 380, 390, 400], eastLevels: [], pbcs: false });
    expect(a.points.map(p => p.lon)).toEqual([-20, -30, -40, -50]);
    expect(shanwick.tracks.every(t => !t.pbcs)).toBe(true);
    expect(shanwick.remarks.some(r => /GNSS INTERFERENCE/.test(r))).toBe(true);
  });

  it('gives each set a status from its validity', () => {
    const now = Date.parse('2026-11-30T04:35:00Z');
    expect(setStatus(gander, now)).toBe('active');
    expect(setStatus(shanwick, now)).toBe('upcoming');
    expect(setStatus(gander, Date.parse('2026-11-30T08:00:00Z'))).toBe('expired');
  });

  it('flags a message with a missing part', () => {
    const s = parseNmsNat(NAT_FEED.filter(r => !(r.icao_id === 'CZQX' && r.part_no === 2)));
    const g = s.find(x => x.issuer === 'CZQX')!;
    expect(g.parts).toBe(2);
    expect(g.partsExpected).toBe(3);
    expect(g.tracks.map(t => t.id)).toEqual(['T', 'U', 'V', 'Z']);
  });

  it('rejects a feed that is not an array', () => {
    expect(() => parseNmsNat({ error: 'x' })).toThrow();
  });
});

describe('pasted messages', () => {
  it('parses a pasted NAT message and resolves the year from the date', () => {
    const s = parseTrackMessage(NAT_FEED.slice(0, 3).map(r => r.condition_message).join('\n'), { ref: new Date('2026-11-29T22:00:00Z') });
    expect(s).toMatchObject({ system: 'NAT', validFrom: '2026-11-30T01:00:00.000Z', validTo: '2026-11-30T08:00:00.000Z', origin: 'pasted' });
    expect(s.tracks).toHaveLength(7);
  });

  it('parses a TDM-style Pacific message (constructed sample), across the antimeridian', () => {
    const msg = [
      '(TDM TRK A 261130060001', '2611301000 2611302100', 'LVLS 300 310 320 330 340 350 360 370 380 390 400',
      'KALNA 40N160E 42N170E 43N180E 42N170W KATCH 39N160W 36N150W', 'DANNO', 'RTS/RJAA OTR5 KALNA', 'KSFO DANNO', 'RMK/0)',
      '(TDM TRK B 261130060002', '2611301000 2611302100', 'LVLS 300 310 320', 'ONION 38N160E 39N170E 38N180E 36N170W 33N160W', 'RMK/0)',
    ].join('\n');
    const s = parseTrackMessage(msg, { ref: new Date('2026-11-30T05:00:00Z') });
    expect(s.system).toBe('PACOTS');
    expect(s).toMatchObject({ validFrom: '2026-11-30T10:00:00.000Z', validTo: '2026-11-30T21:00:00.000Z' });
    expect(s.tracks.map(t => t.id)).toEqual(['A', 'B']);
    const a = s.tracks[0];
    expect(a.entry).toEqual(['KALNA']);
    expect(a.exit).toEqual(['DANNO']); // wrapped route line
    expect(a.dir).toBe('east');
    expect(a.levels[0]).toBe(300);
    // continuous across 180°: no jump between consecutive points
    for (let i = 1; i < a.points.length; i++) expect(Math.abs(a.points[i].lon - a.points[i - 1].lon)).toBeLessThanOrEqual(20);
    // a named fix between two coordinates is reported, not placed
    expect(a.points.find(p => p.token === '39N160W')!.via).toEqual(['KATCH']);
    // RTS lines are not tracks
    expect(s.tracks).toHaveLength(2);
  });

  it('returns no tracks for text without coordinates', () => {
    expect(parseTrackMessage('RWY 06L CLSD').tracks).toEqual([]);
  });
});
