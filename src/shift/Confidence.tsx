import { useMemo } from 'react';
import { useLive } from '../store';
import { useShift } from './Provider';
import { confidence, type MatchState, type WxRecord } from './confidence';
import { type L, z } from './model';
import './confidence.css';

function title(result: ReturnType<typeof confidence>, l:L) {
  const at = result.changeAt != null ? z(result.changeAt) : '';
  const titles: Record<MatchState,string> = {
    missing: !result.observedAt ? l('No current observation','Observation récente indisponible')
      : !result.issued ? l('No prior TAF covering the report','Aucun TAF antérieur valable à cette heure')
      : l('Incomplete weather data','Données météo incomplètes'),
    aligned: l('Category matches','Catégorie conforme'),
    conditional: l('Elements match ','Éléments compatibles avec ')+((result.matches.find(m=>m.explains) ?? result.matches[0])?.group ?? ''),
    early: l('Deterioration before ','Dégradation avant ')+at,
    late: l('Improvement at '+at+' not observed','Amélioration de '+at+' non observée'),
    worse: l('Below forecast category','Catégorie inférieure aux prévisions'),
    better: l('Above forecast category','Catégorie supérieure aux prévisions'),
    different: result.windCrossing
      ? l('Wind or gust ','Vent ou rafale ')+result.windCrossing.observed+' kt · TAF '+result.windCrossing.expected+' kt'
      : l('Same category, different conditions','Même catégorie, conditions différentes'),
    transition: 'BECMG '+result.transition,
  };
  return titles[result.state];
}

type Props = { id: string; history?: readonly WxRecord[] };
const none: WxRecord[] = [];

export function Confidence({ id, history = none }: Props) {
  const { sites, now, ready, l } = useShift();
  const row = sites.find(r => r.v.icao === id);
  const locked = useLive(s => s.ui.authRequired);
  const result = useMemo(() => confidence(row, now, history), [row, now, history]);
  if (!ready || locked || !row) return null;
  const { state, obs, forecast, transition, issued, prevailing, matches, trend, revision, latest, archived } = result;
  return <details className="wx-match" key={id} data-confidence={state}>
    <summary>
      <span>{id} · {l('TAF check','Suivi du TAF')}</span>
      <strong>{title(result,l)}</strong>
      {obs && forecast && !transition && <span>{l('Observed','Observé')} {obs} · TAF {forecast}</span>}
      {revision?.before && <b>{l('TAF changed','TAF modifié')}</b>}
    </summary>
    <div className="wx-match-body">
      <div>
        <h4>{id} · {l('Recent observations','Observations récentes')}</h4>
        {trend.length ? trend.map(r=><p key={r.time}>
          <time>{z(r.time)}</time> {r.type} <b>{r.cat ?? '—'}</b> {r.text}
        </p>) : <p>{l('No fresh METAR or SPECI.','Aucun METAR ou SPECI récent.')}</p>}
      </div>
      <div>
        <h4>{l('Forecast at observation time','Prévision à l’heure de l’observation')}</h4>
        {issued ? <>
          <p><time>TAF {z(issued)}</time>{archived && l(' · archive',' · archive')} · {transition && 'BECMG '+transition+' · '}
            <b>{forecast ?? '—'}</b> {prevailing}</p>
          {matches.map((m,i)=><p key={i}>{m.group} · {l('Matching elements','Éléments concordants')} · {m.cues.join(', ')}</p>)}
          {transition && <p>{l('Transition in progress. No timing verdict.','Transition en cours. Aucun écart de temps évalué.')}</p>}
        </> : <p>{l('The TAF must be issued before the report and valid at that time.',
          'Le TAF doit avoir été émis avant le bulletin et être valide à cette heure.')}</p>}
      </div>
    </div>
    <div className="wx-match-change">
      <h4>{l('Successive forecasts','Prévisions successives')}</h4>
      {revision && latest ? <>
        <p><time>TAF {z(revision.old)} → {z(latest)}</time> · {revision.before ?
          l('First difference','Premier écart') : l('No change in compared elements','Aucun changement des éléments comparés')}
          {' · '}{z(revision.from)}–{z(revision.to)}</p>
        {revision.before && <p>{revision.before} → {revision.after}</p>}
      </> : <p>{l('Two overlapping TAF issues are needed.','Deux TAF couvrant la même période sont nécessaires.')}</p>}
    </div>
    <small>{l('Compared elements include visibility and ceiling categories, weather codes and winds or gusts reaching 25 kt. A single report cannot confirm the duration of a TEMPO or the probability of a PROB.',
      'Le suivi compare les catégories de visibilité et de plafond, les phénomènes codés et le seuil de 25 kt pour le vent ou les rafales. Une observation ne valide ni la durée d’un TEMPO ni la probabilité d’un PROB.')}</small>
  </details>;
}
