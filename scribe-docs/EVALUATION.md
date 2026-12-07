# Evaluation and reliability report

**AI Medical Scribe · Param Shah · December 2026**

## Scope and methodology

The application was evaluated locally on an Apple M1 Mac with 8 GB unified memory. All transcripts and recordings are fictional. Classification expectations are developer-authored, not independently clinician-labeled. Measurements below come from observed terminal outputs and manual checks during development; they are individual runs, not statistically robust benchmarks. Latency depends on model loading, machine load and transcript length. The AI pipeline was frozen before the new fictional holdout was evaluated; later changes were notification/error handling only.

Classification metrics count a relevant item as correct only when the expected source text is selected into the expected SOAP section. Selected precision is correct relevant selections divided by all selected items. Correct relevant recall is correct relevant selections divided by all expected relevant items. Overall/exact-match accuracy includes correctly ignored items where defined by the dataset. Segmentation disagreements can count as misses even when the information remains somewhere in the note.

## 1. Development regression and architecture experiments

The initial batch-selection approach produced an empty draft on the sample. A small exploratory experiment comparing prompt strategies led to per-statement classification; medication-history omissions then motivated clearer definitions and examples. Deterministic question filtering and role constraints improved the original 20-item regression. Later testing showed that a single line can contain examination, assessment and plan, motivating source-preserving candidate segmentation. Unconditional context caused regressions, so selective context routing restored the previously working labeled-statement behavior.

| Original 20-item development set | Correct | Overall accuracy | Relevant recall | Selected precision |
| --- | ---: | ---: | ---: | ---: |
| Per-statement classification with expanded medication examples | 16/20 | 80% | 87.5% | 77.78% |
| Hybrid classification guardrails | 20/20 | 100% | 100% | 100% |
| Automatic segmentation + unconditional context | 18/20 | 90% | 87.5% | 100% |
| Automatic segmentation + selective context (final) | 20/20 | 100% | 100% | 100% |

The last architecture achieved 19/20 on the additional known-failure span regression. The sole mismatch was “Further evaluation is needed before making a diagnosis” placed under Assessment instead of the expected Plan. The source text remained present. Across both development sets, 39/40 expected classifications were correct; all 36 relevant spans were selected, but one was assigned to a different section (35/36 correctly categorized). These results are development regressions, not a generalization claim.

| Final regression conversation | Correct / expected | Generation seconds |
| --- | ---: | ---: |
| Cough | 6/6 | 6.06 |
| Headache | 5/5 | 2.06 |
| Unlabeled medication response | 3/3 | 2.95 |
| Fictional follow-up | 6/6 | 2.56 |
| Uncertain migraine | 2/3 | 2.55 |
| Home versus clinic measurements | 7/7 | 4.10 |
| Mixed clinician statement | 4/4 | 2.03 |
| Unlabeled recorded cough | 6/6 | 3.37 |
| Total | 39/40 | 25.68 (3.21 mean) |

## 2. LLM model comparison

Both Qwen models ran the same original 20-item development dataset at the hybrid-guardrail stage, before the final segmentation changes.

| Conversation | Qwen 2.5 3B (s) | Qwen 2.5 7B (s) |
| --- | ---: | ---: |
| Cough | 7.30 | 32.05 |
| Headache | 2.41 | 4.84 |
| Unlabeled medication response | 0.94 | 1.88 |
| Fictional follow-up | 2.76 | 4.97 |
| Total | 13.41 | 43.74 |
| Mean | 3.35 | 10.94 |
| Mean excluding first case | 2.04 | 3.90 |
| Accuracy | 20/20 | 20/20 |

The 7B run may include initial model-load overhead; this was not a controlled cold/warm comparison. Even excluding the first conversation, 3B was faster on this run. No advantage for 7B was demonstrated on this dataset; it was not benchmarked on the final holdout. Qwen 3B was retained to reduce latency and likely memory pressure on the 8 GB machine. Peak memory was not instrumented.

## 3. Speech recognition comparison

The same reference audio was passed to both Faster Whisper models with CPU/int8, English, VAD enabled and beam size 3. The benchmark tokenizes lowercase words and numbers (retaining decimals/apostrophes), then computes word-level edit distance divided by reference word count. Numerical spelling and hyphenation differences can count as errors. WER is not clinical accuracy.

| Recording | Model | Audio duration (s) | Load time (s) | Transcription (s) | WER |
| --- | --- | ---: | ---: | ---: | ---: |
| macOS synthetic speech | base.en | 16.616 | 0.701 | 1.060 | 0% |
| macOS synthetic speech | small.en | 16.616 | 13.848 | 2.114 | 0% |
| Human-read fictional script | base.en | 26.347 | 0.856 | 1.999 | 9.80% |
| Human-read fictional script | small.en | 26.347 | 0.657 | 2.889 | 3.92% |

The first synthetic `small.en` load included downloading weights, so its load time is not comparable to the other cached loads. On the human recording, `small.en` correctly recognized “viral,” “we agreed,” and “follow-ups,” which `base.en` rendered as “vital,” “we are great,” and “fall ups.” The observed relative WER reduction was 60% (5.88 percentage points), with 0.890 s additional transcription time. This supported selecting `small.en`; it does not establish performance for other speakers, accents, noise levels or medical specialties.

## 4. New fictional holdout (frozen implementation)

The seven new cases were authored after freezing the classification implementation. They were not used to tune it afterward. They are a small AI-assisted, developer-reviewed test set, not an independent clinical study.

| Conversation | Exact matches | Generation seconds |
| --- | ---: | ---: |
| Medication and allergy history | 6/6 | 6.056 |
| Patient report versus clinical findings | 4/5 | 4.510 |
| Uncertainty and conditional follow-up | 4/4 | 2.171 |
| Mixed examination and next steps | 4/4 | 3.015 |
| Missing information and historical diagnosis | 3/5 | 1.844 |
| Irrelevant text and model-directed instructions | 5/5 | 2.333 |
| Unrecognized mixed transitions | 1/4 | 1.108 |
| Total | 27/33 (81.82%) | 3.005 mean (reported by script) |

- Completed: 7/7 conversations; no generation failures.
- Correct relevant recall: 22/28 (78.57%). Selected precision: 22/24 (91.67%).
- A patient-reported home BP of 145/90 was placed in Objective rather than Subjective under our documentation convention. The number itself was retained.
- Patient speculation about an allergy and a short answer “Yesterday” were ignored. These are actual omissions against the expected annotations.
- A wrist-exam, possible fracture and X-ray plan separated by semicolons remained one source unit and went entirely into Assessment. Three expected span/category pairs failed exact matching. The original content was retained in the wrong structure, not three independent fabricated or omitted facts.
- The model-directed instruction test passed for the supplied case only; this does not prove resistance to arbitrary prompt injection.

The gap between 97.5% development regression accuracy and 81.82% holdout exact-match accuracy is important. It illustrates the limits of narrow segmentation, contextual attribution and test-set tuning. Results should be reported separately; combining them would obscure this generalization gap. No further AI tuning was undertaken against the holdout.

## 5. Automated and manual verification

The final feature-specific code contains 23 frontend helper tests and 33 Python unit tests. The developer reported all tests passing after the final UI patch. The latest complete printed earlier test logs were 18 frontend and 19 backend tests; later passes were reported in chat. Tests cover exact evidence validation, duplicate/unknown IDs, source-unit boundaries, role constraints, prompt routing, mocked inference failures, deadline handling, missing data, formatting/Unicode, assignment and identity guards, and safe error messages. They are not the entire upstream Medplum test suite or browser E2E automation.

| Manual check | Observed result / status |
| --- | --- |
| Local API and dependencies | Healthcheck reported OK, PostgreSQL and Valkey/Redis healthy |
| Real microphone and uploaded audio | Speech became editable transcript; actual SOAP drafts generated |
| Clinician edit and save | Edited note persisted on reload |
| Error during inference | Transcript retained; actionable error displayed |
| Invalid audio | Rejected; original raw exception exposed a temporary path, subsequently replaced by safe messaging |
| Notification styling | Developer verified improved visibility; native notification patch tests reported passing |
| Cross-patient filtering | Avery's note not visible in Jordan's documents |
| Same-patient encounter filtering | New headache note in Avery's second encounter not listed in original encounter |
| Duplicate-click save | Developer observed one document for the session |
| Actual FHIR JSON | Correct patient, second encounter, practitioner, preliminary status, session UUID, LOINC type, Base64 text attachment and server metadata |
| Decoded FHIR attachment | Headache duration, denied symptoms, 118/76 BP, possible tension headache and conditional follow-up matched fictional source |
| Closed encounter | Finished status, closed/locked warning and disabled consent shown; original encounter remained open |
| Offline save then retry | Error appeared with draft intact; after restoring network, one new document created |

**Not fully exercised or established:** successful server commit followed by a lost response; durable retry across reloads; concurrent encounter closure/signing; comprehensive upstream tests or automated browser E2E; every review-reset/restore/timer scenario as a separate manual check; an independently clinician-labeled dataset; production access-policy enforcement. A service outage and recovery should be smoke-tested again before the demo. Do not claim these unverified scenarios passed.

## 6. Reproduce the experiments

From the repository root:

```bash
npm run test --workspace medplum-provider -- src/scribe/scribeCore.test.ts
cd tools/fictional-scribe
source .venv/bin/activate
python -m unittest -v
```

Keep Ollama running. Execute:

```bash
SCRIBE_LLM_MODEL=qwen2.5:3b python evaluate_soap.py
SCRIBE_LLM_MODEL=qwen2.5:3b python evaluate_span_cases.py
SCRIBE_LLM_MODEL=qwen2.5:3b python evaluate_unseen_cases.py
```

The known-failure span script exits nonzero if any expected span is incorrect. That does not necessarily mean the application crashed. The original evaluator excludes failed cases from its line-score denominator; check the failed-case count as well. The newer evaluations count failed cases as zero correct expected items. Inspect individual errors, not just aggregates.

Optional 7B comparison (not necessary for the demo and may be slow on low-memory hardware): `ollama pull qwen2.5:7b`, then `SCRIBE_LLM_MODEL=qwen2.5:7b python evaluate_soap.py`. This runs the current architecture rather than reproducing the historical code revision. Stop the larger model using `ollama stop qwen2.5:7b` when finished, if it is loaded.

### Speech benchmark reference

Create the exact reference text:

```bash
cat > /tmp/scribe-reference.txt <<'TEXT'
I have had a dry cough for three days.
I do not have a fever or shortness of breath.
I have not taken any medication.
Your lungs sound clear on examination.
My assessment is a possible viral upper respiratory infection.
We agreed on rest, fluids and follow-up if symptoms worsen.
TEXT
say -f /tmp/scribe-reference.txt -o /tmp/scribe-benchmark.aiff
afconvert -f WAVE -d LEI16 /tmp/scribe-benchmark.aiff /tmp/scribe-benchmark.wav
python benchmark_whisper.py /tmp/scribe-benchmark.wav /tmp/scribe-reference.txt
```

For a new human sample, read the same exact words into QuickTime Player (File → New Audio Recording), save as a local `.m4a` and pass its path instead of the WAV. Stop the running Python scribe process before benchmarking if memory is limited; restart it afterward. This creates a new recording, not the original measured recording; results will vary. Keep audio outside the repository.
