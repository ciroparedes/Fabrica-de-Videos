"""Offline contract between the local Codex inventory, task routing, telemetry and CLI."""

from contextlib import asynccontextmanager, redirect_stderr
import hashlib
from io import StringIO
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts" / "workflows"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packages" / "production"))
import direction
import codex_adapter as codex
import produce_episode
import run_local
import video_access


def model(*levels, name=codex.ASTRA, modalities=("text", "image", "audio")):
    return {
        "model": name,
        "inputModalities": list(modalities),
        "supportedReasoningEfforts": [{"reasoningEffort": level} for level in levels],
    }


class OfflineRuntime:
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name).resolve()
        self.projects = self.root / "projects"
        self.project = self.projects / "piloto"
        self.project.mkdir(parents=True)
        with patch.object(codex, "_discover_codex_executable", return_value="/fake/codex"):
            self.adapter = codex.Adapter(self.root)
        with patch.dict(os.environ, {"FABRICA_PROJECTS_ROOT": str(self.projects)}, clear=True):
            self.runtime = run_local.Runtime(self.root, "codex", "argument", self.adapter, False)


class FlowNotices(unittest.IsolatedAsyncioTestCase):
    def test_main_error_takes_priority_over_previous_attempts(self):
        for code in ("FLOW_COMPOSER_OCCUPIED", "FLOW_UNUSUAL_ACTIVITY", "FLOW_RATE_LIMITED",
                     "FLOW_SERVICE_UNAVAILABLE", "FLOW_QUOTA_EXHAUSTED", "FLOW_CREDITS_EXHAUSTED"):
            error = {"error": {"code": code, "pendingScenes": [{"code": "FLOW_AUTH_REQUIRED"}]}}
            self.assertEqual(produce_episode.detect_external_blocker(json.dumps(error), error), code)

    async def test_local_report_keeps_session_and_pause_separate_without_exposing_alert_text(self):
        pause = {"reason": "actividad", "source": "local", "until": "2026-12-13T18:30:00Z"}
        state = {"prepared": True, "sessionStatus": "ready", "cooldownActive": True,
                 "cooldown": {**pause, "message": "private"}}
        with (patch.object(run_local, "spawn_process", return_value=(SimpleNamespace(returncode=0), 1)) as spawn,
              patch.object(run_local, "communicate_process", return_value=(json.dumps(state).encode(), b""))):
            result = await run_local.inspect_local_flow(Path.cwd())
        self.assertNotIn("--verify", spawn.call_args.args)
        self.assertTrue(result["prepared"])
        self.assertEqual(result["sessionStatus"], "ready")
        self.assertEqual(result["cooldown"], pause)

    async def test_explicit_account_must_exist_before_production(self):
        for code, raw in ((1, b""), (0, b'{"accountId":"primary"}')):
            with (self.subTest(code=code),
                  patch.object(run_local, "spawn_process", return_value=(SimpleNamespace(returncode=code), 1)) as spawn,
                  patch.object(run_local, "communicate_process", return_value=(raw, b"")),
                  self.assertRaises(run_local.WorkflowError) as caught):
                await run_local.inspect_local_flow(Path.cwd(), "qa")
            self.assertEqual(caught.exception.code, "WORKFLOW_FLOW_ACCOUNT_INVALID")
            self.assertEqual(spawn.call_args.args[-4:], ("flow", "account", "--account", "qa"))


class ReasoningPolicy(OfflineRuntime, unittest.IsolatedAsyncioTestCase):
    async def test_editorial_audit_only_accepts_structured_replies_without_tools(self):
        self.runtime.log = lambda _: None
        self.adapter.run = AsyncMock()
        schema = {"type": "object", "properties": {"idea": {"type": "string"}},
                  "required": ["idea"], "additionalProperties": False}
        params = dict(prompt="Locución privada", schema=schema, role="Lectura editorial",
                      type_name="fabrica_auditor_caged", model="creative", session_id=None,
                      audit_dir=self.project)
        for change in ({"allow_network": True}, {"creative_authoring": True}, {"research_media": True}):
            with self.subTest(change=change), self.assertRaises(run_local.WorkflowError):
                await self.runtime.run_worker(**{**params, **change})
        self.adapter.run.assert_not_awaited()
        answer = {"idea": "Se muda"}
        reply = {"sessionId": "reading", "result": answer, "toolCalls": 0, "commandCalls": 0}
        self.adapter.run.return_value = reply
        self.assertEqual(await self.runtime.run_worker(**params), (answer, "reading"))
        sent = self.adapter.run.await_args.kwargs
        self.assertEqual((sent["kind"], sent["model"], sent["session_id"]), ("auditor", "creative", None))
        self.assertNotIn("retain_session", sent)
        self.assertNotIn("allow_network", sent)
        self.assertNotIn("Locución privada", json.dumps(self.runtime.pending_events, ensure_ascii=False))
        self.assertEqual(self.runtime.pending_events[-1]["typeName"], "fabrica_auditor_caged")
        for change in (
            {"toolCalls": 1}, {"commandCalls": 1}, {"readFilesCount": 1}, {"videoReads": [{}]},
            {"result": {}}, {"result": {"idea": False}}, {"result": dict(answer, status="pass")},
        ):
            self.adapter.run.return_value = {**reply, **change}
            with self.subTest(change=change), self.assertRaises(run_local.WorkflowError) as error:
                await self.runtime.run_worker(**params)
            expected = "WORKFLOW_AGENT_SCHEMA_INVALID" if "result" in change else "WORKFLOW_AUDIT_PERMISSION"
            self.assertEqual(error.exception.code, expected)

    async def test_playback_guidance_does_not_prime_blind_or_voice_review(self):
        self.runtime.log = lambda _: None
        self.adapter.run = AsyncMock(return_value={
            "sessionId": "test", "toolCalls": 0, "commandCalls": 0, "result": {}, "videoReads": [],
        })
        for field in ("findings", "takeaway", "defects"):
            schema = {"type": "object", "properties": {field: {"type": "array"}}}
            await self.runtime.run_worker(
                "Mira el corte", schema, "review", "fabrica_auditor_caged", "review", None,
                audit_dir=self.root, videos={"Episode": "prueba"},
            )
            sent = self.adapter.run.await_args.kwargs["prompt"]
            self.assertEqual("velocidad normal" in sent, field == "findings")

    async def inventory(self, models, tools=video_access.TOOLS, *, audit=True):
        async def request(method, params):
            if method == "account/read":
                return {"account": {"type": "chatgpt", "planType": "pro"}}
            if method == "config/read":
                return {"config": {}}
            if method == "model/list":
                return {"data": models}
            if method == "experimentalFeature/list":
                return {"data": [{"name": "image_generation", "enabled": True}]}
            if method == "thread/start":
                self.assertTrue(params["ephemeral"])
                return {"thread": {"id": "isolated"}, "activePermissionProfile": {"id": codex._AUDIT_PROFILE}}
            if method == "mcpServerStatus/list":
                self.assertEqual(params["threadId"], "isolated")
                self.assertEqual(params["connectorId"], video_access.CONNECTOR)
                return {"data": [{"name": "codex_apps", "tools": {k: {} for k in tools}}]}
            self.fail("Unexpected RPC " + method)

        @asynccontextmanager
        async def connection(*args):
            yield SimpleNamespace(request=request)

        # Isolation itself has separate adapter tests. No subprocess or network is allowed here.
        self.adapter._open = connection
        self.adapter._verify_creator = AsyncMock()
        self.adapter._verify_auditor = AsyncMock()
        return await self.adapter.doctor(audit=audit)

    async def test_creative_checks_native_video_in_creator_without_launching_auditor(self):
        found = await self.inventory([model("low", "high", "xhigh", "max")], audit=False)
        self.assertTrue(found["video"] and found["audio"] and found["vision"])
        self.assertFalse(found["audit"])
        self.adapter._verify_auditor.assert_not_awaited()

    async def test_doctor_uses_astra_even_when_another_model_is_default(self):
        other = dict(model("minimal", name="other"), isDefault=True)
        levels = ["medium", "low", "max", "high", "xhigh"]
        found = await self.inventory([other, model(*levels)])
        self.assertIsNone(found["reason"])
        self.assertEqual(found["model"], codex.ASTRA)
        self.assertEqual(found["availableEfforts"], levels)
        self.assertEqual(
            found["reasoning"],
            dict.fromkeys(("creative", "physics", "production", "research", "review", "repair"), "low"),
        )
        self.assertTrue(found["video"] and found["imageGeneration"] and found["audit"])

    async def test_doctor_reports_missing_model_audio_or_video_tool(self):
        missing = await self.inventory([model("max", name="other")])
        self.assertIn(codex.ASTRA, missing["reason"])
        self.assertFalse(missing["video"])
        mute = await self.inventory([model("low", modalities=("image", "text"))])
        self.assertFalse(mute["audio"] or mute["video"])
        self.assertIn("audio", mute["reason"])
        for only in video_access.TOOLS:
            incomplete = await self.inventory([model("low")], {only})
            self.assertFalse(incomplete["video"])
            self.assertIn("Video Understanding", incomplete["reason"])

    async def test_studio_default_is_loaded_once_per_execution(self):
        library = self.root / "test-library"
        settings = library / ".runtime/reasoning.json"
        settings.parent.mkdir(parents=True)
        with patch.dict(os.environ, {"FABRICA_LIBRARY_ROOT": str(library)}), patch.object(
            codex, "_discover_codex_executable", return_value="/fake/codex"
        ):
            for level in ("medium", "high", "xhigh", "max", "ultra", "persistent", "low"):
                settings.write_text(json.dumps({"effort": level}))
                adapter = codex.Adapter(self.root)
                settings.unlink()
                self.assertEqual(adapter._effort("creative"), level)
                self.assertEqual(adapter._effort("review"), level)
            self.assertEqual(codex.Adapter(self.root)._effort("creative"), "low")

    async def test_missing_low_stops_production_instead_of_using_a_more_expensive_level(self):
        found = await self.inventory([model("low", name="other"), model("high", "max")])
        self.assertIn("low", found["reason"])
        self.assertFalse(found["video"])

    def test_no_task_or_director_override_can_raise_effort(self):
        with patch.dict(os.environ, {"FABRICA_DIRECTOR_EFFORT": "ultra"}):
            for task in ("creative", "physics", "production", "research", "review", "repair",
                         "flash", "flash_lite", "pro", "unknown"):
                self.assertEqual(self.adapter._effort(task), "low")

    def test_generated_scripts_share_one_promise_and_resolution_contract(self):
        brief = self.project / "creator-brief-0.md"
        brief.write_text("Explica por qué cambian las mareas.")
        contracts = []
        for creative in (True, False):
            prompt = produce_episode.authoring_instructions(brief, {}, creative=creative, compact=creative)
            self.assertEqual(prompt.count("singlePromise"), 1)
            self.assertEqual(prompt.count("narrativeBasis"), 1)
            contracts.append(prompt.split("singlePromise", 1)[1])
        self.assertEqual(contracts[0], contracts[1])
        self.assertIn("narrativeBasis", contracts[0])

        literal = produce_episode.authoring_instructions(brief, {}, creative=False, narrative=False)
        self.assertIn("singlePromise", literal)
        self.assertNotIn("narrativeBasis", literal)
        self.assertNotIn("narrativa", direction.fingerprint(literal)["modules"])
        self.assertNotIn("personalidad", direction.fingerprint(literal)["modules"])

    def test_default_authoring_context_stays_compact_and_independent_of_genre(self):
        brief = self.project / "creator-brief-0.md"
        with patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(self.root / "fresh-library")):
            # Matched compact context at 92fb269, including the research module.
            previous_bytes = 4401
            previous_body = None
            for topic in ("Encargo", "Explica qué es un índice.", "Cuenta una historia con final abierto."):
                brief.write_text(topic)
                prompt = produce_episode.authoring_instructions(brief, dict(presenter=True),
                                                                creative=True, compact=True, narrative_version=2)
                prompt += direction.research("work/sources", compact=True)
                for cue in ("narrativeMode", "explanation", "other", "bridge", "cause", "effect", "openingVisual"):
                    self.assertIn(cue, prompt)
                for params in (dict(creative=False), dict(creative=True), dict(creative=True, narrative=False)):
                    self.assertNotIn("narrativeMode", produce_episode.authoring_instructions(brief, {}, **params))
                self.assertEqual(prompt.count(topic), 1)
                body = prompt.replace(topic, "Encargo")
                if previous_body is not None:
                    self.assertEqual(body, previous_body)
                previous_body = body
                receipt = direction.fingerprint(body)
                self.assertLessEqual(receipt["bytes"], previous_bytes * 1.15)
                self.assertEqual(receipt["modules"][:3], ["encargo", "narrativa", "personalidad"])
                self.assertEqual(receipt["modules"].count("personalidad"), 1)
                self.assertEqual(receipt["modules"].count("narrativa"), 1)
                self.assertIn(direction.DEFAULT_VOICE.read_text().strip(), body)
                self.assertNotIn("EstiloOpcional", body)

    async def test_narrative_receipt_is_specific_to_the_authorship_turn(self):
        self.runtime.bind("piloto", {"topic": "Una prueba"})
        self.runtime.log = lambda _: None
        self.adapter.models = [model("high")]
        self.adapter.run = AsyncMock(return_value={"sessionId": "test", "result": {"ok": True}})
        schema = {"type": "object", "properties": {"ok": {"type": "boolean"}}, "required": ["ok"]}
        self.runtime.narrative = True
        direction.select_direction(self.project, new_project=True)
        brief = self.project / "00-guion/creator-brief-0.md"
        brief.parent.mkdir()
        brief.write_text("Encargo")
        text = produce_episode.authoring_instructions(brief, {}, creative=True, compact=True)
        digest = hashlib.sha256(direction.NARRATIVE_GUIDE.read_bytes()).hexdigest()
        voice = (self.project / "work/voice-profile.md").read_bytes()
        with patch.object(direction, "NARRATIVE_GUIDE", self.project / "not-the-guide.md"):
            self.assertEqual(produce_episode.authoring_instructions(brief, {}, creative=True, compact=True), text)
        for prompt, expected in [(text, digest), (direction.module("arte", "Montaje"), None)]:
            with patch.object(direction, "NARRATIVE_GUIDE", self.project / "not-the-guide.md"):
                await self.runtime.run_worker(prompt, schema, "Dirección", "fabrica_director", "creative", None)
            start = json.loads(self.runtime.event_file.read_text().splitlines()[-2])
            self.assertEqual(start["event"], "agent_start")
            receipt = start["instructions"]
            if expected:
                self.assertEqual(receipt["narrativeGuideSha256"], expected)
                self.assertEqual(receipt["voiceProfileSha256"], hashlib.sha256(voice).hexdigest())
            else:
                self.assertNotIn("narrativeGuideSha256", receipt)
                self.assertNotIn("voiceProfileSha256", receipt)
            fingerprint = direction.fingerprint(prompt)
            self.assertEqual(receipt["sha256"], fingerprint["sha256"])
            self.assertEqual(receipt["modules"], fingerprint["modules"])
            self.assertNotIn("Encargo", json.dumps(receipt))

        for original in (direction.NARRATIVE_GUIDE.read_text().strip(), voice.decode().strip()):
            changed = text.replace(original, "Texto alterado")
            with self.assertRaises(run_local.WorkflowError) as error:
                await self.runtime.run_worker(changed, schema, "Dirección", "fabrica_director", "creative", None)
            self.assertEqual(error.exception.code, "WORKFLOW_NARRATIVE_INVALID")
        self.assertEqual(self.adapter.run.await_count, 2)

    def test_studio_save_reaches_only_new_authorship_in_both_delivery_modes(self):
        library = self.root / "library"
        formal = "Habla con formalidad y trata de usted al público."
        casual = "Habla con cercanía y una cadencia muy expresiva."
        save = """
            const ed = require('./packages/core/editorial.cjs');
            const [libraryRoot, text] = process.argv.slice(1);
            ed.saveStyleProfile(text, {libraryRoot});
        """
        for creative in (True, False):
            projects = []
            prompts = []
            for index, voice in enumerate((formal, casual)):
                project = self.projects / f"prueba-{creative}-{index}"
                subprocess.run(["node", "-e", save, str(library), voice], cwd=direction.ROOT, check=True)
                brief = project / "00-guion/creator-brief-0.md"
                brief.parent.mkdir(parents=True)
                brief.write_text("Explica el tema de manera directa.")
                env = dict(FABRICA_WORKSPACE_ROOT=str(self.root),
                           FABRICA_LIBRARY_ROOT="" if index else str(library))
                with patch.dict(os.environ, env):
                    direction.select_direction(project, new_project=True, creative=creative)
                prompt = produce_episode.authoring_instructions(brief, {"presenter": False}, creative=creative)
                self.assertEqual(prompt.count(voice), 1)
                self.assertNotIn("Incluye a Ciro", prompt)
                projects.append(project)
                prompts.append(prompt)
            self.assertEqual(prompts[0].replace(formal, casual), prompts[1])
            direction.select_direction(projects[0], new_project=False, creative=False)
            first = projects[0] / "00-guion/creator-brief-0.md"
            repeated = produce_episode.authoring_instructions(first, {"presenter": False}, creative=creative)
            self.assertEqual(repeated, prompts[0])

    async def test_wire_effort_matches_the_start_and_end_events_even_on_failure(self):
        self.runtime.bind("piloto", {"topic": "Una prueba"})
        self.runtime.log = lambda _: None
        turns = []

        async def mock_run(**kwargs):
            async def request(method, params, receive):
                self.assertEqual(method, "turn/start")
                turns.append(params)
                if kwargs["model"] == "repair":
                    raise codex.CodexError("Interrupción simulada")
                return {"turn": {"id": "turn-test"}}

            state = SimpleNamespace(
                thread_id="thread",
                receive=AsyncMock(),
                finish=AsyncMock(return_value={"sessionId": "thread", "result": {"ok": True}}),
            )
            return await self.adapter._send_turn(
                SimpleNamespace(request=request),
                state,
                self.root,
                kwargs["model"],
                kwargs["prompt"],
                kwargs["schema"],
                kwargs["images"],
            )

        self.adapter.run = mock_run
        for task in ("physics", "research", "creative", "production", "review", "repair", "pro", "flash", "flash_lite"):
            self.adapter.models = (model("low", "high", "max"),)
            call = self.runtime.run_worker(
                "Verificar", {"type": "object"}, "Dirección audiovisual", "fabrica_director", task, None
            )
            if task == "repair":
                with self.assertRaises(codex.CodexError):
                    await call
            else:
                await call
            params = turns[-1]
            self.assertEqual(params["effort"], "low")
            rows = self.runtime.event_file.read_text().splitlines()
            start, end = [json.loads(raw) for raw in rows[-2:]]
            self.assertEqual([start["event"], end["event"]], ["agent_start", "agent_end"])
            self.assertEqual(start["callId"], end["callId"])
            for event in (start, end):
                self.assertEqual(
                    (event["model"], event["task"], event["effort"]), (codex.ASTRA, task, "low")
                )
            self.assertEqual(end["status"], "failed" if task == "repair" else "completed")


class ManualScriptAndResume(OfflineRuntime, unittest.IsolatedAsyncioTestCase):
    async def test_blind_reader_only_gets_script_then_editor_gets_original_purpose(self):
        script = self.project / "script-draft.md"
        script.write_text("Se traslada la sesión al viernes.")
        packet = self.project / "packet.json"
        self.runtime.project_id = self.project.name
        topic = "Informa a los vecinos sobre el pleno."
        self.runtime.narrative = True
        direction.select_direction(self.project, new_project=True, creative=False)
        guide = self.project / "work/narrative.md"
        voice = self.project / "work/voice-profile.md"
        packet.write_text(json.dumps({"filesToRead": [str(script), str(guide), str(voice)], "rubric": ["Claridad"]}))
        read = AsyncMock(side_effect=[({"blindTakeaway": "Cambió el día."}, "oyente"), ({}, "editor")])
        with patch.object(self.runtime, "run_worker", read):
            await self.runtime.audit(topic, schema={}, role="Editorial", type_name="fabrica_auditor_caged",
                                     model="creative", packet_file=packet, cold=True)
        first, second = (call.args[0] for call in read.await_args_list)
        self.assertIn(script.read_text(), first)
        self.assertNotIn(topic, first)
        self.assertNotIn("Claridad", first)
        self.assertNotIn("TikTok", first)
        self.assertNotIn(guide.name, first)
        self.assertNotIn(guide.read_text(), first)
        self.assertNotIn(voice.read_text(), first)
        self.assertIn("Claridad", second)
        self.assertIn(guide.read_text(), second)
        self.assertIn(voice.read_text(), second)
        self.assertIn(topic, second)
        self.assertIn("Cambió el día.", second)

    def test_audit_packet_allows_only_the_guide_and_only_for_generated_scripts(self):
        self.runtime.project_id = self.project.name
        source = direction.LEGACY_GUIDE
        self.runtime.narrative = False
        with self.assertRaises(run_local.WorkflowError):
            self.runtime.checked_input(source)
        self.runtime.narrative = True
        pin = self.project / "work/direction-profile.json"
        pin.parent.mkdir(exist_ok=True)
        pin.write_text(json.dumps({"profile": "estudio", "narrative": True}))
        self.assertEqual(self.runtime.checked_input(source), source)
        other = self.root / source.name
        other.write_text(source.read_text())
        link = self.project / source.name
        link.symlink_to(other)
        for invalid in (source.parent, direction.NARRATIVE_GUIDE, direction.DEFAULT_VOICE,
                        Path(direction.__file__), other, link):
            with self.subTest(path=invalid), self.assertRaises(run_local.WorkflowError):
                self.runtime.checked_input(invalid)
        pin.unlink()
        direction.select_direction(self.project, new_project=True)
        with self.assertRaises(run_local.WorkflowError):
            self.runtime.checked_input(source)

    def test_audit_packet_uses_only_active_editorial_library(self):
        self.runtime.project_id = self.project.name
        source = self.root / "isolated/library/editorial/style-profile.md"
        source.parent.mkdir(parents=True)
        source.write_text("Perfil de prueba")
        extra = self.root / "library/editorial/style-profile.md"
        extra.parent.mkdir(parents=True)
        extra.write_text("Fuera de la prueba")
        for config in (
            {"FABRICA_LIBRARY_ROOT": str(source.parents[1])},
            {"FABRICA_WORKSPACE_ROOT": str(source.parents[2])},
        ):
            with patch.dict(os.environ, config, clear=True):
                self.assertEqual(self.runtime.checked_input(source), source)
                with self.assertRaises(run_local.WorkflowError):
                    self.runtime.checked_input(extra)

    def setUp(self):
        super().setUp()
        self.script = self.root / "Locución del día.md"
        self.script.write_text("¿Qué ocurrió en Ticlio?\n", encoding="utf-8")
        self.start = ["run", "--request-id", "prueba", "--script-file", str(self.script), "--minutes", "1.5"]
        self.resume = ["resume", "--project", self.project.name, "--reuse-media"]

    def args(self, argv):
        with patch.dict(os.environ, {"FABRICA_LIBRARY_ROOT": str(self.root / "library")}, clear=True):
            return run_local.graph_args(run_local.parse_args(argv), self.runtime)

    def test_explicit_two_minutes_and_natural_duration_are_distinct_on_resume(self):
        start = ["run", "--request-id", "prueba", "--topic", "Tema"]
        self.args(start)
        self.assertTrue(self.runtime.duration_unspecified)
        self.args(start + ["--minutes", "2"])
        self.assertFalse(self.runtime.duration_unspecified)
        work = self.project / "work"
        work.mkdir(exist_ok=True)
        pin = work / "direction-profile.json"
        settings = {"profile": "estudio", "narrative": True}
        pin.write_text(json.dumps(dict(settings, naturalDuration=True)))
        self.args(self.resume)
        with self.assertRaises(run_local.WorkflowError) as raised:
            self.args(self.resume + ["--minutes", "2"])
        self.assertEqual(raised.exception.code, "WORKFLOW_REQUEST_CHANGED")
        pin.write_text(json.dumps(settings))
        self.assertEqual(self.args(self.resume + ["--minutes", "2"])["minutes"], 2)

    def parse_error(self, argv):
        stderr = StringIO()
        with redirect_stderr(stderr), self.assertRaises(SystemExit) as error:
            run_local.parse_args(argv)
        self.assertEqual(error.exception.code, 2)
        self.assertNotIn("Traceback", stderr.getvalue())

    def test_regeneration_is_isolated_from_episode_changes(self):
        resume = ["resume", "--project", self.project.name]
        cover = [*resume, "--regenerate-cover"]
        options = run_local.parse_args(cover + ["--cover-title", "¿Y ahora?", "--cover-brief", "Sombra"])
        self.assertEqual((options.cover_title, options.cover_brief), ("¿Y ahora?", "Sombra"))
        for flags in (["--reuse-media"], ["--delivery", "publication"], ["--retry-presenter"],
                      ["--topic", "Nuevo"], ["--no-presenter"], ["--cover-title", "  "]):
            self.parse_error(cover + flags)
        self.parse_error(resume + ["--cover-title", "Otro"])
        self.parse_error(["run", "--regenerate-cover"])

    def test_technical_check_and_recovery_are_explicit_isolated_operations(self):
        job = self.args(["run", "--request-id", "probe", "--test-presenter"])
        self.assertTrue(job["testPresenter"] and job["presenter"])
        self.assertEqual((job["mode"], job["delivery"], job["minutes"]), ("manual_script", "creative", .25))
        self.assertTrue(Path(job["scriptFile"]).is_file())
        self.assertNotIn("testPresenter", self.args(self.start))
        for flags in (["--no-presenter"], ["--reuse-media"], ["--topic", "otra prueba"],
                      ["--delivery", "publication"], ["--minutes", "1"]):
            self.parse_error(["run", "--test-presenter", *flags])
            self.parse_error(["resume", "--project", "id", "--retry-presenter", *flags])
        self.parse_error(["run", "--retry-presenter"])
        self.parse_error(["resume", "--project", "id", "--test-presenter"])
        manual = self.args(self.start[:-2])
        self.assertTrue(manual["durationFromVoice"])
        self.assertNotEqual(manual["minutes"], 2)

    def test_ciro_photo_stays_local_and_survives_removal_of_original(self):
        photo = self.project / "portrait.jpg"
        photo.write_bytes(b"portrait")
        request = self.args(self.start + ["--ciro-photo", str(photo), "--no-presenter"])
        self.runtime.bind(self.project.name, request)
        photo.unlink()
        stored, = (self.project / "work/ciro").glob("*.jpg")
        self.assertEqual(stored.read_bytes(), b"portrait")
        self.assertNotIn(str(photo), str(request))
        self.parse_error(self.start + ["--ciro-photo", str(self.script)])

    def test_flow_account_is_pinned_for_tests_and_production_but_ignored_without_flow(self):
        flag = ["--flow-account", "qa-1"]
        probe = self.args(["run", "--request-id", "probe", "--test-presenter", *flag])
        self.assertEqual(probe["flowAccountId"], "qa-1")
        for exclusion in (["--no-presenter"], ["--topic", "Una demostración sin Flow"]):
            self.assertNotIn("flowAccountId", self.args(self.start + flag + exclusion))
        initial = self.args(self.start + flag)
        self.runtime.bind(self.project.name, initial)
        self.assertEqual(self.args(self.resume)["flowAccountId"], "qa-1")
        self.parse_error(self.resume + ["--flow-account", "qa-2"])
        self.parse_error(self.start + ["--flow-account", "../otra"])

    def test_manual_script_is_not_research_input_and_resume_keeps_original_request(self):
        for suffix in (".md", ".txt"):
            with self.subTest(suffix=suffix):
                self.script = self.script.rename(self.script.with_suffix(suffix))
                self.start[self.start.index("--script-file") + 1] = str(self.script)
                request = self.args(self.start + ["--style", "dada", "--topic", "Sin presentador"])
                self.assertEqual(request["mode"], "manual_script")
                self.assertEqual(request["scriptFile"], str(self.script))
                self.assertNotIn("inputFile", request)
                self.assertEqual(request["topic"], "Sin presentador")
                self.runtime.bind(self.project.name, request)
        self.script.unlink()  # The coordinator owns the original snapshot once bound.
        again = self.args(self.resume + ["--style", "dada", "--minutes", "1.5"])
        self.assertEqual(again, {**request, "projectId": self.project.name})

    def test_delivery_is_independent_of_input_and_only_changes_on_request(self):
        movie = self.root / "source.mp4"
        movie.write_bytes(b"ref")
        request = self.args(self.start + ["--narrative-reference", str(movie), "--reference-range", "3.1:5",
                                          "--no-presenter"])
        self.assertEqual(request["referenceRange"], [3.1, 5])
        self.assertFalse(request["presenter"])
        self.assertEqual(request["delivery"], "creative")
        self.assertEqual(self.args(self.start + ["--delivery", "publication"])["delivery"], "publication")
        self.runtime.bind(self.project.name, request)
        self.assertEqual(self.args(self.resume)["delivery"], "creative")
        with self.assertRaises(run_local.WorkflowError):
            self.args(self.resume + ["--delivery", "publication"])
        digest = "8" * 64
        (self.project / "manifest.json").write_text(json.dumps({"preview": {"status": "ready", "sha256": digest}}))
        revised = self.args(["revise", "--project", self.project.name, "--feedback", "  Acorta la pausa.  "])
        self.assertEqual((revised["revisionFeedback"], revised["revisionOf"]), ("Acorta la pausa.", digest))
        promoted = self.args(self.resume + ["--delivery", "publication"])
        self.assertTrue(promoted["fromCreative"])
        self.assertEqual(promoted["mode"], "manual_script")
        self.assertEqual(promoted["delivery"], "publication")
        for invalid in (["revise", "--project", "a", "--feedback", " "],
                        ["approve", "--project", "a"],
                        ["revise", "--project", "a", "--feedback", "Texto", "--sha256", "etc"],
                        ["run", "--reference-range", "full"],
                        ["run", "--narrative-reference", str(movie), "--reference-range", "5:1"]):
            self.parse_error(invalid)

    def test_old_workflow_keeps_publication_semantics(self):
        request = self.args(self.start)
        del request["delivery"]
        del request["presenterVersion"]
        del request["presenter"]
        self.runtime.bind(self.project.name, request)
        self.assertEqual(self.args(self.resume)["delivery"], "publication")
        self.assertNotIn("presenter", self.args(self.resume))
        self.assertNotIn("presenterVersion", self.args(self.resume))

    def test_new_jobs_select_ciro_unless_the_instructions_opt_out(self):
        self.script.write_text("Así se trabaja sin Flow en una empresa.")
        new = self.args(self.start)
        self.assertTrue(new["presenter"])
        self.assertEqual(new["presenterVersion"], 1)
        for phrase in ("Sin Flow", "sin presentador", "No utilices Google Flow", "Sin google FLOW.",
                       "Sin usar Flow", "No utilices la opción de crear videos con Flow", "No Flow"):
            job = self.args(self.start + ["--topic", phrase])
            self.assertFalse(job["presenter"])
            self.assertNotIn("presenterVersion", job)
        self.assertFalse(self.args(self.start + ["--no-presenter"])["presenter"])
        self.assertFalse(self.args(self.start + ["--presenter", "--topic", "Sin Flow"])["presenter"])
        self.assertTrue(self.args(self.start + ["--presenter"])["presenter"])
        self.runtime.bind(self.project.name, new)
        self.assertEqual(self.args(self.resume)["presenterVersion"], 1)

    def test_manual_script_rejects_other_sources_and_non_start_operations(self):
        for suffix in (["--mode", "topic"], ["--input-file", "otro.txt"], ["--video-id", "id"]):
            self.parse_error(self.start + suffix)
        for action in (self.resume, ["doctor"]):
            self.parse_error(action + ["--script-file", str(self.script)])

    def test_bad_paths_and_contents_fail_as_cli_errors_before_opening_a_session(self):
        for name, payload in (("empty.md", b" \n"), ("invalid.txt", b"\xff"), ("source.csv", b"hola")):
            path = self.root / name
            path.write_bytes(payload)
            with self.subTest(name=name):
                self.parse_error(["run", "--script-file", str(path)])
        for flag in ("--script-file", "--style-reference"):
            with self.subTest(flag=flag):
                self.parse_error(["run", flag, str(self.root / "missing.txt")])

    def test_resume_rejects_different_job_parameters_before_persisting_them(self):
        request = self.args(self.start + ["--style", "dada", "--topic", "Ticlio"])
        self.runtime.bind(self.project.name, request)
        saved = self.project / "work" / "workflow-request.json"
        original = saved.read_bytes()
        for key, value in (
            ("name", "Otro título"),
            ("mode", "radar"),
            ("input-file", "otro.txt"),
            ("video-id", "otro"),
            ("minutes", "2"),
            ("topic", "Otro encargo"),
            ("style", "free"),
        ):
            with self.subTest(key=key), self.assertRaises(run_local.WorkflowError) as error:
                self.args(self.resume + ["--" + key, value])
            self.assertEqual(error.exception.code, "WORKFLOW_REQUEST_CHANGED")
            self.assertEqual(saved.read_bytes(), original)

    def test_narrative_source_is_independent_of_aesthetic_and_pinned_on_resume(self):
        a, b = self.root / "story.mp4", self.root / "other.webm"
        for p in (a, b):
            p.write_bytes(b"parser test")
        for choice in (["--style", "relieve"], ["--style-reference", str(b)]):
            request = self.args(self.start + choice + ["--narrative-reference", str(a)])
            self.assertEqual(request["narrativeReference"], str(a))
            self.assertEqual(request["style"], "reference" if choice[0] == "--style-reference" else choice[1])
            self.runtime.bind(self.project.name, request)
            with self.assertRaises(run_local.WorkflowError) as error:
                self.args(self.resume + ["--narrative-reference", str(b)])
            self.assertEqual(error.exception.code, "WORKFLOW_REQUEST_CHANGED")
        a.unlink()
        self.assertEqual(self.args(self.resume)["narrativeReference"], str(a))
        for name in ("image.png", "final.mp4"):
            path = self.root / name
            path.write_bytes(b"invalid")
            self.parse_error(self.start + ["--narrative-reference", str(path)])

    def test_reference_is_bound_to_the_same_file_and_cannot_be_implicit(self):
        first, second = self.root / "A.mp4", self.root / "B.mp4"
        for file in (first, second):
            file.write_bytes(b"not decoded in parser tests")
        self.parse_error(self.start + ["--style", "reference"])
        request = self.args(self.start + ["--style-reference", str(first)])
        self.runtime.bind(self.project.name, request)
        self.assertEqual(
            self.args(self.resume + ["--style-reference", str(first)])["styleReference"], str(first)
        )
        with self.assertRaises(run_local.WorkflowError) as error:
            self.args(self.resume + ["--style-reference", str(second)])
        self.assertEqual(error.exception.code, "WORKFLOW_REQUEST_CHANGED")
        first.unlink()
        self.assertEqual(self.args(self.resume)["styleReference"], str(first))
        del request["styleReference"]
        self.runtime.bind(self.project.name, request)
        with self.assertRaises(run_local.WorkflowError) as error:
            self.args(self.resume)
        self.assertEqual(error.exception.code, "WORKFLOW_STYLE_INVALID")

    def test_resume_rejects_missing_project_or_symlink(self):
        self.parse_error(["resume"])
        self.parse_error(["resume", "--project", "../otro"])
        self.parse_error(self.resume + ["--request-id", "nuevo"])
        (self.projects / "link").symlink_to(self.project)
        for project in ("missing", "link"):
            with self.subTest(project=project), self.assertRaises(run_local.WorkflowError) as error:
                self.args(["resume", "--project", project])
            self.assertEqual(error.exception.code, "WORKFLOW_PROJECT_INVALID")
