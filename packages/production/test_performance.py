"""Offline bookend previews use synchronized images and only the immutable voice."""

import math
import subprocess
from array import array
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, Mock, patch

import media
from performance import Performance, prepare_samples


class PerformanceSamples(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.ep = Path(tmp.name).resolve()
        self.folder = self.ep / "work" / "acting"
        self.source = self.ep / "montage.mp4"
        self.voice = self.ep / "source/master.wav"
        self.voice.parent.mkdir()
        self.hook = dict(id="ciro-1", role="hook", mode="full", status="ready", startMs=0, endMs=900,
                         syncWindow=dict(startMs=40, endMs=766))
        self.closing = dict(id="ciro-3", role="closing", mode="full", status="recovered",
                            startMs=2110, endMs=2640)

    def prepare(self, *rows):
        return prepare_samples(self.ep, dict(appearances=rows), self.source, self.folder)

    def test_only_synchronized_full_takes_with_original_audio_and_no_black_edges(self):
        # The montage deliberately carries the wrong audio, plus black gaps on its
        # 24 fps grid. Its useful windows disagree with both integer seconds and 30 fps.
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                  "color=black:s=180x320:r=24:d=3,drawbox=c=white:t=fill:enable='between(n,1,17)+between(n,51,62)',"
                  "drawbox=c=gray:t=fill:enable='eq(n,3)+eq(n,51)'",
                  "-f", "lavfi", "-i", "sine=f=1500:r=48000:d=3", "-c:v", "libx264", self.source)
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                  "aevalsrc=sin(2*PI*(401*t+100*t*t))*0.4:s=24000:d=3", self.voice)
        before = media.digest(self.voice)
        inset = dict(id="ciro-2", role="inset", mode="bust", status="ready", startMs=911, endMs=1830)
        samples = self.prepare(self.hook, inset, self.closing)
        self.assertEqual(set(samples), {"Actuacion_ciro-1", "Actuacion_ciro-3"})
        for label, start, end in (("Actuacion_ciro-1", 40, 766), ("Actuacion_ciro-3", 2110, 2640)):
            path, report = samples[label]
            video, audio = media.probe(path)["streams"]
            self.assertEqual((video["width"], video["height"], video["avg_frame_rate"]), (540, 960, "30/1"))
            self.assertEqual((float(video["start_time"]), float(audio["start_time"])), (0, 0))
            self.assertEqual(report, {"frames": math.ceil((end - start) * .03), "sha256": media.digest(path)})
            self.assertEqual(report["frames"], int(video["nb_frames"]))
            gray = subprocess.check_output(["ffmpeg", "-v", "error", "-i", path,
                                            "-vf", "scale=2:2,format=gray", "-f", "rawvideo", "-"])
            self.assertGreater(min(gray), 105)
            self.assertEqual([i for i, value in enumerate(gray[::4]) if value < 200],
                             [2, 3] if start == 40 else [0, 1])
            pcm = array("h", subprocess.check_output(["ffmpeg", "-v", "error", "-i", path,
                                                      "-f", "s16le", "-ar", "24000", "-"]))
            # Check phase at the exact master offset, not just track duration.
            times = (start / 1000 + i / 24000 for i in range(240, 2400))
            signal = [math.sin(2 * math.pi * (401 * t + 100 * t * t)) for t in times]
            self.assertGreater(sum(v*x for v, x in zip(pcm[240:], signal)) / len(signal), 5000)
        self.assertEqual(media.digest(self.voice), before)
        self.assertEqual(self.hook["startMs"], 0)
        target, report = samples["Actuacion_ciro-1"]
        with self.assertRaises(FileExistsError):
            self.prepare(self.hook)
        self.assertEqual(media.digest(target), report["sha256"])
        self.assertEqual(len(list(self.folder.iterdir())), 2)

    def test_no_ready_bookends_skips_entire_preparation(self):
        self.assertEqual(self.prepare(dict(self.hook, status="substituted"),
                                      dict(self.closing, status="planned")), {})
        self.assertFalse(self.folder.exists())

    def test_directed_inset_alone_gets_its_own_synchronized_sample(self):
        self.voice.touch()
        self.source.touch()
        row = dict(self.hook, role="inset", mode="circle", path=[dict(atMs=60, x=280, y=200, scale=2)])
        with patch("performance._sample") as sample:
            self.assertEqual(list(self.prepare(row)), ["Actuacion_ciro-1"])
        sample.assert_called_once_with(self.source, self.voice, self.folder / "Actuacion_ciro-1.mp4", 40, 766)

    def test_invalid_input_never_publishes_partial_or_external_files(self):
        self.voice.touch()
        self.source.touch()
        with self.assertRaises(RuntimeError):
            self.prepare(self.hook)
        self.assertFalse(list(self.folder.iterdir()))
        with self.assertRaises(ValueError):
            self.prepare(dict(self.hook, id="../../outside"))
        self.folder = self.ep / "assets"
        with self.assertRaises(ValueError):
            self.prepare(self.hook)
        self.assertFalse(self.folder.exists())


class Direction(IsolatedAsyncioTestCase):
    def setUp(self):
        self.hook = dict(id="ciro-1", role="hook", mode="full", status="ready", startMs=0, endMs=1000)
        self.close = dict(self.hook, id="ciro-3", role="closing", startMs=4000, endMs=5000)
        self.plan = {"appearances": [self.hook, self.close]}
        self.first, self.last = "Actuacion_ciro-1", "Actuacion_ciro-3"
        self.director = Performance(Path("/episode"), Path("/episode/work/acting"), Mock())
        self.director.proofs = {k: (Path(k), dict(frames=30, sha256=k[-1] * 64))
                                for k in (self.first, self.last)}

    def receipt(self, label, **changes):
        return {**dict(video=label, sha256=label[-1] * 64, frames=8, audio=True,
                       start=0, end=1, fps=8), **changes}

    async def test_live_receipts_must_match_content_and_remaining_clip_only_gets_one_retry(self):
        self.director.reads = [self.receipt(self.first, video="work:" + "1"*16),
                               self.receipt(self.last, sha256="stale")]
        direct = AsyncMock(side_effect=[dict(videoReads=[self.receipt(self.last, audio=False)]),
                                       dict(videoReads=[self.receipt(self.last)])])
        await self.director.complete(self.plan, direct)
        await self.director.complete(self.plan, direct)
        self.assertEqual([list(call.args[1]) for call in direct.await_args_list], [[self.last], [self.last]])
        self.assertIn("Falta audio", direct.await_args_list[1].args[0])
        self.assertEqual(self.plan["performance"],
                         dict(status="viewed", viewed=["ciro-1", "ciro-3"], unread=[]))

    async def test_failed_access_or_partial_video_records_fallback_and_never_repeats_flow(self):
        self.director.reads = [self.receipt(self.first, end=.4)]
        direct = AsyncMock(side_effect=[dict(videoReads=[self.receipt(self.last)])])
        await self.director.complete(self.plan, direct)
        direct.assert_awaited_once()
        self.assertEqual(self.plan["performance"],
                         dict(status="fallback", viewed=["ciro-3"], unread=["ciro-1"]))
        self.assertIn("sin asumir posiciones", direct.await_args.args[0])

    async def test_access_failure_twice_recovers_composition_without_attaching_a_third_time(self):
        direct = AsyncMock(side_effect=[None, None, {}])
        await self.director.complete(self.plan, direct)
        self.assertEqual([len(call.args[1]) for call in direct.await_args_list], [2, 2, 0])
        self.assertEqual(self.plan["performance"]["unread"], ["ciro-1", "ciro-3"])

    async def test_missing_sample_does_not_invalidate_other_shot_or_trigger_repeat_encoding(self):
        first = self.director.proofs[self.first]
        self.director.proofs.clear()
        with patch("performance.prepare_samples", side_effect=[
                {self.first: first}, OSError(), OSError()]) as make:
            await self.director.prepare(self.plan, Path("source.mp4"))
        self.assertEqual([call.args[1]["appearances"][0]["id"] for call in make.call_args_list],
                         ["ciro-1", "ciro-3", "ciro-3"])
        self.director.reads.append(self.receipt(self.first))
        direct = AsyncMock()
        await self.director.complete(self.plan, direct)
        direct.assert_awaited_once()
        self.assertEqual(direct.await_args.args[1], {})
        self.assertEqual(self.plan["performance"]["unread"], ["ciro-3"])

    async def test_substitution_is_not_a_failed_read(self):
        self.hook.update(status="substituted")
        self.close.update(status="substituted")
        direct = AsyncMock()
        await self.director.complete(self.plan, direct)
        direct.assert_not_awaited()
        self.assertNotIn("performance", self.plan)

    async def test_missing_handoff_joins_existing_turn_without_pretending_to_see_the_missing_take(self):
        self.director.compact = True
        self.hook.update(status="substituted", handoff="Mostrar el cambio de velocidad")
        del self.director.proofs[self.first]
        direct = AsyncMock(return_value=dict(videoReads=[self.receipt(self.last)]))
        await self.director.complete(self.plan, direct)
        direct.assert_awaited_once()
        message, videos = direct.await_args.args
        self.assertIn("Mostrar el cambio de velocidad", message)
        self.assertIn("0–1000 ms", message)
        self.assertEqual(list(videos), [self.last])
        self.assertEqual(self.plan["performance"], dict(status="viewed", viewed=["ciro-3"], unread=[]))

    async def test_unavailable_performance_uses_last_editing_turn_only_once(self):
        self.director.compact = True
        self.hook.update(status="substituted", handoff="Descubrir una carta")
        self.close.update(status="substituted", handoff="Volver a guardarla")
        notice = self.director.absent_action(self.plan)
        self.assertIn("Descubrir una carta", notice)
        self.assertIn("Volver a guardarla", notice)
        direct = AsyncMock()
        await self.director.complete(self.plan, direct)
        direct.assert_not_awaited()
        self.assertNotIn("performance", self.plan)

    async def test_directed_missing_take_preserves_subject_even_if_handoff_was_empty(self):
        self.hook.update(status="substituted", path=[dict(atMs=0, x=540, y=960, scale=1)],
                         reason="FLOW_RETIME_LIMIT")
        self.close.update(status="substituted")
        direct = AsyncMock()
        await self.director.complete(self.plan, direct)
        direct.assert_awaited_once()
        prompt, videos = direct.await_args.args
        self.assertIn("ciro-1 0–1000 ms", prompt)
        self.assertIn("mismo sujeto", prompt)
        self.assertIn("sin introducir personajes", prompt)
        self.assertEqual(videos, {})
        self.assertNotIn("performance", self.plan)

    async def test_all_missing_after_last_edit_receives_the_original_intent(self):
        self.director.compact = True
        self.hook.update(status="substituted", handoff="Descubrir la sombra")
        self.close.update(status="substituted", handoff="Resolver la duda")
        direct = AsyncMock()
        await self.director.complete(self.plan, direct)
        await self.director.complete(self.plan, direct)
        direct.assert_awaited_once()
        self.assertIn("Resolver la duda", direct.await_args.args[0])
        self.assertEqual(direct.await_args.args[1], {})
        self.assertNotIn("performance", self.plan)
