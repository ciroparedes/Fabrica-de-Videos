"""End-to-end tests of the isolated renderer, including its real FFmpeg pipes."""

import json
import subprocess
import tempfile
import textwrap
from pathlib import Path
from unittest import TestCase


ROOT = Path(__file__).resolve().parents[2]
PYTHON = ROOT / ".runtime/python/bin/python"
SCRIPT = ROOT / "packages/postproduccion/scripts/compose_python.py"
W, H = 180, 320


def ffmpeg(*args, data=None):
    return subprocess.run(["ffmpeg", "-v", "error", *args], input=data, check=True, stdout=subprocess.PIPE).stdout


def rgb(path):
    return ffmpeg("-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-")


def pixel(data, x, y):
    i = (y * W + x) * 3
    return tuple(data[i:i + 3])


class PythonFrames(TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.ep = Path(folder.name).resolve()
        self.assets = self.ep / "assets"
        self.assets.mkdir()
        self.scene = self.ep / "film.py"
        self.scene.write_text("import skia\ndef draw(canvas,ctx): canvas.clear(skia.ColorRED)\n")
        self.job = dict(episode=str(self.ep), entry=str(self.scene), duration=30, first=0, last=30,
                        width=W, height=H, fps=30, layer="all", props={})

    def render(self, name, **updates):
        job = self.ep / "job.json"
        job.write_text(json.dumps({**self.job, **updates}))
        result = subprocess.run([PYTHON, "-I", "-B", SCRIPT, job, self.ep / name],
                                capture_output=True, text=True, cwd=self.ep)
        self.assertEqual(result.returncode, 0, result.stderr)
        stats = json.loads(result.stdout.splitlines()[-1])
        self.assertEqual(stats["engine"], "python")
        self.assertLessEqual(sum(stats[k] for k in ("drawMs", "overlayMs", "encodeMs")), stats["elapsedMs"])
        return stats

    def test_lupa_reveals_fixed_words_and_switches_ink_without_a_panel(self):
        self.scene.write_text(textwrap.dedent("""
            import skia
            CAPTION_EMPHASIS = {"w2"}
            def draw(canvas,ctx):
                canvas.clear(skia.ColorBLACK if ctx.frame < 18 else skia.ColorWHITE)
        """))
        words = [dict(id="w1", text="¿Una", startMs=100, endMs=400),
                 dict(id="w2", text="gota?", startMs=400, endMs=850)]
        cue = dict(text="¿Una gota?", words=words, startMs=100, endMs=850)
        self.job["props"] = dict(style={"captionTreatment":"lupa"}, words=words, captionGroups=[cue])
        self.render("lupa", stillFrames=[0, 6, 15, 22, 28])
        def colors(frame):
            data = rgb(self.ep / f"lupa/{frame}.png")
            return [tuple(data[i:i+3]) for i in range(0,len(data),3)]
        self.assertEqual(set(colors(0)), {(0,0,0)})
        self.assertEqual(set(colors(28)), {(255,255,255)})
        start, end, day = map(colors, (6, 15, 22))
        # Compare solid glyphs. Antialiased edges blend with the local background.
        fixed = {i for i,p in enumerate(start) if min(p) > 235}
        self.assertTrue(fixed)
        self.assertEqual(fixed, {i for i,p in enumerate(end) if min(p) > 235})
        self.assertTrue(all(min(day[i]) < 100 and 30 < i//W < 65 for i in fixed))
        self.assertFalse(any(r > g+80 for r,g,b in start))
        self.assertTrue(any(r > g+80 for r,g,b in end))
        self.assertEqual(set(end[90*W:]), {(0,0,0)})
        self.render("seek", first=15, stillFrames=[15])
        self.assertEqual(rgb(self.ep/"seek/15.png"), rgb(self.ep/"lupa/15.png"))

    def test_lupa_live_lens_and_rig_reproduce_an_isolated_frame(self):
        source = ROOT / "library/techniques/tinta-lupa/1/tinta.py"
        (self.ep / "tinta.py").write_text(source.read_text())
        self.scene.write_text(textwrap.dedent("""
            from math import dist, sin
            import skia
            import tinta

            def draw(canvas, ctx):
                canvas.clear(skia.ColorBLACK)
                def sujeto(t):
                    return (100 + t * 500, 1100)
                def capa(c):
                    c.drawColor(skia.ColorBLUE)
                    c.drawCircle(*sujeto(ctx.t), 30, skia.Paint(Color=skia.ColorRED))
                capa(canvas)
                tinta.foco(canvas, capa, (780, 480), 135, 2, sujeto(ctx.t))
                eje = tinta.espina((110, 770), [40]*18, lambda i: sin(ctx.t*6 - i/3)*.55)
                assert all(abs(dist(a,b) - 40)<1e-6 for a,b in zip(eje,eje[1:]))
                path = tinta.cinta(eje, [80-i*4 for i in range(19)])
                canvas.drawPath(path, skia.Paint(Color=skia.ColorYELLOW))
                tinta.trama(canvas, path)
                trazo = tinta.rastro(sujeto, ctx.t, 0, .45)
                assert tuple(trazo.getPoint(trazo.countPoints()-1)) == sujeto(ctx.t)
                canvas.drawPath(trazo, skia.Paint(Color=skia.ColorGREEN, Style=skia.Paint.kStroke_Style,
                                                 StrokeWidth=12))
                assert tinta.cota(canvas, (120, 1300), (840, 1300), ctx.t) == (120+720*ctx.t, 1300)
        """))
        self.render("ensayo", stillFrames=[6, 15, 21])
        self.render("aislado", first=15, stillFrames=[15])
        data = rgb(self.ep / "ensayo/15.png")
        self.assertEqual(data, rgb(self.ep / "aislado/15.png"))
        self.assertNotEqual(data, rgb(self.ep / "ensayo/21.png"))
        self.assertEqual(pixel(data, 130, 80), (255, 0, 0))
        self.assertEqual(pixel(data, 144, 80), (0, 0, 255))
        self.assertEqual(pixel(data, 3, 3), (0, 0, 255))

    def test_lupa_two_preserves_advance_times_a_reaction_and_tracks_a_subject(self):
        source = ROOT / "library/techniques/tinta-lupa/2/tinta.py"
        (self.ep / "tinta.py").write_text(source.read_text())
        self.scene.write_text(textwrap.dedent("""
            import skia
            from tinta import encuadre, propagacion, relevo

            tramos = [(0, .25, .5), (.5, .75, 1)]
            assert [relevo(t, tramos) for t in (-1, .125, .4, .5, .625, 1)] == [0, .25, .5, .5, .75, 1]
            assert [propagacion(t, .25, 30, 120, .25) for t in (.45, .5, .625, .75)] == [0, 0, .5, 1]
            for bad in (lambda: relevo(0, [(0, 2, .5), (1, 3, 1)]),
                        lambda: relevo(1, [(0, 1, .7), (1, 2, .5)]),
                        lambda: propagacion(0, 0, 0, 0, 1)):
                try:
                    bad()
                except ValueError:
                    pass
                else:
                    raise AssertionError("Se aceptó un movimiento imposible")

            def draw(canvas, ctx):
                canvas.clear(skia.ColorBLACK)
                u = relevo(ctx.t, tramos)
                punto = (60 + 900*u, 860)
                with encuadre(canvas, punto, escala=1 + u):
                    canvas.drawCircle(*punto, 24, skia.Paint(Color=skia.ColorRED))
                    canvas.drawCircle(300, 910, 18, skia.Paint(Color=skia.ColorBLUE))
                cambio = propagacion(ctx.t, .25, 30, 120, .25)
                canvas.drawCircle(990, 1650, 24*cambio, skia.Paint(Color=skia.ColorGREEN))
        """))
        self.render("series", stillFrames=[0, 12, 15, 23])
        self.render("one", first=23, stillFrames=[23])
        frames = [rgb(self.ep / f"series/{n}.png") for n in (0, 12, 15, 23)]
        for data in frames:
            self.assertEqual(pixel(data, 90, 160), (255, 0, 0))
        self.assertEqual(frames[1], frames[2])
        self.assertNotEqual(frames[0], frames[1])
        self.assertEqual(pixel(frames[2], 165, 275), (0, 0, 0))
        self.assertEqual(pixel(frames[3], 165, 275), (0, 255, 0))
        self.assertEqual(rgb(self.ep / "one/23.png"), frames[3])

    def test_absolute_clock_clean_plate_and_custom_captions(self):
        (self.ep / "palette.py").write_text("BLUE=127\n")
        self.scene.write_text(textwrap.dedent("""
            import skia
            from palette import BLUE
            def draw(canvas,ctx):
                assert ctx.width == 1080 and ctx.height == 1920 and ctx.pixelWidth == 180
                assert ctx.frame == ctx['frame'] and ctx.duration == 30 and ctx.t == ctx.frame/30
                assert ctx.timeMs == ctx.frame*1000/30 and ctx.events['hit']['atMs'] == 100
                canvas.clear(skia.ColorSetRGB(ctx.frame*8, 42, BLUE))
                canvas.translate(500,500)
            def foreground(canvas,ctx):
                canvas.drawRect(skia.Rect.MakeWH(80,80),skia.Paint(Color=skia.ColorGREEN))
            def captions(canvas,ctx):
                if ctx.caption:
                    assert ctx.caption['text']=='¿Así?' and ctx.appearance is None
                    canvas.drawRect(skia.Rect.MakeXYWH(540,600,90,90),skia.Paint(Color=skia.ColorBLUE))
        """))
        self.job["props"] = dict(captionGroups=[dict(startMs=100, endMs=300, text="¿Así?")],
                                 events={"hit": {"atMs": 100}})
        self.render("clean.mp4", layer="base")
        clean = rgb(self.ep / "clean.mp4")
        self.assertEqual(pixel(clean, 2, 3 * H + 2), (24, 42, 127))
        self.assertEqual(pixel(clean, 95, 3 * H + 105), (24, 42, 127))
        for name, extra in (("direct", {}), ("cached", dict(baseVideo=str(self.ep / "clean.mp4"), layer="overlay"))):
            info = self.render(name, stillFrames=[3, 9, 28], first=3, **extra)
            self.assertEqual(info["frames"], 3)
            self.assertEqual(sorted(p.name for p in (self.ep / name).iterdir()), ["28.png", "3.png", "9.png"])
            frame = rgb(self.ep / name / "3.png")
            self.assertEqual(pixel(frame, 2, 2), (0, 255, 0))
            self.assertEqual(pixel(frame, 95, 105), (0, 0, 255))
            self.assertEqual(pixel(rgb(self.ep / name / "9.png"), 95, 105), (72, 42, 127))
            self.assertEqual(pixel(rgb(self.ep / name / "28.png"), 95, 105), (224, 42, 127))
        info = self.render("partial.mp4", first=8, last=15, layer="overlay", baseVideo=str(self.ep / "clean.mp4"))
        self.assertEqual(info["frames"], 7)
        result = subprocess.check_output(["ffprobe", "-v", "error", "-show_streams", "-of", "json",
                                          self.ep / "partial.mp4"])
        stream, = json.loads(result)["streams"]
        self.assertEqual((stream["avg_frame_rate"], stream["nb_frames"], stream["pix_fmt"]), ("30/1", "7", "yuv420p"))
        self.assertAlmostEqual(pixel(rgb(self.ep / "partial.mp4"), 90, 20)[0], 64, delta=5)
        self.assertFalse((self.ep / "__pycache__").exists())

    def test_dialogue_subtitles_and_embedded_narration(self):
        props = dict(words=[dict(text="Llegó", startMs=0, endMs=200)],
                     dialogueSubtitles=[dict(text="¿Cómo estás?", startMs=300, endMs=400)])
        self.render("normal", stillFrames=[0, 6, 9, 12], props=props)
        blank = rgb(self.ep / "normal/6.png")
        self.assertEqual(blank, bytes([255, 0, 0]) * W * H)
        self.assertNotEqual(rgb(self.ep / "normal/0.png"), blank)
        self.assertEqual(rgb(self.ep / "normal/12.png"), blank)
        self.render("baked", stillFrames=[0, 9], entry=None, baseVideo=self.make_base(),
                    props=dict(props, embeddedCaptions=True))
        self.assertEqual(rgb(self.ep / "baked/0.png"), blank)
        dialogue = rgb(self.ep / "baked/9.png")
        self.assertNotEqual(dialogue, blank)
        self.assertEqual(dialogue, rgb(self.ep / "normal/9.png"))

    def make_base(self):
        self.render("clean.mp4", layer="base")
        return str(self.ep / "clean.mp4")

    def test_scene_cannot_write_or_use_network_through_python(self):
        self.scene.write_text(textwrap.dedent("""
            import resource, socket, subprocess
            from pathlib import Path
            import cv2, numpy, skia
            from PIL import Image

            def blocked(call):
                try:
                    call()
                except PermissionError:
                    return
                raise AssertionError("No se bloqueó la operación")

            blocked(lambda: Path('external.txt').write_text('modified'))
            blocked(lambda: subprocess.run(['true']))
            def draw(canvas,ctx):
                assert resource.getrlimit(resource.RLIMIT_CPU)[0] <= 75
                blocked(socket.socket)
                blocked(lambda: ctx.assets.rmdir())
                canvas.clear(skia.ColorWHITE)
        """))
        self.render("guarded.mp4", last=2)
        self.assertFalse((self.ep / "external.txt").exists())
        self.assertTrue(self.assets.is_dir())

    def test_absolute_24_to_30_clock_trim_path_circle_and_foreground(self):
        data = b"".join(bytes([0, n * 10, 100]) * 90 * 160 for n in range(24))
        ffmpeg("-f", "rawvideo", "-s", "90x160", "-r", "24", "-pix_fmt", "rgb24", "-i", "-",
               "-c:v", "libx264rgb", "-crf", "0", self.assets / "ciro.mp4", data=data)
        overlay = self.ep / "front.py"
        overlay.write_text(textwrap.dedent("""
            import skia
            def foreground(canvas,ctx):
                assert ctx.appearance["mode"] == "full"
                assert 0 <= ctx.progress <= 1 and ctx.appearance["placement"]["left"] == 0
                canvas.drawRect(skia.Rect.MakeWH(60,60),skia.Paint(Color=skia.ColorWHITE))
        """))
        props = dict(presenter=[
            dict(mode="full", startMs=101, endMs=390, takeEndMs=390),
            dict(mode="circle", startMs=400, endMs=800, path=[dict(atMs=400, x=360, y=960, scale=1),
                                                             dict(atMs=800, x=720, y=960, scale=1)]),
        ])
        stats = self.render("frames", overlay=str(overlay), props=props, stillFrames=[3, 4, 11, 18, 24])
        self.assertEqual(stats["presenterFrames"], 3)
        for n in [3, 24]:
            self.assertEqual(pixel(rgb(self.ep / f"frames/{n}.png"), 90, 160), (255, 0, 0))
        self.assertEqual(pixel(rgb(self.ep / "frames/4.png"), 90, 160), (0, 30, 100))
        self.assertEqual(pixel(rgb(self.ep / "frames/11.png"), 90, 160), (0, 80, 100))
        self.assertEqual(pixel(rgb(self.ep / "frames/11.png"), 3, 3), (255, 255, 255))
        circle = rgb(self.ep / "frames/18.png")
        self.assertEqual(pixel(circle, 90, 160), (0, 140, 100))
        self.assertEqual(pixel(circle, 76, 146), (255, 0, 0))

    def test_vp9_alpha_and_trimmed_matte_origin(self):
        # Origin is 24 fps frame 3, visible 30 fps frame 9 maps to source 7, matte 4.
        data = b"".join(bytes([0, 0, 255 if n == 4 else 0, 128]) * 90 * 160 for n in range(9))
        ffmpeg("-f", "rawvideo", "-s", "90x160", "-r", "24", "-pix_fmt", "rgba", "-i", "-",
               "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-lossless", "1", "-auto-alt-ref", "0",
               self.assets / "matte.webm", data=data)
        props = dict(presenter=[dict(mode="bust", startMs=300, endMs=500, takeStartMs=101, matte="matte.webm",
                                     path=[dict(atMs=0, x=540, y=960, scale=1)])])
        self.render("frames", layer="overlay", props=props, baseVideo=self.make_base(), stillFrames=[9, 10])
        frame = rgb(self.ep / "frames/9.png")
        r, g, b = pixel(frame, 90, 160)
        self.assertAlmostEqual(r, 127, delta=4)
        self.assertAlmostEqual(b, 128, delta=4)
        self.assertLess(g, 4)
        self.assertEqual(pixel(frame, 40, 160), (255, 0, 0))
        self.assertLess(pixel(rgb(self.ep / "frames/10.png"), 90, 160)[2], 4)

    def test_bust_reaches_bottom_on_every_visible_frame_through_pan_and_scale(self):
        from media import presenter_path
        data = bytes([0, 255, 0, 255]) * 90 * 160 * 24
        ffmpeg("-f", "rawvideo", "-s", "90x160", "-r", "24", "-pix_fmt", "rgba", "-i", "-",
               "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-lossless", "1", "-auto-alt-ref", "0",
               self.assets / "bust.webm", data=data)
        path = presenter_path([dict(atMs=0, x=815, y=1310, scale=1.05),
                               dict(atMs=967, x=269, y=1315, scale=.8)], 1000, bust_anchor="bottom")
        props = dict(presenter=[dict(mode="bust", startMs=0, endMs=1000, matte="bust.webm", path=path)])
        self.scene.write_text(textwrap.dedent("""
            import skia
            def draw(canvas,ctx):
                canvas.clear(skia.ColorRED)
            def foreground(canvas,ctx):
                p = ctx.appearance["placement"]
                assert abs(p["top"] + p["height"] - ctx.height) < .01
        """))
        self.render("supported.mp4", props=props)
        frames = rgb(self.ep / "supported.mp4")
        for i in range(30):
            x = round((815 + (269 - 815) * (i / 30 / .967)) * W / 1080)
            self.assertGreater(pixel(frames, x, H * (i + 1) - 1)[1], 200)
