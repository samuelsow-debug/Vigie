import { useState } from 'react';
import { AnalysisQuestions } from '../components/AnalysisQuestions';
import { usePersist } from '../store';
import { useShift } from './Provider';
import { z } from './model';
import { briefNotes } from '../cpt';
import { prepareCall } from './planning';
import type { Morning } from './schedule';
import { referenceLimit } from '../../shared/inquiry';

export function CallBrief({ scope, date, call }: {
  scope: Morning; date: string; call: { et: string; at: number };
}) {
  const { l, sites, now, demo, cptSheets, callDrafts, setCallDrafts } = useShift();
  const lang = usePersist(s => s.prefs.lang);
  const [spoken, setSpoken] = useState(false);
  const [copied, setCopied] = useState('');
  const east = scope === 'east';
  const label = east ? l('Eastern', 'Est') : l('National', 'National');
  const period = call.et + ' ET / ' + z(call.at);
  const thread = [date, scope, lang].join('|');
  const id = thread + (spoken ? '|script' : '|notes');
  const draft = callDrafts[id];
  const data = prepareCall(scope, sites, now, call.at, lang);
  const heading = (demo ? 'DEMO · ' : '') + label + ' · ' + date + ' · ' + period;
  const asOf = l('Snapshot ', 'Situation à ') + z(draft?.at ?? now);
  const [include, setInclude] = useState<Record<string, number>>({});
  const candidates = data.ids.flatMap(icao => {
    const s = cptSheets[icao];
    const text = s && briefNotes(icao,s,Math.max(now,call.at),l);
    return text ? [{icao, key: thread+'|'+icao, text, reviewed:s.reviewed!}] : [];
  });
  const extras = candidates.filter(c=>include[c.key]===c.reviewed).map(c=>c.text);
  const value = draft?.text ?? (spoken ? data.script : [data.notes,...extras].filter(Boolean).join('\n\n'));
  const update = (text?: string) => {
    setCopied('');
    setCallDrafts(old => {
      const next = { ...old };
      if (text == null) delete next[id];
      else next[id] = { text, at: old[id]?.at ?? now };
      return next;
    });
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText([heading, asOf, value].join('\n\n'));
      setCopied(id);
    } catch { setCopied('error'); }
  };
  const prep = [
    l('ACC pre-calls where possible. Confirm configuration, AAR and delay windows.', 'Préappels aux ACC si possible. Confirmer la configuration, l’AAR et les périodes de retard.'),
    east
      ? l('Confirm CMAC East by 0715 ET if a weather briefing is needed. Specify sites, weather concerns and call time.',
          'Confirmer avec le CMAC Est avant 0715 HE si nécessaire. Préciser les sites, les phénomènes et l’heure.')
      : l('If needed, advise CMAC West by 0930 ET. Specify sites, weather concerns and call time.',
          'Au besoin, aviser le CMAC Ouest avant 0930 HE. Préciser les sites, les phénomènes et l’heure.'),
    l('Request CMAC for significant weather that may require a TMI. Call only affected units. Ask NTMU for options and delay impacts.',
      'Demander un exposé du CMAC si la météo risque d’imposer une TMI. Solliciter uniquement les unités touchées et demander les options et retards à la NTMU.'),
    l('Seek consensus on major measures. If there is no agreement, NOC input determines the final option.',
      'Rechercher un consensus sur les mesures majeures. En cas de désaccord, le CNO tranche.'),
    l('If CDM could affect FAA operations, call the FAA Shift Manager before the discussion.',
      'Si une discussion CDM peut toucher les opérations de la FAA, prévenir son gestionnaire de quart avant l’appel.'),
  ];
  const preCall = (east ? '0715' : '1015') + ' ET · ' + z(call.at - 30 * 60000);
  const context = [heading, data.ids.join(' → '), data.notes, ...data.checks,
    'Chair checklist (for preparation only)', preCall, ...prep].join('\n');
  const loading = sites.some(r => data.ids.includes(r.v.icao) && r.pending);
  return <section className="sd-box call-brief">
    <div className="sd-row">
      <div className="seg" role="group" aria-label={l('Briefing format', 'Format du briefing')}>
        <button className={!spoken ? 'on' : ''} aria-pressed={!spoken} onClick={() => setSpoken(false)}>{l('Notes', 'Notes')}</button>
        <button className={spoken ? 'on' : ''} aria-pressed={spoken} onClick={() => setSpoken(true)}>{l('Speaking script', 'Texte à lire')}</button>
      </div>
      <button className="btn btn-sm" onClick={() => update(draft ? undefined : value)}>
        {draft ? l('Discard edits and refresh', 'Abandonner et actualiser') : l('Freeze', 'Figer')}
      </button>
      <button className="btn btn-sm" onClick={copy}>{copied === id ? l('Copied', 'Copié') : l('Copy', 'Copier')}</button>
    </div>
    <p className="call-asof" role="status">{demo && 'DEMO · '}{date} · {asOf} · {draft
      ? l('Frozen in this tab. Verify before reading.', 'Figé dans cet onglet. Vérifier avant lecture.')
      : l('Updates until edited. Verify before use.', 'Actualisé jusqu’à modification. Vérifier avant utilisation.')}
      {loading && <strong> · {l('Some feeds are still loading.', 'Chargement des sources en cours.')}</strong>}
      {copied === 'error' && l(' Select and copy manually.', ' Sélectionnez et copiez le texte.')}
    </p>
    {!spoken && !!candidates.length && !draft && <div className="sd-row cp-checks">
      {candidates.map(c=><label key={c.key}><input type="checkbox" checked={include[c.key]===c.reviewed}
        onChange={e=>setInclude({...include,[c.key]:e.target.checked?c.reviewed:0})}/>
        {l('Include CPT','Inclure CPT')} · {c.icao} (QA)</label>)}
      <small>{l('Notes only. Ask AI sends the displayed draft.', 'Notes seulement. L’IA reçoit le brouillon affiché sur demande.')}</small>
    </div>}
    <div className="call-layout">
      <div>
        <textarea className="call-text" key={id} aria-label={spoken ? l('Speaking script', 'Texte à lire') : l('Call notes', 'Notes d’appel')}
          value={value} onChange={e => update(e.target.value)} />
        {data.checks.length > 0 && <p className="sd-attn"><b>{l('Confirm', 'À confirmer')}</b> · {data.checks.join(' / ')}</p>}
      </div>
      <div className="call-tools">
        <AnalysisQuestions kind="briefing" icao={label} period={period} scope={thread} demo={demo}
          dataKey={context + '|' + (draft?.text ?? (spoken?'':extras.join('\n')))}
          reference={{ text: value, at: new Date(draft?.at ?? now).toISOString() }}
          prepare={async () => ({ scope, lang, context: [l('As of ', 'Situation à ') + z(now), context, ...data.weatherReports].join('\n').slice(0, 24000) })}
          onAppend={answer => update([value, answer].filter(Boolean).join('\n\n'))} />
        {value.length > referenceLimit && <small>{l('AI sees only the first 6,000 draft characters.', 'L’IA reçoit les 6 000 premiers caractères du brouillon.')}</small>}
        <div className="call-prep">
          <h3>{l('Chair’s checklist', 'Aide-mémoire')}</h3>
          {prep.map((text,i) => <p key={i}>{!i && <b>{preCall} </b>}{text}</p>)}
        </div>
      </div>
    </div>
  </section>;
}
