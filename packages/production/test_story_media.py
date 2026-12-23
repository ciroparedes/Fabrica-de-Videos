"""Bindings between authoring, voice, timeline and project storage, in a disposable workspace."""
import hashlib
import json
import os
import tempfile
from pathlib import Path
from unittest import TestCase, mock

import delivery
import media
import story_media


class Authoring(TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.project = self.root / "project"
        self.ep = self.root / "episodes/test"
        self.sources = self.project / "work/sources"
        self.sources.mkdir(parents=True)
        (self.ep / "assets").mkdir(parents=True)
        (self.ep / "work/reviews").mkdir(parents=True)
        self.file = self.sources / "prueba.mp4"
        self.file.write_bytes(b"original")
        self.sha = media.digest(self.file)
        self.beat = dict(id="test", afterWord=3, durationMs=800, sound="dialogue",
                         source=dict(file="assets/prueba.mp4", url="https://example.org", startMs=100, endMs=900))
        self.brief = dict(storyBeats=[self.beat])
        self.view = dict(sha256=self.sha, start=0, end=1, audio=True, frames=3)
        self.data = dict(streams=[dict(codec_type="video"), dict(codec_type="audio")], format=dict(duration="1"))

    def test_chat_files_exclude_internal_documents_and_pending_or_linked_assets(self):
        out = self.ep / "output"
        out.mkdir()
        for name in ("final.mp4", "portada-tiktok.png", "descripcion.txt", "guion.md", "fuentes.md"):
            (out / name).write_bytes(b"test")
        result = dict(status="ready", file=os.path.relpath(out / "final.mp4", media.ROOT))
        def files():
            return delivery.workflow_result(self.project, self.ep, result)["delivery"]["files"]
        self.assertEqual(set(files()), {"video", "cover", "description"})
        result["tiktok"] = {"pending": ["portada-tiktok.png"]}
        self.assertEqual(set(files()), {"video", "description"})
        (out / "descripcion.txt").unlink()
        (out / "descripcion.txt").symlink_to(out / "guion.md")
        self.assertEqual(files(), {"video": result["file"]})

    def test_source_receipt_and_installation_survive_resume(self):
        with mock.patch.object(story_media, "probe", return_value=self.data):
            for change in [dict(sha256="old"), dict(end=.6), dict(audio=False), dict(frames=0)]:
                with self.assertRaises(ValueError):
                    story_media.seal_sources(self.brief, self.sources, [{**self.view, **change}])
            story_media.seal_sources(self.brief, self.sources, [self.view])
        self.assertEqual(self.beat["source"]["durationMs"], 1000)
        locked = {}
        for _ in range(2):
            story_media.install_sources(self.project, self.ep, self.brief, locked)
            self.assertEqual(locked, {"assets/prueba.mp4": self.sha})
        self.assertFalse(self.file.exists())
        (self.ep / "assets/prueba.mp4").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            story_media.install_sources(self.project, self.ep, self.brief, locked)

    def test_stale_plan_and_wrong_lengths_are_not_reused(self):
        stamp = hashlib.sha256(json.dumps([["test",3,800]], separators=(",", ":")).encode()).hexdigest()
        slot = dict(id="test", afterWord=3, startMs=1500, endMs=2300)
        clock = dict(pausePlanSha256=stamp, pauses=[slot], source=dict(durationMs=3000))
        story_media.check_reservations(self.brief, clock)
        slot["endMs"] -= 1
        with self.assertRaises(ValueError):
            story_media.check_reservations(self.brief, clock)
        self.beat["durationMs"] = 500
        with self.assertRaises(ValueError):
            story_media.check_reservations(self.brief, clock)

    def test_scratch_disposal_is_scoped_repeatable_and_keeps_shared_resources(self):
        work = self.ep / "work"
        review = work / "reviews/candidate.mp4"
        review.write_bytes(b"working")
        for name in ("base-cache", "mix-cache", "scratch"):
            (work / name).mkdir()
        (work / "scratch/resource").symlink_to(self.sources)
        (work / "mix-cache/test.wav").write_bytes(b"fixture")
        media.save(self.project / "work/direction-profile.json", dict(audiovisual=True))
        (self.ep / "output").mkdir()
        for name in ("portada-tiktok.png","descripcion.txt"):
            (self.ep / "output" / name).write_bytes(b"fixture")
        record = dict(status="ready", sha256=media.digest(review), tiktok=dict(pending=["cover"]))
        state = dict(episodeId=self.ep.name, preview=record)
        media.save(self.project / "manifest.json", state)
        for result in (dict(status="failed"), record):
            delivery.release_scratch(self.project, self.ep, result)
            self.assertTrue(self.file.is_file() and (work / "mix-cache").exists())
        record["tiktok"]["pending"].clear()
        media.save(self.project / "manifest.json", state)
        for _ in range(2):
            delivery.release_scratch(self.project, self.ep, record)
        self.assertFalse(self.sources.exists() or (work / "mix-cache").exists() or (work / "base-cache").exists())
        self.assertEqual(review.read_bytes(), b"working")
        self.assertTrue((work / "scratch/resource").is_symlink())
