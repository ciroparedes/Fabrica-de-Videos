"""The cover uses the project's own facts, artwork and style without rewriting its direction."""
import asyncio
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, mock

import media
import tiktok


class CoverContext(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.runtime = SimpleNamespace(projects=root, project_id="demo")
        self.project = root / "demo"
        self.ep = root / "episodes/demo"
        media.save(self.project / "work/workflow-request.json",
                   dict(topic="Presentar el instrumento", revisionFeedback="Cambiar solo la mezcla"))
        self.profile = dict(identity="Grabado", typography="Serif", materials="Madera", lighting="Ámbar",
                            texture="Vetas", palette=dict(ink="#101010", layout="arriba"))
        media.save(self.ep / "data/style.json", self.profile)
        (self.ep / "data/script.txt").write_text("Así suena")
        (self.ep / "data/ciro").mkdir()
        (self.ep / "assets").mkdir()
        self.photo = self.ep / "data/ciro/cara.png"
        self.photo.write_bytes(b"retrato")
        self.art = self.ep / "assets/imagen.png"
        self.art.write_bytes(b"detalle")
        self.spec = dict(copy="Música", coverPrompt="Mostrar el instrumento", coverReferences=["assets/imagen.png"])

    def test_caption_requires_both_a_short_text_and_a_topical_hashtag(self):
        caption = "¿Reconoces este sonido? 🎶\n\n#MúsicaAndina"
        for missing in ("¿Reconoces este sonido?", "Un instrumento #", "#Música #Instrumentos"):
            with self.subTest(missing=missing):
                self.runtime.run_worker = mock.AsyncMock(side_effect=[
                    (dict(copy=missing), "a"), (dict(copy=caption), "b")])
                spec = dict(cover="assets/imagen.png")
                bundle = asyncio.run(tiktok.prepare(self.runtime, self.ep, spec))
                self.assertEqual(bundle, dict(copy=caption, image=self.art))
                self.assertIn("una sola frase breve", self.runtime.run_worker.await_args_list[0].args[0])
                self.assertEqual(self.runtime.run_worker.await_count, 2)

    def test_missing_hashtag_never_installs_a_placeholder_or_changes_saved_copy(self):
        self.runtime.run_worker = mock.AsyncMock(return_value=(dict(copy="Sin etiqueta"), "a"))
        spec = dict(cover="assets/imagen.png")
        bundle = asyncio.run(tiktok.prepare(self.runtime, self.ep, spec))
        self.assertNotIn("copy", bundle)
        self.assertIn("hashtags", bundle["error"])
        self.assertEqual(self.runtime.run_worker.await_count, 2)
        spec["copy"] = "Texto original de la edición anterior"
        existing = asyncio.run(tiktok.prepare(self.runtime, self.ep, spec))
        self.assertEqual(existing["copy"], spec["copy"])
        self.assertEqual(self.runtime.run_worker.await_count, 2)

    def test_context_joins_style_guide_request_and_cover_facts_without_staging(self):
        guide = self.ep / "data/style-pack/guide.md"
        guide.parent.mkdir()
        guide.write_text("Líneas talladas")
        source = dict(url="https://example.org/ficha", fragment="Composición", date="2025-01-01")
        fact = dict(id="a", kind="fact", claim="Cuerdas de metal", source=source)
        media.save(self.ep / "data/brief.json", dict(
            singlePromise="Descubrir el timbre", evidence=[
                fact, dict(fact, id="b", claim="Caja de madera"), dict(fact, id="c", kind="metaphor"),
                dict(fact, id="d", source=None), dict(fact, id="e", claim="Otro hecho")]))
        self.spec.update(coverEvidence=["b", "c", "d", "a"], publicationEvidence=["e"])
        context = tiktok.cover_context(self.project, self.ep, self.spec)
        self.assertEqual(context["encargo"], "Presentar el instrumento")
        self.assertEqual(context["promesa"], "Descubrir el timbre")
        self.assertEqual(context["guion"], "Así suena")
        self.assertEqual(context["estilo"], {**self.profile, "palette": {"ink": "#101010"}, "guia": guide.read_text()})
        self.assertEqual([item["id"] for item in context["evidencias"]], ["b", "a"])
        self.assertEqual(context["evidencias"][0]["source"], source)
        media.save(self.ep / "data/style.json", dict(self.profile, layout="legacy"))
        self.assertNotIn("guia", tiktok.cover_context(self.project, self.ep, self.spec)["estilo"])

    @mock.patch("tiktok.styles._read_pack")
    @mock.patch("tiktok.cover.generate")
    def test_only_regeneration_can_complete_missing_finish_from_same_approved_style(self, generate, pack):
        generate.return_value = dict(image=self.art)
        pin = self.ep / "data/style-pack/manifest.json"
        profile = self.ep / "data/style.json"
        media.save(self.project / "work/workflow-request.json", dict(style="ink"))
        media.save(pin, dict(mode="saved", id="ink"))
        media.save(profile, dict(id="ink", identity="Grabado", lighting="Ámbar"))
        sealed = [media.digest(p) for p in (pin, profile)]
        current = dict(id="ink", identity="Cambio", lighting="Blanca", materials="Madera",
                       texture="Vetas", variations=dict(color="Gris", layout="derecha"), sound="Agua")
        pack.return_value = dict(id="ink", styleSpec=current)
        def style(regenerate):
            result = asyncio.run(tiktok.prepare(self.runtime, self.ep, self.spec, regenerate=regenerate))
            self.assertNotIn("error", result)
            return generate.await_args.args[2]["estilo"]
        old = style(False)
        pack.assert_not_called()
        self.assertEqual(style(True), dict(old, materials="Madera", texture="Vetas", variations=dict(color="Gris")))
        self.assertEqual([media.digest(p) for p in (pin, profile)], sealed)
        pack.return_value = dict(id="ink", styleSpec=dict(current, id="otro"))
        self.assertEqual(style(True), old)
        pack.side_effect = RuntimeError("Estilo retirado")
        self.assertEqual(style(True), old)
        self.assertEqual(pack.call_count, 3)

    @mock.patch("tiktok.styles._read_pack")
    def test_regeneration_leaves_custom_complete_and_unrelated_identities_alone(self, pack):
        for mode, key, pin_id in [("direct", "reference", "reference"), ("reference", "ink", "ink"),
                                  ("free", "free", "free"), ("saved", "ink", "other"), ("saved", "ink", "ink")]:
            with self.subTest(mode=mode, style=key, pin=pin_id):
                media.save(self.project / "work/workflow-request.json", dict(style=key))
                media.save(self.ep / "data/style-pack/manifest.json", dict(mode=mode, id=pin_id))
                profile = dict(id=key, identity="Propia")
                if mode == "saved" and pin_id == key:
                    profile.update(materials="A", lighting="B", texture="C", variations="D")
                media.save(self.ep / "data/style.json", profile)
                context = tiktok.cover_context(self.project, self.ep, self.spec, regenerate=True)
                self.assertEqual(context["estilo"], profile)
                pack.assert_not_called()

    @mock.patch("tiktok.cover.generate")
    def test_retry_reuses_art_until_the_context_or_rehearsal_changes(self, generate):
        generate.return_value = dict(image=self.art)
        def prepare(**changes):
            result = asyncio.run(tiktok.prepare(self.runtime, self.ep, self.spec, **changes))
            self.assertNotIn("error", result)
        prepare()
        prepare()
        generate.assert_awaited_once()
        self.assertEqual(generate.await_args.args[3:], (self.spec["coverPrompt"], [self.photo], [self.art]))
        self.assertEqual(generate.await_args.kwargs["spec"], self.spec)
        media.save(self.ep / "work/preview.json", dict(sha256="new"))
        prepare()
        media.save(self.ep / "data/style.json", dict(self.profile, texture="Metal"))
        prepare()
        prepare(instructions="Conservar el detalle")
        prepare(regenerate=True, instructions="Conservar el detalle")
        self.assertEqual(generate.await_count, 5)

    def test_generator_instructions_never_replace_the_montage_idea(self):
        tmp = self.ep / "temp"
        tmp.mkdir()
        (tmp / tiktok.PNG).write_bytes(b"cover")
        bundle = dict(image=self.art, selection=dict(intento=1), coverPrompt="Indicaciones internas")
        tiktok.metadata(self.ep, tmp, self.spec, bundle)
        updated = media.read(tmp / "editorial.json")
        self.assertEqual(tiktok.montage_idea(updated), self.spec["coverPrompt"])
        updated["coverPrompt"] = "Portada TikTok vertical 3:4 a sangre, evita logotipos"
        self.assertEqual(tiktok.montage_idea(updated), "")
        tiktok.metadata(self.ep, tmp, updated, bundle)
        self.assertNotIn("coverPrompt", media.read(tmp / "editorial.json"))

    @mock.patch("tiktok.cover.generate")
    def test_only_assets_from_the_episode_can_be_used_as_references(self, generate):
        (self.ep / "assets/enlace.png").symlink_to(self.photo)
        for name in ["assets/enlace.png", "assets/../data/ciro/cara.png", "data/ciro/cara.png"]:
            with self.subTest(name=name):
                spec = dict(self.spec, coverReferences=[name])
                self.assertIn("error", asyncio.run(tiktok.prepare(self.runtime, self.ep, spec)))
        generate.assert_not_awaited()
