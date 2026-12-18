import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { AISettings, BudgetPanel, parseLimit } from '../src/components/AISettings';

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe('AI provider controls', () => {
  it('selects OpenAI in an older workspace, stores Claude locally and resets to OpenAI', async () => {
    vi.resetModules();
    let saved = JSON.stringify({ state:{ prefs:{lang:'fr'} },version:2 });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('localStorage', {
      getItem: (key:string) => key==='vigie.v1'?saved:null,
      setItem: (key:string, value:string) => { if(key==='vigie.v1') saved=value; },
    });
    const { usePersist } = await import('../src/store');
    const { aiHeaders, currentProvider, aiName } = await import('../src/ai');
    expect(currentProvider()).toBe('openai');
    expect(aiHeaders()).toEqual({ 'X-Vigie-AI':'openai' });
    usePersist.getState().setPref('aiProvider','claude');
    expect(JSON.parse(saved).state.prefs.aiProvider).toBe('claude');
    await usePersist.persist.rehydrate();
    expect(currentProvider()).toBe('claude');
    expect(aiName()).toBe('Claude');
    expect(aiHeaders()).toEqual({ 'X-Vigie-AI':'claude' });
    expect(aiHeaders('openai')).toEqual({ 'X-Vigie-AI':'openai' });
    expect(fetch).not.toHaveBeenCalled();
    saved=JSON.stringify({ state:{ prefs:{lang:'fr',aiProvider:'unsupported'} },version:2 });
    await usePersist.persist.rehydrate();
    expect(currentProvider()).toBe('openai');
    expect(usePersist.getState().prefs.lang).toBe('fr');
    usePersist.getState().setPref('aiProvider','claude');
    usePersist.getState().resetAll();
    expect(currentProvider()).toBe('openai');
  });

  it('offers exactly two provider choices without a client key field', () => {
    const html=render(<AISettings />);
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html).toContain('OpenAI');
    expect(html).toContain('Claude');
    expect(html).not.toMatch(/API_KEY|type="password"/);
  });

  it('uses the provider from the request and distinguishes budget, request and service errors', async () => {
    const { aiFailure } = await import('../src/ai');
    expect(aiFailure(501,'en','claude')).toContain('Claude');
    expect(aiFailure(501,'fr','openai')).toContain('OpenAI');
    expect(aiFailure(402,'fr')).toContain('budget');
    expect(aiFailure(429,'en')).toContain('Request limit');
    expect(aiFailure(503,'en')).toContain('budget check');
    expect(aiFailure(502,'en')).toBeNull();
  });
});

const budget = { available:true, day:'2026-12-18', month:'2026-12', dailyUSD:2, monthlyUSD:10,
  dayUsedUSD:0.005, monthUsedUSD:2.03, dayCalls:2, monthCalls:38, maxDayCalls:12, maxMonthCalls:150,
  maxDailyUSD:5, maxMonthlyUSD:25 };
const panel=(patch: Partial<typeof budget> = {}, fr=false) =>
  render(<BudgetPanel budget={{...budget,...patch}} fr={fr} updated={()=>{}}/>);

describe('AI spending limits',()=>{
  it('accepts decimal commas, cents and zero while rejecting invalid amounts',()=>{
    expect(parseLimit('0',5)).toBe(0);
    expect(parseLimit('2,03',5)).toBe(2.03);
    expect(parseLimit('.50',5)).toBe(0.5);
    expect(parseLimit('5.00',5)).toBe(5);
    for(const input of ['', ' ', '-1', '5.01', '0.001', '3e-2', '1,2.3', 'Infinity']) expect(parseLimit(input,5)).toBeNull();
  });
  it('shows UTC usage, monetary caps and request caps in both languages',()=>{
    const english=panel(), french=panel({},true);
    expect(english).toContain('UTC');
    expect(english).toContain('2 / 12');
    expect(english).toContain('38 / 150');
    expect(english).toContain('&lt;0.01');
    expect(english).toContain('2.03');
    expect(french).toContain('2,03');
    expect(french).toContain('Modifier les limites');
    expect(panel({dayCalls:12})).toContain('Shared limit reached');
    expect(panel({monthUsedUSD:10})).toContain('Shared limit reached');
    expect(panel({monthlyUSD:0})).toContain('A limit is set to zero');
  });
  it('hides editing and usage while the server cannot verify the budget',()=>{
    const html=panel({available:false});
    expect(html).toContain('Budget check unavailable');
    expect(html).not.toContain('Edit limits');
    expect(html).not.toContain('2.03');
  });
});
