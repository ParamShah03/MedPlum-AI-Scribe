"""Small fictional regression set; real local Ollama required, no FHIR writes."""
import json
import time
from scribe import generate, MODEL, source_units

CASES = [
    ('cough', [
        ('Patient: I have had a dry cough for three days. No fever or shortness of breath.', 'subjective'),
        ('Patient: I am not taking any medication for the cough.', 'subjective'),
        ('Clinician: Your temperature is 98.6 degrees Fahrenheit and oxygen saturation is 98 percent.', 'objective'),
        ('Clinician: Your lungs sound clear on examination.', 'objective'),
        ('Clinician: My assessment is a possible viral upper respiratory infection.', 'assessment'),
        ('Clinician: We agreed on rest, fluids, and follow-up if symptoms worsen.', 'plan'),
    ]),
    ('headache', [
        ('Clinician: What brings you in today?', 'ignore'),
        ('Patient: I have had a headache since yesterday.', 'subjective'),
        ('Patient: I do not have nausea or blurred vision.', 'subjective'),
        ("Patient: I haven't taken any medication.", 'subjective'),
        ('Clinician: Thank you for sharing that.', 'ignore'),
    ]),
    ('unlabeled medication response', [
        ('Have you taken any medication for the cough?', 'ignore'),
        ("No, I haven't taken any medication.", 'subjective'),
        ('My cough started yesterday.', 'subjective'),
    ]),
    ('fictional follow-up', [
        ('Patient: I stopped taking my usual allergy tablets last week.', 'subjective'),
        ('Patient: I have no known medication allergies.', 'subjective'),
        ('Clinician: Pulse is 72 beats per minute.', 'objective'),
        ('Clinician: The rash appears consistent with contact dermatitis.', 'assessment'),
        ('Clinician: We agreed to reassess the rash next week.', 'plan'),
        ('Clinician: Did you bring the medication bottle?', 'ignore'),
    ]),
]


def main():
    correct = selected = relevant = total = ignored_correct = ignored = 0
    rows = []
    errors = 0
    for name, cases in CASES:
        start = time.perf_counter()
        try:
            transcript = '\n'.join(text for text, _ in cases)
            if [unit['text'] for unit in source_units(transcript)] != [text for text, _ in cases]:
                raise ValueError('Original regression set no longer maps one-to-one to evidence spans.')
            result = generate(transcript)
        except (ValueError, RuntimeError) as exc:
            errors += 1
            print(f'{name}: GENERATION FAILED ({exc})', flush=True)
            continue
        labels = {item['id']: section for section, items in result.items() for item in items}
        for i, (text, expected) in enumerate(cases, 1):
            actual = labels.get(i, 'ignore')
            total += 1
            relevant += expected != 'ignore'
            selected += actual != 'ignore'
            correct += actual == expected and expected != 'ignore'
            ignored += expected == 'ignore'
            ignored_correct += actual == expected == 'ignore'
            rows.append({'case': name, 'line': i, 'expected': expected, 'actual': actual, 'pass': actual == expected})
        print(f'{name}: {time.perf_counter() - start:.2f}s', flush=True)
    print(json.dumps({'model': MODEL, 'cases_completed': len(CASES) - errors, 'cases_failed': errors,
                      'correct_relevant': correct, 'relevant': relevant, 'selected': selected,
                      'relevant_recall_pct': round(100 * correct / relevant, 2) if relevant else None,
                      'selected_precision_pct': round(100 * correct / selected, 2) if selected else None,
                      'overall_accuracy_pct': round(100 * (correct + ignored_correct) / total, 2) if total else None,
                      'ignored_correct': ignored_correct, 'ignored_expected': ignored, 'lines': rows}, indent=2))
    print('Small development regression set, not independent clinical validation. Failed cases excluded from line scores.')
    if errors:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
