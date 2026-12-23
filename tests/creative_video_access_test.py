"""Local author previews are optional, turn-scoped and isolated from publication evidence."""

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock

sys.path[:0] = [str(Path(__file__).resolve().parents[1] / p) for p in ("scripts/workflows", "packages/production")]
from codex_adapter import Adapter, CodexError
from run_local import Runtime, WorkflowError
from video_access import METADATA, VIEW, VideoAccess, VideoAccessError


def metadata(path):
    return dict(id="metadata", server="codex_apps", tool=METADATA, arguments={"path": str(path)},
                status="completed", result={"structuredContent": {"source_ref": "local"}})


class CreativeVideoAccessTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.episode = self.root / "projects" / "episodes" / "ep"
        self.work = self.episode / "work"
        self.draft = self.work / "taller" / "prueba.mp4"
        self.draft.parent.mkdir(parents=True)
        self.packet = self.root / "packet"
        self.packet.mkdir()

    def test_director_can_create_inspect_and_revamp_drafts_in_one_turn(self):
        access = VideoAccess(self.packet, {}, work_dir=self.work)
        self.assertIn(str(self.work), access.instructions())
        self.assertIn('modalities=["frames","audio"]', access.instructions())
        access.verify()  # Creating a draft or viewing it is optional.
        view = dict(id="view", server="codex_apps", tool=VIEW, arguments={"source_ref": "local"})
        for path in (self.draft, self.draft.with_suffix(".webm")):
            path.write_bytes(b"draft")
            access.observe(metadata(path), False)
            access.observe(metadata(path), True)
            access.observe(view, False)
            path.unlink()
        access.verify()
        new = VideoAccess(self.packet, {}, work_dir=self.work)
        with self.assertRaises(VideoAccessError):
            new.observe(view, False)

    def test_integrated_cut_has_joint_playback_and_does_not_block_creative_delivery(self):
        self.draft.write_bytes(b"movie")
        videos = {"EnsayoIntegrado": self.draft}
        access = VideoAccess(self.packet, videos, work_dir=self.work)
        self.assertIn("Escúchala y mírala completa", access.instructions())
        access.verify()
        with self.assertRaisesRegex(VideoAccessError, "EnsayoIntegrado"):
            VideoAccess(self.packet, videos).verify()

    def test_an_unread_excerpt_is_optional_only_during_creative_authoring(self):
        self.draft.write_bytes(b"sample")
        videos = {"Ensayo": self.draft}
        access = VideoAccess(self.packet, videos, work_dir=self.work)
        access.verify()
        with self.assertRaisesRegex(VideoAccessError, "Ensayo"):
            VideoAccess(self.packet, videos).verify()
        (self.packet / "Ensayo.mp4").write_bytes(b"changed")
        with self.assertRaisesRegex(VideoAccessError, "cambió"):
            access.verify()

    def test_no_external_files_final_paths_links_or_unstaged_evidence(self):
        access = VideoAccess(self.packet, {}, work_dir=self.work)
        other = self.episode.parent / "other" / "work" / "movie.mp4"
        other.parent.mkdir(parents=True)
        other.write_bytes(b"outside")
        self.draft.write_bytes(b"draft")
        linked = self.work / "alias.mp4"
        linked.symlink_to(self.draft)
        directory = self.work / "linked"
        directory.symlink_to(self.draft.parent)
        hard = self.work / "copy.mp4"
        os.link(other, hard)
        for path in (self.work / "final.mp4", self.work / "bad.mov", self.work / "bad.txt"):
            path.write_bytes(b"invalid")
        for path in (other, hard, linked, directory / self.draft.name, self.work / "final.mp4",
                     self.work / "bad.mov", self.work / "bad.txt", self.episode / "output" / "final.mp4",
                     self.work / ".." / "work" / "taller" / self.draft.name):
            with self.subTest(path=path), self.assertRaises(VideoAccessError):
                access.observe(metadata(path), False)
        with self.assertRaises(VideoAccessError):
            VideoAccess(self.packet, {}).observe(metadata(self.draft), False)
        staged = VideoAccess(self.packet, {"Episode": other}, work_dir=self.work)
        staged.observe(metadata(self.draft), True)
        with self.assertRaisesRegex(VideoAccessError, "Episode"):
            staged.verify()

    async def test_runtime_grants_only_the_current_creative_director_access(self):
        adapter = Adapter(self.root)
        reads = [{"video": "work:abc", "sha256": "abc"}]
        adapter.run = AsyncMock(return_value={"result": {}, "sessionId": "session", "videoReads": reads})
        runtime = Runtime(self.root, "codex", "test", adapter, True)
        runtime.projects = self.root / "projects"
        runtime.episode_dir = self.episode
        runtime.log = lambda _: None
        kwargs = dict(prompt="test", schema={}, role="Dirección audiovisual", type_name="fabrica_director",
                      model="creative", session_id=None, videos={}, creative_authoring=True)
        with self.assertRaises(WorkflowError):  # Publication is excluded.
            await runtime.run_worker(**kwargs)
        runtime.creative_delivery = True
        for changes in ({"audit_dir": self.packet}, {"type_name": "fabrica_auditor_caged"},
                        {"video_mode": "visual"}, {"model": "review"}):
            with self.subTest(changes=changes), self.assertRaises(WorkflowError):
                await runtime.run_worker(**{**kwargs, **changes})
        result, _ = await runtime.run_worker(**kwargs)
        self.assertEqual(result["videoReads"], reads)
        self.assertEqual(adapter.run.call_args.kwargs["work_dir"], self.work)
        await runtime.run_worker(**{**kwargs, "creative_authoring": False})
        self.assertNotIn("work_dir", adapter.run.call_args.kwargs)

    async def test_adapter_rejects_work_directory_for_auditors(self):
        with self.assertRaises(CodexError):
            await Adapter(self.root).run(prompt="", schema={}, role="Auditor", kind="auditor", model="review",
                                         session_id=None, audit_dir=str(self.packet), images=[], videos={"Episode": self.draft},
                                         work_dir=self.work)

    async def test_research_before_voice_is_scoped_to_the_pinned_project(self):
        adapter = Adapter(self.root)
        adapter.run = AsyncMock(return_value={"result": {}, "sessionId": "director", "videoReads": [{"frames": 2}]})
        runtime = Runtime(self.root, "codex", "test", adapter, False)
        runtime.projects, runtime.project_id = self.root / "projects", "selected"
        runtime.creative_delivery = True
        runtime.log = lambda _: None
        kwargs = dict(prompt="test", schema={}, role="Dirección audiovisual", type_name="fabrica_director",
                      model="creative", session_id=None, videos={}, research_media=True, allow_network=True)
        with self.assertRaises(WorkflowError):
            await runtime.run_worker(**kwargs)
        runtime.audiovisual = True
        result, _ = await runtime.run_worker(**kwargs)
        self.assertEqual(result["videoReads"], [{"frames": 2}])
        folder = adapter.run.call_args.kwargs["work_dir"]
        self.assertEqual(folder, runtime.projects / "selected/work/sources")
        folder.mkdir(parents=True)
        video = folder / "sample.mp4"
        video.write_bytes(b"source")
        access = VideoAccess(self.packet, {}, work_dir=folder)
        access.observe(metadata(video), True)
        for forbidden in (folder.parent / "private.mp4", folder / "final.mp4"):
            forbidden.write_bytes(b"private")
            with self.assertRaises(VideoAccessError):
                access.observe(metadata(forbidden), False)
        with self.assertRaises(WorkflowError):
            await runtime.run_worker(**{**kwargs,"audit_dir":self.packet})
