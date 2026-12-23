"""Focused rehearsal, restoration and per-session accounting without a model."""
import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / p) for p in ("packages/production", "scripts/workflows")]
import delivery
import direction
import rehearsal
from video_access import VideoAccessError
import workflow_metrics
from media import checksum, digest, read, save


def explanation():
    words = [dict(text=text, startMs=start, endMs=end) for text, start, end in (
        ("¿Qué", 0, 1000), ("pasa?", 1000, 2500), ("Obsérvalo.", 3200, 5500),
        ("Gira.", 9000, 10000), ("El", 11000, 12500), ("fluido", 12600, 15000),
        ("disminuye.", 15300, 16000), ("Mira.", 18500, 19000),
        ("Final", 19500, 22000), ("aquí.", 22300, 23500))]
    beats = [dict(id=key, afterWord=i, after=words[i-1]["text"], durationMs=0)
             for key, i in (("bridge", 3), ("cause", 4), ("effect", 7))]
    return (dict(source=dict(durationMs=24000), words=words),
            dict(narrativeMode="explanation", storyBeats=beats,
                 narrativeBasis=dict(payoff="El fluido disminuye.")))


class Windows(unittest.TestCase):
    def test_explanation_follows_bridge_demo_payoff_and_visible_presenter(self):
        clock, brief = explanation()
        plan = dict(appearances=[
            dict(id="a", startMs=0, endMs=4000, status="substituted"),
            dict(id="b", startMs=17000, endMs=21900, status="ready")])
        spec = dict(presenterCuts={"b": dict(startMs=18100, endMs=20600)})
        first, action, last = rehearsal.intervals(clock, brief, spec, {}, plan)["spans"]
        self.assertEqual(first["cues"], {"inicio": [0, 6000], "sustitucion1": [0, 4500]})
        self.assertEqual(action["cues"]["demostracion"], [8500, 16500])
        self.assertEqual(action["cues"]["respuesta"], [11000, 16000])
        self.assertEqual(last["cues"], {"ciro2": [17600, 21100], "cierre": [19000, 24000]})
        self.assertEqual(list(rehearsal.ranges(action, dict(firstFrame=255, frames=240))),
                         [(0, 240, 4), (60, 180, 10)])
        self.assertEqual(plan["appearances"][1]["startMs"], 17000)

    def test_overlapping_explanation_cues_use_legal_video_labels(self):
        clock, brief = explanation()
        brief["storyBeats"][1].update(after="START", afterWord=0)
        plan = dict(appearances=[dict(id=str(i), startMs=i*2000, endMs=(i+1)*2000, status="ready")
                                 for i in range(12)])
        span, = rehearsal.intervals(clock, brief, {}, {}, plan)["spans"]
        self.assertEqual(span["cues"]["demostracion"][0], 0)
        self.assertEqual(len(span["cues"]), 17)
        self.assertLessEqual(len(rehearsal.passage_name(span)), 48)

    def test_overlapping_moments_and_contacts_share_render(self):
        clock = {"source": {"durationMs": 5900}}
        plan = rehearsal.intervals(clock, {}, {}, dict(atMs=2700, contact=True))
        self.assertEqual(len(plan["spans"]), 1)
        span = plan["spans"][0]
        self.assertEqual(set(span["moments"]), {"inicio", "accion", "cierre"})
        self.assertEqual(list(rehearsal.ranges(span, dict(firstFrame=0, frames=177))),
                         [(0, 177, 10), (75, 87, 30)])
        self.assertEqual(rehearsal.intervals({"source": {"durationMs": 210}}, {}, {}, {})["spans"][0]["endMs"], 210)

    def test_focus_uses_real_timings_and_optional_beats(self):
        clock = dict(source=dict(durationMs=30000), words=[dict(text="Aquí.", endMs=13250)])
        brief = dict(storyBeats=[dict(after="Aquí.", id="a")])
        spec = dict(events=[dict(atMs=19200, kind="impact")])
        def pick(**args):
            return rehearsal.intervals(clock, brief, spec, args)
        self.assertEqual(pick(atMs=9100)["atMs"], 9100)
        self.assertEqual(pick(atMs=True)["atMs"], 19200)
        self.assertEqual(pick()["spans"][1]["contactMs"], 19200)
        spec.clear()
        self.assertEqual(pick()["atMs"], 13250)
        clock.update(pauses=[dict(id="a", startMs=13250, endMs=14250)])
        self.assertEqual(pick()["atMs"], 13750)
        brief.clear()
        self.assertEqual(pick()["atMs"], 15000)

    def test_multiple_contacts_share_native_frame_ranges(self):
        plan = rehearsal.intervals(dict(source=dict(durationMs=24000)), {},
                                   dict(events=[dict(kind="impact", atMs=t) for t in (5000, 11900, 12000, 13000)]),
                                   dict(atMs=12000))
        self.assertEqual(len(plan["spans"]), 4)
        first, action = plan["spans"][1:3]
        self.assertEqual((first["startMs"], first["endMs"], first["fps"]), (4800, 5200, 30))
        self.assertEqual(list(rehearsal.ranges(action, dict(firstFrame=300, frames=120))),
                         [(0, 120, 10), (51, 66, 30), (84, 96, 30)])

    def test_rehearsal_follows_the_authored_pause_without_changing_its_cues(self):
        beat = dict(id="puerta", after="Hola.", afterWord=1, durationMs=1270,
                    purpose="Abre la puerta", sound="silence")
        clock = dict(source=dict(durationMs=30000), words=[dict(text="Hola.", endMs=9000)],
                     pauses=[dict(id="puerta", startMs=9000, endMs=10270)])
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "brief.json"
            save(path, dict(storyBeats=[beat]))
            brief = read(path)
            plan = rehearsal.intervals(clock, brief, {}, {})
            self.assertEqual((plan["reason"], plan["atMs"]), ("pause", 9635))
            self.assertEqual(brief["storyBeats"], [beat])
            self.assertNotIn("puerta", str(plan))

    def test_observed_density_and_sha_not_declared_rate(self):
        proof = {"P": (None, dict(frames=120, firstFrame=0, sha256="x"))}
        spans = {"P": dict(fps=10, contactMs=2000)}
        row = dict(video="P", sha256="x", start=0, end=4, frames=40, audio=True, fps=10)
        contact = dict(row, start=1.8, end=2.2, frames=12, fps=30)
        def missing(*rows):
            return [p["fps"] for p in rehearsal.missing(proof, spans, rows)]
        self.assertEqual(missing(row), [30])
        self.assertEqual(missing(row, contact), [])
        self.assertEqual(missing(dict(row, audio=False), contact), [10])
        self.assertEqual(missing(row, dict(contact, sha256="y")), [30])
        self.assertEqual(missing(row, dict(contact, frameTimes=[1.8]*12)), [30])
        self.assertEqual(missing(dict(row, frames=1)), [10,30])

    def test_new_and_legacy_policy_do_not_change_on_resume(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            with patch.dict(os.environ, FABRICA_CREATIVE_REHEARSAL="1"):
                for manual in (False, True):
                    project = root / str(manual)
                    self.assertTrue(direction.select_direction(project, new_project=True, authoring=not manual).rehearsal)
                self.assertFalse(direction.select_direction(root / "old", new_project=False, authoring=False).rehearsal)
                self.assertFalse(direction.select_direction(root / "pub", new_project=True, creative=False).rehearsal)
            with patch.dict(os.environ, FABRICA_CREATIVE_REHEARSAL=""):
                self.assertTrue(direction.select_direction(root / "True", new_project=False, authoring=False).rehearsal)

    def test_context_is_progressive(self):
        kw = dict(brief="", story="", identity="", tools="local", presenter=False, legacy=False,
                  creative=True, reuse=False, recovery="", focused=True)
        original = direction.montage(**kw)
        continued = direction.montage(**kw, continuing=True)
        self.assertIn(direction.kernel(), original)
        self.assertNotIn(direction.kernel(), continued)
        self.assertIn("work/focus.json", continued)
        self.assertNotIn("coverPrompt", continued)
        self.assertIn("unidades", continued)
        for cue in (continued, rehearsal.instructions([], False)):
            self.assertNotRegex(cue.lower(), "pagos|monedas|pedido|balanza|soles")
        self.assertIn("del origen al resultado", continued)
        self.assertIn("solo con lo visible", rehearsal.instructions([], False))
        self.assertIn("Compara la apertura", rehearsal.instructions([], False))
        self.assertIn("1×", continued)


class RehearsalTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.project = Path(tmp.name).resolve()
        self.ep = self.project / "episode"
        self.calls = []
        self.notes = []
        self.renders = 0
        self.inputs = "before"
        self.clock = dict(source=dict(durationMs=24000))
        save(self.ep / "data/voice-clock.json", self.clock)
        self.mock = patch.object(rehearsal, "fingerprint", lambda *_: self.inputs)
        self.mock.start()
        self.addCleanup(self.mock.stop)

    async def render(self, ep, cut, interval, **kwargs):
        self.renders += 1
        a, b = interval
        movie = ep / "work/reviews" / f"excerpt-{self.inputs}-{a*30//1000}-{b*30//1000}" / "candidate.mp4"
        movie.parent.mkdir(parents=True, exist_ok=True)
        movie.write_text("new opening" if a == 0 and self.inputs == "edited" else str(a))
        info = dict(cut=cut, inputs=self.inputs, sha256=digest(movie), firstFrame=a*30//1000, frames=(b-a)*30//1000,
                    width=540, height=960, mix=dict(voiceGain=1))
        save(movie.parent / "report.json", dict(info, checksum=checksum(info)))
        return movie, info

    async def perform(self, observe):
        return await rehearsal.perform(self.ep, self.project, {}, {}, self.render, observe,
                                       lambda kind, **data: self.notes.append(kind), lambda: None)

    async def perform_explanation(self, observe):
        clock, brief = explanation()
        save(self.ep / "data/voice-clock.json", clock)
        return await rehearsal.perform(self.ep, self.project, {}, brief, self.render, observe,
                                       lambda kind, **data: self.notes.append(kind), lambda: None,
                                       guidance="Mi apertura. ")

    def readings(self, videos):
        rows = []
        notes = []
        moments = {"inicio": 3, "demostracion": 10, "accion": 12, "respuesta": 14, "cierre": 22}
        for label, movie in videos.items():
            info = read(movie.parent / "report.json")
            rows.append(dict(video=label, sha256=digest(movie), start=0, end=info["frames"]/30,
                             frames=info["frames"], fps=30, audio=True))
            for name, at in moments.items():
                if name in label:
                    notes.append(dict(video=label, moment=name, at=at-info["firstFrame"]/30,
                                      visible="Hay una pista.", connection="La voz la explica.",
                                      decision="Conservar", unclear=name=="cierre"))
        return dict(videoReads=rows, assessment=notes)

    async def test_changed_opening_is_confirmed_on_current_media_only(self):
        async def observe(prompt, videos):
            self.calls.append(sorted(videos))
            self.assertEqual("Mi apertura" in prompt, len(self.calls)==1)
            self.assertIn("assessment", prompt)
            self.inputs = "edited"
            return self.readings(videos)
        result = await self.perform_explanation(observe)
        self.assertEqual(result["version"], 2)
        self.assertEqual(self.calls[1], ["Pasaje_inicio"])
        self.assertEqual(result["status"], "verified")
        self.assertEqual(result["assessment"], dict(status="recorded", missing=[], unclear=["cierre"]))
        evidence = read(self.project / "work/rehearsal.json")
        self.assertEqual(len(evidence["reads"]), 3)
        self.assertEqual(len(evidence["observations"]), 6)
        self.assertEqual((await self.perform_explanation(observe))["status"], "verified")
        self.assertEqual((len(self.calls), self.renders), (2, 6))

    async def test_unseen_changed_copy_remains_unverified_after_resume(self):
        async def observe(_, videos):
            self.calls.append(sorted(videos))
            self.inputs = "edited"
            if len(self.calls) == 2:
                raise asyncio.CancelledError()
            return self.readings(videos) if len(self.calls) == 1 else {}
        with self.assertRaises(asyncio.CancelledError):
            await self.perform_explanation(observe)
        result = await self.perform_explanation(observe)
        self.assertEqual(result["status"], "unverified")
        self.assertEqual(result["assessment"]["missing"], ["inicio"])
        self.assertEqual([r["video"] for r in result["missing"]], ["Pasaje_inicio"])
        await self.perform_explanation(observe)
        self.assertEqual((len(self.calls), self.renders), (3, 6))

    async def test_access_receipt_is_not_a_director_assessment(self):
        async def observe(_, videos):
            self.inputs = "after"  # changed inputs, byte-identical excerpts
            return dict(videoReads=self.readings(videos)["videoReads"])
        result = await self.perform_explanation(observe)
        self.assertEqual(result["attempts"], 1)
        self.assertEqual(result["status"], "verified")
        self.assertEqual(result["assessment"]["status"], "incomplete")
        self.assertEqual(len(result["assessment"]["missing"]), 5)

    async def test_unchanged_movie_with_a_moved_action_needs_the_new_reading(self):
        # Both four-second actions sit within the same long demonstration clip.
        # Its bytes stay identical, but the dense sampling window moves.
        focus = self.ep / "work/focus.json"
        save(focus, dict(atMs=11700))
        async def observe(prompt, videos):
            self.calls.append(sorted(videos))
            if len(self.calls) == 1:
                self.inputs = "moved"
                save(focus, dict(atMs=12700))
            else:
                self.assertIn("pendientes", prompt)
                self.assertIn("Conserva la edición intacta", prompt)
                self.assertIn("fps=10", prompt)
                self.assertNotIn("Sigue la pista inicial", prompt)
            return self.readings(videos)
        result = await self.perform_explanation(observe)
        self.assertEqual(result["status"], "verified")
        self.assertEqual(self.calls[1], [label for label in self.calls[0] if "accion" in label])
        evidence = read(self.project / "work/rehearsal.json")
        self.assertEqual(len(evidence["reads"]), 3)
        self.assertEqual(evidence["selection"]["spans"][1]["actionMs"], [10700, 14700])

    async def test_explanation_retry_cannot_edit_again(self):
        async def observe(_, videos):
            self.calls.append(videos)
            if len(self.calls) == 2:
                self.inputs = "edited"
            return {}
        with self.assertRaisesRegex(ValueError, "reintento técnico"):
            await self.perform_explanation(observe)

    async def test_only_missing_audio_retried_and_adjustment_preserved(self):
        async def observe(prompt, videos):
            self.calls.append(list(videos))
            self.inputs = "after"
            rows = []
            for k,v in videos.items():
                action = "accion" in k
                rows.append(dict(video=k, sha256=digest(v), start=0, end=4 if action else 3,
                                 frames=40 if action else 12, fps=10 if action else 4,
                                 audio=not action or len(self.calls)>1))
            return dict(videoReads=rows)
        result = await self.perform(observe)
        self.assertEqual(result["status"], "verified")
        self.assertEqual(self.calls[1], ["Pasaje_accion"])
        self.assertEqual(result["after"], "after")
        self.assertEqual(len(read(self.project / "work/rehearsal.json")["reads"]), 4)
        await self.perform(observe)
        self.assertEqual((len(self.calls), self.renders), (2, 3))
        self.inputs = "different-edit"
        await self.perform(observe)
        self.assertEqual(self.renders, 6)

    async def test_unconfirmed_read_is_visible_in_delivery(self):
        async def no_reads(*_):
            return {}
        failed = await self.perform(no_reads)
        self.assertEqual((failed["attempts"], failed["status"]), (2, "unverified"))
        self.assertEqual(len(failed["missing"]), 3)
        exposed = delivery.summary(dict(finalFile="test", sha256="x", inputs="x", frames=720, rehearsal=failed))
        self.assertEqual(exposed["rehearsal"]["status"], "unverified")

    async def test_access_errors_have_one_retry_and_no_replay_on_resume(self):
        async def blocked(prompt, videos):
            self.calls.append(prompt)
            raise VideoAccessError("No se pudo abrir la copia")
        for _ in range(2):
            outcome = await self.perform(blocked)
            self.assertEqual((outcome["status"], len(outcome["missing"])), ("unverified", 3))
        self.assertEqual((len(self.calls), self.renders), (2, 3))
        self.assertIn("pendientes", self.calls[1])
        self.assertEqual(self.notes.count("rehearsal_access_error"), 2)

    async def test_unrelated_workflow_errors_remain_blocking(self):
        async def blocked(*args):
            raise RuntimeError("Voz alterada")
        with self.assertRaisesRegex(RuntimeError, "Voz alterada"):
            await self.perform(blocked)
        self.assertFalse((self.project / "work/rehearsal.json").exists())

    async def test_resume_only_unfinished_read_and_verify_media(self):
        async def observe(_, videos):
            self.calls.append(list(videos))
            if len(self.calls) == 2:
                raise asyncio.CancelledError()
            return dict(videoReads=[dict(video=k, sha256=digest(v), start=0, end=3,
                                         frames=12, fps=4, audio=True)
                                    for k, v in videos.items() if "accion" not in k])
        with self.assertRaises(asyncio.CancelledError):
            await self.perform(observe)
        self.assertEqual((await self.perform(observe))["attempts"], 2)
        self.assertEqual(self.calls[-1], ["Pasaje_accion"])
        self.assertEqual(self.renders, 3)
        next(self.ep.glob("work/reviews/*/candidate.mp4")).write_text("tampered")
        with self.assertRaisesRegex(ValueError, "copia del ensayo"):
            await self.perform(observe)

    async def test_integrity_errors_do_not_become_warnings(self):
        async def mutate(_, videos):
            next(iter(videos.values())).write_text("tampered")
            return {}
        with self.assertRaisesRegex(ValueError, "Cambió el ensayo"):
            await self.perform(mutate)


class Metrics(unittest.TestCase):
    def test_first_playable_excerpt_per_run_excludes_resume_delay_and_prior_session_tokens(self):
        def turn(run, at, name, **kw):
            return dict(event=name, runId=run, phase="film", callId=run,
                        timestamp=f"2026-12-17T00:00:{at:02d}+00:00", **kw)
        def usage(n):
            return dict(inputTokens=10*n, cachedInputTokens=6*n, outputTokens=n, totalTokens=11*n)
        rows = [turn("a", 1, "agent_start"),
                turn("a", 2, "agent_end", sessionId="T", threadTokens=usage(1)),
                turn("a", 5, "rehearsal_excerpt"), turn("a", 7, "rehearsal_excerpt"),
                turn("b", 40, "agent_start"),
                turn("b", 41, "agent_end", sessionId="T", threadTokens=usage(3)),
                turn("b", 42, "rehearsal", cacheHit=True)]
        result = workflow_metrics.report(rows)["firstPreviews"]
        self.assertEqual([(r["elapsedMs"], r["uncachedInputTokens"], r["cacheHit"]) for r in result],
                         [(4000, 4, False), (2000, 8, True)])
        del rows[5]["threadTokens"]
        self.assertIsNone(workflow_metrics.report(rows)["firstPreviews"][1]["uncachedInputTokens"])

    def test_timing_uses_elapsed_intervals_and_includes_image_work(self):
        def event(at, name, **kwargs):
            return dict(event=name, phase="film", timestamp=f"2026-12-17T00:00:{at:02d}+00:00", **kwargs)
        rows = [event(0, "agent_start", callId="a"), event(2, "agent_start", callId="b"),
                event(3, "agent_end", callId="a"), event(4, "agent_end", callId="b"),
                event(5, "render", elapsedMs=3000), event(6, "phase", previousPhase="film", phaseElapsedMs=6000)]
        result = workflow_metrics.report(rows)
        self.assertEqual(result["activeMs"], 6000)
        self.assertEqual(result["operationsMs"], dict(generation=4000, render=3000))
        self.assertEqual(result["stages"]["film"]["generationMs"], 4000)

    def test_one_cumulative_counter_per_session_and_overlapping_times(self):
        def turn(phase, sid, n):
            return dict(event="agent_end", sessionId=sid, phase=phase,
                        model="test", effort="low", sentEffort="low",
                        threadTokens=dict(inputTokens=10*n, cachedInputTokens=6*n, outputTokens=n, totalTokens=11*n))
        rows = [turn("idea", "A", 1), turn("film", "A", 3), turn("film", "B", 2),
                dict(event="agent_end", phase="film", status="failed")]
        result = workflow_metrics.report(rows)
        self.assertEqual(result["callsWithoutUsage"], 1)
        self.assertEqual(result["tokens"]["totalTokens"], 55)
        self.assertEqual(result["tokens"]["uncachedPlusOutput"], 25)
        self.assertEqual(result["stages"]["film"]["outputTokens"], 4)
        self.assertEqual(result["stages"]["film"]["callsWithoutUsage"], 1)
        self.assertEqual(result["stages"]["film"]["models"], result["models"])
        self.assertEqual(result["models"], [dict(model="test", requested="low", sent="low", confirmed=None)])
        self.assertEqual(workflow_metrics.wall_ms([(100, 180), (140, 200), (220, 240)]), 120)
