# AI Medical Scribe for Medplum

**Param Shah · Local, fictional-data prototype · December 2026**

A clinician can record or upload a spoken visit, correct its transcript, generate a source-grounded SOAP draft, review and edit it, and save it to the selected patient and encounter in Medplum. The feature is integrated into the existing Provider encounter screen; it does not replace or sign the native chart note.

**Scope:** fictional visits only. This is an interview prototype, not a clinically validated or production-ready medical device. Clinician review is required; the AI can omit or misclassify information and speech recognition can be wrong.

## Quick overview

| Component | Implementation |
| --- | --- |
| UI | Medplum Provider, React, TypeScript, Mantine |
| Speech recognition | Faster Whisper `small.en`, CPU/int8 |
| SOAP extraction | Qwen 2.5 3B via local Ollama, deterministic candidate segmentation and selective contextual classification |
| Inference service | Python HTTP sidecar, loopback only |
| Persistence | Medplum FHIR R4 `DocumentReference`, unsigned/preliminary, linked to Patient and Encounter |
| Infrastructure | Medplum API, PostgreSQL 16, Valkey (Redis-compatible) |

The implementation is on branch `ai-scribe`, based on Medplum upstream commit `280dc02b000eeaa131118b4033be1a53d14a7251` (5.2.18). Upstream source and licensing are retained.

## 1. Run locally

### Prerequisites

- macOS (tested on Apple M1, 8 GB unified memory); Git, Docker Desktop, Node and npm, Python 3.12, Ollama, Chrome or another browser with microphone support.
- Upstream root package supports Node 22.22+ within 22.x or 24.2+ within 24.x; it declares npm 11.21.3. Local development used Node 24.13.1 and npm 11.8.0.
- Start Docker Desktop before running Compose. Initial dependency and model downloads require internet; no paid inference API or external AI key is needed afterward. Allow disk space for the monorepo, Docker images, dependencies and model weights.
- Use a checkout path without spaces where practical (the Compose bind mount caused a setup problem during development).

### Clone and build

From a directory in which you want a fresh checkout (requires access to the submission repository):

```bash
git clone --branch ai-scribe https://github.com/ParamShah03/MedPlum-AI-Scribe.git medplum-scribe
cd medplum-scribe
npm ci --include=dev
npm run build
npm run build --workspace medplum-provider
docker compose up -d
docker compose ps
```

All subsequent terminal instructions start from the repository root unless stated otherwise. No starter ZIP or overlay installer is needed.

### Terminal 1 — Medplum API

```bash
cd packages/server
npm run dev
```

From a separate terminal, verify `curl http://localhost:8103/healthcheck` reports `ok: true`, `postgres: true` and `redis: true`.

### Terminal 2 — Provider application

```bash
cd examples/medplum-provider
[ -f .env ] || cp .env.defaults .env
```

Edit `.env` so the existing `MEDPLUM_BASE_URL` line is exactly:

```dotenv
MEDPLUM_BASE_URL=http://localhost:8103/
```

Do not overwrite an existing customized `.env`. Then run:

```bash
npm run dev
```

Open <http://localhost:3001/>. For a fresh default local development stack, sign in using the upstream development account `admin@example.com` / `medplum_admin` (local only). Use a Practitioner profile. If the browser was previously connected to hosted Medplum, use a clean browser profile or clear the local Provider session storage and sign in again. The scribe deliberately does not operate against a hosted Medplum URL.

### Terminal 3 — Ollama

Start the Ollama desktop application or, if not already running:

```bash
ollama serve
```

In a separate terminal:

```bash
ollama pull qwen2.5:3b
ollama list
```

### Terminal 4 — Python scribe service

```bash
cd tools/fictional-scribe
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m pip check
python -m unittest -v
python scribe.py
```

The pinned speech dependencies are `faster-whisper==1.2.1` and `av==18.1.0`. Pinning PyAV resolves an audio-decoding compatibility failure found during local development. The default LLM is `qwen2.5:3b` and the default Whisper model is `small.en`; override with `SCRIBE_LLM_MODEL` and `SCRIBE_WHISPER_MODEL` only when testing alternatives.

Verify from another terminal:

```bash
curl http://127.0.0.1:8765/health
```

Expected configuration response:

```json
{"ok":true,"mode":"fictional-local","llm":"qwen2.5:3b","whisper":"small.en"}
```

This endpoint confirms the listener and configured models, not model readiness. The first transcription can download model weights; transcribe a fictional sample once before the demo.

### Optional terminal 5 — Medplum Admin

```bash
cd packages/app
npm run dev
```

Open <http://localhost:3000/> to inspect actual FHIR resource JSON.

| Service | Local address/port |
| --- | --- |
| Provider | `http://localhost:3001` |
| Admin (optional) | `http://localhost:3000` |
| Medplum API | `http://localhost:8103` |
| Python scribe | `http://127.0.0.1:8765` |
| Ollama | `http://127.0.0.1:11434` |
| PostgreSQL / Valkey | `5432` / `6379` |

Upstream reference: [Provider README at the pinned commit](https://github.com/medplum/medplum/blob/280dc02b000eeaa131118b4033be1a53d14a7251/examples/medplum-provider/README.md) and [Medplum local-stack guide](https://www.medplum.com/docs/contributing/run-the-stack).

## 2. Demonstrate the workflow

1. In Provider, open **Scribe Demo** from Quick Links and click **Create or find fictional visits**. Repeat calls reuse the two fictional patient/encounter pairs (Avery Demo-Cough and Jordan Demo-Followup).
2. Open Avery's visit, select the Note & Tasks section and open **AI Medical Scribe**. Confirm fictional recording permission.
3. Record a short fictional conversation or upload audio. Stop recording, play it back if needed and select **Transcribe audio**. Review transcription errors and speaker attribution; labels can be added manually. Alternatively select **Use sample transcript** for a deterministic text-only demonstration.
4. Click **Generate SOAP draft**. Review all four editable sections, expand source evidence and check any unselected statements. Add relevant omitted spans with the existing section assignment buttons or edit the note directly. Restore verbatim evidence if needed (this replaces current note edits).
5. Confirm clinical review and click **Save reviewed draft (unsigned)**. Open **View patient document**. Reload the visit to verify persistence. Open Jordan's visit to check that Avery's notes are not listed there.

### Fictional spoken example

Read the utterances naturally, with a pause between turns. Speaker labels can be supplied during transcript review if necessary. These are test statements, not medical advice.

```text
Patient: I have had a dry cough for three days. No fever or shortness of breath.
Patient: I am not taking any medication for the cough.
Clinician: Your temperature is 98.6 degrees Fahrenheit and oxygen saturation is 98 percent.
Clinician: Your lungs sound clear on examination.
Clinician: My assessment is a possible viral upper respiratory infection.
Clinician: We agreed on rest, fluids, and follow-up if symptoms worsen.
```

For a mixed-statement demonstration, paste the following unchanged into the transcript editor and generate:

```text
Patient: I have had a sore throat for three days and I deny difficulty breathing.
Doctor: Your throat is red on examination, this may be viral pharyngitis, and I recommend rest and hydration.
```

The final implementation placed the four candidate spans into the four correct SOAP sections in local testing, without asking the clinician to split the transcript. This is a known regression example, not a guarantee for arbitrary conversations.

## 3. Architecture and design choices

```mermaid
flowchart TD
    U[Clinician in Medplum Provider] --> C[Record or upload audio]
    C -->|POST /transcribe| W[Python sidecar: Faster Whisper small.en]
    W --> T[Editable transcript]
    U -->|Optional sample text| T
    T -->|POST /soap| S[Deterministic source-span segmentation]
    S --> R[Selective prompt routing and guardrails]
    R -->|Local API| Q[Ollama: Qwen 2.5 3B]
    Q --> V[Backend category and evidence validation]
    V --> F[Frontend independent span validation and formatting]
    F --> E[Clinician review, edit and confirm]
    E -->|Fresh encounter read + conditional create| M[Medplum FHIR API]
    M --> P[(PostgreSQL)]
    M --> K[Valkey cache]
    M -->|Filtered DocumentReference search| U
```

The Python sidecar processes audio or transcript data; it does not receive a Medplum access token, patient ID or encounter ID as separate request fields. Ollama receives transcript statements and, where applicable, nearby context. It does not receive audio or have chart mutation tools. Medplum handles identities and note persistence using the signed-in practitioner.

**Source-grounded extraction instead of free-form generation.** The model returns a constrained category for each candidate span. Python and TypeScript derive matching candidate units from the original transcript and validate evidence IDs, exact text and duplicate selection. A conservative segmentation rule allows different clauses from one line to populate different sections without changing the transcript. Normal speaker-labeled statements retain the earlier classification prompt, segmented clauses use focused prompts with inherited attribution for inference, and ordinary unlabeled statements receive bounded adjacent context. Clear standalone questions can bypass model inference; explicit patient reports and some first-person report patterns are constrained to Subjective or Ignore. None of these safeguards guarantees semantic correctness.

**Presentation separated from evidence.** Limited rule-based wording changes make recognized statements easier to read; unknown or unsafe-to-rewrite patterns stay verbatim. Original evidence is visible and recoverable. Unselected statements remain available for review. A source edit invalidates the draft, and review must be renewed after editing. Clinician edits are not automatically fact-checked.

**Local model choice.** Whisper `small.en` improved word error rate on the same human-recorded fictional sample (9.80% to 3.92%). Qwen 3B matched 7B on the original 20-item development set with lower observed latency; it is the more practical default on an 8 GB Mac. See [evaluation and testing](scribe-docs/EVALUATION.md) for complete measurements and caveats.

**Native integration and recovery.** Mantine fits the existing encounter UI. Native Medplum notifications surface actionable errors without scrolling and without exposing raw inference exceptions or temporary audio paths. Audio capture is bounded (10 minutes, 25 MB); transcript and generation limits prevent unbounded requests. Actual browser inference-request timings are shown to the clinician.

### Persistence and identity

| FHIR field | Value / purpose |
| --- | --- |
| `resourceType` | `DocumentReference` |
| `status` / `docStatus` | `current` / `preliminary` (unsigned) |
| `subject.reference` | Selected `Patient/{id}` |
| `context.encounter[].reference` | Selected `Encounter/{id}` |
| `author[].reference` | Signed-in `Practitioner/{id}` |
| `type.coding` | LOINC `11506-3` (Progress note) |
| `identifier` | Unique in-memory session UUID, under the scribe identifier system |
| `content[].attachment` | UTF-8 text/plain SOAP note, Base64 encoded (not encrypted) |

The save path re-reads the encounter without cache, checks patient association and encounter status, and uses Medplum conditional create. A submitted payload is frozen for same-session retries; the returned resource is checked against the expected identity and content. Encounter note searches use both patient and encounter references and recheck them client-side. The native chart note is not overwritten or signed. This is application-level filtering and client-side protection, not a new authorization policy.

### Code map

| Path | Responsibility |
| --- | --- |
| `examples/medplum-provider/src/scribe/ScribePanel.tsx` | Capture, review, timers, notifications, saving |
| `examples/medplum-provider/src/scribe/scribeCore.ts` | Evidence helpers, formatting, validation, identity guards |
| `examples/medplum-provider/src/scribe/ScribeDemoPage.tsx` | Idempotent fictional-data setup |
| `examples/medplum-provider/src/components/encounter/EncounterChart.tsx` | Integration with visit chart |
| `tools/fictional-scribe/scribe.py` | Local HTTP API, transcription, segmentation, classification |
| `tools/fictional-scribe/test_scribe.py` | Backend regression and error tests |
| `examples/medplum-provider/src/scribe/scribeCore.test.ts` | Frontend helper tests |
| `tools/fictional-scribe/evaluate_*.py` | Fictional classification evaluations |
| `tools/fictional-scribe/benchmark_whisper.py` | Same-audio speech-model comparison |

## 4. Verification and measured results

The full feature was exercised locally on the M1 Mac, including actual microphone input, upload, Whisper and Ollama inference, note editing, saving/reloading, patient and encounter filtering, closed encounter UI protection, invalid audio rejection, duplicate-click prevention and offline save recovery. The saved FHIR JSON and decoded SOAP text were inspected. The feature-specific suites contain 23 frontend and 33 backend tests; the developer reported all passing after the final patches. This is not a claim that the entire upstream Medplum suite was run.

| Measurement | Result |
| --- | --- |
| Original development regression | 20/20 (100%) |
| Known-failure span regression | 19/20 (95%) |
| Combined development classification | 39/40 (97.5%); mean 3.21 s across 8 short visits |
| New fictional holdout | 27/33 exact expected matches (81.82%); 7/7 visits completed; mean 3.005 s |
| Holdout correct relevant recall / selected precision | 22/28 (78.57%) / 22/24 (91.67%) |
| Human recording WER (`base.en` → `small.en`) | 9.80% → 3.92%; 60% relative reduction on one recording |

The holdout was created after feature freeze and not used for further AI tuning. All cases are fictional; exact-match scoring penalizes differences in span boundaries, and these small datasets are not clinical validation. The full [evaluation and reliability report](scribe-docs/EVALUATION.md) includes failure analysis and reproduction commands.

Run feature tests from the repo root:

```bash
npm run build --workspace medplum-provider
npm run test --workspace medplum-provider -- src/scribe/scribeCore.test.ts
cd tools/fictional-scribe
source .venv/bin/activate
python -m unittest -v
```

With Ollama running, execute `python evaluate_soap.py`, `python evaluate_span_cases.py`, and `python evaluate_unseen_cases.py` in the same activated environment. Scores may vary with model versions and runtime. The span regression script returns a nonzero exit when there is a mismatch; this is expected if the known 19/20 result recurs. See the evaluation report for benchmark audio creation and expected results.

## 5. Limitations and next steps

- No automatic speaker diarization. Whisper can mishear clinical terms, and the transcript may combine speakers or contain fragmented turns. The clinician must verify speaker attribution and wording.
- Automatic segmentation recognizes limited transitions. Unfamiliar mixed clauses, short contextual answers, some patient-reported home measurements and uncertain diagnosis/plan boundaries remain challenging. The holdout exposes these failures. A next step is more general source-span extraction with context-aware attribution and a larger clinician-labeled evaluation set, not simply adding rules for the existing holdout.
- The source-validation contract limits model-generated text; it cannot prove that selected text is true, complete or correctly categorized. Display transformations and clinician edits need review. No clinical validation, model confidence calibration, or production medical safety assurance is claimed.
- The local service is loopback-bound and checks allowed Host/Origin and a custom header; these are local safeguards, not authenticated production access control. No intentional raw-audio or transcript persistence is implemented; temporary audio is cleaned on normal completion, but crashes may leave files. The reviewed note is persisted. Local dependencies and weights need initial downloads. Real PHI must not be used.
- Conditional create protects the same in-memory session. Rapid duplicate clicks and ordinary offline-save retry were tested, but successful server creation followed by a lost response was not explicitly simulated. Reloading after an uncertain response loses the in-memory session key. The fresh encounter read does not atomically coordinate with concurrent chart signing/status changes. Durable idempotency and server-side workflow enforcement are future work.
- The prototype does not implement complete provenance/audit of AI suggestions and edits, production consent/retention governance, streaming transcription, or comprehensive browser automation. Production would require these, access-policy enforcement, observability, clinical evaluation and broader security testing.

## 6. AI assistance and development effort

ChatGPT was used to inspect relevant Medplum source, propose implementation alternatives, generate initial code and iterative patches, help debug dependency failures, create test/evaluation scripts, and draft documentation. Generated code was not treated as automatically correct. I applied the changes locally, ran builds and unit tests, exercised the real browser/audio/FHIR workflow, compared model outputs with fictional source statements, measured runtime, reported failures, and iterated on the architecture and UI. In particular, I rejected a proposed manual split-approval workflow in favor of automatic segmentation, retained the smaller model after benchmarking, and requested native notification styling. AI-assisted tests and manual verification provide different kinds of evidence; neither establishes clinical validity.

**Actual development effort: approximately 16.5 hours (including AI-assisted development and hands-on verification).**

| Activity | Hours |
| --- | ---: |
| Understanding Medplum and architecture design | 1 |
| Environment and AI model setup | 1.5 |
| Core implementation and code review | 8 |
| AI optimization and benchmarking | 2 |
| UI/UX improvements | 1 |
| Reliability and FHIR testing | 2 |
| Documentation and demo preparation | 1 |
| **Total** | **16.5** |

## Troubleshooting and submission hygiene

- API unhealthy: confirm Docker Desktop is running, run `docker compose ps` from root, and inspect the server terminal. Avoid deleting the database volume merely to resolve a startup error.
- Local inference unavailable: check `curl http://127.0.0.1:8765/health`, `ollama list`, and that the Python service is using the activated `.venv` with the pinned requirements. Restart only the affected service. If port 11434 is in use, Ollama may already be running.
- Audio error: use a valid supported recording, grant browser microphone permission, and verify the PyAV pin. The initial model load may take longer than later requests.
- Provider points to hosted API: fix `.env`, restart Provider and use a clean local session. Scribe is intentionally disabled for hosted URLs.
- To stop the demo, use Ctrl+C in the running service terminals and `docker compose stop` from root if desired; this preserves the database volume.

Share the `ai-scribe` branch with the reviewer through an authorized private repository or approved code-delivery method. Do not commit `.env`, credentials, `.venv`, model weights, recordings, database dumps or real patient data. Keep upstream notices.
