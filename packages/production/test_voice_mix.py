"""Exercise real 48 kHz output without invoking TTS or a production project.

Long 60/90/120/180 s check, from the repository root:
FABRICA_LONG_AUDIO=1 python3 -B -m unittest discover -s packages/production -p test_voice_mix.py -v
"""

from array import array
import json
import math
import os
import shutil
import tempfile
import wave
from pathlib import Path
from unittest import TestCase, skipUnless

from media import PYTHON, SCRIPTS, measure, run, save


class VoiceMix(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.voice = self.wav("voice", 223, 1000, 0.2, active_ms=500)
        self.words = [dict(id="w1", text="Casa", startMs=50, endMs=200)]

    def wav(self, name, hz, length_ms, level, *, active_ms=None):
        file = self.folder / (name + ".wav")
        active = (active_ms or length_ms) * 48
        pcm = array(
            "h",
            (
                round(level * 32767 * math.sin(2 * math.pi * hz * i / 48000)) if i < active else 0
                for i in range(length_ms * 48)
            ),
        )
        with wave.open(str(file), "wb") as out:
            out.setparams((1, 2, 48000, 0, "NONE", "uncompressed"))
            out.writeframes(pcm.tobytes())
        return str(file)

    def mix(self, tracks, drops=None, seconds=1):
        design = self.folder / "mix.json"
        audio = self.folder / "mix.wav"
        save(design, dict(words=self.words, tracks=tracks, dramaticDrops=drops or []))
        report = json.loads(
            run(PYTHON, "-B", SCRIPTS / "mix.py", self.voice, design, audio, shutil.which("ffmpeg"))
        )
        with wave.open(str(audio), "rb") as src:
            self.assertEqual(
                (src.getnchannels(), src.getframerate(), src.getnframes()), (2, 48000, seconds * 48000)
            )
            return report, src.readframes(48000)

    @staticmethod
    def power(pcm, start_ms, end_ms, reference=None):
        def sample(data, i):
            return int.from_bytes(data[i : i + 3], "little", signed=True)

        # Work directly on the delivered 24-bit left channel. Difference against
        # the same dry voice isolates the added sound, including all gain stages.
        indices = range(start_ms * 48 * 6, end_ms * 48 * 6, 6)
        energy = sum((sample(pcm, i) - (sample(reference, i) if reference else 0)) ** 2 for i in indices)
        return energy / len(indices)

    def soft_endings(self, hz, tail_ms):
        # For each word model a loud vowel followed by a soft, high-frequency consonant.
        signal = array("h", [0]) * 48000
        for word in self.words:
            end = word["endMs"] * 48
            for n in range(word["startMs"] * 48, end):
                level, frequency = (500, hz) if n >= end - tail_ms * 48 else (9800, 225)
                signal[n] = round(level * math.sin(2 * math.pi * frequency * n / 48000))
        with wave.open(self.voice, "wb") as out:
            out.setparams((1, 2, 48000, 0, "NONE", "uncompressed"))
            out.writeframes(signal.tobytes())

    def test_short_ending_is_a_listening_risk_even_when_the_word_passes(self):
        self.words = [dict(id="w1", text="soles", startMs=0, endMs=370)]
        self.soft_endings(4400, 100)
        ring = dict(
            id="ring", role="sfx", file=self.wav("ring", 4400, 90, 0.5), startMs=275, attenuationDb=-9
        )
        music = dict(ring, id="score", role="music")
        drop = [dict(scope="music-only", startMs=0, endMs=1000, fadeMs=0)]
        report, pcm = self.mix([music, ring], drop)
        intel = report["intelligibility"]
        self.assertGreater(intel["minWordSnrDb"], 6)
        self.assertFalse(intel["maskedWords"])
        self.assertEqual(len(intel["risks"]), 1)
        risk = intel["risks"][0]
        self.assertEqual((risk["wordIds"], risk["trackIds"]), (["w1"], ["ring"]))
        self.assertEqual(risk["id"], f"mix-{risk['startMs']}-{risk['endMs']}")
        self.assertLess(risk["startMs"], 320)
        self.assertGreater(risk["endMs"], 320)
        without_drop, same_pcm = self.mix([ring])
        self.assertEqual(intel["risks"], without_drop["intelligibility"]["risks"])
        self.assertEqual(pcm, same_pcm)
        fixed, _ = self.mix([dict(ring, dynamicEq=dict(lowHz=4000, highHz=5000, reductionDb=24))])
        self.assertFalse(fixed["intelligibility"]["risks"])
        for other in (dict(ring, startMs=500), dict(ring, file=self.wav("bass", 350, 90, 0.5))):
            clear, _ = self.mix([other])
            self.assertFalse(clear["intelligibility"]["risks"])

    def test_nearby_endings_are_reported_as_one_listening_window(self):
        self.words = [
            dict(id="a", text="dos", startMs=0, endMs=190),
            dict(id="b", text="tres", startMs=190, endMs=380),
        ]
        self.soft_endings(4900, 70)
        tone = self.wav("click", 4900, 60, 0.15)
        report, _ = self.mix(
            [
                dict(id=name, role="sfx", file=tone, startMs=t, attenuationDb=-7)
                for name, t in (("first", 125), ("second", 315), ("pause", 630))
            ]
        )
        risks = report["intelligibility"]["risks"]
        self.assertEqual(len(risks), 1)
        self.assertEqual(risks[0]["wordIds"], ["a", "b"])
        self.assertEqual(risks[0]["trackIds"], ["first", "second"])
        self.assertLessEqual(risks[0]["endMs"], 400)

    def test_prominent_accent_in_a_separate_band_is_preserved(self):
        ring = dict(
            id="ring", role="sfx", file=self.wav("ring", 4400, 150, 0.5), startMs=50, targetPeakDbFS=-8
        )
        report, _ = self.mix([ring])
        intel = report["intelligibility"]
        self.assertLess(intel["minWordSnrDb"], 0)
        self.assertFalse(intel["maskedWords"] or intel["risks"] or intel.get("autoDuckedMaskedWords"))
        competing, _ = self.mix([dict(ring, file=self.wav("hum", 223, 150, 0.5))])
        self.assertEqual(competing["intelligibility"]["autoDuckedMaskedWords"][0]["id"], "w1")

    def test_curve_uses_real_playback_start_and_releases_only_the_ring(self):
        cue = dict(
            id="coin",
            role="sfx",
            startMs=650,
            alignment={"mode": "attack"},
            measuredAttackMs=150,
            file=self.wav("coin", 1000, 350, 0.3),
        )
        curve = [dict(atMs=150, db=0), dict(atMs=250, db=-12)]
        _, original = self.mix([cue])
        report, shaped = self.mix([dict(cue, gainCurve=curve)])
        self.assertEqual(report["calibration"][0]["gainCurve"], curve)
        for t, db in [(570, 0), (695, -6), (780, -12)]:
            attenuation = 10 * math.log10(self.power(shaped, t, t + 10) / self.power(original, t, t + 10))
            self.assertAlmostEqual(attenuation, db, delta=0.1)

    def test_dynamic_eq_tracks_speech_in_the_selected_band_only(self):
        _, dry = self.mix([])
        for hz, expected in ((225, -10), (4000, 0)):
            fx = dict(
                id="tone", role="sfx", file=self.wav("tone", hz, 1000, 0.2), startMs=0, attenuationDb=-16
            )
            _, before = self.mix([fx])
            eq = dict(lowHz=100, highHz=450, reductionDb=10)
            report, after = self.mix([dict(fx, dynamicEq=eq)])
            self.assertEqual(report["calibration"][0]["dynamicEq"], eq)
            self.assertEqual(report["voiceGain"], 1)
            for t, db in ((100, expected), (700, 0)):
                attenuation = 10 * math.log10(
                    self.power(after, t, t + 80, dry) / self.power(before, t, t + 80, dry)
                )
                self.assertAlmostEqual(attenuation, db, delta=0.1)

    def test_automation_requires_valid_playback_points_and_frequency_limits(self):
        cue = dict(id="coin", role="sfx", startMs=600, file=self.wav("coin", 1000, 350, 0.3))
        for invalid in [
            dict(gainCurve=[]),
            dict(gainCurve=[dict(atMs=351, db=0)]),
            dict(gainCurve=[dict(atMs=20, db=0), dict(atMs=20, db=-5)]),
            dict(gainCurve=[dict(atMs=0, db=7)]),
            dict(dynamicEq=dict(lowHz=1000, highHz=800, reductionDb=5)),
            dict(dynamicEq=dict(lowHz=100, highHz=800, reductionDb=True)),
        ]:
            with self.subTest(invalid=invalid), self.assertRaisesRegex(RuntimeError, next(iter(invalid))):
                self.mix([dict(cue, **invalid)])

    def test_music_drop_preserves_room_and_foley(self):
        music = dict(id="m", role="music", file=self.wav("music", 545, 1000, 0.2), startMs=0)
        room = dict(id="a", role="ambience", file=self.wav("room", 394, 1000, 0.2), startMs=0)
        foley = dict(id="s", role="sfx", file=self.wav("step", 390, 200, 0.1), startMs=700)
        drops = [dict(scope="music-only", startMs=0, endMs=1000, fadeMs=0)]
        report, muted = self.mix([music, room, foley], drops)
        _, expected = self.mix([room, foley])
        self.assertEqual(muted, expected)
        self.assertEqual(report["voiceGain"], 1)
        self.assertFalse(report["measured"]["musicPreDucking"]["silent"])
        self.assertFalse(report["measured"]["ambiencePreDucking"]["silent"])
        _, no_added = self.mix([music, room, foley], [dict(drops[0], scope="all-added")])
        _, voice = self.mix([])
        self.assertEqual(no_added, voice)
        self.assertNotEqual(muted, voice)

    def test_attack_alignment_uses_actual_start_for_implicit_end(self):
        effect = dict(
            id="hit",
            role="sfx",
            file=self.wav("hit", 800, 100, 0.3),
            startMs=200,
            alignment={"mode": "attack"},
            measuredAttackMs=50,
        )
        report, _ = self.mix([effect])
        placed = report["calibration"][0]["placement"]
        self.assertEqual((placed["playbackStartMs"], placed["playbackEndMs"]), (150, 250))

    def test_unmarked_speech_and_silence_have_distinct_outcomes(self):
        effect = dict(id="hit", role="sfx", file=self.wav("impact", 900, 200, 0.5), startMs=200)
        report, _ = self.mix([effect])
        result = report["intelligibility"]
        self.assertEqual(result["unevaluatedWords"], [])
        self.assertEqual(result["wordCount"], result["expectedWords"])
        self.assertGreater(result["unmarkedVoicedWindows"], 0)
        self.assertEqual(result["maskedWords"], [])
        self.assertTrue(any(w["id"].startswith("gap-") for w in result["autoDuckedMaskedWords"]))
        self.words.append(dict(id="w2", text="Afuera", startMs=600, endMs=900))
        with self.assertRaisesRegex(RuntimeError, "w2"):
            self.mix([])
        self.words.clear()
        with self.assertRaisesRegex(RuntimeError, "Falta el reloj"):
            self.mix([])

    def test_contact_rejects_early_late_and_inaudible_hits(self):
        hit = dict(id="door", role="sfx", file=self.wav("door", 850, 120, 0.5), startMs=700, impactAtMs=700)
        for drift in (-90, 110):
            with self.subTest(drift=drift), self.assertRaisesRegex(RuntimeError, "Impacto desfasado"):
                self.mix([dict(hit, startMs=700 + drift)])
        with self.assertRaisesRegex(RuntimeError, "sin señal audible"):
            self.mix([dict(hit, attenuationDb=-60)])
        with self.assertRaisesRegex(RuntimeError, "Impacto silenciado"):
            self.mix([hit], [dict(scope="all-added", startMs=500, endMs=990)])
        # A bad declared attack can slip past a check of authored times only.
        with self.assertRaisesRegex(RuntimeError, "Impacto desfasado"):
            self.mix([dict(hit, measuredAttackMs=75, alignment={"mode": "attack"})])

    @skipUnless(os.environ.get("FABRICA_LONG_AUDIO") == "1", "Optional 48 kHz duration matrix")
    def test_long_audio(self):
        """Known synthetic voice gates and pauses, stereo, SNR and contacts near the last frame."""
        with wave.open(self.voice, "rb") as src:
            pulse = src.readframes(48000)
        impact = self.wav("impact", 933, 100, 0.2)
        room = self.wav("room", 313, 1000, 0.04)
        music = self.wav("music", 502, 1000, 0.06)
        for seconds in (60, 90, 120, 180):
            with self.subTest(seconds=seconds):
                with wave.open(self.voice, "wb") as out:
                    out.setparams((1, 2, 48000, 0, "NONE", "uncompressed"))
                    for _ in range(seconds):
                        out.writeframesraw(pulse)
                mid = seconds // 2
                self.words = [
                    dict(id=f"w{s}", text="Prueba", startMs=s * 1000, endMs=s * 1000 + 500)
                    for s in range(seconds)
                    if s != mid
                ]
                target = seconds * 1000 - 200
                tracks = [
                    dict(id="bed", role="ambience", file=room, startMs=0, endMs=2000, loop=True),
                    dict(id="theme", role="music", file=music, startMs=0, endMs=2000, loop=True),
                    dict(
                        id="cover-voice", role="sfx", file=impact, startMs=mid * 1000 + 200, targetPeakDbFS=-8
                    ),
                    dict(id="hit", role="sfx", file=impact, startMs=target, impactAtMs=target),
                ]
                drops = [dict(scope="all-added", startMs=550, endMs=900, fadeMs=10)]
                report, pcm = self.mix(tracks, drops, seconds)
                self.assertEqual(report["voiceGain"], 1)
                self.assertEqual(report["duration"], seconds)
                self.assertFalse(any(pcm[600 * 48 * 6 : 850 * 48 * 6]))
                snr = report["intelligibility"]
                self.assertEqual(snr["wordCount"], seconds - 1)
                self.assertFalse(snr["maskedWords"] or snr["unevaluatedWords"])
                self.assertGreaterEqual(snr["minWordSnrDb"], 6)
                self.assertGreaterEqual(snr["minUnmarkedSnrDb"], 6)
                self.assertTrue(any(w["id"].startswith("gap-") for w in snr["autoDuckedMaskedWords"]))
                observed = report["calibration"][-1]["placement"]["impact"]["observedMs"]
                self.assertLess(abs(observed - target), 1)
                encoded = self.folder / "mix.m4a"
                run(
                    "ffmpeg",
                    "-y",
                    "-v",
                    "error",
                    "-i",
                    self.folder / "mix.wav",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "256k",
                    encoded,
                )
                peak = measure(encoded)["truePeakDbtp"]
                self.assertLessEqual(peak, -1)
                print(
                    f"{seconds}s · SNR {snr['minWordSnrDb']} / {snr['minUnmarkedSnrDb']} dB · pico {peak} dBTP · ataque {observed - target:.3f} ms",
                    flush=True,
                )
