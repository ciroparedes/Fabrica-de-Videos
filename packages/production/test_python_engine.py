"""Exercise the native engine through the production compiler and its evidence caches."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import engines
import media
import python_scene


class PreviewCacheTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.ep = Path(folder.name).resolve()
        (self.ep / "work").mkdir()
        self.cache = self.ep / "work/python-excerpts"

    def render(self, label, payload=b"picture"):
        with tempfile.TemporaryDirectory(dir=self.ep) as directory:
            cache = python_scene.PreviewCache(self.ep, Path(directory))
            output, hit = cache.picture(media.checksum(label), lambda _, path: path.write_bytes(payload))
            self.assertEqual(output.read_bytes(), payload)
            cache.commit()
            return hit

    def test_invalid_entry_does_not_substitute_for_original_or_modify_another_file(self):
        self.assertFalse(self.render("first"))
        self.assertTrue(self.render("first"))
        saved, = self.cache.glob("*.mp4")
        saved.write_bytes(b"damaged")
        self.assertFalse(self.render("first"))
        saved.unlink()
        other = self.ep / "other"
        other.write_bytes(b"picture")
        saved.symlink_to(other)
        self.assertFalse(self.render("first"))
        self.assertFalse(saved.is_symlink())
        self.assertEqual(other.read_bytes(), b"picture")
        # A valid picture cannot masquerade as a different set of inputs.
        saved.rename(saved.with_name(media.checksum("second") + saved.name[64:]))
        self.assertFalse(self.render("second", b"second picture"))
        self.cache.rename(self.ep / "other-cache")
        self.cache.symlink_to(self.ep / "other-cache")
        with self.assertRaisesRegex(ValueError, "enlazada"):
            self.render("second")

    @patch.object(python_scene, "PREVIEW_ITEMS", 2)
    @patch.object(python_scene, "PREVIEW_BYTES", 16)
    def test_quota_never_evicts_review_copies_or_unrelated_files(self):
        self.assertFalse(self.render("a"))
        self.assertFalse(self.render("b"))
        keep = self.cache / "personal.mp4"
        keep.write_bytes(b"keep")
        proof = self.ep / "work/reviews/old/candidate.mp4"
        proof.parent.mkdir(parents=True)
        proof.write_bytes(b"proof")
        self.assertFalse(self.render("c"))
        self.assertEqual(len(list(self.cache.glob("*-*.mp4"))), 2)
        self.assertFalse(self.render("large", b"x"*14))
        self.assertFalse(self.render("oversize", b"y"*17))
        self.assertTrue(self.render("large", b"x"*14))
        self.assertEqual([p.stat().st_size for p in self.cache.glob("*-*.mp4")], [14])
        self.assertEqual(keep.read_bytes(), b"keep")
        self.assertEqual(proof.read_bytes(), b"proof")

    def test_cache_key_includes_all_visible_inputs_and_renderer_configuration(self):
        spec = dict(version=2, entry="scenes/film.py", tracks=[dict(file="assets/music.wav")])
        props = dict(events={"hit": {"atMs": 800}}, words=[dict(startMs=10)])
        sources = {name: "original" for name in (
            "packages/production/python_scene.py", "packages/production/engines.py",
            "packages/production/shot3d.py", "packages/postproduccion/scripts/compose_python.py",
            "data/voice-clock.json", "data/alignment.json", "scenes/film.py", "scenes/shared.py",
            "assets/music.wav", "creative/mesh.cpp",
            "assets/shot3d/ball.mp4", "assets/shot3d/ball.json", "data/style-pack/fonts/main.ttf")}
        def key(files=sources, edit=spec, context=props, shape=(1000, 0, 15, 540)):
            return python_scene.picture_key(files, edit, context, shape, excerpt=True)
        initial = key()
        for path in sources:
            self.assertNotEqual(key(files={**sources, path: "changed"}), initial, path)
        self.assertNotEqual(key(edit=dict(spec, presenterOverlay="scenes/shared.py")), initial)
        self.assertNotEqual(key(context=dict(props, words=[dict(startMs=11)])), initial)
        self.assertNotEqual(key(context=dict(props, events={"hit": {"atMs": 810}})), initial)
        self.assertNotEqual(key(shape=(1000, 15, 30, 540)), initial)
        self.assertNotEqual(key(shape=(1000, 0, 15, 1080)), initial)
        with patch.object(engines, "versions", return_value={"python": "other"}):
            self.assertNotEqual(key(), initial)


class NativeEpisode(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.ep = Path(folder.name).resolve()
        for name in ("assets", "data", "source", "scenes", "work"):
            (self.ep / name).mkdir()
        self.script = self.ep / "scenes/film.py"
        self.script.write_text("import skia\ndef draw(canvas,ctx):\n"
                               "    assert ctx.width==1080 and ctx.fps==30\n"
                               "    canvas.clear(skia.ColorRED if ctx.frame < 15 else skia.ColorBLUE)\n")
        self.path = self.ep / "data/editorial.json"
        master = self.ep / "source/master.wav"
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=f=440:d=1:r=48000", master)
        self.clock = dict(source=dict(durationMs=1000, sha256=media.digest(master)),
                          words=[dict(id="a", text="Hola", startMs=0, endMs=380),
                                 dict(id="b", text="mundo.", startMs=500, endMs=900)])
        for key, data in (("voice-clock", self.clock), ("technical", self.clock),
                          ("brief", {}), ("style", dict(name="Prueba"))):
            media.save(self.ep / f"data/{key}.json", data)

    def test_selection_and_pin(self):
        spec = engines.ensure_edit(self.ep, "auto")
        self.assertEqual(spec, {"version": 2, "entry": "scenes/film.py"})
        self.assertEqual(engines.ensure_edit(self.ep, "auto", create=False), spec)
        with self.assertRaises(ValueError):
            engines.ensure_edit(self.ep, "remotion")
        (self.ep / "scenes/test.tsx").write_text("export default ()=>null")
        media.save(self.path, dict(version=2, entry="scenes/test.tsx"))
        with self.assertRaisesRegex(ValueError, "motor cambió"):
            media.render(self.ep, creative=True)
        self.assertFalse(engines.python_picture(self.ep, dict(version=2,entry="scenes/test.tsx")))

    def test_automatic_subtitles_keep_pauses(self):
        groups = python_scene.subtitles(self.clock["words"], [{"afterWord": 1}])
        self.assertEqual([c["firstWordId"] for c in groups], ["a", "b"])
        spec = engines.ensure_edit(self.ep, "python")
        _, _, _, cues = media._compile_cut(self.ep, spec, self.clock)
        self.assertEqual(cues[0]["text"], "Hola mundo.")
        with self.assertRaises(ValueError):
            media._compile_cut(self.ep, {**spec, "captionGroups":[]}, self.clock)

    def test_lupa_keeps_short_negation_visible_with_the_verb(self):
        times = [(0, 581), (621, 841), (901, 1021), (1101, 1201), (1261, 1521), (1561, 2152)]
        for token in ["no", "NO", "nunca", "jamás", "tampoco"]:
            text = ["Marina", "dijo", "que", token, "piensa", "reclamarlo."]
            words = [dict(id=str(i), text=text[i], startMs=a, endMs=b) for i, (a, b) in enumerate(times)]
            groups = python_scene.phrase_subtitles(words, [])
            self.assertNotIn("3", [g["lastWordId"] for g in groups])
            forced = python_scene.phrase_subtitles(words, [dict(afterWord=4)])
            self.assertIn("3", [g["lastWordId"] for g in forced])
        words[4]["text"] = "x" * 30
        groups = python_scene.phrase_subtitles(words, [])
        self.assertIn(dict(firstWordId="4", lastWordId="4"), groups)
        self.assertEqual(groups[-1]["lastWordId"], "5")

    def test_lupa_phrases_keep_all_words_and_respect_pauses_and_manual_groups(self):
        media.save(self.ep / "data/style.json", dict(captionTreatment="lupa"))
        words = [dict(id=str(i), text=text, startMs=200*i, endMs=200*i+180)
                 for i, text in enumerate("¿Qué ves en el agua? Una rueda de gotas que vuelve a girar.".split())]
        spec = engines.ensure_edit(self.ep, "python")
        clock = dict(words=words, source=dict(durationMs=3000))
        _, _, _, groups = media._compile_cut(self.ep, spec, clock)
        self.assertEqual(groups[0]["text"], "¿Qué ves en el agua?")
        self.assertEqual([w for group in groups for w in group["words"]], words)
        self.assertTrue(all(g["text"].split()[-1] not in {"el", "en", "de", "a"} for g in groups))
        split = python_scene.phrase_subtitles(words, [dict(afterWord=7)])
        self.assertIn("6", [g["lastWordId"] for g in split])
        self.assertEqual(python_scene.phrase_subtitles([], []), [])
        custom = [dict(firstWordId="0", lastWordId="1"), dict(firstWordId="2", lastWordId=words[-1]["id"])]
        _, _, _, manual = media._compile_cut(self.ep, dict(spec, captionGroups=custom), clock)
        self.assertEqual(manual[0]["text"], "¿Qué ves")

    def test_contact_partial_sound_only_change_and_recovery(self):
        spec = engines.ensure_edit(self.ep, "python")
        with patch.object(media, "compose", side_effect=AssertionError("Remotion not installed")):
            contact, report = media.render(self.ep, still_frames=[2, 22])
            self.assertEqual(contact.name, "contact.png")
            self.assertEqual(report["frames"], [2, 22])
            excerpt, cut = media.render(self.ep, "excerpt", (500, 900), creative=True)
            self.assertFalse((self.ep / "work/python-excerpts").exists())
            self.assertEqual((cut["firstFrame"], cut["frames"], cut["width"]), (15, 12, 540))
            self.assertTrue(excerpt.is_file())
            original, proof = media.render(self.ep, creative=True)
            self.assertEqual((proof["frames"],proof["width"],proof["engine"]), (30,1080,"python"))
            self.assertEqual(proof["mix"]["voiceGain"], 1)
            self.assertNotIn("packages/postproduccion/scripts/compose.mjs",
                             dict(media.source_hashes(self.ep, self.ep/"data")))
            stats = {}
            same, _ = media.render(self.ep, creative=True, cache_stats=stats)
            self.assertTrue(stats["cacheHit"])
            self.assertEqual(original, same)
            sound = self.ep / "assets/tap.wav"
            media.run("ffmpeg", "-v","error","-f","lavfi","-i","sine=f=880:d=0.1:r=48000",sound)
            spec["tracks"] = [dict(file="assets/tap.wav",role="sfx",id="tap",startMs=100,targetPeakDbFS=-16)]
            media.save(self.path, spec)
            # The new sound file is not a drawing input.
            with patch.object(python_scene, "compose", side_effect=AssertionError("picture lost")):
                _, revised = media.render(self.ep,creative=True)
            self.assertTrue(revised["timings"]["pictureReused"])
            self.assertNotEqual(revised["mediaKey"], proof["mediaKey"])
            self.script.write_text(self.script.read_text().replace("ColorBLUE","ColorGREEN"))
            _, revised = media.render(self.ep,creative=True)
            self.assertFalse(revised["timings"]["pictureReused"])

    @patch.dict(os.environ, FABRICA_PREVIEW_CACHE="1")
    def test_excerpts_reuse_only_unaffected_pictures_when_mixer_and_local_layout_change(self):
        spec = engines.ensure_edit(self.ep, "python", preview_cache=True)
        clip = self.ep / "assets/ciro.mp4"
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=green:s=360x640:r=24:d=1",
                  "-c:v", "libx264", "-preset", "ultrafast", clip)
        media.save(self.ep / "data/brief.json", dict(presenter=True))
        media.save(self.ep / "data/presenter.json", dict(
            version=1, durationMs=1000, voiceSha256=self.clock["source"]["sha256"],
            montageSha256=media.digest(clip),
            appearances=[dict(id="x", role="hook", mode="full", side="left", status="ready",
                              startMs=0, endMs=450)]))
        sound = self.ep / "assets/tap.wav"
        media.run("ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=f=880:d=0.1:r=48000", sound)
        spec["tracks"] = [dict(file="assets/tap.wav", role="sfx", id="tap", startMs=650, targetPeakDbFS=-16)]
        media.save(self.path, spec)

        def excerpt(start):
            _, report = media.render(self.ep, "excerpt", (start, start+500), creative=True)
            self.assertEqual((report["firstFrame"], report["frames"]), (start*30//1000, 15))
            self.assertEqual(report["voiceSha256"], self.clock["source"]["sha256"])
            return report

        end, opening = excerpt(500), excerpt(0)
        self.assertEqual(len(list((self.ep / "work/python-excerpts").glob("*.mp4"))), 2)
        spec["presenterLayout"] = {"x": [dict(atMs=0, x=300, y=600, scale=.45)]}
        spec["tracks"][0]["attenuationDb"] = -18
        media.save(self.path, spec)
        # The two cuts share a mix but Ciro appears only in the opening.
        with patch.object(python_scene, "compose", side_effect=AssertionError("redrawn")):
            changed_end = excerpt(500)
        self.assertTrue(changed_end["timings"]["pictureReused"])
        self.assertFalse(changed_end["timings"].get("mixReused"))
        self.assertNotEqual(changed_end["sha256"], end["sha256"])
        changed_opening = excerpt(0)
        self.assertFalse(changed_opening["timings"]["pictureReused"])
        self.assertTrue(changed_opening["timings"]["mixReused"])
        self.assertNotEqual(changed_opening["sha256"], opening["sha256"])
        self.script.write_text(self.script.read_text() + "\n# shared code changed\n")
        for start, prior in [(0, changed_opening), (500, changed_end)]:
            current = excerpt(start)
            self.assertFalse(current["timings"]["pictureReused"])
            self.assertTrue(current["timings"]["mixReused"])
            self.assertEqual(current["sha256"], prior["sha256"])

    @patch.dict(os.environ, FABRICA_PREVIEW_CACHE="1")
    def test_failed_proof_does_not_commit_pictures_and_rollback_keeps_the_same_bytes(self):
        engines.ensure_edit(self.ep, "python", preview_cache=True)
        def excerpt():
            return media.render(self.ep, "excerpt", (0, 500), creative=True)[1]
        with patch.object(media, "check", side_effect=ValueError("broken proof")):
            with self.assertRaisesRegex(ValueError, "broken proof"):
                excerpt()
        root = self.ep / "work/python-excerpts"
        self.assertFalse(root.exists())
        with patch.dict(os.environ, FABRICA_PREVIEW_CACHE="0"):
            direct = excerpt()
        self.assertFalse(root.exists())
        self.script.write_text(self.script.read_text() + "\n# exercise the new cache\n")
        cached = excerpt()
        self.assertEqual(cached["sha256"], direct["sha256"])
        self.assertTrue(root.is_dir())

    def test_presenter_uses_clean_base_and_preserves_its_clock(self):
        engines.ensure_edit(self.ep, "auto")
        media.save(self.ep / "data/brief.json", dict(presenter=True))
        plan = dict(version=1,durationMs=1000,voiceSha256=self.clock["source"]["sha256"],
                    clockSha256=media.checksum(self.clock["words"]),
                    appearances=[dict(id="x",role="hook",mode="full",side="left",status="substituted",
                                      reason="FLOW_RETIME_LIMIT",startMs=0,endMs=550)])
        media.save(self.ep / "data/presenter.json", plan)
        self.assertFalse(media.prerender_base(self.ep)["cached"])
        self.assertTrue(media.prerender_base(self.ep)["cached"])
        _, proof = media.render(self.ep, creative=True)
        self.assertTrue(proof["timings"]["baseReused"])
        clip = self.ep / "assets/ciro.mp4"
        media.run("ffmpeg","-v","error","-f","lavfi","-i","color=green:s=360x640:r=24:d=1",
                  "-c:v","libx264","-preset","ultrafast",clip)
        plan["montageSha256"] = media.digest(clip)
        plan["appearances"][0]["status"] = "recovered"
        media.save(self.ep / "data/presenter.json", plan)
        _, recovered = media.render(self.ep, creative=True)
        self.assertTrue(recovered["timings"]["baseReused"])
        self.assertEqual(recovered["timings"]["presenterFrames"],17)
        self.assertNotEqual(recovered["sha256"],proof["sha256"])
        self.assertEqual(recovered["voiceSha256"], proof["voiceSha256"])
