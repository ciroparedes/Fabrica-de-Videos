"""Offline tests with generated media. No model, network or real project writes."""

import asyncio
import os
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, mock

import cover
import delivery
import director
import media
import review
import tiktok


def cover_plan():
    return dict(proposito="Escuchar una quena", productoLanzado="", escena="Ciro toca una quena de luz.",
                titular="Cómo suena el 0", marca=0, recursos=[])


def cover_reading(**changes):
    return dict(dict(titular="Cómo suena el 0", accion="Toca la quena", anunciaLanzamiento=False,
                     **dict.fromkeys(cover.CHECKS, True), correccion=""), **changes)


def make_note(label, sha, duration):
    reads = [dict(video=label, sha256=sha, start=0, end=duration, frames=12, fps=12 / duration, audio=True)]
    blind = dict(
        takeaway="La puerta se abrió",
        cause="Una bola cae",
        consequence="El resorte se comprime",
        ending="Se ve luz",
        confusion="Ninguna",
        videoReads=reads,
        moments=[
            dict(at=t * duration, action=action, sound="La música se apaga")
            for t, action in [(0.1, "Cae la bola"), (0.5, "Se comprime el resorte"), (0.9, "Entra luz")]
        ],
    )
    return {
        "pass": True,
        "version": 2,
        "videoNative": True,
        "audio": True,
        "reviewer": "critic-" + label,
        "blindReviewer": "viewer-" + label,
        "blind": blind,
        "candidates": {label: sha},
        "observations": "La bola mueve el resorte.",
        "findings": [],
        "repairs": [],
        "claims": [],
        "videoReads": reads,
        "checks": {
            key: dict(ok=True, evidence=detail, at=0.2)
            for key, detail in zip(
                review.CHECKS,
                (
                    "La caída abre la puerta",
                    "Paleta cálida del ejemplo",
                    "Vuelve la esfera roja",
                    "El resorte se comprime",
                    "El sonido coincide con el contacto",
                    "Voz clara sobre el golpe",
                    "Contraste suficiente del rótulo",
                    "Ficción sin datos reales",
                ),
            )
        },
    }


class Studio(TestCase):
    def test_render_waits_for_shared_slot_and_retries_local_server_only(self):
        failure = RuntimeError('Visited "http://localhost:3001/index.html" but got no response.')
        remote = RuntimeError('Visited "http://example.com:3001/index.html" but got no response.')

        async def exercise():
            async with director.exclusive(self.ep / ".runtime/production-render.lock"):
                task = asyncio.create_task(director.render_preview(self.ep, "animatic"))
                await asyncio.sleep(0.02)
                compose.assert_not_called()
            self.assertEqual(await task, "ready")
            with self.assertRaisesRegex(RuntimeError, "example.com"):
                await director.render_preview(self.ep, "episode")

        real_sleep = asyncio.sleep

        async def fast_retry(seconds):
            await real_sleep(min(0.025, seconds))

        with (
            mock.patch.object(director, "ROOT", self.ep),
            mock.patch.object(director.asyncio, "sleep", new=fast_retry),
            mock.patch.object(director, "render", side_effect=[failure, "ready", remote]) as compose,
        ):
            asyncio.run(exercise())
        self.assertEqual(compose.call_count, 3)

    def test_browser_connection_failure_retries_same_cut_without_calling_the_author(self):
        failure = RuntimeError("Timed out after 25000 ms while trying to connect to the browser!")
        with (
            mock.patch.object(director, "ROOT", self.ep),
            mock.patch.object(director.asyncio, "sleep", new=mock.AsyncMock()),
            mock.patch.object(
                director,
                "render",
                side_effect=[failure, "preview", failure, failure, RuntimeError("scene.tsx")],
            ) as compose,
        ):
            self.assertEqual(asyncio.run(director.render_preview(self.ep, "animatic")), "preview")
            with self.assertRaises(director.RendererUnavailable):
                asyncio.run(director.render_preview(self.ep, "animatic"))
            with self.assertRaisesRegex(RuntimeError, "scene.tsx"):
                asyncio.run(director.render_preview(self.ep, "animatic"))
            self.assertEqual(compose.call_args_list, [mock.call(self.ep, "animatic")] * 5)

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name).resolve()
        self.ep = ep = root / "episodes/short"
        for name in ("data", "assets", "source", "scenes", "work", "output", "creative"):
            (ep / name).mkdir(parents=True)
        self.runtime = SimpleNamespace(projects=root, project_id="demo", run_id="test")
        media.save(root / "demo/manifest.json", {"episodeId": "short"})
        wav = ep / "source/master.wav"
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=f=440:d=1:r=48000", wav)
        self.clock = {
            "source": {"durationMs": 1000, "sha256": media.digest(wav)},
            "words": [{"id": "w1", "text": "uno", "startMs": 60, "endMs": 350}],
        }
        media.save(ep / "data/voice-clock.json", self.clock)
        media.save(ep / "data/technical.json", self.clock)
        media.save(ep / "data/style.json", {"name": "Noche"})
        (ep / "scenes/clip.tsx").write_text("""import {AbsoluteFill} from 'remotion';
          export default function Clip({frame,events}){
            return <AbsoluteFill style={{background:frame<events.tap.atMs*.03?'#134':'#f80'}}/>;
          }""")
        self.spec = dict(
            version=1,
            entry="scenes/clip.tsx",
            sequences=[dict(startMs=0, endMs=1000, intent="Cambio de color al impacto")],
            events=[dict(id="tap", atMs=480)],
            tracks=[],
            copy="Color",
            cover="assets/cover.png",
        )
        media.run(
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=90x120",
            "-frames:v",
            1,
            ep / "assets/cover.png",
        )
        media.save(ep / "data/editorial.json", self.spec)
        self.locked = {
            f: media.digest(ep / f)
            for f in ("data/technical.json", "data/voice-clock.json", "source/master.wav")
        }

    def test_cover_selects_an_idea_without_ranking_or_mandatory_layout(self):
        plan = cover_plan()
        self.assertEqual(set(plan), set(cover.PLAN["required"]))
        self.assertEqual(set(cover_reading()), set(cover.READING["required"]))
        cover.check_plan(plan, "", 0, 0)
        fixed = "Quiero conservar este titular exactamente como está escrito"
        with self.assertRaisesRegex(ValueError, "literalmente"):
            cover.check_plan(plan, fixed, 0, 0)
        cover.check_plan(dict(plan, titular=fixed), fixed, 0, 0)
        self.assertFalse(cover.issues(dict(plan, titular=fixed), cover_reading(titular=fixed, textoEsencial=False), fixed))
        for key in ("escena", "proposito", "titular"):
            with self.assertRaises(ValueError):
                cover.check_plan(dict(plan, **{key: " "}), "", 0, 0)

    def test_cover_keeps_launch_identity_and_checks_the_whole_copy(self):
        plan = dict(cover_plan(), productoLanzado="Luna", titular="Lunario")
        with self.assertRaisesRegex(ValueError, "producto"):
            cover.check_plan(plan, "", 0, 0)
        plan["titular"] = "Presentamos Luna"
        cover.check_plan(plan, "", 0, 0)
        self.assertTrue(cover.issues(plan, cover_reading(titular=plan["titular"])))
        correct = cover_reading(titular=plan["titular"], anunciaLanzamiento=True)
        self.assertFalse(cover.issues(plan, correct))
        for key in cover.CHECKS:
            self.assertIn(key, cover.issues(plan, dict(correct, **{key: False})))
        self.assertTrue(cover.issues(plan, dict(correct, titular="Presentamos Luna\nOtra frase")))

    def test_cover_only_selected_references_reach_artist_including_original_mark(self):
        photo = self.ep / self.spec["cover"]
        mark = self.ep / "assets/mark.png"
        still = self.ep / "work/ensayo.png"
        for path in (mark, still):
            path.write_bytes(photo.read_bytes())
        plan = dict(cover_plan(), marca=1, recursos=[1])
        for invalid in [dict(marca=2), dict(marca=-1), dict(recursos=[0]), dict(recursos=[3])]:
            with self.assertRaisesRegex(ValueError, "catálogo"):
                cover.check_plan(dict(plan, **invalid), "", 1, 2)
        runtime = self.runtime
        runtime.run_worker = mock.AsyncMock(side_effect=[(plan, "a"), (cover_reading(), "b")])
        runtime.generate_image = mock.AsyncMock(return_value=dict(imagePath=photo))
        context = dict(estilo=dict(texture="Granito", sound="Salsa"), encargo="La quena")
        with mock.patch.object(cover, "reference_frames", return_value=[still]):
            result = asyncio.run(cover.generate(runtime, self.ep, context, "Idea", [photo], [mark]))
        first, check = runtime.run_worker.await_args_list
        self.assertEqual(first.kwargs["images"], [str(photo), str(mark), str(still)])
        self.assertEqual(first.args[0].count("# Dirección artística del estudio"), 1)
        self.assertIn("La quena", first.args[0])
        self.assertIn("Granito", first.args[0])
        self.assertIn("Granito", check.args[0])
        self.assertEqual(check.args[4], "pro")
        prompt, _, _, refs = runtime.generate_image.await_args.args
        self.assertIn(plan["escena"], prompt)
        self.assertNotIn("Salsa", prompt)
        self.assertNotIn("1080", prompt)
        self.assertEqual(refs, [photo, mark])
        self.assertEqual(check.kwargs["images"][2:], [str(photo), str(mark)])
        self.assertEqual(result["selection"]["referencias"], [dict(archivo=mark.name, sha256=media.digest(mark))])

    def test_cover_can_rethink_scene_and_shorten_text_inside_existing_retry(self):
        photo = self.ep / self.spec["cover"]
        runtime = self.runtime
        runtime.generate_image = mock.AsyncMock(return_value=dict(imagePath=photo))
        new = dict(cover_plan(), titular="Vibra", escena="La música levanta la ciudad")
        weak = cover_reading(impactoVisual=False, textoEsencial=False, correccion="El texto desplaza la escena")
        runtime.run_worker = mock.AsyncMock(side_effect=[(cover_plan(), "a"), (weak, "b"), (new, "c"),
                                                        (cover_reading(titular="Vibra"), "d")])
        result = asyncio.run(cover.generate(runtime, self.ep, dict(estilo={}), "Idea", [photo], [],
                                             instructions="Conservar el instrumento"))
        redesign = runtime.run_worker.await_args_list[2].args[0]
        self.assertIn("Conservar el instrumento", redesign)
        self.assertIn(weak["correccion"], redesign)
        self.assertEqual(runtime.generate_image.await_count, 2)
        prompt = runtime.generate_image.await_args.args[0]
        self.assertIn(new["escena"], prompt)
        self.assertNotIn(cover_plan()["titular"], prompt)
        self.assertEqual(result["selection"]["titular"], "Vibra")
        folder = self.ep / "work/portadas" / result["selection"]["carpeta"]
        self.assertEqual(media.read(folder / "plan-1.json"), cover_plan())
        self.assertEqual(media.read(folder / "plan.json"), new)

    def test_cover_tests_real_thumbnail_without_revealing_expected_text(self):
        runtime = self.runtime
        photo = self.ep / self.spec["cover"]
        runtime.generate_image = mock.AsyncMock(return_value=dict(imagePath=photo))
        runtime.run_worker = mock.AsyncMock(side_effect=[
            (cover_plan(), "a"), (cover_reading(titular="Como suena el 0", correccion="Añade otra frase"), "b"),
            (cover_reading(titular="CÓMO SUENA\nEL 0"), "c")])
        result = asyncio.run(cover.generate(runtime, self.ep, dict(estilo={}), "Idea", [photo], []))
        self.assertEqual(result["selection"]["intento"], 2)
        self.assertIn("tildes", runtime.generate_image.await_args.args[0])
        self.assertNotIn("Añade otra frase", runtime.generate_image.await_args.args[0])
        check = runtime.run_worker.await_args
        self.assertNotIn(cover_plan()["titular"], check.args[0])
        thumb, large, identity = check.kwargs["images"]
        self.assertEqual(Path(large), result["image"])
        self.assertEqual(Path(identity), photo)
        self.assertEqual(media.run("ffprobe", "-v", "error", "-show_entries", "stream=width,height",
                                   "-of", "csv=p=0", thumb).strip(), "180,240")

    def test_cover_launch_revision_sends_only_the_new_approved_text(self):
        photo = self.ep / self.spec["cover"]
        runtime = self.runtime
        first = dict(cover_plan(), productoLanzado="Luna", titular="El sonido de Luna")
        second = dict(first, titular="Presentamos Luna")
        suggestion = "Podrías decir «Ya llegó Luna»"
        runtime.run_worker = mock.AsyncMock(side_effect=[
            (first, "a"), (cover_reading(titular=first["titular"], correccion=suggestion), "b"),
            (second, "c"), (cover_reading(titular=second["titular"], anunciaLanzamiento=True), "d")])
        runtime.generate_image = mock.AsyncMock(return_value=dict(imagePath=photo))
        result = asyncio.run(cover.generate(runtime, self.ep, dict(estilo={}), "", [photo], []))
        prompt = runtime.generate_image.await_args.args[0]
        self.assertEqual(result["selection"]["titular"], second["titular"])
        self.assertIn(suggestion, runtime.run_worker.await_args_list[2].args[0])
        self.assertNotIn(suggestion, prompt)
        self.assertNotIn(first["titular"], prompt)
        self.assertEqual(prompt.count(second["titular"]), 1)

    def test_cover_audiovisual_accepts_only_exact_split_headline_and_keeps_blind_reading(self):
        runtime = self.runtime
        runtime.audiovisual = True
        photo = self.ep / self.spec["cover"]
        runtime.generate_image = mock.AsyncMock(return_value=dict(imagePath=photo))
        split = cover_reading(titular="Cómo suena\nel 0")
        runtime.run_worker = mock.AsyncMock(side_effect=[(cover_plan(), "a"), (split, "b")])
        result = asyncio.run(cover.generate(runtime, self.ep, dict(estilo={}), "Idea", [photo], []))
        runtime.generate_image.assert_awaited_once()
        folder = self.ep / "work/portadas" / result["selection"]["carpeta"]
        self.assertEqual(media.read(folder / "lectura-1.json"), split)
        runtime.run_worker = mock.AsyncMock(side_effect=[
            (cover_plan(), "a"), (dict(split, titular="Como suena"), "b"), (dict(split, legible=False), "c")])
        with self.assertRaisesRegex(ValueError, "miniatura"):
            asyncio.run(cover.generate(runtime, self.ep, dict(estilo={}), "Idea", [photo], []))

    def test_tiktok_preserves_contextual_captions_without_default_hashtags(self):
        for text in ("¿Qué distingue a cada modelo? #IA", "Cómo se vota la reforma #Congreso",
                     "El origen del cajón #Cultura", "¿Viste el giro final? #Cine"):
            with self.subTest(text=text), tempfile.TemporaryDirectory() as folder:
                tiktok.stage(Path(folder), dict(copy=text))
                self.assertEqual((Path(folder) / tiktok.TXT).read_text(), text)

    def test_tiktok_publication_installs_an_independent_directed_image(self):
        ep = self.ep
        image = ep / self.spec.pop("cover")
        media.save(ep / "data/editorial.json", self.spec)
        reviewed = tiktok.for_review(ep, self.spec, dict(image=image, copy="Color #Arte"))
        self.assertEqual(reviewed["copy"], "Color #Arte")
        self.assertEqual(reviewed["entry"], self.spec["entry"])
        self.assertEqual(reviewed["cover"], "assets/portada-tiktok.png")
        self.assertTrue((ep / reviewed["cover"]).is_file())

    def test_tiktok_recovery_keeps_movie_caption_and_identity(self):
        ep, project = self.ep, self.runtime.projects / "demo"
        media.save(ep / "data/brief.json", {})
        media.save(project / "00-guion/brief.json", {})
        for file in (ep / "data/script.txt", project / "00-guion/script-draft.md"):
            file.write_text("Música andina")
        (ep / "data/ciro").mkdir()
        photo = ep / "data/ciro/portrait.png"
        photo.write_bytes((ep / self.spec.pop("cover")).read_bytes())
        self.spec.update(copy="Música andina #Cultura", coverPrompt="Ciro en el escenario")
        media.save(ep / "data/editorial.json", self.spec)
        inputs = media.fingerprint(ep, ep / "data")
        movie = ep / f"work/reviews/creative-{inputs}-0-30/candidate.mp4"
        movie.parent.mkdir(parents=True)
        movie.write_bytes(b"candidato")
        proof = dict(inputs=inputs, cut="episode", width=1080, height=1920, frames=30, sha256=media.digest(movie))
        media.save(movie.parent / "report.json", proof)
        delivery.register(project, ep, (movie, proof), {}, "director")
        final = ep / "output/final.mp4"
        original = final.stat().st_ino
        self.runtime.run_worker = mock.AsyncMock(side_effect=[
            (cover_plan(), "a"), (cover_plan(), "b"), (cover_reading(), "c")])
        self.runtime.generate_image = mock.AsyncMock(side_effect=[RuntimeError("offline"), dict(imagePath=photo)])

        def resume():
            spec = media.read(ep / "data/editorial.json")
            return tiktok.attach(project, ep, asyncio.run(tiktok.prepare(self.runtime, ep, spec)))

        self.assertEqual(resume()["tiktok"]["pending"], [tiktok.PNG])
        self.assertEqual((ep / "output" / tiktok.TXT).read_text(), self.spec["copy"])
        caption_inode = (ep / "output" / tiktok.TXT).stat().st_ino
        self.assertEqual(resume()["tiktok"]["pending"], [])
        self.assertEqual((ep / "output" / tiktok.TXT).stat().st_ino, caption_inode)
        self.assertEqual(self.runtime.generate_image.await_args.args[3], [photo])
        self.assertEqual(final.stat().st_ino, original)
        self.assertTrue((ep / "output" / tiktok.PNG).is_file())
        (ep / "output" / tiktok.TXT).unlink()
        self.assertEqual(tiktok.restore(ep, media.read(ep / "data/editorial.json")), [ep / "output" / tiktok.TXT])
        retry = asyncio.run(tiktok.prepare(self.runtime, ep, self.spec))
        self.assertEqual(media.digest(retry["image"]), media.digest(ep / "output" / tiktok.PNG))
        self.assertEqual(self.runtime.generate_image.await_count, 2)

        before = {f: media.digest(ep / f) for f in ("output/" + tiktok.PNG, "assets/" + tiktok.PNG,
                                                   "data/editorial.json", "work/portadas/actual.json")}
        spec = media.read(ep / "data/editorial.json")
        self.runtime.run_worker = mock.AsyncMock(side_effect=[
            (cover_plan(), "a"), (cover_reading(legible=False), "b"), (cover_reading(focoClaro=False), "c")])
        self.runtime.generate_image = mock.AsyncMock(return_value=dict(imagePath=photo))
        with self.assertRaisesRegex(ValueError, "miniatura"):
            asyncio.run(tiktok.regenerate_cover(self.runtime, project, ep, spec))
        self.assertEqual(self.runtime.generate_image.await_count, 2)
        self.assertEqual(before, {f: media.digest(ep / f) for f in before})
        self.assertEqual(final.stat().st_ino, original)

    def test_events_and_word_anchors(self):
        cue = dict(id="a", file="assets/a.wav", role="sfx", startMs={"$event": "tap", "offsetMs": 3})
        (self.ep / "assets/a.wav").write_bytes(b"a")
        self.spec.update(tracks=[cue, dict(cue, id="b", startMs={"wordId": "w1", "edge": "end"})])
        duration, events, cues = media.compile_cut(self.ep, self.spec, self.clock)
        self.assertEqual(
            (duration, events["tap"]["atMs"], [t["startMs"] for t in cues]), (1000, 480, [483, 350])
        )
        self.assertEqual(cues[0]["sha256"], media.digest(self.ep / "assets/a.wav"))

    def test_contract_rejects_invalid_sources_gaps_and_duplicate_events(self):
        for fields in [
            dict(video="assets/x.mp4"),
            dict(entry="source/master.wav"),
            dict(events=self.spec["events"] * 2),
            dict(version=99),
            dict(voiceGain=2),
            dict(sequences=[dict(startMs=4, endMs=1000, intent="x")]),
        ]:
            with self.subTest(fields=fields), self.assertRaises(ValueError):
                media.compile_cut(self.ep, {**self.spec, **fields}, self.clock)
        (self.ep / "assets/test").symlink_to(self.ep / "source/master.wav")
        with self.assertRaises(ValueError):
            media.asset(self.ep, "assets/test")

    def test_voice_and_editorial_changes_invalidate(self):
        original = media.fingerprint(self.ep, self.ep / "data")
        (self.ep / "creative/generate.py").write_text("seed=25")
        self.assertNotEqual(media.fingerprint(self.ep, self.ep / "data"), original)
        (self.ep / "source/master.wav").write_bytes(b"changed")
        with self.assertRaises(ValueError):
            director.verify(self.ep, self.locked)
        with self.assertRaises(ValueError):
            media.render(self.ep)

    def test_real_remotion_mix_cache_and_atomic_delivery(self):
        media.run(
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=f=220:d=0.2:r=48000",
            self.ep / "assets/impact.wav",
        )
        self.spec["tracks"] = [
            dict(id="tick", role="sfx", file="assets/impact.wav", startMs={"$event": "tap"})
        ]
        media.save(self.ep / "data/editorial.json", self.spec)
        # Real Chrome instances share GPU and local ports with production.
        proof = asyncio.run(director.render_preview(self.ep, "episode"))
        movie, report = proof
        self.assertEqual(report["frames"], 30)
        self.assertLessEqual(report["truePeakDbtp"], -1)
        self.assertEqual(report["mix"]["voiceGain"], 1.0)
        self.assertEqual(report["mix"]["calibration"][0]["placement"]["playbackStartMs"], 480)
        with mock.patch.object(media, "run", side_effect=AssertionError("cached output expected")):
            self.assertEqual(media.render(self.ep)[0], movie)
        approval = make_note("Episode", report["sha256"], 1)
        approval["version"] = 4
        approval["blind"]["visual"] = dict(
            candidate=report["sha256"], reviewer="silent",
            videoReads=[dict(row, audio=False) for row in approval["videoReads"]],
            passages=[dict(at=m["at"], action=m["action"], consequence="La puerta se abre", unclear=False)
                      for m in approval["blind"]["moments"]],
        )

        def publish(notes):
            return director.publish(self.runtime, self.ep, proof, notes, self.locked)

        for notes in [
            [],
            [dict(approval, videoNative=False)],
            [dict(approval, videoReads=[])],
            [dict(approval, videoReads=[dict(approval["videoReads"][0], end=0.5)])],
            [dict(approval, videoReads=[dict(approval["videoReads"][0], audio=False)])],
            [dict(approval, videoReads=[dict(approval["videoReads"][0], sha256="other")])],
            [dict(approval, reviewer="")],
            [dict(approval, candidates={"Episode": "changed"})],
            [{**approval, "pass": False}],
        ]:
            with self.assertRaises(ValueError):
                publish(notes)
        self.assertFalse((self.ep / "output/final.mp4").exists())
        self.assertEqual(publish([approval])["sha256"], report["sha256"])
        self.assertEqual((self.ep / "output/descripcion.txt").read_text(), "Color")
        self.assertEqual({p.name for p in (self.ep / "output").iterdir()},
                         {"final.mp4", "portada-tiktok.png", "descripcion.txt"})
        self.assertTrue((self.ep / "work/render.json").is_file())
        prior = (self.ep / "output/final.mp4").stat().st_ino
        original = delivery.save

        def fail_manifest(path, obj):
            if path.name == "manifest.json":
                raise OSError("disk full")
            return original(path, obj)

        with mock.patch.object(delivery, "save", side_effect=fail_manifest), self.assertRaises(OSError):
            publish([approval])
        self.assertEqual((self.ep / "output/final.mp4").stat().st_ino, prior)
        (self.ep / "scenes/clip.tsx").write_text("changed")
        with self.assertRaises(ValueError):
            publish([approval])

    def test_adaptive_intervals_require_both_modalities_for_each_cut(self):
        proofs = {"Episode": (None, {"frames": 204 * 30, "sha256": "hash"})}
        overview = dict(video="Episode", sha256="hash", start=0, end=204, fps=0.2, frames=41, audio=False)
        audio = dict(overview, audio=True, frames=0)
        detail = dict(overview, start=10.6, end=11.1, fps=30, frames=15)
        review.require_coverage([detail, overview, dict(audio, start=60), dict(audio, end=60.1)], proofs)
        for reads in (
            [overview],
            [audio, detail],
            [overview, dict(audio, start=1)],
            [audio, dict(overview, end=50), dict(overview, start=51)],
            [dict(overview, video="A"), audio],
            [overview, dict(audio, sha256="wrong")],
        ):
            with self.subTest(reads=reads), self.assertRaises(ValueError):
                review.require_coverage(reads, proofs)

    def test_weak_voice_anchor_requires_its_own_audio_and_localized_decision(self):
        anchors = [dict(id="w3", startMs=7200, endMs=7250, alternative=dict(startMs=7500, endMs=7550))]
        report = dict(frames=1800, sha256="voice-cut")
        clip = dict(video="Episode", sha256="voice-cut", start=6.8, end=8.2, audio=True)
        ok = dict(id="w3", ok=True, evidence="Se oye el enlace antes de la pausa")
        note = {"pass": True, "voiceChecks": [ok], "findings": [], "videoReads": [clip]}

        def check(**overrides):
            review.check_voice({**note, **overrides}, anchors, "Episode", report)

        check()
        for change in (dict(sha256="x"), dict(audio=False), dict(start=0, end=60), dict(end=7.46)):
            with self.assertRaises(ValueError):
                check(videoReads=[{**clip, **change}])
        with self.assertRaises(ValueError):
            check(voiceChecks=[])
        bad = {"pass": False, "voiceChecks": [dict(ok, ok=False)]}
        with self.assertRaises(ValueError):
            check(**bad, findings=[dict(start=22, end=23)])
        check(**bad, findings=[dict(start=7, end=8)])

    def test_rejects_superficial_evidence_and_unverified_facts(self):
        proofs = {"Episode": (None, {"frames": 5400, "sha256": "clip", "points": [dict(atMs=8000)]})}
        summary = dict(video="Episode", sha256="clip", start=0, end=180, frames=1, audio=True)
        with self.assertRaises(ValueError):
            review.require_coverage([summary], proofs)
        shots = [dict(summary, frames=180, fps=1)]
        for t in (7.998, 8.001, 8.003):
            shots.append(dict(summary, start=t, end=t + 0.003))
        with self.assertRaises(ValueError):
            review.require_coverage(shots, proofs, detail=True)
        shots.append(dict(summary, start=7.8, end=8.2, frames=12, fps=30, receiptOnly=True))
        review.require_coverage(shots, proofs, detail=True)
        with self.assertRaises(ValueError):
            review.require_coverage(shots, proofs, detail=True, repairs=[dict(start=155, end=156)])
        note = make_note("Episode", "clip", 180)
        note["videoReads"] = shots
        self.assertTrue(review.verified_approval(note, proofs))
        duplicate = {key: note["checks"]["story"] for key in review.CHECKS}
        self.assertFalse(review.verified_approval(dict(note, checks=duplicate), proofs))
        for field, value in (
            ("observations", "OK"),
            ("checks", {}),
            ("blindReviewer", note["reviewer"]),
            ("blind", {}),
            ("claims", [dict(id="invented", surface="portada", verified=True)]),
        ):
            self.assertFalse(review.verified_approval({**note, field: value}, proofs), field)
        proofs["Episode"][1]["claimIds"] = ["fact"]
        self.assertFalse(review.verified_approval(note, proofs))
        note["claims"] = [dict(id="fact", surface="rótulo", verified=True)]
        self.assertTrue(review.verified_approval(note, proofs))

    def test_one_source_in_four_places_needs_four_attribution_checks(self):
        claim = dict(id="venta", kind="fact", scriptQuote="cien soles")
        spec = self.v2()
        spec["sequences"][0]["evidence"] = [claim["id"]]
        spec.update(coverEvidence=["venta"], publicationEvidence=["venta"])
        uses = media.factual_uses(spec, [claim])
        self.assertEqual([u["surface"] for u in uses], ["voice", "scene-1", "cover", "copy"])
        report = dict(frames=30, sha256="clip", claimIds=["venta"], claimUses=uses)
        proofs = {"Episode": (None, report)}
        note = make_note("Episode", report["sha256"], 1)
        for use in uses:
            self.assertFalse(review.verified_approval(note, proofs))
            note["claims"].append(dict(id=use["id"], surface=use["surface"], verified=True))
        self.assertTrue(review.verified_approval(note, proofs))
        note["claims"][1]["verified"] = False
        self.assertFalse(review.verified_approval(note, proofs))

    def v2(self):
        media.save(self.ep / "data/brief.json", dict(evidence=[]))
        media.save(self.ep / "data/style.json", dict(name="Tinta", musicAllowed=False))
        scene = dict(
            **self.spec["sequences"][0],
            cause="La bola cae",
            action="Abre la puerta",
            result="Se ve la salida",
            sound="Pausa deliberada",
            wordId="w1",
            focusEvent="tap",
            states={"puerta": dict(before="cerrada", after="abierta")},
            evidence=[],
        )
        return dict(self.spec, version=2, sequences=[scene], silence="Pausa deliberada tras el golpe")

    def test_causality_style_and_contact(self):
        spec = self.v2()
        scene = spec["sequences"][0]
        media.compile_cut(self.ep, spec, self.clock)
        for fail in (
            dict(events=[]),
            dict(sequences=[dict(scene, evidence=["invented"])]),
            dict(sequences=[dict(scene, states=[])]),
            dict(sequences=[dict(scene, states={"puerta": "cerrada"})]),
            dict(sequences=[dict(scene, states={"puerta ": dict(before="a", after="b")})]),
            dict(coverEvidence=["unknown"]),
            dict(publicationEvidence=["unknown"]),
            dict(events=[dict(id="tap", atMs=480, kind="impact")]),
            dict(tracks=[dict(role="music", id="s", file="assets/a.wav", startMs=0)]),
        ):
            with self.assertRaises(ValueError):
                media.compile_cut(self.ep, {**spec, **fail}, self.clock)
        split = [dict(scene, endMs=500), dict(scene, startMs=500, wordId="w2", focusEvent="open")]
        clock = dict(
            self.clock, words=self.clock["words"] + [dict(id="w2", text="dos", startMs=520, endMs=830)]
        )
        events = [*spec["events"], dict(id="open", atMs=800)]
        with self.assertRaisesRegex(ValueError, "Estado discontinuo"):
            media.compile_cut(self.ep, dict(spec, sequences=split, events=events), clock)
        split[-1]["states"] = {"PUERTA": dict(before="cerrada", after="abierta")}
        with self.assertRaisesRegex(ValueError, "Estado discontinuo"):
            media.compile_cut(self.ep, dict(spec, sequences=split, events=events), clock)
        split[-1]["states"]["PUERTA"]["before"] = "abierta"
        # before/after checks are per instance
        media.compile_cut(self.ep, dict(spec, sequences=split, events=events), clock)

    def test_derived_clock_preserves_ids_and_binds_original(self):
        raw = self.ep / "data/voice-clock.json"
        clockdata = dict(
            words=[dict(self.clock["words"][0], startMs=75)],
            segments=[],
            verified=True,
            clockSha256=media.digest(raw),
            sourceSha256=self.clock["source"]["sha256"],
        )
        media.save(self.ep / "data/alignment.json", clockdata)
        self.assertEqual(media.effective_clock(self.ep)["words"][0]["startMs"], 75)
        self.assertEqual(media.read(raw)["words"][0]["startMs"], 60)
        clockdata["words"][0]["id"] = "intruso"
        media.save(self.ep / "data/alignment.json", clockdata)
        with self.assertRaises(ValueError):
            media.effective_clock(self.ep)

    def test_unchanged_repair_budget_survives_restart_and_new_inputs_allow_recovery(self):
        base = self.ep / "work/animatic"
        media.save(base / "editorial.json", self.v2())
        pending = dict(cut="animatic", inputs=media.fingerprint(self.ep, base))
        for attempt in (0, 1, 2):
            pending.update(stage="inspect", attempt=attempt)
            self.assertEqual(director.resume_attempt(pending, self.ep, base), attempt)
        pending.update(attempt=3)
        with self.assertRaisesRegex(RuntimeError, "dos correcciones"):
            director.resume_attempt(pending, self.ep, base)
        pending["rejectedInputs"] = [pending.pop("inputs")]
        with self.assertRaisesRegex(RuntimeError, "dos correcciones"):
            director.resume_attempt(pending, self.ep, base)
        (self.ep / "assets/reparacion.wav").write_bytes(b"corregido")
        self.assertEqual(director.resume_attempt(pending, self.ep, base), 0)

    def test_rejected_movie_does_not_repeat_for_notes_but_publication_changes_count(self):
        spec = self.v2()
        report = dict(cut="episode", sha256="movie", inputs="old")
        key = director.screening_key(self.ep, spec, report)
        self.assertEqual(key, director.screening_key(self.ep, spec, dict(report, inputs="new")))
        self.assertNotEqual(key, director.screening_key(self.ep, spec, dict(report, sha256="fixed")))
        self.assertNotEqual(key, director.screening_key(self.ep, dict(spec, copy="Nuevo"), report))
        (self.ep / spec["cover"]).write_bytes(b"portada nueva")
        self.assertNotEqual(key, director.screening_key(self.ep, spec, report))

    def test_full_director_session_and_independent_native_reviews_on_resume(self):
        self._restore_cuts(narrative=False)

    def test_presenter_and_scene_share_one_restored_context_and_recording(self):
        runtime, ep = self.runtime, self.ep
        runtime.direction_profile = director.direction.VERSION
        runtime.framing_version = director.direction.DEFAULT_FRAMING
        runtime.note = mock.Mock()
        runtime.episode_dir, runtime.reuse_media, runtime.phase = ep, True, mock.Mock()
        folder = runtime.projects / runtime.project_id / "00-guion"
        brief = dict(presenter=True, evidence=[], singlePromise="Entender el alcance de cada propuesta.")
        media.save(folder / "brief.json", brief)
        material = folder / "user-input.md"
        material.write_text("Transcripción del pleno municipal.")
        (folder / "script-draft.md").write_text("uno")
        media.save(ep / "data/brief.json", brief)
        self.locked["data/brief.json"] = media.digest(ep / "data/brief.json")
        manifest = dict(id="dada", name="Tinta sobre papel", version=1, sha256="a" * 64)
        media.save(ep / "data/style-pack/manifest.json", manifest)
        ref, story = ep / "assets/cover.png", ep / "work/referencia.mp4"
        sketch = ep / "work/reviews/animatic-resume/candidate.mp4"
        sketch.parent.mkdir(parents=True)
        sketch.write_bytes(b"sketch")
        media.save(ep / "work/preview.json", dict(candidate=str(sketch.relative_to(ep)), sha256=media.digest(sketch)))
        runtime.run_worker = mock.AsyncMock(side_effect=[({"appearances": []}, "author"), InterruptedError()])
        with (
            mock.patch.object(director, "prepare_inputs", return_value=(self.locked, brief, "uno")),
            mock.patch.object(director, "prepare_style", return_value=("Tinta sobre papel", [ref], {})),
            mock.patch.object(director, "prepare_narrative", return_value=("Relato", {"ReferenciaNarrativa": story})),
            mock.patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(runtime.projects / "library")),
            mock.patch.object(director.presenter, "complete", return_value=True),
            self.assertRaises(InterruptedError),
        ):
            asyncio.run(director.produce(runtime, dict(delivery="creative", topic="Compara las propuestas",
                                                      inputFile="acta.txt", name="Lote 7",
                                                      style="dada", presenterVersion=1), mock.AsyncMock()))
        acting, scene = runtime.run_worker.await_args_list
        runtime.note.assert_any_call("art_direction", version=director.direction.VERSION,
                                     profile=runtime.direction_profile, framingVersion=runtime.framing_version,
                                     kernelSha256=director.direction.fingerprint(director.direction.kernel(runtime.direction_profile))["sha256"],
                                     style=manifest)
        self.assertIsNone(acting.args[5])
        self.assertEqual(scene.args[5], "author")
        self.assertLess(acting.args[0].index("Compara las propuestas"), acting.args[0].index(brief["singlePromise"]))
        self.assertLess(acting.args[0].index(brief["singlePromise"]), acting.args[0].index(str(material)))
        for turn in (acting, scene):
            self.assertNotIn("narrativa", director.direction.fingerprint(turn.args[0])["modules"])
        for field in ("Compara las propuestas", brief["singlePromise"], str(material)):
            self.assertEqual(acting.args[0].count(field), 1)
            self.assertNotIn(field, scene.args[0])
        self.assertIn("Tinta sobre papel", acting.args[0])
        self.assertNotIn("Tinta sobre papel", scene.args[0])
        self.assertIn("NarrativaOpcional", scene.args[0])
        self.assertNotIn("ReferenciaNarrativa", scene.args[0])
        for field in ("data/script.txt", "data/brief.json"):
            self.assertEqual(acting.args[0].count(field), 1)
            self.assertEqual(scene.args[0].count(field), 1)
        self.assertNotIn("Lote 7", acting.args[0])
        self.assertNotIn(material.read_text(), acting.args[0])
        self.assertNotIn("Continúa la historia", scene.args[0])
        self.assertIn("presenterOverlay", scene.args[0])
        self.assertIn("Actuacion_*.mp4", scene.args[0])
        self.assertFalse(list((ep / "work").glob("acting-*")))
        self.assertEqual(acting.kwargs["images"], [ep / "source/master.wav", ref])
        self.assertEqual(acting.kwargs["videos"], {"ReferenciaNarrativa": story})
        self.assertEqual(scene.kwargs["images"], [])
        self.assertEqual(scene.kwargs["videos"], {"NarrativaOpcional": story, "Ensayo": sketch})
        for module in ("encuadre", "observacion", "acabado"):
            self.assertNotIn(module, director.direction.fingerprint(acting.args[0])["modules"])
            self.assertEqual(director.direction.fingerprint(scene.args[0])["modules"].count(module), 1)

    def test_optional_animatic_returns_to_same_author_without_approval(self):
        self._restore_cuts(narrative=True)

    def test_broken_experiment_does_not_block_direct_production(self):
        self.runtime.note = mock.Mock()
        self._restore_cuts(narrative=False, broken=True)
        failure, = [call.kwargs for call in self.runtime.note.call_args_list if call.args[0] == "rehearsal_failed"]
        self.assertEqual(failure["error"], "ValueError")

    def test_creative_delivery_revision_and_promotion_reuse_the_exact_cut(self):
        self.runtime.framing_version = director.direction.DEFAULT_FRAMING
        self._restore_cuts(narrative=False, human=True)

    def test_integrated_preview_creative_contribution_and_same_session(self):
        self.runtime.note = mock.Mock()
        self._restore_cuts(narrative=False, human=True, integrated=True)
        trials = [call.kwargs for call in self.runtime.note.call_args_list if call.args[0] == "rehearsal"]
        self.assertEqual([r["duplicate"] for r in trials], [False, True])
        self.assertEqual(trials[0]["sha256"], trials[1]["sha256"])

    def test_duplicate_excerpt_keeps_the_author_in_control_of_the_unfinished_cut(self):
        self._run_preview_cycle(repeat=True)

    def test_author_can_restage_after_preview_and_close_without_new_resources(self):
        self._run_preview_cycle(repeat=False)

    def _run_preview_cycle(self, *, repeat):
        ep = self.ep
        self.runtime.framing_version = director.direction.DEFAULT_FRAMING
        self.runtime.narrative = True
        project = self.runtime.projects / "demo"
        self.runtime.episode_dir = ep
        self.runtime.phase = self.runtime.note = mock.Mock()
        self.runtime.reuse_media = False
        spec = self.v2()
        del spec["entry"]
        spec.update(video="assets/base.mp4")
        media.save(ep / "data/editorial.json", spec)
        media.save(ep / "data/voice-clock.json", dict(self.clock, alignment=dict(verified=True)))
        self.locked["data/voice-clock.json"] = media.digest(ep / "data/voice-clock.json")
        (ep / "data/script.txt").write_text("uno")
        visual = "Se distingue el color inicial antes del cambio."
        media.save(project / "00-guion/brief.json", dict(evidence=[], singlePromise="Un cambio", openingVisual=visual))
        (project / "00-guion/script-draft.md").write_text("uno")
        media.save(project / "work/workflow-request.json", dict(delivery="creative"))
        selections = [dict(startMs=100, endMs=900), {}, {}, dict(startMs=200, endMs=800), {}]
        if repeat:
            selections[0] = dict(startMs=0, endMs=800)
            selections[1] = selections[0]
        packets = []

        async def worker(prompt, schema, role, name, model, session, *, videos, **kwargs):
            turn = len(packets)
            self.assertEqual(session, "autor" if turn else None)
            self.assertTrue(kwargs["creative_authoring"])
            modules = director.direction.fingerprint(prompt)["modules"]
            self.assertEqual(modules.count("encuadre"), int(turn == 0))
            self.assertEqual(modules.count("observacion"), int(bool(videos)))
            self.assertEqual(modules.count("acabado"), int(bool(videos)))
            opening_seen = "EnsayoIntegrado" in videos or (repeat and turn == 1)
            self.assertEqual(modules.count("apertura"), int(turn == 0 or opening_seen))
            self.assertEqual(prompt.count(visual), int(turn == 0 or opening_seen))
            self.assertEqual("Mira y escucha el inicio" in prompt, opening_seen)
            if repeat and turn == 2:
                self.assertFalse(videos)
                self.assertIn("El ensayo parcial no ha cambiado", prompt)
                self.assertNotIn("Último turno", prompt)
            else:
                self.assertEqual(list(videos), [[], ["Ensayo"], ["EnsayoIntegrado"],
                                                ["EnsayoIntegrado"], ["Ensayo"]][turn])
            packets.append(None)
            if videos:
                clip = next(iter(videos.values()))
                self.assertEqual(clip, director.last_preview(ep))
                packets[-1] = media.read(clip.parent / "report.json")
            if turn in (0, 2):
                color = "blue" if turn else "red"
                media.run("ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
                          f"color={color}:s=1080x1920:d=1:r=30", "-preset", "ultrafast", ep / spec["video"])
            if turn == 4:
                self.assertIn("Último turno", prompt)
                # No paid or unconsumable work can start on the closing turn.
                media.save(ep / "work/image-requests.json", [dict(file="assets/new.png", prompt="test")])
                media.save(ep / "work/flow-requests.json", [dict(id="new", prompt="test")])
            media.save(ep / "work/experiment/request.json", dict(cut="episode", **selections[turn]))
            # Only the first excerpt has full playback receipts.
            reads = make_note("Ensayo", packets[1]["sha256"], .8)["videoReads"] if turn == 1 else []
            return dict(summary="Montaje", complexPhysics=False, videoReads=reads), "autor"

        self.runtime.run_worker = worker
        with (
            mock.patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(self.runtime.projects / "library")),
            mock.patch.object(director, "install_clock", side_effect=lambda *args: dict(self.locked)),
            mock.patch.object(director, "support_shots", side_effect=AssertionError("Flow")),
            mock.patch.object(director, "requested_images", side_effect=AssertionError("image")),
            mock.patch.object(media, "mux", wraps=media.mux) as mux,
        ):
            delivery = asyncio.run(director.produce(self.runtime, dict(delivery="creative", style="free"),
                                                    mock.AsyncMock()))
        self.assertEqual(len(packets), 5)
        self.assertEqual(delivery["sha256"], packets[3]["sha256"])
        if repeat:
            self.assertEqual(mux.call_count, 3)
            trials = [c.kwargs for c in self.runtime.note.call_args_list if c.args[0] == "rehearsal"]
            self.assertTrue(trials[1]["duplicate"] and trials[1]["cacheHit"])
            return
        self.assertEqual(mux.call_count, 4)
        self.assertNotEqual(packets[2]["sha256"], packets[3]["sha256"])
        self.assertEqual([(p["firstFrame"], p["frames"], p["width"], p["height"]) for p in packets[1:]],
                         [(3, 24, 540, 960), (0, 30, 1080, 1920), (0, 30, 1080, 1920), (6, 18, 540, 960)])
        self.assertTrue(all(p["voiceSha256"] == self.locked["source/master.wav"] for p in packets[1:]))
        self.assertFalse(list((ep / "work").rglob("*request*.json")))
        calls = self.runtime.note.call_args_list
        trials = [call.kwargs for call in calls if call.args[0] == "rehearsal"]
        self.assertEqual([(row["startMs"], row["endMs"]) for row in trials],
                         [(100, 900), (0, 1000), (0, 1000), (200, 800)])
        self.assertEqual([row["sha256"] for row in trials], [p["sha256"] for p in packets[1:]])
        self.assertTrue(all(not row["mediaReused"] and row["elapsedMs"] >= row["renderMs"] for row in trials))
        views = [call.kwargs for call in calls if call.args[0] == "rehearsal_view"]
        self.assertEqual([r["complete"] for r in views], [True, False])
        self.assertEqual(views[-1]["sha256"], packets[4]["sha256"])
        self.assertIn("Falta imagen", views[-1]["detail"])
        final, = [call.kwargs for call in calls if call.args[0] == "render"]
        self.assertTrue(final["cacheHit"] and final["mediaReused"])
        compared, = [call.kwargs for call in calls if call.args[0] == "rehearsal_delivery"]
        self.assertEqual(compared["sha256"], delivery["sha256"])
        self.assertEqual([r["sameInputs"] for r in compared["comparisons"]], [False, False, True, True])
        self.assertEqual([r["identical"] for r in compared["comparisons"]], [None, False, True, None])

    def test_episode_range_is_creative_only_and_never_promoted_to_full(self):
        for selection in (dict(cut="episode", startMs=0), dict(cut="episode", endMs=1),
                          dict(cut="episode", startMs=False, endMs=1), dict(cut="excerpt")):
            with self.assertRaises(ValueError):
                director.rehearsal_request(selection, True)
        with self.assertRaises(ValueError):
            director.rehearsal_request(dict(cut="episode", startMs=0, endMs=1), False)
        with self.assertRaises(ValueError):
            media.render(self.ep, "excerpt", interval=(0, 1000))
        with self.assertRaises(ValueError):
            media.render(self.ep, "excerpt", creative=True, interval=(0, 1000), reuse_proof=())

    def _restore_cuts(self, narrative, broken=False, human=False, integrated=False):
        ep = self.ep
        library = self.runtime.projects / "library"
        shared = library / "techniques/resorte"
        self.runtime.episode_dir = ep
        self.runtime.phase = lambda _: None
        self.runtime.reuse_media = True
        spec = self.v2()
        (ep / "data/direction.md").write_text("Intención oculta del autor")
        (ep / "data/script.txt").write_text("uno\n")
        folder = self.runtime.projects / "demo/00-guion"
        folder.mkdir()
        brief = dict(evidence=[], singlePromise="Reconocer un cambio de luz")
        if narrative:
            self.runtime.director_session = "director"
            media.save(ep / "work/experiment/request.json", {"cut": "animatic"})
            media.save(ep / "work/animatic/editorial.json", spec)
        if broken:
            media.save(ep / "work/experiment/request.json", {"startMs": 125})
        media.save(folder / "brief.json", brief)
        (folder / "script-draft.md").write_text("uno")
        media.save(ep / "data/voice-clock.json", dict(self.clock, alignment=dict(verified=True)))
        self.locked["data/voice-clock.json"] = media.digest(ep / "data/voice-clock.json")
        media.save(ep / "data/editorial.json", spec)

        def render(_, cut="episode", interval=None, *, creative=False, reuse_proof=None,
                   cache_stats=None, promotion_sources=None):
            base = ep / "data" if cut == "episode" else ep / "work" / cut
            key = media.fingerprint(ep, base)
            prefix = "creative" if creative else cut
            movie = ep / f"work/reviews/{prefix}-{key}-0-30/candidate.mp4"
            movie.parent.mkdir(parents=True, exist_ok=True)
            if human and not creative:
                self.assertIsNotNone(reuse_proof)
                movie.write_bytes(reuse_proof[0].read_bytes())
            else:
                movie.write_bytes((key if creative else cut).encode())
            report = dict(
                sha256=media.digest(movie),
                frames=30,
                cut=cut,
                width=540 if cut == "animatic" else 1080,
                height=960 if cut == "animatic" else 1920,
                lufs=-15,
                truePeakDbtp=-3,
                outsideTarget=False,
                inputs=key,
                mix={"intelligibility": {"maskedWords": [], "wordCount": 1, "expectedWords": 1}},
            )
            report["reviewPolicy"] = 4
            media.save(movie.parent / "report.json", report)
            return movie, report

        order = []

        async def worker(prompt, schema, role, name, model, session, *, videos, **kwargs):
            if schema == director.DONE:
                if session is None:
                    self.assertIn("argumento secreto", prompt)
                    self.assertIn(brief["singlePromise"], prompt)
                    self.assertIn("data/brief.json", prompt)
                    self.assertIn("data/script.txt", prompt)
                else:
                    self.assertNotIn("argumento secreto", prompt)
                    self.assertNotIn(brief["singlePromise"], prompt)
                    self.assertNotIn("Lee data/brief.json", prompt)
                if human:
                    if integrated and not order:
                        self.assertIn(ep / "source/master.wav", kwargs["images"])
                        media.save(ep / "work/experiment/request.json", {"cut": "episode"})
                        src = ep / "creative/reusable/resorte"
                        media.save(src / "technique.json", dict(name="Resorte", summary="Fuerza", files=["ley.py"]))
                        (src / "README.md").write_text("Usar fuerza(k, x) con unidades SI.")
                        (src / "ley.py").write_text("raise AssertionError('No ejecutar')")
                        order.append("integrated")
                        return {"summary": "Escuchar", "complexPhysics": False}, "director"
                    if integrated and order == ["integrated"]:
                        self.assertEqual(session, "director")
                        self.assertNotIn(ep / "source/master.wav", kwargs["images"])
                        self.assertEqual(videos["EnsayoIntegrado"].name, "candidate.mp4")
                        self.assertIn("Mira y escucha", prompt)
                        self.assertNotIn("observacion", director.direction.fingerprint(prompt)["modules"])
                        # A repeated request must never start a loop.
                        media.save(ep / "work/experiment/request.json", {"cut": "episode"})
                    if "Corrige solo lo pedido" in prompt:
                        self.assertIn("Abre la puerta", prompt)
                        self.assertIsNone(session)
                        self.assertEqual(videos["ReferenciaNarrativa"], ep / "work/referencia.mp4")
                        self.assertIn("get_metadata y video_view en ReferenciaNarrativa", prompt)
                        self.assertIn("encuadre", director.direction.fingerprint(prompt)["modules"])
                        (ep / "scenes/clip.tsx").write_text("otra imagen")
                    elif "El corte creativo ya existe" in prompt:
                        modules = director.direction.fingerprint(prompt)["modules"]
                        self.assertNotIn("encuadre", modules)
                        self.assertNotIn("observacion", modules)
                        self.assertNotIn("acabado", modules)
                        media.save(ep / "data/editorial.json", spec)
                    order.append("author")
                    return {"summary": "Listo", "complexPhysics": False}, "director"
                if not order:
                    self.assertIn("techniques list", prompt)
                    self.assertIn("use --episode short", prompt)
                if narrative and not order and not shared.exists():
                    self.assertEqual(session, "director")
                    self.assertIn("Conservas el contexto de autoría", prompt)
                if broken and order == ["author"]:
                    self.assertEqual(session, "director")
                    self.assertIn("Falló el ensayo opcional", prompt)
                    self.assertNotIn("Ensayo", videos)
                    self.assertFalse((ep / "work/experiment/request.json").exists())
                src = ep / "creative/reusable/resorte"
                if not src.exists():
                    media.save(src / "technique.json", dict(name="Resorte", summary="Calcula la fuerza", files=["ley.py"]))
                    (src / "README.md").write_text("Usar fuerza(k, x) con unidades SI.")
                    (src / "ley.py").write_text("def fuerza(k, x): return -k*x")
                order.append("preview" if "Ensayo" in videos else "author")
                return {"summary": "Listo", "complexPhysics": False}, "director"
            label, movie = next(iter(videos.items()))
            note = make_note(label, media.digest(movie), 1)
            if schema == review.INSPECTION:
                if session is None:
                    self.assertIn("Retomas la inspección", prompt)
                    session = "director"
                order.append("inspect " + label)
                return dict(
                    needsCorrection=False,
                    observations="Veo la esfera roja.",
                    findings=[],
                    videoReads=note["videoReads"],
                ), session
            self.assertIsNone(session)
            self.assertNotIn("techniques list", prompt)
            self.assertNotIn("use --episode", prompt)
            self.assertIn("audit_dir", kwargs)
            if schema == review.VISUAL:
                self.assertEqual(kwargs["video_mode"], "visual")
                self.assertNotIn("argumento secreto", prompt)
                self.assertNotIn(brief["singlePromise"], prompt)
                self.assertNotIn("Se puede salir", prompt)
                order.append("visual " + label)
                return dict(
                    videoReads=[dict(r, audio=False) for r in note["videoReads"]],
                    passages=[dict(at=m["at"], action=m["action"], consequence="La puerta se abre", unclear=False)
                              for m in note["blind"]["moments"]],
                ), "silent-" + label
            if schema == review.BLIND:
                self.assertNotIn("argumento secreto", prompt)
                self.assertNotIn(brief["singlePromise"], prompt)
                self.assertEqual(kwargs["images"], [])
                order.append("blind " + label)
                return note["blind"], note["blindReviewer"]
            self.assertIn("argumento secreto", prompt)
            self.assertIn(brief["singlePromise"], prompt)
            if human:
                self.assertIn("Abre la puerta", prompt)
            self.assertNotIn("Intención oculta del autor", prompt)
            order.append("review " + label)
            return {k: note[k] for k in [*schema["properties"], "videoReads"]}, note["reviewer"]

        async def status(*args):
            return {
                "data": {"stageAudits": {"research": {"current": True, "passed": True, "status": "pass"}}}
            }

        self.runtime.run_worker = worker

        def produce(**request):
            with (
                mock.patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(library)),
                mock.patch.object(director, "install_clock", side_effect=lambda *a: dict(self.locked)),
                mock.patch.object(director, "render", render),
            ):
                return asyncio.run(
                    director.produce(self.runtime, {"style": "free", "topic": "argumento secreto", **request}, status)
                )

        if human:
            project = folder.parent
            creative = dict(delivery="creative")
            media.save(project / "work/workflow-request.json", creative)
            media.save(ep / "data/editorial.json", {k: v for k, v in spec.items() if k not in ("copy", "cover")})
            first = produce(**creative)
            self.assertEqual(produce(**creative), first)
            if integrated:
                self.assertEqual(order, ["integrated", "author"])
                self.assertFalse((ep / "work/experiment/request.json").exists())
                self.assertEqual(media.digest(director.last_preview(ep)), first["sha256"])
                proposal = media.read(shared / "1/technique.json")
                self.assertEqual(proposal["origin"], "creative")
                self.assertEqual(proposal["sourceHash"], first["sha256"])
                self.assertIsNone(next(director.techniques.inventory(library / "techniques"))["bundled"])
                return
            self.assertEqual(order, ["author"])
            final = ep / "output/final.mp4"
            self.assertTrue(final.is_file())
            self.assertEqual(first["file"], os.path.relpath(final, media.ROOT))
            self.assertFalse(shared.exists())
            before = media.read(project / "manifest.json")
            with self.assertRaisesRegex(ValueError, "versión"):
                delivery.current_preview(project, before, "0" * 64)
            first_cut = before["preview"]
            final.unlink()
            self.assertEqual(produce(**creative), first)
            self.assertTrue(final.is_file())
            scene = ep / "scenes/clip.tsx"
            raw = scene.read_bytes()
            scene.write_text("fuera del flujo")
            with self.assertRaisesRegex(ValueError, "fuentes"):
                delivery.current_preview(project, before)
            scene.write_bytes(raw)
            creative.update(revisionId="dos", revisionFeedback="Abre la puerta", revisionOf=first["sha256"])
            media.save(project / "work/workflow-request.json", creative)
            # A technical revision restores the study, but its new session needs a video receipt.
            study = ("Estudio guardado", {"ReferenciaNarrativa": ep / "work/referencia.mp4"})
            with mock.patch.object(director, "prepare_narrative", return_value=study):
                second = produce(**creative)
            self.assertEqual(second, produce(**creative))
            self.assertNotEqual(first["sha256"], second["sha256"])
            self.assertNotIn("approval", second)
            self.assertEqual(order, ["author", "author"])
            prior, = media.read(project / "manifest.json")["previewHistory"]
            self.assertEqual(prior["sha256"], first_cut["sha256"])
            delivery.candidate(ep, prior, current=False)
            order.clear()
            published = produce(delivery="publication", fromCreative=True, revisionFeedback=creative["revisionFeedback"])
            self.assertEqual(published["sha256"], second["sha256"])
            self.assertEqual(order, ["author", "inspect Episode", "visual Episode", "blind Episode", "review Episode"])
            self.assertEqual(director.verified_delivery(ep)[1]["sha256"], second["sha256"])
            self.assertEqual(media.digest(ep / "source/master.wav"), self.locked["source/master.wav"])
            self.assertNotIn("preview", media.read(project / "manifest.json"))
            return

        with mock.patch.object(director, "review_cut", side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                produce()
        turns = ["author"] if broken else ["preview"] if narrative else []
        self.assertEqual(order, ["author", *turns, "inspect Episode"])
        self.assertFalse((ep / "data/animatic-approval.json").exists())
        self.assertFalse(shared.exists())
        order.clear()
        self.assertEqual(produce()["status"], "ready")
        self.assertEqual((shared / "1/ley.py").read_text(), "def fuerza(k, x): return -k*x")
        self.assertEqual(
            order,
            [
                "inspect Episode", "visual Episode",
                "blind Episode",
                "review Episode",
            ],
        )
        order.clear()
        self.assertEqual(produce()["status"], "ready")
        self.assertEqual(order, [])
        self.assertEqual([p.name for p in shared.iterdir()], ["1"])
        proof, _, record = director.verified_delivery(ep)
        self.assertEqual(media.read(shared / "1/technique.json")["sourceHash"], record["sha256"])
        self.assertEqual(media.digest(proof), record["sha256"])
        verification = media.run("python3", "-B", director.__file__, "--verify-delivery", ep)
        self.assertIn(record["sha256"], verification)
        blind = proof.parent / "blind.json"
        original = blind.read_bytes()
        media.save(blind, dict(reviewer="director"))
        with self.assertRaisesRegex(ValueError, "independencia"):
            director.verified_delivery(ep)
        with self.assertRaisesRegex(ValueError, "independencia"):
            director.techniques.collect(ep, library / "techniques")
        blind.write_bytes(original)
        blind.unlink()
        with self.assertRaisesRegex(ValueError, "histórica incompleta"):
            produce()
        blind.write_bytes(original)
        (ep / "data/direction.md").write_text("Cambio en el acabado del plano final")
        with self.assertRaisesRegex(ValueError, "candidato aprobado cambió"):
            produce()
        self.assertEqual(order, [])
        # Invalidating a delivered cut restores an optional preview, never its approval.
        media.save(self.runtime.projects / "demo/manifest.json", dict(episodeId=ep.name))
        self.assertEqual(produce()["status"], "ready")
        self.assertEqual(order, ["preview" if narrative else "author", "inspect Episode",
                                 "visual Episode", "blind Episode", "review Episode"])
        proof, _, _ = director.verified_delivery(ep)
        proof.write_bytes(b"edited")
        with self.assertRaisesRegex(ValueError, "candidato aprobado cambió"):
            produce()

    def test_missing_or_untrusted_sketch_never_blocks_the_episode(self):
        for record in [{"candidate": "work/reviews/animatic-deleted/candidate.mp4"},
                       {"candidate": "source/master.wav"}, {}, []]:
            media.save(self.ep / "work/preview.json", record)
            self.assertIsNone(director.last_preview(self.ep))

    def test_animatic_at_half_resolution_not_accepted_as_master(self):
        spec = self.v2()
        media.save(self.ep / "work/animatic/editorial.json", spec)
        movie, report = asyncio.run(director.render_preview(self.ep, "animatic"))
        self.assertEqual((report["width"], report["height"]), (540, 960))
        import shutil

        shutil.copyfile(movie, self.ep / "assets/raw.mp4")
        del spec["entry"]
        spec.update(video="assets/raw.mp4")
        media.save(self.ep / "data/editorial.json", spec)
        with self.assertRaisesRegex(ValueError, "9:16"):
            media.render(self.ep)

    def test_precomputed_range_trim(self):
        media.run(
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=90x120:d=1:r=30",
            self.ep / "assets/test.mp4",
        )
        del self.spec["entry"]
        self.spec.update(video="assets/test.mp4")
        media.save(self.ep / "data/editorial.json", self.spec)
        _, report = media.render(self.ep, interval=(100, 900))
        self.assertEqual(report["frames"], 24)
        with self.assertRaises(ValueError):
            media.render(self.ep, interval=(0, 1250))
