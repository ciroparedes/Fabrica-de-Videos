"""Exercise the local adapter without starting Codex or contacting any provider."""

from contextlib import asynccontextmanager
import asyncio
import hashlib
from io import StringIO
import json
import os
from pathlib import Path
import signal
import stat
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts" / "workflows"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packages" / "production"))
import codex_adapter
import run_local
import video_access
import workflow_process
from codex_adapter import (
    Adapter, CodexError, _AUDIT_PROFILE, _CREATOR_NETWORK_SETTING, _Rpc, _Turn,
    _discover_codex_executable, _drain_stderr, _output_schema,
    _protocol_error_detail, _sanitize_stderr_excerpt,
)


def item(kind, **fields):
    return {"method": "item/completed", "params": {
        "threadId": "test-thread", "item": {"type": kind, "id": "test-item", **fields},
    }}


class RetainedVideoAuditTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.packet = root / "audit"
        self.packet.mkdir()
        self.candidate = root / "candidate.mp4"
        self.candidate.write_bytes(b"synthetic cut")
        self.adapter = Adapter(root)
        self.adapter.audit_settings = ()
        self.adapter.video_settings = video_access.settings({})
        self.addAsyncCleanup(self.adapter.close)
        self.runtime = run_local.Runtime(root, "codex", "test", self.adapter, True)
        self.runtime.log = lambda _: None
        self.starts = self.closed = 0
        self.answer = '{"ok":true}'
        self.staged = []

        @asynccontextmanager
        async def opened(cwd, settings):
            self.assertEqual(cwd, self.packet)
            self.assertIn("features.apps=true", settings)
            try:
                yield SimpleNamespace(request=self.request)
            finally:
                self.closed += 1

        async def verified(rpc, cwd, video):
            self.assertTrue(video)

        self.adapter._open = opened
        self.adapter._verify_auditor = verified

    async def request(self, method, params, on_message=None):
        if method == "thread/start":
            self.starts += 1
            self.assertTrue(params["ephemeral"])
            return {"model": codex_adapter.ASTRA, "thread": {"id": "test-thread"},
                    "activePermissionProfile": {"id": _AUDIT_PROFILE}}
        self.assertEqual(method, "turn/start")
        self.assertEqual(params["threadId"], "test-thread")
        path, = self.packet.glob("*/Episode.mp4")
        self.staged.append(path)
        prompt = params["input"][0]["text"]
        self.assertIn(str(path), prompt)
        self.assertNotIn(str(self.candidate), prompt)
        if self.mode == "visual":
            self.assertIn('modalities=["frames"]', prompt)
        if self.play:
            async def emit(tool, args, result):
                await on_message(item("mcpToolCall", id=tool, server="codex_apps", tool=tool,
                                      status="completed", arguments=args, result=result))

            await emit(video_access.METADATA, {"path": str(path)},
                       {"structuredContent": {"source_ref": "private", "has_audio": True}})
            sound = self.mode != "visual"
            content = [{"type": "text", "text": json.dumps({
                "window_seconds": [0, 2], "frame_count": 1, "next_cursor": None,
                "audio_status": "present" if sound else "complete",
            })}, {"type": "image", "data": "jpeg"}]
            if sound:
                content.append({"type": "audio", "data": "wav"})
            await emit(video_access.VIEW, {"source_ref": "private", "modalities":
                       ["frames", "audio"] if sound else ["frames"]}, {"content": content})
        await on_message(item("agentMessage", phase="final_answer", text=self.answer))
        turn = {"id": "test-turn", "status": "completed"}
        await on_message({"method": "turn/completed", "params": {"threadId": "test-thread", "turn": turn}})
        return {"turn": turn}

    async def audit(self, mode, session=None, *, play=False, **changes):
        self.mode, self.play = mode, play
        kwargs = dict(
            prompt="Audita", role="Espectador", type_name="fabrica_auditor_caged", model="review",
            schema={"type": "object", "properties": {"ok": {"type": "boolean"}}, "required": ["ok"]},
            audit_dir=self.packet, session_id=session, videos={"Episode": self.candidate},
            retain_session=True, video_mode=mode,
        )
        return await self.runtime.run_worker(**{**kwargs, **changes})

    async def test_visual_session_never_gains_audio_or_attachments_on_retry(self):
        first, session = await self.audit("visual", play=True)
        self.assertFalse(first["videoReads"][0]["audio"])
        event = self.runtime.pending_events[-1]
        self.assertEqual(event["toolCallsByType"], {"mcpToolCall": 2})
        self.assertEqual((event["toolObservedCalls"], event["toolWallMs"]), (0, 0))
        attachment = self.packet / "voice.wav"
        attachment.touch()
        for mode, changes in (("full", {}), ("supplement", {}), ("visual", {"images": [attachment]})):
            with self.subTest(mode=mode), self.assertRaises(CodexError):
                await self.audit(mode, session, **changes)
        reply, same = await self.audit("visual", session)
        self.assertEqual((same, reply["videoReads"]), (session, []))
        self.assertEqual((self.starts, self.closed), (1, 0))
        await self.runtime.release_session(session)
        self.assertEqual(self.closed, 1)
        with self.assertRaises(CodexError):
            await self.audit("visual", session)

    async def test_coverage_gate_can_recover_incomplete_first_page_but_plain_turn_cannot(self):
        first, session = await self.audit("coverage")
        self.assertEqual(first["videoReads"], [])
        with self.assertRaises(CodexError):
            await self.audit("coverage", session)
        reply, same = await self.audit("supplement", session, play=True, retain_session=False)
        self.assertEqual(same, session)
        self.assertTrue(reply["videoReads"][0]["audio"])
        with self.assertRaises(video_access.VideoAccessError):
            await self.audit("full")

    async def test_supplement_requires_same_isolated_reviewer_and_fresh_packet(self):
        with self.assertRaises(CodexError):
            await self.audit("supplement")
        first, session = await self.audit("full", play=True)
        self.assertTrue(first["videoReads"][0]["audio"])
        for mode, changes in (
            ("visual", {}), ("full", {}), ("supplement", {"role": "Otro"}),
            ("supplement", {"audit_dir": self.packet.parent}), ("supplement", {"videos": None}),
            ("supplement", {"audit_dir": None, "type_name": "fabrica_director"}),
        ):
            with self.subTest(mode=mode, changes=changes), self.assertRaises(CodexError):
                await self.audit(mode, session, **changes)
        for changes in ({"allow_network": True}, {"type_name": "fabrica_director"}):
            with self.assertRaises(run_local.WorkflowError):
                await self.audit("supplement", session, **changes)
        reply, same = await self.audit("supplement", session, retain_session=False)
        self.assertEqual((same, reply["videoReads"]), (session, []))
        self.assertEqual((self.starts, self.closed), (1, 1))
        self.assertEqual(len(set(self.staged)), 2)
        self.assertFalse(any(p.exists() for p in self.staged))
        self.assertEqual(self.adapter.sessions, {})

    async def test_invalid_first_reply_releases_the_retained_session(self):
        self.answer = "{}"
        with self.assertRaises(run_local.WorkflowError) as caught:
            await self.audit("full", play=True)
        self.assertEqual(caught.exception.code, "WORKFLOW_AGENT_SCHEMA_INVALID")
        self.assertEqual(self.adapter.sessions, {})
        self.assertEqual(self.closed, 1)


class CodexWorkflowAdapterTests(unittest.IsolatedAsyncioTestCase):
    async def test_editorial_audit_stays_isolated_from_the_active_director(self):
        adapter = Adapter(Path.cwd())
        self.addAsyncCleanup(adapter.close)
        adapter.creator_settings = ()
        adapter.audit_settings = codex_adapter._AUDIT_SETTINGS
        package = tempfile.TemporaryDirectory()
        self.addCleanup(package.cleanup)
        audit_dir = Path(package.name).resolve()
        prompts, closed = [], []
        text_thread = "reading"
        active_profile = _AUDIT_PROFILE
        schema = {"type": "object", "properties": {"idea": {"type": "string"}}, "required": ["idea"]}

        @asynccontextmanager
        async def opened(cwd, settings):
            isolated = cwd != adapter.root
            if isolated:
                self.assertEqual(cwd, audit_dir)
                self.assertEqual(list(cwd.iterdir()), [])
                self.assertIn(f'permissions.{_AUDIT_PROFILE}.filesystem={{ "{cwd}" = "read" }}', settings)
                self.assertTrue(set(codex_adapter._AUDIT_SETTINGS).issubset(settings))

            async def request(method, params, on_message=None):
                if method == "config/read":
                    return {"config": {
                        "features": {**dict.fromkeys(codex_adapter._AUDIT_FEATURES, False),
                                     "code_mode": {"enabled": False}},
                        "agents": {"enabled": False}, "web_search": "disabled",
                        "skills": {"bundled": {"enabled": False}, "include_instructions": False},
                        "default_permissions": _AUDIT_PROFILE,
                        "permissions": {_AUDIT_PROFILE: {"filesystem": {str(cwd): "read"},
                                                         "network": {"enabled": False}}},
                    }}
                if method == "thread/start":
                    self.assertTrue(params["ephemeral"])
                    if isolated:
                        self.assertNotIn("sandbox", params)
                        self.assertIn("Auditor independiente", params["baseInstructions"])
                    return {"model": codex_adapter.ASTRA, "activePermissionProfile": {"id": active_profile},
                            "thread": {"id": text_thread if isolated else "author", "ephemeral": True}}
                self.assertEqual(method, "turn/start")
                prompts.append((params["threadId"], params["input"]))
                self.assertEqual(params["cwd"], str(cwd))
                self.assertFalse(params["outputSchema"]["additionalProperties"])
                turn = {"id": "turn", "status": "completed"}
                await on_message({"method": "item/completed", "params": {"item": {
                    "type": "agentMessage", "phase": "final_answer", "text": '{"idea":"La salida"}',
                }}})
                await on_message({"method": "turn/completed", "params": {"turn": turn}})
                return {"turn": turn}

            try:
                yield SimpleNamespace(request=request)
            finally:
                closed.append(cwd)

        adapter._open = opened
        params = dict(schema=schema, role="Dirección audiovisual", kind="creator", model="creative",
                      audit_dir=None, images=[])
        await adapter.run(**params, prompt="Encargo privado", session_id=None, retain_session=True)
        reading = dict(params, prompt="Locución", role="Lectura editorial", kind="auditor",
                       session_id=None, audit_dir=audit_dir)
        reply = await adapter.run(**reading)
        self.assertEqual(reply["sessionId"], "reading")
        self.assertEqual(reply["result"], {"idea": "La salida"})
        self.assertEqual((reply["toolCalls"], reply["commandCalls"], reply["readFilesCount"]), (0, 0, 0))
        self.assertEqual(set(adapter.sessions), {"author"})
        self.assertEqual(closed, [audit_dir])
        text_thread = "author"
        with self.assertRaisesRegex(CodexError, "sesión nueva"):
            await adapter.run(**reading)
        text_thread, active_profile = "other", "unrestricted"
        with self.assertRaisesRegex(CodexError, "perfil aislado"):
            await adapter.run(**reading)
        self.assertEqual(closed, [audit_dir] * 3)
        await adapter.run(**params, prompt="Cierre", session_id="author")
        self.assertEqual(prompts, [(thread, [{"type": "text", "text": prompt}]) for thread, prompt in
                                    (("author", "Encargo privado"), ("reading", "Locución"), ("author", "Cierre"))])
        self.assertEqual(adapter.sessions, {})

    async def test_editorial_audit_requires_fresh_session_and_packet(self):
        adapter = Adapter(Path.cwd())
        params = dict(prompt="Locución", schema={"type": "object"}, role="Lectura editorial",
                      kind="auditor", model="creative", audit_dir=Path.cwd(), session_id=None, images=[])
        with patch.object(adapter, "_open", side_effect=AssertionError("Se abrió una sesión")):
            for change in ({"session_id": "author"}, {"audit_dir": None}, {"allow_network": True}):
                with self.subTest(change=change), self.assertRaises(CodexError) as raised:
                    await adapter.run(**{**params, **change})
                self.assertEqual(raised.exception.code, "WORKFLOW_AUDIT_ISOLATION")

    async def test_auditor_rejects_tool_and_approval_events(self):
        for event in (
            item("commandExecution"), {**item("fileChange"), "method": "item/started"},
            item("mcpToolCall"), item("imageGeneration"), item("webSearch"),
            {"id": 9, "method": "item/commandExecution/requestApproval"},
            {"method": "hook/started"}, {"method": "hook/completed"},
        ):
            with self.subTest(event=event), self.assertRaises(CodexError) as raised:
                await _Turn("test-thread", auditor=True).receive(event)
            self.assertEqual(raised.exception.code, "WORKFLOW_AUDIT_ISOLATION")

    async def test_counts_explicit_reads_once_and_uses_final_answer(self):
        state = _Turn("test-thread", auditor=False)
        event = item("commandExecution", commandActions=[{"type": "read"}, {"type": "search"}])
        await state.receive({**event, "method": "item/started"})
        await state.receive(event)
        await state.receive(item("agentMessage", phase="commentary", text="Working"))
        await state.receive(item("agentMessage", phase="final_answer", text='{"ok":true}'))
        await state.receive({"method": "turn/completed", "params": {
            "threadId": "test-thread", "turn": {"id": "test-turn", "status": "completed"},
        }})
        result = await state.finish(None, {"id": "test-turn"}, {"type": "object"})
        self.assertEqual(result["result"], {"ok": True})
        self.assertEqual(result["toolCalls"], 1)
        self.assertEqual(result["commandCalls"], 1)
        self.assertEqual(result["readFilesCount"], 1)

    async def test_tool_timings_count_overlaps_once_and_keep_only_aggregates(self):
        turn = _Turn("test-thread", auditor=False)
        search = item("webSearch", id="private-search", query="private query")
        command = item("commandExecution", id="private-cmd", command="private command", durationMs=15)
        change = item("fileChange", id="private-patch", changes=["private data"])
        with patch.object(codex_adapter, "monotonic") as clock:
            async def emit(ms, event, start=False):
                clock.return_value = ms / 1000
                await turn.receive({**event, "method": "item/started"} if start else event)

            await emit(0, search, True)
            await emit(5, search, True)
            await emit(10, command, True)
            await emit(30, command)
            await emit(35, command)
            await emit(40, change, True)
            await emit(60, search)
            await emit(90, change)
            await emit(110, item("webSearch", id="second"), True)
            await emit(120, item("webSearch", id="second"))
            await emit(125, item("fileChange", id="third", durationMs=3))
            await emit(130, item("webSearch", id="unfinished"), True)

        metrics = turn.metrics()
        self.assertEqual(metrics["toolCallsByType"], {"webSearch": 3, "commandExecution": 1, "fileChange": 2})
        self.assertEqual(metrics["toolMs"], {"webSearch": 70, "commandExecution": 15, "fileChange": 53})
        self.assertEqual((metrics["toolCalls"], metrics["toolObservedCalls"], metrics["toolWallMs"]), (6, 4, 100))
        self.assertNotIn("private", json.dumps(metrics))

    async def test_only_completed_structured_audit_replies_have_delivery_error(self):
        schema = {"type": "object"}
        for auditor, structured, status, code in (
            (True, schema, "completed", "WORKFLOW_AGENT_OUTPUT_INCOMPLETE"),
            (False, schema, "completed", "WORKFLOW_CODEX_ERROR"),
            (True, None, "completed", "WORKFLOW_CODEX_ERROR"),
            (True, schema, "failed", "WORKFLOW_CODEX_ERROR"),
        ):
            for answer in (None, '{"ok":'):
                if structured is None and answer is not None:
                    continue
                with self.subTest(auditor=auditor, structured=structured, status=status, answer=answer):
                    state = _Turn("test-thread", auditor=auditor)
                    if answer is not None:
                        await state.receive(item("agentMessage", phase="final_answer", text=answer))
                    state.completed = {"id": "test-turn", "status": status}
                    with self.assertRaises(CodexError) as raised:
                        await state.finish(None, {"id": "test-turn"}, structured)
                    self.assertEqual(raised.exception.code, code)

    async def test_auditor_can_only_attach_images_from_its_package(self):
        adapter = Adapter(Path.cwd())
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            audit_dir = root / "package"
            audit_dir.mkdir()
            outside = root / "outside.jpg"
            outside.touch()
            link = audit_dir / "reference.jpg"
            link.symlink_to(outside)
            with self.assertRaisesRegex(CodexError, "fuera de su directorio"):
                await adapter.run(prompt="Audita", schema=None, role="Auditor", kind="auditor",
                                  model="flash", session_id=None, audit_dir=audit_dir, images=[link])

    async def test_auditor_uses_ephemeral_read_only_thread_and_staged_image(self):
        adapter = Adapter(Path.cwd())
        adapter.audit_settings = ()
        calls = {}

        class FakeRpc:
            async def request(self, method, params, on_message=None):
                calls[method] = params
                if method == "thread/start":
                    return {"model": "example-model", "thread": {"id": "test-thread"}, "activePermissionProfile": {"id": _AUDIT_PROFILE}}
                if method == "turn/start":
                    await on_message(item("agentMessage", phase="final_answer", text='{"ok":true}'))
                    return {"turn": {"id": "test-turn"}}
                raise AssertionError(f"Unexpected request {method}")

            async def read(self, timeout):
                return {"method": "turn/completed", "params": {
                    "threadId": "test-thread", "turn": {"id": "test-turn", "status": "completed"},
                }}

        @asynccontextmanager
        async def open_connection(cwd, settings):
            self.assertIn(f'default_permissions="{_AUDIT_PROFILE}"', settings)
            self.assertIn(f'permissions.{_AUDIT_PROFILE}.filesystem={{ "{cwd}" = "read" }}', settings)
            yield FakeRpc()

        async def verified(rpc, cwd):
            return None

        adapter._open = open_connection
        adapter._verify_auditor = verified
        with tempfile.TemporaryDirectory() as directory:
            audit_dir = Path(directory).resolve()
            image = audit_dir / "sheet.jpg"
            image.touch()
            result = await adapter.run(prompt="Audita", schema={"type": "object"}, role="Auditor", kind="auditor",
                                       model="flash", session_id=None, audit_dir=audit_dir, images=[image])
        self.assertTrue(calls["thread/start"]["ephemeral"])
        self.assertNotIn("sandbox", calls["thread/start"])
        self.assertNotIn("sandboxPolicy", calls["turn/start"])
        self.assertEqual(calls["turn/start"]["input"][1], {"type": "localImage", "path": str(image)})
        self.assertEqual(result["result"], {"ok": True})
        self.assertEqual(result["toolCalls"], 0)

    async def test_creator_keeps_temporary_context_for_more_than_one_turn(self):
        adapter = Adapter(Path.cwd())
        adapter.creator_settings = ()
        opened = []
        closed = []

        class FakeRpc:
            def __init__(self):
                self.calls = []

            async def request(self, method, params, on_message=None):
                self.calls.append(method)
                if method == "thread/start":
                    self_case.assertTrue(params["ephemeral"])
                    self_case.assertEqual(params["sandbox"], "workspace-write")
                    return {"model": "example-model", "thread": {"id": "test-thread", "ephemeral": True}}
                if method == "turn/start":
                    self_case.assertEqual(params["threadId"], "test-thread")
                    await on_message(item("agentMessage", phase="final_answer", text='{"ok":true}'))
                    return {"turn": {"id": "test-turn"}}
                raise AssertionError(f"Unexpected request {method}")

            async def read(self, timeout):
                return {"method": "turn/completed", "params": {
                    "threadId": "test-thread", "turn": {"id": "test-turn", "status": "completed"},
                }}

        self_case = self

        @asynccontextmanager
        async def open_connection(cwd, config):
            rpc = FakeRpc()
            opened.append(rpc)
            try:
                yield rpc
            finally:
                closed.append(rpc)

        async def verified(rpc):
            return None

        adapter._open = open_connection
        adapter._verify_creator = verified
        params = {
            "prompt": "Encargo", "schema": {"type": "object"}, "role": "Director",
            "kind": "creator", "model": "inherit", "audit_dir": None, "images": [],
        }
        first = await adapter.run(**params, session_id=None, retain_session=True)
        self.assertEqual(closed, [])
        with self.assertRaisesRegex(CodexError, "no corresponde"):
            await adapter.run(**{**params, "role": "Otro especialista"}, session_id=first["sessionId"])
        again = await adapter.run(**params, session_id=first["sessionId"], retain_session=True)
        self.assertEqual(first["sessionId"], again["sessionId"])
        self.assertEqual(len(opened), 1)
        self.assertEqual(opened[0].calls, ["thread/start", "turn/start", "turn/start"])
        await adapter.close()
        self.assertEqual(closed, opened)

        adapter = Adapter(Path.cwd())
        adapter.creator_settings = ()
        adapter._open = open_connection
        adapter._verify_creator = verified
        await adapter.run(**params, session_id=None, retain_session=False)
        self.assertEqual(closed, opened)
        self.assertEqual(opened[-1].calls, ["thread/start", "turn/start"])
        self.assertEqual(adapter.sessions, {})

    async def test_image_generation_accepts_only_native_artifact_with_observed_references(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            adapter = Adapter(root)
            adapter.native_images = True
            adapter.audit_settings = ()
            reference = root / "reference.png"
            reference.write_bytes(b"reference input")
            generated = root / "generated_images" / "test-thread" / "output.png"
            generated.parent.mkdir(parents=True)
            generated.write_bytes(b"\x89PNG\r\n\x1a\nfake png")
            reports_input = True
            check_effort = self.assertEqual

            class FakeRpc:
                async def request(self, method, params, on_message=None):
                    if method == "thread/start":
                        return {"model": "example-model", "thread": {"id": "test-thread"}, "activePermissionProfile": {"id": _AUDIT_PROFILE}}
                    if method == "turn/start":
                        check_effort(params["effort"], "low")
                        staged_path = params["input"][1]["path"]
                        supplied = [{"path": staged_path, "sha256": hashlib.sha256(reference.read_bytes()).hexdigest()}]
                        await on_message(item("imageGeneration", status="completed", savedPath=str(generated),
                                              inputImages=supplied if reports_input else []))
                        return {"turn": {"id": "test-turn"}}
                    raise AssertionError(f"Unexpected request {method}")

                async def read(self, timeout):
                    return {"method": "turn/completed", "params": {
                        "threadId": "test-thread", "turn": {"id": "test-turn", "status": "completed"},
                    }}

            @asynccontextmanager
            async def open_connection(cwd, config):
                self.assertIn("features.image_generation=true", config)
                yield FakeRpc()

            async def verified(rpc, cwd, image_only):
                self.assertTrue(image_only)

            adapter._open = open_connection
            adapter._verify_auditor = verified
            with patch.dict(os.environ, {"CODEX_HOME": str(root)}):
                result = await adapter.generate_image(prompt=f"Usa {reference}", images=[reference])
                self.assertEqual(result["path"], str(generated))
                self.assertEqual(result["readFilesCount"], 1)
                reports_input = False
                with self.assertRaisesRegex(CodexError, "uso íntegro"):
                    await adapter.generate_image(prompt=f"Usa {reference}", images=[reference])

    async def test_image_generation_allows_external_fabrica_projects_root_and_blocks_outside(self):
        with tempfile.TemporaryDirectory() as repo_dir, tempfile.TemporaryDirectory() as ext_dir, tempfile.TemporaryDirectory() as outside_dir:
            root = Path(repo_dir).resolve()
            ext_projects = Path(ext_dir).resolve()
            outside = Path(outside_dir).resolve()
            adapter = Adapter(root)
            adapter.native_images = True
            adapter.audit_settings = ()

            ext_ref = ext_projects / "episodes" / "ep-ext" / "work" / "cover-reference.png"
            ext_ref.parent.mkdir(parents=True)
            ext_ref.write_bytes(b"\x89PNG\r\n\x1a\next ref")

            outside_ref = outside / "unauthorized.png"
            outside_ref.write_bytes(b"\x89PNG\r\n\x1a\noutside")

            generated = root / "generated_images" / "test-thread" / "output.png"
            generated.parent.mkdir(parents=True)
            generated.write_bytes(b"\x89PNG\r\n\x1a\nfake png")

            class FakeRpc:
                async def request(self, method, params, on_message=None):
                    if method == "thread/start":
                        return {"model": "example-model", "thread": {"id": "test-thread"}, "activePermissionProfile": {"id": _AUDIT_PROFILE}}
                    if method == "turn/start":
                        staged_path = params["input"][1]["path"]
                        supplied = [{"path": staged_path, "sha256": hashlib.sha256(ext_ref.read_bytes()).hexdigest()}]
                        await on_message(item("imageGeneration", status="completed", savedPath=str(generated), inputImages=supplied))
                        return {"turn": {"id": "test-turn"}}
                    raise AssertionError(f"Unexpected request {method}")

                async def read(self, timeout):
                    return {"method": "turn/completed", "params": {
                        "threadId": "test-thread", "turn": {"id": "test-turn", "status": "completed"},
                    }}

            @asynccontextmanager
            async def open_connection(cwd, config):
                yield FakeRpc()

            async def verified(rpc, cwd, image_only):
                self.assertTrue(image_only)

            adapter._open = open_connection
            adapter._verify_auditor = verified
            with patch.dict(os.environ, {"CODEX_HOME": str(root), "FABRICA_PROJECTS_ROOT": str(ext_projects)}):
                result = await adapter.generate_image(prompt=f"Usa {ext_ref}", images=[ext_ref])
                self.assertEqual(result["path"], str(generated))
                self.assertEqual(result["readFilesCount"], 1)
                with self.assertRaisesRegex(CodexError, "fuera de los recursos"):
                    await adapter.generate_image(prompt=f"Usa {outside_ref}", images=[outside_ref])

    def test_output_schema_closes_nested_objects_without_changing_input(self):
        nested = {"type": "object", "properties": {"status": {"type": "string"}}}
        original = {"type": "object", "properties": {"rows": {"type": "array", "items": nested}}}
        result = _output_schema(original)
        self.assertFalse(result["additionalProperties"])
        self.assertFalse(result["properties"]["rows"]["items"]["additionalProperties"])
        self.assertNotIn("additionalProperties", original)
        self.assertNotIn("additionalProperties", nested)

    def test_rpc_diagnostics_do_not_echo_transport_values(self):
        detail = _protocol_error_detail("Invalid request: unknown field `unknownField` at /private/path")
        self.assertIn("unknownField", detail)
        self.assertNotIn("/private/path", detail)
        self.assertEqual(_protocol_error_detail("unexpected response with secret"), "")

    def test_discover_codex_executable_precedence_and_fail_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            tmp = Path(directory).resolve()
            explicit_bin = tmp / "explicit-codex"
            explicit_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            explicit_bin.chmod(explicit_bin.stat().st_mode | stat.S_IXUSR)

            path_dir = tmp / "bin"
            path_dir.mkdir()
            path_bin = path_dir / "codex"
            path_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            path_bin.chmod(path_bin.stat().st_mode | stat.S_IXUSR)

            fallback_bin = tmp / "fallback-codex"
            fallback_bin.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
            fallback_bin.chmod(fallback_bin.stat().st_mode | stat.S_IXUSR)

            with patch.object(codex_adapter, "_CODEX_FALLBACK_PATHS", (fallback_bin,)):
                # Explicit valid FABRICA_CODEX_BIN wins over PATH and fallbacks
                self.assertEqual(
                    _discover_codex_executable({"FABRICA_CODEX_BIN": str(explicit_bin), "PATH": str(path_dir)}),
                    str(explicit_bin.resolve()),
                )
                # Invalid FABRICA_CODEX_BIN fails closed even if PATH and fallback exist
                self.assertIsNone(
                    _discover_codex_executable({"FABRICA_CODEX_BIN": str(tmp / "missing-codex"), "PATH": str(path_dir)}),
                )
                # PATH lookup wins over fallback
                self.assertEqual(
                    _discover_codex_executable({"PATH": str(path_dir)}),
                    str(path_bin),
                )
                # Fallback path used when PATH has no codex
                self.assertEqual(
                    _discover_codex_executable({"PATH": str(tmp / "empty")}),
                    str(fallback_bin.resolve()),
                )

    async def test_stderr_rolling_buffer_redacts_secrets_and_attaches_on_eof(self):
        class FakeStream:
            def __init__(self, chunks):
                self._chunks = list(chunks)

            async def read(self, n=-1):
                return self._chunks.pop(0) if self._chunks else b""

        buf = bytearray()
        huge = b"A" * 5000 + b"\nAuth error with sk-secret12345678 and AIzaSyLeakValue999999 and Bearer demo\n"
        await _drain_stderr(FakeStream([huge[:3000], huge[3000:]]), buf, limit=4096)
        self.assertLessEqual(len(buf), 4096)
        excerpt = _sanitize_stderr_excerpt(buf)
        self.assertIn("Auth error", excerpt)
        self.assertNotIn("sk-secret12345678", excerpt)
        self.assertNotIn("AIzaSyLeakValue999999", excerpt)
        self.assertNotIn("topsecret99", excerpt)
        self.assertIn("[REDACTED]", excerpt)

        class FakeProc:
            class _Out:
                async def readline(self):
                    return b""

            stdout = _Out()

        rpc = _Rpc(FakeProc(), buf)
        with self.assertRaises(CodexError) as raised:
            await rpc.read(5)
        self.assertIn("Auth error", str(raised.exception))
        self.assertNotIn("AIzaSyLeakValue999999", str(raised.exception))

    def test_low_even_when_minimal_and_high_are_available(self):
        with tempfile.TemporaryDirectory() as library, patch.dict(os.environ, FABRICA_LIBRARY_ROOT=library):
            adapter = Adapter(Path.cwd())
        adapter.models = ({
            "isDefault": True, "model": "example-model",
            "supportedReasoningEfforts": [
                {"reasoningEffort": level} for level in ("low", "medium", "high", "xhigh", "max", "ultra")
            ],
        },)
        self.assertEqual(adapter._effort("flash_lite"), "low")
        self.assertEqual(adapter._effort("flash"), "low")
        self.assertEqual(adapter._effort("pro"), "low")
        adapter.models = ({
            "isDefault": True, "model": "example-model",
            "supportedReasoningEfforts": [{"reasoningEffort": "minimal"}, {"reasoningEffort": "low"}],
        },)
        self.assertEqual(adapter._effort("flash_lite"), "low")

    async def test_allow_network_only_for_creators_and_blocked_for_auditors(self):
        adapter = Adapter(Path.cwd())
        adapter.creator_settings = ()
        seen_settings = []

        class FakeRpc:
            def __init__(self, network_enabled):
                self.network_enabled = network_enabled

            async def request(self, method, params, on_message=None):
                if method == "config/read":
                    return {"config": {
                        "features": {name: False for name in codex_adapter._CREATOR_FEATURES},
                        "agents": {"enabled": False},
                        "mcp_servers": {},
                        "sandbox_workspace_write": {"network_access": self.network_enabled},
                    }}
                if method == "thread/start":
                    return {"model": "example-model", "thread": {"id": "test-thread", "ephemeral": True}}
                if method == "turn/start":
                    await on_message(item("agentMessage", phase="final_answer", text='{"ok":true}'))
                    return {"turn": {"id": "net-turn"}}
                raise AssertionError(f"Unexpected request {method}")

            async def read(self, timeout):
                return {"method": "turn/completed", "params": {
                    "threadId": "test-thread", "turn": {"id": "net-turn", "status": "completed"},
                }}

        @asynccontextmanager
        async def open_connection(cwd, settings):
            seen_settings.append(tuple(settings))
            yield FakeRpc(_CREATOR_NETWORK_SETTING in settings)

        adapter._open = open_connection
        with tempfile.TemporaryDirectory() as directory:
            audit_dir = Path(directory).resolve()
            # 1. Auditor with allow_network=True must fail closed with WORKFLOW_AUDIT_ISOLATION
            with self.assertRaises(CodexError) as raised:
                await adapter.run(
                    prompt="Audita", schema={"type": "object"}, role="Auditor", kind="auditor",
                    model="flash", session_id=None, audit_dir=audit_dir, images=[], allow_network=True,
                )
            self.assertEqual(raised.exception.code, "WORKFLOW_AUDIT_ISOLATION")

        # 2. Creator with allow_network=True passes sandbox_workspace_write.network_access=true
        res_net = await adapter.run(
            prompt="Crea activos", schema={"type": "object"}, role="Creador 4A", kind="creator",
            model="flash", session_id=None, audit_dir=None, images=[], allow_network=True,
        )
        self.assertEqual(res_net["result"], {"ok": True})
        self.assertIn(_CREATOR_NETWORK_SETTING, seen_settings[-1])

        # 3. Creator with allow_network=False explicitly sets network_access=false
        res_off = await adapter.run(
            prompt="Edita parche", schema={"type": "object"}, role="Creador 4B", kind="creator",
            model="flash", session_id=None, audit_dir=None, images=[], allow_network=False,
        )
        self.assertEqual(res_off["result"], {"ok": True})
        self.assertNotIn(_CREATOR_NETWORK_SETTING, seen_settings[-1])
        self.assertIn(codex_adapter._CREATOR_NO_NETWORK_SETTING, seen_settings[-1])

        # 4. _verify_creator fails closed in BOTH directions (missing network for 4A, exposed network for non-4A)
        with self.assertRaises(CodexError):
            await adapter._verify_creator(FakeRpc(False), allow_network=True)
        with self.assertRaises(CodexError):
            await adapter._verify_creator(FakeRpc(True), allow_network=False)


class WorkflowLauncherTests(unittest.IsolatedAsyncioTestCase):
    async def test_unavailable_video_or_audio_blocks_production_without_a_silent_fallback(self):
        class Adapter:
            def __init__(self, missing):
                self.missing = missing

            async def doctor(self):
                cap = dict.fromkeys(("available", "authenticated", "vision", "audio", "video", "audit"), True)
                cap[self.missing] = False
                return cap

            async def close(self):
                pass

        async def local_flow(_):
            return {}

        options = SimpleNamespace(runner="codex", action="doctor", reuse_media=False)
        for missing in ["video", "audio"]:
            with (
                self.subTest(missing=missing),
                patch.dict(run_local.RUNNERS, {"codex": lambda _: Adapter(missing)}),
                patch.object(run_local, "inspect_local_flow", local_flow),
                patch("sys.stdout", new_callable=StringIO) as output,
            ):
                self.assertEqual(await run_local.execute(options, Path.cwd()), 1)
                result = json.loads(output.getvalue())
                self.assertFalse(result["readyForNewProduction"])
                self.assertFalse(result["ok"])

    async def test_doctor_reports_configured_images_but_not_ready_under_seatbelt(self):
        class Adapter:
            async def doctor(self):
                return dict.fromkeys(("available", "authenticated", "vision", "audio", "video", "audit", "imageGeneration"), True)

            async def generate_image(self):
                raise AssertionError("doctor must not generate images")

            async def close(self):
                pass

        async def local_flow(_):
            return {"prepared": False}

        options = SimpleNamespace(runner="codex", action="doctor", reuse_media=False)
        with tempfile.TemporaryDirectory() as root:
            for sandbox, ready in (("seatbelt", False), ("", True)):
                with (
                    patch.dict(os.environ, {"CODEX_SANDBOX": sandbox, "FABRICA_IMAGE_BACKEND": ""}),
                    patch.dict(run_local.RUNNERS, {"codex": lambda _: Adapter()}),
                    patch.object(run_local, "inspect_local_flow", local_flow),
                    patch("sys.stdout", new_callable=StringIO) as output,
                ):
                    self.assertEqual(await run_local.execute(options, Path(root)), 0)
                result = json.loads(output.getvalue())
                self.assertTrue(result["ok"])
                self.assertTrue(result["imageGeneration"]["configured"])
                self.assertEqual(result["readyForNewProduction"], ready)

    @unittest.skipUnless(hasattr(os, "killpg"), "POSIX process groups only")
    async def test_transient_poll_denial_preserves_the_completed_turn(self):
        async def wait():
            return 0

        process = SimpleNamespace(stdin=None, wait=wait, returncode=0)
        with patch.object(os, "killpg", side_effect=[PermissionError(), ProcessLookupError()]) as probes:
            await workflow_process.stop_process_group(process, 123)
        self.assertEqual([c.args for c in probes.call_args_list], [(123, signal.SIGTERM), (123, 0)])
        for probe in (None, PermissionError()):
            with patch.object(os, "killpg", side_effect=[PermissionError(), probe]):
                with self.assertRaises(PermissionError):
                    await workflow_process.stop_process_group(process, 123)
        with patch.object(os, "killpg", side_effect=[None, PermissionError(), ProcessLookupError()]) as signal_group:
            await workflow_process.stop_process_group(process, 123)
        self.assertEqual([c.args for c in signal_group.call_args_list], [(123, signal.SIGTERM), (123, 0), (123, 0)])
        for sig, replies in ((signal.SIGTERM, []), (0, [None]), (signal.SIGKILL, [None, None])):
            with self.subTest(sig=sig), patch.object(os, "killpg", side_effect=[*replies, PermissionError()]) as send:
                with self.assertRaises(PermissionError):
                    await workflow_process.stop_process_group(process, 123, grace=0)
                self.assertEqual(send.call_args.args, (123, sig))

    @unittest.skipUnless(hasattr(os, "killpg"), "POSIX process groups only")
    async def test_cancel_terminates_group_after_leader_exits(self):
        descendant = "import signal,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); print('ready', flush=True); time.sleep(10)"
        leader = f"import subprocess,sys; subprocess.Popen([sys.executable, '-B', '-c', {descendant!r}])"
        process, pgid = await workflow_process.spawn_process(
            sys.executable, "-B", "-c", leader,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )
        stop = workflow_process.stop_process_group
        sent_signals = []
        actual_signal_group = workflow_process._signal_group

        def record_signal(group, sig):
            if sig:
                sent_signals.append(sig)
            return actual_signal_group(group, sig)

        async def stop_quickly(proc, group):
            await stop(proc, group, grace=0.12)

        try:
            self.assertEqual(await asyncio.wait_for(process.stdout.readline(), 2), b"ready\n")
            for _ in range(100):
                if process.returncode is not None:
                    break
                await asyncio.sleep(0.01)
            self.assertEqual(process.returncode, 0)
            with (
                patch.object(workflow_process, "stop_process_group", stop_quickly),
                patch.object(workflow_process, "_signal_group", record_signal),
            ):
                task = asyncio.create_task(workflow_process.communicate_process(process, pgid))
                await asyncio.sleep(0.02)
                self.assertFalse(task.done())
                task.cancel()
                await asyncio.sleep(0.03)
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await asyncio.wait_for(task, 3)
            self.assertEqual(sent_signals, [signal.SIGTERM, signal.SIGKILL])
            self.assertTrue(process.stdout.at_eof())
        finally:
            await stop(process, pgid, grace=0)

    def test_graph_args_resume_reads_saved_style(self):
        with tempfile.TemporaryDirectory() as directory:
            tmp = Path(directory).resolve()
            projects = tmp / "projects"
            proj_dir = projects / "proj_resume_style"
            ep_dir = projects / "episodes" / "ep-resume-style"
            (proj_dir / "00-guion").mkdir(parents=True)
            (ep_dir / "data").mkdir(parents=True)
            (ep_dir / "work").mkdir(parents=True)
            (proj_dir / "manifest.json").write_text(
                json.dumps({"id": "proj_resume_style", "episodeId": "ep-resume-style"}),
                encoding="utf-8",
            )
            (ep_dir / "data" / "style.json").write_text(
                json.dumps({"id":"minimal"}),
                encoding="utf-8",
            )
            fake_runtime = SimpleNamespace(projects=projects)
            opts = run_local.parse_args(["resume", "--project", "proj_resume_style"])
            resumed = run_local.graph_args(opts, fake_runtime)
            self.assertEqual(resumed["style"], "minimal")

    def test_default_style_resolves_from_registry_json_without_flag(self):
        with tempfile.TemporaryDirectory() as directory:
            tmp = Path(directory).resolve()
            reg_dir = tmp / "library" / "editorial" / "visual-styles"
            reg_dir.mkdir(parents=True)
            (reg_dir / "registry.json").write_text(
                json.dumps({
                    "schemaVersion": "visual-styles-registry-1",
                    "defaultStyle": "noir-doc",
                    "styles": [{"id": "dada"}, {"id": "noir-doc"}],
                }),
                encoding="utf-8",
            )
            fake_runtime = SimpleNamespace(root=tmp, projects=tmp / "projects")
            opts = run_local.parse_args(["run", "--request-id", "req_default_style", "--topic", "IA"])
            resolved = run_local.graph_args(opts, fake_runtime)
            self.assertEqual(resolved["style"], "noir-doc")

            # Also verify produce_episode.py's _resolve_default_style_id reads registry.json
