"""Offline tests for the director's presenter decisions and the delivered track."""

import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import AsyncMock, Mock, patch

import media
import presenter
import delivery
import director


def voice(seconds):
    return dict(source=dict(sha256="master", durationMs=seconds * 1000), words=[
        dict(id=f"w{i}", text="palabra." if i % 8 == 7 else "palabra", startMs=i * 500, endMs=(i + 1) * 500)
        for i in range(2 * seconds)
    ])


def select(role, first, last, **opts):
    return dict(role=role, firstWordId=f"w{first}", lastWordId=f"w{last}", **opts)


class Presenter(TestCase):
    def test_compact_script_keeps_all_words_and_anchors_across_reservations(self):
        clock = voice(60)
        clock["pauses"] = [dict(id="respira", afterWord=4, startMs=2000, endMs=2400)]
        for i, word in enumerate(clock["words"]):
            word["text"] = "palabra" + str(i)
        clock["words"][7]["text"] += "?"
        parts = list(presenter.phrase_index(clock))
        self.assertTrue(parts[0].startswith("w0–w3@0–2000"))
        self.assertTrue(parts[1].startswith("w4–w7@2000–4000"))
        prompt = presenter.selection_prompt(clock, compact=True)
        self.assertIn("data/voice-clock.json", prompt)
        self.assertIn("palabra119", prompt)
        self.assertLess(len(prompt), len(presenter.selection_prompt(clock)))

    def test_reserved_audio_interrupts_broad_selection_and_keeps_directed_path(self):
        clock = voice(8)
        clock["source"]["durationMs"] = 62000
        clock["pauses"] = [
            dict(id="inicio", afterWord=0, startMs=0, endMs=16000),
            dict(id="prueba", afterWord=8, startMs=20000, endMs=40000),
            dict(id="salida", afterWord=16, startMs=44000, endMs=62000),
        ]
        for i, word in enumerate(clock["words"]):
            offset = 16000 if i < 8 else 36000
            word["startMs"] += offset
            word["endMs"] += offset
        path = [dict(atMs=0, x=540, y=540, scale=1), dict(atMs=43000, x=240, y=860, scale=.7)]
        selected = select("inset", 0, 15, path=path, mode="bust", acting="Look ahead.", handoff="Ver el resultado.")
        rows = presenter.schedule(clock, [selected])
        self.assertEqual([(r["id"], r["firstWordId"], r["lastWordId"], r["startMs"], r["endMs"]) for r in rows],
                         [("ciro-1", "w0", "w7", 16000, 20000), ("ciro-2", "w8", "w15", 40000, 44000)])
        for row in rows:
            self.assertEqual(row["path"], path)
            self.assertEqual(row["direction"]["acting"], selected["acting"])
            self.assertEqual(row["handoff"], selected["handoff"])
        for word in clock["words"]:
            word["text"] = "continúa"
        only, = presenter.schedule(clock, [], free=True)
        self.assertEqual((only["startMs"], only["endMs"]), (16000, 20000))
        prompt = presenter.selection_prompt(clock, audiovisual=True)
        self.assertIn("prueba 20000–40000 ms", prompt)
        self.assertIn("data/brief.json", prompt)

    def test_directed_middle_take_has_no_forced_bookends_or_camera_limits(self):
        path = [dict(atMs=5000, x=-300, y=10, scale=.25), dict(atMs=9650, x=1000, y=150, scale=2.5)]
        decision = select("inset", 10, 19, path=path, mode="full", acting="Turn.", integrateBackground=True)
        row, = presenter.schedule(voice(20), [decision])
        self.assertEqual((row["startMs"], row["endMs"]), (5000, 10000))
        self.assertEqual(row["path"], path)
        self.assertNotIn("side", row)
        self.assertTrue(row["integrateBackground"])
        self.assertEqual(row["direction"]["acting"], "Turn.")
        for role, mode in (("hook", "circle"), ("closing", "bust")):
            row, = presenter.schedule(voice(20), [dict(decision, role=role, mode=mode)])
            self.assertEqual((row["role"], row["mode"]), (role, mode))
            self.assertNotIn("integrateBackground", row)

    def test_bust_bottom_follows_scale_preserving_entrances_and_scene_support(self):
        clock = voice(10)
        path = [
            dict(atMs=0, x=-300, y=2300, scale=1),
            dict(atMs=700, x=813, y=1310, scale=1.05),
            dict(atMs=2500, x=269, y=1315, scale=1.08),
            dict(atMs=3800, x=350, y=2050, scale=.8),
        ]
        choice = select("inset", 0, 7, mode="bust", path=path, bustAnchor="bottom")
        row, = presenter.schedule(clock, [choice])
        self.assertEqual(row["bustAnchor"], "bottom")
        self.assertEqual(row["path"][::3], path[::3])
        for point, original in zip(row["path"][1:3], path[1:3]):
            self.assertAlmostEqual(point["y"] + 345 * point["scale"], 1920)
            self.assertEqual(dict(point, y=original["y"]), original)
        self.assertEqual(path[1]["y"], 1310)
        scene, = presenter.schedule(clock, [dict(choice, bustAnchor="scene", handoff="Tras el timón.")])
        self.assertEqual(scene["path"], path)
        missing, = presenter.schedule(clock, [dict(choice, bustAnchor="scene", handoff="  ")])
        self.assertEqual(missing["path"], row["path"])
        self.assertEqual(missing["bustAnchor"], "bottom")
        full, = presenter.schedule(clock, [dict(choice, mode="full")])
        self.assertNotIn("bustAnchor", full)
        self.assertEqual(full["path"], path)
        with self.assertRaisesRegex(ValueError, "Apoyo"):
            presenter.schedule(clock, [dict(choice, bustAnchor="other")])

    def test_bust_support_also_applies_to_late_layout_and_keeps_legacy_geometry(self):
        with TemporaryDirectory() as tmp:
            ep = Path(tmp).resolve()
            media.save(ep / "data/brief.json", dict(presenter=True))
            clock = voice(5)
            path = [dict(atMs=0, x=500, y=1170, scale=1)]
            selected = select("inset", 0, 7, mode="bust", path=path, bustAnchor="bottom")
            row, = presenter.schedule(clock, [selected])
            sources = {"assets/ciro.mp4": "original", "assets/ciro-test.webm": "matte"}
            row.update(status="ready", matte="assets/ciro-test.webm", matteSha256="matte")
            plan = dict(appearances=[row], version=1, montageSha256="original", voiceSha256="master", durationMs=5000)
            override = [dict(atMs=0, x=800, y=1200, scale=1.2)]
            def placed():
                item, = media.presenter_props(ep, clock, sources, 0, 150, plan, layout={row["id"]: override})
                return item["path"]
            self.assertEqual(placed(), [dict(override[0], y=1506)])
            self.assertEqual(override[0]["y"], 1200)
            del row["bustAnchor"]
            self.assertEqual(placed(), override)
            row.update(mode="circle", bustAnchor="bottom", requestedMode="bust")
            self.assertEqual(placed(), override)

    def test_missing_selection_recovers_only_one_real_phrase_and_invalid_paths_fail(self):
        clock = voice(20)
        self.assertEqual(presenter.SELECTION["properties"]["appearances"]["minItems"], 1)
        for choices in ([], [select("closing", 50, 59)]):
            row, = presenter.schedule(clock, choices, free=True)
            self.assertEqual((row["firstWordId"], row["lastWordId"]), ("w0", "w7"))
        pose = dict(atMs=237, x=0, y=20, scale=1)
        for path in ([], [pose, pose], [dict(pose, x=float("nan"))], [dict(pose, scale=0)],
                     [dict(pose, atMs=20001)], [dict(pose, y=True)]):
            with self.subTest(path=path), self.assertRaises(ValueError):
                presenter.schedule(clock, [select("inset", 1, 2, path=path, mode="circle")])

    def test_depth_is_a_local_choice_for_each_full_shot(self):
        selections = [
            select("hook", 0, 7, acting="Raise a hand.", handoff="Viene en movimiento.", integrateBackground=True),
            select("inset", 16, 23, mode="circle", integrateBackground=True),
            select("closing", 32, 39, handoff="Conservar la imagen.", integrateBackground=False),
        ]
        rows = presenter.schedule(voice(20), selections)
        self.assertEqual([r["mode"] for r in rows], ["full", "circle", "full"])
        self.assertEqual([r.get("integrateBackground", False) for r in rows], [True, False, False])
        self.assertEqual(rows[0]["direction"], {"acting": "Raise a hand.", "alternative": ""})
        self.assertEqual(rows[-1]["handoff"], "Conservar la imagen.")
        selections[-1]["integrateBackground"] = True
        self.assertTrue(presenter.schedule(voice(20), selections)[-1]["integrateBackground"])
        self.assertNotIn("integrateBackground", presenter.schedule(voice(20), [])[0])

    def test_full_matte_is_checked_on_resume_and_opaque_fallback_does_not_lose_ciro(self):
        with TemporaryDirectory() as folder:
            ep = Path(folder).resolve()
            (ep / "assets").mkdir()
            src = ep / "assets/ciro.mp4"
            src.write_bytes(b"montage")
            matte = "assets/ciro-test.webm"
            row, = presenter.schedule(voice(4), [select("hook", 0, 7, integrateBackground=True)])
            row["status"] = "ready"
            plan = dict(appearances=[row], montageSha256=media.digest(src))
            self.assertFalse(presenter.complete(ep, plan))
            (ep / matte).write_bytes(b"matte")
            row.update(matte=matte, matteSha256=media.digest(ep / matte))
            self.assertTrue(presenter.complete(ep, plan))
            self.assertTrue(presenter.summarize(plan)["appearances"][0]["backgroundIntegrated"])
            (ep / matte).write_bytes(b"changed")
            self.assertFalse(presenter.complete(ep, plan))
            (ep / matte).unlink()
            self.assertFalse(presenter.complete(ep, plan))
            del row["matte"], row["matteSha256"]
            row["fallbackReason"] = "MATTE_UNAVAILABLE"
            self.assertTrue(presenter.complete(ep, plan))
            plan["performance"] = dict(status="fallback", viewed=[], unread=[row["id"]])
            report = presenter.summarize(plan)
            self.assertEqual(report["performance"], plan["performance"])
            self.assertEqual(report["missing"], [])
            take, = report["appearances"]
            self.assertEqual((take["mode"], take["fallbackReason"]), ("full", "MATTE_UNAVAILABLE"))
            self.assertTrue(take["integrateBackground"])
            self.assertFalse(take["backgroundIntegrated"])

    def test_question_ends_before_unfinished_next_clause(self):
        clock = voice(36)
        for word, text in zip(clock["words"], "A ver, ¿cuántas monedas escuchas caer? GPT seis punto tres Astra,".split()):
            word["text"] = text
        row = presenter.schedule(clock, [select("hook", 0, 10, acting="Curious look.", handoff="Oír golpes")])[0]
        self.assertEqual((row["lastWordId"], row["endMs"]), ("w5", 3000))
        self.assertEqual(row["direction"]["acting"], "Curious look.")
        self.assertEqual(row["handoff"], "Oír golpes")
        short = voice(5)
        short["words"][1]["text"] = "¿Sabías?"
        self.assertEqual(presenter.schedule(short, [select("hook", 0, 1)])[0]["endMs"], 1000)

    def test_optional_support_shots_respect_exclusions_and_preserve_assets(self):
        with TemporaryDirectory() as folder:
            ep = Path(folder).resolve()
            clip = ep / "assets/flow-escala.mp4"
            clip.parent.mkdir()
            clip.write_bytes(b"cine")
            runtime = SimpleNamespace(reuse_media=True, project_id="fixture", note=Mock())
            cli = AsyncMock(return_value={"data": dict(ok=True, file="assets/flow-escala.mp4", sha256=media.digest(clip))})
            def request(enabled, name="escala", text="Un plano"):
                media.save(ep / "work/flow-requests.json", [dict(id=name, prompt=text, durationSec=5)])
                return asyncio.run(director.support_shots(runtime, ep, cli, enabled=enabled))
            self.assertEqual(request(True)[1], {})
            runtime.reuse_media = False
            self.assertEqual(request(False)[1], {})
            cli.assert_not_awaited()
            self.assertEqual(request(True)[1], {"Plano_1": clip})
            self.assertEqual(request(True, text="Otro plano")[0]["escala"], "FLOW_SUPPORT_CHANGED")
            cli.assert_awaited_once()
            with self.assertRaises(ValueError):
                request(True, "../video")
            cli.return_value = {"rc": 1, "data": {"error": {"code": "FLOW_RATE_LIMITED"}}}
            self.assertEqual(request(True, "fondo"), ({"fondo": "FLOW_RATE_LIMITED"}, {}))

    def test_short_inset_needs_a_natural_phrase_or_is_skipped(self):
        selected = [select("hook", 0, 4), select("inset", 11, 12, mode="circle"), select("closing", 25, 29)]
        rows = presenter.schedule(voice(15), selected)
        self.assertEqual((rows[1]["firstWordId"], rows[1]["lastWordId"]), ("w8", "w15"))
        blocked = voice(15)
        for word in blocked["words"]:
            word["text"] = "continúa"
        self.assertEqual([row["role"] for row in presenter.schedule(blocked, selected)], ["hook", "closing"])

    def test_probe_uses_master_clock_and_never_calls_the_author(self):
        with TemporaryDirectory() as folder:
            ep = Path(folder).resolve()
            (ep / "scenes").mkdir()
            media.save(ep / "data/voice-clock.json", voice(15))
            runtime = SimpleNamespace(run_worker=AsyncMock())
            plan, _ = asyncio.run(presenter.choose(runtime, ep, None, probe=True))
            self.assertNotIn("fullArt", plan)
            self.assertEqual([item["mode"] for item in plan["appearances"]], ["full", "circle", "full"])
            presenter.prepare_probe(ep)
            self.assertTrue((ep / media.read(ep / "data/editorial.json")["entry"]).is_file())
            presenter.prepare_probe(ep, python=True)
            spec = media.read(ep / "data/editorial.json")
            self.assertEqual(spec, dict(version=2, entry="scenes/film.py"))
            source = (ep / spec["entry"]).read_text()
            self.assertIn("draw(canvas, ctx)", source)
            compile(source, spec["entry"], "exec")
            runtime.run_worker.assert_not_awaited()

    def test_local_mattes_use_matching_montage_and_preserve_circle(self):
        with TemporaryDirectory() as folder:
            ep = Path(folder).resolve()
            stage = ep / "work/staged"
            studio = ep / "studio-data"
            stale = dict(startMs=0, endMs=4000, reason="bookend_visual_body")
            current = dict(startMs=1000, endMs=2000, reason="story_visual_scene")
            context = "data/upstream-context.json"
            media.save(ep / context, dict(mandatoryVisualCoverageWindows=[stale], custom=True))
            media.save(ep / "assets/ciro.mp4", "existing")
            video = dict(fileName="installed.mp4", revision="test",
                         upstreamCoverage=dict(mandatoryVisualCoverageWindows=[current]))
            media.save(studio / "session_meta_test.json", dict(finalVideo=video))
            result = dict(revision="test", montage=dict(fileName="installed.mp4"))
            hook = dict(id="opening", startMs=0, endMs=1000, mode="full", status="ready",
                        integrateBackground=True, fallbackReason="MATTE_UNAVAILABLE")
            circle = dict(id="middle", mode="circle", status="ready", heads=[1])
            plan = dict(appearances=[hook, circle], montageSha256=media.digest(ep / "assets/ciro.mp4"))
            runtime = SimpleNamespace(episode_dir=ep, projects=ep, note=Mock())

            def segment(source, directory, row):
                self.assertEqual(media.read(stage / context)["mandatoryVisualCoverageWindows"], [current])
                file = directory / "transparent.webm"
                file.write_bytes(b"cutout")
                return file

            with patch.dict(presenter.os.environ, VOZ_CIRO_DATA_DIR=str(studio)), \
                    patch.object(media, "_presenter_cutout", side_effect=segment) as cut, \
                    patch.object(media, "run", side_effect=AssertionError("unexpected reprocessing")):
                asyncio.run(presenter.finish_track(runtime, stage, plan, result, local_only=True))
                cut.assert_called_once()
            self.assertEqual(circle["heads"], [1])
            self.assertNotIn("fallbackReason", hook)
            self.assertEqual(media.read(ep / context)["mandatoryVisualCoverageWindows"], [stale])
            with delivery.replace_presenter(ep, stage):
                self.assertEqual(media.read(ep / context), dict(custom=True, mandatoryVisualCoverageWindows=[current]))

    def test_older_metadata_only_removes_confirmed_intervals(self):
        with TemporaryDirectory() as folder:
            ep = Path(folder).resolve()
            context = "data/upstream-context.json"
            gap = dict(startMs=0, endMs=4000, reason="missing_flow_scene")
            note = dict(startMs=1200, endMs=1400, reason="presenter_hyper_warp")
            media.save(ep / context, dict(mandatoryVisualCoverageWindows=[gap, note]))
            plan = dict(appearances=[dict(startMs=1000, endMs=2000, status="ready"),
                                     dict(startMs=3000, endMs=4000, status="substituted")])
            presenter.stage_coverage(ep, ep / "stage", ep, {}, plan)
            self.assertEqual(media.read(ep / "stage" / context)["mandatoryVisualCoverageWindows"],
                             [dict(gap, endMs=1000), dict(gap, startMs=2000), note])

    def test_samples_and_segmentation_can_progress_together(self):
        with TemporaryDirectory() as folder:
            ep = Path(folder).resolve()
            stage = ep / "work/staged"
            media.save(ep / "studio-data/track.mp4", "existing")
            runtime = SimpleNamespace(episode_dir=ep, projects=ep, note=Mock())
            plan = dict(appearances=[dict(id="a", scenes=[1], mode="full", startMs=0, endMs=1000)])
            result = dict(montage=dict(fileName="track.mp4", scenes=[dict(scene=1, takeId="x")]))
            from threading import Event
            started = Event()

            async def observe(snapshot, source):
                self.assertTrue(await asyncio.to_thread(started.wait, 2))
                self.assertNotIn("matte", snapshot["appearances"][0])

            def segment(ep, track, **kwargs):
                track["appearances"][0]["matte"] = "new"
                started.set()

            with patch.dict(presenter.os.environ, VOZ_CIRO_DATA_DIR=str(ep / "studio-data")), \
                    patch.object(media, "prepare_presenter", side_effect=segment):
                asyncio.run(presenter.finish_track(runtime, stage, plan, result, acting=SimpleNamespace(prepare=observe)))

    def test_failed_recomposition_restores_the_whole_prior_layer(self):
        with TemporaryDirectory() as folder:
            ep = Path(folder).resolve()
            stage = ep / "work/new"
            for name in ("data/presenter.json", "data/upstream-context.json", "assets/ciro.mp4", "work/flow.json"):
                media.save(ep / name, "original")
                media.save(stage / name, "new")
            matte = "assets/ciro-0123456789abcdef0000.webm"
            media.save(stage / matte, "matte")
            with self.assertRaises(RuntimeError):
                with delivery.replace_presenter(ep, stage):
                    self.assertEqual(media.read(ep / "assets/ciro.mp4"), "new")
                    raise RuntimeError("failed render")
            self.assertFalse((ep / matte).exists())
            for name in ("data/presenter.json", "data/upstream-context.json", "assets/ciro.mp4", "work/flow.json"):
                self.assertEqual(media.read(ep / name), "original")

    def test_exact_short_hook_selective_insets_and_closing(self):
        for seconds in (60, 180):
            rows = presenter.schedule(voice(seconds), [
                select("hook", 0, 3, mode="circle", emotion="alegre"),
                select("inset", 60, 65, mode="circle", side="right", scale=1.1),
                select("inset", 23, 37, mode="bust", scale=.85),
                select("inset", 36, 40, mode="bust"),
                select("closing", seconds * 2 - 7, seconds * 2 - 1, mode="circle"),
            ])
            self.assertEqual([r["mode"] for r in rows], ["full", "bust", "circle", "full"])
            self.assertEqual([(r["startMs"], r["endMs"]) for r in rows],
                             [(0, 2000), (11500, 19000), (30000, 33000), (seconds * 1000 - 3500, seconds * 1000)])
            self.assertEqual(rows[0]["emotion"], "alegre")
            self.assertEqual((rows[2]["side"], rows[2]["scale"]), ("right", 1.1))

    def test_short_script_and_out_of_range_decisions(self):
        self.assertEqual(len(presenter.schedule(voice(4), [])), 1)
        rows = presenter.schedule(voice(180), [select("hook", 0, 359), select("inset", 80, 300),
                                               select("closing", 500, 509)])
        self.assertEqual((rows[0]["endMs"], rows[-1]["startMs"]), (4000, 176000))
        self.assertLessEqual(rows[1]["endMs"] - rows[1]["startMs"], 15000)

    def test_skip_only_missing_or_visibly_unsynchronized_takes(self):
        rows = presenter.schedule(voice(60), [select("inset", 44, 50, mode="bust")])
        for r, n in zip(rows, (1, 3, 5)):
            r["scenes"] = [n]
        plan = dict(appearances=rows)
        result = dict(
            montage=dict(fileName="one.mp4", scenes=[dict(scene=n, takeId="take") for n in (1, 3, 5)],
                         missingVideoScenes=[5],
                         omissions=[dict(scene=1, startMs=rows[0]["endMs"], endMs=5555),
                                    dict(scene=3, startMs=24000, endMs=24500)]),
            flowStatus=dict(scenes=[dict(scene=n, status="ready", visualAttempt=dict(recovered=n == 1))
                                    for n in (1, 3, 5)]),
            visualFallbackScenes=[dict(scene=5, code="FLOW_TILE_REJECTED")])
        presenter.apply_coverage(plan, result)
        self.assertEqual(rows[0]["status"], "recovered")
        self.assertEqual(rows[1]["reason"], "FLOW_DIALOGUE_OMISSION")
        self.assertEqual(rows[2]["reason"], "FLOW_TILE_REJECTED")
        self.assertEqual(presenter.summarize(plan)["missing"], ["ciro-2", "ciro-3"])
        with TemporaryDirectory() as folder:
            ep = Path(folder)
            (ep / "assets").mkdir()
            track = ep / "assets/ciro.mp4"
            track.write_bytes(b"checked")
            plan["montageSha256"] = media.digest(track)
            self.assertFalse(presenter.complete(ep, plan))
            self.assertTrue(presenter.complete(ep, plan, allow_partial=True))
            track.write_bytes(b"changed")
            self.assertFalse(presenter.complete(ep, plan, allow_partial=True))

    def test_speed_defects_clip_only_the_visible_edge_and_reset_on_recovery(self):
        for reason, a, b, start, end in [
            ("presenter_hyper_warp", 2081, 2921, 0, 2081),
            ("presenter_slow_motion", 0, 840, 840, 2921),
        ]:
            with self.subTest(reason=reason):
                row = dict(id="ciro-1", scenes=[1], role="hook", mode="full", startMs=0, endMs=2921)
                plan = dict(appearances=[row])
                montage = dict(fileName="one.mp4", scenes=[dict(scene=1, takeId="one")],
                               omissions=[dict(scene=1, startMs=a, endMs=b, reason=reason)])
                presenter.apply_coverage(plan, dict(montage=montage))
                self.assertEqual(row["status"], "ready")
                visible, = media.visible_plan(plan, None)["appearances"]
                self.assertEqual((visible["startMs"], visible["endMs"]), (start, end))
                cuts = {"ciro-1": dict(startMs=320, endMs=2600)}
                cut, = media.visible_plan(plan, cuts)["appearances"]
                self.assertEqual((cut["startMs"], cut["endMs"]), (max(start, 320), min(end, 2600)))
                hidden, = media.visible_plan(plan, {"ciro-1": dict(startMs=a, endMs=b)})["appearances"]
                self.assertEqual(hidden["status"], "substituted")
                self.assertEqual((row["startMs"], row["endMs"], row["status"]), (0, 2921, "ready"))

                montage["omissions"] = []
                presenter.apply_coverage(plan, dict(montage=montage))
                restored, = media.visible_plan(plan, None)["appearances"]
                self.assertEqual((restored["startMs"], restored["endMs"], restored["status"]), (0, 2921, "ready"))

    def test_actual_dialogue_omission_at_the_edge_still_requires_substitution(self):
        row = dict(id="ciro-1", scenes=[1], role="hook", mode="full", startMs=0, endMs=2921)
        montage = dict(fileName="one.mp4", scenes=[dict(scene=1, takeId="one")],
                       omissions=[dict(scene=1, startMs=2081, endMs=2921, reason="puente_omision_flow")])
        presenter.apply_coverage(dict(appearances=[row]), dict(montage=montage))
        self.assertEqual((row["status"], row["reason"]), ("substituted", "FLOW_DIALOGUE_OMISSION"))

    def test_resume_reuses_selection_until_word_timing_changes(self):
        with TemporaryDirectory() as folder:
            ep = Path(folder).resolve()
            clock = voice(60)
            wav = ep / "source/master.wav"
            wav.parent.mkdir()
            wav.write_bytes(b"voice")
            clock["source"]["sha256"] = media.digest(wav)
            media.save(ep / "data/voice-clock.json", clock)
            runtime = SimpleNamespace(run_worker=AsyncMock(return_value=({"appearances": []}, "author")))
            inputs = dict(context="Guion y estilo fijados", refs=["portada"], samples={"Estilo1": "muestra"})
            first, _ = asyncio.run(presenter.choose(runtime, ep, None, **inputs))
            self.assertTrue(first["fullArt"])
            second, who = asyncio.run(presenter.choose(runtime, ep, "resumed"))
            self.assertEqual((second, who), (first, "resumed"))
            legacy = dict(first)
            del legacy["fullArt"]
            media.save(ep / "data/presenter.json", legacy)
            self.assertEqual(asyncio.run(presenter.choose(runtime, ep, "old")), (legacy, "old"))
            runtime.run_worker.assert_awaited_once()
            call = runtime.run_worker.await_args
            self.assertIn(inputs["context"], call.args[0])
            self.assertIn("propósito y el tono del encargo", call.args[0])
            self.assertIn("gesto concreto de manos y cuerpo", call.args[0])
            self.assertIn("fotograma cero", call.args[0])
            self.assertIn("integrateBackground", call.args[0])
            self.assertEqual(call.args[1]["properties"]["appearances"]["items"]["properties"]["integrateBackground"],
                             {"type": "boolean"})
            self.assertNotIn("activa los gráficos", call.args[0])
            self.assertNotIn("cierre resuelve", call.args[0])
            self.assertNotIn("se oiga y vea la respuesta", call.args[0])
            self.assertEqual(call.kwargs["images"], [wav, "portada"])
            self.assertEqual(call.kwargs["videos"], inputs["samples"])
            self.assertEqual(runtime.directed_voice, ("author", media.digest(wav)))
            clock["words"][1]["startMs"] += 42
            media.save(ep / "data/voice-clock.json", clock)
            third, _ = asyncio.run(presenter.choose(runtime, ep, "author", **inputs))
            self.assertNotEqual(first["clockSha256"], third["clockSha256"])
            call = runtime.run_worker.await_args
            self.assertNotIn(inputs["context"], call.args[0])
            self.assertIn("w1@542-", call.args[0])
            self.assertEqual(call.kwargs["images"], [wav])
            self.assertEqual(call.kwargs["videos"], {})

    def test_interrupted_montage_keeps_local_takes_only_for_the_current_partition(self):
        runtime = SimpleNamespace(project_id="local", reuse_media=True)
        plan = dict(partitionSha256="current", appearances=presenter.schedule(voice(60), []))
        plan["appearances"][0]["scenes"] = [1]
        plan["appearances"][1]["scenes"] = [3]
        status = dict(storyPartition=dict(storySha256="current"),
                      scenes=[dict(scene=1, status="ready"), dict(scene=3, status="pending")])
        cli = AsyncMock(side_effect=[dict(data=status), dict(data=dict(fileName="local.mp4",
                        scenes=[dict(scene=1, takeId="one")], missingVideoScenes=[3]))])
        result = asyncio.run(presenter.produce_track(runtime, cli, plan))
        self.assertEqual([c.args[:2] for c in cli.await_args_list], [("flow", "status"), ("montage", "run")])
        presenter.apply_coverage(plan, result)
        self.assertEqual([r["status"] for r in plan["appearances"]], ["ready", "substituted"])
        plan["partitionSha256"] = "changed"
        cli = AsyncMock(return_value=dict(data=status))
        self.assertNotIn("montage", asyncio.run(presenter.produce_track(runtime, cli, plan)))
        cli.assert_awaited_once()

    def test_local_resume_preserves_provider_reason_without_querying_google(self):
        plan = dict(partitionSha256="original", appearances=presenter.schedule(voice(4), []))
        plan["appearances"][0]["scenes"] = [1]
        flow = dict(storyPartition=dict(storySha256="original"), scenes=[dict(scene=1, status="missing_video")],
                    flowBlocker=dict(code="FLOW_RATE_LIMITED"))
        cli = AsyncMock(return_value=dict(data=flow))
        runtime = SimpleNamespace(project_id="local", reuse_media=True)
        result = asyncio.run(presenter.produce_track(runtime, cli, plan))
        presenter.apply_coverage(plan, result)
        self.assertEqual(plan["appearances"][0]["reason"], "FLOW_RATE_LIMITED")
        cli.assert_awaited_once_with("flow", "status", "--project", "local", check=False)

    def test_media_only_never_calls_google_and_protected_voice_errors_propagate(self):
        cli = AsyncMock(return_value={"rc": 1, "data": {"error": {"code": "FLOW_VOICE_INTEGRITY"}}})
        runtime = SimpleNamespace(project_id="project", reuse_media=True, log=Mock())
        plan = dict(appearances=presenter.schedule(voice(5), []))
        result = asyncio.run(presenter.produce_track(runtime, cli, plan))
        cli.assert_not_awaited()
        presenter.apply_coverage(plan, result)
        self.assertEqual(plan["appearances"][0]["reason"], "MEDIA_REUSE_ONLY")
        runtime.reuse_media = False
        with self.assertRaisesRegex(ValueError, "voz"):
            asyncio.run(presenter.produce_track(runtime, cli, plan))
        self.assertEqual([call.args[:2] for call in cli.await_args_list], [("flow", "collect"), ("flow", "run")])
