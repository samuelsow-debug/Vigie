import { useEffect, useId, useState } from 'react';
import { aiHeaders, aiName, useAIProvider, type AIProvider } from '../ai';
import { useLive, usePersist } from '../store';
import './aiSettings.css';

const providers = ['openai', 'claude'] as const;
type Limits = { dailyUSD: number; monthlyUSD: number };
type Budget = Limits & {
  available: boolean; day: string; month: string;
  dayUsedUSD: number; monthUsedUSD: number; maxDailyUSD: number; maxMonthlyUSD: number;
  dayCalls: number; monthCalls: number; maxDayCalls: number; maxMonthCalls: number;
};
type Status = { providers: Record<AIProvider,{ configured: boolean; model: string }>; budget: Budget };

async function loadStatus(signal: AbortSignal, limits?: Limits): Promise<Status> {
  const reply = await fetch('/api/ocr?what=' + (limits ? 'ai-limits' : 'ai-status'), {
    credentials: 'same-origin', cache: 'no-store', signal,
    ...(limits ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Vigie-Settings': '1' },
      body: JSON.stringify(limits) } : {}),
  });
  if (reply.status === 401) useLive.getState().setUi({ authRequired: true });
  if (limits && reply.status === 429) throw Error('Limit changes exhausted');
  if (!reply.ok) throw Error('Settings unavailable');
  const state: Status = await reply.json();
  const b = state?.budget;
  if (!b || typeof b.available !== 'boolean' ||
      !providers.every(id => typeof state.providers?.[id]?.configured === 'boolean' && typeof state.providers[id].model === 'string') ||
      (b.available && ![b.dailyUSD,b.monthlyUSD,b.dayUsedUSD,b.monthUsedUSD,b.maxDailyUSD,b.maxMonthlyUSD,
        b.dayCalls,b.monthCalls,b.maxDayCalls,b.maxMonthCalls].every(n => Number.isFinite(n) && n >= 0))) {
    throw Error('Invalid AI settings');
  }
  return state;
}

// Both decimal separators are common on Canadian keyboards. Reject exponents and fractional cents.
export function parseLimit(raw: string, max: number): number | null {
  const s = raw.trim().replace(',', '.');
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n <= max ? n : null;
}

function amount(value: number, fr: boolean): string {
  const text = value > 0 && value < 0.01 ? '<0.01' : value.toFixed(2);
  return fr ? text.replace('.', ',') : text;
}

export function BudgetPanel({ budget: b, fr, updated }: {
  budget: Budget; fr: boolean; updated: (data: Status) => void;
}) {
  const [draft, edit] = useState<{ day: string; month: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<'saved' | 'error' | 'limited' | null>(null);
  const formId = useId();
  const label = (en: string, french: string) => fr ? french : en;
  const dailyUSD = draft && parseLimit(draft.day, b.maxDailyUSD);
  const monthlyUSD = draft && parseLimit(draft.month, b.maxMonthlyUSD);
  const changed = dailyUSD !== b.dailyUSD || monthlyUSD !== b.monthlyUSD;
  const paused = !b.dailyUSD || !b.monthlyUSD;
  const rows = [
    { key: 'day', title: label('Today', 'Aujourd’hui'), period: b.day, used: b.dayUsedUSD, cap: b.dailyUSD,
      calls: b.dayCalls, max: b.maxDayCalls },
    { key: 'month', title: label('This month', 'Ce mois'), period: b.month, used: b.monthUsedUSD, cap: b.monthlyUSD,
      calls: b.monthCalls, max: b.maxMonthCalls },
  ];
  const reached = rows.some(r => r.used >= r.cap || r.calls >= r.max);
  function toggle() {
    setNotice(null);
    edit(draft ? null : { day: amount(b.dailyUSD, fr), month: amount(b.monthlyUSD, fr) });
  }
  async function save() {
    if (!b.available || pending || !draft || !changed || dailyUSD == null || monthlyUSD == null) return;
    setPending(true);
    setNotice(null);
    try {
      const state = await loadStatus(AbortSignal.timeout(15000), { dailyUSD, monthlyUSD });
      updated(state);
      if (!state.budget.available || state.budget.dailyUSD !== dailyUSD || state.budget.monthlyUSD !== monthlyUSD) {
        setNotice('error');
        return;
      }
      edit(null);
      setNotice('saved');
    } catch (e) { setNotice(e instanceof Error && e.message === 'Limit changes exhausted' ? 'limited' : 'error'); }
    finally { setPending(false); }
  }
  if (!b.available) return <p className="ai-caution" role="status">
    {label('Budget check unavailable. AI requests are paused.', 'Vérification du budget indisponible. Les requêtes IA sont suspendues.')}
  </p>;
  return <div className="ai-budget">
    <div className="ai-line">
      <strong>{label('Shared budget', 'Budget partagé')} · USD</strong>
      <button type="button" className="linkish" aria-expanded={draft !== null} aria-controls={formId} disabled={pending} onClick={toggle}>
        {draft ? label('Cancel', 'Annuler') : label('Edit limits', 'Modifier les limites')}
      </button>
    </div>
    <table>
      <thead><tr>
        <th scope="col">UTC</th>
        <th scope="col">{label('Est. cost / limit', 'Coût estimé / limite')}</th>
        <th scope="col">{label('Requests', 'Requêtes')}</th>
      </tr></thead>
      <tbody>{rows.map(r => <tr key={r.key}>
        <th scope="row" title={r.period}>{r.title}</th>
        <td className={r.used >= r.cap ? 'ai-caution' : ''}>
          <b>{amount(r.used, fr)}</b> / {amount(r.cap, fr)}
          <div aria-hidden="true" className="ai-meter">
            <span style={{ width: (r.cap ? Math.min(100, 100 * r.used / r.cap) : 0) + '%' }} />
          </div>
        </td>
        <td className={r.calls >= r.max ? 'ai-caution' : ''}>{r.calls} / {r.max}</td>
      </tr>)}</tbody>
    </table>
    {reached && <p role="status" className="ai-caution">{paused
      ? label('AI requests paused. A limit is set to zero.', 'Requêtes IA suspendues. Une limite est fixée à zéro.')
      : label('Shared limit reached. AI requests are paused.', 'Limite partagée atteinte. Les requêtes IA sont suspendues.')}</p>}
    <div id={formId} hidden={!draft}>
      {draft && <form onSubmit={e => { e.preventDefault(); void save(); }}>
        <div className="ai-pair">
          {([
            ['day', label('Daily', 'Par jour'), b.maxDailyUSD, dailyUSD],
            ['month', label('Monthly', 'Par mois'), b.maxMonthlyUSD, monthlyUSD],
          ] as const).map(([key,title,max,value]) => <label key={key}>
            {title} · USD
            <input type="text" inputMode="decimal" required maxLength={8} value={draft[key]} disabled={pending}
              aria-invalid={value === null} aria-describedby={formId + key}
              onChange={e => { edit({ ...draft, [key]: e.target.value }); setNotice(null); }} />
            <span id={formId + key} className={value === null ? 'ai-caution' : 'muted'}>
              {value === null ? label('Use 0 to ', 'Entrez de 0 à ') : 'Max. '}{amount(max, fr)}
            </span>
          </label>)}
        </div>
        <p>{label('Zero pauses AI for everyone. Usage resets at 0000Z daily and on the first of each month.',
          'Zéro suspend l’IA pour tous. Les compteurs repartent à 0000Z chaque jour et le premier du mois.')}</p>
        <button type="submit" className="btn btn-sm" disabled={pending || !changed || dailyUSD == null || monthlyUSD == null}>
          {pending ? label('Saving…', 'Enregistrement…') : label('Apply limits', 'Appliquer les limites')}
        </button>
      </form>}
    </div>
    {notice === 'saved' && <p className="ai-success" role="status">{label('Shared limits saved.', 'Limites partagées enregistrées.')}</p>}
    {notice === 'limited' && <p className="ai-caution" role="alert">
      {label('Limits unchanged. VIGIE allows 20 budget changes per month.',
        'Limites inchangées. VIGIE autorise 20 modifications du budget par mois.')}
    </p>}
    {notice === 'error' && <p className="ai-caution" role="alert">
      {label('Could not confirm the limits. Reopen Settings to verify.', 'Limites non confirmées. Rouvrez les paramètres pour vérifier.')}
    </p>}
    <p className="muted">{label('Both providers and all users share these limits. Estimates include pending requests and may differ from the invoice.',
      'Limites communes aux deux fournisseurs et à tous les utilisateurs. Les estimations incluent les requêtes en cours et peuvent différer de la facture.')}</p>
  </div>;
}

function ModelAccess({ provider, model, fr }: { provider: AIProvider; model: string; fr: boolean }) {
  const [result, setResult] = useState<'idle' | 'pending' | 'verified' | 'denied' | 'unavailable'>('idle');
  const label = (en: string, french: string) => fr ? french : en;
  async function check() {
    if (result === 'pending') return;
    setResult('pending');
    try {
      const response = await fetch('/api/ocr?what=ai-check', {
        method: 'POST', headers: aiHeaders(provider), credentials: 'same-origin',
        cache: 'no-store', signal: AbortSignal.timeout(12000),
      });
      if (response.status === 401) useLive.getState().setUi({ authRequired: true });
      if (!response.ok) throw Error('Check unavailable');
      const data = await response.json();
      setResult(data?.model === model && (data.access === 'verified' || data.access === 'denied')
        ? data.access : 'unavailable');
    } catch { setResult('unavailable'); }
  }
  const messages = {
    idle: '', pending: label('Checking…', 'Vérification…'),
    verified: label('API recognizes this model. No generation or billing test.', 'Modèle reconnu par l’API. Aucun test de génération ou de facturation.'),
    denied: label('Access to model information denied.', 'Accès aux informations du modèle refusé.'),
    unavailable: label('Could not verify this model. Try again.', 'Vérification du modèle impossible. Réessayez.'),
  };
  return <div className="ai-line">
    <button type="button" className="linkish" onClick={check} disabled={result === 'pending'}>
      {label('Check model access', 'Vérifier l’accès au modèle')}
    </button>
    <span role="status" className={result === 'verified' ? 'ai-success' : result === 'pending' ? 'muted' : 'ai-caution'}>
      {messages[result]}
    </span>
  </div>;
}

export function AISettings() {
  const provider = useAIProvider();
  const setPref = usePersist(s => s.setPref);
  const fr = usePersist(s => s.prefs.lang === 'fr');
  const [status, setStatus] = useState<Status | null>(null);
  const [failure, failed] = useState(false);
  const [attempt, retry] = useState(0);
  const id = useId();
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    void loadStatus(signal).then(data => { if (!controller.signal.aborted) setStatus(data); })
      .catch(() => { if (!controller.signal.aborted) failed(true); });
    return () => controller.abort();
  }, [attempt]);
  const missing = status && !status.providers[provider].configured;
  const alternative = providers.find(p => p !== provider && status?.providers[p].configured);
  return <section className="set ai-settings" aria-labelledby={id}>
    <div className="ai-line">
      <h4 id={id}>{fr ? 'Fournisseur IA' : 'AI provider'}</h4>
      <span className="muted">{fr ? 'Ce navigateur' : 'This browser'}</span>
    </div>
    <div className="ai-pair" role="radiogroup" aria-labelledby={id}>
      {providers.map(key => {
        const model = status?.providers[key];
        return <label key={key} className="ai-option" data-chosen={provider === key}>
          <input type="radio" name={id} value={key} checked={provider === key} aria-label={aiName(key)} aria-describedby={id+key}
            onChange={() => setPref('aiProvider', key)} />
          <span>
            <strong>{aiName(key)}</strong>
            {key === 'openai' && <span className="ai-default">{fr ? 'Par défaut' : 'Default'}</span>}
          </span>
          <span id={id+key} className={model?.configured === false ? 'ai-caution' : 'muted'}
            title={model?.configured ? fr ? 'Modèle d’analyse configuré' : 'Configured analysis model' : undefined}>{model
            ? model.configured ? model.model : fr ? 'Non configuré' : 'Not configured'
            : failure ? fr ? 'État inconnu' : 'Status unknown' : '…'}</span>
        </label>;
      })}
    </div>
    {missing && <p role="status" className="ai-caution">{alternative
      ? fr ? `Sélectionnez ${aiName(alternative)} pour utiliser l’IA en attendant la configuration du fournisseur choisi.`
        : `Select ${aiName(alternative)} to use AI until ${aiName(provider)} is configured.`
      : fr ? 'Aucun fournisseur IA configuré sur le serveur.' : 'No AI provider is configured on the server.'}</p>}
    <p className="muted">{fr ? 'L’IA intervient à votre demande, avec le fournisseur choisi uniquement.' : 'AI runs on request with the selected provider only.'}</p>
    {status?.providers[provider].configured && status.providers[provider].model &&
      <ModelAccess key={provider + status.providers[provider].model} provider={provider} model={status.providers[provider].model} fr={fr} />}
    {status && <BudgetPanel budget={status.budget} fr={fr} updated={setStatus} />}
    {!status && !failure && <p className="muted" role="status">{fr ? 'Vérification des limites…' : 'Checking limits…'}</p>}
    {(failure || status?.budget.available === false) && <div className="ai-line">
      {failure && <span role="status" className="ai-caution">{fr ? 'État du service indisponible.' : 'Service status unavailable.'}</span>}
      <button type="button" className="linkish" onClick={() => { failed(false); setStatus(null); retry(v => v + 1); }}>
        {fr ? 'Réessayer' : 'Retry'}
      </button>
    </div>}
  </section>;
}
