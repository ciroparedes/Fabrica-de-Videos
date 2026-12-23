"""Publication reviews the exact creative cut, even as the dossier evolves."""

import asyncio
import json
import tempfile
from pathlib import Path
from unittest import TestCase, mock

import delivery
import media
from production_lock import exclusive


class MediaCache(TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.ep = Path(folder.name).resolve()
        for name in ("data", "scenes", "assets", "source"):
            (self.ep / name).mkdir()
        self.voice = self.ep / "source/master.wav"
        self.voice.write_bytes(b"voice")
        self.data = self.ep / "data"
        self.clip = self.ep / "assets/clip.mp4"
        self.clip.write_bytes(b"clip")
        self.spec = dict(version=2, video="assets/clip.mp4")
        self.clock = dict(
            source=dict(durationMs=1000, sha256=media.digest(self.voice)),
            words=[dict(id="w1", text="llega", startMs=50, endMs=600)],
        )
        media.save(self.data / "technical.json", self.clock)
        media.save(self.data / "style.json", dict(name="Papel"))
        media.save(self.data / "brief.json", {})

    def render(self, **options):
        media.save(self.data / "voice-clock.json", self.clock)
        media.save(self.data / "editorial.json", self.spec)
        return media.render(self.ep, **options)

    def test_resume_complete_edit_requires_explicit_local_reuse_and_complete_inputs(self):
        from director import resumable_edit
        media.save(self.data / "voice-clock.json", self.clock)
        media.save(self.data / "editorial.json", self.spec)
        job = dict(projectId="prueba", delivery="creative")
        self.assertFalse(resumable_edit(self.ep, job, False))
        self.assertTrue(resumable_edit(self.ep, job, True))
        for change in ({"delivery": "publication"}, {"projectId": None}, {"revisionId": "revision"}):
            self.assertFalse(resumable_edit(self.ep, {**job, **change}, True))
        media.save(self.ep / "work/image-requests.json", [{"file": "assets/falta.png"}])
        self.assertFalse(resumable_edit(self.ep, job, True))
        (self.ep / "work/image-requests.json").unlink()
        self.clip.unlink()
        self.assertFalse(resumable_edit(self.ep, job, True))

    def test_promotion_uses_exact_bytes_and_renews_metadata_and_review_points(self):
        media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=440:d=1:r=48000", self.voice)
        self.clock["source"]["sha256"] = media.digest(self.voice)
        media.save(self.data / "technical.json", self.clock)
        media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=1080x1920:d=1:r=30",
                  "-preset", "ultrafast", self.clip)
        with (
            mock.patch.object(media, "visual_jumps", side_effect=AssertionError("unexpected creative review")),
            mock.patch.object(media, "mux", wraps=media.mux) as mux,
        ):
            draft, before = self.render(creative=True)
        self.assertEqual(mux.call_args.args[0], self.clip)
        self.assertTrue(draft.parent.name.startswith("creative-"))
        self.assertTrue(before["creative"])
        self.assertFalse(before["mediaReused"])
        self.assertEqual(before["claimUses"], [])
        self.assertGreater(before["timings"]["totalMs"], 0)
        self.spec.update(
            cover="assets/cover.png", copy="Ya llegó", coverEvidence=["llega"], publicationEvidence=["llega"],
            sequences=[dict(startMs=0, endMs=1000, evidence=["llega"])],
            events=[dict(id="llegada", kind="reveal", atMs=500)],
        )
        media.save(self.data / "brief.json", dict(evidence=[dict(id="llega", kind="fact", scriptQuote="llega")]))
        (self.data / "direction.md").write_text("El tren llega")
        cover = self.ep / self.spec["cover"]
        cover.write_bytes(b"first")
        with (
            mock.patch.object(media, "render_picture", side_effect=AssertionError("re-rendered")),
            mock.patch.object(media, "mix_audio", side_effect=AssertionError("remixed")),
            mock.patch.object(media, "mux", side_effect=AssertionError("remuxed")),
            mock.patch.object(media, "visual_jumps", wraps=media.visual_jumps) as inspect,
        ):
            movie, report = self.render(reuse_proof=(draft, before))
            self.assertEqual(inspect.call_count, 1)
            self.assertTrue(movie.parent.name.startswith("episode-"))
            self.assertFalse(movie.samefile(draft))
            self.assertEqual(media.digest(movie), before["sha256"])
            self.assertEqual(before["mediaKey"], report["mediaKey"])
            self.assertEqual(report["inputs"], media.fingerprint(self.ep, self.data))
            self.assertNotEqual(before["inputs"], report["inputs"])
            self.assertFalse(report["creative"])
            self.assertTrue(report["mediaReused"])
            self.assertEqual([report["timings"][k] for k in ("renderMs", "mixMs", "muxMs")], [0, 0, 0])
            self.assertEqual([p["id"] for p in report["points"]], ["llegada"])
            self.assertEqual([u["surface"] for u in report["claimUses"]], ["voice", "scene-1", "cover", "copy"])
            cache_stats = {}
            self.assertEqual((movie, report), self.render(reuse_proof=(draft, before), cache_stats=cache_stats))
            self.assertEqual(cache_stats, {"cacheHit": True, "mediaReused": True})
            self.assertEqual(inspect.call_count, 1)
            cover.write_bytes(b"second")
            self.spec["copy"] = "En el andén"
            with mock.patch.object(media, "REVIEW_POLICY", 5):
                _, renewed = self.render()
                self.assertEqual(renewed["reviewPolicy"], 5)
                self.assertEqual(renewed["sha256"], before["sha256"])
                self.assertNotEqual(renewed["inputs"], report["inputs"])
            self.assertEqual(media.read(draft.parent / "report.json"), before)
            draft.write_bytes(b"corrupted")
            with self.assertRaisesRegex(ValueError, "candidato creativo"):
                self.render(reuse_proof=(draft, before))

    def fake_encoder(self):
        def intercept(*args):
            if args[0] == "node":
                self.job = media.read(args[2])
                self.public = [p.name for p in Path(self.job["assets"]).iterdir()]
                self.jobs.append(self.job)
                if "frames" in self.job:
                    for frame in self.job["frames"] or range(self.job["duration"]):
                        (args[-1] / f"{frame}.png").write_bytes(f"frame-{frame}".encode())
            else:
                self.encodes += 1
                args[-1].write_bytes(b"encoded")

        self.encodes = 0
        self.jobs = []
        for name, kwargs in (
            ("run", dict(side_effect=intercept)),
            ("probe", dict(return_value=dict(
                streams=[dict(codec_type="video", width=1080, height=1920, avg_frame_rate="30/1", nb_frames=30)],
                format=dict(duration=1),
            ))),
            ("mix_audio", dict(return_value=dict(voiceGain=1, intelligibility={}))),
            ("check", dict(return_value=dict(lufs=-16, truePeakDbtp=-2, outsideTarget=False))),
            ("visual_jumps", dict(return_value=[])),
        ):
            patch = mock.patch.object(media, name, **kwargs)
            patch.start()
            self.addCleanup(patch.stop)

    def legacy_proof(self, **other_engine):
        original = media.source_hashes
        fixture = media.LEGACY_PRESENTER_TSX | other_engine

        def prior_sources(ep, base):
            return [(path, fixture.get(path, sha)) for path, sha in original(ep, base)]

        with mock.patch.object(media, "source_hashes", prior_sources):
            proof = self.render(creative=True)
        return dict(reuse_proof=proof, promotion_sources=delivery.episode_sources(self.ep))

    def test_directed_python_promotion_checks_live_sources_and_preserves_the_pinned_proof(self):
        self.fake_encoder()
        plan = self.presenter_plan()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"source")
        plan["montageSha256"] = media.digest(track)
        plan["appearances"][0]["path"] = [dict(atMs=0, x=540, y=960, scale=1)]
        media.save(self.data / "presenter.json", plan)
        self.spec = dict(version=2, entry="scenes/film.py",
                         presenterLayout={"a": [dict(atMs=0, x=300, y=450, scale=.5)]},
                         captionGroups=[dict(firstWordId="w1", lastWordId="w1")])
        scene = self.ep / self.spec["entry"]
        scene.write_text("first")
        with mock.patch.object(media.python_scene, "picture", return_value=self.clip) as draw:
            opts = self.legacy_proof(**media.PRE_SHOTS_PYTHON)
            movie, report = opts["reuse_proof"]
            with self.assertRaisesRegex(ValueError, "Cambió"):
                self.render(reuse_proof=opts["reuse_proof"])
            with self.assertRaisesRegex(ValueError, "Cambió"):
                self.render(**opts, interval=(0, 500))
            with self.assertRaisesRegex(ValueError, "Cambió"):
                self.render(**opts, creative=True)
            self.spec.update(cover="assets/cover.png", copy="Solo cambia el expediente")
            (self.ep / self.spec["cover"]).write_bytes(b"cover")
            promoted, reviewed = self.render(**opts)
            self.assertEqual((reviewed["mediaKey"], reviewed["sha256"]), (report["mediaKey"], report["sha256"]))
            self.assertTrue(reviewed["mediaReused"])
            self.assertFalse(reviewed["creative"])
            self.assertEqual(draw.call_count, 1)
            manual, fresh = self.render()
            self.assertEqual(draw.call_count, 2)
            self.assertNotEqual(promoted, manual)
            self.assertNotEqual(reviewed["mediaKey"], fresh["mediaKey"])
            self.assertEqual(self.render(**opts), (promoted, reviewed))
            self.assertEqual(media.read(promoted.parent / "report.json"), reviewed)
            self.spec["presenterLayout"]["a"][0]["x"] = 301
            with self.assertRaisesRegex(ValueError, "Cambió"):
                self.render(**opts)
            self.spec["presenterLayout"]["a"][0]["x"] = 300
            self.spec["ducking"] = {"reductionDb": 4}
            with self.assertRaisesRegex(ValueError, "Cambió"):
                self.render(**opts)
            del self.spec["ducking"]
            with mock.patch.object(media.engines, "versions", return_value={"python": "other"}):
                with self.assertRaisesRegex(ValueError, "Cambió"):
                    self.render(**opts)
            self.clock["words"][0]["endMs"] = 900
            with self.assertRaisesRegex(ValueError, "no coincide"):
                self.render(**opts)
            self.clock["words"][0]["endMs"] = 600
            scene.write_text("changed")
            with self.assertRaisesRegex(ValueError, "Cambió"):
                self.render(**opts)
            scene.write_text("first")
            movie.write_bytes(b"corrupt")
            with self.assertRaisesRegex(ValueError, "candidato creativo"):
                self.render(**opts)

    def test_pre_lupa_requires_a_complete_known_renderer_not_a_mix_of_versions(self):
        self.fake_encoder()
        self.spec = dict(version=2, entry="scenes/film.py")
        (self.ep / self.spec["entry"]).write_text("test")
        renderer = "packages/production/python_scene.py"
        with mock.patch.object(media.python_scene, "picture", return_value=self.clip):
            mixed = self.legacy_proof(**(media.PRE_LUPA_PYTHON | {renderer: media.PRE_SHOTS_PYTHON[renderer]}))
            old = self.legacy_proof(**media.PRE_LUPA_PYTHON)
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(**mixed)
        _, promoted = self.render(**old)
        self.assertEqual(promoted["mediaKey"], old["reuse_proof"][1]["mediaKey"])

    def test_pre_shot_tsx_keeps_authored_captions_but_older_pair_rejects_them(self):
        self.fake_encoder()
        self.spec = dict(version=2, entry="scenes/main.tsx",
                         captionGroups=[dict(firstWordId="w1", lastWordId="w1")])
        (self.ep / self.spec["entry"]).write_text("test")
        older = self.legacy_proof()
        recent = self.legacy_proof(**media.PRE_SHOTS_TSX)
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(**older)
        _, promoted = self.render(**recent)
        self.assertEqual(promoted["mediaKey"], recent["reuse_proof"][1]["mediaKey"])
        self.assertTrue(promoted["mediaReused"])
        self.assertEqual(len(self.jobs), 2)

    def test_promotion_verifies_previous_tsx_pair_only_for_the_pinned_proof(self):
        self.fake_encoder()
        self.spec = dict(version=2, entry="scenes/main.tsx", events=[dict(id="entrada", atMs=85)])
        scene = self.ep / self.spec["entry"]
        scene.write_text("first")
        opts = self.legacy_proof()
        movie, report = opts["reuse_proof"]
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=opts["reuse_proof"])
        self.spec.update(cover="assets/cover.png", copy="Nuevo texto")
        (self.ep / self.spec["cover"]).write_bytes(b"cover")
        media.save(self.data / "brief.json", dict(evidence=[]))
        promoted, reviewed = self.render(**opts)
        self.assertEqual((reviewed["sha256"], reviewed["mediaKey"]), (report["sha256"], report["mediaKey"]))
        self.assertTrue(reviewed["mediaReused"])
        self.assertFalse(reviewed["creative"])
        self.assertNotEqual(promoted, movie)
        self.assertEqual(self.render(**opts), (promoted, reviewed))
        self.assertEqual(len(self.jobs), 1)
        # A non-promotion must use the current renderer even after this hit.
        manual, fresh = self.render()
        self.assertNotEqual(manual, promoted)
        self.assertNotEqual(fresh["mediaKey"], report["mediaKey"])
        self.assertFalse(fresh["mediaReused"])
        self.assertEqual(self.render(), (manual, fresh))
        self.assertEqual(media.read(promoted.parent / "report.json"), reviewed)
        self.assertEqual(self.render(**opts), (promoted, reviewed))
        self.assertEqual(self.render(creative=True)[1]["mediaKey"], fresh["mediaKey"])
        self.spec["events"][0]["atMs"] = 95
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(**opts)
        self.spec["events"][0]["atMs"] = 85
        scene.write_text("modified")
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(**opts)
        scene.write_text("first")
        movie.write_bytes(b"tampered")
        with self.assertRaisesRegex(ValueError, "candidato creativo"):
            self.render(**opts)

    def test_promotion_checks_previous_presenter_props_profile_and_exact_engine(self):
        self.fake_encoder()
        plan = self.presenter_plan()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"source")
        plan["montageSha256"] = media.digest(track)
        media.save(self.data / "presenter.json", plan)
        other = self.legacy_proof(**{"packages/postproduccion/src/PresenterArt.tsx": "f" * 64})
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(**other)
        opts = self.legacy_proof()
        self.assertEqual(list(self.job["props"]["presenter"][0])[:6],
                         ["id", "role", "mode", "side", "startMs", "endMs"])
        self.assertTrue(self.render(**opts)[1]["mediaReused"])
        self.spec["presenterCaptions"] = True
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(**opts)
        del self.spec["presenterCaptions"]
        # This profile is outside the props for MP4 without presenter art.
        media.save(self.data / "style.json", dict(name="Otro perfil"))
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(**opts)

    def test_caption_groups_are_scene_inputs_but_never_a_second_pass_on_precomputed_video(self):
        self.fake_encoder()
        original = self.render(creative=True)
        self.spec["captionGroups"] = [dict(firstWordId="w1", lastWordId="w1")]
        _, report = self.render(creative=True)
        self.assertTrue(report["mediaReused"])
        self.assertEqual(report["mediaKey"], original[1]["mediaKey"])
        self.assertEqual(self.jobs, [])
        self.spec.pop("video")
        self.spec["entry"] = "scenes/main.tsx"
        (self.ep / self.spec["entry"]).touch()
        _, grouped = self.render(creative=True)
        self.assertEqual(self.job["props"]["captionGroups"][0]["words"], self.clock["words"])
        del self.spec["captionGroups"]
        _, previous = self.render(creative=True)
        self.assertNotEqual(grouped["mediaKey"], previous["mediaKey"])
        self.assertNotIn("captionGroups", self.job["props"])

    def test_remotion_only_reuses_matching_props_modules_and_public_assets(self):
        self.fake_encoder()
        scene = self.ep / "scenes/main.tsx"
        scene.write_text("first")
        self.spec = dict(
            version=2, entry="scenes/main.tsx", sequences=[dict(startMs=0, endMs=1000)],
            events=[dict(id="llega", atMs=50)],
        )
        proof = self.render(creative=True)
        self.spec.update(cover="assets/cover.jpg", copy="Texto")
        (self.ep / "assets/cover.jpg").write_bytes(b"cover")
        self.spec["sequences"][0]["evidence"] = ["f"]
        media.save(self.data / "brief.json", dict(evidence=[dict(id="f", kind="fact", scriptQuote="")]))
        movie, report = self.render(reuse_proof=proof)
        self.assertTrue(report["mediaReused"])
        self.assertEqual(report["claimIds"], ["f"])
        self.assertEqual(self.encodes, 1)
        scene.write_text("second")
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=proof)
        new_proof = self.render()
        self.assertNotEqual(new_proof[0], movie)
        self.assertEqual(self.public, ["clip.mp4"])
        self.assertNotIn("evidence", self.job["props"]["sequences"][0])
        self.spec["events"][0]["atMs"] = 75
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=new_proof)
        self.spec["events"][0]["atMs"] = 50
        self.clip.write_bytes(b"another image")
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=new_proof)
        self.assertEqual(self.encodes, 2)

    def test_only_complete_normalized_picture_can_skip_encoding(self):
        stream = dict(
            codec_type="video", codec_name="h264", codec_tag_string="avc1", pix_fmt="yuv420p",
            field_order="progressive", width=1080, height=1920, sample_aspect_ratio="1:1",
            r_frame_rate="30/1", avg_frame_rate="30/1", start_pts=0, nb_frames="30", duration="1.0",
        )
        for change in (
            dict(nb_frames="29"), dict(pix_fmt="yuv444p"), dict(start_pts=10), dict(width=2160),
            dict(side_data_list=[dict(rotation=90)]), dict(r_frame_rate="60/1"), dict(codec_name="hevc"),
            dict(duration="0.980"), dict(duration="1.020"), dict(avg_frame_rate="29/1"),
        ):
            with self.subTest(change=change):
                self.assertFalse(media.ready_picture(dict(streams=[dict(stream, **change)]), 0, 30, 1080, 1920))
        self.assertFalse(media.ready_picture(dict(streams=[stream]), 1, 30, 1080, 1920))
        self.assertFalse(media.ready_picture(dict(streams=[stream, stream]), 0, 30, 1080, 1920))
        del stream["sample_aspect_ratio"]
        self.assertFalse(media.ready_picture(dict(streams=[stream]), 0, 30, 1080, 1920))
        self.assertTrue(media.ready_picture(dict(streams=[stream]), 0, 30, 540, 960, for_overlay=True))
        stream["sample_aspect_ratio"] = "4:3"
        self.assertFalse(media.ready_picture(dict(streams=[stream]), 0, 30, 540, 960, for_overlay=True))

    def test_rounded_mp4_duration_reuses_base_and_composes_only_visible_frames(self):
        self.fake_encoder()
        media.probe.return_value = dict(
            streams=[dict(
                codec_type="video", codec_name="h264", codec_tag_string="avc1", pix_fmt="yuv420p",
                field_order="progressive", width=1080, height=1920, sample_aspect_ratio="1:1",
                r_frame_rate="30/1", avg_frame_rate="30/1", start_pts=0, nb_frames="2024", duration="67.466016",
            )],
            format=dict(duration="67.466016"),
        )
        params = (67458, 0, 2024, 1080, 1920)
        tmp = self.ep / "work"
        tmp.mkdir()
        self.assertEqual(media.render_picture(self.ep, tmp, self.spec, None, *params), self.clip)
        (self.ep / "assets/ciro.mp4").write_bytes(b"track")
        shots = [
            dict(startMs=0, endMs=2221, mode="full"),
            dict(startMs=7483, endMs=13105, mode="bust"),
            dict(startMs=41714, endMs=45335, mode="circle"),
            dict(startMs=64238, endMs=67458, mode="full"),
        ]
        timing = {}
        props = dict(presenter=shots, baseVideo=self.clip.name)
        media.render_picture(self.ep, tmp, self.spec, props, *params, timing=timing)
        self.assertEqual(timing["presenterFrames"], 441)
        self.assertEqual(self.job["frames"], [*range(67), *range(225, 394), *range(1252, 1361), *range(1928, 2024)])

    def presenter_plan(self):
        media.save(self.data / "brief.json", dict(presenter=True))
        return dict(
            version=1, durationMs=1000, voiceSha256=self.clock["source"]["sha256"],
            clockSha256=media.checksum(self.clock["words"]),
            appearances=[
                dict(id="a", role="hook", mode="full", side="left", startMs=0, endMs=200, status="ready"),
                dict(id="b", role="inset", mode="circle", side="right", startMs=310, endMs=630, status="recovered"),
                dict(id="c", role="closing", mode="full", side="left", startMs=830, endMs=1000, status="substituted"),
            ],
        )

    def test_missing_takes_and_plans_in_progress_do_not_render_a_black_overlay(self):
        self.fake_encoder()
        plan = self.presenter_plan()
        for row in plan["appearances"][:2]:
            row["status"] = "planned"
        media.prepare_presenter(self.ep, plan)
        media.save(self.data / "presenter.json", plan)
        self.render(creative=True)
        self.assertFalse(hasattr(self, "job"))
        self.assertEqual(self.encodes, 2)

    def test_captions_only_cover_real_full_shots_and_affect_the_picture_cache(self):
        self.fake_encoder()
        plan = self.presenter_plan()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"track")
        plan["montageSha256"] = media.digest(track)
        media.save(self.data / "presenter.json", plan)
        proof = self.render(creative=True)
        self.spec["presenterCaptions"] = "true"
        with self.assertRaisesRegex(ValueError, "presenterCaptions"):
            self.render()
        self.spec["presenterCaptions"] = True
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=proof)
        self.render(creative=True)
        hook, circle = self.job["props"]["presenter"]
        self.assertEqual(hook["captions"], [dict(startMs=50, endMs=200, text="llega")])
        self.assertNotIn("captions", circle)
        self.assertNotIn("words", self.job["props"])

    def test_directed_layout_reuses_clean_tsx_base_and_clips_caption_groups_to_visible_time(self):
        self.fake_encoder()
        plan = self.tsx_presenter()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"track")
        plan.update(fullArt=True, montageSha256=media.digest(track))
        pose = dict(atMs=0, x=540, y=960, scale=1)
        for row in plan["appearances"]:
            del row["side"]
            row["path"] = [pose]
        media.save(self.data / "presenter.json", plan)
        self.spec["captionGroups"] = [dict(firstWordId="w1", lastWordId="w1")]
        proof = self.render(creative=True)
        props = self.job["props"]
        self.assertNotIn("presenterArt", props)
        self.assertEqual(props["presenter"][0]["captions"], [dict(startMs=50, endMs=200, text="llega")])
        self.assertNotIn("captions", props["presenter"][1])
        self.assertNotIn(0, self.job["props"]["baseFrames"])
        path = [dict(pose, x=-50), dict(pose, x=1220, atMs=180, scale=2)]
        self.spec.update(presenterLayout=dict(a=path), presenterCuts=dict(a=dict(startMs=60)))
        _, report = self.render(creative=True)
        self.assertTrue(report["timings"]["baseReused"])
        self.assertNotEqual(proof[1]["mediaKey"], report["mediaKey"])
        self.assertIn(2, self.job["props"]["baseFrames"])
        self.assertEqual(self.job["props"]["presenter"][0]["path"], path)
        self.assertEqual(media.read(self.data / "presenter.json"), plan)
        self.spec.update(presenterLayout={"unknown": path})
        with self.assertRaisesRegex(ValueError, "presenterLayout"):
            self.render(creative=True)

    def test_presenter_cuts_change_visible_frames_and_delivery_without_retiming(self):
        import delivery

        self.fake_encoder()
        plan = self.presenter_plan()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"track")
        plan["montageSha256"] = media.digest(track)
        media.save(self.data / "presenter.json", plan)
        self.spec["presenterCaptions"] = True
        original = self.render(creative=True)
        sealed = [self.voice, track, self.data / "voice-clock.json", self.data / "technical.json",
                  self.data / "presenter.json"]
        hashes = [media.digest(path) for path in sealed]
        self.spec["presenterCuts"] = dict(a=dict(endMs=145), b=dict(startMs=410, endMs=530), c=dict(startMs=910))
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=original)
        with mock.patch.object(media, "ready_picture", return_value=True):
            edited = self.render(creative=True)
        self.assertNotEqual(original[1]["mediaKey"], edited[1]["mediaKey"])
        self.assertEqual(edited[1]["frames"], 30)
        self.assertEqual(self.job["frames"], [*range(5), 13, 14, 15])
        self.assertEqual(self.job["props"]["baseFrames"], [13, 14, 15])
        hook, circle = self.job["props"]["presenter"]
        self.assertEqual((hook["takeEndMs"], circle["takeEndMs"]), (200, 630))
        self.assertEqual(hook["captions"], [dict(startMs=50, endMs=145, text="llega")])
        self.assertEqual((circle["startMs"], circle["endMs"]), (410, 530))
        self.assertEqual([media.digest(path) for path in sealed], hashes)

        project = self.ep / "work/project"
        media.save(project / "manifest.json", dict(episodeId=self.ep.name))
        with mock.patch.object(delivery, "install"):
            record = delivery.register(project, self.ep, edited, {}, "director")
        summary = delivery.summary(record)["presenter"]
        self.assertEqual(summary["missing"], ["c"])
        self.assertEqual([(r["id"], r["startMs"], r["endMs"]) for r in summary["appearances"]],
                         [("a", 0, 145), ("b", 410, 530), ("c", 910, 1000)])
        # A missing take cannot change the pixels. Its new window still belongs in the dossier.
        self.spec["presenterCuts"]["c"]["startMs"] = 920
        _, same_picture = self.render(creative=True)
        self.assertTrue(same_picture["mediaReused"])
        self.assertNotEqual(same_picture["inputs"], edited[1]["inputs"])

    def test_overlay_follows_the_visible_cut_and_uses_the_clock_not_flow_audio(self):
        self.fake_encoder()
        plan = self.presenter_plan()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"original")
        plan.update(fullArt=True, montageSha256=media.digest(track))
        plan["appearances"][0].update(handoff="Abrir a la izquierda", syncWindow=dict(startMs=0, endMs=160))
        media.save(self.data / "presenter.json", plan)
        font = self.data / "style-pack/fonts/display.ttf"
        font.parent.mkdir(parents=True)
        font.write_bytes(b"local font")
        media.save(self.data / "style.json", dict(id="nuevo", fonts=[dict(file=font.name, sha256=media.digest(font))]))
        self.spec.update(presenterCuts={"a":dict(startMs=40)}, events=[dict(id="destello", atMs=85)])
        styled = self.render(creative=True)
        props = self.job["props"]
        hook, inset = props["presenter"]
        self.assertEqual((hook["startMs"], hook["endMs"], hook["handoff"]), (40, 160, "Abrir a la izquierda"))
        self.assertEqual(hook["captions"], [dict(startMs=50, endMs=160, text="llega")])
        self.assertNotIn("captions", inset)
        self.assertEqual(props["presenterArt"]["events"]["destello"]["atMs"], 85)
        self.assertEqual(props["presenterArt"]["words"], self.clock["words"])
        self.assertEqual(props["presenterArt"]["style"]["presenterFont"], "__fonts/display.ttf")
        self.assertIn("__fonts", self.public)
        self.assertNotIn("overlayEntry", self.job)
        self.render(interval=(350, 600))
        self.assertNotIn("presenterArt", self.job["props"])
        self.spec["presenterCaptions"] = False
        self.render(creative=True)
        self.assertIn("presenterArt", self.job["props"])
        self.assertNotIn("captions", self.job["props"]["presenter"][0])
        self.spec["presenterOverlay"] = False
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=styled)
        self.render(creative=True)
        self.assertNotIn("presenterArt", self.job["props"])
        self.assertEqual(media.digest(track), plan["montageSha256"])

    def test_overlay_module_is_local_and_shared_by_draft_and_cached_background(self):
        self.fake_encoder()
        plan = self.tsx_presenter()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"original")
        plan.update(montageSha256=media.digest(track))
        media.save(self.data / "presenter.json", plan)
        for invalid in (4, {}, "assets/clip.mp4", "assets/art.tsx", "scenes/../assets/art.tsx"):
            self.spec["presenterOverlay"] = invalid
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.render(creative=True)
        art = self.ep / "scenes/art.tsx"
        art.write_text("export default () => null")
        self.spec["presenterOverlay"] = "scenes/art.tsx"
        self.render(interval=(0, 180))
        self.assertEqual(self.job["overlayEntry"], str(art))
        self.assertEqual(Path(self.job["entry"]).name, "story.tsx")
        self.assertFalse(media.prerender_base(self.ep)["cached"])
        self.assertNotIn("overlayEntry", self.job)
        self.assertNotIn("presenterArt", self.job["props"])
        proof = self.render(creative=True)
        self.assertTrue(proof[1]["timings"]["baseReused"])
        self.assertEqual(self.job["overlayEntry"], str(art))
        self.assertIn("__frames", self.public)
        self.assertIn("clip.mp4", self.public)
        art.write_text("export default () => <div/>")
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=proof)

    def test_presenter_cuts_preserve_bust_origin_and_reuse_the_background(self):
        self.fake_encoder()
        plan = self.tsx_presenter()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"track")
        plan["montageSha256"] = media.digest(track)
        matte = self.ep / "assets/ciro-test.webm"
        matte.write_bytes(b"matte")
        plan["appearances"][1].update(mode="bust", matte="assets/" + matte.name, matteSha256=media.digest(matte))
        media.save(self.data / "presenter.json", plan)
        self.render(creative=True)
        self.spec["presenterCuts"] = dict(b=dict(startMs=403, endMs=532))
        _, report = self.render(creative=True)
        self.assertTrue(report["timings"]["baseReused"])
        self.assertEqual(self.job["props"]["baseFrames"], [13, 14, 15])
        bust = self.job["props"]["presenter"][1]
        self.assertEqual((bust["startMs"], bust["endMs"], bust["takeStartMs"]), (403, 532, 310))
        self.assertEqual(bust["matte"], matte.name)
        self.render(interval=(400, 450))
        self.assertEqual(self.job["range"], [12, 13])
        self.assertEqual(self.job["props"]["presenter"], [bust])
        self.assertEqual(self.job["props"]["words"], self.clock["words"])
        for interval in ((310, 403), (532, 630)):
            self.render(interval=interval)
            self.assertNotIn("presenter", self.job["props"])

    def test_presenter_cuts_reject_invalid_or_invisible_ranges(self):
        plan = self.presenter_plan()
        for cuts in (
            dict(unknown=dict(endMs=100)), dict(a=None), dict(a=dict(mode="circle")),
            dict(a=dict(startMs=True)), dict(a=dict(endMs=201)), dict(b=dict(startMs=309)),
            dict(b=dict(startMs=550, endMs=550)), dict(b=dict(startMs=311, endMs=319)),
        ):
            with self.subTest(cuts=cuts), self.assertRaises(ValueError):
                media.visible_plan(plan, cuts)
        self.spec["presenterCuts"] = []
        with self.assertRaisesRegex(ValueError, "presenterCuts"):
            self.render(creative=True)

    def test_real_mp4_sparse_shots_obey_boundaries_and_leave_the_background_intact(self):
        media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=440:d=1:r=48000", self.voice)
        self.clock["source"]["sha256"] = media.digest(self.voice)
        media.save(self.data / "technical.json", self.clock)
        media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=blue:s=1080x1920:d=1:r=30",
                  "-preset", "ultrafast", self.clip)
        track = self.ep / "assets/ciro.mp4"
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=red:s=540x960:d=1:r=24", track)
        plan = self.presenter_plan()
        plan["montageSha256"] = media.digest(track)
        plan["appearances"][-1]["status"] = "ready"
        media.save(self.data / "presenter.json", plan)
        self.spec["presenterCaptions"] = True

        async def exercise():
            async with exclusive(media.ROOT / ".runtime/production-render.lock"):
                movie, report = self.render(creative=True)
                self.assertEqual(report["timings"]["presenterFrames"], 20)
                def levels(crop, field="YAVG"):
                    stats = media.run("ffmpeg", "-v", "error", "-i", movie, "-vf",
                                      f"crop={crop},signalstats,metadata=print:key=lavfi.signalstats.{field}:file=-",
                                      "-an", "-f", "null", "-")
                    return [float(line.split("=")[-1]) for line in stats.splitlines() if field + "=" in line]
                full = levels("32:32:480:600")
                self.assertEqual(len(full), 30)
                self.assertTrue(all(70 < sample < 100 for sample in full[:6] + full[25:]), full)
                self.assertTrue(all(32 < sample < 55 for sample in full[6:25]), full)
                inset = levels("16:16:840:1272")
                self.assertTrue(all(sample > 63 for sample in inset[11:18]), inset)
                captions = levels("660:200:180:1400", "YMAX")
                self.assertTrue(all(sample >= 210 for sample in captions[2:6]), captions)
                self.assertTrue(all(sample < 140 for sample in captions[:2] + captions[6:]), captions)

                # A director can extend the studio layer only on the hook. The
                # event, cue, absolute frame and actual cut share one time base.
                (self.ep / "scenes/light.tsx").write_text("""
                    import Style from '@studio/presenter-art';
                    export default function Light(props) {
                      const {appearance, progress, timeMs, events, words, frame} = props;
                      const flash = appearance.role === 'hook' && timeMs >= events.light.atMs
                        && words[0].text === 'llega' && progress === 1 && frame === 5;
                      return <><Style {...props}/>{flash &&
                        <div style={{position:'absolute',background:'white',inset:'550px 460px 1280px 430px'}}/>}</>;
                    }
                """)
                self.spec.update(presenterOverlay="scenes/light.tsx", events=[dict(id="light", atMs=145)])
                movie, marked = self.render(creative=True)
                self.assertEqual(marked["timings"]["presenterFrames"], 20)
                self.assertEqual(report["mix"], marked["mix"])
                self.assertEqual([i for i, y in enumerate(levels("32:32:480:600")) if y > 205], [5])
                self.assertTrue(all(y > 180 for y in levels("660:200:180:1400", "YMAX")[2:6]))

                # A moving portrait can cross the top of the canvas, while its
                # custom foreground is visible even far outside the circle.
                take = plan["appearances"][1]
                take["path"] = [dict(atMs=300, x=100, y=160, scale=1.6),
                                dict(atMs=600, x=1000, y=160, scale=1.6)]
                plan["appearances"] = [take]
                media.save(self.data / "presenter.json", plan)
                (self.ep / "scenes/light.tsx").write_text("""
                    export default function Light({appearance, frame}) {
                      const {left, width} = appearance.placement;
                      if (frame !== 13 || Math.abs(left + width/2 - 500) > 0.01) return null;
                      return <div style={{position:'absolute',background:'white',inset:'1770px 0 0 950px'}}/>;
                    }
                """)
                movie, moved = self.render(creative=True)
                self.assertEqual(moved["timings"]["presenterFrames"], 9)
                self.assertEqual([i for i, y in enumerate(levels("16:16:492:152")) if y > 65], [12, 13, 14])
                self.assertEqual([i for i, y in enumerate(levels("32:32:990:1820")) if y > 205], [13])

        asyncio.run(exercise())

    def test_sparse_failure_uses_complete_compositor_with_same_presenter_props(self):
        self.fake_encoder()
        plan = self.presenter_plan()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"track")
        plan["montageSha256"] = media.digest(track)
        media.save(self.data / "presenter.json", plan)
        self.spec["presenterCaptions"] = True
        with (mock.patch.object(media, "ready_picture", return_value=True),
              mock.patch.object(media, "overlay_video", side_effect=RuntimeError("sparse job failed"))):
            _, report = self.render(creative=True)
        self.assertTrue(report["timings"]["presenterFallback"])
        self.assertEqual(self.job["range"], [0, 29])
        self.assertNotIn("frames", self.job)
        self.assertEqual(self.job["props"]["presenter"][0]["captions"][0]["text"], "llega")

    def test_real_full_matte_keeps_background_and_foreground_on_both_sparse_routes(self):
        # Blue background, transparent left half, red presenter and white first source
        # frame. The opaque stand-in is black, so a missing layer is observable.
        def color(target, value, fps, size):
            media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
                      f"color={value}:s={size}:d=1:r={fps}", "-preset", "ultrafast", target)

        media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=440:d=1:r=48000", self.voice)
        self.clock["source"]["sha256"] = media.digest(self.voice)
        media.save(self.data / "technical.json", self.clock)
        plan = self.tsx_presenter()
        (self.ep / self.spec["entry"]).write_text(
            "export default () => <div style={{position:'absolute',inset:0,background:'blue'}}/>;")
        (self.ep / "scenes/front.tsx").write_text("""
            export default ({appearance}) => appearance.matte &&
              <div style={{position:'absolute',background:'white',left:40,top:50,width:160,height:160}}/>;
        """)
        color(self.clip, "blue", 30, "1080x1920")
        color(self.ep / "assets/ciro.mp4", "black", 24, "360x640")
        hook, _, closing = plan["appearances"]
        plan["appearances"] = [hook, closing]
        hook.update(integrateBackground=True)
        closing.update(status="ready", integrateBackground=True, startMs=730)
        run = media.run

        def synthesize(*args):
            if args[0] != "node":
                return run(*args)
            self.assertEqual(args[args.index("--quality") + 1], "accurate")
            frames = round(24 * (args[args.index("--end-sec") + 1] - args[args.index("--start-sec") + 1]))
            run("ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                "color=red:s=360x640:d=1:r=24,format=yuva420p,drawbox=color=white:t=fill:enable='eq(n,0)',"
                "drawbox=w=180:h=640:color=black@0:t=fill:replace=1",
                "-frames:v", frames, "-c:v", "libvpx-vp9", "-deadline", "realtime", args[args.index("--out") + 1])
            return json.dumps(dict(ok=True, framesTotal=frames, framesSegmented=frames))

        with mock.patch.object(media, "run", side_effect=synthesize):
            self.assertEqual(media.prepare_presenter(self.ep, plan)["segmented"], 2)
        media.save(self.data / "presenter.json", plan)

        async def exercise():
            async with exclusive(media.ROOT / ".runtime/production-render.lock"):
                for scene in (self.spec, dict(version=2, video="assets/clip.mp4")):
                    self.spec = dict(**scene, presenterOverlay="scenes/front.tsx", presenterCuts={"c": {"startMs": 760}})
                    media.save(self.data / "editorial.json", self.spec)
                    if "entry" in scene:
                        media.prerender_base(self.ep)
                    movie, report = self.render(creative=True)
                    if "entry" in scene:
                        self.assertTrue(report["timings"]["baseReused"])
                    else:
                        self.assertEqual(report["timings"]["presenterFrames"], 13)

                    def levels(x, y):
                        stats = run("ffmpeg", "-v", "error", "-i", movie, "-vf",
                                    f"crop=32:32:{x}:{y},signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
                                    "-an", "-f", "null", "-")
                        return [float(s.split("=")[-1]) for s in stats.splitlines() if "YAVG=" in s]

                    self.assertTrue(all(32 < y < 55 for y in levels(200, 530)))
                    person = levels(810, 530)
                    self.assertEqual(len(person), 30)
                    self.assertEqual([i for i, y in enumerate(person) if y > 210], [0, 23])
                    self.assertTrue(all(70 < y < 100 for y in person[1:6] + person[24:]))
                    self.assertTrue(all(32 < y < 55 for y in person[6:23]))
                    self.assertEqual([i for i, y in enumerate(levels(90, 90)) if y > 210],
                                     [*range(6), *range(23, 30)])

        asyncio.run(exercise())

    def test_both_picture_routes_use_the_same_visible_takes_and_absolute_preview_clock(self):
        self.fake_encoder()
        plan = self.presenter_plan()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"track")
        plan["montageSha256"] = media.digest(track)
        media.save(self.data / "presenter.json", plan)
        proof = self.render(creative=True)
        actual = self.job["props"]["presenter"]
        self.assertEqual([a["id"] for a in actual], ["a", "b"])
        self.assertEqual(self.job["props"]["baseVideo"], "clip.mp4")
        self.assertEqual(Path(self.job["entry"]).name, "Presenter.tsx")
        self.render(interval=(371, 860))
        self.assertEqual(self.job["range"], [12, 25])
        self.assertEqual(self.job["props"]["presenter"], [actual[1]])
        plan["appearances"][1]["side"] = "left"
        media.save(self.data / "presenter.json", plan)
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=proof)
        plan["appearances"][1]["side"] = "right"
        media.save(self.data / "presenter.json", plan)
        self.spec = dict(version=2, entry="scenes/story.tsx")
        (self.ep / self.spec["entry"]).write_text("scene")
        self.render(creative=True)
        self.assertEqual(self.job["props"]["presenter"], actual)
        self.assertNotIn("baseVideo", self.job["props"])
        track.write_bytes(b"different source")
        with self.assertRaisesRegex(ValueError, "pista de Ciro"):
            self.render(creative=True)
        media.save(self.data / "brief.json", dict(presenter=False))
        self.render(creative=True)
        self.assertNotIn("presenter", self.job["props"])

    def tsx_presenter(self):
        plan = self.presenter_plan()
        media.save(self.data / "voice-clock.json", self.clock)
        self.spec = dict(version=2, entry="scenes/story.tsx")
        (self.ep / self.spec["entry"]).write_text(
            """import {AbsoluteFill} from 'remotion';
            export default function Story({frame}) {
              return <AbsoluteFill style={{background: frame < 15 ? '#283450' : '#eae87c'}}/>;
            }"""
        )
        media.save(self.data / "editorial.json", self.spec)
        return plan

    def test_one_direct_pass_when_flow_finishes_first(self):
        self.fake_encoder()
        plan = self.tsx_presenter()
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"presenter")
        plan["montageSha256"] = media.digest(track)
        plan["appearances"][-1]["status"] = "ready"
        media.save(self.data / "presenter.json", plan)
        self.render(creative=True)
        self.assertEqual(len(self.jobs), 1)
        self.assertNotIn("frames", self.job)
        self.assertEqual(len(self.job["props"]["presenter"]), 3)
        self.assertFalse((self.ep / "work/base-cache").exists())

    def test_cache_tracks_author_inputs_excludes_only_presenter_and_rejects_damage(self):
        self.fake_encoder()
        plan = self.tsx_presenter()
        media.save(self.data / "presenter.json", plan)
        self.assertFalse(media.prerender_base(self.ep)["cached"])
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"presenter")
        plan["montageSha256"] = media.digest(track)
        media.save(self.data / "presenter.json", plan)
        self.assertTrue(media.prerender_base(self.ep)["cached"])
        (self.ep / "work/base-cache/4.png").write_bytes(b"tampered")
        self.assertFalse(media.prerender_base(self.ep)["cached"])
        self.assertNotIn("ciro.mp4", self.public)
        (self.ep / "assets/ciro-story.webp").write_bytes(b"asset")
        self.assertFalse(media.prerender_base(self.ep)["cached"])
        self.assertIn("ciro-story.webp", self.public)
        self.spec["events"] = [dict(id="light", atMs=225)]
        media.save(self.data / "editorial.json", self.spec)
        self.assertFalse(media.prerender_base(self.ep)["cached"])
        (self.ep / self.spec["entry"]).write_text("different scene")
        self.assertFalse(media.prerender_base(self.ep)["cached"])
        self.assertTrue(media.prerender_base(self.ep)["cached"])
        self.assertFalse(any("presenter" in job["props"] for job in self.jobs))

    def test_missing_then_recovered_only_composes_visible_windows(self):
        self.fake_encoder()
        plan = self.tsx_presenter()
        for row in plan["appearances"]:
            row["status"] = "substituted"
        media.save(self.data / "presenter.json", plan)
        self.render(creative=True)
        self.assertEqual(len(self.jobs), 1)
        self.assertIsNone(self.job["frames"])
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"new montage")
        plan["montageSha256"] = media.digest(track)
        for row in plan["appearances"]:
            row["status"] = "recovered"
        media.save(self.data / "presenter.json", plan)
        _, report = self.render(creative=True)
        self.assertTrue(report["timings"]["baseReused"])
        self.assertEqual(len(self.jobs), 2)
        self.assertEqual(self.job["frames"], [*range(6), *range(10, 19), *range(25, 30)])
        self.assertEqual(self.job["props"]["baseFrames"], list(range(10, 19)))

    def test_real_composition_can_recover_ciro_without_authoring_or_mixing_again(self):
        media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=440:d=1:r=48000", self.voice)
        self.clock["source"]["sha256"] = media.digest(self.voice)
        media.save(self.data / "technical.json", self.clock)
        plan = self.tsx_presenter()
        track = self.ep / "assets/ciro.mp4"

        async def exercise():
            async with exclusive(media.ROOT / ".runtime/production-render.lock"):
                media.save(self.data / "presenter.json", plan)
                self.assertFalse(media.prerender_base(self.ep)["cached"])
                media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=red:s=540x960:d=1:r=24", track)
                plan["montageSha256"] = media.digest(track)
                media.save(self.data / "presenter.json", plan)
                first, before = self.render(creative=True)
                self.assertTrue(before["timings"]["baseReused"])
                self.assertEqual(before["frames"], 30)
                plan["appearances"][-1]["status"] = "recovered"
                media.save(self.data / "presenter.json", plan)
                with mock.patch.object(media, "run", wraps=media.run) as invoked:
                    second, after = self.render(creative=True)
                self.assertTrue(after["timings"]["baseReused"])
                self.assertEqual(after["mix"], before["mix"])
                self.assertNotEqual(media.digest(first), media.digest(second))
                self.assertFalse(any(media.SCRIPTS / "mix.py" in p.args for p in invoked.call_args_list))
                # Check the work proof, away from the inset. A missing or
                # misnumbered background would flash black through this window.
                stats = media.run("ffmpeg", "-v", "error", "-i", second, "-vf",
                                  "crop=32:32:480:600,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
                                  "-an", "-f", "null", "-")
                y = [float(line.split("=")[-1]) for line in stats.splitlines() if "YAVG=" in line]
                self.assertEqual(len(y), 30)
                self.assertTrue(all(70 <= level < 115 for level in y[:6] + y[25:]))
                self.assertTrue(all(45 <= level < 70 for level in y[6:15]))
                self.assertTrue(all(level > 170 for level in y[15:25]))

        asyncio.run(exercise())

    def test_cutout_only_for_visible_bust_and_fallback_to_tracked_circle(self):
        (self.ep / "work").mkdir()
        (self.ep / "assets/ciro.mp4").write_bytes(b"track")
        plan = self.presenter_plan()
        inset = plan["appearances"][1]
        inset["mode"] = "bust"
        heads = [dict(atMs=470, x=.4, y=.1, w=.2, h=.25)]

        def run(*args):
            if args[0] == "ffmpeg":
                return "lavfi.signalstats.YAVG=114"
            if args[1].name == "presenter-track.mjs":
                self.assertEqual(media.read(args[-1]), [dict(startMs=310, endMs=630)])
                return json.dumps([heads])
            self.assertIn("--no-preserve-timeline", args)
            self.assertGreater(args[args.index("--start-sec") + 1], 0)
            self.assertLess(args[args.index("--end-sec") + 1], 1)
            args[args.index("--out") + 1].write_bytes(b"matte")
            return '{"ok":true,"framesTotal":8,"framesSegmented":8}'

        with mock.patch.object(media, "run", side_effect=run):
            media.prepare_presenter(self.ep, plan)
        self.assertEqual(inset["mode"], "bust")
        matte = self.ep / inset["matte"]
        self.assertEqual(inset["matteSha256"], media.digest(matte))
        self.fake_encoder()
        media.save(self.data / "presenter.json", plan)
        self.render(creative=True)
        self.assertEqual(self.job["props"]["presenter"][1]["matte"], matte.name)
        matte.write_bytes(b"stale")
        with self.assertRaisesRegex(ValueError, "recorte"):
            self.render(creative=True)
        plan = self.presenter_plan()
        inset = plan["appearances"][1]
        inset["mode"] = "bust"
        with (mock.patch.object(media, "run", side_effect=run),
              mock.patch.object(media, "_presenter_cutout", side_effect=RuntimeError("Vision unavailable"))):
            media.prepare_presenter(self.ep, plan)
        self.assertEqual(inset["requestedMode"], "bust")
        self.assertEqual(inset["mode"], "circle")
        self.assertEqual(inset["heads"], heads)
        self.assertEqual(inset["status"], "recovered")

    def test_full_cutout_cache_tracks_the_actual_take_and_recovers_corrupt_bytes(self):
        track = self.ep / "assets/ciro.mp4"
        track.write_bytes(b"first take")
        plan = self.presenter_plan()
        hook, _, missing = plan["appearances"]
        plan["appearances"] = [hook, missing]
        missing["integrateBackground"] = True

        def matte(source, folder, row):
            path = folder / "subject.webm"
            path.write_bytes(source.read_bytes() + str(row["endMs"]).encode())
            return path

        with mock.patch.object(media, "_presenter_cutout", side_effect=matte) as segment:
            self.assertEqual(media.prepare_presenter(self.ep, plan), dict(segmentationMs=0, segmented=0, reused=0, fallbacks=0))
            segment.assert_not_called()
            hook["integrateBackground"] = True
            self.assertEqual(media.prepare_presenter(self.ep, plan)["segmented"], 1)
            original = self.ep / hook["matte"]
            hook["handoff"] = "Nueva gráfica, misma toma."
            self.assertEqual(media.prepare_presenter(self.ep, plan)["reused"], 1)
            original.write_bytes(b"broken")
            self.assertEqual(media.prepare_presenter(self.ep, plan)["segmented"], 1)
            self.assertEqual(media.digest(original), hook["matteSha256"])
            hook["endMs"] = 180
            self.assertEqual(media.prepare_presenter(self.ep, plan)["segmented"], 1)
            track.write_bytes(b"new take")
            self.assertEqual(media.prepare_presenter(self.ep, plan)["segmented"], 1)
            self.assertEqual(segment.call_count, 4)
            self.assertNotIn("matte", missing)
            hook["integrateBackground"] = False
            media.prepare_presenter(self.ep, plan)
            self.assertNotIn("matte", hook)

    def test_full_art_can_mix_studio_and_cutout_in_the_same_episode(self):
        plan = self.presenter_plan()
        hook, _, closing = plan["appearances"]
        plan.update(fullArt=True, appearances=[hook, closing])
        hook.update(handoff="La acción cruza el primer plano.")
        closing.update(status="ready", integrateBackground=True)
        (self.ep / "assets/ciro.mp4").write_bytes(b"track")

        def segment(source, folder, row):
            self.assertIs(row, closing)
            matte = folder / "subject.webm"
            matte.write_bytes(b"transparent")
            return matte

        with mock.patch.object(media, "_presenter_cutout", side_effect=segment) as cut:
            media.prepare_presenter(self.ep, plan)
            cut.assert_called_once()
        media.save(self.data / "presenter.json", plan)
        self.fake_encoder()
        with mock.patch.object(media, "ready_picture", return_value=True):
            self.render(creative=True)
        props = self.job["props"]
        self.assertIn("presenterArt", props)
        first, last = props["presenter"]
        self.assertEqual(first["handoff"], hook["handoff"])
        self.assertNotIn("matte", first)
        self.assertTrue(last["matte"])
        self.assertEqual(props["baseFrames"], list(range(25, 30)))

    def test_full_matte_fallback_keeps_ciro_art_and_captions_without_decoding_opaque_background(self):
        plan = self.presenter_plan()
        hook, _, end = plan["appearances"]
        plan.update(fullArt=True, appearances=[hook, end])
        hook.update(integrateBackground=True, matte="old.webm", matteSha256="old")
        (self.ep / "assets/ciro.mp4").write_bytes(b"original")
        with mock.patch.object(media, "_presenter_cutout", side_effect=RuntimeError("Vision unavailable")):
            stats = media.prepare_presenter(self.ep, plan)
            self.assertEqual(stats["fallbacks"], 1)
            self.assertEqual(stats["errors"][0]["detail"], "Vision unavailable")
            self.assertEqual(stats["errors"][0]["appearance"], hook["id"])
        self.assertEqual((hook["mode"], hook["status"], hook["fallbackReason"]), ("full", "ready", "MATTE_UNAVAILABLE"))
        self.assertNotIn("matteSha256", hook)
        media.save(self.data / "presenter.json", plan)
        self.fake_encoder()
        with mock.patch.object(media, "ready_picture", return_value=True):
            self.render(creative=True)
        props = self.job["props"]
        self.assertIn("presenterArt", props)
        self.assertEqual(props["baseFrames"], [])
        self.assertEqual(self.job["frames"], list(range(6)))
        item, = props["presenter"]
        self.assertTrue(item["integrateBackground"])
        self.assertNotIn("matte", item)
        self.assertEqual(item["captions"][0]["text"], "llega")

    def test_matte_cache_stages_a_verified_copy_and_only_reuses_installed_assets(self):
        import delivery
        import presenter

        def segment(source, folder, row):
            matte = folder / "ciro.webm"
            matte.write_bytes(b"transparent")
            return matte

        def stage(name):
            staging = self.ep / "work" / name
            (staging / "assets").mkdir(parents=True)
            (staging / "assets/ciro.mp4").write_bytes(b"montage")
            media.save(staging / "work/flow.json", {})
            media.save(staging / "data/upstream-context.json", {})
            row = dict(id="hook", status="ready", mode="full", integrateBackground=True, startMs=0, endMs=200)
            plan = dict(appearances=[row])
            stats = media.prepare_presenter(staging, plan, cache_root=self.ep)
            self.assertTrue(presenter.complete(staging, plan))
            media.save(staging / "data/presenter.json", plan)
            return staging, row["matte"], stats

        with mock.patch.object(media, "_presenter_cutout", side_effect=segment) as cut:
            _, name, first = stage("abandoned")
            self.assertEqual(first["segmented"], 1)
            original = self.ep / name
            self.assertFalse(original.exists())
            pending, _, second = stage("pending")
            self.assertEqual(second["segmented"], 1)
            self.assertFalse(original.exists())
            with delivery.replace_presenter(self.ep, pending):
                self.assertEqual(original.read_bytes(), b"transparent")
            revision, _, third = stage("revision")
            self.assertEqual(third["reused"], 1)
            (revision / name).write_bytes(b"discarded edit")
            self.assertEqual(original.read_bytes(), b"transparent")
            original.write_bytes(b"damaged")
            repaired, _, fourth = stage("repair")
            self.assertEqual(fourth["segmented"], 1)
            self.assertEqual((repaired / name).read_bytes(), b"transparent")
            self.assertEqual(original.read_bytes(), b"damaged")
            self.assertEqual(cut.call_count, 3)

    def test_mismatched_voice_timing_picture_audio_or_range_never_falls_back_on_promotion(self):
        self.fake_encoder()
        proof = self.render(creative=True)
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=proof, interval=(0, 500))
        self.clock["words"][0]["endMs"] = 900
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=proof)
        self.clock["words"][0]["endMs"] = 600
        self.spec["ducking"] = dict(reductionDb=4)
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=proof)
        del self.spec["ducking"]
        self.clip.write_bytes(b"edited")
        with self.assertRaisesRegex(ValueError, "Cambió"):
            self.render(reuse_proof=proof)
        self.assertEqual(self.encodes, 2)

    def test_invalid_cache_is_ignored_and_never_accepted_as_a_required_proof(self):
        self.fake_encoder()
        movie, report = self.render(creative=True)
        damaged = dict(report, lufs=-6)
        media.save(movie.parent / "report.json", damaged)
        with self.assertRaisesRegex(ValueError, "candidato creativo"):
            self.render(reuse_proof=(movie, damaged))
        _, regenerated = self.render(creative=True)
        self.assertFalse(regenerated["mediaReused"])
        self.assertEqual(regenerated["lufs"], -16)
        movie.unlink()
        movie.symlink_to(self.clip)
        self.render(creative=True)
        self.assertFalse(movie.is_symlink())
        self.assertEqual(self.clip.read_bytes(), b"clip")
        self.assertEqual(self.encodes, 6)
