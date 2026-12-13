import { renderToStaticMarkup as render } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { parseAtis } from '../shared/atis';
import { AeroViewLink, AtisSettings, currentReports } from '../src/components/AtisSources';
import { defaultPrefs, useLive, usePersist } from '../src/store';

// Zustand normally renders its initial snapshot on the server. Use the test's current state.
vi.mock('../src/store', async importOriginal => {
  const store = await importOriginal<typeof import('../src/store')>();
  const current = <S,>(api: { getState(): S }) =>
    Object.assign((select: (s: S) => unknown) => select(api.getState()), api);
  return { ...store, usePersist: current(store.usePersist), useLive: current(store.useLive) };
});

const available = { arinc: true, aeroview: false, custom: false, atisguru: true };
const enabled = { ...available, aeroview: true, custom: true, manual: true };

beforeEach(() => {
  usePersist.setState({ prefs: { ...defaultPrefs, lang: 'en', airports: ['CYLW'], selected: 'CYLW', demo: false, atisSources: { ...enabled } } });
  useLive.getState().resetFeeds();
  useLive.getState().setFeed('health', { data: { atis: { ...available } } });
});

it('opens the Canadian airport in a separate protected AeroView tab', () => {
  const html = render(<AeroViewLink icao="CYLW" />);
  expect(html).toContain('href="https://spaces.navcanada.ca/workspace/aeroview/CYLW"');
  expect(html).toContain('target="_blank"');
  expect(html).toContain('rel="noopener noreferrer"');
});

it('omits live links for invalid and US stations and in demonstration mode', () => {
  for (const icao of ['CYLW/..', 'KJFK']) expect(render(<AeroViewLink icao={icao} />)).not.toContain('href=');
  usePersist.getState().patchPrefs({ demo: true });
  expect(render(<AeroViewLink icao="CYLW" />)).not.toContain('href=');
});

it('offers only available feed switches while retaining AeroView access and custom setup information', () => {
  const html = render(<AtisSettings />);
  expect(html.match(/type="checkbox"/g)).toHaveLength(3);
  const labels = html.match(/<label\b[^>]*>[\s\S]*?<\/label>/g)?.join(' ');
  expect(labels).toMatch(/ARINC/);
  expect(labels).toMatch(/atis\.guru/);
  expect(labels).toMatch(/paste/i);
  expect(html).toContain('href="https://spaces.navcanada.ca/workspace/aeroview');
  expect(html).toMatch(/custom/i);
  expect(html).toMatch(/optional/i);
  expect(usePersist.getState().prefs.atisSources).toEqual(enabled);
});

it('restores all five switches when the server has all feeds without changing preferences', () => {
  useLive.getState().setFeed('health', { data: { atis: { ...available, aeroview: true, custom: true } } });
  const html = render(<AtisSettings />);
  expect(html.match(/type="checkbox"/g)).toHaveLength(5);
  expect(usePersist.getState().prefs.atisSources).toEqual(enabled);
});

it('counts current arrivals and combined reports from the requested provider only, once per airport', () => {
  const ref = new Date('2026-12-13T07:05:00Z');
  const site = (station: string, body: string, source = 'arinc') => {
    const b = parseAtis(body, { station, source, ref });
    return { bulletins: [b, b], errors: {}, notes: {} };
  };
  const stations = {
    CYUL: site('CYUL', 'CYUL ARR ATIS K 0700Z LDG RWY 06L'),
    CYYC: site('CYYC', 'CYYC ATIS L 0700Z LDG RWY 17L'),
    CYVR: site('CYVR', 'CYVR DEP ATIS L 0700Z DEP RWY 26R'),
    CYYZ: site('CYYZ', 'CYVR ARR ATIS J 0700Z LDG RWY 26R'),
    CYLW: site('CYLW', 'CYLW ARR ATIS Z 0527Z LDG RWY 16'),
    CYHZ: site('CYHZ', 'CYHZ ARR ATIS C 0700Z LDG RWY 23', 'atisguru'),
    CYOW: { ...site('CYOW', 'CYOW ARR ATIS E 0700Z LDG RWY 25'), notes: { arinc: 'stale copy (timeout)' } },
  };
  const feed = { stations, generatedAt: ref.toISOString(), sources: [{source: 'arinc', configured: true, requested: true}] };
  expect(currentReports(feed, 'arinc', 75)).toBe('2/7');
  expect(currentReports(feed, 'atisguru', 75)).toBe('1/7');
  expect(currentReports({ ...feed, stations: {} }, 'arinc', 75)).toBeNull();
  useLive.getState().setFeed('atis', { data: feed });
  usePersist.getState().patchPrefs({ lang: 'fr' });
  const output = render(<AtisSettings />);
  expect(output).toContain('2/7');
  expect(output).toContain('Ouvrir AeroView');
  expect(output).toContain('Accès Web uniquement');
  expect(output).not.toContain('Website only');
});

it('never claims the old reception count after a refresh error, or in demo mode', () => {
  useLive.getState().setFeed('atis', { data: { stations: { CYUL: { bulletins: [] } }, generatedAt: new Date().toISOString(),
    sources: [{ source: 'arinc', configured: true, requested: true }] }, error: 'unavailable' });
  expect(render(<AtisSettings />)).toContain('refresh failed');
  expect(render(<AtisSettings />)).not.toContain('0/1');
  usePersist.getState().patchPrefs({ demo: true });
  expect(render(<AtisSettings />)).not.toContain('href=');
});
