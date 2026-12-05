import { Alert, Button, Card, Stack, Text, Title } from '@mantine/core';
import type { Encounter, Patient } from '@medplum/fhirtypes';
import { useMedplum, useMedplumProfile } from '@medplum/react';
import type { JSX } from 'react';
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { localMedplum } from './scribeCore';

const SYSTEM = 'https://example.invalid/fictional-scribe/demo';
const cases = [
  { key: 'cough', given: 'Avery', family: 'Demo-Cough' },
  { key: 'followup', given: 'Jordan', family: 'Demo-Followup' },
];

export function ScribeDemoPage(): JSX.Element {
  const medplum = useMedplum();
  const profile = useMedplumProfile();
  const [visits, setVisits] = useState<{ label: string; patientId: string; encounterId: string }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const local = localMedplum(medplum.getBaseUrl());

  async function seed(): Promise<void> {
    if (!local || running.current || profile?.resourceType !== 'Practitioner' || !profile.id) return;
    running.current = true; setBusy(true); setError('');
    try {
      const results = [];
      for (const item of cases) {
        const patient = await medplum.createResourceIfNoneExist<Patient>({
          resourceType: 'Patient', active: true, identifier: [{ system: SYSTEM, value: item.key }],
          name: [{ given: [item.given], family: item.family }], birthDate: '1990-01-01',
        }, `identifier=${encodeURIComponent(`${SYSTEM}|${item.key}`)}`);
        const encounter = await medplum.createResourceIfNoneExist<Encounter>({
          resourceType: 'Encounter', status: 'in-progress', class: { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'AMB', display: 'ambulatory' },
          identifier: [{ system: SYSTEM, value: `${item.key}-visit` }],
          subject: { reference: `Patient/${patient.id}` }, participant: [{ individual: { reference: `Practitioner/${profile.id}` } }],
          period: { start: new Date().toISOString() }, type: [{ text: 'Fictional scribe demonstration' }],
        }, `identifier=${encodeURIComponent(`${SYSTEM}|${item.key}-visit`)}`);
        if (encounter.subject?.reference !== `Patient/${patient.id}`) throw new Error('Demo encounter belongs to a different patient.');
        results.push({ label: `${item.given} ${item.family}`, patientId: patient.id, encounterId: encounter.id });
      }
      setVisits(results);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not seed demo visits.'); }
    finally { setBusy(false); running.current = false; }
  }

  return <Card withBorder m="lg" maw={700}><Stack>
    <Title order={2}>Scribe demonstration setup</Title>
    <Text>Create two fictional patients and outpatient visits on the local Medplum server. Re-running this operation reuses the same demo resources.</Text>
    {!local && <Alert color="red">Local Medplum on port 8103 is required. No hosted records will be created.</Alert>}
    {profile?.resourceType !== 'Practitioner' && <Alert color="yellow">Sign in as a practitioner to seed and review demo visits.</Alert>}
    {error && <Alert color="red">{error}</Alert>}
    <Button loading={busy} disabled={!local || profile?.resourceType !== 'Practitioner'} onClick={() => void seed()}>Create or find fictional visits</Button>
    {visits.map((visit) => <Card key={visit.encounterId} withBorder><Stack gap="xs"><Text fw={600}>{visit.label}</Text><Link to={`/Patient/${visit.patientId}/Encounter/${visit.encounterId}`}>Open fictional visit</Link></Stack></Card>)}
    <Text size="sm" c="dimmed">Use Avery for the first demo and Jordan to verify that drafts never cross patient or visit boundaries.</Text>
  </Stack></Card>;
}
