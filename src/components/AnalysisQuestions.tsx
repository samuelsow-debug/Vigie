import { useEffect, useId, useRef, useState } from 'react';
import { answerLimit, historyLimit, questionLimit, referenceLimit, type Inquiry, type Turn } from '../../shared/inquiry';
import { useT } from '../i18n';
import { useLive, usePersist } from '../store';
import { aiFailure, aiHeaders, aiName, useAIProvider, type AIProvider } from '../ai';
import { Icon } from '../ui';
import './analysisQuestions.css';

interface Props {
  kind: 'wxdisc' | 'assess' | 'briefing';
  onAppend?: (text: string) => void;
  icao: string;
  period: string;
  scope: string;
  dataKey: string;
  demo: boolean;
  reference?: { text: string; at: string } | null;
  prepare: (signal: AbortSignal) => Promise<object>;
}
type Exchange = Turn & { dataKey: string };
// Keep only a few conversations in this tab. Never persist free text with the workspace.
const threads = new Map<string, Exchange[]>();
useLive.subscribe((s, prev) => { if (s.ui.authRequired && !prev.ui.authRequired) threads.clear(); });

export function AnalysisQuestions(props: Props) {
  const locked = useLive(s => s.ui.authRequired);
  const id = [props.kind, props.scope, props.demo].join('|');
  return locked ? null : <QuestionDraft key={id} {...props} id={id} />;
}

// An unsent question belongs to the user. Only submitted exchanges belong to a provider.
function QuestionDraft({ id, ...props }: Props & { id: string }) {
  const provider = useAIProvider();
  const [draft, setDraft] = useState('');
  return <Conversation key={provider} {...props} id={provider + '|' + id}
    provider={provider} draft={draft} setDraft={setDraft}/>;
}

function Conversation({ kind, onAppend, icao, period, id, dataKey, demo, reference, prepare,
  provider, draft, setDraft }: Props & { id: string; provider: AIProvider; draft: string; setDraft: (draft:string)=>void }) {
  const t = useT();
  const lang = usePersist(s=>s.prefs.lang);
  const inputId = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const active = useRef<AbortController | null>(null);
  const [turns, setTurns] = useState<Exchange[]>(() => threads.get(id) ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string|number>('');
  const [copied, setCopied] = useState('');
  const [tips, setTips] = useState(false);
  const latest = turns.at(-1);
  const mode = demo ? t(kind === 'wxdisc' ? 'ask.liveWx' : 'ask.sim') : '';
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight + 2, 150) + 'px';
  }, [draft]);

  const stop = () => {
    active.current?.abort();
    active.current = null;
    setBusy(false);
  };
  const send = async () => {
    const question = draft.trim();
    if (!question || active.current) return;
    const ac = new AbortController();
    active.current = ac;
    setBusy(true);
    setError('');
    setTips(false);
    const signal = AbortSignal.any([ac.signal, AbortSignal.timeout(125000)]);
    const inquiry: Inquiry = {
      question, demo,
      history: turns.slice(-historyLimit).map(({ question, answer, at }) => ({ question, answer: answer.slice(0, answerLimit), at })),
      ...(reference?.text.trim() ? { reference: { at: reference.at, text: reference.text.slice(0, referenceLimit) } } : {}),
    };
    try {
      const body = await prepare(signal);
      if (ac.signal.aborted) return;
      const response = await fetch('/api/ocr?what=' + kind, {
        method: 'POST', signal, cache: 'no-store', headers: { 'content-type': 'application/json', ...aiHeaders(provider) },
        body: JSON.stringify({ ...body, inquiry }),
      });
      if (ac.signal.aborted) return;
      if (!response.ok) {
        const errors: Record<number,string> = { 400: 'check', 401: 'login', 404: 'missing', 413: 'check' };
        setError(errors[response.status] ?? response.status);
        return;
      }
      const result = await response.json();
      if (ac.signal.aborted) return;
      if (typeof result.answer !== 'string' || !result.answer.trim() || !Number.isFinite(Date.parse(result.at))) throw Error();
      const next = [...turns, { question, answer: result.answer, at: result.at, dataKey }].slice(-historyLimit - 1);
      threads.delete(id);
      threads.set(id, next);
      if (threads.size > 8) threads.delete(threads.keys().next().value!);
      setTurns(next);
      setDraft('');
      setCopied('');
    } catch {
      if (!ac.signal.aborted) setError('error');
    } finally {
      if (active.current === ac) { active.current = null; setBusy(false); }
    }
  };
  // Display emphasis as React text nodes, without interpreting links or HTML.
  const copy = async (turn: Exchange) => {
    try {
      await navigator.clipboard.writeText([icao + ' · ' + period, mode, turn.question, turn.answer.replace(/\*\*([^*\n]+)\*\*/g,'$1')].filter(Boolean).join('\n\n'));
      setCopied(turn.at);
      setTimeout(() => setCopied(''), 1800);
    } catch { setCopied('failed'); }
  };
  const exchange = (turn: Exchange) => <article className="aq-turn" key={turn.at}>
    <strong>{turn.question}</strong>
    <p>{turn.answer.replace(/^- /gm,'• ').split(/\*\*([^*\n]+)\*\*/g).map((part,i)=>i%2 ? <b key={i}>{part}</b> : part)}</p>
    <div className="aq-line small muted">
      <span>{t('wd.by', { t: new Date(turn.at).toISOString().slice(11,16).replace(':','') + 'Z' })}</span>
      <button type="button" className="btn btn-sm btn-quiet" onClick={() => copy(turn)}>
        <Icon.copy/>{t(copied === turn.at ? 'gdp.copied' : 'ask.copy')}</button>
      {onAppend && <button className="btn btn-sm" type="button" onClick={() =>
        onAppend(turn.answer.replace(/\*\*([^*\n]+)\*\*/g,'$1'))}>{t('ask.append')}</button>}
    </div>
    {turn.dataKey !== dataKey && <div className="src-warn">{t('ask.changed')}</div>}
  </article>;

  return <section className="aq" data-questions={kind} data-ai-provider={provider} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setTips(false); }} aria-labelledby={inputId+'-label'}>
    <div className="aq-head aq-line">
      <label id={inputId+'-label'} htmlFor={inputId}>
        <svg aria-hidden="true" width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M3 3h14v11H9l-5 4v-4H3zM6 7h8m-8 3h5"/></svg>
        {t(`ask.${kind}`)}
      </label>
      <span className="aq-scope">{aiName(provider)} · {icao} · {period}</span>
      {mode && <span className="src-warn">{mode}</span>}
      {latest && !busy && <button type="button" className="btn btn-sm btn-quiet" data-ask-clear
        onClick={() => { threads.delete(id); setTurns([]); setError(''); setDraft(''); setCopied(''); }}>{t('ask.clear')}</button>}
    </div>
    {turns.length > 1 && <details key={latest?.at}><summary>{t('ask.previous',{ n:turns.length-1 })}</summary>{turns.slice(0,-1).map(exchange)}</details>}
    <div aria-live="polite">{latest && exchange(latest)}</div>
    {copied === 'failed' && <span role="status">{t('ask.failedCopy')}</span>}
    <form className="aq-form" onSubmit={e => { e.preventDefault(); void send(); }}>
      <textarea id={inputId} ref={box} rows={1} maxLength={questionLimit} readOnly={busy} value={draft}
        placeholder={t(latest ? 'ask.next' : kind === 'briefing' ? 'ask.briefPlaceholder' : 'ask.question')} aria-describedby={inputId+'-hint'}
        onFocus={() => setTips(true)} onChange={e => { setDraft(e.target.value); setError(''); }}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
          if (e.key === 'Escape') { e.stopPropagation(); if (busy) stop(); else { setTips(false); box.current?.blur(); } }
        }}/>
      {busy ? <button key="stop" className="btn btn-sm" type="button" data-ask-stop onClick={stop}>{t('ask.stop')}</button> :
        <button key="send" className="btn btn-sm primary" type="submit" disabled={!draft.trim()} data-ask-send>
          {t('ask.send')}<svg width="15" height="15" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M3 8h10M8 3l5 5-5 5"/></svg>
        </button>}
    </form>
    {tips && !draft && !busy && !latest && <div className="aq-suggestions">
      {[1,2,3].map(i => <button type="button" key={i} onMouseDown={e => e.preventDefault()} onClick={() => { setDraft(t(`ask.${kind}.${i}`)); box.current?.focus(); }}>{t(`ask.${kind}.${i}`)}</button>)}
    </div>}
    {busy && <div role="status" className="small cc-thinking">{t('ask.busy')}</div>}
    {error && <div className="src-warn" role="alert">{typeof error === 'number' ? aiFailure(error,lang,provider) ?? t('ask.error') : t(`ask.${error}`)}</div>}
    <div id={inputId+'-hint'} className={tips || draft || latest ? 'aq-hint' : 'sr'}>{t(kind === 'briefing' ? (onAppend ? 'ask.briefHint' : 'ask.scenarioHint') : 'ask.hint', { provider: aiName(provider) })}
      {draft.length >= questionLimit - 100 && <span> · {draft.length}/{questionLimit}</span>}</div>
  </section>;
}
