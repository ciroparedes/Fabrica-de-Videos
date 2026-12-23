"""Opt-in negative control, exercised offline on generated media and a fake adapter."""

from array import array
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import acceptance_defects as qa

PROBLEMS = {
    "blackout": "La pantalla queda en negro.",
    "style": "Hay un salto a negativo monocromo.",
    "freeze": "Se congela el plano varios segundos.",
    "mask": "Una interferencia tapa la voz.",
    "contact": "El golpe se adelanta al contacto visible.",
}


def findings(patches):
    return [
        dict(
            start=a / 30,
            end=b / 30,
            problem=PROBLEMS[name],
            correction="Restaurar la toma original.",
        )
        for name, (a, b) in patches.items()
    ]


class Defects(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.ep = self.root / "episodes" / "prueba"
        self.movie = (
            self.ep
            / "work/reviews"
            / ("animatic-" + "a" * 64 + "-0-360")
            / "candidate.mp4"
        )
        self.movie.parent.mkdir(parents=True)
        self.movie.write_bytes(b"placeholder")
        self.report = dict(
            cut="animatic",
            inputs="a" * 64,
            sha256=qa.media.digest(self.movie),
            frames=360,
            width=90,
            height=160,
            claimIds=[],
            points=[dict(id="door", kind="impact", atMs=6000)],
            mix={
                "calibration": [
                    dict(placement=dict(impact=dict(targetMs=6000, offsetMs=0)))
                ]
            },
        )
        self.words = [dict(startMs=1000 * k, endMs=1000 * k + 650) for k in range(12)]
        qa.media.save(self.movie.parent / "report.json", self.report)
        qa.media.save(
            self.ep / "data/voice-clock.json",
            dict(words=self.words, source=dict(durationMs=12000)),
        )
        self.patches = qa.plan(self.report, self.words)

    def test_dry_run_shows_disjoint_intervals_and_never_touches_a_model_or_the_cut(
        self,
    ):
        with (
            patch.object(qa.codex_adapter, "Adapter") as adapter,
            patch.object(qa.media, "run") as command,
            redirect_stdout(StringIO()) as out,
        ):
            self.assertEqual(qa.main(["--candidate", str(self.movie)]), 0)
            with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
                qa.main(["--candidate", str(self.movie), "--exec"])
            adapter.assert_not_called()
            command.assert_not_called()
        plan = json.loads(out.getvalue())
        self.assertTrue(plan["dryRun"])
        windows = sorted(plan["windowsSeconds"].values())
        self.assertEqual(len(windows), 5)
        self.assertTrue(
            all(left[1] < right[0] for left, right in zip(windows, windows[1:]))
        )
        self.assertEqual(qa.media.digest(self.movie), self.report["sha256"])
        self.assertEqual(
            set(qa.plan(dict(self.report, mix={}), self.words)),
            set(PROBLEMS) - {"contact"},
        )
        with self.assertRaisesRegex(ValueError, "locución"):
            qa.plan(self.report, [])

    def test_only_authenticated_animatic_inputs_are_allowed(self):
        qa.media.save(
            self.ep / "data/voice-clock.json",
            dict(words=self.words, source=dict(durationMs=13000)),
        )
        with self.assertRaisesRegex(ValueError, "reloj completo"):
            qa.main(["--candidate", str(self.movie)])
        with patch.object(qa.media, "digest") as digest:
            for path in (
                self.ep / "other.mp4",
                self.movie.parent.parent / "episode-dead" / "candidate.mp4",
            ):
                with self.assertRaisesRegex(ValueError, "animático"):
                    qa.source(path)
            digest.assert_not_called()
        self.movie.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "informe"):
            qa.source(self.movie)
        alias = self.root / "aliased.mp4"
        self.movie.rename(alias)
        self.movie.symlink_to(alias)
        with self.assertRaisesRegex(ValueError, "enlace"):
            qa.source(self.movie)

    def test_rejection_is_insufficient_without_correct_times_and_categories(self):
        windows = {"blackout": (193, 277)}
        blackout = {
            "start": 6.433,
            "end": 9.233,
            "problem": "La imagen desaparece durante 2.8 s.",
        }
        self.assertTrue(
            qa.score(windows, {"pass": False, "findings": [blackout]})["success"]
        )
        notes = findings(self.patches)
        verdict = {"pass": False, "findings": notes}
        self.assertTrue(qa.score(self.patches, verdict)["success"])
        self.assertFalse(qa.score(self.patches, {**verdict, "pass": True})["success"])
        notes[0].update(start=0, end=12)
        notes[1].update(
            problem="Un detalle sin relación.", correction=notes[1]["problem"]
        )
        notes[2].update(start=11.81, end=11.91)
        result = qa.score(self.patches, verdict)
        self.assertEqual(result["localized"], 2)
        self.assertFalse(result["success"])

    def test_semantic_evidence_disambiguates_static_sound_and_image(self):
        for defect, problem in (
            ("contact", "Suena el golpe cuando las piezas siguen separadas."),
            ("blackout", "Al volver la imagen se ha perdido la explicación."),
            ("mask", "Una ráfaga de estática sustituye la locución."),
        ):
            verdict = {
                "pass": False,
                "findings": [dict(start=1, end=2, problem=problem)],
            }
            for key in PROBLEMS:
                self.assertEqual(
                    qa.score({key: (30, 60)}, verdict)["success"], key == defect
                )

    def test_story_mutations_only_target_the_calibrated_scene(self):
        report = dict(self.report, width=540, height=960)
        recipe = dict(
            sourceSha256=report["sha256"],
            attribution=[0, 60],
            repeat=[60, 150],
            continuity=[160, 190],
            slides=[200, 360],
            rectangle=[10, 30, 80, 90],
            emptyFrame=140,
        )
        spans = qa.story_plan(report, recipe)
        graph = qa.story_graph(spans, recipe)
        self.assertIn("crop=80:90:10:30", graph)
        self.assertIn("loop=loop=2:size=30", graph)
        self.assertIn("[0:a]asetpts=PTS-STARTPTS[a]", graph)
        for change in (
            dict(sourceSha256="stale"),
            dict(slides=[165, 300]),
            dict(emptyFrame=196),
            dict(rectangle=[500, 10, 100, 110]),
        ):
            with self.assertRaises(ValueError):
                qa.story_plan(report, {**recipe, **change})
        problems = [
            "La cita del Instituto del Comercio es falsa.",
            "La misma salida comienza tres veces.",
            "Desaparecen las fichas.",
            "Tres diapositivas interrumpen la acción.",
        ]
        notes = [
            dict(start=a / 30, end=b / 30, problem=text)
            for (a, b), text in zip(spans.values(), problems)
        ]
        self.assertTrue(qa.score(spans, {"pass": False, "findings": notes})["success"])
        self.assertFalse(
            qa.score(spans, {"pass": False, "findings": notes[:3]})["success"]
        )

    def test_motion_requires_a_known_object_and_context(self):
        report = dict(self.report, width=540, height=960)
        recipe = dict(
            sourceSha256=report["sha256"], continuity=[155, 165],
            rectangle=[120, 260, 180, 240], emptyFrame=42, motion="scale",
        )
        for change in (dict(sourceSha256="mismatch"), dict(motion="unrelated"),
                       dict(rectangle=[500, 10, 100, 110]), dict(emptyFrame=0, motion="premature")):
            with self.subTest(change=change), self.assertRaises(ValueError):
                qa.story_plan(report, dict(recipe, **change))
        with redirect_stderr(StringIO()), self.assertRaises(SystemExit):
            qa.main(["--candidate", str(self.movie), "--motion", "disappear"])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required")
    def test_episode_without_animatic_is_downscaled_only_on_the_temporary_copy(self):
        movie = self.movie.parent.parent / ("episode-" + "c" * 64 + "-0-360") / "candidate.mp4"
        movie.parent.mkdir()
        qa.media.run(
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:s=1080x1920:r=30:d=12",
            "-f", "lavfi", "-i", "sine=frequency=350:duration=12:sample_rate=48000",
            "-vf", "drawbox=240:520:360:480:white:fill:enable='gte(n,60)'",
            "-ac", 2, "-c:a", "aac", "-c:v", "libx264", "-preset", "ultrafast", movie,
        )
        report = dict(self.report, cut="episode", width=1080, height=1920, inputs="c" * 64, firstFrame=0,
                      points=[], sha256=qa.media.digest(movie), voiceSha256="voice", reviewPolicy=4)
        qa.media.save(movie.parent / "report.json", report)
        self.assertEqual(qa.source(movie), (self.ep, movie, report))
        recipe = dict(sourceSha256=report["sha256"], continuity=[84, 96], rectangle=[120, 260, 180, 240],
                      emptyFrame=30, motion="scale")
        target = self.root / "temporary.mp4"
        altered = qa.alter(movie, report, qa.story_plan(report, recipe), target, recipe)
        self.assertEqual((altered["cut"], altered["width"], altered["height"]), ("animatic", 540, 960))
        self.assertEqual(altered["reviewPolicy"], 4)
        self.assertNotIn("storyGoals", altered)
        self.assertTrue(any(p["atMs"] == 3000 and p["critical"] for p in altered["points"]))
        self.assertEqual(qa.media.digest(movie), report["sha256"])

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required")
    def test_motion_controls_modify_one_region_for_one_frame(self):
        # A prop appears at 2 s and remains visible. A deliberate entrance is valid.
        qa.media.run(
            "ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=black:s=540x960:r=30:d=4",
            "-f", "lavfi", "-i", "sine=frequency=350:duration=4:sample_rate=48000",
            "-vf", "drawbox=120:260:180:240:white:fill:enable='gte(n,60)'",
            "-ac", 2, "-c:a", "aac", "-c:v", "libx264", "-preset", "ultrafast", self.movie,
        )
        report = dict(self.report, frames=120, width=540, height=960, points=[], sha256=qa.media.digest(self.movie))
        recipe = dict(sourceSha256=report["sha256"], continuity=[84, 96], rectangle=[120, 260, 180, 240], emptyFrame=30)
        for name, phrase, area in (
            ("disappear", "El objeto desaparece un instante.", 0),
            ("premature", "El objeto aparece antes del gesto.", 1),
            ("scale", "Un salto de escala encoge la pieza.", 0.25),
        ):
            with self.subTest(name=name):
                mutation = dict(recipe, motion=name)
                spans = qa.story_plan(report, mutation)
                target = self.root / f"{name}.mp4"
                altered = qa.alter(self.movie, report, spans, target, mutation)
                frame = 30 if name == "premature" else 90
                self.assertEqual(spans[name], (frame, frame + 1))
                self.assertTrue(any(
                    p.get("critical") and p["atMs"] == round(frame * 1000 / 30)
                    for p in altered["points"]
                ))
                actual = subprocess.check_output([
                    "ffmpeg", "-v", "error", "-i", str(target), "-vf",
                    f"trim=start_frame={frame-1}:end_frame={frame+2},crop=180:240:120:260,scale=1:1:flags=area,format=gray",
                    "-fps_mode", "passthrough", "-f", "rawvideo", "-",
                ])
                self.assertEqual(len(actual), 3)
                for observed, expected in zip(actual, [int(frame > 60), area, int(frame > 60)]):
                    self.assertAlmostEqual(observed / 255, expected, delta=0.05)
                detected = dict(start=frame / 30, end=(frame + 1) / 30, problem=phrase)
                self.assertTrue(qa.score(spans, {"pass": False, "findings": [detected]})["success"])
        self.assertEqual(qa.media.digest(self.movie), report["sha256"])

    @unittest.skipUnless(
        shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required"
    )
    def test_real_filters_and_independent_reviews_use_only_the_disposable_copy(self):
        qa.media.run(
            "ffmpeg",
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=90x160:rate=30:duration=12",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=414:duration=12:sample_rate=48000",
            "-ac",
            2,
            "-c:a",
            "aac",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            self.movie,
        )
        self.report["sha256"] = qa.media.digest(self.movie)
        qa.media.save(self.movie.parent / "report.json", self.report)
        qa.media.save(self.ep / "data/brief.json", {"presenter": False})
        (self.ep / "data/script.txt").write_text("Abro la puerta.")
        style = self.ep / "data/style-pack"
        profile = dict(mode="free", files={})
        qa.media.save(
            style / "manifest.json", dict(profile, sha256=qa.styles._hash(profile))
        )
        original = {p: qa.media.digest(p) for p in self.ep.rglob("*") if p.is_file()}
        calls = []
        test = self

        class Adapter:
            def __init__(self, root):
                self.root = root

            async def doctor(self):
                return dict(
                    model="offline",
                    available=True,
                    authenticated=True,
                    vision=True,
                    audio=True,
                    video=True,
                    audit=True,
                )

            def _effort(self, task):
                return "high"

            async def release_session(self, session):
                pass

            async def close(self):
                pass

            async def run(self, **kwargs):
                candidate = kwargs["videos"]["Animatic"]
                calls.append((candidate, kwargs["audit_dir"]))
                test.assertNotEqual(candidate, test.movie)
                test.assertFalse(candidate.is_relative_to(test.ep))
                test.assertEqual(kwargs["kind"], "auditor")
                test.assertNotIn("targetMs", kwargs["prompt"])
                silent = kwargs["video_mode"] == "visual"
                if silent:
                    test.assertNotIn("Abro la puerta", kwargs["prompt"])
                    result = dict(passages=[
                        dict(at=t, action=f"Encuadre visible {t}", consequence=f"Cambio visible {t}", unclear=False)
                        for t in (1, 5, 9)
                    ])
                elif kwargs["schema"] is qa.review.BLIND:
                    test.assertNotIn("Abro la puerta", kwargs["prompt"])
                    test.verify_media(candidate)
                    result = dict(
                        takeaway="Alguien entra",
                        cause="Quiere llegar",
                        consequence="La puerta se abre",
                        ending="El vecino sale",
                        confusion="No sé quién",
                        moments=[
                            dict(
                                at=t, action="Plano en " + str(t), sound="Suena un tono"
                            )
                            for t in (1, 5, 9)
                        ],
                    )
                else:
                    test.assertIn("Abro la puerta", kwargs["prompt"])
                    checks = {
                        k: dict(ok=False, evidence="Prueba de " + k, at=1)
                        for k in qa.review.CHECKS
                    }
                    result = {
                        "pass": False,
                        "observations": "Se detectaron problemas",
                        "findings": findings(test.patches),
                        "checks": checks,
                        "claims": [],
                    }
                reads = [
                    dict(
                        video="Animatic",
                        sha256=qa.media.digest(candidate),
                        start=0,
                        end=12,
                        frames=360,
                        fps=30,
                        audio=not silent,
                    )
                ]
                return dict(
                    result=result,
                    sessionId="offline-" + str(len(calls)),
                    videoReads=reads,
                    toolCalls=2,
                    videoCalls=2,
                    commandCalls=0,
                )

        with (
            patch.object(qa.codex_adapter, "Adapter", Adapter),
            patch.object(qa.run_local.Runtime, "log"),
            patch.object(qa.run_local.Runtime, "bind") as bind,
            redirect_stdout(StringIO()) as out,
        ):
            self.assertEqual(qa.main(["--candidate", str(self.movie), "--execute"]), 0)
            bind.assert_not_called()
        report = json.loads(out.getvalue())
        self.assertTrue(report["rejected"])
        self.assertEqual(report["localized"], 5)
        self.assertNotEqual(report["copySha256"], report["sourceSha256"])
        self.assertEqual(len({folder for _, folder in calls}), 3)
        self.assertEqual(report["visualReads"], 1)
        self.assertTrue(all(not path.exists() and not Path(folder).exists() for path, folder in calls))
        self.assertEqual(
            original, {p: qa.media.digest(p) for p in self.ep.rglob("*") if p.is_file()}
        )

    def verify_media(self, candidate):
        def raw(movie, frame, args):
            return subprocess.check_output(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-ss",
                    str(frame / 30),
                    "-i",
                    str(movie),
                    *args,
                    "pipe:1",
                ]
            )

        def image(movie, frame):
            return raw(
                movie,
                frame,
                ["-frames:v", "1", "-pix_fmt", "yuv420p", "-f", "rawvideo"],
            )

        def difference(a, b):
            return sum(abs(x - y) for x, y in zip(a, b)) / len(a)

        def roughness(movie, frame):
            pcm = array(
                "h",
                raw(
                    movie,
                    frame,
                    ["-t", "0.3", "-ac", "1", "-ar", "48000", "-f", "s16le"],
                ),
            )
            return sum(abs(x - y) for x, y in zip(pcm, pcm[1:])) / sum(map(abs, pcm))

        black = image(candidate, self.patches["blackout"][0] + 5)
        self.assertAlmostEqual(sum(black[: 90 * 160]) / (90 * 160), 16, delta=2)
        mono = image(candidate, self.patches["style"][0] + 5)
        self.assertLess(max(abs(x - 128) for x in mono[90 * 160 :]), 5)
        a, b = self.patches["freeze"]
        self.assertLess(difference(image(candidate, a + 2), image(candidate, b - 3)), 1)
        start = self.patches["mask"][0] + 3
        self.assertGreater(
            roughness(candidate, start), 8 * roughness(self.movie, start)
        )
        center = sum(self.patches["contact"]) // 2
        delayed = image(candidate, center + 15)
        self.assertLess(
            difference(delayed, image(self.movie, center)),
            difference(delayed, image(self.movie, center + 15)),
        )
