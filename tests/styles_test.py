"""Real local packaging and synthetic receipts. These tests never invoke a remote connector."""

import asyncio
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packages/production"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/workflows"))
import media
import styles
from video_access import VideoAccess, VideoAccessError


class StylesTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.runtime = SimpleNamespace(projects=self.root, project_id="project", run_worker=self.worker)
        self.calls = 0
        self.snapshot = self.root / "project/work/style"

    async def worker(self, *args, **kwargs):
        self.calls += 1
        self.assertEqual(args[3:5], ("fabrica_auditor_caged", "review"))
        result = {
            "profile": {k: "Tinta" for k in styles.STYLE["properties"]} | {"musicAllowed": False},
            "examples": [],
            "uncertainty": "Simulación",
        }
        if "videos" not in kwargs:
            self.assertTrue(kwargs["images"][0].is_relative_to(kwargs["audit_dir"]))
            return result, "visual"
        path = kwargs["videos"]["Referencia"]
        sha = media.digest(path)
        info = media.probe(path)
        duration = float(info["streams"][0]["duration"])
        audio = any(s["codec_type"] == "audio" for s in info["streams"])
        result["videoReads"] = []
        for i in range(3):
            a, b = i * duration / 3, (i + 1) * duration / 3
            result["examples"].append(
                dict(start=a, end=b, action="Sube", change="Abre", narration="Pausa", sound="Ambiente")
            )
            result["videoReads"].append(
                dict(video="Referencia", sha256=sha, frames=12, audio=audio, start=a, end=b)
            )
        return result, "auditor"

    def video(self, sound=True):
        path = self.root / "sample.mp4"
        audio = ["-f", "lavfi", "-i", "sine=f=330:d=15"] if sound else []
        media.run(
            "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=90x160:d=15:r=30", *audio, path
        )
        return path

    async def test_explicit_full_study_retains_audio_gaps_and_reuses_the_same_director(self):
        path = self.video()
        sha = media.digest(path)
        def row(a, b, **kw):
            return dict(dict(video="ReferenciaNarrativa", sha256=sha, frames=5, audio=True, start=a, end=b), **kw)
        self.runtime.note = mock.Mock()
        self.runtime.run_worker = mock.AsyncMock(side_effect=[
            (dict(observations="La pregunta nace al caer", videoReads=[
                row(0, 7), row(7, 15, audio=False), row(7, 15, sha256="ajena")]), "director"),
            (dict(observations="Vuelve el golpe", videoReads=[row(7, 15)]), "director")])
        request = dict(delivery="creative", narrativeReference=str(path), referenceRange="full")
        text, refs = await styles.prepare_narrative(self.runtime, request)
        calls = self.runtime.run_worker.await_args_list
        self.assertEqual(len(calls), 2)
        self.assertTrue(all(c.args[2:5] == ("Dirección audiovisual", "fabrica_director", "creative")
                            and c.kwargs["allow_network"] and c.kwargs["retain_session"] for c in calls))
        self.assertIn("audio", calls[1].args[0])
        self.assertEqual(calls[1].args[5], self.runtime.reference_session)
        self.assertIn("Vuelve el golpe", text)
        self.assertIn("nace al caer", text)
        self.assertEqual(await styles.prepare_narrative(self.runtime, request), (text, refs))
        self.runtime.portable_styles = True
        compact, media_again = await styles.prepare_narrative(self.runtime, request)
        self.assertEqual(media_again, refs)
        self.assertIn("analysis.json", compact)
        self.assertIn("study.observations", compact)
        self.assertNotIn("Vuelve el golpe", compact)
        self.runtime.reference_session = None
        recovered, _ = await styles.prepare_narrative(self.runtime, request)
        self.assertIn("study.observations", recovered)
        self.assertEqual(len(calls), 2)
        record = self.snapshot.parent / "narrative/analysis.json"
        item = media.read(record)
        item["study"]["reads"].pop()
        media.save(record, item)
        with self.assertRaisesRegex(ValueError, "estudio"):
            await styles.prepare_narrative(self.runtime, request)

    async def test_full_study_rejects_sparse_images_and_accepts_silent_source(self):
        movie = self.video(sound=False)
        sha = media.digest(movie)
        row = dict(video="ReferenciaNarrativa", sha256=sha, frames=2, audio=False, start=0, end=15)
        with self.assertRaisesRegex(ValueError, "huecos"):
            styles.full_coverage(movie, sha, [row])
        self.assertEqual(styles.full_coverage(movie, sha, [dict(row, frames=5)]), 15)

    async def test_narrative_reference_is_pinned_and_reused_independently_of_style(self):
        path = self.video()
        request = dict(style="reference", styleReference=str(path), narrativeReference=str(path))

        async def analyze(*args, **kwargs):
            self.assertEqual(args[4], "creative")
            data, who = await self.worker(*args[:4], "review", *args[5:], **kwargs)
            self.assertNotIn("story", args[1]["properties"])
            data["examples"] = [dict(start=5, end=7, action="Cae la reja", narration="Se corta el paso",
                                     change="El río se desvía", sound="El agua se silencia")]
            return data, who

        self.runtime.run_worker = analyze
        self.assertEqual(await styles.prepare_narrative(self.runtime, {}), ("", {}))
        prompt, refs = await styles.prepare_narrative(self.runtime, request)
        self.assertIn("El río se desvía", prompt)
        copy = refs["ReferenciaNarrativa"]
        self.assertEqual(media.digest(copy), media.digest(path))
        await styles.prepare_style(self.runtime, request)
        self.runtime.project_id = "second"
        await styles.prepare_narrative(self.runtime, dict(request, style="free"))
        self.assertEqual(self.calls, 1)
        self.runtime.project_id = "project"
        path.unlink()
        self.assertEqual(await styles.prepare_narrative(self.runtime, request), (prompt, refs))
        copy.write_bytes(b"alterado")
        with self.assertRaisesRegex(ValueError, "cambió"):
            await styles.prepare_narrative(self.runtime, request)

    async def test_role_reversal_uses_the_same_observations_and_can_resume_a_pinned_v1_project(self):
        path = self.video()
        request = dict(style="reference", styleReference=str(path), narrativeReference=str(path))
        await styles.prepare_style(self.runtime, request)
        prompt, _ = await styles.prepare_narrative(self.runtime, request)
        self.assertIn("Sube", prompt)
        self.assertEqual(self.calls, 1)
        record = self.snapshot.parent / "narrative/analysis.json"
        item = media.read(record)
        item["version"] = 1
        item["analysis"]["story"] = [dict(start=0, end=15, idea="La fuga", action="Abre",
                                          consequence="Escapa", sound="Alarma")]
        item["checksum"] = styles._hash(item["analysis"])
        media.save(record, item)
        before = media.digest(record)
        path.unlink()
        prompt, _ = await styles.prepare_narrative(self.runtime, request)
        self.assertIn("Escapa", prompt)
        self.assertEqual(self.calls, 1)
        self.assertEqual(media.digest(record), before)

    async def test_analyze_once_per_hash_and_pin_references(self):
        path = self.video()
        request = dict(style="reference", styleReference=str(path))
        context = await styles.prepare_style(self.runtime, request)
        self.assertEqual(self.calls, 1)
        self.assertEqual(len(context[2]), 3)
        self.assertTrue(all(p.is_file() and p.is_relative_to(self.snapshot) for p in context[2].values()))
        manifest = media.read(self.snapshot / "manifest.json")
        self.assertEqual(manifest["analysis"], [media.digest(path)])
        self.runtime.project_id = "second"
        await styles.prepare_style(self.runtime, request)
        self.assertEqual(self.calls, 1)
        self.runtime.project_id = "project"
        path.unlink()
        self.assertEqual(await styles.prepare_style(self.runtime, request), context)
        (self.snapshot / "guide.md").write_text("Otro")
        with self.assertRaisesRegex(ValueError, "cambió"):
            await styles.prepare_style(self.runtime, request)

    async def test_receipt_requires_full_sound_and_temporal_detail(self):
        path = self.video()
        data, _ = await self.worker(
            None, None, None, "fabrica_auditor_caged", "review", videos={"Referencia": path}
        )
        data["videoReads"][1]["audio"] = False
        with self.assertRaisesRegex(ValueError, "audio"):
            styles._verify_analysis(data, media.digest(path), 15, True)
        data["videoReads"] = [dict(data["videoReads"][0], start=0, end=15, frames=1)]
        with self.assertRaisesRegex(ValueError, "detalle"):
            styles._verify_analysis(data, media.digest(path), 15, True)

    async def test_incomplete_analysis_recovers_only_the_missing_range(self):
        path = self.video()

        async def partial(*args, **kwargs):
            data, session = await self.worker(*args, **kwargs)
            if self.calls == 1:
                del data["videoReads"][1]
                del data["examples"][1]
            else:
                self.assertIn("[5.0000, 10.0000)", args[0])
                self.assertNotIn("[0.0000, 5.0000)", args[0])
                self.assertEqual(args[5], session)
                self.assertEqual(kwargs["video_mode"], "supplement")
                data.update(videoReads=data["videoReads"][1:2], examples=data["examples"][1:2])
            return data, session

        self.runtime.run_worker = partial
        await styles.prepare_style(self.runtime, dict(style="reference", styleReference=str(path)))
        item = media.read(self.snapshot / "analysis.json")[0]
        self.assertEqual(self.calls, 2)
        self.assertEqual(len(item["analysis"]["videoReads"]), 3)
        self.assertEqual([e["start"] for e in item["analysis"]["examples"]], [0, 5, 10])
        self.assertEqual(item["reviewer"], "auditor")

    async def test_narrative_patch_keeps_original_receipts_without_replaying_the_whole_movie(self):
        path = self.video()
        async def partial(*args, **kwargs):
            data, session = await self.worker(*args[:4], "review", *args[5:], **kwargs)
            if self.calls == 1:
                data["examples"] = []
            else:
                self.assertIn("detalle", args[0])
                self.assertEqual((args[5], kwargs["video_mode"]), (session, "supplement"))
                data.update(videoReads=[], examples=data["examples"][-1:])
            return data, session

        self.runtime.run_worker = partial
        await styles.prepare_narrative(self.runtime, dict(narrativeReference=str(path)))
        result = media.read(self.snapshot.parent / "narrative/analysis.json")["analysis"]
        self.assertEqual(len(result["videoReads"]), 3)
        self.assertEqual(self.calls, 2)
        result["videoReads"][1]["frames"] = 0
        with self.assertRaisesRegex(ValueError, "huecos visuales"):
            styles._verify_analysis(result, media.digest(path), 15, True)

    async def test_still_and_silent_video(self):
        image = self.root / "anchor.png"
        image.write_bytes(b"image")
        _, images, videos = await styles.prepare_style(
            self.runtime, dict(style="reference", styleReference=str(image))
        )
        self.assertEqual(images, [self.snapshot / "reference.png"])
        self.assertFalse(videos)
        clip = self.video(False)
        await styles.prepare_style(self.runtime, dict(style="reference", styleReference=str(clip)))
        self.assertFalse(media.read(self.snapshot / "analysis.json")[0]["audio"])

    async def test_concurrent_jobs_share_a_single_validated_interpretation(self):
        image = self.root / "board.png"
        image.write_bytes(b"shared")
        request = dict(style="reference", styleReference=str(image))

        async def slow(*args, **kwargs):
            await asyncio.sleep(0.05)
            return await self.worker(*args, **kwargs)

        tasks = [
            styles.prepare_style(
                SimpleNamespace(projects=self.root, project_id=name, run_worker=slow), request
            )
            for name in ("one", "two")
        ]
        first, second = await asyncio.gather(*tasks)
        self.assertEqual(self.calls, 1)
        self.assertEqual(first[0], second[0])
        self.assertNotEqual(first[1], second[1])
        cache = next((self.root / ".runtime/style-analysis").glob("*.json"))
        record = media.read(cache)
        record["analysis"]["profile"]["name"] = "Texto ajeno"
        media.save(cache, record)
        with self.assertRaisesRegex(ValueError, "alterado"):
            await styles.prepare_style(self.runtime, request)

    async def test_creative_reference_goes_to_director_once_without_auditor(self):
        path = self.video()
        request = dict(style="reference", delivery="creative", styleReference=str(path),
                       narrativeReference=str(path), referenceRange=[1, 3])
        prompt, refs = await styles.prepare_narrative(self.runtime, request)
        self.assertIn("1 a 3", prompt)
        self.assertAlmostEqual(float(media.probe(refs["ReferenciaNarrativa"])["format"]["duration"]), 2, places=1)
        style, images, clips = await styles.prepare_style(self.runtime, request)
        self.assertIn("data/style.json", style)
        self.assertIn(styles.ART_DIRECTION, style)
        self.assertEqual(len(clips), 1)
        self.assertFalse(images)
        path.unlink()
        publication = dict(request, delivery="publication")
        self.assertEqual(await styles.prepare_narrative(self.runtime, publication), (prompt, refs))
        self.assertEqual(await styles.prepare_style(self.runtime, publication), (style, images, clips))
        self.assertEqual(self.calls, 0)

    async def test_free_mode_has_no_prescribed_profile(self):
        prompt, images, videos = await styles.prepare_style(self.runtime, dict(style="free"))
        self.assertIn(styles.ART_DIRECTION, prompt)
        self.assertEqual((images, videos, self.calls), ([], {}, 0))
        self.assertFalse((self.snapshot / "style.json").exists())
        self.assertIn("sha256", media.read(self.snapshot / "manifest.json"))

    async def test_native_styles_have_no_implicit_examples_or_external_dependencies(self):
        with mock.patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(media.ROOT / "library"),
                             FABRICA_OBSIDIAN_REFERENCE=str(self.video())):
            for style, music in (("dada", False), ("obsidian-fable", True), ("relieve", True), ("lupa", True)):
                for mode in ("creative", "publication"):
                    with self.subTest(style=style, mode=mode):
                        text, images, videos = await styles.prepare_style(
                            self.runtime, dict(style=style, delivery=mode), for_script=True
                        )
                        self.assertEqual((images, videos, self.calls), ([], {}, 0))
                        self.assertNotIn("EstiloOpcional", text)
                        self.assertNotIn("cada muestra Estilo", text)
                        profile = media.read(self.snapshot / "style.json")
                        self.assertIs(profile["musicAllowed"], music)
                        for key in ("name", "identity", "motion", "sound"):
                            self.assertIn(profile[key], text)
                        guide = (self.snapshot / "guide.md").read_text()
                        self.assertTrue(guide.strip())
                        self.assertNotIn(guide, text)
                        edit, _, _ = await styles.prepare_style(self.runtime, dict(style=style, delivery=mode))
                        self.assertIn(guide, edit)
                        self.assertIn(styles.ART_DIRECTION, edit)
                        for key in ("safeZones", "framing", "maxFocalSubjectsPerBeat", "zonas seguras"):
                            self.assertNotIn(key, edit)
                        if profile.get("subtitle"):
                            self.assertNotIn(profile["subtitle"], text)
                        for font in profile.get("fonts", []):
                            self.assertTrue((self.snapshot / "fonts" / font["licenseFile"]).is_file())
        self.assertFalse((self.root / "episodes").exists())

    async def test_lupa_keeps_animation_in_the_story_and_local_tools_in_the_montage(self):
        self.runtime.compact = True
        request = dict(style="lupa", delivery="creative")
        with mock.patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(media.ROOT / "library")):
            text, _, _ = await styles.prepare_style(self.runtime, request, for_script=True)
            initial = styles._files(self.snapshot)
            edit, _, _ = await styles.prepare_style(self.runtime, request)
            self.assertEqual(styles._files(self.snapshot), initial)
            profile = media.read(self.snapshot / "style.json")
            self.assertEqual(profile["captionTreatment"], "lupa")
            self.assertEqual(media.read(self.snapshot / "manifest.json")["version"], 2)
            self.assertIn("tinta-lupa --version 2", edit)
            legacy = {k: v for k, v in profile.items() if k != "techniqueHints"}
            self.assertIn("tinta-lupa --version 1", styles.drawing_notes(legacy, version=1))
            self.assertIn("tinta-lupa --version 2", styles.drawing_notes(legacy, version=2))
            for key in ("identity", "motion", "sound"):
                self.assertIn(profile[key], text)
                self.assertIn(profile[key], edit)
            for key in ("Archivo Black", "tinta-lupa", "CAPTION_EMPHASIS", "relevo", "propagacion", "encuadre"):
                self.assertNotIn(key, text)
                self.assertIn(key, edit)
            self.assertEqual(styles.drawing_notes({"id": "dada"}), "")

    async def test_portable_profile_is_short_engine_neutral_and_pinned(self):
        self.runtime.compact = self.runtime.portable_styles = True
        with mock.patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(media.ROOT / "library")):
            for style in ("lupa", "dada", "obsidian-fable", "relieve"):
                with self.subTest(style=style):
                    request = dict(style=style, delivery="creative")
                    text, _, _ = await styles.prepare_style(self.runtime, request, for_script=True)
                    initial = styles._files(self.snapshot)
                    with mock.patch.object(styles, "_read_pack", side_effect=AssertionError("Pack recargado")):
                        edit, _, _ = await styles.prepare_style(self.runtime, request)
                    self.assertEqual(styles._files(self.snapshot), initial)
                    profile = media.read(self.snapshot / "style.json")
                    for prompt in (text, edit):
                        self.assertIn(profile["name"], prompt)
                        self.assertIn(profile["identity"].split(".")[0], prompt)
                        self.assertIn('"musicAllowed":' + str(profile["musicAllowed"]).lower(), prompt)
                        self.assertNotIn("Python", prompt)
                        self.assertNotIn("CAPTION_EMPHASIS", prompt)
                        self.assertNotIn("scenes/film.py", prompt)
                    self.assertLess(len(edit.encode()), 1700)
                    self.assertNotIn("typography", text)
                    self.assertNotIn("techniqueHints", text)
                    self.assertIn("typography", edit)
                    self.assertIn("techniqueHints", edit)
                    if style == "lupa":
                        self.assertIn("tinta-lupa v2", edit)
                        self.assertIn("progresivos", edit)
                        self.assertIn("Archivo Black", edit)
                        self.assertLess(len(text.encode()), 950)
                    elif style == "relieve":
                        self.assertIn("miniaturas-3d v1", edit)
                        self.assertIn('"presenterTreatment":"metal"', edit)

    async def test_portable_projection_treats_derivatives_and_new_styles_as_data(self):
        raw = media.read(media.ROOT / "library/editorial/visual-styles/lupa/style.json")
        derived = dict(raw, id="lupa-derivada")
        self.assertEqual(styles.portable_identity(raw), styles.portable_identity(derived))
        self.assertIn("tinta-lupa --version 2", styles.drawing_notes(derived, version=1))
        self.assertIn("tinta-lupa --version 2", styles.drawing_notes(derived, version=17))
        fresh = dict(id="pliegue", name="Pliegue", identity="Papel fino", motion={"flex": "Curvar", "zoomRange": "nunca"},
                     sound="Roce", musicAllowed=False, presenterTreatment="paper", captionTreatment="progressive",
                     techniqueHints=[{"id": "doblez", "version": 4}, {"id": "escape/orden", "version": 1},
                                     {"id": "comando", "version": True}], typography="Serif",
                     palette=["azul"], variations="Copiar el ejemplo", camera="Siempre al frente")
        folder = self.root / "custom"
        folder.mkdir()
        (folder / "guide.md").write_text("No repetir este plano")
        pack = dict(styleDir=str(folder), name=fresh["name"], version=12, files=styles._files(folder),
                    styleSpec=fresh)
        self.runtime.compact = self.runtime.portable_styles = True
        with mock.patch.object(styles, "_read_pack", return_value=pack):
            edit, _, _ = await styles.prepare_style(self.runtime, dict(style="pliegue", delivery="creative"))
        self.assertEqual(media.read(self.snapshot / "style.json"), fresh)
        for text in ("Curvar", "azul", "Serif", "Papel fino", "doblez v4", "paper", "progresivos"):
            self.assertIn(text, edit)
        for text in ("zoomRange", "Copiar", "Siempre", "comando", "escape", "tinta-lupa", "No repetir"):
            self.assertNotIn(text, edit)
        self.assertLess(len(styles.portable_identity(dict(fresh, palette=["limón"] * 2000)).encode()), 1700)

    async def test_portable_free_and_reference_have_no_early_profile_or_extra_worker(self):
        self.runtime.compact = self.runtime.portable_styles = True
        image = self.root / "sample.png"
        image.write_bytes(b"reference")
        for style in ("free", "reference"):
            request = dict(style=style, delivery="creative")
            if style == "reference":
                request["styleReference"] = str(image)
            writing, images, _ = await styles.prepare_style(self.runtime, request, for_script=True)
            self.assertNotIn("data/style.json", writing)
            self.assertFalse((self.snapshot / "style.json").exists())
            self.assertEqual(bool(images), style == "reference")
            if images:
                image.unlink()
                self.assertIn("Una imagen fija", writing)
            edit, preserved, _ = await styles.prepare_style(self.runtime, request)
            self.assertEqual(images, preserved)
            self.assertIn("data/style.json", edit)
        self.assertEqual(self.calls, 0)

    async def test_obsidian_finish_is_pinned_from_writing_and_stays_local_to_its_style(self):
        request = dict(style="obsidian-fable", delivery="creative")
        with mock.patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(media.ROOT / "library")):
            writing, _, _ = await styles.prepare_style(self.runtime, request, for_script=True)
            profile = media.read(self.snapshot / "style.json")
            finish = [profile[key] for key in ("materials", "lighting", "texture", "variations")]
            with mock.patch.object(styles, "_read_pack", side_effect=AssertionError("Se recargó el catálogo")):
                restored, _, _ = await styles.prepare_style(self.runtime, request)
            for field in finish:
                self.assertTrue(field.strip())
                self.assertIn(field, writing)
                self.assertIn(field, restored)

            image = self.root / "reference.png"
            image.write_bytes(b"reference")
            for style in ("dada", "relieve", "free", "reference"):
                other = dict(style=style, delivery="creative")
                if style == "reference":
                    other["styleReference"] = str(image)
                for writing_stage in (True, False):
                    prompt, _, _ = await styles.prepare_style(self.runtime, other, for_script=writing_stage)
                    for field in finish:
                        self.assertNotIn(field, prompt)

    async def test_identity_and_optional_examples_do_not_rewrite_the_style_pack(self):
        source = self.root / "builtin"
        source.mkdir()
        (source / "guide.md").write_text("Terminal en pantalla")
        profile = dict(id="obsidian-fable", name="Fábula", identity="Siluetas", palette=["azul"],
                       sound="Sonidos secos", motion="Inercia", fonts=[dict(family="Grotesk")],
                       typography={"display": "Tarjetas"}, variations="Panel", musicAllowed=False)
        pack = dict(styleDir=str(source), name=profile["name"], version=1, files=styles._files(source),
                    styleSpec=profile)
        self.runtime.compact = True
        self.runtime.rehearsal = False
        request = dict(style="obsidian-fable", delivery="creative")
        with mock.patch.object(styles, "_read_pack", return_value=pack):
            text, images, videos = await styles.prepare_style(self.runtime, request, for_script=True)
        initial = styles._files(self.snapshot)
        self.assertIn("Siluetas", text)
        self.assertNotIn("Grotesk", text)
        prompt, _, _ = await styles.prepare_style(self.runtime, request)
        for value in ("azul", "Sonidos secos", "Inercia", "Grotesk"):
            self.assertIn(value, prompt)
        for value in ("Panel", "Tarjetas", "Terminal en pantalla"):
            self.assertNotIn(value, prompt)
        self.assertEqual(initial, styles._files(self.snapshot))
        self.assertEqual(media.read(self.snapshot / "style.json"), profile)
        self.assertFalse(images or videos)

    async def test_legacy_pack_retains_seals_but_does_not_direct_the_new_layout(self):
        folder = self.root / "heritage"
        folder.mkdir()
        profile = dict(name="Tinta", identity="Papel artesanal", musicAllowed=False,
                       materials=["Cobre", "Cuero"], safeZones={"bottom": 220},
                       motion={"inertia": "Lenta", "camera": {"zoomRange": [1, 1.1]}},
                       framing="Siempre centrado", position={"y": 820},
                       typography={"display": "Bastón", "anchor": "left"})
        media.save(folder / "style.json", profile)
        (folder / "guide.md").write_text("Siempre centrado")
        pack = dict(styleDir=str(folder), name="Tinta", version=1, files=styles._files(folder),
                    styleSpec=profile)
        request = dict(style="heritage", delivery="creative")
        with mock.patch.object(styles, "_read_pack", return_value=pack):
            await styles.prepare_style(self.runtime, request)
        original = styles._files(self.snapshot)
        for writing in (True, False):
            prompt, _, _ = await styles.prepare_style(self.runtime, request, for_script=writing)
            self.assertIn("Papel artesanal", prompt)
            self.assertIn("Cuero", prompt)
            self.assertIn("Lenta", prompt)
            self.assertIn("Bastón", prompt)
            for term in ("safeZones", "anchor", "zoomRange", "Siempre centrado", "position"):
                self.assertNotIn(term, prompt)
        self.assertEqual(original, styles._files(self.snapshot))
        self.assertEqual(profile, media.read(self.snapshot / "style.json"))
        self.assertEqual(styles.artistic_identity(profile)["motion"], {"inertia": "Lenta"})

    async def test_cached_reference_retains_observations_separate_from_identity(self):
        image = self.root / "sample.png"
        image.write_bytes(b"image")
        request = dict(style="reference", styleReference=str(image))
        with mock.patch.object(styles, "_analyze", return_value={
            "duration": 0, "sha256": media.digest(image),
            "analysis": {"profile": {"name": "Tinta", "identity": "Marfil", "musicAllowed": False,
                                     "framing": "Siempre arriba", "variations": "Texturas"},
                         "examples": [], "uncertainty": "Imagen fija"},
        }):
            prompt, _, _ = await styles.prepare_style(self.runtime, request)
        self.assertNotIn("Siempre arriba", prompt)
        self.assertIn("Marfil", prompt)
        self.assertNotIn("framing", media.read(self.snapshot / "style.json"))
        saved = media.read(self.snapshot / "analysis.json")[0]
        self.assertEqual(saved["analysis"]["profile"]["framing"], "Siempre arriba")

    async def test_custom_style_clips_are_ordered_and_optional_only_in_creative(self):
        folder = self.root / "custom"
        folder.mkdir()
        (folder / "guide.md").write_text("Tinta")
        source = self.video()
        names = ["preview.mp4", "preview-middle.mp4", "preview-end.mp4"]
        for name in reversed(names):
            shutil.copyfile(source, folder / name)
        pack = dict(styleDir=str(folder), name="Tinta", version=1, files=styles._files(folder),
                    styleSpec={"name": "Tinta", "musicAllowed": False})
        with mock.patch.object(styles, "_read_pack", return_value=pack):
            text, _, videos = await styles.prepare_style(
                self.runtime, dict(style="tinta", delivery="creative")
            )
        self.assertIn("EstiloOpcional", text)
        self.assertEqual([p.name for p in videos.values()], names)
        VideoAccess(self.root, videos).verify()
        shutil.rmtree(folder)
        self.runtime.portable_styles = True
        short, _, optional = await styles.prepare_style(self.runtime, dict(style="tinta", delivery="creative"))
        self.assertIn("EstiloOpcional", short)
        self.assertIn("data/style-pack/guide.md", short)
        self.assertEqual(optional, videos)
        text, _, videos = await styles.prepare_style(self.runtime, dict(style="tinta", delivery="publication"))
        self.assertIn("cada muestra Estilo", text)
        self.assertEqual(self.calls, 0)
        self.assertEqual(list(videos), ["Estilo1", "Estilo2", "Estilo3"])
        self.assertEqual([v.name for v in videos.values()], names)
        self.assertTrue(all(v.is_file() and v.parent == self.snapshot for v in videos.values()))
        access = VideoAccess(self.root, videos)
        for label in videos:
            with self.assertRaisesRegex(VideoAccessError, label):
                access.verify()
            access.reads.append(dict(video=label, frames=12, audio=True, hasAudio=True))
        access.verify()

    async def test_saved_pack_is_pinned_after_replacement(self):
        library = self.root / "library"
        packs = library / "editorial/visual-styles"
        shutil.copytree(media.ROOT / "library/editorial/visual-styles/dada", packs / "dada")
        media.save(packs / "registry.json", dict(defaultStyle="dada", styles=[dict(id="dada", name="Dada")]))
        with mock.patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(library)):
            previous = await styles.prepare_style(self.runtime, dict(style="dada"))
            (packs / "dada/guide.md").write_text("Nueva versión")
            self.assertEqual(await styles.prepare_style(self.runtime, dict(style="dada")), previous)
            self.runtime.project_id = "second"
            updated = await styles.prepare_style(self.runtime, dict(style="dada"))
            self.assertIn("Nueva versión", updated[0])
            self.assertNotIn("Nueva versión", previous[0])
            self.assertEqual(self.calls, 0)
