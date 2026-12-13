import { describe, expect, it, vi } from 'vitest';
import { fetchScope } from '../src/feedScope';
import { allAirports } from '../src/airports';
import type { NotamFeed } from '../src/api';

const ids = allAirports().slice(0, 43).map(a => a.icao);
const path = (key: string) => `/api/${key}?ids=${ids.join(',')}&fresh=1`;

describe('watch lists larger than one API request', () => {
  it.each(['atis', 'wx', 'demand'] as const)('retrieves the entire %s scope, preserving source options', async key => {
    const field = key === 'demand' ? 'airports' : 'stations';
    const groups: string[][] = [];
    const result = await fetchScope(key, path(key) + '&src=arinc', ids, async (url, group) => {
      groups.push(group);
      expect(url).toBe(`/api/${key}?ids=${group.join(',')}&fresh=1&src=arinc`);
      return { [field]: Object.fromEntries(group.map(id => [id, {}])), sources: [{ ok: true }] };
    }) as Record<string, object>;
    expect(groups.map(g => g.length)).toEqual(key === 'demand' ? [32, 11] : [20, 20, 3]);
    expect(Object.keys(result[field])).toEqual(ids);
    expect(result.sources).toHaveLength(key === 'wx' ? 3 : 1);
  });

  it('deduplicates and respects cancellations and replacements from a different group', async () => {
    const read = vi.fn()
      .mockResolvedValueOnce({
        notams: [{ id: 'X', relation: 'AREA' }, { id: 'OLD' }, { id: 'C' }],
        perSite: { CYUL: { ok: true } }, rsc: { CYUL: [{ sourceId: 'C' }] },
        removed: { expired: [], cancelled: [], replaced: [] },
      })
      .mockResolvedValueOnce({
        notams: [{ id: 'X', relation: 'AD' }, { id: 'NEW' }],
        perSite: { CYYZ: { ok: true } }, rsc: {},
        removed: { expired: [], cancelled: ['C'], replaced: [{ old: 'OLD', by: 'NEW' }] },
      });
    const r = await fetchScope('notam', path('notam'), ids.slice(0, 21), read) as NotamFeed;
    expect(r.notams).toEqual([{ id: 'X', relation: 'AD' }, { id: 'NEW' }]);
    expect(r.rsc.CYUL).toEqual([]);
    expect(Object.keys(r.perSite)).toEqual(['CYUL', 'CYYZ']);
  });

  it('does not publish partial snapshots on a transport failure', async () => {
    const read = vi.fn().mockResolvedValueOnce({ stations: {} }).mockRejectedValueOnce(new Error('offline'));
    await expect(fetchScope('wx', path('wx'), ids, read)).rejects.toThrow('offline');
    expect(read).toHaveBeenCalledTimes(2);
  });
});
