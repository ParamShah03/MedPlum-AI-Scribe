# Medical scribe — local Medplum Provider prototype

**Development handoff; not a verified end-to-end submission. Fictional data only.**

This overlay targets Medplum upstream commit `280dc02b000eeaa131118b4033be1a53d14a7251` (Provider 5.2.18 as inspected via GitHub). It adds a Medical scribe card to the Provider visit Notes screen, a local-only demo seeder, and a small local Python inference service. The existing native chart-note editing/signing workflow is unchanged. No deployment is required.

## What is included

- Record microphone audio (up to ten minutes / 25 MB), upload an audio file, or use a sample transcript to test the non-audio workflow.
- Local English speech recognition with faster-whisper; transcript editing before generation.
- Conservative automatic clause segmentation derives non-overlapping exact evidence spans from the unchanged transcript. Local Ollama classifies each candidate span into Subjective, Objective, Assessment or Plan (or ignore); selected fragments may originate from the same transcript line. Unlabeled and segmented statements receive bounded adjacent context. The service and client independently reconstruct candidate spans and validate selected IDs and exact source text. No clinician split-approval step is added. The draft uses limited deterministic formatting of recognized speaker-labeled statements, with verbatim fallback and a restore-verbatim action. No model-generated clinical prose is accepted. Missing evidence is labeled, not filled with assumptions.
- Four editable SOAP sections, source evidence with AI/clinician attribution, one-click assignment of unselected source spans, explicit clinician review checkbox, unsigned save.
- Guided workflow, recording timer, and actual browser request times for transcription and SOAP generation.
- Saved notes are FHIR R4 `DocumentReference` resources (status `current`, docStatus `preliminary`), with subject `Patient/{id}`, context.encounter `Encounter/{id}`, authenticated practitioner author, LOINC progress-note type, and UTF-8 inline plain-text attachment. The existing chart note is not overwritten. The encounter panel lists saved notes and the Documents screen can preview the text.
- Demo setup creates two fictional patients and encounters; repeat runs reuse resources using conditional create.

## Prerequisites (macOS)

Git, Docker Desktop running, Node **22.22+ within 22.x or 24.2+ within 24.x** (per pinned root package), compatible npm (upstream specifies 11.21.3), Python 3.11 or 3.12 recommended for speech dependencies, and [Ollama](https://ollama.com/download). Chrome is recommended for microphone capture. Allow disk space for the Medplum monorepo, npm dependencies, Docker services and models. The initial install and model downloads require internet; inference is local afterward. No paid API key is needed.

## 1. Clone and apply the code

Extract this ZIP alongside (not inside) your intended Medplum checkout. From the directory containing the extracted folder:

```bash
git clone https://github.com/medplum/medplum.git
cd medplum
git checkout 280dc02b000eeaa131118b4033be1a53d14a7251
git switch -c feature/medical-scribe
python3 ../medplum-scribe-starter/apply.py .
git status --short
git diff
```

The installer checks the exact commit and upstream insertion anchors, then copies the feature files. It refuses to overwrite existing feature files or modified integration files. It does not push or commit. Review the files before running. The original upstream license and attribution remain in modified files; new code is intended as an Apache-2.0-compatible contribution.

## 2. Install/build and run Medplum

From `medplum/`:

```bash
npm ci
npm run build
docker compose up -d
```

The Provider README calls for the full workspace build. For the API alone upstream documents `npm run build:fast`. See the [pinned Provider README](https://github.com/medplum/medplum/blob/280dc02b000eeaa131118b4033be1a53d14a7251/examples/medplum-provider/README.md) and [upstream run-the-stack guide](https://www.medplum.com/docs/contributing/run-the-stack).

Terminal A (Medplum API):

```bash
cd packages/server
npm run dev
```

From another terminal, verify:

```bash
curl http://localhost:8103/healthcheck
```

Expected upstream health response: `ok: true`, `postgres: true`, `redis: true`.

Terminal B (Provider; from repo root):

```bash
cd examples/medplum-provider
cp .env.defaults .env
# Edit the existing MEDPLUM_BASE_URL line in .env so it is exactly:
# MEDPLUM_BASE_URL=http://localhost:8103/
npm run dev
```

Do not overwrite an existing customized `.env`; edit it instead. Open `http://localhost:3001/`. Use the default local dev account `admin@example.com` / `medplum_admin` only for local development. If Provider previously pointed to the hosted service, clear site session storage or use a new browser profile. If the local account is not a Practitioner, create/sign in as one using Medplum's normal account setup. The scribe intentionally refuses a hosted Medplum base URL. The general Medplum admin app can also be started with `cd packages/app && npm run dev` (port 3000), useful for inspecting FHIR resources.

## 3. Run local speech and SOAP inference

Terminal C: launch the Ollama app, or run `ollama serve` if it is not already running. In another terminal:

```bash
ollama pull qwen2.5:3b
```

The default Ollama model is `qwen2.5:3b`; set `SCRIBE_LLM_MODEL` to another locally installed model if changing it. The default Whisper model is `small.en`; set `SCRIBE_WHISPER_MODEL` to another compatible English Whisper model if needed. The first audio request may need to download model weights; prime this before a walkthrough.

Terminal D (from Medplum repo root):

```bash
cd tools/fictional-scribe
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m unittest -v
python scribe.py
```

Verify `curl http://127.0.0.1:8765/health`. It reports configuration and listener health, not actual model readiness. The service is bound only to loopback; POST requests require a permitted local Provider Origin and a custom header. This is a local prototype, **not production authentication**.

## 4. Demonstrate the feature

1. In Provider, click **Scribe Demo** under Quick Links; click **Create or find fictional visits**.
2. Open Avery Demo-Cough's visit. Under Notes, open Medical scribe. Confirm fictional recording permission.
3. Record a short two-person conversation or upload audio. Stop recording; listen if desired; click **Transcribe audio**. Fix transcription errors and add speaker labels/line breaks as needed. Alternatively **Use sample transcript** bypasses audio for debugging only.
4. Click **Generate SOAP draft**. Inspect all four sections and expand Source evidence. Notice that missing information is not inferred.
5. Edit a section; check the review checkbox. Click **Save reviewed draft (unsigned)**. Verify the success message and document link.
6. Reload, reopen the same visit and scribe; verify the saved content is still visible. Open the patient's Documents view and inspect the note. Open Jordan's visit and verify Avery's note does not appear. Verify the DocumentReference JSON in the admin app: patient reference, encounter reference, practitioner author, preliminary status, content.

### Fictional spoken conversation to read aloud

Patient: I have had a dry cough for three days. No fever or shortness of breath.

Patient: I am not taking any medication for the cough.

Clinician: Your temperature is 98.6 degrees Fahrenheit and oxygen saturation is 98 percent.

Clinician: Your lungs sound clear on examination.

Clinician: My assessment is a possible viral upper respiratory infection.

Clinician: We agreed on rest, fluids, and follow-up if symptoms worsen.

These are fictional statements for software testing, not clinical recommendations. For a second case use: “Patient: My headache started yesterday. I have no nausea.” No exam, assessment or plan was documented; those sections should remain marked missing.

For a reproducible synthetic audio recording on macOS, use the built-in `say` tool (optional; voices vary by installation):

```bash
say -o /tmp/scribe-demo.aiff 'I have had a dry cough for three days. No fever or shortness of breath. My lungs sound clear on examination. My clinician said possible viral illness. We agreed on follow-up if symptoms worsen.'
afconvert -f WAVE -d LEI16 /tmp/scribe-demo.aiff /tmp/scribe-demo.wav
```

Upload `/tmp/scribe-demo.wav`. This single-voice sample is for transport/STT smoke testing, not speaker attribution evaluation.

## 5. Test and verify before submission

Run the repository's Provider build and tests from root:

```bash
npm run build --workspace medplum-provider
npm run test --workspace medplum-provider -- src/scribe/scribeCore.test.ts
npm run test --workspace medplum-provider -- src/components/encounter/EncounterChart.test.tsx
```

### Verification status at handoff

- Passed in the assistant's isolated environment: 8 Python unit tests (grounding, schema validation, invalid IDs, missing input, mocked LLM and failure behavior); strict TypeScript compilation of `scribeCore.ts`; 11 Node assertions for helper behavior, including identity validation and Unicode.
- Not yet run: actual repository clone, overlay application against real files, full TypeScript/React build, Vitest in Medplum, local Docker/API, real microphone and Whisper inference, actual Ollama response, FHIR create/search/preview, and upstream regressions. Network/Docker were unavailable in the assistant runtime. Do not describe these as passing until you personally run them.

Manual acceptance checks (record actual results and failures):

| Case | Expected |
| --- | --- |
| Microphone and audio upload | Real speech becomes editable transcript |
| Missing objective/assessment/plan | Explicit missing statement, not invented measurements or plan |
| Negation and uncertainty | “No fever” and “possible” remain intact |
| Incorrect speaker or ambiguity | Clinician can fix transcript/labels and regenerate; no unreviewed save |
| Transcript edit after generation | Draft invalidated; must regenerate |
| Save without review | Disabled |
| Switch encounters | Component resets, old audio stopped, no stale generation saved to new encounter |
| Wrong patient route | Scribe hidden / fresh identity assertion rejects mismatched visit |
| Save and reload | Correct patient's encounter-specific draft persists |
| Network error during save | Retry same immutable session ID; no duplicate for the same session |
| Model or service down | Clear error; source is retained |
| Closed/locked visit | New draft UI disabled; verify no save |
| Hosted API | Scribe and demo seeding disabled |

## Design choices and limitations

Medplum owns identity, encounter state, authorization and persistence. React/Mantine fit the Provider codebase; a tiny Python sidecar isolates audio/LLM dependencies. The AI receives transcript text only, no Medplum access token or identifiers. It has no access to orders, diagnoses or chart mutation APIs. The conditional-create identifier makes retries idempotent within a live session; reloading after an ambiguous response loses that in-memory key, so check existing saved notes before starting a new session. A fresh encounter read checks patient association/status immediately before save, but does not atomically coordinate with concurrent chart signing. DocumentReference is a separate preliminary note, not a legally signed ClinicalImpression. Existing note is not replaced or signed. Full interoperability and policy checks are still needed.

The extractive model response is constrained to source evidence; deterministic display formatting can change wording, and the clinician must verify that meaning is preserved. Neither approach proves semantic accuracy. Whisper can mishear words; an LLM can select an irrelevant line, misclassify a question, omit content or lose context, and clinician edits can add content. There is no diarization, no medical accuracy validation, no long-recording streaming. `evaluate_soap.py` checks the original development regression dataset; `evaluate_span_cases.py` checks known mixed-clause, measurement provenance and unlabeled-denial failures using unchanged transcripts. Neither is independent clinical validation. Candidate segmentation only recognizes limited boundary patterns, can miss mixed clauses or separate dependent language incorrectly, and context and classification can still be wrong. Clinician review remains mandatory. `benchmark_whisper.py` compares speech recognition on the same reference audio. No raw audio or transcript is intentionally persisted by this app; only the reviewed note is saved in Medplum. Audio exists temporarily on local disk during inference; process crashes may leave temporary files. Local models may download weights from the internet on first use. Do not use real PHI. A production version would need authenticated inference, access-policy integration, consent and retention governance, audit/provenance, durable idempotency, concurrency protection, speaker attribution, medical evaluation, browser/end-to-end tests and operational monitoring.

## AI use and time spent (complete before sending)

AI assistance: ChatGPT inspected upstream source via GitHub, proposed the architecture, drafted the overlay and tests, and executed isolated Python/TypeScript checks. The developer must review each diff, run the complete stack, verify clinical source fidelity and FHIR linkage, fix issues, and record the actual results. Do not present AI-generated tests as evidence of end-to-end functionality.

Record your actual hands-on time, including review, setup, debugging, testing and walkthrough preparation. Suggested log (not actual time):

| Activity | Actual time |
| --- | --- |
| Understanding Medplum and design | TBD |
| Local setup and model setup | TBD |
| Implementation and code review | TBD |
| Testing, fixes and documentation | TBD |
| Total | TBD |

## Submission

Use a private fork/repository or a Git patch/ZIP shared directly with the reviewer, rather than publishing an interview take-home publicly without permission. Do not include `.env`, credentials, recordings, model files, database dumps or real patient data. Include the final running instructions, actual verification status, time log and remaining improvements. Do not send this development handoff as a finished submission until the local acceptance checks have been completed.
