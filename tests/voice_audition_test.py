"""Evidence must show complete listening and an isolated recheck before spending another take."""

from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "packages/production"))
import voice_audition as audition


class VoiceAudition(unittest.TestCase):
    def test_listen_to_entire_candidate_then_confirm_the_reported_phrase(self):
        proof = (None, dict(frames=2700, sha256="original"))
        text = "Espera a que se quede quieto."
        full = dict(video="Voz", sha256="original", start=0, end=90, frames=90, fps=1, audio=True)
        detail = dict(full, start=59, end=62, frames=3)
        defect = dict(start=60.03, end=60.3, expected="quede", heard="crede")
        note = dict(
            approved=False,
            observations="Consonante intrusa en quede",
            defects=[defect],
            videoReads=[full, detail],
        )
        audition.verify(note, proof, text)
        for changes in (
            dict(approved=True),
            dict(videoReads=[full]),
            dict(videoReads=[dict(full, audio=False), detail]),
            dict(videoReads=[full, dict(detail, sha256="otro")]),
            dict(defects=[dict(defect, expected="algo inventado")]),
            dict(defects=[dict(defect, heard="quede")]),
        ):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                audition.verify({**note, **changes}, proof, text)
        audition.verify({**note, "approved": True, "defects": [], "videoReads": [full]}, proof, text)

    def test_a_short_first_listen_is_not_a_separate_confirmation(self):
        proof = (None, dict(frames=90, sha256="original"))
        first = dict(video="Voz", sha256="original", start=0, end=3, frames=3, fps=1, audio=True)
        note = dict(
            approved=False, observations="Revisé la palabra en cuestión.",
            defects=[dict(start=1.1, end=1.3, expected="uno", heard="humo")],
            videoReads=[first],
        )
        with self.assertRaisesRegex(ValueError, "Reescucha"):
            audition.verify(note, proof, "Uno.")
        note["videoReads"].append(dict(first, start=1, end=1.5, frames=0))
        audition.verify(note, proof, "Uno.")


class ResumeVoiceAudition(unittest.IsolatedAsyncioTestCase):
    async def test_recheck_only_the_defect_in_the_same_isolated_session(self):
        runtime = SimpleNamespace(
            adapter=SimpleNamespace(_effort=lambda _: "xhigh"),
            release_session=AsyncMock(),
        )

        def reference(wav, movie, frames):
            movie.write_bytes(b"mock")
            return audition.digest(movie)

        requests = []

        async def worker(prompt, schema, role, kind, effort, session_id, **kwargs):
            requests.append((session_id, kwargs["audit_dir"], kwargs["video_mode"]))
            sha = audition.digest(kwargs["videos"]["Voz"])
            row = dict(video="Voz", sha256=sha, start=0, end=90, frames=90, fps=1, audio=True)
            if session_id:
                self.assertIn("60.03", prompt)
                row.update(start=59, end=62, frames=0)
            return dict(
                approved=False, observations="La consonante añadida se oye en la última frase.",
                defects=[dict(start=60.03, end=60.3, expected="quede", heard="crede")],
                videoReads=[row],
            ), "listener"

        runtime.run_worker = worker
        with tempfile.TemporaryDirectory() as name, patch.object(audition, "voice_reference", reference):
            wav = Path(name) / "voice.wav"
            with wave.open(str(wav), "wb") as stream:
                stream.setparams((1, 2, 8000, 0, "NONE", "NONE"))
                stream.writeframes(bytes(90 * 8000 * 2))
            result = await audition.audition(runtime, wav, "Espera a que se quede quieto.")
        self.assertEqual(len(result["videoReads"]), 2)
        self.assertFalse(result["approved"])
        directory = requests[0][1]
        self.assertEqual(requests, [(None, directory, "coverage"), ("listener", directory, "supplement")])
        runtime.release_session.assert_awaited_once_with("listener")
