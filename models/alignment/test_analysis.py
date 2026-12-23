import importlib.util
from pathlib import Path
import unittest
import math

spec = importlib.util.spec_from_file_location('stage3_alignment', Path(__file__).with_name('analyze.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class EvidenceTests(unittest.TestCase):
    def test_punctuation_and_accents_are_orthographic(self):
        module.verify_transcript('¿Qué pasó con PHP?', 'Que paso con php.')

    def test_negation_names_and_numbers_cannot_be_silently_rewritten(self):
        for before, after in [('No está disponible.', 'Está disponible.'), ('Claude mejora.', 'Clod mejora.'), ('Cuatro pasos.', 'Cinco pasos.'), ('Un año.', 'Un ano.')]:
            with self.subTest(before=before), self.assertRaises(module.AnalysisFailure) as caught:
                module.verify_transcript(before, after)
            self.assertEqual(caught.exception.code, 'TRANSCRIPT_MISMATCH')

    def test_word_timing_is_measured_and_offset_maps_to_source_clock(self):
        words, evidence = module.validate_alignment('Una prueba.', [{'word': 'Una', 'start': .1, 'end': .4, 'score': .95}, {'word': 'prueba.', 'start': .5, 'end': .9, 'score': .3}], 250, 2000)
        self.assertEqual(words[0], {'id': 'w000001', 'text': 'Una', 'startMs': 350, 'endMs': 650})
        self.assertTrue(words[1]['uncertain'])
        self.assertNotIn('confidence', words[0])
        self.assertEqual(evidence[1]['ctcScore'], .3)

    def test_missing_word_timing_is_not_interpolated(self):
        for words in [[{'word': 'Prueba', 'end': 1, 'score': .7}], [{'word': 'Prueba', 'start': .2, 'end': .6}], []]:
            with self.assertRaises(module.AnalysisFailure): module.validate_alignment('Prueba', words, 0, 2000)

    def test_out_of_bounds_and_zero_length_are_rejected(self):
        for start, end in [(-.1, .1), (.5, .5), (.8, 1.2)]:
            with self.assertRaises(module.AnalysisFailure):
                module.validate_alignment('Prueba', [{'word': 'Prueba', 'start': start, 'end': end, 'score': .9}], 0, 1000)

    def test_review_requires_exact_source_and_both_text_hashes(self):
        review = {'sourceSha256': 'a' * 64, 'expectedSha256': module.text_hash('PHP'), 'observedSha256': module.text_hash('pe hache pe'), 'verdict': 'expected_matches_source', 'reviewer': 'independent-agent', 'evidence': [{'startMs': 100, 'endMs': 800, 'note': 'La escucha del intervalo confirma las letras PHP.'}]}
        self.assertTrue(module.validate_transcript_review(review, 'PHP', 'pe hache pe', 'a' * 64, 1000))
        with self.assertRaises(module.AnalysisFailure) as caught: module.validate_transcript_review(review, 'PHP', 'pe hache pe', 'b' * 64, 1000)
        self.assertEqual(caught.exception.code, 'TRANSCRIPT_REVIEW_STALE')

    def test_review_without_evidence_cannot_override_asr(self):
        review = {'sourceSha256': 'a', 'expectedSha256': module.text_hash('X'), 'observedSha256': module.text_hash('Y'), 'verdict': 'expected_matches_source', 'reviewer': 'agent', 'evidence': []}
        with self.assertRaises(module.AnalysisFailure): module.validate_transcript_review(review, 'X', 'Y', 'a', 1000)

    def test_trailing_blank_frames_do_not_extend_last_word_to_scene_end(self):
        signal = [0.] * 3200 + [.3 * math.sin(i * .1) for i in range(68800)] + [0.] * 24000
        bounds = module.activity_bounds(signal, 0, 6)
        self.assertAlmostEqual(bounds['activityEnd'], 4.5)
        self.assertAlmostEqual(bounds['end'], 4.565)
        aligned = module.refine_exterior_boundary([{'word': 'errores.', 'start': 4.1, 'end': 6, 'score': .9}], bounds)
        self.assertEqual(aligned[0]['end'], 4.5)
        words, _ = module.validate_alignment('errores.', aligned, 0, 6000)
        self.assertEqual(words[0]['endMs'], 4500)

    def test_activity_trimming_keeps_internal_pause_and_protects_soft_voice(self):
        signal = [0.] * 3200 + [.0004] * 16000 + [0.] * 8000 + [.0004] * 16000 + [0.] * 20800
        bounds = module.activity_bounds(signal, 0, 4)
        self.assertAlmostEqual(bounds['start'], .135)
        self.assertAlmostEqual(bounds['activityEnd'], 2.7)
        self.assertAlmostEqual(bounds['end'], 2.765)
        self.assertEqual(len(signal), 64000)

    def test_homorganic_vowel_synalepha_recovers_rounded_zero_score_and_flags_uncertain(self):
        aligned = module.refine_exterior_boundary(
            [{'word': 'a', 'start': 2.022, 'end': 2.042, 'score': 0.0},
             {'word': 'auditar', 'start': 2.223, 'end': 2.803, 'score': 0.996}],
            {'activityEnd': 3.5}
        )
        words, _ = module.validate_alignment('a auditar', aligned, 0, 4000)
        self.assertEqual(words[0]['text'], 'a')
        self.assertTrue(words[0]['uncertain'])
        self.assertLess(words[0]['endMs'], words[1]['endMs'])

    def test_numeric_expansion_aligns_phonetic_subwords_and_collapses_to_original_copy_tokens(self):
        copy_text = 'En 2025 creció 15%'
        expanded_text, spans = module.expand_tokens_for_alignment(copy_text)
        self.assertEqual(expanded_text, 'En dos mil veinticinco creció quince por ciento')
        self.assertEqual(len(spans), 4)

        fake_subwords = [
            {'word': 'En', 'start': 0.10, 'end': 0.25, 'score': 0.92},
            {'word': 'dos', 'start': 0.30, 'end': 0.50, 'score': 0.90},
            {'word': 'mil', 'start': 0.52, 'end': 0.72, 'score': 0.88},
            {'word': 'veinticinco', 'start': 0.75, 'end': 1.35, 'score': 0.95},
            {'word': 'creció', 'start': 1.40, 'end': 1.85, 'score': 0.91},
            {'word': 'quince', 'start': 1.90, 'end': 2.25, 'score': 0.89},
            {'word': 'por', 'start': 2.28, 'end': 2.45, 'score': 0.87},
            {'word': 'ciento', 'start': 2.48, 'end': 2.90, 'score': 0.93},
        ]
        collapsed = module.align_with_numeric_expansion(
            copy_text,
            lambda exp: {'word_segments': fake_subwords if exp == expanded_text else []}
        )
        words, _ = module.validate_alignment(copy_text, collapsed, 0, 3500)
        self.assertEqual([w['text'] for w in words], ['En', '2025', 'creció', '15%'])
        self.assertEqual(words[1]['startMs'], 300)
        self.assertEqual(words[1]['endMs'], 1350)
        self.assertEqual(words[3]['startMs'], 1900)
        self.assertEqual(words[3]['endMs'], 2900)

        # Standalone '%' token and trailing punctuation on tokens are preserved 1-to-1
        pct_text = 'Subió 15 %,'
        exp_pct, pct_spans = module.expand_tokens_for_alignment(pct_text)
        self.assertEqual(exp_pct, 'Subió quince por ciento')
        collapsed_pct = module.collapse_expanded_alignment([
            {'word': 'Subió', 'start': 0.1, 'end': 0.3, 'score': 0.9},
            {'word': 'quince', 'start': 0.35, 'end': 0.6, 'score': 0.9},
            {'word': 'por', 'start': 0.65, 'end': 0.8, 'score': 0.9},
            {'word': 'ciento', 'start': 0.82, 'end': 1.1, 'score': 0.9},
        ], pct_spans)
        self.assertEqual([w['word'] for w in collapsed_pct], ['Subió', '15', '%,'])

    def test_verify_transcript_accepts_spoken_numbers_and_flags_repeated_spans_on_mismatch(self):
        module.verify_transcript(
            'En 2025 creció 15% hasta $1.500.',
            'En dos mil veinticinco creció quince por ciento hasta mil quinientos dólares.'
        )
        with self.assertRaises(module.AnalysisFailure) as wrong_num:
            module.verify_transcript('En 2025 creció 15%.', 'En dos mil veintiséis creció quince por ciento.')
        self.assertEqual(wrong_num.exception.code, 'TRANSCRIPT_MISMATCH')

        expected = 'Este sistema analiza cada palabra del guion con precisión acústica.'
        observed = (
            'Este sistema analiza cada palabra del guion con precisión acústica '
            'y este sistema analiza cada palabra del guion con precisión acústica.'
        )
        with self.assertRaises(module.AnalysisFailure) as repeated:
            module.verify_transcript(expected, observed)
        self.assertEqual(repeated.exception.code, 'TRANSCRIPT_MISMATCH')
        self.assertEqual(len(repeated.exception.details.get('repeatedSpans', [])), 1)
        self.assertIn('analiza cada palabra del guion', repeated.exception.details['repeatedSpans'][0]['text'])

    def test_loanword_article_assimilation_accepts_una_skill_while_blocking_spanish_nouns(self):
        res = module.verify_transcript(
            '¿Qué es una skill y cómo creas una skill?',
            'Que es un skill y como creas un skill.'
        )
        self.assertTrue(res['loanwordAssimilation'])
        with self.assertRaises(module.AnalysisFailure):
            module.verify_transcript('Creas una guía sencilla.', 'Creas un guía sencilla.')

    def test_trusted_expected_text_skips_whisper_transcribe_while_external_runs_asr(self):
        asr_calls = 0

        def fake_asr():
            nonlocal asr_calls
            asr_calls += 1
            return 'Texto observado distinto.', [{'startMs': 0, 'endMs': 1000, 'text': 'Texto observado distinto.'}]

        trusted = module.resolve_transcript_observation(
            {'trustedExpectedText': True},
            '¿Qué es una skill real?',
            fake_asr,
            4000,
        )
        self.assertEqual(asr_calls, 0)
        self.assertTrue(trusted['asrSkipped'])
        self.assertEqual(trusted['observed'], '¿Qué es una skill real?')

        with self.assertRaises(module.AnalysisFailure) as mismatch:
            module.resolve_transcript_observation(
                {'trustedExpectedText': False, 'sourceSha256': 'a' * 64},
                '¿Qué es una skill real?',
                fake_asr,
                4000,
            )
        self.assertEqual(asr_calls, 1)
        self.assertEqual(mismatch.exception.code, 'TRANSCRIPT_MISMATCH')

    def test_validate_prealigned_words_reuses_verified_stage1_clock_and_rejects_invalid_bounds(self):
        expected = 'Hola mundo modular.'
        coarse = [{'id': 's1', 'text': 'Hola'}, {'id': 's2', 'text': 'mundo modular.'}]
        reused = module.validate_prealigned_words(
            expected,
            [
                {'text': 'Hola', 'startMs': 80, 'endMs': 420},
                {'text': 'mundo', 'startMs': 500, 'endMs': 980},
                {'text': 'modular.', 'startMs': 1010, 'endMs': 1750},
            ],
            coarse,
            2000,
        )
        self.assertIsNotNone(reused)
        words, segments, evidence = reused
        self.assertEqual([w['text'] for w in words], ['Hola', 'mundo', 'modular.'])
        self.assertEqual(segments, [
            {'id': 's1', 'firstWordId': 'w000001', 'lastWordId': 'w000001'},
            {'id': 's2', 'firstWordId': 'w000002', 'lastWordId': 'w000003'},
        ])
        self.assertEqual(evidence[0]['method'], 'trusted_stage1_prealigned_words')

        # Out-of-bounds or mismatched token falls back cleanly (returns None so forced alignment runs)
        self.assertIsNone(
            module.validate_prealigned_words(
                expected,
                [
                    {'text': 'Hola', 'startMs': 80, 'endMs': 420},
                    {'text': 'otro', 'startMs': 500, 'endMs': 980},
                    {'text': 'modular.', 'startMs': 1010, 'endMs': 1750},
                ],
                coarse,
                2000,
            )
        )
        self.assertIsNone(
            module.validate_prealigned_words(
                expected,
                [
                    {'text': 'Hola', 'startMs': 80, 'endMs': 420},
                    {'text': 'mundo', 'startMs': 500, 'endMs': 980},
                    {'text': 'modular.', 'startMs': 1010, 'endMs': 2500},
                ],
                coarse,
                2000,
            )
        )

        # Fractional 24fps duration_ms (490 frames -> 20416.666666666668ms) clamps final endMs <= duration_ms
        frac_duration_ms = (490 * 1000) / 24
        reused_frac = module.validate_prealigned_words(
            expected,
            [
                {'text': 'Hola', 'startMs': 80, 'endMs': 420},
                {'text': 'mundo', 'startMs': 500, 'endMs': 980},
                {'text': 'modular.', 'startMs': 19800, 'endMs': 20417},
            ],
            coarse,
            frac_duration_ms,
        )
        self.assertIsNotNone(reused_frac)
        self.assertLessEqual(reused_frac[0][-1]['endMs'], frac_duration_ms)
        self.assertEqual(reused_frac[0][-1]['endMs'], 20416)


if __name__ == '__main__': unittest.main()
