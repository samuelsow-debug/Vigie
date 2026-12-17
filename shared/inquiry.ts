// Questions are sent only on explicit submission. Bound the context independently of the full briefing.
export const questionLimit = 1000;
export const historyLimit = 3;
export const answerLimit = 2400;
export const referenceLimit = 6000;
export interface Turn { question: string; answer: string; at: string }
export interface Inquiry {
  question: string;
  history: Turn[];
  reference?: { text: string; at: string };
  demo: boolean;
}
const valid = (s: unknown, max: number): s is string =>
  typeof s === 'string' && s.length <= max && !!s.trim();
const stamp = (s: unknown): s is string => valid(s, 32) && Number.isFinite(Date.parse(s));

// Rebuild each field. Callers cannot supply message roles, model settings or system prompts.
export function parseInquiry(input: unknown): Inquiry | null {
  const q = input as Inquiry | undefined;
  if (!q || !valid(q.question, questionLimit) || !Array.isArray(q.history) || q.history.length > historyLimit || typeof q.demo !== 'boolean') return null;
  const history: Turn[] = [];
  for (const turn of q.history) {
    if (!turn || !valid(turn.question, questionLimit) || !valid(turn.answer, answerLimit) || !stamp(turn.at)) return null;
    history.push({ question: turn.question, answer: turn.answer, at: turn.at });
  }
  const ref = q.reference;
  if (ref !== undefined && (!ref || !valid(ref.text, referenceLimit) || !stamp(ref.at))) return null;
  return { question: q.question.trim(), history, demo: q.demo, ...(ref ? { reference: { text: ref.text, at: ref.at } } : {}) };
}
