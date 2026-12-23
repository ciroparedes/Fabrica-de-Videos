"""Cover references are optional and can only come from a verified working cut."""
import os
import tempfile
from pathlib import Path
from unittest import TestCase, mock

import cover_frames
import delivery
import media


class CoverFrames(TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        self.project = root / "studio"
        self.ep = root / "episodes" / "demo"
        self.folder = self.ep / "work/portadas/job"
        self.folder.mkdir(parents=True)
        voice = self.ep / "source/master.wav"
        voice.parent.mkdir()
        voice.write_bytes(b"voice")
        self.spec = dict(
            coverEvidence=["cambio", "producto"],
            sequences=[
                dict(startMs=0, endMs=300),
                dict(startMs=300, endMs=600, evidence=["producto"], focusEvent="entrada"),
                dict(startMs=600, endMs=1000, evidence=["cambio"], states={"objeto": {}}),
            ],
            events=[dict(id="impacto", atMs=100, critical=True), dict(id="entrada", atMs=400),
                    dict(id="sale", atMs=800)],
        )
        for name in ("voice-clock", "technical", "editorial"):
            media.save(self.ep / f"data/{name}.json", self.spec if name == "editorial" else {})
        key = media.fingerprint(self.ep, self.ep / "data")
        self.movie = self.ep / f"work/reviews/creative-{key}-0-30/candidate.mp4"
        self.movie.parent.mkdir(parents=True)
        self.movie.write_bytes(b"mock")
        self.report = dict(cut="episode", creative=True, firstFrame=0, frames=30, width=1080,
                           height=1920, inputs=key, voiceSha256=media.digest(voice), mix=dict(voiceGain=1))
        self.preview = self.ep / "work/preview.json"
        self.seal()

    def seal(self):
        self.report.update(sha256=media.digest(self.movie))
        media.save(self.movie.parent / "report.json", dict(self.report, checksum=media.checksum(self.report)))
        media.save(self.preview, dict(candidate=str(self.movie.relative_to(self.ep)), sha256=self.report["sha256"]))

    def references(self, limit=2):
        return cover_frames.reference_frames(self.ep, self.spec, self.folder, limit, project=self.project)

    def test_real_extraction_uses_distinct_evidence_scenes_and_limits(self):
        media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=red:s=1080x1920:d=1:r=30",
                  "-preset", "ultrafast", self.movie)
        self.seal()
        self.assertEqual(self.references(0), [])
        images = self.references(4)
        self.assertEqual([im.name for im in images], ["ensayo-000027.png", "ensayo-000012.png"])
        stream = media.probe(images[0])["streams"][0]
        self.assertEqual((stream["width"], stream["height"]), (540, 960))
        self.assertEqual(cover_frames._moments(dict(events=self.spec["events"]), 30), [3])

    def test_manifest_authorizes_the_same_rehearsal_after_cover_install(self):
        self.preview.unlink()
        media.save(self.ep / "data/editorial.json", dict(self.spec, copy="Actualizado"))
        preview = dict(status="ready", episodeId=self.ep.name, sources=delivery.episode_sources(self.ep),
                       file=os.path.relpath(self.movie, media.ROOT), **self.report)
        media.save(self.project / "manifest.json", dict(episodeId=self.ep.name, preview=preview))
        with mock.patch.object(cover_frames, "run") as extract:
            self.references(1)
            self.assertEqual(extract.call_count, 1)
            self.assertIn(self.movie, extract.call_args.args)
            (self.ep / "source/master.wav").write_bytes(b"changed")
            self.assertEqual(self.references(), [])
            self.assertEqual(extract.call_count, 1)

    def test_optional_missing_stale_and_untrusted_previews(self):
        with mock.patch.object(cover_frames, "run") as extract:
            self.preview.unlink()
            self.assertEqual(self.references(), [])
            for value in ("output/final.mp4", "work/reviews/../candidate.mp4", str(self.movie)):
                media.save(self.preview, dict(candidate=value, sha256=self.report["sha256"]))
                self.assertEqual(self.references(), [])
            self.seal()
            self.movie.write_bytes(b"modified")
            self.assertEqual(self.references(), [])
            self.seal()
            media.save(self.movie.parent / "report.json", dict(self.report, checksum="invalid"))
            self.assertEqual(self.references(), [])
            self.seal()
            media.save(self.ep / "data/technical.json", {"changed": True})
            self.assertEqual(self.references(), [])
            extract.assert_not_called()

    def test_linked_movie_is_rejected_before_hashing_or_decoding(self):
        other = self.movie.rename(self.ep / "work/other.mp4")
        with mock.patch.object(cover_frames, "cached_proof") as proof, mock.patch.object(cover_frames, "run") as extract:
            self.movie.symlink_to(other)
            self.assertEqual(self.references(), [])
            self.movie.unlink()
            os.link(other, self.movie)
            self.assertEqual(self.references(), [])
            proof.assert_not_called()
            extract.assert_not_called()
