import { describe, expect, it } from 'vitest';
import { assignEvidence, assertVisit, decodeText, encodeText, formatClinicalLine, formatDuration, formatNote, localMedplum, MISSING, sampleTranscript, sourceUnits, toClinicalDraft, toDraft, validateEvidence, workflowStage } from './scribeCore';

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


describe('clinical formatting and workflow', () => {
  it('formats the sample while retaining original source evidence', () => {
    const lines = sampleTranscript.split('\n').map((text, i) => ({ id: i + 1, text }));
    const original = validateEvidence({ subjective: lines.slice(0, 2), objective: lines.slice(2, 4), assessment: [lines[4]], plan: [lines[5]] }, sampleTranscript);
    const before = JSON.stringify(original);
    const draft = toClinicalDraft(original);
    expect(draft.subjective).toContain('Patient reports having had a dry cough for three days. No fever or shortness of breath.');
    expect(draft.subjective).toContain('Patient reports not taking any medication for the cough.');
    expect(draft.objective).toContain('98.6 degrees Fahrenheit and oxygen saturation is 98 percent.');
    expect(draft.assessment).toBe('Clinician assessment: a possible viral upper respiratory infection.');
    expect(draft.plan).toBe('Agreed plan: rest, fluids, and follow-up if symptoms worsen.');
    expect(JSON.stringify(original)).toBe(before);
    expect(toDraft(original).subjective).toContain(lines[0].text);
  });
  it('preserves negation, dosage, dates and qualifiers', () => {
    expect(formatClinicalLine('subjective', "Patient: I haven't taken 2.5 mg since Monday.")).toBe('Patient reports not having taken 2.5 mg since Monday.');
    expect(formatClinicalLine('assessment', 'Clinician: My assessment is uncertain; cannot rule out X.')).toBe('Clinician assessment: uncertain; cannot rule out X.');
    expect(formatClinicalLine('plan', 'Clinician: We agreed on follow-up only if symptoms worsen.')).toBe('Agreed plan: follow-up only if symptoms worsen.');
  });
  it('does not rewrite unknown speakers, questions, or section mismatches', () => {
    expect(formatClinicalLine('subjective', 'I have had a cough.')).toBe('I have had a cough.');
    expect(formatClinicalLine('objective', 'Clinician: Your temperature is 98.6?')).toBe('Clinician: Your temperature is 98.6?');
    expect(formatClinicalLine('assessment', 'Patient: I have had a cough.')).toBe('Patient: I have had a cough.');
  });
  it('keeps empty sections marked missing', () => {
    expect(toClinicalDraft(evidence).objective).toBe(MISSING);
    expect(toClinicalDraft(evidence).plan).toBe(MISSING);
  });
  it('preserves formatted clinician edits when adding source evidence', () => {
    const next = assignEvidence(evidence, { ...toClinicalDraft(evidence), subjective: 'Denies fever.' }, `${transcript}\nPatient: No medication.`, 3, 'subjective');
    expect(next.draft.subjective).toBe('Denies fever.\nPatient: No medication.');
  });
  it('formats elapsed recording time', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(65999)).toBe('01:05');
    expect(formatDuration(600000)).toBe('10:00');
  });
  it('tracks workflow stages and returns to review after edits', () => {
    const initial = { capturing: false, hasAudio: false, hasTranscript: false, hasDraft: false, reviewed: false, saved: false };
    const captured = { ...initial, hasAudio: true };
    const drafted = { ...captured, hasTranscript: true, hasDraft: true };
    expect(workflowStage(initial)).toBe(0);
    expect(workflowStage(captured)).toBe(1);
    expect(workflowStage(drafted)).toBe(2);
    expect(workflowStage({ ...drafted, reviewed: true })).toBe(3);
    expect(workflowStage({ ...drafted, reviewed: true, saved: true })).toBe(4);
    expect(workflowStage({ ...drafted, capturing: true })).toBe(0);
    expect(workflowStage({ ...drafted, hasDraft: false })).toBe(1);
  });
});


describe('automatic source spans', () => {
  const mixed = 'Doctor: Your throat is red on examination, this may be viral pharyngitis, and I recommend rest and hydration.';
  const expected = [
    { id: 1, line: 1, text: 'Doctor: Your throat is red on examination,' },
    { id: 2, line: 1, text: 'this may be viral pharyngitis,' },
    { id: 3, line: 1, text: 'and I recommend rest and hydration.' },
  ];
  it('partitions mixed statements into exact original spans', () => {
    expect(sourceUnits(mixed)).toEqual(expected);
    const units = sourceUnits(mixed + '\nPatient: No fever.');
    expect(units[3]).toEqual({ id: 4, line: 2, text: 'Patient: No fever.' });
  });
  it('preserves uncertainty and dependent instructions', () => {
    expect(sourceUnits('Doctor: This could be a migraine, but the diagnosis is not confirmed. Further evaluation is needed before making a diagnosis.').map((u) => u.text)).toEqual([
      'Doctor: This could be a migraine, but the diagnosis is not confirmed.', 'Further evaluation is needed before making a diagnosis.',
    ]);
    for (const text of ['Doctor: If symptoms worsen, I recommend evaluation.', 'Clinician: Your temperature is 98.6 degrees Fahrenheit and oxygen saturation is 98 percent.', 'Doctor: The patient said, I recommend rest and hydration.']) {
      expect(sourceUnits(text)).toEqual([{ id: 1, line: 1, text }]);
    }
  });
  it('validates multiple categories from one line without accepting duplicate or invented spans', () => {
    const value = { subjective: [], objective: [expected[0]], assessment: [expected[1]], plan: [expected[2]] };
    expect(validateEvidence(value, mixed).assessment[0].text).toBe(expected[1].text);
    expect(() => validateEvidence({ ...value, plan: [expected[1]] }, mixed)).toThrow();
    expect(() => validateEvidence({ ...value, plan: [{ id: 3, text: 'Start medication.' }] }, mixed)).toThrow();
  });
  it('assigns an omitted span independently without modifying earlier evidence', () => {
    const value = { subjective: [], objective: [expected[0]], assessment: [expected[1]], plan: [] };
    const result = assignEvidence(value, toDraft(value), mixed, 3, 'plan');
    expect(result.draft.plan).toBe(expected[2].text);
    expect(result.draft.objective).toBe(expected[0].text);
    expect(result.evidence.plan[0].id).toBe(3);
  });
  it('keeps compound patient text verbatim instead of mixing first and third person', () => {
    const text = 'Patient: I have had a sore throat for three days and I deny difficulty breathing.';
    expect(formatClinicalLine('subjective', text)).toBe(text);
    expect(sourceUnits(text)).toEqual([{ id: 1, line: 1, text }]);
  });
});
