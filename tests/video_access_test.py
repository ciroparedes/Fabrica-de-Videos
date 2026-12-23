"""Reproduce Codex's native image+audio events without making network requests."""

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts/workflows"))
from codex_adapter import _Turn, CodexError
from video_access import CONNECTOR, METADATA, TOOLS, VIEW, VideoAccess, VideoAccessError, isolated, settings


def event(tool, args, result=None, server="codex_apps"):
    return dict(
        type="mcpToolCall",
        id=tool,
        server=server,
        tool=tool,
        arguments=args,
        status="completed",
        result=result or {},
    )


def page(next_cursor=None, sound=True, images=True):
    header = dict(
        window_seconds=[0, 8],
        audio_status="present" if sound else "complete",
        frame_count=int(images),
        next_cursor=next_cursor,
    )
    content = [dict(type="text", text=json.dumps(header))]
    if images:
        content.append(dict(type="image", data="jpeg"))
    if sound:
        content.append(dict(type="audio", data="wav"))
    return dict(content=content)


def clipped(payload):
    body = json.dumps(payload, separators=(",", ":"))
    return {"content": [{"type": "text", "text": body[: body.index("jpeg")] + "…"}]}


class NativeVideoTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.folder = root / "packet"
        self.folder.mkdir()
        self.sources = {label: root / f"{label}.mp4" for label in "AB"}
        for label, source in self.sources.items():
            source.write_bytes(label.encode())
        self.access = VideoAccess(self.folder, self.sources)

    def meta(self, label):
        return event(
            METADATA,
            {"path": str(self.folder / f"{label}.mp4")},
            dict(structuredContent=dict(source_ref="private-" + label, has_audio=True)),
        )

    def view(self, label, **args):
        return dict(
            source_ref="private-" + label, start=0, end=8, fps=3, modalities=["frames", "audio"], **args
        )

    def test_only_video_connector_and_read_methods_enabled(self):
        config = {
            "features": {"apps": True, "code_mode": {"enabled": False}},
            "apps": {
                "_default": {"enabled": False},
                CONNECTOR: {
                    "enabled": True,
                    "default_tools_enabled": False,
                    "tools": {key: {"enabled": True} for key in TOOLS},
                },
            },
        }
        self.assertTrue(isolated(config))
        config["apps"]["other"] = {"enabled": True}
        self.assertFalse(isolated(config))
        self.assertIn("apps.other.enabled=false", settings(config))
        config["apps"]["other"]["enabled"] = False
        config["apps"][CONNECTOR]["tools"]["upload"] = {"enabled": True}
        self.assertFalse(isolated(config))

    def test_rejects_protected_media_and_modified_copies(self):
        forbidden = self.folder.parent / "final.mp4"
        forbidden.write_bytes(b"protected")
        with self.assertRaises(VideoAccessError):
            VideoAccess(self.folder, {"movie": forbidden})
        with self.assertRaises(VideoAccessError):
            VideoAccess(self.folder, {"../escape": self.sources["A"]})
        (self.folder / "A.mp4").write_bytes(b"modified")
        with self.assertRaisesRegex(VideoAccessError, "cambió"):
            self.access.verify()

    def test_visual_accepts_only_explicit_frames_and_requires_evidence_on_first_pass(self):
        for retry in (False, True):
            silent = VideoAccess(self.folder, {"A": self.sources["A"]}, "visual", continuing=retry)
            self.assertIn('modalities=["frames"]', silent.instructions())
            silent.observe(self.meta("A"), True)  # Knowing a soundtrack exists is harmless.
            if retry:
                silent.verify()
            else:
                with self.assertRaises(VideoAccessError):
                    silent.verify()
            for modalities in (None, [], ["audio"], ["frames", "audio"]):
                args = self.view("A")
                if modalities is None:
                    del args["modalities"]
                else:
                    args["modalities"] = modalities
                with self.subTest(modalities=modalities, retry=retry), self.assertRaises(VideoAccessError):
                    silent.observe(event(VIEW, args), False)
            args = dict(self.view("A"), modalities=["frames"])
            silent.observe(event(VIEW, args, page(sound=False)), True)
            silent.verify()
            self.assertTrue(silent.reads[0]["hasAudio"])
            self.assertFalse(silent.reads[0]["audio"])

    def test_visual_rejects_audio_even_if_the_receipt_would_be_ignored(self):
        silent = VideoAccess(self.folder, {"A": self.sources["A"]}, "visual")
        silent.observe(self.meta("A"), True)
        args = dict(self.view("A"), modalities=["frames"])
        unexpected = {"content": [{"type": "audio", "data": "wav"}]}
        for case in (
            event(METADATA, self.meta("A")["arguments"], unexpected),
            event(VIEW, args, unexpected),
            event(VIEW, args, page()),
            event(VIEW, args, clipped(page())),
            event(VIEW, dict(args, cursor="orphan"), clipped(page())),
        ):
            with self.subTest(case=case), self.assertRaisesRegex(VideoAccessError, "recibió audio"):
                silent.observe(case, True)
        self.assertEqual(silent.reads, [])

    def test_supplement_allows_only_missing_material_in_a_fresh_packet(self):
        sources = {"A": self.sources["A"]}
        with self.assertRaises(VideoAccessError):
            VideoAccess(self.folder, sources, "supplement")
        self.access.observe(self.meta("A"), True)
        extra = VideoAccess(self.folder, sources, "supplement", continuing=True)
        extra.verify()  # Correcting a response format requires no additional playback.
        args = dict(self.view("A"), modalities=["audio"])
        with self.assertRaises(VideoAccessError):
            extra.observe(event(VIEW, args, page(images=False)), True)
        extra.observe(self.meta("A"), True)
        extra.observe(event(VIEW, args, page(images=False)), True)
        extra.verify()
        self.assertTrue(extra.reads[0]["audio"])
        self.assertEqual(extra.reads[0]["frames"], 0)
        (self.folder / "A.mp4").write_bytes(b"modified")
        with self.assertRaisesRegex(VideoAccessError, "cambió"):
            extra.verify()

    def test_reference_is_optional_and_never_substitutes_for_the_cut(self):
        for label in ("Animatic", "Episode"):
            access = VideoAccess(self.folder, {label: self.sources["A"], "VozLimpia": self.sources["B"]})
            access.observe(self.meta(label), True)
            access.observe(self.meta("VozLimpia"), True)
            access.observe(event(VIEW, self.view(label), page()), True)
            access.verify()
            audio = dict(self.view("VozLimpia"), modalities=["audio"])
            access.observe(event(VIEW, audio, page(images=False)), True)
            access.verify()
            access.reads.pop(0)
            with self.assertRaises(VideoAccessError):
                access.verify()
            access.observe(event(VIEW, self.view(label), page(sound=False)), True)
            with self.assertRaises(VideoAccessError):
                access.verify()
            access.observe(event(VIEW, self.view(label), page()), True)
            (self.folder / "VozLimpia.mp4").write_bytes(b"modified")
            with self.assertRaisesRegex(VideoAccessError, "cambió"):
                access.verify()

    def test_returning_director_can_skip_only_the_optional_narrative_reference(self):
        sources = {"Episode": self.sources["A"], "NarrativaOpcional": self.sources["B"]}
        for retry in (False, True):
            access = VideoAccess(self.folder, sources, continuing=retry)
            access.observe(self.meta("Episode"), True)
            access.observe(event(VIEW, self.view("Episode"), page(sound=False)), True)
            with self.assertRaises(VideoAccessError):
                access.verify()
            access.observe(event(VIEW, self.view("Episode"), page()), True)
            if retry:
                access.verify()
            else:
                with self.assertRaisesRegex(VideoAccessError, "NarrativaOpcional"):
                    access.verify()

    def test_interleaved_pages_keep_sources_separate(self):
        for label in "AB":
            self.access.observe(self.meta(label), True)
            self.access.observe(dict(event(VIEW, self.view(label), page("same-cursor")), durationMs=13), True)
        self.assertEqual(self.access.reads, [])
        for label in "BA":
            args = self.view(label, cursor="same-cursor")
            args.update(start=0.0, fps=3.0, modalities=["audio", "frames"])
            self.access.observe(dict(event(VIEW, args, page(sound=False)), durationMs=7), True)
        self.access.verify()
        self.assertEqual([v["video"] for v in self.access.reads], ["B", "A"])
        self.assertTrue(all(v["frames"] == 2 and v["audio"] for v in self.access.reads))
        self.assertEqual([v["videoViewMs"] for v in self.access.reads], [20, 20])
        self.assertEqual(len({v["sha256"] for v in self.access.reads}), 2)
        self.assertNotIn("private-", json.dumps(self.access.reads))

    def test_performance_can_defer_coverage_without_relaxing_integrity(self):
        label = "Actuacion_ciro-1"
        access = VideoAccess(self.folder, {label: self.sources["A"]})
        access.verify(defer_coverage=True)
        with self.assertRaises(VideoAccessError):
            access.verify()
        (self.folder / f"{label}.mp4").write_bytes(b"changed")
        with self.assertRaises(VideoAccessError):
            access.verify(defer_coverage=True)

    def test_incomplete_window_and_metadata_alone_cannot_pass(self):
        self.access.observe(self.meta("A"), True)
        self.access.observe(event(VIEW, self.view("A"), page("continuation")), True)
        self.access.observe(event(VIEW, self.view("A", cursor="unknown"), page()), True)
        self.access.observe(event(VIEW, self.view("A"), page(sound=False)), True)
        self.assertFalse(self.access.reads[0]["audio"])
        with self.assertRaises(VideoAccessError):
            self.access.verify()

    def test_large_result_receipts_and_continuations(self):
        for label in "AB":
            self.access.observe(self.meta(label), True)
            self.access.observe(event(VIEW, self.view(label), clipped(page("next"))), True)
            self.assertFalse(any(r["video"] == label for r in self.access.reads))
            self.access.observe(event(VIEW, self.view(label, cursor="next"), page(sound=False)), True)
        self.access.verify()
        self.assertTrue(all(r["frames"] == 2 and r["audio"] and r["receiptOnly"] for r in self.access.reads))

    def test_missing_media_and_broken_headers_never_count(self):
        self.access.observe(self.meta("A"), True)
        partial = page()
        partial["content"].pop()
        self.access.observe(event(VIEW, self.view("A"), partial), True)
        clipped = {"content": [{"type": "text", "text": '{"content":[{"type":"text","text":"…'}]}
        self.access.observe(event(VIEW, self.view("A"), clipped), True)
        self.assertEqual(self.access.reads, [])

    async def test_only_current_source_and_read_methods_accepted(self):
        state = _Turn("audit", auditor=True, video=self.access)

        async def emit(item):
            await state.receive({"method": "item/completed", "params": {"threadId": "audit", "item": item}})

        for item in [
            event("danger", {}),
            event(VIEW, self.view("A")),
            event(METADATA, {"path": str(self.sources["A"])}),
            event(VIEW, self.view("A"), server="other"),
        ]:
            with self.assertRaises(VideoAccessError):
                await emit(item)
        with self.assertRaises(CodexError):
            await emit({"type": "commandExecution"})
        await emit(self.meta("A"))
        await emit(event(VIEW, self.view("A"), page()))
        self.assertEqual(state.metrics()["videoCalls"], 2)
        self.assertEqual(state.metrics()["toolCalls"], 2)
        self.assertEqual(state.metrics()["videoReads"][0]["frames"], 1)
        self.assertEqual(state.metrics()["commandCalls"], 0)
