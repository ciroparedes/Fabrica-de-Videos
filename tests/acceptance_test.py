"""Check the opt-in runner without invoking Codex, a voice, or a production workflow."""

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import acceptance as qa


class Acceptance(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.job = qa.project(self.root, "dada60")

    def test_default_is_read_only_and_matrix_is_complete(self):
        out = io.StringIO()
        with (
            mock.patch.object(qa, "ROOT", self.root),
            mock.patch.object(qa.subprocess, "Popen") as proc,
            contextlib.redirect_stdout(out),
        ):
            qa.main([])
            report = qa.report_matrix(self.root, list(qa.CASES))
            self.assertEqual(report["verified"], 0)
            self.assertEqual(report["total"], 6)
            self.assertTrue(all(row["state"] == "pending" for row in report["cases"]))
            proc.assert_not_called()
            with self.assertRaisesRegex(ValueError, "script-file"):
                qa.main(["--execute"])
            with self.assertRaisesRegex(ValueError, "suite"):
                qa.main(["--suite", "../library"])
        self.assertEqual(list(self.root.iterdir()), [])
        for case in qa.CASES:
            self.assertIn("qa2-" + case, out.getvalue())
        self.assertEqual(
            self.job.name, "proj_demo_local"
        )

    def test_paired_scripts_are_sealed_and_resume_is_idempotent(self):
        folder = self.job / "00-guion"
        folder.mkdir(parents=True)
        source = folder / "script-draft.md"
        source.write_bytes("Un pétalo.\n".encode())
        qa.save(
            folder / "audit-seal.json",
            dict(status="pass", inputHashes=dict(scriptDraftSha256=qa.digest(source))),
        )
        cmd = qa.command(self.root, "obsidian60", qa.script(self.job))
        self.assertEqual(cmd[-2:], ["--script-file", str(source)])
        self.assertIn("--runner", cmd)
        self.assertEqual(cmd[cmd.index("--delivery") + 1], "publication")
        source.write_text("Alterado")
        with self.assertRaisesRegex(ValueError, "aprobado"):
            qa.script(self.job)
        qa.save(
            self.job / "work/workflow-request.json", dict(style="dada", requestId="qa2-dada60", minutes=1)
        )
        self.assertEqual(
            qa.command(self.root, "dada60")[-7:],
            ["resume", "--runner", "codex", "--project", self.job.name, "--delivery", "publication"]
        )

    def test_v3_matrix_and_optional_literal_reference_are_read_only(self):
        self.assertEqual(len(qa.V3_CASES), 12)
        for style in qa.STYLES.values():
            self.assertEqual({s[1] for s in qa.V3_CASES.values() if s[0] == style}, {60, 90, 120, 180})
        out = io.StringIO()
        manual, video = self.root / "texto.txt", self.root / "modelo.mov"
        manual.write_text("La luz del pasado.")
        video.write_bytes(b"reference")
        with (mock.patch.object(qa, "ROOT", self.root), mock.patch.object(qa.subprocess, "Popen") as proc,
              contextlib.redirect_stdout(out)):
            qa.main(["--v3", "--report"])
            self.assertEqual(json.loads(out.getvalue())["total"], 12)
            qa.main(["--case", "relieve-ciencia180", "--narrative-reference", str(video),
                     "--script-file", str(manual)])
            self.assertIn("--style relieve", out.getvalue())
            self.assertIn(f"--narrative-reference {video} --script-file {manual}", out.getvalue())
            self.assertIn("qa3-relieve-ciencia180", out.getvalue())
            qa.main(["--v4", "--case", "relieve-ciencia180"])
            self.assertIn("qa4-relieve-ciencia180", out.getvalue())
            self.assertNotIn("por código sin imágenes externas", out.getvalue())
            with self.assertRaisesRegex(ValueError, "una sola historia"):
                qa.main(["--v3", "--execute", "--script-file", str(manual)])
            with self.assertRaisesRegex(ValueError, "Referencia narrativa"):
                qa.main(["--v3", "--narrative-reference", str(manual)])
            proc.assert_not_called()
        self.assertFalse((self.root / "projects").exists())

    def test_workflow_clock_uses_real_runs_and_excludes_idle_time(self):
        job = qa.project(self.root, "relieve-ciencia180")
        events = job / "work/workflow-events.jsonl"
        events.parent.mkdir(parents=True)
        rows = [
            dict(event="run_start", runId="a"), dict(event="run_end", runId="a", status="failed"),
            dict(event="run_start", runId="b"), dict(event="run_end", runId="b", status="completed"),
        ]
        events.write_text("".join(json.dumps(dict(e, timestamp=f"2026-01-01T00:00:0{i}Z")) + "\n"
                                  for i, e in enumerate(rows)))
        clock = qa.report_case(self.root, "relieve-ciencia180")["timing"]
        self.assertEqual((clock["totalDurationMs"], clock["wallClockDurationMs"]), (2000, 3000))
        self.assertEqual((clock["runCount"], clock["retryCount"]), (2, 1))
        self.assertFalse((job / "telemetry.json").exists())

    def test_v3_report_requires_new_review_literal_script_and_full_reference(self):
        case = "relieve-ciencia180"
        job = qa.project(self.root, case)
        ep = self.root / "episodes/demo"
        qa.save(job / "manifest.json", dict(episodeId="demo"))
        qa.save(job / "work/workflow-request.json", dict(style="relieve", minutes=3,
                requestId=qa.request_id(case), scriptFile="original.txt", narrativeReference="video.mp4"))
        qa.save(ep / "data/style-pack/manifest.json", dict(id="relieve"))
        manual = job / "00-guion/manual-script.txt"
        manual.parent.mkdir()
        manual.write_text("Texto del guion.")
        movie = job / "work/narrative/source.mp4"
        movie.parent.mkdir()
        movie.write_bytes(b"reference")
        qa.save(movie.parent / "analysis.json", dict(source="video.mp4", file=movie.name, sha256=qa.digest(movie)))
        result = dict(episode="demo", reviewVersion=2, seconds=180, script=qa.digest(manual))
        with mock.patch.object(qa, "delivered", return_value=result):
            self.assertEqual(qa.report_matrix(self.root, [case])["verified"], 0)
            result["reviewVersion"] = 3
            self.assertEqual(qa.report_matrix(self.root, [case])["verified"], 1)
            result["seconds"] = 218.6
            self.assertEqual(qa.report_case(self.root, case)["state"], "outside-duration")
            result["seconds"] = 180
            movie.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "Referencia narrativa"):
                qa.report_case(self.root, case)
            manual.write_text("Texto cambiado")
            with self.assertRaisesRegex(ValueError, "Guion alterado"):
                qa.report_case(self.root, case)

    def test_v4_delivery_is_independent_of_an_animatic(self):
        case = "relieve-comercial60"
        job = qa.project(self.root, case, current=True)
        ep = self.root / "episodes/demo"
        qa.save(job / "manifest.json", dict(episodeId="demo", render=dict(status="ready", inputs="a", sha256="b")))
        qa.save(job / "work/workflow-request.json", dict(style="relieve", minutes=1,
                requestId=qa.request_id(case, current=True)))
        qa.save(ep / "data/style-pack/manifest.json", dict(id="relieve"))
        (ep / "data/script.txt").write_text("Texto aprobado")
        src = job / "00-guion/script-draft.md"
        src.parent.mkdir()
        src.write_text("Texto aprobado")
        qa.save(src.parent / "audit-seal.json", dict(status="pass", inputHashes=dict(scriptDraftSha256=qa.digest(src))))
        voice = ep / "source/master.wav"
        voice.parent.mkdir()
        voice.write_bytes(b"narration")
        report = dict(sha256="b", inputs="a", sources={"source/master.wav": qa.digest(voice)},
                      frames=1800, reviews=[dict(version=4, videoReads=[{}])], reviewPolicy=4)
        qa.save(ep / "output/render.json", report)
        with mock.patch.object(qa, "verified_delivery", return_value=(None, None, report)):
            self.assertEqual(qa.report_matrix(self.root, [case], current=True)["verified"], 1)
            report["reviewPolicy"] = 3
            self.assertEqual(qa.report_matrix(self.root, [case], current=True)["verified"], 0)

    def comparison_fixtures(self):
        paths = []
        for slot in "ABC":
            ep = self.root / "episodes" / slot
            key = slot.lower() * 64
            path = ep / "work/reviews" / f"episode-{key}-0-1800" / "candidate.mp4"
            path.parent.mkdir(parents=True)
            path.write_bytes(slot.encode())
            (ep / "source").mkdir()
            master = ep / "source/master.wav"
            master.write_bytes(b"same-recording")
            qa.save(ep / "data/style-pack/manifest.json", dict(id="relieve", version=1))
            (ep / "data/script.txt").write_text("Mismo texto.")
            info = dict(cut="episode", inputs=key, frames=1800, firstFrame=0, width=1080, height=1920,
                        sha256=qa.digest(path), voiceSha256=qa.digest(master))
            if slot == "C":
                info["storyGoals"] = [dict(id="secreto", start=10, end=30)]
            qa.save(path.parent / "report.json", info)
            paths.append(path)
        return paths

    def test_pair_requires_verified_v4_and_matching_style_versions(self):
        direct, historical, current = self.comparison_fixtures()
        with self.assertRaisesRegex(ValueError, "aprobación"):
            qa.compare(self.root, [direct, current], False, False)
        file = current.parent / "report.json"
        info = qa.read(file)
        del info["storyGoals"]
        qa.save(file, dict(info, reviewPolicy=4))
        with mock.patch.object(qa, "verified_delivery", return_value=(current,)):
            self.assertEqual(qa.compare(self.root, [direct, current], False, False)["state"], "ready")
            self.assertEqual(qa.compare(self.root, [direct, historical, current], False, False, True)["state"], "ready")
            file = direct.parents[3] / "data/style-pack/manifest.json"
            qa.save(file, dict(qa.read(file), version=2))
            with self.assertRaisesRegex(ValueError, "versión"):
                qa.compare(self.root, [direct, current], False, False)

    def test_comparison_rejects_unfair_or_unsafe_cuts(self):
        paths = self.comparison_fixtures()
        for name in ("data/script.txt", "source/master.wav"):
            file = paths[0].parents[3] / name
            data = file.read_bytes()
            file.write_text("Otra versión")
            with (mock.patch.object(qa, "verified_delivery", return_value=(paths[2],)),
                  self.assertRaisesRegex(ValueError, "guion|Voz")):
                qa.compare(self.root, paths, False, False)
            file.write_bytes(data)
        with self.assertRaisesRegex(ValueError, "work/reviews"):
            qa.comparison_source(self.root / "outside.mp4", "A")
        paths[0].unlink()
        paths[0].symlink_to(paths[1])
        with self.assertRaisesRegex(ValueError, "enlace"):
            qa.comparison_source(paths[0], "A")

    def test_archived_comparison_does_not_shorten_a_longer_original(self):
        paths = self.comparison_fixtures()
        for i, candidate in enumerate(paths):
            file = candidate.parent / "report.json"
            qa.save(file, dict(qa.read(file), frames=6558))
            target = candidate.parent.with_name(candidate.parent.name.replace("-1800", "-6558"))
            candidate.parent.rename(target)
            paths[i] = target / candidate.name
        with mock.patch.object(qa, "verified_delivery", return_value=(paths[2],)):
            report = qa.compare(self.root, paths, False, True)
        self.assertEqual(report["state"], "pending")
        self.assertEqual(report["seconds"], 218.6)
        self.assertFalse(report["inAcceptanceRange"])

    def test_blind_comparison_isolated_evidence_and_read_only_recheck(self):
        paths = self.comparison_fixtures()
        seen = []

        async def worker(prompt, schema, role, kind, task, session, **options):
            self.assertNotIn("secreto", prompt)
            self.assertNotIn("relieve", prompt)
            self.assertEqual(kind, "fabrica_auditor_caged")
            self.assertIsNone(session)
            folder = options["audit_dir"]
            self.assertEqual(list(folder.iterdir()), [folder / "candidate.mp4"])
            self.assertEqual(options["videos"], {"Episode": folder / "candidate.mp4"})
            schema_visual = schema is qa.review.VISUAL
            self.assertEqual(options["video_mode"], "visual" if schema_visual else "coverage")
            seen.append(folder)
            sample = dict(video="Episode", sha256=qa.digest(folder / "candidate.mp4"),
                          frames=60, start=0, end=60, audio=not schema_visual, fps=1)
            result = dict(videoReads=[sample], passages=[])
            for i in range(6):
                row = dict(at=i * 10 + 1, unclear=i == 0)
                if schema_visual:
                    row.update(action=f"Acción vista {i}", consequence=f"Cambio observado {i}")
                else:
                    row["meaning"] = f"Interpretación observada {i}"
                result["passages"].append(row)
            if not schema_visual:
                result.update(takeaway="La pérdida", cause="Sube el coste", consequence="Cae el margen",
                              ending="Se corrige", confusion="Ninguna",
                              moments=[dict(at=t, action=f"Acción de {t}", sound="Ruido de caja")
                                       for t in [1, 21, 41]],
                              scores={k: dict(at=1, value=3, evidence=f"Observación de {k}") for k in qa.METRICS})
            return result, f"anon-{len(seen)}"

        async def evaluate(sources):
            runtime = mock.Mock(spec=["run_worker"], run_worker=worker)
            return dict(model="simulado", observations=await qa.blind_scores(runtime, sources))

        with (mock.patch.object(qa, "verified_delivery", return_value=(paths[2],)),
              mock.patch.object(qa, "evaluate", side_effect=evaluate) as run):
            self.assertEqual(qa.compare(self.root, paths, False, False)["state"], "ready")
            self.assertEqual(qa.compare(self.root, paths, False, True)["state"], "pending")
            self.assertFalse((self.root / ".acceptance").exists())
            run.assert_not_called()
            result = qa.compare(self.root, paths, True, False)
            self.assertEqual(len(set(seen)), 6)
            self.assertTrue(all(not folder.exists() for folder in seen))
            self.assertEqual(result["summary"]["C"]["unclearIntervals"], {"visual": 1, "audiovisual": 1})
            self.assertEqual(result["state"], "evaluated")
            self.assertEqual(qa.compare(self.root, paths, False, True), result)
            run.assert_awaited_once()
            path = Path(result["file"])
            report = qa.read(path)
            report["observations"]["A"]["visual"]["videoReads"][0]["audio"] = True
            qa.save(path, report)
            with self.assertRaisesRegex(ValueError, "contaminada"):
                qa.compare(self.root, paths, False, True)
            info = paths[2].parent / "report.json"
            current = qa.read(info)
            del current["storyGoals"]
            qa.save(info, dict(current, reviewPolicy=4))
            paired = qa.compare(self.root, paths[::2], True, False)
            self.assertEqual(set(paired["summary"]), {"A", "B"})
            self.assertEqual(len(set(seen)), 10)
            self.assertEqual(qa.compare(self.root, paths[::2], False, True), paired)

    def test_stale_result_does_not_count_as_passed(self):
        qa.save(self.root / ".acceptance/dada60.json", dict(sha256="obsolete"))
        qa.save(self.job / "manifest.json", dict(episodeId="demo", render=dict(status="ready")))
        summary = qa.report_matrix(self.root, ["dada60"])
        self.assertEqual(summary["verified"], 0)
        self.assertEqual(summary["cases"][0]["state"], "invalid")

    def test_manual_script_does_not_require_promoting_an_unapproved_style(self):
        case = "manual120"
        self.assertIn("obsidian-fable", qa.command(self.root, case))
        qa.save(self.root / ".acceptance/free90.json", dict(sha256="candidate"))
        self.assertIn("qa-libertad", qa.command(self.root, case))
        job = qa.project(self.root, case)
        qa.save(job / "work/workflow-request.json",
                dict(style="obsidian-fable", requestId="qa2-manual120", minutes=2))
        self.assertEqual(qa.case_style(self.root, case), "obsidian-fable")
        self.assertIn("resume", qa.command(self.root, case))

    def test_verified_delivery_skips_generation(self):
        with (
            mock.patch.object(qa, "delivered", return_value=dict(seconds=61, sha256="verified")),
            mock.patch.object(qa.subprocess, "Popen") as proc,
            contextlib.redirect_stdout(io.StringIO()),
        ):
            qa.run_case(self.root, {}, "dada60", None, True)
            proc.assert_not_called()
        self.assertEqual(qa.read(self.root / ".acceptance/dada60.json")["seconds"], 61)

    def test_interruption_waits_for_signal_cleanup_and_blocks_hash_drift(self):
        case = "dada180"
        job = qa.project(self.root, case)
        ep = self.root / "episodes/demo"
        ep.mkdir(parents=True)
        marker = self.root / ".acceptance/interrupted-180.json"
        qa.save(job / "manifest.json", dict(episodeId="demo"))
        qa.save(job / "work/workflow-request.json", dict(style="dada", requestId="qa2-dada180", minutes=3))
        events = job / "work/workflow-events.jsonl"
        qa.save(ep / "data/technical.json", {})
        qa.save(ep / "data/style-pack/manifest.json", dict(id="dada"))
        (ep / "data/script.txt").write_text("Viaje.")
        (ep / "source").mkdir()
        wav = ep / "source/master.wav"
        wav.write_bytes(b"voice")
        qa.save(ep / "data/voice-clock.json", dict(source=dict(durationMs=180000, sha256=qa.digest(wav))))
        spec = ep / "data/editorial.json"
        qa.save(spec, dict(version=2))
        key = qa.fingerprint(ep, ep / "data")
        controller = ep / "work/production.json"
        qa.save(controller, dict(stage="inspect", cut="episode", inputs=key))
        candidate = ep / f"work/reviews/episode-{key}-0-5400/candidate.mp4"
        candidate.parent.mkdir(parents=True)
        candidate.write_bytes(b"test movie")
        qa.save(candidate.parent / "report.json", dict(inputs=key, cut="episode", firstFrame=0,
                frames=5400, width=1080, height=1920, reviewPolicy=4, sha256=qa.digest(candidate),
                voiceSha256=qa.digest(wav)))
        fake = """import json,signal,time,sys
from pathlib import Path
log=Path(sys.argv[1])
def emit(**info):
    with log.open("a") as stream:
        print(json.dumps(info,ensure_ascii=False), file=stream)
def stop(*args):
    emit(event='run_end',code='WORKFLOW_INTERRUPTED',runId='test')
    sys.exit(130)
signal.signal(signal.SIGINT,stop)
emit(event='phase',phase='5. Revisión audiovisual')
time.sleep(5)
"""
        # Keep the real npm/Node signal boundary, but the detached process only emits two test events.
        qa.save(self.root / "package.json", {"scripts": {"fabrica": "node fake.cjs"}})
        (self.root / "runner.py").write_text(fake)
        (self.root / "fake.cjs").write_text("""
const child = require('node:child_process').spawn('python3',['-B','runner.py',process.argv[2]],{detached:true});
process.once('SIGINT', () => process.kill(-child.pid,'SIGINT'));
child.once('exit', code => process.exitCode=code);
""")
        with mock.patch.object(qa, "ROOT", self.root):
            qa.interrupt_at_review(
                self.root,
                job,
                ["npm", "run", "--silent", "fabrica", "--", str(events)],
                os.environ.copy(),
                marker,
            )
        self.assertEqual(qa.read(marker)["hashes"]["candidate"], qa.digest(candidate))
        qa.verify_interruption(self.root, job, qa.read(marker), "cambió")
        qa.save(spec, dict(version=2, copy="cambio"))
        with (
            mock.patch.object(qa.subprocess, "Popen") as proc,
            contextlib.redirect_stdout(io.StringIO()),
        ):
            with self.assertRaisesRegex(ValueError, "montaje interrumpido"):
                qa.run_case(self.root, {}, case, None, True)
            proc.assert_not_called()
        # A correction after the next run may update the live edit, not the interrupted evidence.
        with events.open("a") as log:
            log.write(json.dumps(dict(event="run_start", runId="resumed")) + "\n")
        controller.unlink()
        qa.verify_interruption(self.root, job, qa.read(marker), "cambió")
        candidate.write_bytes(b"replaced")
        with self.assertRaisesRegex(ValueError, "expediente"):
            qa.verify_interruption(self.root, job, qa.read(marker), "cambió")

    def test_retake_after_interruption_keeps_the_previous_cut_verifiable(self):
        job = qa.project(self.root, "dada180")
        old = self.root / "episodes/old"
        new = self.root / "episodes/new"
        (old / "source").mkdir(parents=True)
        (new / "data").mkdir(parents=True)
        wav = old / "source/master.wav"
        wav.write_bytes(b"sealed")
        script = new / "data/script.txt"
        script.write_text("El último libro")
        before = dict(script=qa.digest(script), voice=qa.digest(wav))
        marker = dict(episode="old", hashes=before)
        manifest = dict(episodeId="new", episodeHistory=[dict(episodeId="old")],
                        voiceRepair=dict(previousEpisodeId="old", sourceSha256=before["voice"]))
        qa.save(job / "manifest.json", manifest)
        with mock.patch.object(qa, "checkpoint", return_value=before) as verify:
            qa.verify_interruption(self.root, job, marker, "alterado")
            verify.assert_called_once_with(old)
            (new / "source").mkdir()
            (new / "source/master.wav").write_bytes(b"revised")
            qa.verify_interruption(self.root, job, {"hashes": before}, "alterado")
            verify.assert_called_with(old)
            script.write_text("Otro guion")
            with self.assertRaisesRegex(ValueError, "alterado"):
                qa.verify_interruption(self.root, job, marker, "alterado")
            script.write_text("El último libro")
            wav.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "alterado"):
                qa.verify_interruption(self.root, job, marker, "alterado")
            wav.write_bytes(b"sealed")
            qa.save(job / "manifest.json", dict(manifest, episodeHistory=[]))
            with self.assertRaisesRegex(ValueError, "alterado"):
                qa.verify_interruption(self.root, job, marker, "alterado")

    def test_style_validation_uses_an_isolated_library_and_empty_project_tree(self):
        with mock.patch.object(qa, "ROOT", self.root):
            source = self.root / "library/editorial/visual-styles"
            style = source / "qa-libertad"
            style.mkdir(parents=True)
            (style / "guide.md").write_text("Papel")
            qa.save(style / "style.json", dict(id="qa-libertad", name="Papel"))
            for name in ("preview", "preview-middle", "preview-end"):
                (style / (name + ".mp4")).write_bytes(name.encode())
        checksum = subprocess.check_output(
            [
                "node",
                "-e",
                "console.log(require('./packages/core/style-package.cjs').fingerprint(process.argv[1]).sha256)",
                str(style),
            ],
            cwd=qa.ROOT,
            text=True,
        ).strip()
        qa.save(
            source / "registry.json",
            dict(
                styles=[
                    dict(
                        id="qa-libertad",
                        name="Papel",
                        status="approved",
                        sourceHash="verified",
                        sha256=checksum,
                    )
                ]
            ),
        )
        with mock.patch.object(qa, "ROOT", self.root):
            env = qa.environment(self.root / "projects/qa-test", True)
        self.assertNotEqual(Path(env["FABRICA_LIBRARY_ROOT"]), self.root / "library")
        self.assertTrue(Path(env["VOZ_CIRO_DATA_DIR"]).is_relative_to(env["FABRICA_PROJECTS_ROOT"]))
        qa.prove_independence(env, dict(sha256="verified"))
        (Path(env["FABRICA_LIBRARY_ROOT"]) / "editorial/visual-styles/qa-libertad/guide.md").write_text(
            "Nuevo"
        )
        self.assertEqual((style / "guide.md").read_text(), "Papel")


class ExternalDirectionPair(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.a, self.b = self.root / "first", self.root / "second"
        self.movie = self.install(self.a, "first")
        self.install(self.b, "second")
        probe = mock.patch("media.probe", return_value={"streams": [
            dict(codec_type="video", width=1080, height=1920, nb_frames="60", avg_frame_rate="30/1"),
            dict(codec_type="audio")]})
        self.probe = probe.start()
        self.addCleanup(probe.stop)

    def install(self, installation, name):
        from delivery import episode_sources
        from media import checksum
        from styles import _files, _hash
        job = installation / "projects/proj_wf_123"
        ep = installation / "projects/episodes/slot"
        qa.save(job / "work/workflow-request.json", dict(topic="Tema", presenter=False, delivery="creative",
                                                         style="libre"))
        qa.save(job / "00-guion/brief.json", {})
        qa.save(ep / "data/brief.json", {})
        (job / "00-guion/script-draft.md").write_text("Voz")
        (ep / "data/script.txt").write_text("Voz")
        source = ep / "source/master.wav"
        source.parent.mkdir()
        source.write_bytes(b"fixture")
        voice = qa.digest(source)
        qa.save(ep / "data/voice-clock.json", dict(source=dict(sha256=voice, durationMs=2000)))
        qa.save(ep / "data/technical.json", {})
        qa.save(ep / "data/editorial.json", dict(version=2, entry="scenes/film.py"))
        pack = ep / "data/style-pack"
        qa.save(pack / "style.json", dict(name="Libre"))
        style = dict(id="libre", files=_files(pack))
        qa.save(pack / "manifest.json", dict(**style, sha256=_hash(style)))
        key = checksum(name)
        candidate = ep / f"work/reviews/creative-{key}-0-60/candidate.mp4"
        candidate.parent.mkdir(parents=True)
        candidate.write_bytes(name.encode())
        linked = dict(inputs=key, sha256=qa.digest(candidate), frames=60)
        report = dict(**linked, creative=True, cut="episode", firstFrame=0,
                      width=1080, height=1920, voiceSha256=voice)
        qa.save(candidate.parent / "report.json", dict(**report, checksum=checksum(report)))
        qa.save(job / "manifest.json", dict(episodeId=ep.name, preview=dict(**linked, status="ready",
            episodeId=ep.name, file=str(candidate.relative_to(installation)), sources=episode_sources(ep))))
        return candidate

    def test_both_input_forms_use_only_registered_copies_and_store_outside_studio(self):
        out = io.StringIO()
        with (mock.patch.object(qa, "ROOT", self.root), contextlib.redirect_stdout(out),
              mock.patch.object(qa, "pair_reading", side_effect=AssertionError("No se inicia una lectura"))):
            qa.main(["--direction-pair", str(self.movie), str(self.b), "--dry-run"])
        plan = json.loads(out.getvalue())
        self.assertEqual(plan["state"], "planned")
        self.assertTrue(Path(plan["file"]).is_relative_to(self.root / ".runtime"))
        self.assertFalse((self.root / "projects").exists())
        self.assertFalse((self.root / ".runtime").exists())
        self.assertEqual(self.probe.call_count, 2)
        self.assertTrue(all(call.args[0].name == "candidate.mp4" for call in self.probe.call_args_list))

    def test_samples_always_need_evidence_even_under_a_historical_control_name(self):
        sample = self.root / "controls/minimal/work/sample.mp4"
        sample.parent.mkdir(parents=True)
        sample.write_bytes(b"dummy")
        self.probe.return_value["format"] = {"duration": "2"}
        with self.assertRaisesRegex(ValueError, "recibo de desarrollo"):
            qa.creative_source(sample)

    def test_rejects_mismatched_inputs_linked_or_out_of_scope_files_before_a_reading(self):
        report = self.movie.parent / "report.json"
        original = qa.read(report)
        qa.save(report, dict(original, firstFrame=7))
        with self.assertRaisesRegex(ValueError, "Informe"):
            qa.direction_source(self.a)
        qa.save(report, original)
        (self.movie.parents[3] / "data/style-pack/style.json").write_text("{}")
        with self.assertRaisesRegex(ValueError, "fuentes"):
            qa.direction_source(self.a)
        link = self.root / "link"
        link.symlink_to(self.b)
        with self.assertRaisesRegex(ValueError, "enlaces"):
            qa.direction_source(link)
        metadata = self.b / "projects/proj_wf_123/manifest.json"
        altered = qa.read(metadata)
        altered["preview"]["file"] = "outside.mp4"
        qa.save(metadata, altered)
        with self.assertRaisesRegex(ValueError, "registrado"):
            qa.direction_source(self.b)
        self.probe.assert_not_called()


class DirectionPair(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.sources = []
        for key in ("control", "candidate"):
            movie = self.root / key
            movie.write_bytes(key.encode())
            self.sources.append((movie, dict(sha256=qa.digest(movie), voice="v", clock="c", script="s", style="id",
                                             firstFrame=0, frames=60, width=1080, height=1920, briefKey="x")))
        mocked = mock.patch.object(qa, "direction_source", side_effect=lambda index: self.sources[index])
        mocked.start()
        self.addCleanup(mocked.stop)

    def reading(self, order, vote, *, silent, reviewer):
        cuts, reads = {}, []
        for label, i in order.items():
            cuts[label] = dict(relato="Se desplaza una bola", dudas="", scores=dict.fromkeys(qa.ART_METRICS, 3),
                               moments=[dict(at=.25, observation="Cae el peso"), dict(at=1, observation="Gira el eje")])
            reads.append(dict(video=label, frames=8, fps=4, resolution=360, start=0, end=2, audio=not silent,
                              sha256=self.sources[i][1]["sha256"]))
        return dict(order=order, preferred=vote, reason="Acción clara", conflicting=False, cuts=cuts,
                    reviewer=reviewer, silent=silent, videoReads=reads)

    def test_blind_copies_detect_changes_before_review(self):
        self.sources[0][0].write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Cambió la copia"):
            qa.blind_copies(self.root, self.sources, ("CorteA", "CorteB"))

    async def test_readers_share_setup_and_reuse_saved_results_offline(self):
        import codex_adapter
        labels = {"CorteA": 0, "CorteB": 1}
        answers = [self.reading(labels, "CorteB", silent=s, reviewer=str(s)) for s in (True, False)]
        adapter = mock.Mock(doctor=mock.AsyncMock(return_value=dict(
            available=True, authenticated=True, vision=True, audio=True, video=True, audit=True,
            effort="low", model="test")), close=mock.AsyncMock())
        with (mock.patch.object(codex_adapter, "Adapter", return_value=adapter) as create,
              mock.patch.object(qa, "pair_reading", side_effect=answers) as reader):
            result = await qa.compare_direction(self.root, [0, 1], execute=True)
            replay = await qa.compare_direction(self.root, [0, 1], report=True)
        self.assertEqual(result, replay)
        self.assertEqual(result["preferred"], 1)
        self.assertEqual(reader.await_count, 2)
        create.assert_called_once()
        adapter.close.assert_awaited_once()

    async def test_anonymous_order_and_both_modalities_are_required(self):
        plan = await qa.compare_direction(self.root, [0, 1])
        self.assertEqual(plan["state"], "planned")
        folder = Path(plan["file"])
        self.assertFalse(folder.exists())
        with self.assertRaisesRegex(ValueError, "Falta una lectura"):
            await qa.compare_direction(self.root, [0, 1], report=True)
        def persist(name, answer):
            qa.save(folder / (name + ".json"), dict(inputs=plan["inputs"], effort="low", answer=answer))
        first = self.reading({"CorteA": 0, "CorteB": 1}, "CorteB", silent=True, reviewer="one")
        second = self.reading({"CorteA": 1, "CorteB": 0}, "CorteA", silent=False, reviewer="two")
        persist("visual", first)
        for vote, expected in (("CorteA", 1), ("CorteB", None), ("empate", None)):
            persist("audiovisual", dict(second, preferred=vote))
            self.assertEqual((await qa.compare_direction(self.root, [0, 1], report=True))["preferred"], expected)
        persist("audiovisual", dict(second, reviewer="one"))
        with self.assertRaisesRegex(ValueError, "repitió"):
            await qa.compare_direction(self.root, [0, 1], report=True)
        first["videoReads"][0]["frames"] -= 1
        persist("visual", first)
        with self.assertRaisesRegex(ValueError, "imágenes"):
            await qa.compare_direction(self.root, [0, 1], report=True)
        first["videoReads"][0]["frames"] += 1
        first["videoReads"][0]["audio"] = True
        persist("visual", first)
        with self.assertRaisesRegex(ValueError, "audio"):
            await qa.compare_direction(self.root, [0, 1], report=True)

    async def test_refuses_different_voices_and_clocks_before_spending(self):
        for field in ("voice", "clock", "alignment", "style", "script", "briefKey"):
            with self.subTest(field=field), mock.patch.dict(self.sources[1][1], {field: "other"}):
                with self.assertRaisesRegex(ValueError, "Voz"):
                    await qa.compare_direction(self.root, [0, 1], execute=True)
