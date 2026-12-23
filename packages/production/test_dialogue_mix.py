"""Isolated 48 kHz fixtures for reserved dialogue and intentional silence."""

import copy
import json
import math
import tempfile
import wave
from array import array
from pathlib import Path
from unittest import TestCase

import media


class StoryMedia(TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.ep = Path(tmp.name).resolve()
        for folder in ("data", "assets", "source", "work"):
            (self.ep / folder).mkdir()
        self.voice = self.ep / "source/master.wav"
        self.words = [dict(id="a", text="Mira.", startMs=0, endMs=250),
                      dict(id="b", text="¿Ves?", startMs=850, endMs=990)]
        self.pauses = [dict(id="cita", afterWord=1, startMs=300, endMs=800),
                       dict(id="fin", afterWord=2, startMs=1000, endMs=1500)]
        self.spec = dict(version=2, video="assets/base.mp4", captionGroups=[dict(firstWordId="a", lastWordId="b")])
        self.source = self.ep / "assets/test.mp4"
        (self.ep / self.spec["video"]).touch()
        self.source.write_bytes(b"fixture")
        media.save(self.ep / "data/style.json", {"name": "Libre", "musicAllowed": True})
        self.story = [
            dict(id="inciso", afterWord=1, durationMs=0, sound="voice"),
            dict(id="cita", afterWord=1, durationMs=500, sound="dialogue",
                 source=dict(file="assets/test.mp4", sha256=media.digest(self.source), durationMs=1000,
                             startMs=250, endMs=750, url="https://example.org/source"),
                 subtitles=[dict(startMs=100, endMs=450, text="¡Aquí está!")]),
            dict(id="fin", afterWord=2, durationMs=500, sound="silence"),
        ]
        self.clock = dict(words=self.words, pauses=self.pauses, source=dict(sha256="original", durationMs=1500))
        self.save()

    def save(self):
        media.save(self.ep / "data/brief.json", dict(storyBeats=self.story))
        media.save(self.ep / "data/voice-clock.json", self.clock)
        media.save(self.ep / "data/technical.json", self.clock)
        media.save(self.ep / "data/editorial.json", self.spec)

    def test_locked_pause_splits_author_cues_in_both_renderers(self):
        aligned = [dict(self.words[0], endMs=235), self.words[1]]
        media.save(self.ep / "data/alignment.json", dict(
            words=aligned, segments=[], verified=True, sourceSha256="original",
            clockSha256=media.digest(self.ep / "data/voice-clock.json")))
        clock = media.effective_clock(self.ep)
        _, events, tracks, groups = media._compile_cut(self.ep, self.spec, clock)
        props = media.scene_props(self.ep, self.spec, clock, events, groups)
        self.assertEqual(props["pauses"], self.pauses)
        self.assertEqual(props["dialogueSubtitles"], [dict(startMs=400, endMs=750, text="¡Aquí está!")])
        self.assertEqual([g["text"] for g in groups], ["Mira.", "¿Ves?"])
        self.assertEqual(groups[0]["endMs"], 235)
        self.assertEqual([t["role"] for t in tracks], ["dialogue"])
        self.assertEqual((tracks[0]["startMs"], tracks[0]["endMs"]), (300, 800))
        mirrored = media.run("node", "-e", """
            const {captionGroups} = require(process.argv[1]);
            console.log(JSON.stringify(captionGroups(...JSON.parse(process.argv[2]))));
        """, media.ENGINE / "src/caption-groups.cjs", json.dumps([aligned, self.spec["captionGroups"], self.pauses]))
        self.assertEqual(json.loads(mirrored), groups)

    def test_rejects_moved_sources_unsafe_timings_or_manual_duplicates(self):
        for change in [
            lambda: self.story[1]["source"].update(sha256="modified"),
            lambda: self.story[1]["source"].update(endMs=780),
            lambda: self.story[1].update(subtitles=[]),
            lambda: self.story[1]["subtitles"][0].update(endMs=501),
            lambda: self.pauses[0].update(startMs=240),
            lambda: self.pauses.clear(),
            lambda: self.story[1].update(afterWord=0),
            lambda: self.spec.update(tracks=[dict(id="extra", startMs=300, file="assets/test.mp4", role="sfx")]),
        ]:
            with self.subTest(change=change):
                before = copy.deepcopy((self.story, self.pauses, self.spec))
                change()
                self.save()
                with self.assertRaises(ValueError):
                    media.compile_cut(self.ep, self.spec, self.clock)
                self.story, self.pauses, self.spec = before
                self.clock["pauses"] = self.pauses

    def sound(self, *, overlap=False):
        samples = array("h", (round(3500 * math.sin(2 * math.pi * i * 220 / 48000))
                              if i < 250 * 48 or 850 * 48 <= i < 990 * 48 or overlap else 0
                              for i in range(1500 * 48)))
        with wave.open(str(self.voice), "wb") as out:
            out.setparams((1, 2, 48000, 0, "NONE", "uncompressed"))
            out.writeframes(samples.tobytes())
        self.clock["source"]["sha256"] = media.digest(self.voice)

    def original(self, ext):
        file = self.source.with_suffix(ext)
        media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=160x90:d=1:r=30",
                  "-f", "lavfi", "-i", "sine=f=650:d=1:r=44100",
                  "-af", "volume=enable='lt(t,0.2)+gt(t,0.8)':volume=0", file)
        self.story[1]["source"].update(file="assets/" + file.name, sha256=media.digest(file))
        self.save()

    def test_source_audio_uses_a_protected_bus_at_real_speed_and_cannot_cover_narration(self):
        self.sound()
        for suffix in (".mp4", ".webm"):
            with self.subTest(suffix=suffix):
                self.original(suffix)
                _, _, tracks = media.compile_cut(self.ep, self.spec, self.clock)
                spec = dict(self.spec, dramaticDrops=[dict(startMs=0, endMs=1500, scope="all-added", fadeMs=0)])
                mix = media.mix_audio(self.ep, self.ep / "work", self.voice, self.clock, tracks, spec)
                self.assertEqual(mix["voiceGain"], 1)
                self.assertEqual(mix["intelligibility"]["wordCount"], 2)
                self.assertEqual(media.digest(self.voice), self.clock["source"]["sha256"])
                self.assertEqual(mix["calibration"][0]["role"], "dialogue")
                with wave.open(str(self.ep / "work/mix.wav"), "rb") as audio:
                    self.assertEqual((audio.getnframes(), audio.getframerate()), (72000, 48000))
                    pcm = audio.readframes(72000)
                self.assertFalse(any(pcm[250*288:300*288] + pcm[800*288:850*288]))
                self.assertTrue(all(any(pcm[i*288:(i+10)*288]) for i in range(300, 800, 10)))
        self.sound(overlap=True)
        with self.assertRaisesRegex(RuntimeError, "invade la locución"):
            media.mix_audio(self.ep, self.ep / "work", self.voice, self.clock, tracks, self.spec)

    def test_final_dialogue_preserves_the_entire_clip_at_a_rounded_24fps_boundary(self):
        self.sound()
        # 37 frames of voice at 24 fps end at 1541.666... ms, saved as 1542 ms.
        with wave.open(str(self.voice), "rb") as source:
            samples = source.readframes(source.getnframes())
        with wave.open(str(self.voice), "wb") as audio:
            audio.setparams((1, 2, 48000, 0, "NONE", "uncompressed"))
            audio.writeframes(samples + bytes(2000 * 2))
        self.clock["source"].update(sha256=media.digest(self.voice), durationMs=1542)
        self.pauses[1].update(startMs=1042, endMs=1542)
        self.original(".mp4")
        self.story[2] = dict(self.story[1], id="fin", afterWord=2)
        self.save()
        _, _, tracks = media.compile_cut(self.ep, self.spec, self.clock)
        media.mix_audio(self.ep, self.ep / "work", self.voice, self.clock, tracks, self.spec)
        with wave.open(str(self.ep / "work/mix.wav"), "rb") as audio:
            self.assertEqual(audio.getnframes(), 74000)
            pcm = audio.readframes(74000)
        self.assertEqual(pcm[300 * 288:800 * 288], pcm[-500 * 288:])

    def test_silent_excerpt_does_not_relax_full_delivery_checks(self):
        self.sound()
        self.story[1] = dict(id="cita", afterWord=1, durationMs=500, sound="music")
        media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=540x960:d=1.5:r=30",
                  "-preset", "ultrafast", self.ep / self.spec["video"])
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=f=900:r=48000:d=1.5",
                  self.ep / "assets/tone.wav")
        self.spec["tracks"] = [dict(id="bed", role="music", startMs=0, file="assets/tone.wav")]
        self.save()
        clip, report = media.render(self.ep, cut="excerpt", creative=True, interval=(1000, 1500))
        self.assertIsNone(report["lufs"])
        self.assertTrue(report["intentionalSilence"])
        with self.assertRaisesRegex(ValueError, "Silencio"):
            media.check(clip, 15, 540, 960)
