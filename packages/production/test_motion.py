"""Physical anchors, temporal boundaries and local jumps on actual encoded test cuts."""

import tempfile
from pathlib import Path
from unittest import TestCase

import media


class Contact(TestCase):
    def test_valid_surface_points_follow_a_moving_support(self):
        # The local point on a moving cart and the heel have the same trajectory.
        for dimensions in (2, 3):
            def samples(frame):
                return dict(frame=frame, a=[frame, 7, 2][:dimensions], b=[frame, 7.5, 2][:dimensions])

            contact = dict(**samples(15), tolerance=0.5, hold=[samples(i) for i in (16, 17)])
            event = dict(id="pie", atMs=500, contact=contact)
            media.check_contact(event, 30)
            contact["hold"][1]["a"][0] += 1
            with self.assertRaisesRegex(ValueError, "cuadro 17"):
                media.check_contact(event, 30)

    def test_missed_contact_bad_clock_and_invalid_geometry(self):
        hit = dict(frame=15, a=[0, 0], b=[0, 0], tolerance=0)
        event = dict(id="rebote", kind="impact", atMs=500, contact=hit)
        media.check_contact(event, 30)
        for change in (
            dict(b=[0, 1]), dict(frame=17), dict(frame=False), dict(tolerance=-1),
            dict(tolerance=float("inf")), dict(a=[float("nan"), 0]), dict(a=[1, 2, 3]),
            dict(hold=[dict(hit, frame=17)]), dict(hold=[dict(hit, frame=16, a=[0], b=[0])]),
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                media.check_contact(dict(event, contact=dict(hit, **change)), 30)


class RenderedMotion(TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.ep = Path(folder.name).resolve()
        for name in ("data", "assets", "source", "work/animatic"):
            (self.ep / name).mkdir(parents=True)
        self.movie = self.ep / "assets/clip.mp4"

    def video(self, filters):
        media.run(
            "ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=black:r=30:s=540x960:d=1",
            "-vf", filters, "-c:v", "libx264", "-preset", "veryfast", self.movie,
        )

    def voice_clock(self):
        voice = self.ep / "source/master.wav"
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=f=390:d=1:r=48000", voice)
        clock = dict(
            source=dict(durationMs=1000, sha256=media.digest(voice)),
            words=[dict(id="w1", startMs=100, endMs=800, text="llega")],
        )
        media.save(self.ep / "data/technical.json", clock)
        media.save(self.ep / "data/voice-clock.json", clock)
        media.save(self.ep / "data/style.json", dict(name="Papel", musicAllowed=False))
        return clock

    def test_single_frame_disappearance_and_deliberate_cut(self):
        self.video("drawbox=120:280:180:180:white:fill:enable='not(eq(n,13))'")
        self.assertEqual(media.visual_jumps(self.movie, 30, set()), [13])
        with self.assertRaisesRegex(ValueError, "continuidad"):
            media.visual_jumps(self.movie, 29, set())
        self.video("drawbox=0:0:iw:ih:white:fill:enable='gte(n,13)'")
        self.assertEqual(media.visual_jumps(self.movie, 30, set()), [])
        self.video("fade=t=in:s=0:n=20:color=white")
        self.assertEqual(media.visual_jumps(self.movie, 30, set()), [])

    def test_reveal_preview_geometry_automation_and_same_voice(self):
        self.video("drawbox=120:280:180:180:white:fill:enable='lt(n,13)'")
        clock = self.voice_clock()
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=f=3000:d=0.21:r=48000",
                  self.ep / "assets/golpe.wav")
        media.save(self.ep / "data/brief.json", dict(evidence=[]))
        cue = dict(
            id="tap", file="assets/golpe.wav", role="sfx", startMs={"$event": "pisa"},
            gainCurve=[dict(atMs=0, db=0), dict(atMs=120, db=-6)],
            dynamicEq=dict(lowHz=2000, highHz=4400, reductionDb=4),
        )
        step = dict(
            id="pisa", atMs=600, kind="impact", contact=dict(frame=18, a=[50, 92], b=[50, 92], tolerance=0.5),
        )
        spec = dict(
            version=2, video="assets/clip.mp4", tracks=[cue],
            sequences=[dict(
                startMs=0, endMs=1000, states={"puerta": dict(before="abierta", after="cerrada")},
            )],
            events=[
                dict(id="fuera", atMs=0, kind="reveal"),
                dict(id="entra", atMs=267, kind="transition"),
                dict(id="letra", atMs=333, kind="motion", critical=True),
                step, dict(id="cierra", atMs=700, kind="reveal"),
                dict(id="fin", atMs=900, kind="impact", silent=True),
            ],
        )
        media.save(self.ep / "work/animatic/editorial.json", spec)
        _, report = media.render(self.ep, cut="animatic", interval=(200, 800))
        self.assertEqual(report["firstFrame"], 6)
        self.assertEqual(report["voiceSha256"], clock["source"]["sha256"])
        self.assertEqual(report["reviewPolicy"], 4)
        self.assertEqual(report["frames"], 18)
        self.assertEqual(
            [(p["id"], p["atMs"], p.get("critical", False)) for p in report["points"]],
            [("entra", 67, False), ("letra", 133, True), ("jump-13", 233, True),
             ("pisa", 400, True), ("cierra", 500, False)],
        )
        settings = report["mix"]["calibration"][0]
        self.assertEqual(settings["gainCurve"], cue["gainCurve"])
        self.assertEqual(settings["dynamicEq"], cue["dynamicEq"])
        self.assertEqual(report["mix"]["voiceGain"], 1)
        self.assertLessEqual(abs(settings["placement"]["impact"]["offsetMs"]), 1000 / 30)
        step["contact"]["a"][0] = 70
        with self.assertRaisesRegex(ValueError, "Contacto perdido"):
            media.compile_cut(self.ep, spec, clock)

    def test_voice_only_needs_no_sequence_event_or_track_list(self):
        self.video("drawbox=120:280:180:180:white:fill:enable='not(eq(n,13))'")
        self.voice_clock()
        media.save(self.ep / "data/brief.json", dict(evidence=[
            dict(id="tren", kind="fact", scriptQuote="llega"),
        ]))
        media.save(self.ep / "work/animatic/editorial.json", dict(version=2, video="assets/clip.mp4"))
        _, report = media.render(self.ep, cut="animatic")
        self.assertEqual(report["frames"], 30)
        self.assertEqual(report["claimUses"], [dict(id="tren", surface="voice")])
        self.assertEqual(report["points"], [dict(id="jump-13", kind="visual-jump", critical=True, atMs=433)])
        self.assertEqual(report["mix"]["voiceGain"], 1)
        self.assertEqual(report["mix"]["intelligibility"]["wordCount"], 1)
        self.assertEqual(report["mix"]["calibration"], [])

    def test_visual_pause_can_separate_two_uses_of_the_same_state_and_claim(self):
        self.movie.touch()
        fact = dict(id="pasaje", kind="fact", scriptQuote="")
        media.save(self.ep / "data/brief.json", dict(evidence=[fact]))
        media.save(self.ep / "data/style.json", dict(musicAllowed=False))
        clock = dict(source=dict(durationMs=1000), words=[dict(id="w1", startMs=0, endMs=100)])
        pause = dict(startMs=200, endMs=800)
        spec = dict(
            version=2, video="assets/clip.mp4",
            sequences=[
                dict(startMs=0, endMs=200, wordId="w1", evidence=["pasaje"],
                     states={"boleto": dict(before="entero", after="picado")}),
                pause,
                dict(startMs=800, endMs=1000, evidence=["pasaje"],
                     states={"boleto": dict(before="picado", after="guardado")}),
            ],
        )
        self.assertEqual(media.compile_cut(self.ep, spec, clock), (1000, {}, []))
        uses = media.factual_uses(spec, [fact])
        self.assertEqual([use["surface"] for use in uses], ["scene-1", "scene-3"])
        for key, value in [
            ("wordId", "w1"), ("focusEvent", "missing"), ("evidence", ["inventada"]),
            ("states", {"boleto": dict(before="entero", after="picado")}),
        ]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                pause[key] = value
                media.compile_cut(self.ep, spec, clock)
            del pause[key]
