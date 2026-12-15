// First visit (1.61): the device's language, nothing called out of date before the first answer, one chip for a data
// problem shared by many airports, and tooltips readable under a finger. Invented airports and texts.
import { describe, expect, it } from 'vitest';
import { groupAttention } from '../src/attention';
import { buildAirportView } from '../src/derive';
import { defaultPrefs, deviceLang } from '../src/store';
import { tipPlace, tipTextOf } from '../src/touchTips';
import { limitsFor } from '../shared/wind';

describe('Language of a first visit', () => {
  it('is French on a device set to French, English otherwise', () => {
    expect(['fr-CA', 'fr', 'FR-ca', 'fr-FR'].map(deviceLang)).toEqual(['fr', 'fr', 'fr', 'fr']);
    expect(['en-CA', 'en-US', 'es-MX', 'frr', '', null, undefined].map(deviceLang)).toEqual(['en', 'en', 'en', 'en', 'en', 'en', 'en']);
  });
});

describe('Before the first answer', () => {
  const opts = { wx: null, atis: null, notam: null, alerts: [], staleMetarMin: 75, staleAtisMin: 60, now: Date.parse('2026-12-14T12:00:00Z'), limits: limitsFor('CYUL', defaultPrefs.windLimits, defaultPrefs.windLimitsAp, null) };
  it('an airport with nothing received yet is being loaded, not out of date', () => {
    const v = buildAirportView('CYUL', { ...opts, pending: true });
    expect(v.pending).toBe(true);
    expect(v.attention.map(a => a.code)).not.toContain('STALE');
    expect(v.metarStale).toBe(true);          // what the rest of the app relies on is unchanged: there is no observation
  });
  it('once a feed has answered or failed, a missing observation is out of date again', () => {
    const v = buildAirportView('CYUL', opts);
    expect(v.pending).toBe(false);
    expect(v.attention.map(a => a.code)).toContain('STALE');
  });
});

describe('Needs attention: a data problem shared by many airports', () => {
  const it4 = (code: string, n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ code, icao: `TS${from + i}` }));
  it('becomes one entry from four airports up, where the first of them stood; the others keep their place', () => {
    const items = [{ code: 'LIFR', icao: 'TS0' }, ...it4('STALE', 4), { code: 'IFR', icao: 'TS9' }, ...it4('NONOTAM', 3)];
    const out = groupAttention(items);
    expect(out.map(e => (e.kind === 'group' ? `${e.code}×${e.items.length}` : e.item.code))).toEqual(['LIFR', 'STALE×4', 'IFR', 'NONOTAM', 'NONOTAM', 'NONOTAM']);
  });
  it('never gathers what is about one airport: weather, closures, winds', () => {
    const out = groupAttention([...it4('IFR', 6), ...it4('CLSD', 5), ...it4('XW', 4)]);
    expect(out.every(e => e.kind === 'one')).toBe(true);
    expect(out.length).toBe(15);
  });
  it('keeps every airport of the group, in order', () => {
    const out = groupAttention([...it4('NOATIS', 11)]);
    expect(out.length).toBe(1);
    expect(out[0].kind === 'group' && out[0].items.map(i => i.icao).join(' ')).toBe('TS0 TS1 TS2 TS3 TS4 TS5 TS6 TS7 TS8 TS9 TS10');
  });
});

describe('Tooltips under a finger', () => {
  // just what tipTextOf reads of an element
  const el = (tag: string, attrs: Record<string, string> = {}, parent: unknown = null, children: unknown[] = [], cls = '') => ({
    tagName: tag.toUpperCase(), parentElement: parent, children, namespaceURI: tag === 'title' || tag === 'path' || tag === 'g' ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1999/xhtml',
    textContent: attrs.text ?? '', getAttribute: (k: string) => attrs[k] ?? null, matches: (sel: string) => sel.split(',').some(s => s.trim() === `.${cls}` || (s.trim() === '[data-no-tip]' && 'data-no-tip' in attrs)),
  }) as unknown as Element;
  const body = el('body');
  it('reads the title of the element touched, or of the nearest one around it', () => {
    const button = el('button', { title: 'Runway closed from 0500Z' }, body);
    expect(tipTextOf(el('span', {}, button))).toBe('Runway closed from 0500Z');
    expect(tipTextOf(el('span', {}, el('div', {}, body)))).toBe('');
    expect(tipTextOf(null)).toBe('');
  });
  it('reads the <title> of a drawing', () => {
    const title = el('title', { text: ' Taxiway K · closed ' });
    expect(tipTextOf(el('path', {}, el('g', {}, body, [title])))).toBe('Taxiway K · closed');
  });
  it('leaves alone what is dragged by touching and holding', () => {
    expect(tipTextOf(el('button', { title: 'Drag to reorder' }, body, [], 'sc-grip'))).toBe('');
    expect(tipTextOf(el('span', {}, el('div', { title: 'x', 'data-no-tip': '' }, body)))).toBe('');
  });
  it('places the bubble above the finger, inside the screen, below when there is no room above', () => {
    expect(tipPlace(200, 300, 120, 40, 400, 800)).toEqual({ left: 140, top: 242 });
    expect(tipPlace(10, 300, 120, 40, 400, 800).left).toBe(8);
    expect(tipPlace(395, 300, 120, 40, 400, 800).left).toBe(272);
    expect(tipPlace(200, 30, 120, 40, 400, 800).top).toBe(54);
  });
});
