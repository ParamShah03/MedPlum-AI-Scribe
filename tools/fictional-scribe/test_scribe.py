import unittest
from unittest.mock import patch
from scribe import split_transcript, validate_selection, generate, SECTIONS, classify_line, standalone_question
import json
import io


class GroundingTests(unittest.TestCase):
    def setUp(self):
        self.lines = split_transcript('Patient: No fever. Cough for 2.5 days.\nClinician: Possible viral illness.\nClinician: Follow up next week.')
        self.valid = dict(subjective=[1], objective=[], assessment=[2], plan=[3])

    def test_verbatim_negation_decimal_and_uncertainty(self):
        result = validate_selection(self.valid, self.lines)
        self.assertEqual(result['subjective'][0]['text'], self.lines[0]['text'])
        self.assertIn('No fever', result['subjective'][0]['text'])
        self.assertIn('2.5', result['subjective'][0]['text'])
        self.assertIn('Possible', result['assessment'][0]['text'])
        self.assertEqual(result['objective'], [])

    def test_reject_hallucinated_id(self):
        with self.assertRaises(ValueError):
            validate_selection({**self.valid, 'objective': [99]}, self.lines)

    def test_reject_model_generated_text(self):
        with self.assertRaises(ValueError):
            validate_selection({**self.valid, 'plan': ['Start medication']}, self.lines)

    def test_reject_duplicate(self):
        with self.assertRaises(ValueError):
            validate_selection({**self.valid, 'objective': [1]}, self.lines)

    def test_reject_wrong_schema(self):
        for invalid in [None, [], {'subjective': [1]}, {**self.valid, 'extra': []}, {**self.valid, 'objective': [True]}]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                validate_selection(invalid, self.lines)

    def test_reject_empty_and_long_transcript(self):
        for invalid in ['', '  ', None, 'a' * 24001]:
            with self.subTest(), self.assertRaises(ValueError):
                split_transcript(invalid)

    @staticmethod
    def model_response(section):
        return io.BytesIO(json.dumps({'message': {'content': json.dumps({'section': section})}}).encode())

    def test_mocked_model_round_trip(self):
        responses = [self.model_response(s) for s in ('subjective', 'assessment', 'plan')]
        with patch('urllib.request.urlopen', side_effect=responses) as call:
            result = generate('\n'.join(l['text'] for l in self.lines))
        self.assertEqual(call.call_count, 3)
        self.assertEqual(set(result), set(SECTIONS))
        self.assertEqual(result['plan'][0]['text'], self.lines[2]['text'])
        self.assertEqual(result['objective'], [])

    def test_ignore_preserves_original_line_ids(self):
        responses = [self.model_response('subjective')]
        with patch('urllib.request.urlopen', side_effect=responses) as call:
            result = generate('Clinician: How are you?\nPatient: No fever.')
        self.assertEqual(result['subjective'], [{'id': 2, 'text': 'Patient: No fever.'}])
        self.assertEqual(call.call_count, 1)

    def test_all_ignored_is_explicit_failure(self):
        with patch('urllib.request.urlopen', return_value=self.model_response('ignore')):
            with self.assertRaisesRegex(ValueError, 'No clinical evidence selected'):
                generate('Clinician: Hello.')

    def test_reject_invalid_category(self):
        with patch('urllib.request.urlopen', return_value=self.model_response('invented')):
            with self.assertRaises(ValueError):
                generate('Patient: No fever.')

    def test_no_partial_draft_after_model_failure(self):
        responses = [self.model_response('subjective'), OSError('connection refused')]
        with patch('urllib.request.urlopen', side_effect=responses):
            with self.assertRaises(RuntimeError):
                generate('Patient: No fever.\nClinician: Lungs clear.')

    def test_total_deadline(self):
        with patch('scribe.time.monotonic', side_effect=[0, 181]):
            with self.assertRaisesRegex(ValueError, 'took too long'):
                generate('Patient: No fever.')

    def test_standalone_questions_skip_model(self):
        with patch('urllib.request.urlopen') as call:
            for line in ('Clinician: What brings you in today?',
                         'Have you taken any medication?', 'Patient: Can I go home?'):
                self.assertEqual(classify_line(line, 60), 'ignore')
            call.assert_not_called()

    def test_mixed_statement_not_automatically_discarded(self):
        for line in ('Patient: I have a headache. Could it be serious?',
                     'Have you checked my temperature? I had a fever yesterday.',
                     'Patient: My pain is worse?'):
            self.assertFalse(standalone_question(line))

    def test_patient_schema_constrains_roles(self):
        with patch('urllib.request.urlopen', return_value=self.model_response('subjective')) as call:
            self.assertEqual(classify_line('Patient: I have a headache.', 60), 'subjective')
        payload = json.loads(call.call_args.args[0].data)
        self.assertEqual(payload['format']['properties']['section']['enum'], ['subjective', 'ignore'])

    def test_conflicting_patient_category_is_unselected(self):
        for category in ('assessment', 'objective', 'plan'):
            with self.subTest(category=category):
                with patch('urllib.request.urlopen', return_value=self.model_response(category)):
                    self.assertEqual(classify_line('Patient: I think I have an infection.', 60), 'ignore')

    def test_patient_can_still_be_ignored(self):
        with patch('urllib.request.urlopen', return_value=self.model_response('ignore')):
            self.assertEqual(classify_line('Patient: Hello.', 60), 'ignore')

    def test_clinician_categories_remain_available(self):
        with patch('urllib.request.urlopen', return_value=self.model_response('objective')) as call:
            self.assertEqual(classify_line('Clinician: Lungs clear.', 60), 'objective')
        payload = json.loads(call.call_args.args[0].data)
        self.assertEqual(payload['format']['properties']['section']['enum'], [*SECTIONS, 'ignore'])

    def test_model_unavailable(self):
        with patch('urllib.request.urlopen', side_effect=OSError('connection refused')):
            with self.assertRaises(RuntimeError):
                generate('Patient: I have a cough.')


if __name__ == '__main__':
    unittest.main()
