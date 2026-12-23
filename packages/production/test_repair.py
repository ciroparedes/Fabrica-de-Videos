"""Only reuse the detailed screening if the rest of the decoded movie is identical."""

import tempfile
from pathlib import Path
from unittest import TestCase

import media
import repair
import review


class Repair(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve() / "work/reviews"
        self.previous = "b" * 64
        self.folder = root / f"episode-{self.previous}-0-300"
        self.folder.mkdir(parents=True)
        self.old = self.folder / "candidate.mp4"
        self.new = root / "new/candidate.mp4"
        self.new.parent.mkdir()
        self.encode(self.old)
        self.report = dict(cut="episode", frames=300, inputs=self.previous, reviewPolicy=4,
                           sha256=media.digest(self.old), voiceSha256="voice")
        self.repairs = [dict(start=3.2, end=3.8), dict(start=3.4, end=4.0)]
        media.save(self.folder / "report.json", self.report)
        media.save(self.folder / "director.json", dict(findings=self.repairs[:1]))
        media.save(self.folder / "review.json", [dict(version=4, candidates={"Episode":self.report["sha256"]},
                                                     findings=self.repairs[1:])])

    def encode(self, path, at=None, tone=440):
        filt = "null" if at is None else f"drawbox=width=40:height=20:color=red:t=fill:enable='between(t,{at},{at+0.2})'"
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=black:s=64x96:d=10:r=30",
                  "-f", "lavfi", "-i", f"sine=f={tone}:d=10:r=48000", "-vf", filt, "-g", "1",
                  "-c:v", "libx264", "-c:a", "aac", "-ac", "2", "-y", path)

    def scope(self):
        report = dict(self.report, inputs="new", sha256=media.digest(self.new))
        return repair.repair_scope((self.new, report), self.repairs, self.previous)

    def test_local_change_covers_both_reviewers_and_neighbours(self):
        self.encode(self.new, 3.5)
        scope = self.scope()
        self.assertEqual(scope["spans"], [[2.2, 5.0]])
        proofs = {"Episode": (self.new, dict(self.report, points=[
            dict(atMs=7000, kind="impact"), dict(atMs=3000, kind="reveal")]))}
        row = dict(video="Episode", sha256=self.report["sha256"], start=2, end=5, audio=True, frames=30, fps=10)
        review.require_coverage([row], proofs, detail=True, scope=scope, repairs=self.repairs)
        with self.assertRaisesRegex(ValueError, "Falta imagen"):
            review.require_coverage([dict(row, start=3)], proofs, detail=True, scope=scope)
        with self.assertRaisesRegex(ValueError, "Falta imagen"):
            review.require_coverage([row], proofs)
        self.old.write_bytes(b"changed")
        self.assertIsNone(self.scope())

    def test_unexpected_picture_or_audio_change_requires_complete_inspection(self):
        self.encode(self.new, 8)
        self.assertIsNone(self.scope())
        self.encode(self.new, 3.5, 880)
        self.assertIsNone(self.scope())
