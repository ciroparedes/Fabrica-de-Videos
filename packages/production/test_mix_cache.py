"""The audio cache is per episode and never substitutes for encoded proof checks."""

import copy
import tempfile
from pathlib import Path
from unittest import TestCase, mock

import media


class MixCache(TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.ep = Path(folder.name).resolve()
        self.cache = self.ep / "work/mix-cache"
        self.voice = self.ep / "voice.wav"
        self.effect = self.ep / "effect.wav"
        for path, hz in [(self.voice, 440), (self.effect, 1800)]:
            media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"sine=f={hz}:d=1:r=48000", path)
        self.clock = dict(
            source=dict(durationMs=1000, sha256=media.digest(self.voice)),
            words=[dict(id="w1", text="llega", startMs=100, endMs=800)],
        )
        self.cue = dict(
            id="tap", file=str(self.effect), sha256=media.digest(self.effect),
            role="sfx", startMs=300, sourceEndMs=220, attenuationDb=-6,
        )
        self.spec = dict(video="clip1.mp4")
        original = media.run
        self.calls = 0

        def observe(*args):
            if media.SCRIPTS / "mix.py" in args:
                self.calls += 1
            return original(*args)

        patch = mock.patch.object(media, "run", side_effect=observe)
        patch.start()
        self.addCleanup(patch.stop)

    def mix(self):
        with tempfile.TemporaryDirectory(dir=self.ep) as tmp:
            report = media.mix_audio(self.ep, Path(tmp), self.voice, self.clock, [self.cue], self.spec)
            return report, media.digest(Path(tmp) / "mix.wav")

    def test_visual_change_and_preview_risk_cropping_reuse_the_complete_audio(self):
        report, wav = self.mix()
        original = copy.deepcopy(report)
        report["intelligibility"]["risks"] = ["preview only"]
        self.spec["video"] = "clip2.mp4"
        self.assertEqual(self.mix(), (original, wav))
        self.assertEqual(self.calls, 1)
        self.cue["startMs"] = 400
        self.mix()
        self.clock["words"][0]["startMs"] = 150
        self.mix()
        self.spec["ducking"] = dict(reductionDb=4)
        self.mix()
        self.cue["sha256"] = media.digest(self.voice)
        self.cue["file"] = str(self.voice)
        self.mix()
        self.assertEqual(self.calls, 5)

    def test_wav_or_report_corruption_regenerates_and_external_paths_are_not_used(self):
        first = self.mix()
        cached = self.cache / "mix.wav"
        cached.write_bytes(b"broken")
        self.assertEqual(self.mix(), first)
        meta = self.cache / "mix.json"
        data = media.read(meta)
        data["report"]["voiceGain"] = 2
        media.save(meta, data)
        self.assertEqual(self.mix(), first)
        cached.unlink()
        cached.symlink_to(self.voice)
        self.assertEqual(self.mix(), first)
        self.assertFalse(cached.is_symlink())
        self.assertEqual(media.digest(self.voice), self.clock["source"]["sha256"])
        self.assertEqual(self.calls, 4)
        self.cache.rename(self.ep / "old")
        self.cache.symlink_to(self.ep / "old")
        with self.assertRaisesRegex(ValueError, "enlazada"):
            self.mix()

    def test_ranges_share_a_mix_but_keep_separate_encoded_proofs(self):
        for name in ("assets", "source", "data"):
            (self.ep / name).mkdir()
        self.voice.rename(self.ep / "source/master.wav")
        media.save(self.ep / "data/technical.json", self.clock)
        media.save(self.ep / "data/voice-clock.json", self.clock)
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=red:s=90x120:d=1:r=30",
                  self.ep / "assets/clip.mp4")
        spec = dict(
            version=1, video="assets/clip.mp4", events=[], tracks=[],
            sequences=[dict(startMs=0, endMs=1000, intent="Cambiar el color")],
        )
        media.save(self.ep / "work/animatic/editorial.json", spec)
        with mock.patch.object(media, "check", wraps=media.check) as check:
            _, part = media.render(self.ep, "animatic", (200, 800))
            full, original = media.render(self.ep, "animatic")
            (self.ep / "data/direction.md").write_text("Cambiar el ángulo de la cámara")
            updated, _ = media.render(self.ep, "animatic")
        self.assertNotEqual(full, updated)
        self.assertEqual((part["firstFrame"], part["frames"], original["frames"]), (6, 18, 30))
        self.assertEqual(check.call_count, 3)
        self.assertEqual(self.calls, 1)
