import { describe, expect, it } from 'vitest';
import { boundaryLabel, boxesOverlap, edgeLabelPositions, screenArea } from '../src/views/firLabelGeom';

const square = (x0: number, y0: number, s: number): Array<[number, number]> => [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]];

describe('FIR names along boundaries', () => {
  it('ring orientation on screen', () => {
    expect(screenArea(square(0, 0, 100))).toBeGreaterThan(0); // clockwise on screen (y down)
    expect(screenArea([...square(0, 0, 100)].reverse())).toBeLessThan(0);
  });
  it('labels sit just inside the area, parallel to the edge and upright, whichever way the ring runs', () => {
    for (const ring of [square(0, 0, 1000), [...square(0, 0, 1000)].reverse()]) {
      const ls = edgeLabelPositions(ring, 120, { spacing: 600 });
      expect(ls.length).toBeGreaterThanOrEqual(4);
      for (const l of ls) {
        expect(l.x).toBeGreaterThan(0); expect(l.x).toBeLessThan(1000);
        expect(l.y).toBeGreaterThan(0); expect(l.y).toBeLessThan(1000);
        expect(Math.abs(l.angle)).toBeLessThanOrEqual(90);
        const nearEdge = Math.min(l.x, l.y, 1000 - l.x, 1000 - l.y);
        expect(nearEdge).toBeCloseTo(9, 0);
      }
    }
  });
  it('only where the boundary is on screen, and not on a jagged stretch', () => {
    const ls = edgeLabelPositions(square(0, 0, 1000), 120, { visible: (x, y) => y < 50 });
    expect(ls.length).toBeGreaterThan(0);
    expect(ls.every(l => l.y < 50)).toBe(true);
    const zigzag: Array<[number, number]> = [];
    for (let i = 0; i <= 40; i++) zigzag.push([i * 25, i % 2 ? 40 : 0]);
    zigzag.push([1000, 500], [0, 500]);
    expect(edgeLabelPositions(zigzag, 120, { visible: (_x, y) => y < 45 })).toEqual([]);
  });
  it('a ring too small for the name gets none', () => {
    expect(edgeLabelPositions(square(0, 0, 40), 120)).toEqual([]);
  });
  it('rotated boxes: overlap test', () => {
    const a = { x: 0, y: 0, w: 120, h: 16, angle: 0 };
    expect(boxesOverlap(a, { x: 100, y: 0, w: 120, h: 16, angle: 0 })).toBe(true);
    expect(boxesOverlap(a, { x: 0, y: 30, w: 120, h: 16, angle: 0 })).toBe(false);
    expect(boxesOverlap(a, { x: 0, y: 40, w: 120, h: 16, angle: 90 })).toBe(true);
    expect(boxesOverlap(a, { x: 80, y: 80, w: 120, h: 16, angle: 45 })).toBe(false);
  });
  it('names as ForeFlight writes them; FIR records only; Canada and the US only', () => {
    expect(boundaryLabel({ IDENT: 'CZEG', NAME: 'EDMONTON FIR', TYPE_CODE: 'FIR', COUNTRY: 'Canada' }, 'FIR')).toBe('EDMONTON (CZEG)');
    expect(boundaryLabel({ IDENT: 'ZSE', NAME: 'SEATTLE', TYPE_CODE: 'ARTCC' }, 'ARTCC')).toBe('SEATTLE (KZSE)');
    expect(boundaryLabel({ IDENT: 'ZBW', NAME: 'BOSTON ', TYPE_CODE: 'ARTCC' }, 'ARTCC')).toBe('BOSTON (KZBW)');
    expect(boundaryLabel({ IDENT: 'ZAN', NAME: 'ANCHORAGE', TYPE_CODE: 'ARTCC' }, 'ARTCC')).toBe('ANCHORAGE (PAZA)');
    expect(boundaryLabel({ IDENT: 'KZAK', NAME: 'OAKLAND OCEANIC FIR', TYPE_CODE: 'FIR', COUNTRY: 'United States' }, 'FIR')).toBe('OAKLAND OCEANIC (KZAK)');
    expect(boundaryLabel({ IDENT: 'ZWY', NAME: 'NEW YORK OCEANIC', TYPE_CODE: 'FIR', COUNTRY: 'United States' }, 'FIR')).toBe('NEW YORK OCEANIC (KZWY)');
    expect(boundaryLabel({ IDENT: 'KZWY', NAME: 'NEW YORK OCEANIC CTA', TYPE_CODE: 'CTA', COUNTRY: 'United States' }, 'FIR')).toBeNull();
    expect(boundaryLabel({ IDENT: 'CZUL', NAME: 'MONTREAL CTA', TYPE_CODE: 'CTA', COUNTRY: 'Canada' }, 'FIR')).toBeNull();
    expect(boundaryLabel({ IDENT: 'EGGX', NAME: 'SHANWICK OCEANIC', TYPE_CODE: 'FIR', COUNTRY: 'United Kingdom' }, 'FIR')).toBeNull();
  });
});
