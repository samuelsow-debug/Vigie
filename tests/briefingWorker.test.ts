import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOUD_EVENT_TYPE_V2BETA } from '@vercel/queue';
import { POST } from '../server/entries/briefing-worker';
import { runScheduledBriefing } from '../server/briefingSchedule';

vi.mock('../server/briefingSchedule', () => ({ runScheduledBriefing: vi.fn() }));

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('dedicated private briefing consumer', () => {
  it('keeps each native trigger on its own function and leaves the browser API public', () => {
    const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
    expect(config.functions['api/capture.js'].experimentalTriggers).toEqual([{ type: 'schedule/v1beta' }]);
    expect(config.functions['api/briefing-worker.js'].experimentalTriggers).toEqual([
      { type: 'queue/v2beta', topic: 'vigie-weather-briefings', maxDeliveries: 5 },
    ]);
    expect(config.functions['api/wx.js']).not.toHaveProperty('experimentalTriggers');
    expect(config.functions['api/briefing-worker.js'].maxDuration).toBe(90);
    expect(Object.values(config.schedules).every((s: any) => s.function === 'api/capture')).toBe(true);
  });

  it('uses the real SDK envelope validation before delivering a queue payload', async () => {
    const response = await POST(new Request('https://vigieaero.ca/api/briefing-worker', {
      method: 'POST', headers: { 'ce-type': CLOUD_EVENT_TYPE_V2BETA, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'untrusted-body', revision: 1 }),
    }));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain('Missing required CloudEvent');
    expect(runScheduledBriefing).not.toHaveBeenCalled();
  });

  it('does not treat an ordinary browser mutation as a queue delivery', async () => {
    const response = await POST(new Request('https://vigieaero.ca/api/briefing-worker?what=briefings', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-vigie-briefing': '1' },
      body: JSON.stringify({ action: 'run', language: 'en' }),
    }));
    expect(response.status).toBe(400);
    expect(runScheduledBriefing).not.toHaveBeenCalled();
  });
});
