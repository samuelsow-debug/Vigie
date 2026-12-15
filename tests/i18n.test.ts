import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { DICT } from '../src/i18n';

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? walk(path.join(dir, d.name)) : /\.(tsx?|ts)$/.test(d.name) ? [path.join(dir, d.name)] : []));
}

describe('English/French consistency', () => {
  const files = walk('src');
  const used = new Set<string>();
  const dynamicPrefixes = new Set<string>();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bt\(\s*'([a-zA-Z0-9_.-]+)'/g)) used.add(m[1]);
    for (const m of src.matchAll(/\bt\(\s*`([a-zA-Z0-9_.-]+)\$\{/g)) dynamicPrefixes.add(m[1]);
  }
  it('every literal key used in the UI exists', () => {
    const missing = [...used].filter(k => !DICT[k]);
    expect(missing).toEqual([]);
  });
  it('every dynamic key family has entries', () => {
    for (const p of dynamicPrefixes) expect(Object.keys(DICT).some(k => k.startsWith(p)), p).toBe(true);
  });
  it('both languages are filled for every key', () => {
    const empty = Object.entries(DICT).filter(([, [en, fr]]) => !en?.trim() || !fr?.trim()).map(([k]) => k);
    expect(empty).toEqual([]);
  });
  it('placeholders match between languages', () => {
    const bad = Object.entries(DICT).filter(([, [en, fr]]) => {
      const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort().join(',');
      return ph(en) !== ph(fr);
    }).map(([k]) => k);
    expect(bad).toEqual([]);
  });
  it('dynamic families are complete (categories, attention codes, sources, alert kinds, windows)', () => {
    const fam = (prefix: string, items: string[]) => items.filter(i => !DICT[`${prefix}${i}`]);
    expect(fam('nt.cat.', ['RWY_CLOSURE', 'RWY', 'TWY', 'APRON', 'NAV', 'LIGHTING', 'AD', 'PROC', 'AIRSPACE', 'OBST', 'RSC', 'OTHER'])).toEqual([]);
    expect(fam('att.', ['IFR', 'LIFR', 'XW', 'TW', 'CLSD', 'CFG', 'STALE', 'CAT23', 'TS', 'FZ', 'NOTAM', 'NOATIS'])).toEqual([]);
    expect(fam('al.', ['config', 'notam-new', 'notam-changed', 'notam-replaced', 'notam-removed'])).toEqual([]);
    expect(fam('nt.window.', ['tt', '6h', '12h', '24h', '48h', '72h', '7d', 'custom'])).toEqual([]);
    expect(fam('ol.period.', ['full', 'night', 'morning', 'afternoon', 'evening'])).toEqual([]);
    expect(fam('nav.', ['ops', 'wx', 'outlook', 'demand', 'map', 'mail', 'liveatc', 'flightaware'])).toEqual([]);
    expect(fam('set.atis.', ['arinc', 'aeroview', 'custom', 'atisguru', 'manual'])).toEqual([]);
  });
});
