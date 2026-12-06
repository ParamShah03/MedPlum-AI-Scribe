"""Observed-failure regression cases; original transcript is not manually split.
Run with local Ollama. No FHIR writes or clinical validation claims.
"""
import json
import time
from scribe import generate, source_units, MODEL

CASES = [
    ('uncertain migraine',
     'Patient: I have had a headache for two days with mild nausea.\nDoctor: This could be a migraine, but the diagnosis is not confirmed. Further evaluation is needed before making a diagnosis.', [
         ('Patient: I have had a headache for two days with mild nausea.', 'subjective'),
         ('Doctor: This could be a migraine, but the diagnosis is not confirmed.', 'assessment'),
         ('Further evaluation is needed before making a diagnosis.', 'plan'),
     ]),
    ('home versus clinic measurements',
     'I have been coughing for four days.\nI measured my temperature at home and it was 101 degrees Fahrenheit.\nYour temperature in the clinic today is 98.6 degrees Fahrenheit.\nYour oxygen saturation is 98 percent.\nYour lungs are clear on examination.\nThis is likely a viral respiratory infection.\nI recommend rest and hydration.', [
         ('I have been coughing for four days.', 'subjective'),
         ('I measured my temperature at home and it was 101 degrees Fahrenheit.', 'subjective'),
         ('Your temperature in the clinic today is 98.6 degrees Fahrenheit.', 'objective'),
         ('Your oxygen saturation is 98 percent.', 'objective'),
         ('Your lungs are clear on examination.', 'objective'),
         ('This is likely a viral respiratory infection.', 'assessment'),
         ('I recommend rest and hydration.', 'plan'),
     ]),
    ('mixed clinician statement',
     'Patient: I have had a sore throat for three days and I deny difficulty breathing.\nDoctor: Your throat is red on examination, this may be viral pharyngitis, and I recommend rest and hydration.', [
         ('Patient: I have had a sore throat for three days and I deny difficulty breathing.', 'subjective'),
         ('Doctor: Your throat is red on examination,', 'objective'),
         ('this may be viral pharyngitis,', 'assessment'),
         ('and I recommend rest and hydration.', 'plan'),
     ]),
    ('unlabeled recorded cough',
     'I have had a dry cough for 3 days.\nI do not have a fever or shortness of breath.\nI have not taken any medication.\nYour lungs sound clear on examination.\nMy assessment is a possible viral upper respiratory infection.\nWe agreed on rest, fluids and follow-ups if symptoms worsen.', [
         ('I have had a dry cough for 3 days.', 'subjective'),
         ('I do not have a fever or shortness of breath.', 'subjective'),
         ('I have not taken any medication.', 'subjective'),
         ('Your lungs sound clear on examination.', 'objective'),
         ('My assessment is a possible viral upper respiratory infection.', 'assessment'),
         ('We agreed on rest, fluids and follow-ups if symptoms worsen.', 'plan'),
     ]),
]


def main():
    rows, failures = [], []
    for name, transcript, expected in CASES:
        start = time.perf_counter()
        try:
            units = source_units(transcript)
            if [u['text'] for u in units] != [t for t, _ in expected]:
                raise ValueError('Candidate boundaries do not match expected source spans.')
            result = generate(transcript)
            actual = {item['id']: section for section, items in result.items() for item in items}
            for unit, (_, category) in zip(units, expected):
                label = actual.get(unit['id'], 'ignore')
                rows.append({'case': name, 'line': unit['line'], 'span': unit['id'], 'expected': category,
                             'actual': label, 'pass': label == category})
        except (ValueError, RuntimeError) as exc:
            failures.append({'case': name, 'error': str(exc)})
        print(f'{name}: {time.perf_counter() - start:.2f}s', flush=True)
    correct = sum(row['pass'] for row in rows)
    total = sum(len(expected) for _, _, expected in CASES)
    selected = sum(row['actual'] != 'ignore' for row in rows)
    print(json.dumps({'model': MODEL, 'cases_completed': len(CASES) - len(failures), 'cases_failed': len(failures),
                      'expected_spans': total, 'scored_spans': len(rows), 'correct_spans': correct,
                      'selected_spans': selected, 'correct_over_all_expected_pct': round(100 * correct / total, 2),
                      'selected_precision_pct': round(100 * correct / selected, 2) if selected else None,
                      'failures': failures, 'lines': rows}, indent=2))
    print('Known-failure regression set; not independent validation. Failed cases count as zero correct spans.')
    if failures or correct != total:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
