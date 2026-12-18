// Plain-text briefing streams can end with a diagnostic even after a 200 response.
// Only complete answers may be copied, cached or included in a later conversation.
const failure = /\[(?:The AI model declined to answer this request|The answer was cut off at the length limit|The AI model returned no text|The AI response was interrupted)\.\]\s*$/;

export async function readBriefing(body: ReadableStream<Uint8Array>, signal: AbortSignal,
  preview: (text:string)=>void): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    for (;;) {
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) break;
      text += decoder.decode(part.value, {stream:true});
      if (!failure.test(text)) preview(text);
    }
    text += decoder.decode();
    if (!text.trim() || failure.test(text)) throw Error('Incomplete briefing');
    return text;
  } finally {
    reader.releaseLock();
  }
}
