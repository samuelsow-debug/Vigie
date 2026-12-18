import { useId, useRef, useState } from 'react';
import { AnalysisQuestions } from '../components/AnalysisQuestions';
import { aiName, useAIProvider } from '../ai';
import { usePersist } from '../store';
import { Icon } from '../ui';
import { useShift } from './Provider';
import { z } from './model';
import { east } from './planning';
import './impactBrief.css';

type Inputs = {
  id: string;
  from: number;
  until: number;
  facts: string[];
  questions: { unit: string; text: string }[];
};

const logLimit = 600;
const pinPrefix = 'impact|';
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const stamp = (ms: number) => day(ms) + ' ' + z(ms);

export function impactNote({ id, from, until, facts, questions }: Inputs, now: number, demo: boolean, fr: boolean) {
  const period = stamp(from) + '–' + (day(from) === day(until) ? z(until) : stamp(until));
  const heading = [demo && (fr ? 'DÉMO' : 'DEMO'), id, period].filter(Boolean).join(' · ');
  const snapshot = (fr ? 'Situation à ' : 'As of ') + (day(now) === day(from) ? z(now) : stamp(now));
  const lines = facts.map(f => f.trim()).filter(Boolean);
  const units = new Map<string, string[]>();
  for (const { unit, text } of questions) {
    if (!text.trim()) continue;
    const list = units.get(unit) ?? [];
    list.push(text.trim());
    units.set(unit, list);
  }
  const prompts = [...units].flatMap(([unit, items]) => items.map(item => unit + ' · ' + item));
  const parts = [heading, ...lines, ...prompts];
  const text = [heading + ' · ' + snapshot, ...lines.map(line => '• ' + line), ...prompts].join('\n');
  return { period, heading, snapshot, lines, units, prompts, text, dataKey: JSON.stringify(parts) };
}

function usePins() {
  const { callDrafts, setCallDrafts } = useShift();
  const remove = (key: string) => setCallDrafts(old => {
    const next = { ...old };
    delete next[key];
    return next;
  });
  return { callDrafts, setCallDrafts, remove };
}

// Keep this separate from the call text, including frozen edits and its AI context.
export function ImpactPins({ scope }: { scope: 'east' | 'national' | 'general' }) {
  const { l, now } = useShift();
  const { callDrafts, remove } = usePins();
  const pins = Object.entries(callDrafts).filter(([key]) => key.startsWith(pinPrefix) &&
    (scope !== 'east' || east.includes(key.split('|')[1])));
  if (!pins.length) return null;
  return <section className="sd-box im-pins">
    <h3>{l('Pinned questions', 'Questions épinglées')}</h3>
    {pins.map(([key, item]) => {
      const [, site, until] = key.split('|');
      return <div className="im-pin" key={key}>
        <div className="sd-row">
          <strong>{site}</strong>
          <small>{l('Pinned at ', 'Épinglées à ')}{stamp(item.at)}</small>
          {Number(until) <= now && <b className="sd-attn">{l('Period ended', 'Période terminée')}</b>}
          <button type="button" className="btn btn-sm" onClick={() => remove(key)}
            aria-label={l('Unpin questions for ', 'Désépingler les questions pour ') + site}>{l('Unpin', 'Désépingler')}</button>
        </div>
        <p>{item.text}</p>
      </div>;
    })}
  </section>;
}

export function ImpactBrief(props: Inputs) {
  const { l, now, demo, log } = useShift();
  const { callDrafts, setCallDrafts, remove } = usePins();
  const lang = usePersist(s => s.prefs.lang);
  const recipient = aiName(useAIProvider());
  const { id, from, until } = props;
  const note = impactNote(props, now, demo, lang === 'fr');
  const title = useId();
  const fallback = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState('');
  const [entry, setEntry] = useState<{ scope: string; dataKey: string; text: string }>();
  const scope = ['impact', id, from, until, lang].join('|');
  const draft = entry?.scope === scope ? entry : undefined;
  const hasContent = !!(note.lines.length || note.prompts.length);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(note.text);
      setCopied(note.text);
    } catch {
      setCopied('manual');
      requestAnimationFrame(() => { fallback.current?.focus(); fallback.current?.select(); });
    }
  };
  const pinKey = pinPrefix + id + '|' + until;
  const pin = [note.period, ...note.prompts].join('\n');
  const current = Object.keys(callDrafts).find(key => key.startsWith(pinPrefix + id + '|'));
  const pinned = current === pinKey && callDrafts[current].text === pin;
  const togglePin = () => {
    if (pinned) { remove(pinKey); return; }
    setCallDrafts(old => {
      const next = { ...old };
      if (current) delete next[current];
      next[pinKey] = { text: pin, at: now };
      return next;
    });
  };
  const review = () => setEntry({
    scope, dataKey: note.dataKey,
    text: note.text.replace(/\s*\n\s*/g, ' · ').replaceAll('· • ', '· '),
  });
  const context = [l('Conditional weather and capacity scenario for ', 'Scénario conditionnel de météo et de capacité pour ') + id, note.text].join('\n');

  return <section className="im-brief sd-box" aria-labelledby={title}>
    <header className="sd-row">
      <h2 id={title}>{l('Call preparation', 'Préparation de l’appel')}</h2>
      <small>{note.heading} · {note.snapshot}</small>
    </header>
    <div className="im-brief-body">
      <div>
        <h3>{l('Working note', 'Note de travail')}</h3>
        {note.lines.length ? <ul>{note.lines.map((line, i) => <li key={i}>{line}</li>)}</ul> :
          <p>{l('No data for this period.', 'Aucune donnée pour cette période.')}</p>}
      </div>
      <div>
        <h3>{l('Questions by unit', 'Questions par unité')}</h3>
        {note.units.size ? <dl>{[...note.units].map(([unit, items]) => <div key={unit}>
          <dt>{unit}</dt><dd>{items.map((item, i) => <p key={i}>{item}</p>)}</dd>
        </div>)}</dl> : <p>{l('No questions prepared.', 'Aucune question préparée.')}</p>}
      </div>
    </div>
    <div className="sd-row im-brief-actions">
      <button className="btn sd-primary" type="button" disabled={!hasContent} onClick={copy}>
        <Icon.copy/>{l('Copy call notes', 'Copier les notes')}</button>
      {!!note.prompts.length && <button className="btn" type="button" onClick={togglePin} aria-pressed={pinned}>
        {pinned ? l('Unpin questions', 'Désépingler les questions') : current ?
          l('Update pinned questions', 'Actualiser les questions épinglées') : l('Pin to briefing', 'Épingler au briefing')}</button>}
      <button className="btn" type="button" disabled={!hasContent} onClick={() => draft ? setEntry(undefined) : review()}
        aria-expanded={!!draft}>{l('NOM log draft', 'Brouillon du journal NOM')}</button>
      <small role="status">{copied === note.text && l('Copied. ', 'Copié. ')}
        {pinned && l('Pinned in this tab.', 'Épinglées dans cet onglet.')}</small>
    </div>
    {copied === 'manual' && <label>{l('Copy the selected text manually.', 'Copier manuellement le texte sélectionné.')}
      <textarea readOnly rows={5} ref={fallback} value={note.text}/></label>}
    {draft && <div className="im-brief-edit">
      <label>{l('Review before opening the NOM log', 'Vérifier avant d’ouvrir le journal NOM')}
        <textarea rows={4} value={draft.text} onChange={e => setEntry({ ...draft, text: e.target.value })}/>
      </label>
      <div className="sd-row">
        <small role="status" className={draft.text.length > logLimit ? 'sd-attn' : ''}>
          {draft.text.length} / {logLimit} {draft.text.length > logLimit && l(' · Shorten the draft.', ' · Raccourcir le brouillon.')}
        </small>
        <button className="btn btn-sm" type="button" onClick={() => log(id, draft.text.trim())}
          disabled={!draft.text.trim() || draft.text.length > logLimit}>{l('Open in NOM log', 'Ouvrir dans le journal NOM')}</button>
        <button className="btn btn-sm" type="button" onClick={() => setEntry(undefined)}>{l('Cancel', 'Annuler')}</button>
      </div>
      {draft.dataKey !== note.dataKey && <p className="sd-attn">{l('The scenario has changed. Review the draft.', 'Le scénario a changé. Vérifier le brouillon.')}</p>}
    </div>}
    {hasContent && context.length <= 24000 && <div>
      <AnalysisQuestions kind="briefing" icao={id} period={note.period} scope={scope} dataKey={note.dataKey}
        demo={demo} prepare={async () => ({ scope: 'national', lang, context })}/>
      <small>{l(`Asking ${recipient} shares the conditional scenario and questions above, including any selected CPT rates.`,
        `Une question à ${recipient} transmet le scénario conditionnel et les questions ci-dessus, y compris les taux CPT sélectionnés.`)}</small>
    </div>}
    {context.length > 24000 && <p className="sd-attn">{l(`Shorten the period to ask ${recipient}.`, `Réduisez la période pour interroger ${recipient}.`)}</p>}
  </section>;
}
