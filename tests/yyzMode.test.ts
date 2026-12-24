import { it, expect } from 'vitest';
import { blankRow } from '../src/cpt';
import { modeAt, modeOf, referenceText } from '../src/yyzMode';
import { renderWebinar } from '../shared/webinar';
import { CYYZ_MODES } from '../shared/mail';

const now = Date.parse('2026-12-24T11:30Z');
const sheet = { reviewed: now - 5000, date:'2026-12-24', rows:[
  {...blankRow(),plan:'A',fromZ:'1100',untilZ:'1145',aar:'48',dep:'38',mode:'LODO + 15'},
  {...blankRow(),plan:'B',fromZ:'1200',untilZ:'1300',aar:'48',dep:'38',mode:'Staggered dual'}
]};
it('distinguishes explicit modes without using the runway list or the rate',()=>{
  expect(CYYZ_MODES).toContain('STAGGERED DUAL');
  expect(modeOf('LODO plus 15')).toBe('LODO+15');
  expect(modeOf('15 MIT offloads')).toBe('LODO+15');
  expect(modeOf('STAGGERED DUAL')).toBe('STAGGERED DUAL');
  for(const s of ['23/24L/24R','AAR48','15 MIT','LODO+','NO LODO+15','15 MIT on airway']) expect(modeOf(s)).toBeNull();
});
it('uses only reviewed CPT windows, preserving gaps and source',()=>{
  expect(modeAt(now,sheet,null)).toEqual({mode:'LODO+15',source:'CPT'});
  expect(modeAt(now+900000,sheet,null)).toBeNull();
  expect(modeAt(now+1800000,sheet,null)?.mode).toBe('STAGGERED DUAL');
  expect(modeAt(now,{...sheet,reviewed:undefined},null)).toBeNull();
  expect(modeAt(now+86400000,sheet,null)).toBeNull();
  expect(modeAt(now,sheet,'STAGGERED DUAL')?.source).toBe('unit');
});
it('separates a rate reference from a declaration',()=>{
  expect(referenceText('23/24L/24R STAGGERED DUAL')).toBe('23/24L/24R');
  expect(referenceText('23/24L LODO + 15')).toBe('23/24L');
  expect(referenceText('24L')).toBe('24L');
});
it('rejects unsupported conversions in webinar briefs',()=>{
  const run=(text:string,quote:string)=>renderWebinar({items:[{station:'CYYZ',kind:'runway',text,quote}]},'CYYZ '+quote).body;
  expect(run('LODO+15','15 miles in trail offloads')).toContain('LODO+15');
  expect(run('STAGGERED DUAL','staggered dual')).toContain('STAGGERED DUAL');
  expect(run('STAGGERED DUAL','LODO+15')).toBe('');
  expect(run('LODO+15','LODO with separate 15 MIT on airway')).toBe('');
  expect(run('LODO+15','no 15 MIT offloads')).toBe('');
});
