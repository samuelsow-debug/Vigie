// Older server-side cache copies must not roll back the reader’s own fresher snapshot.
import { expect, it } from 'vitest';
import { carryOver } from '../src/feedHealth';

const early = '2026-12-01T15:00:00Z', late = '2026-12-01T15:30:00Z';
const snapshot = (ok: boolean, fetchedAt: string | undefined, ids: string[]) => ({
  perSite: { CYUL: { ok, fetchedAt } },
  notams: ids.map(id => ({ id, queriedFor: 'CYUL' })),
  rsc: { CYUL: ids.map(sourceId => ({ sourceId })) },
  removed: { expired: [] as string[], cancelled: [] as string[], replaced: [] as { old: string; by: string }[] },
});

it('does not merge inconsistent NOTAM and runway surface snapshots', () => {
  const current = snapshot(true, late, ['NEW']);
  const older = snapshot(false, early, ['OLD']);
  const out = carryOver('notam', current, older);
  expect(out.notams).toEqual(current.notams);
  expect(out.rsc).toEqual(current.rsc);
  expect(out.perSite.CYUL).toMatchObject({ ok: false, fetchedAt: late, carried: true });
  const newer = snapshot(false, late, ['NEW']);
  const fromServer = carryOver('notam', snapshot(true, early, ['OLD']), newer);
  expect(fromServer.notams).toEqual(newer.notams);
  expect(fromServer.rsc).toEqual(newer.rsc);
});

it('does not reinstate a cancelled, replaced or expired notice during an outage', () => {
  const current = snapshot(true, late, ['A', 'B', 'C', 'D']);
  const outage = { ...snapshot(false, undefined, []), rsc: {}, removed: { expired: ['A'], cancelled: ['B'], replaced: [{ old: 'C', by: 'E' }] } };
  const out = carryOver<typeof outage>('notam', current, outage);
  expect(out.notams.map(n => n.id)).toEqual(['D']);
  expect(out.rsc).toEqual({ CYUL: [{ sourceId: 'D' }] });
});

it('retains a newer METAR and TAF when an outage returns older observations', () => {
  const wx = (ok: boolean, time: string) => ({
    stations: { CYUL: { metar: { time }, taf: { issued: time }, recent: [{ time }], errors: [] } },
    sources: [{ ok }],
  });
  const out = carryOver('wx', wx(true, late), wx(false, early));
  expect(out.stations.CYUL).toMatchObject({ metar: { time: late }, taf: { issued: late }, recent: [{ time: late }], carried: ['metar', 'taf'] });
  expect(carryOver('wx', wx(true, early), wx(false, late)).stations.CYUL.metar.time).toBe(late);
});

it('retains the more recent AADC snapshot and marks it as stale', () => {
  const aadc = (stale: boolean, fetchedAt: string) => ({ airports: { CYUL: { ok: true, covered: true, fetchedAt, stale, data: { buckets: [] } } } });
  expect(carryOver('demand', aadc(false, late), aadc(true, early)).airports.CYUL).toMatchObject({ stale: true, fetchedAt: late });
});
