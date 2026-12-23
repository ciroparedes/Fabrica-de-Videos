"""Exercise the portable 3D renderer from a clean directory without episode assets."""

import shutil
import subprocess
import tempfile
import wave
from array import array
from pathlib import Path
from unittest import TestCase, skipUnless

from media import PYTHON, ROOT

PACK = ROOT / "library/techniques/miniaturas-3d/1"


@skipUnless(shutil.which("clang++"), "Miniaturas 3D requiere Clang++ con C++17")
class Miniaturas(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        shutil.copyfile(PACK / "miniaturas.hpp", self.folder / "miniaturas.hpp")

    def build(self, source):
        subprocess.run(
            ["clang++", "-std=c++17", "-O1", source, "-o", "render"],
            cwd=self.folder,
            check=True,
            timeout=60,
        )

    def test_render_is_repeatable_and_follows_movement(self):
        (self.folder / "motion.cpp").write_text(r"""
#include "miniaturas.hpp"
#include <cstdio>
using namespace miniaturas;

int main() {
    Renderer renderer(108,192);
    Model scene;
    Light light;
    light.grain = 0;
    int material = scene.material({{1,0,0}, .1f, .1f, 0, 1});
    for (int frame = 0; frame < 3; frame++) {
        scene.clear();
        scene.box(Ref{{(frame-1)*.4f,0,0}}, material, {.5f,.5f,.5f});
        const auto& rgb = renderer.render(scene, {}, light, frame);
        std::fwrite(rgb.data(), 1, rgb.size(), stdout);
    }
}
""")
        self.build("motion.cpp")
        size = 108 * 192 * 3
        pixels = subprocess.check_output(["./render"], cwd=self.folder, timeout=30)
        self.assertEqual(len(pixels), 3 * size)
        self.assertTrue(pixels == subprocess.check_output(["./render"], cwd=self.folder, timeout=30))
        changed = sum(abs(a - b) > 20 for a, b in zip(pixels[:size], pixels[-size:]))
        self.assertGreater(changed, size // 1000)

    def test_bevel_gear_flanks_meet_throughout_rotation(self):
        header = ROOT / "library/techniques/engranajes-conicos/1/conicos.hpp"
        shutil.copyfile(header, self.folder / header.name)
        (self.folder / "contact.cpp").write_text(r"""
#include "conicos.hpp"
#include <iostream>
int main(){
    double error=0;
    for(int n=14;n<=22;++n){
        conicos::Par par(n);
        if(par.flanco(par.punta)<=0 || par.flanco(par.raiz)>=par.periodo/2)return 1;
        for(int i=-1000;i<=1000;++i){
            double giro=i*par.periodo/300;
            for(bool lado:{false,true}){
                double b=par.toque(giro,lado).beta;
                if(b<=par.raiz || b>=par.punta)return 2;
            }
            auto a=par.punto(giro,false), b=par.punto(giro,true);
            // Cambiar de las dos bases locales al mismo sistema de referencia.
            error=std::max(error,std::hypot(a.z+b.x,a.y+b.y,-a.x-b.z));
        }
    }
    std::cout<<"Diferencia máxima entre flancos por unidad de radio = "<<error<<'\n';
    return error>1e-10;
}
""")
        self.build("contact.cpp")
        subprocess.check_output(["./render"], cwd=self.folder, timeout=30)

    def test_depth_follows_camera_and_not_face_submission_order(self):
        (self.folder / "depth.cpp").write_text(r"""
#include "miniaturas.hpp"
#include <cstdio>
using namespace miniaturas;

int main() {
    Renderer renderer(96,96);
    Camera camera;
    camera.elevation = camera.blur = 0;
    Light light;
    light.grain = 0;
    Model scene;
    int red  = scene.material({{1,0,0}, .1f, .1f, 0, 1});
    int blue = scene.material({{0,0,1}, .1f, .1f, 0, 1});
    for (int order : {1,-1}) {
        scene.clear();
        for (int side : {order,-order})
            scene.box(Ref{{0,side*.5f,0}}, side < 0 ? red : blue, {.8f,.2f,.8f});
        for (float angle : {0.f,180.f}) {
            camera.azimuth = angle;
            const auto& rgb = renderer.render(scene,camera,light,0);
            std::fwrite(rgb.data()+3*(48*96+48),1,3,stdout);
        }
    }
}
""")
        self.build("depth.cpp")
        pixels = subprocess.check_output(["./render"], cwd=self.folder, timeout=30)
        self.assertEqual(len(pixels), 12)
        for i in (0, 6):
            self.assertGreater(pixels[i], pixels[i + 2])  # red in front
            self.assertGreater(pixels[i + 5], pixels[i + 3])  # blue in front

    def test_impact_sound_follows_the_frame_and_side_of_the_contact(self):
        shutil.copyfile(PACK / "sonido.py", self.folder / "sonido.py")

        def render(frame, side):
            (self.folder / "hits.txt").write_text(f"{frame} {side} 1.3\n")
            wav = self.folder / f"{frame}.wav"
            subprocess.run([PYTHON, "sonido.py", "hits.txt", wav], cwd=self.folder, check=True, timeout=20)
            with wave.open(str(wav)) as audio:
                self.assertEqual(
                    (audio.getframerate(), audio.getnchannels(), audio.getnframes()), (48000, 2, 192000)
                )
                samples = array("h", audio.readframes(audio.getnframes()))
            start = 2 * frame * 1600
            self.assertFalse(any(samples[:start]))
            hit = samples[start : start + 1600]
            self.assertGreater(max(map(abs, hit)), 6000)
            return sum(x * x for x in hit[1::2]) - sum(x * x for x in hit[0::2])

        self.assertLess(render(27, -1), 0)
        self.assertGreater(render(51, 1), 0)

    def test_no_contact_means_silence_even_on_a_single_frame(self):
        (self.folder / "hits.txt").write_text("")
        subprocess.run(
            [PYTHON, PACK / "sonido.py", "hits.txt", "silence.wav", "--cuadros", "1"],
            cwd=self.folder, check=True, timeout=20,
        )
        with wave.open(str(self.folder / "silence.wav")) as audio:
            self.assertEqual(audio.getnframes(), 1600)
            self.assertFalse(any(audio.readframes(1600)))
