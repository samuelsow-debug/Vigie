// Invented data for the two different GDP clocks. No operational tables here.
import type { GdpUpdate } from '../../shared/gdpPolicy';
export const revision: GdpUpdate = {
  id: 'TEST-A', from: '2026-11-30T12:00:00Z', until: '2027-01-03T00:00:00Z',
  extra: 'ZBW', operators: ['ABC', 'XYZ'], base: ['CZY'],
  steps: [['ZBW'], ['ZAA','ZBB'], ['ZCC'], ['ZDD'], ['ZEE']], target: [80, 90],
  ul: { id: 'TEST-B', from: '2026-11-30T09:00:00Z', until: '2026-12-04T22:00:00Z',
    north: 55, one: ['CZY', 'ZBW'], two: ['CZY', 'ZBW', 'ZAA'] },
};
