"""Native Miniaturas to exact, random-access layers in both real compositors."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from unittest import TestCase, mock, skipUnless

from media import ENGINE, PYTHON, SCRIPTS, digest, read, save, scene_props
import engines
import shot3d

CHROME = Path(os.environ.get("STUDIO_CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
W, H = 180, 320
SOURCE = """#include "miniaturas.hpp"
#include "color.hpp"
using namespace miniaturas;
void draw3d(Model& m, Camera& cam, Light& light, int frame, double t) {
    if (t!=frame/30.0 || shot3d::height!=shot3d::width*16/9) throw std::invalid_argument("reloj");
    if (shot3d::param("fail")) throw std::invalid_argument("interrupcion");
    light.grain=0;
    light.background={.01f,.01f,.01f};
    const V dye=frame%3==0 ? RED : frame%3==1 ? Y : Z;
    int mat=m.material({dye,0,0,0,1,0});
    m.box(Ref{{.1f*std::cos(float(frame)),0,0}},mat,{2,1,2});
}
"""


def rgb(path):
    return subprocess.check_output(["ffmpeg", "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt",
                                    "rgb24", "-"], timeout=20)


class CompilerDetection(TestCase):
    def test_rejects_unconfigured_xcode_launcher(self):
        with mock.patch("engines.shutil.which", return_value="/usr/bin/clang++"), \
                mock.patch("engines.subprocess.check_output", side_effect=OSError()):
            self.assertFalse(engines._clang_available())


@skipUnless(all(shutil.which(k) for k in ("clang++", "ffmpeg", "ffprobe")), "Se requiere Clang++ y FFmpeg")
class ShotBridge(TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="plano 3D ")
        self.addCleanup(folder.cleanup)
        self.ep = Path(folder.name).resolve()
        for sub in ("creative", "data", "scenes"):
            (self.ep / sub).mkdir()
        self.cpp = self.ep / "creative/plano.cpp"
        self.cpp.write_text(SOURCE)
        self.header = self.ep / "creative/color.hpp"
        self.header.write_text("constexpr auto RED=miniaturas::X;\n")
        self.clock = {"source": {"durationMs": 2000}, "words": []}
        save(self.ep / "data/voice-clock.json", self.clock)
        save(self.ep / "data/style.json", {})
        self.clip = self.ep / "assets/shot3d/plano.mp4"

    def prepare(self, width=W, first=9, last=27, **params):
        return shot3d.prepare(self.ep, "creative/plano.cpp", first, last, width=width, params=params)

    def props(self):
        return scene_props(self.ep, {"version": 2, "entry": "scenes/film.py"}, self.clock, {}, None)

    def test_reuse_inputs_failure_recovery_and_output_protection(self):
        first = self.prepare()
        self.assertFalse(first["reused"])
        shot3d.validate_shots(self.ep, width=W, frames=27)
        self.assertTrue(self.prepare()["reused"])
        with self.assertRaisesRegex(ValueError, "ensayo"):
            shot3d.validate_shots(self.ep, width=1080)
        with self.assertRaisesRegex(ValueError, "excede"):
            shot3d.validate_shots(self.ep, frames=26)
        with self.assertRaisesRegex(RuntimeError, "Fotograma 9: interrupcion"):
            self.prepare(fail=1)
        self.assertEqual(digest(self.clip), first["sha256"])
        with self.assertRaisesRegex(ValueError, "desactualizado"):
            shot3d.validate_shots(self.ep)
        self.assertTrue(self.prepare()["reused"])
        shot3d.validate_shots(self.ep)
        replace = os.replace

        def interrupted(src, dest):
            if Path(src).name == "index.json" and dest == self.clip.with_suffix(".json"):
                raise OSError("índice interrumpido")
            replace(src, dest)

        with mock.patch("shot3d.os.replace", side_effect=interrupted), self.assertRaisesRegex(OSError, "índice"):
            self.prepare(first=10)
        self.assertEqual(digest(self.clip), first["sha256"])
        with self.assertRaisesRegex(ValueError, "desactualizado"):
            shot3d.validate_shots(self.ep)
        self.assertTrue(self.prepare()["reused"])
        self.header.write_text("constexpr auto RED=miniaturas::Z;\n")
        with self.assertRaisesRegex(ValueError, "generador"):
            shot3d.validate_shots(self.ep)
        changed = self.prepare()
        self.assertFalse(changed["buildReused"])
        self.assertNotEqual(changed["sha256"], first["sha256"])
        self.clip.write_bytes(b"incomplete")
        with self.assertRaisesRegex(ValueError, "generador"):
            shot3d.validate_shots(self.ep)
        rebuilt = self.prepare()
        self.assertFalse(rebuilt["reused"])
        self.assertTrue(rebuilt["buildReused"])
        self.assertEqual(rebuilt["sha256"], changed["sha256"])
        self.clock["source"]["durationMs"] += 1
        save(self.ep / "data/voice-clock.json", self.clock)
        with self.assertRaisesRegex(ValueError, "reloj"):
            shot3d.validate_shots(self.ep)
        self.assertFalse(self.prepare()["reused"])
        self.assertTrue(self.prepare(first=10)["buildReused"])
        metadata = self.clip.with_suffix(".json")
        save(metadata, dict(read(metadata), firstFrame=0))
        with self.assertRaisesRegex(ValueError, "desactualizado"):
            shot3d.validate_shots(self.ep)
        self.assertTrue(self.prepare(first=10)["reused"])
        shot3d.validate_shots(self.ep)
        save(self.ep / "work/render.json", {})
        with self.assertRaisesRegex(ValueError, "sellada"):
            self.prepare()

    def test_rehearsal_variants_and_cli(self):
        cmd = [PYTHON, "-B", shot3d.__file__, "--episode", self.ep, "--source", "creative/plano.cpp",
               "--start", "9", "--end", "11", "--param", "x=3"]
        first = json.loads(subprocess.check_output(cmd + ["--width", "540"], timeout=45))
        final = json.loads(subprocess.check_output(cmd, timeout=45))
        self.assertTrue(final["buildReused"])
        self.assertEqual(final["width"], 1080)
        shot3d.validate_shots(self.ep, width=540)
        shot3d.validate_shots(self.ep, width=1080)
        again = self.prepare(width=540, last=11, x=3.0)
        self.assertTrue(again["reused"])
        self.assertEqual(again["sha256"], first["sha256"])
        self.assertEqual(self.prepare(width=1080, last=11, x=3.0)["sha256"], final["sha256"])
        self.assertEqual(len(list((self.ep / "work/shot3d").rglob("*.mp4"))), 1)
        self.assertFalse(any(f.suffix in (".raw", ".png", ".rgb") for f in self.ep.rglob("*")))

    def test_rejects_bad_range_paths_and_missing_compiler(self):
        for first, last in [(-1, 1), (1, 1), (9, 61)]:
            with self.assertRaises(ValueError):
                self.prepare(first=first, last=last)
        with self.assertRaises(ValueError):
            shot3d.prepare(self.ep, "creative/plano.cpp", 0, 1, name="../x")
        with mock.patch("shot3d.shutil.which", return_value=None), self.assertRaisesRegex(ValueError, "clang"):
            self.prepare()
        self.cpp.rename(self.ep / "otro.cpp")
        self.cpp.symlink_to(self.ep / "otro.cpp")
        with self.assertRaises(ValueError):
            self.prepare()
        self.assertFalse(self.clip.exists())

    def test_python_clips_seek_order_and_last_frame(self):
        self.prepare()
        entry = self.ep / "scenes/film.py"
        entry.write_text("""import skia
def draw(canvas,ctx):
    canvas.clear(skia.ColorWHITE)
    img=ctx.shot3d('plano')
    if img is not None:
        canvas.drawImageRect(img, skia.Rect.MakeWH(1080,1920))
""")
        props = self.props()
        raw = rgb(self.clip)
        n = W * H * 3
        self.assertEqual(len(raw), 18 * n)
        for index, frames in enumerate(([8, 9, 10, 17, 26, 27], [17])):
            job = self.ep / "job.json"
            save(job, dict(episode=str(self.ep), entry=str(entry), duration=60, first=frames[0], last=frames[-1]+1,
                           width=W, height=H, fps=30, props=props, stillFrames=frames))
            output = self.ep / str(index)
            subprocess.run([PYTHON, "-I", "-B", SCRIPTS / "compose_python.py", job, output],
                           check=True, timeout=40, stdout=subprocess.PIPE)
            for f in frames:
                expected = raw[(f-9)*n:(f-8)*n] if 9 <= f < 27 else bytes([255])*n
                self.assertTrue(rgb(output / f"{f}.png") == expected, f"Cuadro {f}")
        # Explicitly request backwards seeks, repeated frames and a gap larger than the seek threshold.
        script = """
import runpy, sys
Video = runpy.run_path(sys.argv[1])["Video"]
v = Video(sys.argv[2], 30, 180, 320)
try:
    for f in (17, 1, 1, 16, 0):
        sys.stdout.buffer.write(v.read(f).toarray()[...,:3].tobytes())
finally:
    v.close()
"""
        data = subprocess.check_output([PYTHON, "-I", "-B", "-c", script, SCRIPTS / "compose_python.py",
                                        self.clip], timeout=30)
        self.assertTrue(data == b"".join(raw[i*n:(i+1)*n] for i in (17, 1, 1, 16, 0)))

    @skipUnless(CHROME.is_file() and (ENGINE / "node_modules/remotion").is_dir(), "Se requiere Chrome y Remotion")
    def test_remotion_reads_same_silent_rgb_clip_with_exact_boundaries(self):
        self.prepare()
        entry = self.ep / "scenes/film.tsx"
        entry.write_text("""import Shot3D from '@studio/shot3d';
export default function Film({shots3d}) {
    return <div style={{background:'white',width:'100%',height:'100%'}}>
      <Shot3D shot={shots3d.plano}/>
    </div>;
}
""")
        job = self.ep / "tsx.json"
        frames = [8, 9, 10, 17, 26, 27]
        save(job, dict(assets=str(self.ep / "assets"), entry=str(entry), duration=60, props=self.props(),
                       frames=frames, scale=W/1080))
        output = self.ep / "tsx"
        output.mkdir()
        subprocess.run(["node", SCRIPTS / "compose.mjs", job, output], cwd=ENGINE, check=True, timeout=120)
        for f in frames:
            data = rgb(output / f"{f}.png")
            self.assertEqual(len(data), W * H * 3)
            i = (W*H//2 + W//2) * 3
            color = data[i:i+3]
            if f < 9 or f >= 27:
                self.assertTrue(min(color) > 245, (f, color))
            else:
                self.assertGreater(color[f % 3], 215, (f, color))
                self.assertLess(max(color[(f+1)%3], color[(f+2)%3]), 25, (f, color))
