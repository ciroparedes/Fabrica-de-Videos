"""Alignment windows must preserve every timestamp, including the last partial second."""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "apps/studio/lib"))
import phonetic_worker as worker


class Emissions(unittest.TestCase):
    def test_lip_probes_ignore_silence_and_uncertain_words(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest("Requires the local phonetic runtime")
        audio = np.zeros(48000, dtype="float32")
        audio[:8000], audio[16000:24000], audio[32000:40000] = 0.15, 0.2, 0.22
        words = [dict(start=i, end=i + 1, score=confidence) for i, confidence in enumerate([0.89, 0.3, 1])]
        samples = worker._speech_frames(audio, words)
        self.assertEqual([s["atMs"] for s in samples], [50, 150, 250, 350, 450, 2050, 2150, 2250, 2350, 2450])
        self.assertEqual({s["wordIndex"] for s in samples}, {0, 2})
        self.assertEqual(worker._speech_frames(np.zeros_like(audio), words), [])

    def test_global_grid_is_contiguous_across_overlapping_windows(self):
        for count in (400, 720, 112000, 192000, 192401, 16000 * 20, 467328, 16000 * 180):
            with self.subTest(count=count):
                windows = list(worker._emission_windows(count, [10, 3, 3, 3, 3, 2, 2], [5, 2, 2, 2, 2, 2, 2]))
                frames = []
                for i, (start, end, lo, hi) in enumerate(windows):
                    self.assertLessEqual(end, count)
                    self.assertLessEqual(end - start, 16000 * 12 + 400)
                    self.assertLessEqual(hi, 1 + (end - start - 400) // 320)
                    if i:
                        self.assertLess(start, windows[i - 1][1])
                    frames.extend(start + n * 320 for n in range(lo, hi))
                self.assertEqual(frames, list(range(0, count - 399, 320)))

    def test_insufficient_samples_cannot_be_verified(self):
        with self.assertRaisesRegex(ValueError, "demasiado corto"):
            list(worker._emission_windows(9, [10], [5]))
