import { describe, expect, it, vi } from 'vitest';
import { impactNote } from '../src/shift/ImpactBrief';

vi.mock('../src/shift/Provider', () => ({}));
vi.mock('../src/components/AnalysisQuestions', () => ({}));
vi.mock('../src/ui', () => ({}));

const now = Date.UTC(2026, 11, 18, 22, 45);
const data = {
  id: 'CYYZ', from: Date.UTC(2026, 11, 18, 23), until: Date.UTC(2026, 11, 19, 2),
  facts: ['Conditional scenario only · AAR32', 'TAF unavailable'],
  questions: [
    { unit: 'CMAC', text: 'When?' }, { unit: 'ODM', text: 'Runways?' },
    { unit: 'CMAC', text: 'Confidence?' },
  ],
};

describe('Impact call notes', () => {
  it('keeps qualifications, consecutive days, demo label and questions grouped by unit', () => {
    const note = impactNote(data, now, true, false);
    expect(note.text).toBe([
      'DEMO · CYYZ · 2026-12-18 2300Z–2026-12-19 0200Z · As of 2245Z',
      '• Conditional scenario only · AAR32', '• TAF unavailable',
      'CMAC · When?', 'CMAC · Confidence?', 'ODM · Runways?',
    ].join('\n'));
  });

  it('dates an earlier snapshot and keeps empty input free of inferred conditions', () => {
    const note = impactNote({ ...data, from: data.until - 3600000, facts: [' '], questions: [] }, now, false, true);
    expect(note.text).toBe('CYYZ · 2026-12-19 0100Z–0200Z · Situation à 2026-12-18 2245Z');
    expect(note.units.size).toBe(0);
  });

  it('does not flag a clock tick as new guidance, but notices scenario changes', () => {
    const note = impactNote(data, now, false, false);
    expect(impactNote(data, now + 60000, false, false).dataKey).toBe(note.dataKey);
    expect(impactNote({ ...data, facts: ['New scenario'] }, now, false, false).dataKey).not.toBe(note.dataKey);
    expect(impactNote({ ...data, questions: [] }, now, false, false).dataKey).not.toBe(note.dataKey);
  });

  it('retains the full note for copying even beyond the journal limit', () => {
    const text = 'x'.repeat(650);
    expect(impactNote({ ...data, facts: [text] }, now, false, false).text).toContain(text);
  });
});
