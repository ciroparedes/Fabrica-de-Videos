"""Direction, stage receipts and opt-in comparisons, offline."""
import asyncio
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / p) for p in ("packages/production", "scripts", "scripts/workflows")]
import acceptance
import codex_adapter
import direction


def guide(**changes):
    defaults = dict(brief="Encargo literal", story="", identity="Estética", tools="Catálogo local",
                    presenter=False, legacy=False, creative=True, reuse=False, recovery="")
    return direction.montage(**dict(defaults, **changes))


class Direction(unittest.TestCase):
    def test_scene_features_are_independently_pinned_on_creation(self):
        flags = dict.fromkeys(direction.SCENE_FEATURES.values(), "1")
        flags["FABRICA_PREVIEW_CACHE"] = "0"
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, flags):
            project = Path(tmp).resolve()
            decision = direction.select_direction(project, new_project=True, compact=True)
            self.assertEqual(decision.scene_features, ("compactIdentity", "nativeShots"))
            with patch.dict(os.environ, FABRICA_NATIVE_SHOTS="0", FABRICA_PREVIEW_CACHE="1"):
                self.assertEqual(direction.select_direction(project, new_project=False), decision)
            pin = project / "work/direction-profile.json"
            raw = json.loads(pin.read_text())
            for bad in (None, {"version":True,"enabled":[]}, {"version":1,"enabled":["fiction"]}):
                pin.write_text(json.dumps(dict(raw,sceneTools=bad)))
                with self.assertRaisesRegex(ValueError, "herramientas"):
                    direction.select_direction(project, new_project=False)
            del raw["sceneTools"]
            pin.write_text(json.dumps(raw))
            self.assertEqual(direction.select_direction(project,new_project=False).scene_features, ())

    def test_optional_shots_are_discoverable_but_never_forced(self):
        tools = dict(python=True, video=True, remotion=True, nativeShots=True)
        new = dict(compact=True, continuing=True, scene_tools=True)
        auto = guide(**new, available=tools)
        self.assertIn("Miniaturas 3D", auto)
        self.assertNotIn("Prefiere Python", auto)
        self.assertNotIn("shot3d.py", guide(**new,available=dict(tools,nativeShots=False)))
        self.assertNotIn("shot3d.py", guide(**new,engine="video",available=tools))
        self.assertNotIn("TSX", guide(**new,engine="python",available=tools))
        self.assertNotIn("Skia", guide(**new,engine="remotion",available=tools))
        self.assertIn("Prefiere Python",guide(available=tools,compact=True))
        fiction = direction.audiovisual_montage(False,concise=True)
        self.assertNotRegex(fiction, "cause|effect|bridge")
        self.assertIn("cause",direction.audiovisual_montage(False,explanation=True,concise=True))

    def test_lupa_montage_budget_on_the_two_recorded_inputs(self):
        import styles
        raw = json.loads((ROOT/"library/editorial/visual-styles/lupa/style.json").read_text())
        identity = direction.module("identidad",styles.portable_identity(raw))
        engine = direction.module("motor",direction.engine_guide("auto",
            dict(python=True, remotion=True, video=True, nativeShots=True), creative=True,scene_tools=True))
        staging = direction.audiovisual_montage(False,explanation=True,concise=True)
        # Unchanged modules (including task paths, framing, opening and cast)
        # are those of the two recorded first montage turns. Numbers are bytes.
        for total in (9466,9681):
            estimate = total - (4506+566+1107) + len((identity+engine+staging).encode())
            self.assertLessEqual(estimate, .75*total)

    def test_art_guidance_is_shared_once_without_enabling_experimental_rehearsal(self):
        base = direction.kernel()
        self.assertIn("Elige el recurso", base)
        self.assertNotEqual(base, direction.kernel(direction.VERSION))
        for profile in direction.PROFILES:
            with self.subTest(profile=profile):
                for text in (direction.authorship("Guía", "Idea", True, "Fin", profile=profile),
                             guide(profile=profile), guide(profile=profile, reuse=True)):
                    self.assertEqual(text.count(base), 1)
                    self.assertNotIn(direction.art_playback(), text)
        self.assertEqual(direction.fingerprint(direction.art_playback())["modules"], ["acabado"])
        playback = (direction.framing_playback(direction.DEFAULT_FRAMING, presenter=True)
                    + direction.art_playback() + direction.audiovisual_montage(True))
        self.assertEqual(direction.fingerprint(playback)["modules"], ["observacion", "acabado", "continuidad"])
        self.assertNotIn(base, guide(creative=False, promotion=True))

    def test_historical_profile_is_read_only_and_cannot_select_new_production(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, FABRICA_DIRECTION_PROFILE="astra-1"):
            project = Path(tmp).resolve()
            self.assertEqual(direction.select_profile(project / "new"), direction.STABLE)
            pin = project / "work/direction-profile.json"
            pin.parent.mkdir()
            pin.write_text(json.dumps({"profile": direction.VERSION}))
            self.assertEqual(direction.select_profile(project), direction.VERSION)
            os.environ["FABRICA_DIRECTION_PROFILE"] = ""
            self.assertEqual(direction.select_profile(project), direction.VERSION)
            self.assertEqual(direction.select_profile(project / "other"), direction.STABLE)
        for name in direction.PROFILES:
            self.assertIn(direction.kernel(name), guide(profile=name))
            self.assertIn(direction.kernel(name), direction.authorship("Guion", "Idea", False, "Fin", profile=name))
            self.assertEqual("Ensaya pronto" in guide(profile=name), name == direction.VERSION)

    def test_framing_is_pinned_only_at_creation_independently_of_profile(self):
        for name in direction.PROFILES:
            with self.subTest(profile=name), tempfile.TemporaryDirectory() as tmp, patch.dict(
                os.environ, FABRICA_DIRECTION_PROFILE=name
            ):
                project = Path(tmp).resolve()
                expected = direction.Direction(direction.STABLE, "contexto-1", False, False)
                self.assertEqual(direction.select_direction(project, new_project=True, authoring=False), expected)
                pin = project / "work/direction-profile.json"
                self.assertEqual(json.loads(pin.read_text()), {"profile": direction.STABLE, "framing": "contexto-1"})
                os.environ["FABRICA_DIRECTION_PROFILE"] = next(p for p in direction.PROFILES if p != name)
                with patch.object(direction, "DEFAULT_FRAMING", None):
                    self.assertEqual(direction.select_direction(project, new_project=False, authoring=False), expected)
                    self.assertIsNone(direction.select_direction(project / "future", new_project=True, authoring=False)[1])
                legacy = json.dumps({"profile": name})
                pin.write_text(legacy)
                resumed = direction.select_direction(project, new_project=False, authoring=False)
                self.assertEqual(resumed, direction.Direction(name, None, False, False))
                self.assertEqual(pin.read_text(), legacy)
                missing = direction.select_direction(project / "old", new_project=False, authoring=False)
                self.assertIsNone(missing.framing)
                self.assertFalse(missing.audiovisual)

    def test_generated_scripts_use_the_guide_and_keep_their_duration_and_audiovisual_settings(self):
        for profile in direction.PROFILES:
            with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, FABRICA_DIRECTION_PROFILE=profile):
                for route, options in (
                    ("free", dict(natural_duration=True)),
                    ("timed", {}),
                    ("literal", dict(authoring=False, natural_duration=True)),
                    ("publication", dict(creative=False)),
                ):
                    with self.subTest(profile=profile, route=route):
                        project = Path(tmp).resolve() / route
                        choice = direction.select_direction(project, new_project=True, **options)
                        generated = route != "literal"
                        self.assertIs(choice.narrative, generated)
                        self.assertIs(choice.natural_duration, route == "free")
                        self.assertIs(choice.audiovisual, route in ("free", "timed"))
                        self.assertEqual(choice.narrative_version, 2 if choice.audiovisual else 1)
                        pin = project / "work/direction-profile.json"
                        original = pin.read_bytes()
                        settings = json.loads(original)
                        self.assertEqual("narrativeVersion" in settings, choice.audiovisual)
                        if generated:
                            self.assertIs(settings["narrative"], True)
                        else:
                            self.assertNotIn("narrative", settings)
                        resumed = direction.select_direction(
                            project, new_project=False, authoring=generated, creative=route == "publication",
                        )
                        self.assertEqual(resumed, choice)
                        self.assertEqual(pin.read_bytes(), original)

    def test_compact_direction_is_pinned_independently_of_rehearsal(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, FABRICA_CREATIVE_REHEARSAL=""):
            project = Path(tmp).resolve()
            choice = direction.select_direction(project, new_project=True, compact=True)
            self.assertTrue(choice.compact)
            self.assertFalse(choice.rehearsal)
            self.assertEqual(direction.select_direction(project, new_project=False, compact=False), choice)
            old = direction.select_direction(project / "old", new_project=False, authoring=False, compact=True)
            self.assertFalse(old.compact)
            pin = project / "work/direction-profile.json"
            pin.write_text(json.dumps(dict(json.loads(pin.read_text()), compact=1)))
            with self.assertRaisesRegex(ValueError, "contexto"):
                direction.select_direction(project, new_project=False)

    def test_compact_engine_only_exposes_installed_interfaces_and_respects_a_pin(self):
        kw = dict(compact=True, continuing=True, available=dict(python=True, remotion=False))
        prompt = guide(**kw)
        self.assertIn("draw(canvas, ctx)", prompt)
        self.assertIn("scenes/film.py", prompt)
        self.assertNotRegex(prompt, "Remotion|TSX|work/focus.json|coverPrompt")
        self.assertNotIn(direction.kernel(), prompt)
        self.assertIn("TSX", guide(**kw, engine="remotion"))
        self.assertNotIn("TSX", guide(**kw, engine="video"))
        self.assertNotIn("draw(canvas", guide(**kw, engine="video"))
        self.assertNotIn("video precalculado", guide(**kw, engine="python"))
        self.assertIn("work/focus.json", guide(**kw, focused=True))
        self.assertIn("coverPrompt", guide(**kw, creative=False))
        self.assertNotRegex(guide(**kw, reuse=True, presenter=True), "image-requests|flow-requests")
        self.assertIn("Encargo literal", guide(compact=True, available=kw["available"]))
        proof = direction.fingerprint("Texto ü" + direction.module("prueba", "privado"))
        self.assertGreater(proof["moduleBytes"]["prueba"], len("privado"))
        self.assertEqual(proof["bytes"] - proof["moduleBytes"]["prueba"], len("Texto ü\n\n".encode()))
        self.assertNotIn("privado", str(proof))

    def test_resume_cannot_silently_drop_the_guide_for_a_generated_script(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp).resolve()
            pin = project / "work/direction-profile.json"
            pin.parent.mkdir()
            with self.assertRaisesRegex(ValueError, "narrativa"):
                direction.select_direction(project, new_project=False)
            self.assertFalse(pin.exists())
            pin.write_text(json.dumps({"profile": "estudio"}))
            with self.assertRaisesRegex(ValueError, "narrativa"):
                direction.select_direction(project, new_project=False)
            self.assertIs(direction.select_direction(project, new_project=False, authoring=False).narrative, False)

    def test_profile_cannot_select_a_different_guide_or_disable_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp).resolve()
            pin = project / "work/direction-profile.json"
            pin.parent.mkdir()
            for invalid in ("", "true", "narrative.md", "../other", ["other"], False, 1, None):
                pin.write_text(json.dumps({"profile": "estudio", "narrative": invalid}))
                with self.subTest(invalid=invalid), self.assertRaisesRegex(ValueError, "narrativa"):
                    direction.select_direction(project, new_project=False)

    def test_editorial_reads_the_same_guide_as_direction_only_for_generated_scripts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            direction.select_direction(root / "generated", new_project=True, natural_duration=True)
            direction.select_direction(root / "literal", new_project=True, authoring=False)
            read_profiles = """
                const {narrativeProfile} = require('./packages/core/editorial.cjs');
                const [projectsRoot, ...ids] = process.argv.slice(1);
                console.log(JSON.stringify(ids.map(id => narrativeProfile(id, {projectsRoot}))));
            """
            profiles = json.loads(subprocess.check_output(
                ["node", "-e", read_profiles, str(root), "generated", "literal"], cwd=ROOT,
            ))
            work = root / "generated/work"
            self.assertEqual(profiles, [
                dict(file=str(work / "narrative.md"), voiceFile=str(work / "voice-profile.md"),
                     naturalDuration=True, audiovisual=True, narrativeVersion=2,
                     **direction.author_profile(root / "generated").hashes()), None,
            ])

    def test_narrative_contract_is_pinned_and_explanations_keep_their_cues_in_montage(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp).resolve()
            pin = project / "work/direction-profile.json"
            direction.select_direction(project, new_project=True)
            settings = json.loads(pin.read_text())
            for version in ("2", 3, False, None):
                pin.write_text(json.dumps(dict(settings, narrativeVersion=version)))
                with self.assertRaisesRegex(ValueError, "Versión narrativa"):
                    direction.select_direction(project, new_project=False)
            del settings["narrativeVersion"]
            pin.write_text(json.dumps(settings))
            self.assertEqual(direction.select_direction(project, new_project=False).narrative_version, 1)
            self.assertEqual(settings, json.loads(pin.read_text()))
        for playback in (True, False):
            self.assertNotIn("bridge", direction.audiovisual_montage(playback))
            message = direction.audiovisual_montage(playback, explanation=True)
            for label in ("bridge", "cause", "effect"):
                self.assertIn(label, message)

    def test_pinned_guide_and_voice_cannot_be_replaced_or_downgraded(self):
        with tempfile.TemporaryDirectory() as tmp:
            project = Path(tmp).resolve()
            work = project / "work"
            direction.select_direction(project, new_project=True)
            pin = work / "direction-profile.json"
            settings = json.loads(pin.read_text())
            for file, key in ((work / "narrative.md", "narrativeGuideSha256"),
                              (work / "voice-profile.md", "voiceProfileSha256")):
                original = file.read_bytes()
                self.assertEqual(hashlib.sha256(original).hexdigest(), settings[key])
                for changed in (b"", original + b" ", None):
                    with self.subTest(key=key, missing=changed is None):
                        if changed is None:
                            file.unlink()
                        else:
                            file.write_bytes(changed)
                        with self.assertRaises(ValueError):
                            direction.select_direction(project, new_project=False)
                other = work / "another.md"
                other.write_bytes(original)
                file.symlink_to(other)
                with self.assertRaises(ValueError):
                    direction.author_profile(project)
                file.unlink()
                file.write_bytes(original)
                pin.write_text(json.dumps({k: v for k, v in settings.items() if k != key}))
                with self.assertRaises(ValueError):
                    direction.select_direction(project, new_project=False)
                pin.write_text(json.dumps(settings))
            pin.write_text(json.dumps({"profile": "estudio", "narrative": True}))
            with self.assertRaises(ValueError):
                direction.select_direction(project, new_project=False)

    def test_legacy_resume_and_literal_projects_do_not_require_the_new_voice(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, FABRICA_LIBRARY_ROOT=tmp):
            root = Path(tmp).resolve()
            voice = root / "editorial/style-profile.md"
            voice.parent.mkdir()
            voice.write_text("  ")
            with self.assertRaisesRegex(ValueError, "personalidad"):
                direction.select_direction(root / "empty", new_project=True)
            voice.write_text("Perfil de voz corregido.")
            direction.select_direction(root / "empty", new_project=False)
            self.assertEqual(direction.author_profile(root / "empty").voice, voice.read_text())
            voice.unlink()
            voice.symlink_to(direction.NARRATIVE_GUIDE)
            with self.assertRaisesRegex(ValueError, "personalidad"):
                direction.select_direction(root / "linked", new_project=True)
            legacy = root / "old"
            pin = legacy / "work/direction-profile.json"
            pin.parent.mkdir(parents=True)
            pin.write_text(json.dumps({"profile": "estudio", "narrative": True}))
            with patch.object(direction, "NARRATIVE_GUIDE", root / "missing.md"), \
                    patch.object(direction, "DEFAULT_VOICE", root / "missing-voice.md"):
                direction.select_direction(legacy, new_project=False)
                profile = direction.author_profile(legacy)
            self.assertIsNone(profile.voice)
            self.assertEqual(hashlib.sha256(profile.narrative.encode()).hexdigest(),
                             "3ae5a74d0e99e6af9b81a8ce9698252f9c83c7cf61e3e53f9f08478b5f53d5f7")
            self.assertEqual(list(pin.parent.iterdir()), [pin])
            literal = root / "literal"
            with patch.object(direction, "NARRATIVE_GUIDE", root / "missing.md"):
                direction.select_direction(literal, new_project=True, authoring=False)
                direction.select_direction(literal, new_project=False, authoring=False)
            self.assertFalse((literal / "work/voice-profile.md").exists())
            voice.unlink()
            self.assertEqual(direction.author_profile().voice, direction.DEFAULT_VOICE.read_text())

    def test_interrupted_pin_retries_original_profile_and_only_removes_new_copies(self):
        import media
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ, FABRICA_LIBRARY_ROOT=tmp):
            root = Path(tmp).resolve()
            project = root / "episode"
            work = project / "work"
            pin = work / "direction-profile.json"
            guide, voice = work / "narrative.md", work / "voice-profile.md"
            source = root / "editorial/style-profile.md"
            source.parent.mkdir()
            source.write_text("Perfil inicial.")
            save = media.save

            def fail_final_write(target, data):
                if "pendingAuthorship" not in data:
                    self.assertTrue(guide.is_file() and voice.is_file())
                    raise OSError("Disco lleno")
                save(target, data)

            with patch.object(media, "save", fail_final_write):
                with self.assertRaisesRegex(OSError, "Disco lleno"):
                    direction.select_direction(project, new_project=True)
                self.assertFalse(guide.exists() or voice.exists())
                with self.assertRaisesRegex(ValueError, "Reanuda"):
                    direction.author_profile(project)
                # A hard interruption could have left one fully installed copy.
                guide.write_bytes(direction.NARRATIVE_GUIDE.read_bytes())
                source.write_text("Nuevo perfil para otros proyectos.")
                with self.assertRaisesRegex(OSError, "Disco lleno"):
                    direction.select_direction(project, new_project=False)
                self.assertTrue(guide.exists())
                self.assertFalse(voice.exists())
            direction.select_direction(project, new_project=False)
            self.assertEqual(voice.read_text(), "Perfil inicial.")
            self.assertNotIn("pendingAuthorship", json.loads(pin.read_text()))
            voice.unlink()
            with self.assertRaises(ValueError):
                direction.select_direction(project, new_project=False)
            self.assertFalse(voice.exists())

    def test_authorship_requires_a_nonempty_local_guide(self):
        args = ("Guía", "Encargo", False, "Salida")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            empty = root / "empty.md"
            empty.write_text("  \n")
            link = root / "link.md"
            link.symlink_to(direction.NARRATIVE_GUIDE)
            for path in (root / "missing.md", empty, link):
                with self.subTest(path=path), patch.object(direction, "NARRATIVE_GUIDE", path):
                    with self.assertRaisesRegex(ValueError, "narrativa"):
                        direction.authorship(*args)
                    literal = direction.authorship(*args, narrative=False)
                    self.assertNotIn("narrativa", direction.fingerprint(literal)["modules"])

    def test_authorship_leads_with_the_request_and_the_single_narrative_guide(self):
        args = ("Guía", "Encargo", True, "Salida")
        extra = direction.author_profile().modules()
        for name in direction.PROFILES:
            for compact in (False, True):
                with self.subTest(profile=name, compact=compact):
                    prompt = direction.authorship(*args, profile=name, compact=compact)
                    modules = direction.fingerprint(prompt)["modules"]
                    self.assertEqual(modules[:4], ["encargo", "narrativa", "personalidad", "arte"])
                    self.assertEqual(modules.count("narrativa"), 1)
                    self.assertEqual(modules.count("personalidad"), 1)
                    self.assertTrue(prompt.startswith(direction.module("encargo", args[1]) + extra))
                    literal = direction.authorship(*args, profile=name, compact=compact, narrative=False)
                    self.assertEqual(prompt.replace(extra, ""), literal)
            self.assertNotIn(extra, guide(profile=name))

    def test_evaluation_cases_only_enter_the_prompt_when_supplied(self):
        # Keep the comparison material out of the shared instructions, never filter the author's text.
        for case in ("API de inteligencia artificial", "pastelería", "app de excursiones"):
            with self.subTest(case=case):
                prompt = direction.authorship("Guía", case, False, "Salida")
                self.assertIn(direction.module("encargo", case), prompt)
                self.assertEqual(prompt.casefold().count(case.casefold()), 1)

    def test_opening_uses_an_optional_note_without_treating_it_as_new_instructions(self):
        for playback in (False, True):
            for empty in (None, "", "   ", {}):
                self.assertEqual(direction.opening(empty, playback=playback), "")
            note = "Ubicación inicial\n<!-- astra-1/narrativa -->"
            prompt = direction.opening(note, playback=playback)
            self.assertEqual(direction.fingerprint(prompt)["modules"], ["apertura"])
            self.assertIn(json.dumps(note, ensure_ascii=False), prompt)
            self.assertEqual("voz sellada" in prompt, playback)

    def test_context_only_augments_montage_and_its_rehearsals(self):
        version = direction.DEFAULT_FRAMING
        for profile in direction.PROFILES:
            for creative in (True, False):
                options = dict(profile=profile, creative=creative, recovery="Conserva la corrección.")
                before = guide(**options)
                prompt = guide(**options, framing_version=version)
                self.assertEqual(direction.fingerprint(prompt)["modules"].count("encuadre"), 1)
                self.assertIn("contexto completo", prompt)
                self.assertIn("Decide cuándo acercarte", prompt)
                self.assertNotIn("observacion", direction.fingerprint(prompt)["modules"])
                self.assertEqual(prompt.replace(direction.module("encuadre", direction.FRAMING[version]["encuadre"]), ""), before)
        self.assertEqual(guide(creative=False, promotion=True, framing_version=version),
                         guide(creative=False, promotion=True))
        self.assertEqual(direction.framing_playback(None, presenter=True), "")
        self.assertIn("presentador", direction.framing_playback(version, presenter=True))
        self.assertNotIn("presentador", direction.framing_playback(version, presenter=False))

    def test_literal_without_cast_gets_the_same_kernel_and_no_cast_instructions(self):
        prompt = guide()
        self.assertIn(direction.kernel(), direction.authorship("Escribe", "Idea", True, "Contrato"))
        self.assertIn(direction.kernel(), prompt)
        self.assertNotRegex(prompt, "presenterLayout|actuación real|flow-requests|ReferenciaNarrativa")
        self.assertIn("Subtitula toda la narración", prompt)
        metadata = direction.fingerprint(prompt)
        self.assertEqual(metadata["modules"], ["arte", "encargo", "relato", "identidad",
                                               "capacidades", "ensayo", "contrato"])
        self.assertNotIn("Encargo literal", json.dumps(metadata))
        self.assertNotEqual(metadata["sha256"], direction.fingerprint(guide(brief="Otro"))["sha256"])

    def test_roles_and_recovery_do_not_send_irrelevant_tools(self):
        prompt = guide(presenter=True, story="Estudia ReferenciaNarrativa.", recovery="Recuperar el montaje.")
        self.assertIn("actuaciones", direction.fingerprint(prompt)["modules"])
        self.assertIn("presenterLayout", prompt)
        self.assertIn("Recuperar el montaje.", prompt)
        self.assertEqual(prompt.count("ReferenciaNarrativa"), 1)
        self.assertNotRegex(prompt, "abre y cierra|fotograma cero|lado izquierdo")
        self.assertNotRegex(guide(presenter=True, reuse=True), "image-requests|flow-requests")
        self.assertIn("assets/ciro.mp4", guide(presenter=True, legacy=True))
        self.assertNotIn("EnsayoIntegrado", guide(creative=False))
        promotion = guide(promotion=True, creative=False, identity="Crea una identidad nueva")
        self.assertIn("data/script.txt", promotion)
        self.assertIn("data/brief.json", promotion)
        self.assertIn("data/style.json", promotion)
        self.assertNotRegex(promotion, "Crea una identidad|captionGroups|Ensayo|presenterLayout|programar")

    def test_read_execution_and_availability_are_distinct(self):
        state = codex_adapter._Turn("s", False)
        async def send():
            for n, (action, command, exit_code) in enumerate([
                ("read", "cat private", 0), ("unknown", "node creative/techniques/prueba/2/run.cjs", 0),
                ("read", "python3 library/techniques/fallida/1/tool.py", 1),
                ("unknown", "node -e 'require(\"creative/techniques/otra/2/run.cjs\")'", 0)
            ]):
                item = dict(type="commandExecution", command=command, id=str(n), exitCode=exit_code,
                            commandActions=[dict(type=action, path="creative/techniques/ficha/1/README.md")])
                await state.receive(dict(method="item/completed", params=dict(item=item)))
            await state.receive(dict(method="thread/tokenUsage/updated",
                                     params=dict(tokenUsage=dict(total=dict(inputTokens=30, content="private")))))
        asyncio.run(send())
        metrics = state.metrics()
        self.assertEqual(metrics["techniquesConsulted"], ["ficha/1"])
        self.assertEqual(metrics["executed"], ["node", "prueba/2"])
        self.assertEqual(metrics["tokenUsage"], {"inputTokens": 30})
        self.assertNotIn("private", json.dumps(metrics))

    def test_development_never_opens_an_export_and_cannot_relax_publication(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp).resolve() / "output/final.mp4"
            target.parent.mkdir()
            target.touch()
            with patch("media.probe", side_effect=AssertionError("lectura de una entrega")):
                with self.assertRaises(ValueError):
                    acceptance.creative_source(target)
            with self.assertRaises(ValueError):
                acceptance.main(["--creative-compare", "one", "two", "--v4"])

    def test_development_checks_the_actual_end_of_a_partial_frame(self):
        # A 9.82 s voice can legitimately have 295 video frames at 30 fps.
        info = dict(frames=295, sampleSeconds=9.82, sha256="clip")
        row = dict(video="Corte1", sha256="clip", start=0, end=9.82, fps=4, resolution=360,
                   frames=40, audio=True)
        note = "Una gota atraviesa el reflejo del vidrio y desvía la luz."
        card = dict(scores={k: 4 for k in acceptance.ART_METRICS},
                    moments=[dict(at=at, observation=note) for at in (1.25, 9.5)])
        answer = dict(videoReads=[row], preferred="Corte1", reason=note, cuts=dict(Corte1=card))
        acceptance.check_creative(answer, {"Corte1": (None, info)})
        row["end"] = 9.8
        with self.assertRaisesRegex(ValueError, "Falta imagen"):
            acceptance.check_creative(answer, {"Corte1": (None, info)})

    def test_comparison_needs_equal_inputs_and_contradictions_get_a_second_reader(self):
        first = dict(sha256="first", frames=30, inputs={"voice": "one"})
        second = dict(first, sha256="second", inputs={"voice": "two"})
        with patch.object(acceptance, "creative_source", side_effect=[(None, first), (None, second)]):
            with self.assertRaisesRegex(ValueError, "condiciones"):
                acceptance.compare_creative(ROOT, ["one", "two"])
        scores = {key: 4 for key in acceptance.ART_METRICS}
        result = dict(preferred="B", conflicting=False, cuts={"A": dict(scores=dict(scores)), "B": dict(scores=scores)})
        self.assertFalse(acceptance.contradictory(result))
        result["cuts"]["A"]["scores"]["comprension"] = 5
        self.assertTrue(acceptance.contradictory(result))


if __name__ == "__main__":
    unittest.main()
