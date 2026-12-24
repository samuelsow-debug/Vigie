import { checkSheet, type Sheet } from './cpt';
import { CYYZ_MODES } from '../shared/mail';
import type { AtfmRow } from '../shared/capacity';

export function modeOf(value:string) {
  const text = value.trim().toUpperCase().replace(/\s+/g,' ');
  if (/^(?:LODO\s*(?:\+|PLUS)\s*15|(?:LODO WITH )?15\s*(?:MIT|MILES?[- ]IN[- ]TRAIL) OFF[- ]?LOADS?)$/.test(text)) return 'LODO+15';
  if (/^STAGGERED[- ]DUAL$/.test(text)) return 'STAGGERED DUAL';
  return CYYZ_MODES.find(m=>m===text) ?? null;
}

// A reviewed plan is still a plan. Never derive the operating mode from the AAR or runway set.
export function modeAt(now:number, sheet:Sheet|undefined, declared:string|null) {
  const unit = declared && modeOf(declared);
  if (unit) return {mode:unit, source:'unit' as const};
  if (!sheet?.reviewed) return null;
  const period = checkSheet(sheet,en=>en).windows.find(w=>w.from<=now && now<w.to);
  const mode = period?.row && modeOf(period.row.mode);
  return mode ? {mode, source:'CPT' as const} : null;
}

export function modeHint(mode:string, fr:boolean) {
  if (mode==='LODO+15') return fr
    ? 'LODO avec arrivées supplémentaires espacées de 15 NM sur la piste de départ.'
    : 'LODO with 15 MIT between offload arrivals on the departure runway.';
  if (mode==='STAGGERED DUAL') return fr
    ? 'Deux flux d’arrivées sur des finales parallèles avec espacement diagonal.'
    : 'Two arrival streams with diagonal spacing between adjacent parallel finals.';
  return '';
}

// Keep the original ATFM row intact for rate calculations and the reference picker.
export function referenceText(text:string) {
  return text.replace(/\b(?:STAGGERED[- ]+DUAL|LODO\s*(?:\+|PLUS)\s*15)\b/gi,'')
    .replace(/\(\s*\)|\[\s*\]/g,'').replace(/^[\s·–-]+|[\s·–-]+$/g,'').trim();
}
export function runwayRow(icao:string, row:AtfmRow) {
  if (icao!=='CYYZ') return row;
  return {...row, arr:referenceText(row.arr) || '—', dep:referenceText(row.dep) || '—'};
}
