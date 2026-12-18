// One upstream request per invocation. Callers reserve the budget and select the provider.
// Never forward an upstream error body or exception message to a client or log.
export interface AIRequest {
  provider: 'openai' | 'claude';
  key: string;
  model: string;
  effort?: string;
  system: string;
  user: string | Array<Record<string, unknown>>;
  maxTokens: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

type Failure = { ok: false; status: number; error: string };
type Answer = { text: string; stop: string | null; usage?: Usage };
export interface StreamDone extends Answer { error: string | null }
type StreamResult = { ok: true; stream: ReadableStream<Uint8Array>; done: Promise<StreamDone> };
type Obj = Record<string, unknown>;
const object = (v: unknown): Obj => v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : {};
const count = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const failed = (status?: number): Failure => status === 429
  ? { ok: false, status: 429, error: 'Rate limited' }
  : { ok: false, status: 502, error: 'AI request unavailable' };

// OpenAI input_tokens includes reads and writes. Output tokens include reasoning.
// Anthropic reports cache reads and creations separately. Missing totals keep the full reserve.
function totals(raw: Obj, openai: boolean): Usage | undefined {
  const { input_tokens: input, output_tokens: output } = raw;
  if (!count(input) || !count(output)) return;
  if (openai) {
    const details=object(raw.input_tokens_details);
    const cacheRead=details.cached_tokens ?? 0, cacheWrite=details.cache_write_tokens ?? 0;
    if (!count(cacheRead) || !count(cacheWrite) || cacheRead+cacheWrite > input) return;
    return {input:input-cacheRead-cacheWrite,output,...(cacheRead?{cacheRead}:{}),...(cacheWrite?{cacheWrite}:{})};
  }
  const cacheRead = raw.cache_read_input_tokens ?? 0;
  const cacheWrite = raw.cache_creation_input_tokens ?? 0;
  if (count(cacheRead) && count(cacheWrite)) return { input, output, cacheRead, cacheWrite };
}

function content(user: AIRequest['user'], openai: boolean) {
  if (typeof user === 'string') return user;
  return user.map(block => {
    if (block.type === 'text' && typeof block.text === 'string')
      return { type: openai ? 'input_text' : 'text', text: block.text };
    const { type, media_type, data } = object(block.source);
    if (block.type !== 'image' || type !== 'base64' || typeof media_type !== 'string' ||
        !/^image\/(?:png|jpeg|webp|gif)$/.test(media_type) || typeof data !== 'string' || !data)
      throw Error('Unsupported input');
    return openai
      ? { type: 'input_image', image_url: 'data:' + media_type + ';base64,' + data, detail: 'high' }
      : { type: 'image', source: { type, media_type, data } };
  });
}

type ModelConfig = Pick<AIRequest,'provider'|'model'|'key'>;
function providerHeaders(o:ModelConfig):Record<string,string> {
  return o.provider==='openai'
    ? { authorization:'Bearer '+o.key }
    : { 'x-api-key':o.key, 'anthropic-version':'2023-06-01' };
}

export async function checkModel(o: ModelConfig):Promise<'verified'|'denied'|'unavailable'> {
  const host=o.provider==='openai'?'https://api.openai.com':'https://api.anthropic.com';
  try {
    const response=await fetch(host+'/v1/models/'+encodeURIComponent(o.model),{
      method:'GET',headers:providerHeaders(o),signal:AbortSignal.timeout(7000),redirect:'error',cache:'no-store',
    });
    if(!response.ok) {
      void response.body?.cancel().catch(()=>{});
      return [401,403,404].includes(response.status)?'denied':'unavailable';
    }
    const model=object(await response.json());
    if (model.id!==o.model || (o.provider==='openai'?model.object:model.type)!=='model') return 'unavailable';
    return 'verified';
  } catch { return 'unavailable'; }
}

async function send(o: AIRequest, stream: boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!o.key.trim() || !o.model.trim() || !Number.isSafeInteger(o.maxTokens) || o.maxTokens < 1 ||
      (o.provider !== 'openai' && o.provider !== 'claude')) throw Error('Invalid AI request');
  const openai = o.provider === 'openai';
  const messages = [{ role: 'user', content: content(o.user, openai) }];
  const headers = { 'content-type': 'application/json', ...providerHeaders(o) };
  const payload = openai ? {
    model: o.model, store: false, stream, input: messages, instructions: o.system || undefined,
    // Inputs change on every refresh. No breakpoints means no prompt cache writes.
    service_tier:'default', prompt_cache_options:{ mode:'explicit' },
    max_output_tokens: o.maxTokens, reasoning: { effort: o.effort ?? 'low' },
  } : {
    model: o.model, stream, max_tokens: o.maxTokens, messages,
    system: !o.system ? undefined : stream
      ? [{ type: 'text', text: o.system, cache_control: { type: 'ephemeral' } }] : o.system,
    output_config: stream && o.effort ? { effort: o.effort } : undefined,
  };
  const endpoint = openai ? 'https://api.openai.com/v1/responses' : 'https://api.anthropic.com/v1/messages';
  const r = await fetch(endpoint, { method: 'POST', signal, redirect: 'error', headers, body: JSON.stringify(payload) });
  if (!r.ok || !r.body) {
    void r.body?.cancel().catch(() => {});
    return failed(r.status);
  }
  return { ok: true as const, body: r.body, response: r };
}

function signalFor(o: AIRequest, cancel?: AbortController) {
  const signals = [AbortSignal.timeout(o.timeoutMs ?? 115_000)];
  if (o.signal) signals.push(o.signal);
  if (cancel) signals.push(cancel.signal);
  return AbortSignal.any(signals);
}

function claudeStop(reason: unknown) {
  return reason === 'end_turn' || reason === 'max_tokens' || reason === 'refusal' ? reason : null;
}

function readAnswer(r: Obj, openai: boolean): Answer {
  const messages = Array.isArray(r.output) ? r.output.map(object).filter(m => m.type === 'message') : [];
  const parts = openai ? messages.flatMap(m => Array.isArray(m.content) ? m.content.map(object) : [])
    : Array.isArray(r.content) ? r.content.map(object) : [];
  const refused = parts.some(p => p.type === 'refusal') || object(r.incomplete_details).reason === 'content_filter';
  const stop = refused ? 'refusal' : !openai ? claudeStop(r.stop_reason)
    : r.status === 'incomplete' && object(r.incomplete_details).reason === 'max_output_tokens' ? 'max_tokens'
    : r.status === 'completed' && !r.error && !messages.some(m => m.status && m.status !== 'completed') ? 'end_turn' : null;
  const text = !stop || stop === 'refusal' ? '' : parts
    .filter(p => p.type === (openai ? 'output_text' : 'text') && typeof p.text === 'string')
    .map(p => p.text).join('');
  return { text, stop, usage: totals(object(r.usage), openai) };
}

export async function completeAI(o: AIRequest): Promise<({ ok: true } & Answer) | Failure> {
  try {
    const signal = signalFor(o);
    const sent = await send(o, false, signal);
    if (!sent.ok) return sent;
    const answer = readAnswer(object(await sent.response.json()), o.provider === 'openai');
    signal.throwIfAborted();
    if (!answer.stop) return failed();
    // Preserve a verified usage receipt but never turn empty output into a completed table.
    if (answer.stop === 'end_turn' && !answer.text.trim()) answer.stop = null;
    return { ok: true, ...answer };
  } catch { return failed(); }
}

const interrupted = 'The AI response was interrupted.';
function warning(done: StreamDone) {
  if (done.error) return interrupted;
  if (done.stop === 'refusal') return 'The AI model declined to answer this request.';
  if (done.stop === 'max_tokens') return 'The answer was cut off at the length limit.';
  return done.text.trim() ? '' : 'The AI model returned no text.';
}

// SSE fields can straddle UTF-8 chunks. Wait for a complete event before parsing its JSON.
async function* events(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decode = new TextDecoder('utf-8', { fatal: true });
  let buffer = '', data: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decode.decode(value, { stream: !done });
    if (done) buffer += '\n\n';
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).replace(/\r$/, '');
      buffer = buffer.slice(end + 1);
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      else if (!line && data.length) {
        const payload = data.join('\n').trim();
        data = [];
        if (payload === '[DONE]') return;
        if (payload) yield object(JSON.parse(payload));
      }
    }
    if (done) return;
  }
}

// The inquiry handler awaits done without consuming the stream, so drain upstream eagerly.
// Only a provider terminal event certifies a response as eligible for reuse.
async function consume(reader: ReadableStreamDefaultReader<Uint8Array>, openai: boolean,
                       emit: (text: string) => void, signal: AbortSignal): Promise<StreamDone> {
  let text = '', stop: string | null = null, refused = false;
  let usage: Usage | undefined, claudeUsage: Obj = {};
  function append(delta: unknown) {
    if (typeof delta !== 'string') throw Error(interrupted);
    if (!refused && delta) { text += delta; emit(delta); }
  }
  try {
    for await (const ev of events(reader)) {
      signal.throwIfAborted();
      if (ev.type === 'error' || ev.type === 'response.failed') throw Error(interrupted);
      if (openai) {
        if (ev.type === 'response.output_text.delta') append(ev.delta);
        if (ev.type === 'response.refusal.delta' || ev.type === 'response.refusal.done') refused = true;
        if (ev.type === 'response.completed' || ev.type === 'response.incomplete') {
          const r = object(ev.response);
          const status = ev.type === 'response.completed' ? 'completed' : 'incomplete';
          if (r.status && r.status !== status) throw Error(interrupted);
          const final = readAnswer({ ...r, status }, true);
          usage = final.usage;
          stop = refused ? 'refusal' : final.stop;
          if (final.text && !text) append(final.text);
          else if (final.text && text !== final.text) throw Error(interrupted);
          break;
        }
      } else if (ev.type === 'content_block_delta') {
        const delta = object(ev.delta);
        if (delta.type === 'text_delta') append(delta.text);
      } else if (ev.type === 'message_start') {
        // message_start may contain a provisional output count. Require a final one.
        claudeUsage = { ...object(object(ev.message).usage), output_tokens: undefined };
      } else if (ev.type === 'message_delta') {
        claudeUsage = { ...claudeUsage, ...object(ev.usage) }; // cumulative, not per-event
        const reason = object(ev.delta).stop_reason;
        if (reason != null) {
          stop = claudeStop(reason);
          usage = totals(claudeUsage, false);
        }
      } else if (ev.type === 'message_stop') break;
    }
    if (!stop || signal.aborted) throw Error(interrupted);
    return { text: stop === 'refusal' ? '' : text, stop, error: null, usage };
  } catch { return { text: '', stop: null, error: interrupted, usage }; }
}

export async function streamAI(o: AIRequest): Promise<StreamResult | Failure> {
  try {
    const cancel = new AbortController();
    const signal = signalFor(o, cancel);
    const sent = await send(o, true, signal);
    if (!sent.ok) return sent;
    const reader = sent.body.getReader();
    const stopReading = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', stopReading, { once: true });
    if (signal.aborted) stopReading();
    const enc = new TextEncoder();
    let done!: Promise<StreamDone>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const emit = (s: string) => { if (!cancel.signal.aborted) controller.enqueue(enc.encode(s)); };
        done = consume(reader, o.provider === 'openai', emit, signal).then(result => {
          signal.removeEventListener('abort', stopReading);
          stopReading();
          if (!cancel.signal.aborted) {
            const note = warning(result);
            if (note) emit('\n\n[' + note + ']');
            controller.close();
          }
          return result;
        });
      },
      cancel() { cancel.abort(); },
    });
    return { ok: true, stream, done };
  } catch { return failed(); }
}
