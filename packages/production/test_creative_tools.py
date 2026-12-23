"""Offline checks for the compact director. Never contact a provider."""
import asyncio
import runpy
import tempfile
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, Mock, patch

import director
import media
import techniques


class CreativeBatches(IsolatedAsyncioTestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.ep = Path(tmp.name).resolve()
        (self.ep / "assets").mkdir()
        self.image = self.ep / "resource.png"
        self.image.write_bytes(b"picture")
        self.request = self.ep / "work/image-requests.json"
        self.item = dict(file="assets/frame.png", prompt="Papel de arroz")
        self.runtime = SimpleNamespace(
            generate_image=AsyncMock(return_value={"imagePath": str(self.image)}), reuse_media=False, note=Mock())

    async def test_batches_begin_without_stopping_the_director(self):
        image_started = asyncio.Event()
        support_started = asyncio.Event()
        acting = asyncio.Event()

        async def author():
            media.save(self.request, [self.item])
            media.save(self.ep / "work/flow-requests.json", [])
            await asyncio.wait_for(image_started.wait(), timeout=3)
            await asyncio.wait_for(support_started.wait(), timeout=3)
            acting.set()
            return "scene"

        async def batch(started, name):
            started.set()
            await asyncio.wait_for(acting.wait(), timeout=3)
            return name

        response = await director.with_resources(author(), self.ep,
            lambda: batch(image_started, "art"), lambda: batch(support_started, "support"))
        self.assertEqual(response, ["scene", "art", "support"])

    async def test_receipts_reuse_verified_bytes_for_identical_assets(self):
        second = dict(self.item, file="assets/other.png")
        media.save(self.request, [self.item, second])
        result = await director.requested_images(self.runtime, self.ep)
        self.assertEqual(list(result.values()), ["lista", "reutilizada"])
        media.save(self.request, [self.item])
        await director.requested_images(self.runtime, self.ep)
        self.runtime.generate_image.assert_awaited_once()
        self.assertFalse(self.request.exists())
        self.assertEqual((self.ep / second["file"]).read_bytes(), self.image.read_bytes())
        (self.ep / self.item["file"]).write_bytes(b"changed")
        media.save(self.request, [self.item])
        with self.assertRaisesRegex(ValueError, "Cambió"):
            await director.requested_images(self.runtime, self.ep)
        self.runtime.generate_image.assert_awaited_once()

    async def test_ambiguous_provider_result_is_not_submitted_twice(self):
        self.runtime.generate_image.side_effect = asyncio.CancelledError
        media.save(self.request, [self.item])
        with self.assertRaises(asyncio.CancelledError):
            await director.requested_images(self.runtime, self.ep)
        result = await director.requested_images(self.runtime, self.ep)
        self.assertIn("sin confirmar", result[self.item["file"]])
        self.runtime.generate_image.assert_awaited_once()
        self.assertFalse((self.ep / self.item["file"]).exists())

    async def test_disabled_generation_and_external_targets_do_not_reach_provider(self):
        media.save(self.request, [self.item])
        self.runtime.reuse_media = True
        with self.assertRaisesRegex(ValueError, "reuse-media"):
            await director.requested_images(self.runtime, self.ep)
        self.runtime.reuse_media = False
        media.save(self.request, [dict(self.item, file="../outside.png")])
        with self.assertRaisesRegex(ValueError, "Destino"):
            await director.requested_images(self.runtime, self.ep)
        self.runtime.generate_image.assert_not_awaited()


class PythonTechnique(TestCase):
    def test_catalog_is_lazy_and_marks_only_detected_modules(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(
                techniques, "catalog_root", return_value=media.ROOT / "library/techniques"):
            ep = Path(tmp).resolve()
            (ep / "work").mkdir()
            available = {}
            pins, catalog = techniques.prepare(ep, "free", availability=available, capabilities={
                "python": True, "remotion": False, "pymunk": True, "scipy": False})
            self.assertFalse(pins)
            self.assertFalse((ep / "creative/techniques").exists())
            self.assertIn("movimiento-python", catalog)
            self.assertIn("skia", available["tools"])
            self.assertIn("pymunk", available["tools"])
            self.assertNotIn("scipy", available["tools"])
            self.assertNotIn("remotion", available["tools"])
            prompt = techniques.index_for_author(ep, catalog, available, pins)
            self.assertIn("work/techniques.md", prompt)
            self.assertNotIn("movimiento-python", prompt)
            self.assertEqual((ep / "work/techniques.md").read_text(), catalog)

    def test_random_access_and_reaction_share_the_v2_contact_and_wav(self):
        key = "movimiento-python"
        source = media.ROOT / "library/techniques" / key / "1"
        techniques.verify_package(source, key, 1)
        motion = SimpleNamespace(**runpy.run_path(str(source / "movimiento.py")))
        def position(t):
            return motion.throw(t, .1, .9, (0, 0), (160, 0), 1000)
        self.assertEqual(position(.9), (160, 0))
        self.assertEqual(position(.5), (80, -80))
        self.assertEqual(position(.9), (160, 0))
        self.assertEqual(motion.response(.9, .9, 3, 4, 20), 0)
        self.assertGreater(motion.response(.95, .9, 3, 4, 20), 0)
        self.assertEqual(motion.project(60, 40, 500, 500), (570, 980, .5))
        self.assertIsNone(motion.project(1, 1, -500, 500))
        with tempfile.TemporaryDirectory() as tmp:
            ep = Path(tmp).resolve()
            (ep / "assets").mkdir()
            (ep / "scenes").mkdir()
            (ep / "scenes/film.py").touch()
            media.save(ep / "data/style.json", dict(musicAllowed=False))
            media.save(ep / "data/brief.json", {})
            sound = "assets/strike.wav"
            motion.resonate(ep / sound, [(220, 12, 1), (561, 23, .25)], duration=.1)
            with wave.open(str(ep / sound), "rb") as audio:
                self.assertEqual((audio.getframerate(), audio.getnframes()), (48000, 4800))
                self.assertNotEqual(audio.readframes(50), bytes(100))
            event, tracks = motion.impact("encuentro", .9, sound)
            _, events, cues = media.compile_cut(ep, dict(
                version=2, entry="scenes/film.py", events=[event], tracks=tracks),
                dict(source=dict(durationMs=1200), words=[]))
            self.assertEqual(events["encuentro"]["atMs"], cues[0]["startMs"])
            self.assertEqual(cues[0]["impactAtMs"], 900)
