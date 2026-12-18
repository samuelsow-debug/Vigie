import { describe, expect, it, vi } from 'vitest';
import { readBriefing } from '../src/aiReply';

function stream(text: string) {
  // Split the provider's response at every byte, including accented characters and diagnostics.
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of new TextEncoder().encode(text)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
}

describe('AI briefing streams', () => {
  it('previews complete UTF-8 characters and returns the original briefing', async () => {
    const preview = vi.fn();
    const text = '## Météo\n• Montréal';
    expect(await readBriefing(stream(text), new AbortController().signal, preview)).toBe(text);
    expect(preview).toHaveBeenLastCalledWith(text);
    expect(preview.mock.calls.every(([fragment]) => text.startsWith(fragment))).toBe(true);
  });

  it.each([
    '   \n',
    '[The AI model declined to answer this request.]',
    '[The AI model returned no text.]',
    'Partial briefing\n[The answer was cut off at the length limit.]\n',
    'Partial briefing\n[The AI response was interrupted.]',
  ])('rejects empty or incomplete answers before caching %s', async text => {
    await expect(readBriefing(stream(text), new AbortController().signal, vi.fn())).rejects.toThrow('Incomplete briefing');
  });

  it('discards results after cancellation, including a change of provider', async () => {
    const ac = new AbortController();
    const preview = vi.fn(() => ac.abort());
    const source = stream('old provider');
    await expect(readBriefing(source, ac.signal, preview)).rejects.toMatchObject({name:'AbortError'});
    expect(preview).toHaveBeenCalledTimes(1);
    expect(source.locked).toBe(false);
  });
});
