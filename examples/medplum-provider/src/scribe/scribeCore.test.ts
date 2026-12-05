import { describe, expect, it } from 'vitest';
import { assignEvidence, assertVisit, decodeText, encodeText, formatNote, localMedplum, MISSING, toDraft, validateEvidence } from './scribeCore';

const transcript = 'Patient: No fever.\nClinician: Possible viral illness.';
const evidence = { subjective: [{ id: 1, text: 'Patient: No fever.' }], objective: [], assessment: [{ id: 2, text: 'Clinician: Possible viral illness.' }], plan: [] };

describe('scribe safety helpers', () => {
  it('preserves evidence and marks missing sections', () => {
    const draft = toDraft(validateEvidence(evidence, transcript));
    expect(draft.objective).toBe(MISSING);
    expect(formatNote(draft)).toContain('Patient: No fever.');
    expect(formatNote(draft)).toContain('Possible viral illness.');
  });
  it('rejects invented text', () => {
    expect(() => validateEvidence({ ...evidence, subjective: [{ id: 1, text: 'Patient: Fever.' }] }, transcript)).toThrow();
  });
  it('rejects duplicate evidence', () => {
    expect(() => validateEvidence({ ...evidence, objective: evidence.subjective }, transcript)).toThrow();
  });
  it('rejects wrong patient, wrong encounter and closed encounter', () => {
    const encounter = { id: 'visit-1', subject: { reference: 'Patient/p1' }, status: 'in-progress' };
    expect(() => assertVisit('p1', 'visit-1', encounter)).not.toThrow();
    expect(() => assertVisit('p2', 'visit-1', encounter)).toThrow();
    expect(() => assertVisit('p1', 'visit-2', encounter)).toThrow();
    expect(() => assertVisit('p1', 'visit-1', { ...encounter, status: 'finished' })).toThrow();
  });
  it('round-trips Unicode text', () => expect(decodeText(encodeText('98°F — café'))).toBe('98°F — café'));
  it('blocks hosted Medplum', () => {
    expect(localMedplum('http://localhost:8103/')).toBe(true);
    expect(localMedplum('https://api.medplum.com/')).toBe(false);
    expect(localMedplum('http://localhost.evil.com:8103')).toBe(false);
  });
});


describe('clinician evidence assignment', () => {
  const source = `${transcript}\nPatient: I have not taken any medication.`;
  it('adds an omitted verbatim line without overwriting clinician edits', () => {
    const draft = { ...toDraft(evidence), subjective: 'Denies fever.' };
    const next = assignEvidence(evidence, draft, source, 3, 'subjective');
    expect(next.draft.subjective).toBe('Denies fever.\nPatient: I have not taken any medication.');
    expect(next.evidence.subjective.map((item) => item.id)).toEqual([1, 3]);
    expect(next.draft.assessment).toBe(draft.assessment);
    expect(evidence.subjective).toHaveLength(1);
  });
  it('replaces an empty-section placeholder', () => {
    expect(assignEvidence(evidence, toDraft(evidence), source, 3, 'objective').draft.objective)
      .toBe('Patient: I have not taken any medication.');
  });
  it('rejects invalid and already selected line IDs', () => {
    for (const id of [1, 2, 0, 4, 1.5]) {
      expect(() => assignEvidence(evidence, toDraft(evidence), source, id, 'plan')).toThrow();
    }
  });
  it('does not duplicate a line already copied manually', () => {
    const draft = { ...toDraft(evidence), subjective: 'Patient: I have not taken any medication.' };
    expect(assignEvidence(evidence, draft, source, 3, 'subjective').draft.subjective).toBe(draft.subjective);
  });
  it('rejects mismatched original evidence', () => {
    expect(() => assignEvidence(evidence, toDraft(evidence), source.replace('No fever', 'Fever'), 3, 'subjective')).toThrow();
  });
});
