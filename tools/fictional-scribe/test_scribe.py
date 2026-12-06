import unittest
from unittest.mock import patch
from scribe import split_transcript, validate_selection, generate, SECTIONS, classify_line, standalone_question, source_units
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


class SpanTests(unittest.TestCase):
    def test_mixed_line_keeps_exact_source_and_line_number(self):
        text = 'Doctor: Your throat is red on examination, this may be viral pharyngitis, and I recommend rest and hydration.'
        self.assertEqual(source_units(text), [
            {'id': 1, 'line': 1, 'text': 'Doctor: Your throat is red on examination,'},
            {'id': 2, 'line': 1, 'text': 'this may be viral pharyngitis,'},
            {'id': 3, 'line': 1, 'text': 'and I recommend rest and hydration.'},
        ])

    def test_uncertainty_stays_with_assessment(self):
        text = 'Doctor: This could be a migraine, but the diagnosis is not confirmed. Further evaluation is needed before making a diagnosis.'
        self.assertEqual([u['text'] for u in source_units(text)], [
            'Doctor: This could be a migraine, but the diagnosis is not confirmed.',
            'Further evaluation is needed before making a diagnosis.',
        ])

    def test_conservative_boundaries(self):
        for text in (
            'Doctor: If symptoms worsen, I recommend evaluation.',
            'Clinician: Your temperature is 98.6 degrees Fahrenheit and oxygen saturation is 98 percent.',
            'Patient: I have had a sore throat for three days and I deny difficulty breathing.',
            'Doctor: The patient said, I recommend rest and hydration.',
            'Doctor: The patient said "I feel better", and I recommend evaluation.',
        ):
            with self.subTest(text=text):
                self.assertEqual(source_units(text), [{'id': 1, 'line': 1, 'text': text}])

    def test_split_classification_inherits_role_without_altering_evidence(self):
        source = 'Doctor: Your throat is red on examination, this may be viral pharyngitis, and I recommend rest and hydration.'
        with patch('scribe.classify_line', side_effect=['objective', 'assessment', 'plan']) as call:
            result = generate(source)
        self.assertEqual(result['assessment'], [{'id': 2, 'text': 'this may be viral pharyngitis,'}])
        self.assertEqual(call.call_args_list[1].args[0], 'Doctor: this may be viral pharyngitis,')
        self.assertIsNone(call.call_args_list[1].kwargs['context'])
        self.assertTrue(call.call_args_list[1].kwargs['span'])
        self.assertTrue(all(c.kwargs['span'] for c in call.call_args_list))

    def test_unlabeled_patient_history_constrains_model_and_receives_context(self):
        for text in ('I measured my temperature at home and it was 101 degrees Fahrenheit.', 'I do not have a fever or shortness of breath.'):
            with self.subTest(text=text), patch('urllib.request.urlopen', return_value=GroundingTests.model_response('objective')) as call:
                self.assertEqual(classify_line(text, 60, {'previous': 'How are you?', 'following': 'Your temperature is 98.6.'}), 'ignore')
                payload = json.loads(call.call_args.args[0].data)
                self.assertEqual(payload['format']['properties']['section']['enum'], ['subjective', 'ignore'])
                self.assertEqual(json.loads(payload['messages'][-1]['content'])['target'], text)

    def test_ordinary_labeled_statements_use_original_prompt(self):
        from scribe import BASELINE_PROMPT
        source = "Patient: I haven't taken any medication.\nPatient: I have no known medication allergies."
        responses = [GroundingTests.model_response('subjective') for _ in range(2)]
        with patch('urllib.request.urlopen', side_effect=responses) as call:
            result = generate(source)
        self.assertEqual([x['text'] for x in result['subjective']], source.splitlines())
        for request, line in zip(call.call_args_list, source.splitlines()):
            payload = json.loads(request.args[0].data)
            self.assertEqual(payload['messages'][0]['content'], BASELINE_PROMPT)
            self.assertEqual(payload['messages'][1]['content'], line)

    def test_split_prompt_is_isolated_and_doctor_label_normalized(self):
        from scribe import SPAN_PROMPT
        source = 'Doctor: Your ankle is swollen on examination, this may be a sprain, and I recommend follow-up.'
        responses = [GroundingTests.model_response(s) for s in ('objective', 'assessment', 'plan')]
        with patch('urllib.request.urlopen', side_effect=responses) as call:
            result = generate(source)
        self.assertEqual(result['objective'], [{'id': 1, 'text': 'Doctor: Your ankle is swollen on examination,'}])
        expected = ['Clinician: Your ankle is swollen on examination,', 'Clinician: this may be a sprain,', 'Clinician: and I recommend follow-up.']
        for request, target in zip(call.call_args_list, expected):
            payload = json.loads(request.args[0].data)
            self.assertEqual(payload['messages'][0]['content'], SPAN_PROMPT)
            self.assertEqual(payload['messages'][1]['content'], target)

    def test_unlabeled_complete_statement_retains_context(self):
        from scribe import CLASSIFY_PROMPT
        source = 'Have you taken any medication?\nNo, I have not.'
        with patch('urllib.request.urlopen', return_value=GroundingTests.model_response('subjective')) as call:
            generate(source)
        payload = json.loads(call.call_args.args[0].data)
        self.assertEqual(payload['messages'][0]['content'], CLASSIFY_PROMPT)
        context = json.loads(payload['messages'][1]['content'])
        self.assertEqual(context['previous'], 'Have you taken any medication?')
        self.assertEqual(context['target'], 'No, I have not.')

    def test_original_evaluation_has_unchanged_evidence_units(self):
        from evaluate_soap import CASES
        for _, cases in CASES:
            lines = [text for text, _ in cases]
            self.assertEqual([u['text'] for u in source_units('\n'.join(lines))], lines)


class PublicErrorTests(unittest.TestCase):
    def test_invalid_audio_does_not_expose_temporary_path(self):
        from scribe import public_error
        status, message = public_error('/transcribe', ValueError('Invalid data: /private/tmp/visit.wav'))
        self.assertEqual(status, 422)
        self.assertIn('Could not decode', message)
        self.assertNotIn('/private/tmp', message)

    def test_controlled_validation_message_preserved(self):
        from scribe import public_error, ScribeInputError
        self.assertEqual(public_error('/transcribe', ScribeInputError('No speech detected.')),
                         (422, 'No speech detected.'))

    def test_model_failure_is_actionable_without_raw_error(self):
        from scribe import public_error
        status, message = public_error('/soap', RuntimeError('private model error'))
        self.assertEqual(status, 503)
        self.assertIn('Ollama', message)
        self.assertNotIn('private model error', message)

    def test_unexpected_transcription_failure_has_safe_message(self):
        from scribe import public_error
        status, message = public_error('/transcribe', TypeError('private dependency error'))
        self.assertEqual(status, 503)
        self.assertIn('Whisper', message)
        self.assertNotIn('private dependency error', message)

    def test_malformed_json_has_safe_message(self):
        from scribe import public_error
        status, message = public_error('/soap', json.JSONDecodeError('private input', 'invalid', 0))
        self.assertEqual(status, 422)
        self.assertNotIn('private input', message)


if __name__ == '__main__':
    unittest.main()
