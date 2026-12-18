import { afterEach, expect, it, vi } from 'vitest';
import { handleOcr, _resetAssess } from '../server/handlers';
import { sessionToken } from '../server/http';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); _resetAssess(); });
it('answers scoped planning questions through the protected endpoint with bounded, untrusted context', async () => {
  vi.stubEnv('VIGIE_PASSCODE', 'test-session');
  vi.stubEnv('ANTHROPIC_API_KEY', 'mock-only');
  const cookie = 'vigie_session=' + await sessionToken('test-session');
  const payload = { scope: 'east', lang: 'fr', context: 'Report for CYUL', log: 'excluded private note',
    inquiry: { question: 'Montréal ?', history: [], demo: true } };
  const post = (body: unknown, auth = true) => handleOcr(new Request('https://example.test/api/ocr?what=briefing',
    { method: 'POST', headers: { 'x-vigie-ai':'claude', cookie: auth ? cookie : '', 'content-type':'application/json' }, body: JSON.stringify(body) }));
  expect((await post(payload,false)).status).toBe(401);
  expect((await post({ ...payload, scope: 'other' })).status).toBe(400);
  expect((await post({ ...payload, inquiry: { question: '' } })).status).toBe(400);
  expect((await post({ ...payload, context: 'X'.repeat(51000) })).status).toBe(413);
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url, init) => {
    sent.push(init.body);
    return new Response('data: ' + JSON.stringify({ type:'content_block_delta', delta:{ type:'text_delta',text:'Confirm with NTMU' } }) +
      '\n\ndata: ' + JSON.stringify({type:'message_delta',delta:{stop_reason:'end_turn'}}) + '\n');
  }));
  const response = await post(payload);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect((await response.json()).answer).toBe('Confirm with NTMU');
  const system = JSON.parse(sent[0]).system[0].text;
  expect(system).toContain('Canadian French');
  expect(system).toContain('Eastern operations');
  expect(system).toContain('simulated');
  expect(system).not.toContain('Montréal');
  expect(sent[0]).toContain('Report for CYUL');
  expect(sent[0]).not.toContain('excluded private note');
  vi.stubEnv('ANTHROPIC_API_KEY','');
  expect((await post(payload)).status).toBe(501);
});
