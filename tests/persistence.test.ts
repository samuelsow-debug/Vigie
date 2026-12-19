import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DemandAirport } from '../shared/aadc';
import { updateEtaLog } from '../shared/etaLog';

const idb = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('idb-keyval', () => idb);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.resetAllMocks();
});

async function boot(state: unknown, version = 2, full = false) {
  let raw = typeof state === 'string' ? state : JSON.stringify({ state, version });
  const storage = {
    full,
    getItem: () => raw,
    setItem: (key: string, value: string) => {
      if (storage.full) throw new DOMException('Full', 'QuotaExceededError');
      if (key === 'vigie.v1') raw = value;
    },
    removeItem: vi.fn(),
  };
  vi.stubGlobal('localStorage', storage);
  const module = await import('../src/store');
  return { ...module, current: module.usePersist.getState, storage };
}

describe('Demand presentation', () => {
  it.each([undefined, 'unknown'])('defaults to AADC for %s and remembers FSM across reloads', async demandStyle => {
    const { current, usePersist } = await boot({ prefs: { demandStyle, demandGran: 30, selected: 'CYUL' } });
    expect(current().prefs.demandStyle).toBe('aadc');
    current().setPref('demandStyle', 'fsm');
    await usePersist.persist.rehydrate();
    expect(current().prefs).toMatchObject({ demandStyle: 'fsm', demandGran: 30, selected: 'CYUL' });
  });
});

describe('Section menu', () => {
  const ids = ['shift', 'ops', 'notams', 'wx', 'outlook', 'demand', 'map', 'mail', 'liveatc', 'flightaware'];

  it('keeps the original menu and shortcuts on upgrade', async () => {
    const { current } = await boot({ prefs: { lang: 'fr', view: 'ops' } });
    const { sectionForKey } = await import('../src/sections');
    expect(current().prefs).toMatchObject({ sectionOrder: ids, hiddenSections: [], lang: 'fr', view: 'ops' });
    expect([...'s192345678'].map(sectionForKey)).toEqual(ids);
    expect(sectionForKey('S')).toBe('shift');
    expect(sectionForKey('r')).toBeUndefined();
  });

  it('discards unknown and duplicate ids and appends missing sections without changing the active page', async () => {
    const { current } = await boot({ prefs: {
      view: 'wx', sectionOrder: ['map', null, 'ops', 'map', 'removed', 'overview'],
      hiddenSections: ['wx', 'wx', 'overview', {}, 'invalid'],
    } });
    expect(current().prefs).toMatchObject({
      sectionOrder: ['map', 'ops', ...ids.filter(x => !['map', 'ops'].includes(x))], hiddenSections: ['wx'], view: 'wx',
    });
  });

  it('remembers a fully hidden menu and restores entries in their chosen positions', async () => {
    const { current, usePersist } = await boot({ prefs: {
      sectionOrder: {}, hiddenSections: null, airports: ['CYVR', 'CYYC'], selected: 'CYVR',
    } });
    expect(current().prefs.sectionOrder).toEqual(ids);
    expect(current().prefs.hiddenSections).toEqual([]);
    const order = current().prefs.sectionOrder.slice().reverse();
    current().patchPrefs({ sectionOrder: order, hiddenSections: order });
    await usePersist.persist.rehydrate();
    expect(current().prefs.hiddenSections).toEqual(order);
    current().setPref('hiddenSections', []);
    await usePersist.persist.rehydrate();
    expect(current().prefs).toMatchObject({ sectionOrder: order, hiddenSections: [], selected: 'CYVR', airports: ['CYVR', 'CYYC'] });
  });
});

describe('Monitoring scope', () => {
  it('keeps the selected airport aligned with the visible weather and NOTAMs, including after a pause or removal', async () => {
    const { current } = await boot({ prefs: { airports: ['CYUL', 'CYYZ', 'CYVR'], selected: 'CYUL' } });
    current().togglePaused('CYUL');
    expect(current().prefs.selected).toBe('CYYZ');
    current().removeAirport('CYYZ');
    expect(current().prefs.selected).toBe('CYVR');
    current().togglePaused('CYVR');
    expect(current().prefs.selected).toBe('');
    current().togglePaused('CYUL');
    expect(current().prefs.selected).toBe('CYUL');
  });

  it('ignores invalid drag/drop positions and keeps the last airport, including after a stale edit', async () => {
    const { current } = await boot({ prefs: { airports: ['CYYZ', 'CYUL'] } });
    current().moveAirport(-1, 0);
    current().moveAirport(2, 0);
    expect(current().prefs.airports).toEqual(['CYYZ', 'CYUL']);
    current().moveAirport(1, 0);
    expect(current().prefs.airports).toEqual(['CYUL', 'CYYZ']);
    current().removeAirport('CYYZ');
    current().removeAirport('CYUL');
    expect(current().prefs.airports).toEqual(['CYUL']);
  });

  it('restores usable values and partial options without losing draft inputs, custom stations or an intentionally empty Demand list', async () => {
    const draft = { CYVR: { rate: 38, scopeText: 'keep this' } };
    const { current, demandAirports } = await boot({
      prefs: { airports: [' cyul ', 'CYUL', 1, null, 'KJFK', 'CYVR'], paused: ['CYUL', 'CYYZ', 'CYUL'],
        selected: 'CYUL', demandAirports: [], view: 'old-screen', lang: 'fr', theme: 'auto', gdpForm: draft,
        notamRelations: { AREA: false }, wxDisc: { other: 'CYUL' }, refreshSec: 0, homeTz: 'Invalid/Zone' },
      alerts: null, patchPrefs: null,
    }, 1);
    expect(current().prefs).toMatchObject({
      airports: ['CYUL', 'KJFK', 'CYVR'], paused: ['CYUL'], selected: 'KJFK', view: 'ops', lang: 'fr',
      theme: 'dark', notamRelations: { AREA: false, FIR: true, AD: true }, wxDisc: { other: 'CYUL', preset: 'n12' },
      gdpForm: draft, refreshSec: 0, homeTz: 'America/Toronto',
    });
    expect(demandAirports(current().prefs)).toEqual([]);
    expect(current().alerts).toEqual([]);
    expect(typeof current().patchPrefs).toBe('function');
  });

  it('repairs broken collections separately and preserves the user’s valid overrides', async () => {
    const { current } = await boot({
      prefs: { paused: null, demandCustom: [], gdpForm: null, demandGran: 0, aarOverride: { CYUL: 33 },
        atisSources: { arinc: false, manual: null }, notamFilters: { RWY: false }, windLimitsAp: {} },
      layerPrefs: { saved: null, on: { radar: false } },
    });
    expect(current().prefs).toMatchObject({ paused: [], demandCustom: [0, 6], gdpForm: {}, demandGran: 60,
      aarOverride: { CYUL: 33 }, atisSources: { arinc: false, manual: true }, notamFilters: { RWY: false } });
    expect(current().prefs.windLimitsAp).toEqual({});
    expect(current().layerPrefs).toMatchObject({ saved: [], on: { radar: false } });
  });
});

describe('Local preferences', () => {
  it('keeps manual ATIS separate across modes, including previous entries and after a reload', async () => {
    const old = { icao: 'CYVR', text: 'old', pastedAt: '2026-11-01T12:00:00Z' };
    const { current, usePersist } = await boot({ prefs: { demo: false }, trackMode: 'demo', manualAtis: [old] });
    expect(current().manualAtis).toEqual([{ ...old, demo: true, unverified: true }]);
    current().startTracking('live');
    current().addManualAtis({ ...old, text: 'real' });
    current().patchPrefs({ demo: true });
    current().startTracking('demo');
    current().addManualAtis({ ...old, text: 'exercise' });
    await usePersist.persist.rehydrate();
    expect(current().manualAtis).toEqual([
      { ...old, text: 'real', demo: false }, { ...old, text: 'exercise', demo: true },
    ]);
    current().removeManualAtis('CYVR');
    expect(current().manualAtis).toEqual([{ ...old, text: 'real', demo: false }]);
  });

  it('reads when full, keeps changes in memory and saves the complete state once space is available', async () => {
    const { current, storage, useStorageIssue, usePersist } = await boot({ prefs: { lang: 'fr' } }, 2, true);
    expect(current().prefs.lang).toBe('fr');
    current().patchPrefs({ view: 'mail' });
    expect(useStorageIssue.getState().issue).toBe(true);
    await usePersist.persist.rehydrate();
    expect(current().prefs.view).toBe('mail');
    storage.full = false;
    current().patchPrefs({ timeMode: 'local' });
    expect(useStorageIssue.getState().issue).toBe(false);
    expect(JSON.parse(storage.getItem()).state.prefs).toMatchObject({ lang: 'fr', view: 'mail', timeMode: 'local' });
  });

  it('keeps working when a later write fails, preserving the last readable snapshot', async () => {
    const { current, storage } = await boot({ prefs: { lang: 'en' } });
    storage.full = true;
    current().patchPrefs({ lang: 'fr' });
    expect(current().prefs.lang).toBe('fr');
    expect(JSON.parse(storage.getItem()).state.prefs.lang).toBe('en');
  });

  it('does not overwrite unreadable JSON or data from a newer app on the first refresh', async () => {
    for (const raw of ['{"state":', '{"version":3,"state":{"someNewDraft":42}}']) {
      vi.resetModules();
      const { current, storage, useStorageIssue } = await boot(raw);
      current().startTracking('live');
      expect(storage.getItem()).toBe(raw);
      expect(useStorageIssue.getState().issue).toBe(true);
    }
  });
});

const t0 = Date.parse('2026-11-01T10:00:00Z');
function reading(eta: string, hhmm: string): DemandAirport {
  return { icao: 'TEST', buckets: [{ flights: [{ acid: 'ABC123', origin: 'ABCD', center: 'ZZZ', airline: 'ABC', type: 'XYZ',
    eta, etaIso: '2026-11-01T' + hhmm + ':00Z', etd: '', etdIso: null }] }] } as DemandAirport;
}

describe('Arrival history', () => {
  it('waits for the initial read even when the model and the first live refresh start together', async () => {
    const { loadEtaLog, recordReading, useEtaLogs } = await import('../src/etaStore');
    const previous = updateEtaLog({}, reading('T01/1110', '11:10'), t0);
    let finish!: () => void;
    idb.get.mockReturnValue(new Promise(resolve => { finish = () => resolve({ log: previous, since: t0 }); }));
    const loading = loadEtaLog('TEST');
    const refresh = recordReading('TEST', reading('C01/1140', '11:40'), t0 + 60_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(idb.set).not.toHaveBeenCalled();
    finish();
    await Promise.all([loading, refresh]);
    expect(idb.get).toHaveBeenCalledTimes(1);
    expect(useEtaLogs.getState().logs.TEST['ABC123|ABCD']).toMatchObject({
      firstSeen: t0, preEta: Date.parse('2026-11-01T11:10:00Z'), cta: Date.parse('2026-11-01T11:40:00Z'),
    });
    expect(idb.set).toHaveBeenCalledWith('vigie.etalog.TEST', { log: useEtaLogs.getState().logs.TEST, since: t0 });
  });

  it('keeps the session usable without replacing prior history when IndexedDB cannot read', async () => {
    const { recordReading, useEtaLogs } = await import('../src/etaStore');
    idb.get.mockRejectedValue(new Error('unavailable'));
    await recordReading('TEST', reading('T01/1110', '11:10'), t0);
    expect(useEtaLogs.getState().logs.TEST['ABC123|ABCD'].firstSeen).toBe(t0);
    expect(idb.set).not.toHaveBeenCalled();
  });
});

describe('Vigie 2.0 workspaces', () => {
  it('keeps existing workspaces expanded and new ones in Essential', async () => {
    const { current } = await boot({ prefs: { view: 'ops', rwDensity: 'compact' } });
    expect(current().prefs.experience).toBe('advanced');
    expect(current().prefs.rwDensity).toBe('compact');
    current().resetAll();
    expect(current().prefs.experience).toBe('essential');
    expect(current().prefs.view).toBe('overview');
  });

  it('defaults to active hubs in briefing order and respects custom lists, including an empty one', async () => {
    const { current, demandAirports } = await boot({ prefs: { airports: ['CYOW', 'CYVR', 'CYUL', 'CYYC', 'CYYZ', 'CYLW'] } });
    expect(demandAirports(current().prefs)).toEqual(['CYUL', 'CYYZ', 'CYYC', 'CYVR']);
    current().togglePaused('CYYC');
    expect(demandAirports(current().prefs)).toEqual(['CYUL', 'CYYZ', 'CYVR']);
    current().patchPrefs({ demandAirports: ['CYOW', 'CYUL'] });
    expect(demandAirports(current().prefs)).toEqual(['CYOW', 'CYUL']);
    current().patchPrefs({ demandAirports: [] });
    expect(demandAirports(current().prefs)).toEqual([]);
    current().patchPrefs({ demandAirports: undefined });
    expect(demandAirports(current().prefs)).toEqual(['CYUL', 'CYYZ', 'CYVR']);
  });

  it('keeps ordinary airport browsing separate from an explicit temporary chart', async () => {
    const { current, demandAirports } = await boot({ prefs: { selected: 'CYLW', demandSel: 'CYLW', demandContext: 'CYLW' } });
    expect(current().prefs.demandContext).toBeUndefined();
    current().patchPrefs({ selected: 'CYOW', view: 'wx' });
    current().patchPrefs({ view: 'demand' });
    expect(current().prefs.demandSel).toBe('CYUL');
    current().patchPrefs({ selected: 'CYOW' });
    expect(current().prefs.demandContext).toBe('CYOW');
    current().patchPrefs({ view: 'overview' });
    expect(current().prefs.demandContext).toBeUndefined();
    current().patchPrefs({ selected: 'CYHZ', view: 'demand', demandSel: 'CYHZ' });
    expect(current().prefs.demandContext).toBe('CYHZ');
    expect(demandAirports(current().prefs)).not.toContain('CYHZ');
  });

  it('keeps the selected airport aligned without rewriting the saved chart list', async () => {
    const { current } = await boot({ prefs: { view: 'demand', demandAirports: ['CYUL', 'CYYZ', 'KJFK'] } });
    current().setPref('selected', 'CYOW');
    expect(current().prefs).toMatchObject({ demandSel: 'CYOW', demandContext: 'CYOW' });
    current().setPref('demandSel', 'CYYZ');
    expect(current().prefs.selected).toBe('CYYZ');
    expect(current().prefs.demandContext).toBeUndefined();
    current().togglePaused('CYYZ');
    expect(current().prefs.demandSel).toBe(current().prefs.selected);
    current().patchPrefs({ demandSel: 'KJFK' });
    expect(current().prefs.selected).not.toBe('KJFK');
    expect(current().prefs.demandAirports).toEqual(['CYUL', 'CYYZ', 'KJFK']);
  });

  it('keeps acknowledged events for handover and isolates drafts between demo and live', async () => {
    const { current } = await boot({ prefs: { mailText: { hub: 'Keep my edits' } } });
    current().startTracking('live');
    current().pushAlerts([{ id: 'a', kind: 'notam-new', icao: 'CYUL', at: new Date().toISOString(), title: '', notamId: 'A1234' }]);
    current().ackAll();
    expect(current().alerts).toEqual([]);
    expect(current().journal.entries).toHaveLength(1);
    current().startTracking('demo');
    expect(current().prefs.mailText).toBeUndefined();
    expect(current().journal.entries).toEqual([]);
    current().patchPrefs({ mailText: { hub: 'Example' }, hubDismissed: true });
    current().startTracking('live');
    expect(current().prefs.mailText?.hub).toBe('Keep my edits');
    expect(current().prefs.hubDismissed).toBeUndefined();
    current().startTracking('demo');
    expect(current().prefs.mailText?.hub).toBe('Example');
    current().resetAll();
    expect(current().otherMail).toBeUndefined();
  });
});
