import { Alert, Badge, Button, Card, Checkbox, FileButton, Group, Loader, SimpleGrid, Stack, Text, Textarea, Title } from '@mantine/core';
import { hideNotification, showNotification } from '@mantine/notifications';
import type { WithId } from '@medplum/core';
import type { DocumentReference, Encounter, Patient } from '@medplum/fhirtypes';
import { useMedplum, useMedplumProfile } from '@medplum/react';
import type { JSX } from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { assignEvidence, assertVisit, decodeText, emptyDraft, encodeText, formatDuration, formatNote, IDENTIFIER_SYSTEM, localMedplum, MAX_AUDIO, sampleTranscript, sections, sourceUnits, toClinicalDraft, toDraft, validateEvidence, workflowStage } from './scribeCore';
import type { Section, SoapEvidence } from './scribeCore';

const SERVICE = 'http://127.0.0.1:8765';
const MAX_DURATION_MS = 10 * 60 * 1000;

async function request(path: string, body: Blob | string, contentType: string, signal: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${SERVICE}/${path}`, {
      method: 'POST', body, signal, headers: { 'Content-Type': contentType, 'X-Scribe-Demo': '1' },
    });
  } catch {
    if (signal.aborted) throw new Error('The request timed out. Try a shorter recording or transcript and retry.');
    throw new Error('Cannot reach the local scribe service. Start the Python scribe server and retry.');
  }
  let result: { error?: unknown };
  try {
    result = await response.json();
  } catch {
    if (signal.aborted) throw new Error('The request timed out. Try a shorter recording or transcript and retry.');
    throw new Error('The local scribe service returned an unreadable response. Restart it and retry.');
  }
  if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : 'Local scribe request failed. Retry the operation.');
  return result;
}

export function ScribePanel({ encounter, patient, locked }: { encounter: WithId<Encounter>; patient: WithId<Patient>; locked: boolean }): JSX.Element | null {
  const medplum = useMedplum();
  const profile = useMedplumProfile();
  const { patientId } = useParams();
  const [open, setOpen] = useState(false);
  const [consent, setConsent] = useState(false);
  const [recording, setRecording] = useState(false);
  const [recordingMs, setRecordingMs] = useState<number>();
  const [transcriptionMs, setTranscriptionMs] = useState<number>();
  const [generationMs, setGenerationMs] = useState<number>();
  const recordingStart = useRef<number | undefined>(undefined);
  const [audio, setAudio] = useState<Blob>();
  const [audioUrl, setAudioUrl] = useState('');
  const [transcript, setTranscript] = useState('');
  const [evidence, setEvidence] = useState<SoapEvidence>();
  const [draft, setDraft] = useState(emptyDraft);
  const [manualIds, setManualIds] = useState<number[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState('');
  const errorNotificationId = `scribe-error-${useId()}`;
  // Use the existing Provider notification host, matching other Medplum errors.
  // A stable ID replaces previous failures instead of stacking stale messages.
  const setError = useCallback((message: string): void => {
    hideNotification(errorNotificationId);
    if (message) {
      showNotification({
        id: errorNotificationId,
        color: 'red',
        message,
        autoClose: false,
        styles: { description: { whiteSpace: 'pre-line', overflowWrap: 'anywhere' } },
      });
    }
  }, [errorNotificationId]);
  const [saved, setSaved] = useState<WithId<DocumentReference>[]>([]);
  const [session, setSession] = useState(() => crypto.randomUUID());
  const [attemptedText, setAttemptedText] = useState<string>();
  const [savedId, setSavedId] = useState<string>();
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const abort = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const inFlight = useRef(false);
  const local = localMedplum(medplum.getBaseUrl());
  const matching = patientId === patient.id && encounter.subject?.reference === `Patient/${patient.id}`;
  const closed = locked || !['planned', 'arrived', 'triaged', 'in-progress', 'onleave'].includes(encounter.status);
  const patientName = patient.name?.[0]?.text ?? [patient.name?.[0]?.given?.join(' '), patient.name?.[0]?.family].filter(Boolean).join(' ');

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      abort.current?.abort();
      if (stopTimer.current) clearTimeout(stopTimer.current);
      if (recorder.current?.state !== 'inactive' && recorder.current) {
        recorder.current.onstop = null;
        recorder.current.stop();
      }
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  useEffect(() => {
    if (!open || !local || !matching) setError('');
    return () => { setError(''); };
  }, [open, local, matching, patient.id, encounter.id, setError]);

  useEffect(() => {
    if (!recording) return;
    const tick = () => {
      if (recordingStart.current !== undefined) setRecordingMs(performance.now() - recordingStart.current);
    };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    if (!audio) { setAudioUrl(''); return; }
    const url = URL.createObjectURL(audio);
    setAudioUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [audio]);

  useEffect(() => {
    if (!local || !matching || !open) return;
    let ignore = false;
    medplum.searchResources('DocumentReference', new URLSearchParams({ subject: `Patient/${patient.id}`, encounter: `Encounter/${encounter.id}`, 'identifier': `${IDENTIFIER_SYSTEM}|`, status: 'current', _sort: '-date', _count: '50' }).toString(), { cache: 'no-cache' })
      .then((docs) => { if (!ignore) setSaved(docs.filter((d) => d.subject?.reference === `Patient/${patient.id}` && d.context?.encounter?.some((e) => e.reference === `Encounter/${encounter.id}`))); })
      .catch(() => { if (!ignore) setError('Could not load existing scribe notes.'); });
    return () => { ignore = true; };
  }, [encounter.id, local, matching, medplum, open, patient.id, savedId, setError]);

  function invalidate(): void {
    setEvidence(undefined); setDraft(emptyDraft()); setManualIds([]); setReviewed(false); setGenerationMs(undefined);
  }
  function changeTranscript(text: string): void { setTranscript(text); invalidate(); }
  function acceptAudio(blob: Blob, durationMs?: number): void {
    if (!blob.size || blob.size > MAX_AUDIO) { setError('Audio must be non-empty and at most 25 MB.'); return; }
    setAudio(blob); setRecordingMs(durationMs); setTranscriptionMs(undefined); changeTranscript(''); setError('');
  }
  function stop(): void {
    if (stopTimer.current) clearTimeout(stopTimer.current);
    if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
    stream.current?.getTracks().forEach((t) => t.stop());
  }
  async function start(): Promise<void> {
    if (inFlight.current || !consent || closed || attemptedText !== undefined) return;
    inFlight.current = true; setBusy('Requesting microphone'); setError('');
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') throw new Error('Microphone unavailable. Upload an audio file instead.');
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive.current) { mic.getTracks().forEach((t) => t.stop()); return; }
      stream.current = mic;
      const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t));
      const mr = type ? new MediaRecorder(mic, { mimeType: type }) : new MediaRecorder(mic);
      recorder.current = mr;
      const chunks: Blob[] = [];
      let size = 0;
      let failed = false;
      mr.ondataavailable = (event) => {
        size += event.data.size;
        if (size > MAX_AUDIO) { failed = true; setError('Recording exceeded 25 MB.'); stop(); }
        else if (event.data.size) chunks.push(event.data);
      };
      mr.onerror = () => { failed = true; if (alive.current) setError('Recording failed. Try uploading audio.'); stop(); };
      mr.onstop = () => {
        mic.getTracks().forEach((t) => t.stop());
        if (stopTimer.current) clearTimeout(stopTimer.current);
        if (!alive.current) return;
        const elapsed = recordingStart.current === undefined ? undefined : performance.now() - recordingStart.current;
        recordingStart.current = undefined;
        setRecording(false);
        if (!failed) acceptAudio(new Blob(chunks, { type: mr.mimeType || 'audio/webm' }), elapsed);
        else setRecordingMs(undefined);
      };
      mr.start(1000); recordingStart.current = performance.now(); setRecordingMs(0); setRecording(true); stopTimer.current = setTimeout(stop, MAX_DURATION_MS);
    } catch { stream.current?.getTracks().forEach((t) => t.stop()); if (alive.current) setError('Microphone access failed. Allow permission or upload audio.'); }
    finally { inFlight.current = false; if (alive.current) setBusy(''); }
  }
  async function runInference(kind: 'transcribe' | 'soap'): Promise<void> {
    if (inFlight.current || !consent || closed || attemptedText !== undefined) return;
    const source = transcript;
    if (kind === 'transcribe' && !audio) return;
    inFlight.current = true; setBusy(kind === 'transcribe' ? 'Transcribing audio locally' : 'Generating grounded SOAP draft'); setError('');
    const started = performance.now();
    abort.current = new AbortController();
    const timeout = setTimeout(() => abort.current?.abort(), 240000);
    try {
      if (kind === 'transcribe' && audio) {
        const r = await request(kind, audio, audio.type || 'audio/wav', abort.current.signal) as { transcript?: unknown };
        if (typeof r.transcript !== 'string' || !r.transcript.trim()) throw new Error('No transcript returned.');
        if (alive.current) { changeTranscript(r.transcript); setTranscriptionMs(performance.now() - started); }
      } else {
        const r = await request(kind, JSON.stringify({ transcript: source }), 'application/json', abort.current.signal) as { sections?: unknown };
        const result = validateEvidence(r.sections, source);
        if (alive.current) { setEvidence(result); setDraft(toClinicalDraft(result)); setManualIds([]); setReviewed(false); setGenerationMs(performance.now() - started); }
      }
    } catch (err) { if (alive.current) setError(err instanceof Error ? err.message : 'Local inference failed.'); }
    finally { clearTimeout(timeout); abort.current = null; inFlight.current = false; if (alive.current) setBusy(''); }
  }

  async function save(): Promise<void> {
    if (inFlight.current || !reviewed || !consent || !evidence || !local || !matching || closed || !profile?.id || profile.resourceType !== 'Practitioner' || savedId) return;
    const note = attemptedText ?? formatNote(draft);
    if (note.length > 50000) { setError('Note exceeds 50,000 characters.'); return; }
    inFlight.current = true; setBusy('Saving reviewed draft'); setError('');
    try {
      // Refetch the visit instead of trusting the URL or cached chart.
      const fresh = await medplum.readResource('Encounter', encounter.id, { cache: 'no-cache' });
      assertVisit(patient.id, encounter.id, fresh);
      if (!alive.current) return;
      const data = encodeText(note);
      const resource: DocumentReference = {
        resourceType: 'DocumentReference', status: 'current', docStatus: 'preliminary',
        identifier: [{ system: IDENTIFIER_SYSTEM, value: session }],
        type: { coding: [{ system: 'http://loinc.org', code: '11506-3', display: 'Progress note' }], text: 'SOAP progress note' },
        description: 'Scribe SOAP note — clinician-reviewed draft',
        subject: { reference: `Patient/${patient.id}` }, context: { encounter: [{ reference: `Encounter/${encounter.id}` }] },
        author: [{ reference: `Practitioner/${profile.id}` }], date: new Date().toISOString(),
        content: [{ attachment: { contentType: 'text/plain', title: 'SOAP note (unsigned draft)', data } }],
      };
      // Freeze the submitted content. Retry the same identifier after an uncertain response.
      setAttemptedText(note);
      const doc = await medplum.createResourceIfNoneExist(resource, `identifier=${encodeURIComponent(`${IDENTIFIER_SYSTEM}|${session}`)}`);
      if (doc.subject?.reference !== resource.subject?.reference || !doc.context?.encounter?.some((e) => e.reference === `Encounter/${encounter.id}`) || doc.content?.[0]?.attachment?.data !== data) {
        throw new Error('Existing saved note did not match the submitted draft. Verify in the chart before starting another.');
      }
      if (alive.current) { setSavedId(doc.id); setSaved((old) => [doc, ...old.filter((d) => d.id !== doc.id)]); }
    } catch (err) { if (alive.current) setError(err instanceof Error ? err.message : 'Save failed. Retry the same draft.'); }
    finally { inFlight.current = false; if (alive.current) setBusy(''); }
  }

  function addSource(id: number, section: Section): void {
    if (!evidence || !consent || disabled || inFlight.current) return;
    try {
      const next = assignEvidence(evidence, draft, transcript, id, section);
      setEvidence(next.evidence); setDraft(next.draft);
      setManualIds((old) => [...old, id]); setReviewed(false); setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to assign source line.');
    }
  }

  function reset(): void {
    setConsent(false); setAudio(undefined); setRecordingMs(undefined); setTranscriptionMs(undefined); changeTranscript(''); setError(''); setSavedId(undefined); setAttemptedText(undefined); setSession(crypto.randomUUID());
  }
  if (!local || !matching) return null;
  const disabled = Boolean(busy || recording || closed || savedId || attemptedText !== undefined);
  const stage = workflowStage({ capturing: recording || busy === 'Requesting microphone', hasAudio: Boolean(audio), hasTranscript: Boolean(transcript.trim()), hasDraft: Boolean(evidence), reviewed, saved: Boolean(savedId) });
  const units = evidence ? sourceUnits(transcript) : [];
  const selectedCount = evidence ? sections.reduce((count, s) => count + evidence[s].length, 0) : 0;
  return <Card withBorder shadow="sm" mt="md" padding="lg">
    <Stack gap="md">
      <Group justify="space-between"><Group gap="sm"><Title order={3}>AI Medical Scribe</Title><Badge variant="light">Fictional demo</Badge><Badge variant="outline" color={savedId ? 'green' : 'gray'}>{savedId ? 'Saved · unsigned' : 'Unsigned draft'}</Badge></Group><Button variant="light" disabled={Boolean(busy || recording)} onClick={() => setOpen(!open)}>{open ? 'Hide scribe' : 'Open scribe'}</Button></Group>
      {open && <>
        <Text size="sm" c="dimmed">Patient: <strong>{patientName || patient.id}</strong> · Visit: {encounter.id}</Text>
        <Text size="xs" c="dimmed">Fictional visits only · Local audio and AI processing · Review required before unsigned save. The existing chart note is unchanged.</Text>
        {closed && <Alert color="yellow">This encounter is closed or its chart is locked. Existing scribe drafts remain viewable.</Alert>}
        <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs">
          {['Capture', 'Verify transcript', 'Review SOAP', 'Save draft'].map((label, i) => <Card key={label} withBorder padding="xs" aria-current={stage === i ? 'step' : undefined}>
            <Group gap="xs" wrap="nowrap">
              <Badge circle color={stage > i ? 'green' : stage === i ? 'blue' : 'gray'} variant={stage === i ? 'filled' : 'light'}>{stage > i ? '✓' : i + 1}</Badge>
              <Text size="sm" fw={stage === i ? 600 : 400}>{label}</Text>
            </Group>
            <Text size="xs" c="dimmed">{stage > i ? 'Complete' : stage === i ? 'Current step' : 'Pending'}</Text>
          </Card>)}
        </SimpleGrid>
        {busy && <Group role="status" gap="xs"><Loader size="sm"/><Text size="sm">{busy}…</Text></Group>}
        {(transcriptionMs !== undefined || generationMs !== undefined) && <Group gap="xs">
          {transcriptionMs !== undefined && <Badge variant="light" color="gray">Last audio transcription: {(transcriptionMs / 1000).toFixed(2)}s</Badge>}
          {generationMs !== undefined && <Badge variant="light" color="gray">Draft generation: {(generationMs / 1000).toFixed(2)}s</Badge>}
          <Text size="xs" c="dimmed">Browser request times, including local processing.</Text>
        </Group>}
        <Checkbox label="I confirm this is a fictional conversation and recording is permitted." checked={consent} disabled={disabled} onChange={(e) => { setConsent(e.currentTarget.checked); setReviewed(false); }} />
        <Title order={4}>1. Capture conversation</Title>
        <Group>
          {recording ? <Button color="red" onClick={stop}>Stop recording</Button> : <Button disabled={!consent || disabled} onClick={() => void start()}>Record microphone</Button>}
          <FileButton accept="audio/*,video/webm,video/mp4" onChange={(file) => { if (file) acceptAudio(file); }} disabled={!consent || disabled}>{(props) => <Button {...props} variant="default" disabled={!consent || disabled}>Upload audio</Button>}</FileButton>
          <Button variant="subtle" disabled={!consent || disabled} onClick={() => { setAudio(undefined); setRecordingMs(undefined); setTranscriptionMs(undefined); changeTranscript(sampleTranscript); setError(''); }}>Use sample transcript</Button>
        </Group>
        {recording && <Group><Badge color="red">Recording · {formatDuration(recordingMs ?? 0)}</Badge><Text size="xs" c="dimmed">10 minute limit</Text></Group>}
        {audioUrl && !recording && <Card withBorder padding="sm"><Stack gap="xs">
          <Group justify="space-between"><Text fw={500} size="sm">Captured audio</Text><Text size="xs" c="dimmed">{recordingMs !== undefined ? `Recorded ${formatDuration(recordingMs)} · ` : ''}{audio ? (audio.size / 1024).toFixed(0) : 0} KB</Text></Group>
          <audio controls src={audioUrl} style={{ width: '100%' }} />
          <Button variant="light" disabled={!consent || disabled} onClick={() => void runInference('transcribe')}>Transcribe audio</Button>
        </Stack></Card>}
        <Title order={4}>2. Verify transcript</Title>
        <Textarea label="Conversation transcript" description="Correct transcription errors and add speaker labels or line breaks when needed. Changing the source invalidates the generated draft." placeholder="Record, upload, or use the sample…" value={transcript} onChange={(e) => changeTranscript(e.currentTarget.value)} minRows={5} autosize maxRows={12} disabled={!consent || disabled} maxLength={24000} />
        <Button disabled={!consent || !transcript.trim() || disabled} onClick={() => { if (!evidence || window.confirm('Replace the current draft with a new generation?')) void runInference('soap'); }}>Generate SOAP draft</Button>
        {evidence && <>
          <Group justify="space-between">
            <Title order={4}>3. Review and edit SOAP note</Title>
            <Group gap="xs"><Badge variant="light">{selectedCount - manualIds.length} AI-selected</Badge><Badge variant="outline" color="gray">{manualIds.length} clinician-added</Badge></Group>
          </Group>
          <Text size="sm" c="dimmed">The model selects exact source statements, including multiple statements from one transcript line; limited rule-based formatting makes recognized statements more readable. Unrecognized wording stays verbatim. Verify transcription, attribution, classification, omissions and all edits. Source evidence is not validation of the final note.</Text>
          <Group>
            <Button size="xs" variant="default" disabled={!consent || disabled} onClick={() => { if (window.confirm('Replace current note text and clinician edits with verbatim selected evidence?')) { setDraft(toDraft(evidence)); setReviewed(false); } }}>Restore verbatim draft</Button>
          </Group>
          {(() => {
            const lines = units;
            const selected = new Set(sections.flatMap((s) => evidence[s].map((item) => item.id)));
            const unselected = lines.filter((line) => !selected.has(line.id));
            return unselected.length > 0 && <Alert color="yellow" title={`${unselected.length} unselected transcript statement(s)`}>
              <Text size="sm">Review these for potentially omitted clinical information before saving. Add relevant statements to a section; leave questions and greetings unselected.</Text>
              <details><summary>Review unselected statements</summary>{unselected.map((line) => <Card key={line.id} withBorder padding="sm" mt="xs">
                <Stack gap="xs">
                  <Text size="sm">Line {line.line}: {line.text}</Text>
                  <Group gap="xs">
                    {sections.map((section) => <Button key={section} size="compact-xs" variant="default" disabled={!consent || disabled} onClick={() => addSource(line.id, section)}>
                      + {section[0].toUpperCase()}{section.slice(1)}
                    </Button>)}
                  </Group>
                </Stack>
              </Card>)}</details>
            </Alert>;
          })()}
          <SimpleGrid cols={{ base: 1, lg: 2 }}>
            {sections.map((s) => <Card key={s} withBorder padding="sm"><Stack gap="xs">
              <Textarea label={`${s[0].toUpperCase()}${s.slice(1)}`} value={draft[s]} onChange={(e) => { const value = e.currentTarget.value; setDraft((old) => ({ ...old, [s]: value })); setReviewed(false); }} autosize minRows={4} maxRows={10} disabled={disabled} />
              <details><summary>Source evidence ({evidence[s].length})</summary>{evidence[s].map((item) => <Text component="div" key={item.id} size="sm" mt="xs">Line {units[item.id - 1]?.line}: {item.text} <Badge size="xs" variant="light" color={manualIds.includes(item.id) ? 'gray' : 'blue'}>{manualIds.includes(item.id) ? 'Clinician added' : 'AI selected'}</Badge></Text>)}{!evidence[s].length && <Text size="sm">No selected evidence.</Text>}</details>
            </Stack></Card>)}
          </SimpleGrid>
          <Title order={4}>4. Confirm and save</Title>
          <Checkbox checked={reviewed} disabled={disabled} label="I reviewed the transcript and all four SOAP sections, corrected errors, and verified the patient and encounter." onChange={(e) => setReviewed(e.currentTarget.checked)} />
          {profile?.resourceType !== 'Practitioner' && <Alert color="yellow">Sign in as a practitioner to save a draft.</Alert>}
          {attemptedText !== undefined && !savedId && <Text size="sm">A save was attempted. Retry the same immutable draft to avoid duplicates.</Text>}
          {savedId ? <Alert color="green" title="Draft saved">Saved to this visit. <Link to={`/Patient/${patient.id}/DocumentReference/${savedId}`}>View patient document</Link>.</Alert> : <Button disabled={Boolean(busy || recording || closed || !reviewed || !consent || profile?.resourceType !== 'Practitioner')} onClick={() => void save()}>{attemptedText !== undefined ? 'Retry save' : 'Save reviewed draft (unsigned)'}</Button>}
        </>}
        <Button variant="default" disabled={Boolean(busy || recording || (attemptedText !== undefined && !savedId))} onClick={() => { if (savedId || (!transcript && !audio) || window.confirm('Discard this unsaved scribe session?')) reset(); }}>Start new session</Button>
        <Title order={4}>Saved scribe notes</Title>
        {saved.length === 0 && <Text size="sm" c="dimmed">No saved scribe notes found for this visit.</Text>}
        {saved.map((doc) => <details key={doc.id}><summary>{doc.date ? new Date(doc.date).toLocaleString() : doc.id} · {doc.docStatus ?? 'unknown status'}</summary><Text component="pre" size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{doc.content?.[0]?.attachment?.data ? decodeText(doc.content[0].attachment.data) : 'No inline note.'}</Text><Link to={`/Patient/${patient.id}/DocumentReference/${doc.id}`}>Open in Documents</Link></details>)}
      </>}
    </Stack>
  </Card>;
}
