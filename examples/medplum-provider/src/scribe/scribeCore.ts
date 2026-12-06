export const sections = ['subjective', 'objective', 'assessment', 'plan'] as const;
export type Section = (typeof sections)[number];
export type Evidence = { id: number; text: string };
export type SoapEvidence = Record<Section, Evidence[]>;
export type SoapDraft = Record<Section, string>;
export const MISSING = 'No evidence selected — verify against transcript.';
export const IDENTIFIER_SYSTEM = 'https://example.invalid/fictional-scribe/session';
export const MAX_AUDIO = 25 * 1024 * 1024;
export const sampleTranscript = `Patient: I have had a dry cough for three days. No fever or shortness of breath.
Patient: I am not taking any medication for the cough.
Clinician: Your temperature is 98.6 degrees Fahrenheit and oxygen saturation is 98 percent.
Clinician: Your lungs sound clear on examination.
Clinician: My assessment is a possible viral upper respiratory infection.
Clinician: We agreed on rest, fluids, and follow-up if symptoms worsen.`;

export function emptyDraft(): SoapDraft {
  return { subjective: '', objective: '', assessment: '', plan: '' };
}

// Must match scribe.py source_units. The frontend independently reconstructs
// evidence candidates from the unchanged transcript; never trust model text.
export function sourceUnits(transcript: string): (Evidence & { line: number })[] {
  const role = /^(patient|clinician|doctor)\s*:\s*/i;
  const transition = /[.;,]\s+(?=(?:and\s+)?(?:this (?:may be|could be|is likely)|my assessment is|(?:i|we) (?:recommend|advise|agreed|plan to)|further evaluation (?:is needed|is required)|your (?:temperature|oxygen saturation|blood pressure|pulse|lungs|throat)\b)\b)/gi;
  const dependent = /\b(?:if|unless|provided that|only when|in case|as long as|because|whether|said|says|told|reports?|reported|quoted)\b/i;
  const units: (Evidence & { line: number })[] = [];
  const lines = transcript.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  lines.forEach((source, index) => {
    const boundaries: number[] = [];
    if (role.exec(source)?.[1].toLowerCase() !== 'patient' && !/["“”]/.test(source)) {
      let start = 0;
      for (const match of source.matchAll(transition)) {
        const end = match.index + match[0].length;
        if (dependent.test(source.slice(start, end))) continue;
        boundaries.push(end);
        start = end;
      }
    }
    const starts = [0, ...boundaries];
    const ends = [...boundaries, source.length];
    starts.forEach((start, i) => {
      const text = source.slice(start, ends[i]).trim();
      if (text) units.push({ id: units.length + 1, line: index + 1, text });
    });
  });
  return units;
}

export function validateEvidence(value: unknown, transcript: string): SoapEvidence {
  const lines = sourceUnits(transcript).map((unit) => unit.text);
  if (!value || typeof value !== 'object' || Object.keys(value).length !== sections.length) {
    throw new Error('Unexpected SOAP response.');
  }
  const seen = new Set<number>();
  const validated = {} as SoapEvidence;
  for (const section of sections) {
    const entries = (value as Record<string, unknown>)[section];
    if (!Array.isArray(entries)) throw new Error('Unexpected SOAP section.');
    validated[section] = entries.map((entry: unknown) => {
      const e = entry as Evidence;
      if (!e || !Number.isInteger(e.id) || e.id < 1 || seen.has(e.id) || typeof e.text !== 'string' || lines[e.id - 1] !== e.text) {
        throw new Error('Generated evidence did not match the transcript.');
      }
      seen.add(e.id);
      return { id: e.id, text: e.text };
    });
  }
  return validated;
}

// A clinician may explicitly select a source line the model omitted. Keep existing
// edits intact; never use an arbitrary caller-supplied string as source evidence.
export function assignEvidence(
  evidence: SoapEvidence,
  draft: SoapDraft,
  transcript: string,
  id: number,
  section: Section
): { evidence: SoapEvidence; draft: SoapDraft } {
  const current = validateEvidence(evidence, transcript);
  const lines = sourceUnits(transcript).map((unit) => unit.text);
  if (!sections.includes(section) || !Number.isInteger(id) || id < 1 || !lines[id - 1]) {
    throw new Error('Invalid source line or section.');
  }
  if (sections.some((s) => current[s].some((item) => item.id === id))) {
    throw new Error('This line is already assigned.');
  }
  const text = lines[id - 1];
  const existing = draft[section].trim();
  const nextText = !existing || existing === MISSING ? text
    : existing.split(/\r?\n/).some((line) => line.trim() === text) ? draft[section]
      : `${draft[section].trimEnd()}\n${text}`;
  return {
    evidence: { ...current, [section]: [...current[section], { id, text }].sort((a, b) => a.id - b.id) },
    draft: { ...draft, [section]: nextText },
  };
}

export function toDraft(evidence: SoapEvidence): SoapDraft {
  return Object.fromEntries(sections.map((s) => [s, evidence[s].map((e) => e.text).join('\n') || MISSING])) as SoapDraft;
}

// Only rewrite explicitly attributed, recognizable sentence openings. Keep the
// full remainder (including negation, numbers, uncertainty and conditions).
// Unknown openings and questions stay verbatim for clinician review.
export function formatClinicalLine(section: Section, text: string): string {
  if (text.includes('?') || /[\r\n]/.test(text)) return text;
  if (section === 'subjective') {
    const formatted = text
      .replace(/^Patient: I have had (?=\S)/i, 'Patient reports having had ')
      .replace(/^Patient: I am not taking (?=\S)/i, 'Patient reports not taking ')
      .replace(/^Patient: I have not taken (?=\S)/i, 'Patient reports not having taken ')
      .replace(/^Patient: I haven't taken (?=\S)/i, 'Patient reports not having taken ');
    // Keep compound first-person statements verbatim rather than changing only half.
    return formatted !== text && /\b(?:I|my|me|mine)\b/i.test(formatted) ? text : formatted;
  }
  if (section === 'objective') {
    return text
      .replace(/^(?:Clinician|Doctor): Your temperature is (?=\d)/i, 'Clinician: Temperature: ')
      .replace(/^(?:Clinician|Doctor): Your oxygen saturation is (?=\d)/i, 'Clinician: Oxygen saturation: ')
      .replace(/^(?:Clinician|Doctor): Your lungs sound (?=\S)/i, 'Clinician: Lungs sound ');
  }
  if (section === 'assessment') return text.replace(/^(?:Clinician|Doctor): My assessment is (?=\S)/i, 'Clinician assessment: ');
  if (section === 'plan') return text.replace(/^(?:Clinician|Doctor): We agreed on (?=\S)/i, 'Agreed plan: ');
  return text;
}

// Source evidence remains unchanged; presentation is a separate layer.
export function toClinicalDraft(evidence: SoapEvidence): SoapDraft {
  return Object.fromEntries(sections.map((s) => [s, evidence[s].map((e) => formatClinicalLine(s, e.text)).join('\n') || MISSING])) as SoapDraft;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export function workflowStage(state: { capturing: boolean; hasAudio: boolean; hasTranscript: boolean; hasDraft: boolean; reviewed: boolean; saved: boolean }): number {
  if (state.saved) return 4;
  if (state.capturing) return 0;
  if (state.hasDraft) return state.reviewed ? 3 : 2;
  return state.hasAudio || state.hasTranscript ? 1 : 0;
}

export function formatNote(draft: SoapDraft): string {
  return sections.map((s) => `${s[0].toUpperCase()}${s.slice(1)}\n${draft[s].trim() || MISSING}`).join('\n\n');
}

export function encodeText(text: string): string {
  // Encode UTF-8 rather than directly applying btoa to Unicode.
  const bytes = new TextEncoder().encode(text);
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
}

export function decodeText(data: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(data), (char) => char.charCodeAt(0)));
  } catch {
    return 'Unable to decode this inline note.';
  }
}

export function assertVisit(patientId: string, encounterId: string, encounter: { id?: string; subject?: { reference?: string }; status: string }): void {
  if (!patientId || !encounterId || encounter.id !== encounterId || encounter.subject?.reference !== `Patient/${patientId}`) {
    throw new Error('Patient and visit do not match. No note was saved.');
  }
  if (!['planned', 'arrived', 'triaged', 'in-progress', 'onleave'].includes(encounter.status)) {
    throw new Error('This visit is not open for new draft notes.');
  }
}

export function localMedplum(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname) && url.port === '8103';
  } catch { return false; }
}
