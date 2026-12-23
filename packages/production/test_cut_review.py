"""End-to-end evidence rules, including isolation of the raw narration."""

import asyncio
from copy import deepcopy
from pathlib import Path
import tempfile
from types import SimpleNamespace
from unittest import TestCase, mock

import director
import media
import review
from test_production import make_note


class CutReview(TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.ep = self.root / "episodes/before"
        self.movie = self.ep / "work/reviews/animatic-test/candidate.mp4"
        self.movie.parent.mkdir(parents=True)
        self.movie.write_bytes(b"render")
        self.sha = media.digest(self.movie)
        self.note = make_note("Animatic", self.sha, 12)
        self.report = dict(sha256=self.sha, frames=360, cut="animatic", lufs=-16,
                           truePeakDbtp=-2, outsideTarget=False, reviewPolicy=3)
        self.proofs = {"Animatic": (self.movie, self.report)}

    def receipt(self, start, end, **values):
        return dict(dict(video="Animatic", sha256=self.sha, start=start, end=end,
                         audio=True, fps=30, frames=round((end-start)*30)), **values)

    def test_reads_starting_halfway_between_frames_preserve_all_neighbours(self):
        for start, end, count in [(57.35, 58.15, 24), (43.85, 44.15, 9), (175.05, 175.5, 14)]:
            stamps = [round(start + i / 30, 3) for i in range(count)]
            for evidence in (dict(receiptOnly=True), dict(frameTimes=stamps)):
                read = self.receipt(start, end, frames=count, **evidence)
                seen = [round(t * 30) for t in review.samples([read], 180)]
                self.assertEqual(seen, list(range(seen[0], seen[0] + count)))
        self.assertEqual(review.frame_index(179.997, 5400), 5399)

    def test_playback_keeps_full_movie_jumps_and_repairs_while_critic_checks_contacts(self):
        self.report["points"] = [
            dict(atMs=5000, kind="impact"), dict(atMs=8000, kind="visual-jump", critical=True),
        ]
        overview = self.receipt(0, 12, fps=2, frames=24)
        jump = self.receipt(7.9, 8.1, receiptOnly=True)
        focus = director.director_proofs(self.proofs)
        with self.assertRaisesRegex(ValueError, "30 FPS"):
            review.require_coverage([overview], focus, detail=True)
        review.require_coverage([overview, jump], focus, detail=True)
        with self.assertRaisesRegex(ValueError, "30 FPS"):
            review.require_coverage([overview, jump], self.proofs, detail=True)
        with self.assertRaisesRegex(ValueError, "30 FPS"):
            review.require_coverage([overview, jump], focus, detail=True, repairs=[dict(start=3, end=3.1)])
        with self.assertRaises(ValueError):
            review.require_coverage([jump], focus, detail=True)
        self.assertEqual(len(self.report["points"]), 2)

    def test_parallel_review_joins_workers_even_on_failure(self):
        async def scenario():
            started = asyncio.Event()
            finished = asyncio.Event()

            async def inspect():
                started.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    finished.set()

            async def critic():
                await started.wait()
                raise ValueError("Corte incompleto")

            with self.assertRaisesRegex(ValueError, "Corte incompleto"):
                await asyncio.wait_for(review.together(inspect(), critic()), timeout=2)
            self.assertTrue(finished.is_set())

        asyncio.run(scenario())

    def test_contact_requires_neighbour_frames_and_supports_clipped_receipts(self):
        self.report["points"] = [dict(atMs=5000, kind="impact")]
        overview = self.receipt(0, 12, fps=6, frames=72)
        with self.assertRaisesRegex(ValueError, "30 FPS"):
            review.require_coverage([overview], self.proofs, detail=True)
        # A high requested rate with the contact itself missing cannot supply evidence.
        shot = self.receipt(4.9, 5.1, frames=3, frameTimes=[4.90, 4.96, 5.034])
        with self.assertRaises(ValueError):
            review.require_coverage([overview, shot], self.proofs, detail=True)
        close = self.receipt(4.9, 5.1, receiptOnly=True)
        review.require_coverage([overview, close], self.proofs, detail=True)
        with self.assertRaises(ValueError):
            review.require_coverage([overview, dict(close, sha256="different")], self.proofs, detail=True)

    def test_repair_edges_and_single_frame_pops_are_clamped_and_grouped(self):
        self.report["points"] = [
            dict(atMs=0, kind="impact"), dict(atMs=15, kind="reveal", critical=True),
            dict(atMs=11999, kind="visual-jump", critical=True),
        ]
        spans = review.detail_ranges(self.report, [
            dict(start=2, end=2.1), dict(start=4, end=11),
        ])
        self.assertEqual(spans, [[0, 3], [59, 65], [119, 122], [329, 332], [357, 360]])

    def test_warning_needs_local_listen_but_keeps_expressive_mix(self):
        self.report["mix"] = {"intelligibility": {"risks": [dict(startMs=5000, endMs=5090)]}}
        self.assertFalse(review.verified_approval(self.note, self.proofs))
        clip = self.receipt(4.5, 6, frames=0)
        self.note["videoReads"] = [*self.note["videoReads"], dict(clip, video="VozLimpia")]
        self.assertFalse(review.verified_approval(self.note, self.proofs))
        self.note["videoReads"].append(clip)
        self.assertTrue(review.verified_approval(self.note, self.proofs))
        self.note["blind"]["videoReads"].append(dict(clip, video="VozLimpia"))
        self.assertFalse(review.verified_approval(self.note, self.proofs))

    def narrative_case(self):
        self.report.update(reviewPolicy=4)
        self.visual = dict(
            passages=[dict(at=m["at"], action=m["action"], consequence="La puerta se abre", unclear=False)
                      for m in self.note["blind"]["moments"]],
            videoReads=[self.receipt(0, 12, audio=False)],
        )
        self.context = dict(script="argumento privado")
        self.calls, self.closed = [], []
        visual_path = self.movie.parent / "visual.json"

        async def worker(prompt, schema, role, name, model, session, *, videos, images, video_mode,
                         retain_session, audit_dir):
            self.assertTrue(retain_session)
            self.assertTrue(audit_dir.is_dir())
            self.calls.append((video_mode, session))
            if schema in (review.VISUAL, review.BLIND):
                self.assertEqual(videos, {"Animatic": self.movie})
                self.assertEqual(images, [])
                self.assertNotIn("argumento privado", prompt)
                self.assertNotIn("referencia privada", prompt)
                if schema is review.VISUAL:
                    return deepcopy(self.visual), "silent"
                return deepcopy(self.note["blind"]), self.note["blindReviewer"]
            self.assertEqual(media.read(visual_path)["reviewer"], "silent")
            if not session:
                self.assertIn("argumento privado", prompt)
                self.assertIn(self.visual["passages"][0]["action"], prompt)
            if "ReferenciaNarrativa" in videos:
                ref = videos["ReferenciaNarrativa"]
                self.assertIn("referencia privada", prompt)
                self.note["videoReads"].append(self.receipt(1,2,video="ReferenciaNarrativa",sha256=media.digest(ref)))
                self.note["comparison"] = "El mismo objeto conduce las transiciones."
            return {k: deepcopy(self.note[k]) for k in [*schema["properties"], "videoReads"]}, self.note["reviewer"]

        self.runtime = SimpleNamespace(run_worker=worker, release_session=mock.AsyncMock(side_effect=self.closed.append))

    def run_review(self):
        return asyncio.run(review.review_cut(self.runtime, (self.movie, self.report), self.context))

    def test_explanation_over_a_fixed_diagram_needs_no_invented_plot(self):
        self.narrative_case()
        self.assertTrue({"cause", "consequence", "ending"}.isdisjoint(review.BLIND["required"]))
        diagram = "Esquema fijo del motor eléctrico"
        labels = ["La placa identifica el estator", "La bobina rodea el eje", "El centro contiene el rotor"]
        for passage in self.visual["passages"]:
            passage.update(action=diagram, consequence="Las etiquetas identifican las piezas")
        self.note["blind"] = dict(
            takeaway="Un estator fijo rodea al rotor móvil", confusion="",
            moments=[dict(at=p["at"], action=diagram, sound=s) for p, s in zip(self.visual["passages"], labels)],
            videoReads=[self.receipt(0, 12)],
        )
        request = "Explica las piezas con el esquema de la ficha técnica"
        self.context.update(request=request)
        first = self.runtime.run_worker

        async def worker(prompt, schema, *args, **kwargs):
            self.assertNotIn("desenlace", prompt)
            self.assertNotIn("conflicto", prompt)
            self.assertEqual(request in prompt, schema is review.VERDICT)
            return await first(prompt, schema, *args, **kwargs)

        self.runtime.run_worker = worker
        note = self.run_review()
        self.assertTrue(review.verified_approval(note, self.proofs))
        for moment in note["blind"]["moments"]:
            moment["sound"] = "Se oye voz"
        self.assertFalse(review.verified_approval(note, self.proofs))

    def test_independent_parallel_views_with_reference_only_for_critic(self):
        self.narrative_case()
        ref = self.root / "narrative.mp4"
        ref.write_bytes(b"original")
        self.context.update(narrativePath=ref, narrativeSha256=media.digest(ref), narrativeGuide="referencia privada")
        both = None
        first = self.runtime.run_worker
        async def worker(prompt, schema, *args, **kwargs):
            nonlocal both
            if both is None:
                both = asyncio.Event()  # Bind to the loop created by run_review on Python 3.9 too.
            if schema is review.VISUAL:
                await asyncio.wait_for(both.wait(), timeout=1)
            if schema is review.BLIND:
                both.set()
            return await first(prompt, schema, *args, **kwargs)
        self.runtime.run_worker = worker
        note = self.run_review()
        self.assertTrue(review.verified_approval(note, self.proofs))
        self.assertEqual(review.reviewer_ids(note), {"silent", "viewer-Animatic", "critic-Animatic"})
        self.assertCountEqual(self.closed, review.reviewer_ids(note))
        self.assertEqual(note["narrativeSha256"], media.digest(ref))
        for path, value in [
            (("blind", "visual", "videoReads", 0, "audio"), True),
            (("blind", "visual", "videoReads", 0, "sha256"), "other"),
            (("blind", "visual", "videoReads", 0, "start"), 4.5),
            (("blind", "visual", "candidate"), "other"),
            (("blind", "visual", "reviewer"), note["reviewer"]),
            (("blind", "visual", "passages"), []),
            (("videoReads",), [self.receipt(0, 12)]),
            (("comparison",), "x"),
        ]:
            with self.subTest(path=path):
                altered = deepcopy(note)
                target = altered
                for k in path[:-1]:
                    target = target[k]
                target[path[-1]] = value
                self.assertFalse(review.verified_approval(altered, self.proofs))

    def test_supplement_reuses_reads_in_same_critic_only(self):
        self.narrative_case()
        self.report["mix"] = {"intelligibility": {"risks": [dict(startMs=5000, endMs=5100)]}}
        first = self.runtime.run_worker

        async def worker(prompt, *args, **kwargs):
            answer, who = await first(prompt, *args, **kwargs)
            if kwargs["video_mode"] == "supplement":
                self.assertIn("5.1", prompt)
                self.assertNotIn("Recorre desde cero", prompt)
                answer["videoReads"] = [self.receipt(4.8, 5.3, frames=0)]
            return answer, who

        self.runtime.run_worker = worker
        note = self.run_review()
        self.assertEqual(self.calls[-1], ("supplement", "critic-Animatic"))
        self.assertEqual(len(self.calls), 4)
        self.assertEqual(len(note["videoReads"]), 2)
        self.assertTrue(review.verified_approval(note, self.proofs))

    def test_partial_retry_cannot_reuse_a_different_candidate_or_session(self):
        self.narrative_case()
        self.note["videoReads"] = [self.receipt(0, 7)]
        first = self.runtime.run_worker

        async def worker(prompt, *args, **kwargs):
            answer, who = await first(prompt, *args, **kwargs)
            if kwargs["video_mode"] == "supplement":
                return answer, "another-critic"
            return answer, who

        self.runtime.run_worker = worker
        with self.assertRaisesRegex(ValueError, "estable"):
            self.run_review()
        self.assertFalse((self.movie.parent / "review.json").exists())
        self.assertEqual(self.closed[-1], "critic-Animatic")

    def test_missing_silent_observation_reuses_visual_receipts_without_audio(self):
        self.narrative_case()
        first = self.runtime.run_worker

        async def worker(prompt, schema, *args, **kwargs):
            answer, who = await first(prompt, schema, *args, **kwargs)
            if schema is review.VISUAL:
                if len(self.calls) == 1:
                    answer["passages"].pop()
                else:
                    answer["videoReads"] = []
            return answer, who

        self.runtime.run_worker = worker
        note = self.run_review()
        self.assertEqual(self.calls[:2], [("visual", None), ("visual", "silent")])
        self.assertEqual(len(note["blind"]["visual"]["videoReads"]), 1)
        self.assertTrue(review.verified_approval(note, self.proofs))

    def test_audio_contamination_stops_before_critic(self):
        self.narrative_case()
        first = self.runtime.run_worker

        async def worker(*args, **kwargs):
            answer, who = await first(*args, **kwargs)
            answer["videoReads"][0]["audio"] = True
            return answer, who

        self.runtime.run_worker = worker
        with self.assertRaisesRegex(ValueError, "recibió audio"):
            self.run_review()
        self.assertNotIn("critic-Animatic", self.closed)
        self.assertFalse((self.movie.parent / "visual.json").exists())

    def test_second_click_failure_cannot_pass_on_narration_alone(self):
        # Synthetic regression for opposite readings of the clasp at the end of El segundo clic.
        self.narrative_case()
        self.note.update({
            "pass": False, "findings": [
                dict(start=9, end=11, problem="Se interpreta el desenlace al revés",
                     correction="Mostrar que el nuevo cierre protege la siguiente carta"),
            ],
        })
        self.note["checks"]["story"]["ok"] = False
        note = self.run_review()
        self.assertEqual(len(self.calls), 3)  # Reconsider the scene instead of forcing a new verdict.
        self.assertFalse(note["pass"])
        review.validate_note(note, self.proofs)
        self.assertFalse(review.verified_approval(dict(note, **{"pass": True, "findings": []}), self.proofs))

    def test_clean_audio_only_after_blind_view_and_before_retry(self):
        master = self.ep / "source/master.wav"
        master.parent.mkdir()
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=f=440:d=12:r=24000", master)
        self.report["voiceSha256"] = media.digest(master)
        context = dict(voicePath=master, script="Espera a que se quede quieto.")
        media.save(self.ep / "data/voice-clock.json", dict(
            source=dict(durationMs=12000, sha256=self.report["voiceSha256"]),
            words=[dict(id=f"w{i}", text=text, startMs=start, endMs=start + 300)
                   for i, (text, start) in enumerate(zip(context["script"].split(),
                                                        [0, 2000, 4200, 4500, 5000, 5400]))],
            segments=[dict(firstWordId="w0", lastWordId="w5")],
        ))
        defect = dict(start=5, end=5.3, expected="quede", heard="crede")
        temporary = []

        async def worker(prompt, schema, *args, videos, **kwargs):
            self.assertNotIn(str(master), prompt)
            if schema is review.BLIND:
                self.assertEqual(set(videos), {"Animatic"})
                self.assertNotIn("quede", prompt)
                self.assertNotIn("5.123", prompt)
                return self.note["blind"], self.note["blindReviewer"]
            self.assertIn("5.123", prompt)
            clean = videos["VozLimpia"]
            temporary.append(clean)
            self.assertEqual(media.probe(clean)["streams"][1]["codec_name"], "aac")
            self.note.update({
                "pass": False,
                "findings": [dict(start=5, end=5.3, problem="Oigo crede", correction="Repetir el bloque")],
                "voiceDefects": [defect],
                "videoReads": [*self.note["videoReads"], self.receipt(4, 6),
                               self.receipt(4, 6, video="VozLimpia", sha256=media.digest(clean))],
            })
            return {k: self.note[k] for k in [*schema["properties"], "videoReads"]}, self.note["reviewer"]

        runtime = SimpleNamespace(run_worker=worker)
        async def inspect():
            self.assertTrue((self.movie.parent / "blind.json").exists())
            return dict(voiceDoubts=[5.123])

        note = asyncio.run(review.review_cut(runtime, (self.movie, self.report), context, inspection=inspect()))
        with self.assertRaisesRegex(ValueError, "Contrasta"):
            review.check_doubts(note, "Animatic", self.report, [8.0], note["referenceSha256"])
        self.assertTrue(temporary)
        self.assertFalse(temporary[0].exists())
        self.assertEqual(note["voiceDefects"], [defect])
        self.assertFalse(review.verified_approval(note, self.proofs))
        for bad in (dict(videoReads=note["videoReads"][:-1]), dict(voiceDefects=[dict(defect, expected="otra")]),
                    dict(voiceDefects=[dict(defect, expected="Espera")]),
                    dict(voiceDefects=[dict(defect, heard="¡Quede!")]),
                    dict(findings=[]), {"pass": True}):
            with self.assertRaises(ValueError):
                review.check_source({**note, **bad}, "Animatic", self.report, self.ep,
                                    note["referenceSha256"])

        # A genuine rejection survives a restart and invokes exactly one controlled CLI retry.
        (self.ep / "data/script.txt").write_text(context["script"])
        media.save(self.movie.parent / "director.json", {
            "director":"direct", "needsCorrection":True, "observations":"Falla el rebote.",
            "findings":[dict(start=2, end=3, problem="La bola flota", correction="Revisar el apoyo")],
            "videoReads":self.note["blind"]["videoReads"],
        })
        media.save(self.movie.parent / "report.json", dict(self.report, inputs="v"))
        media.save(self.ep / "work/production.json", dict(stage="voice", sha256=self.sha,
                                                          proof="work/reviews/animatic-test"))
        runtime.projects, runtime.project_id, runtime.episode_dir = self.root, "demo", self.ep
        runtime.reuse_media, runtime.phase = False, lambda _: None
        calls = []

        async def cli(*args):
            calls.append(args[:2])
            self.assertEqual(media.read(args[-1]), dict(episodeId="before", defects=[defect],
                                                       sourceSha256=self.report["voiceSha256"]))
            media.save(self.root / "demo/manifest.json", dict(episodeId="after", voiceRepair=dict(
                previousEpisodeId="before", sourceSha256=self.report["voiceSha256"])))
            return {"data":{"episodeId":"after","status":"ready"}}

        with mock.patch.object(director, "fingerprint", return_value="v"):
            asyncio.run(director.retry_source(runtime, cli, self.ep))
            self.assertEqual(runtime.episode_dir.name, "after")
            self.movie.write_bytes(b"changed")
            with self.assertRaises(ValueError):
                asyncio.run(director.retry_source(runtime, cli, self.ep))
        self.assertEqual(calls, [("voice", "retry")])

    def test_recovery_copies_masters_but_not_old_approvals_or_presenter(self):
        new = self.ep.parent / "after"
        for root, ms in [(self.ep, 500), (new, 660)]:
            media.save(root / "data/voice-clock.json", dict(
                words=[dict(id="w1", text="Hola", startMs=20, endMs=ms)],
                segments=[dict(firstWordId="w1", lastWordId="w1")],
            ))
            (root / "data/script.txt").write_text("Hola")
        for path in ("source/master.wav", "assets/ciro.mp4", "assets/papel.svg", "scenes/main.tsx",
                     "data/animatic-approval.json", "work/animatic/editorial.json"):
            (self.ep / path).parent.mkdir(parents=True, exist_ok=True)
            (self.ep / path).write_bytes(b"initial")
        revision = dict(episodeId="after", voiceRepair=dict(previousEpisodeId="before", affected=[0],
                                                            sourceSha256=media.digest(self.ep / "source/master.wav")))
        finding = dict(start=0.3, end=0.5, problem="Agua sobre la voz", correction="Bajar el agua")
        media.save(self.ep / "work/production.json", dict(stage="voice", proof="work/reviews/animatic-test"))
        media.save(self.movie.parent / "review.json", [{"pass": False, "findings": [finding]}])
        visual = dict(start=0, end=0.2, problem="La bola flota", correction="Revisar el apoyo")
        media.save(self.movie.parent / "director.json", {"needsCorrection": True, "findings": [visual]})
        director.recover_creative_work(new, revision)
        change = media.read(new / "work/voice-change.json")
        self.assertEqual(change["oldFindings"], [finding, visual])
        self.assertFalse((new / "work/reviews").exists())
        self.assertEqual(change["newSegments"][0]["endMs"], 660)
        self.assertEqual(change["oldSegments"][0]["endMs"], 500)
        self.assertTrue((new / "assets/papel.svg").exists())
        for path in ("assets/ciro.mp4", "source/master.wav", "data/animatic-approval.json"):
            self.assertFalse((new / path).exists())
        (new / "scenes/main.tsx").write_text("retimed")
        director.recover_creative_work(new, revision)
        self.assertEqual((new / "scenes/main.tsx").read_text(), "retimed")
        self.assertEqual((self.ep / "scenes/main.tsx").read_text(), "initial")
