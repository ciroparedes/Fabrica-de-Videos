"""A technique is a portable source snapshot, independent of its film and style."""

import json
import os
import shutil
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import TestCase, mock

import techniques as t

ENGINE = "miniaturas-3d"
STYLE = "relieve"


class Techniques(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name).resolve()
        self.ep = base / "episodes/reloj"
        self.ep.mkdir(parents=True)
        env = mock.patch.dict(
            os.environ, FABRICA_LIBRARY_ROOT=str(base / "library"), FABRICA_PROJECTS_ROOT=str(base)
        )
        env.start()
        self.addCleanup(env.stop)
        self.root = t.catalog_root()
        shutil.copytree(t.ROOT / "library/techniques" / ENGINE / "1", self.root / ENGINE / "1")

    def contribution(self, key="ondas"):
        src = self.ep / "creative/reusable" / key
        t.save(src / t.SPEC, {"name": "Ondas", "summary": "Calcula la fase.", "files": ["src/fase.py"]})
        (src / t.GUIDE).write_text("Calcula una fase en radianes.")
        (src / "src").mkdir()
        (src / "src/fase.py").write_text("raise RuntimeError('No ejecutar durante el registro')")
        return src

    def seal(self, src):
        return {
            "sha256": "d" * 64,
            "sources": {str(f.relative_to(self.ep)): t.digest(f) for f in src.rglob("*") if f.is_file()},
        }

    def test_lupa_bundles_version_two_and_retains_existing_version_one_pins(self):
        key = "tinta-lupa"
        shutil.copytree(t.ROOT / "library/techniques" / key, self.root / key)
        entry, = [item for item in t.inventory(self.root) if item["id"] == key]
        self.assertEqual(entry["versions"], [1, 2])
        self.assertEqual(entry["bundled"], dict(version=2, styles=["lupa"]))
        old = t.pin(self.ep, self.root, key, 1)
        pins, _ = t.prepare(self.ep, "lupa")
        self.assertEqual(pins, {"tinta-lupa/1": old["sha256"]})
        fresh = self.ep.parent / "new"
        fresh.mkdir()
        pins, _ = t.prepare(fresh, "lupa", capabilities={"python": True})
        self.assertFalse(pins)
        new = t.pin(fresh, self.root, key, 2)
        self.assertEqual(t.verify_pins(fresh), {"tinta-lupa/2": new["sha256"]})

    def test_new_film_gets_local_engine_and_resumes_without_catalog(self):
        pins, guide = t.prepare(self.ep, STYLE)
        self.assertEqual(list(pins), [ENGINE + "/1"])
        self.assertIn(ENGINE + "/1", guide)
        shutil.rmtree(self.root)
        self.assertEqual(t.prepare(self.ep, STYLE)[0], pins)
        folder = self.ep / "creative/techniques" / ENGINE / "1"
        self.assertEqual(t.pin(self.ep, self.root, ENGINE)["version"], 1)
        (folder / "miniaturas.hpp").write_text("cambio")
        with self.assertRaisesRegex(ValueError, "alterado"):
            t.verify_pins(self.ep, pins)
        shutil.rmtree(folder)
        with self.assertRaisesRegex(ValueError, "fijada"):
            t.verify_pins(self.ep, pins)
        with self.assertRaisesRegex(ValueError, "fijada"):
            t.prepare(self.ep, STYLE)

    def test_discovery_uses_local_installations_without_executing_any_package(self):
        base = self.ep.parent.parent
        modules = base / "packages/postproduccion/node_modules"
        for name in ("three", "matter-js"):
            t.save(modules / name / "package.json", {"name": name, "main": "main.js"})
        (modules / "three/main.js").write_text("throw new Error('Do not execute')")
        (modules / "three/README.md").write_text("No insertar esta guía")
        t.save(modules / "remotion/package.json", None)
        python = base / ".runtime/python"
        (python / "bin").mkdir(parents=True)
        (python / "bin/python").touch(mode=0o755)
        installed = python / "lib/python3.12/site-packages/numpy"
        installed.mkdir(parents=True)
        (installed / "__init__.py").write_text("raise ImportError")
        def which(name):
            return "/bin/node" if name == "node" else None

        with mock.patch.object(t, "ROOT", base), mock.patch.object(shutil, "which", side_effect=which):
            initial = {}
            _, guide = t.prepare(self.ep, "free", availability=initial)
            self.assertEqual(initial["tools"], ["node", "numpy", "three"])
            self.assertIn("three/README.md", guide)
            self.assertIn("WebGL", guide)
            self.assertNotIn("No insertar", guide)
            self.assertNotIn(str(base), guide)
            self.assertNotIn("matter-js", guide)
            stable = {}
            t.prepare(self.ep, "free", availability=stable)
            self.assertEqual(initial, stable)
            (modules / "three/main.js").unlink()
            changed = {}
            t.prepare(self.ep, "free", availability=changed)
            self.assertNotEqual(initial["sha256"], changed["sha256"])
            self.assertNotIn("three", changed["tools"])

    def test_only_trusted_descriptions_reach_the_director_even_after_manual_pin(self):
        src = self.contribution()
        t.contribute(src, self.root, self.seal(src), creative=True)
        t.pin(self.ep, self.root, src.name)
        state = {}
        pins, guide = t.prepare(self.ep, STYLE, availability=state)
        self.assertEqual(sorted(pins), state["techniques"])
        self.assertIn("Renderizador 3D de CPU", guide)
        self.assertIn("ondas/1/README.md", guide)
        self.assertNotIn("Calcula la fase.", guide)
        self.assertNotIn("radianes", guide)
        shutil.rmtree(self.root)
        self.assertEqual(t.prepare(self.ep, STYLE), (pins, guide))

    def test_catalog_and_manual_use_in_different_style_from_cli(self):
        pins, guide = t.prepare(self.ep, "dada")
        self.assertFalse(pins)
        self.assertIn(ENGINE, guide)

        def cli(*args):
            raw = subprocess.check_output(
                ["node", "scripts/fabrica.mjs", "techniques", *args], cwd=t.ROOT, timeout=15
            )
            return json.loads(raw)

        self.assertEqual(cli("list")[0]["id"], ENGINE)
        self.assertIn("Clang", cli("show", "--id", ENGINE)["guide"])
        with mock.patch.dict(os.environ, FABRICA_WORKFLOW_WORKER="1"):
            data = cli("use", "--episode", "reloj", "--id", ENGINE, "--version", "1")
        self.assertTrue((Path(data["directory"]) / "miniaturas.hpp").is_file())
        t.verify_pins(self.ep, pins)
        self.assertEqual(pins[ENGINE + "/1"], data["sha256"])

    def test_upgrades_are_optional_can_coexist_and_survive_source_removal(self):
        src = self.contribution(ENGINE)
        (src / "privado.wav").write_bytes(b"audio")
        original = t.open_package(self.root, ENGINE)
        record = self.seal(src)
        update = t.contribute(src, self.root, record)
        self.assertEqual(update["version"], 2)
        self.assertEqual(t.contribute(src, self.root, dict(record, sha256="a" * 64)), update)
        self.assertFalse((self.root / ENGINE / "2/privado.wav").exists())
        shutil.rmtree(src)
        free_pins, free_guide = t.prepare(self.ep, "free")
        self.assertFalse(free_pins)
        self.assertIn(ENGINE + " v2", free_guide)
        self.assertIn("Renderizador 3D de CPU", free_guide)
        self.assertNotIn("Calcula la fase.", free_guide)
        pins, guide = t.prepare(self.ep, STYLE)
        self.assertEqual(pins, {ENGINE + "/1": original["sha256"]})
        self.assertIn(ENGINE + " v2", guide)
        self.assertEqual(t.pin(self.ep, self.root, ENGINE, 2)["sha256"], update["sha256"])
        t.verify_pins(self.ep, pins)
        self.assertEqual(len(pins), 2)
        self.assertEqual(t.open_package(self.root, ENGINE, 1), original)

    def test_never_changes_existing_edit_or_sealed_episode(self):
        t.save(self.ep / "work/production.json", {})
        self.assertFalse(t.prepare(self.ep, STYLE)[0])
        t.save(self.ep / "output/render.json", {})
        with self.assertRaisesRegex(ValueError, "sellada"):
            t.pin(self.ep, self.root, ENGINE)
        self.assertFalse((self.ep / "creative").exists())

    def test_concurrent_deliveries_with_identical_code_share_one_version(self):
        src = self.contribution()
        report = self.seal(src)
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: t.contribute(src, self.root, report), range(4)))
        self.assertEqual([r["version"] for r in results], [1] * 4)
        self.assertEqual(t.versions(self.root / "ondas"), [1])
        self.assertFalse(t.prepare(self.ep, "free")[0])

    def test_rejects_unsealed_binary_linked_and_non_source_material(self):
        src = self.contribution()
        good = self.seal(src)
        code = src / "src/fase.py"
        code.write_text("changed")
        with self.assertRaisesRegex(ValueError, "sello"):
            t.contribute(src, self.root, good)
        code.write_bytes(b"\x00")
        with self.assertRaisesRegex(ValueError, "texto"):
            t.contribute(src, self.root, self.seal(src))
        code.unlink()
        code.symlink_to(src / t.GUIDE)
        with self.assertRaisesRegex(ValueError, "enlace"):
            t.contribute(src, self.root, self.seal(src))
        for name in (
            "../test.py",
            "/tmp/code.js",
            ".env",
            ".private/secret.ts",
            "film.mp4",
            "data/voice.wav",
        ):
            with self.subTest(name=name), self.assertRaises(ValueError):
                t.filenames([name])
        self.assertFalse((self.root / "ondas").exists())

    def test_authorship_metadata_is_checked_before_pinning(self):
        file = self.root / ENGINE / "1" / t.SPEC
        t.save(file, dict(t.read(file), origin="episode"))
        with self.assertRaisesRegex(ValueError, "huella"):
            t.pin(self.ep, self.root, ENGINE, 1)
        with mock.patch("sys.stderr"):
            self.assertFalse(t.prepare(self.ep, STYLE)[0])
        self.assertFalse((self.ep / "creative").exists())

    def test_broken_upgrade_cannot_hide_a_working_renderer(self):
        t.save(self.root / ENGINE / "2" / t.SPEC, None)
        with mock.patch("sys.stderr"):
            self.assertEqual(t.open_package(self.root, ENGINE)["version"], 1)
            pins, _ = t.prepare(self.ep, STYLE)
        self.assertEqual(list(pins), [ENGINE + "/1"])
        with self.assertRaises(ValueError):
            t.pin(self.ep, self.root, ENGINE, 2)

    def test_unapproved_or_bad_proposal_does_not_hold_up_the_film(self):
        src = self.contribution()
        with self.assertRaises(FileNotFoundError):
            t.collect(self.ep)
        report = self.seal(src)
        (src / t.GUIDE).write_text("cambio")
        with (
            mock.patch("director.verified_delivery", return_value=(None, None, report)),
            mock.patch("sys.stderr"),
        ):
            t.after_delivery(self.ep)
        self.assertIn("sello", t.read(self.ep / "work/techniques.json")[0]["error"])
        self.assertFalse((self.root / "ondas").exists())
