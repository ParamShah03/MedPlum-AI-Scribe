import unittest
from unittest.mock import patch
from scribe import split_transcript, validate_selection, generate, SECTIONS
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
        responses = [self.model_response('ignore'), self.model_response('subjective')]
        with patch('urllib.request.urlopen', side_effect=responses):
            result = generate('Clinician: How are you?\nPatient: No fever.')
        self.assertEqual(result['subjective'], [{'id': 2, 'text': 'Patient: No fever.'}])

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

    def test_model_unavailable(self):
        with patch('urllib.request.urlopen', side_effect=OSError('connection refused')):
            with self.assertRaises(RuntimeError):
                generate('Patient: I have a cough.')


if __name__ == '__main__':
    unittest.main()
