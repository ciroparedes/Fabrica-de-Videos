"""A pinned Canvas technique works independently from the studio catalogue."""

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from unittest import TestCase, mock

import techniques
from media import ROOT, check_contact


class MovimientoVectorial(TestCase):
    def test_rigid_camera_and_shared_action_clock(self):
        key = "camara-y-trayectoria"
        with tempfile.TemporaryDirectory() as folder:
            episode = Path(folder).resolve()
            with mock.patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(ROOT / "library")):
                pins, guide = techniques.prepare(episode, "obsidian-fable")
                self.assertIn(key + "/1", pins)
                self.assertIn(key, guide)
            script = """
const assert = require('node:assert/strict');
const {projector, shotAt} = require('./creative/techniques/camara-y-trayectoria/1/camara.cjs');
const camera = projector({distance: 10, focal: 100, center: [0, 0]});
assert.deepEqual(camera([0, 0, 0]), {x: 0, y: 0, depth: 10, scale: 10});
assert.equal(camera([0, 0, 10]), null);
assert.equal(camera([1, 1, 5]).x, 20);
assert.equal(camera([1, 1, 5]).y, -20);
// The nearer edge lies lower in the picture and is larger in perspective.
for (const orthographic of [false, true]) {
  const project = projector({distance: 10, pitch: 0.5, orthographic});
  const near = project([1, 0, 2]), far = project([1, 0, -2]);
  assert.ok(near.y > far.y && near.depth < far.depth);
  assert.ok(orthographic ? near.scale === far.scale : near.scale > far.scale);
}
// An orbit changes the viewpoint but preserves 3D lengths and the target.
for (const yaw of [0, .8, 1.5, 3]) {
  const project = projector({target: [3, 2, 1], distance: 20, yaw, pitch: 0.55, orthographic: true});
  const a = project([3, 2, 1]), b = project([7, 5, 1]);
  assert.deepEqual([a.x, a.y], [540, 960]);
  const length = Math.hypot((a.x-b.x)/a.scale, (a.y-b.y)/a.scale, a.depth-b.depth);
  assert.ok(Math.abs(length - 5) < 1e-10);
}
const shots = [{at: 10}, {at: 70, rate: .5}, {at: 85, rate: 0}, {at: 90, replayFrom: 8}];
const at = frame => shotAt(frame, shots);
assert.equal(at(9), null);
assert.equal(at(70).sourceFrame, 60);
assert.equal(at(70).localFrame, 0);
assert.equal(at(70).replay, false);
assert.equal(at(85).sourceFrame, 67.5);
assert.equal(at(89).sourceFrame, 67.5);
assert.deepEqual(at(90), {shot: shots[3], sourceFrame: 8, localFrame: 0, cut: true, replay: true});
assert.equal(at(91).sourceFrame, 9);
"""
            subprocess.run(["node", "-e", script], check=True, cwd=episode, timeout=10)

    def test_render_without_catalog_or_episode_assets(self):
        key = "movimiento-vectorial"
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder).resolve()
            episode = base / "episode"
            episode.mkdir()
            source = ROOT / "library/techniques" / key / "1"
            library = base / "library"
            shutil.copytree(source, library / "techniques" / key / "1")
            with mock.patch.dict(os.environ, FABRICA_LIBRARY_ROOT=str(library)):
                pins, guide = techniques.prepare(episode, "obsidian-fable")
                self.assertEqual(list(pins), [f"{key}/1"])
                self.assertIn("Canvas", guide)
                shutil.rmtree(library)
                self.assertEqual(techniques.prepare(episode, "obsidian-fable")[0], pins)

            script = """
const assert = require('node:assert/strict');
const {createCanvas} = require(process.argv[1]);
const {frameAt, msAt, curve, camera, glow, bounce, render, impact} =
  require('./creative/techniques/movimiento-vectorial/1/movimiento.cjs');
const keys = [[0,0,0], [1,15,20], [100,16,20]];
assert.deepEqual(curve(-2, keys), [0,0]);
assert.deepEqual(curve(1, keys), [15,20]);
assert.deepEqual(curve(100, keys), [16,20]);
for (let f = 0; f < 100; f++) {
  assert.equal(frameAt(msAt(f)), f);
  assert.ok(curve(f, keys)[0] <= 16);
}
assert.deepEqual(bounce([3,4], [0,-2], 0.5), [3,-2]);
assert.deepEqual(bounce([3,-2], [0,-2]), [3,-2]);
render({createCanvas, file:'clip.mp4', width:54, durationMs:134, from:2}, (ctx, f, ms) => {
  assert.equal(ms, msAt(f));
  ctx.fillStyle = f === 3 ? '#ffffff' : '#000000';
  ctx.fillRect(0,0,1080,1920);
  camera(ctx, [0,0,1], () => glow(ctx, 0, 0, 90, '#facc15'));
}).then(() => console.log(JSON.stringify(impact('punto', 2, [1,2], [1,2]))));
"""
            canvas = ROOT / "packages/postproduccion/node_modules/@napi-rs/canvas"
            contact = subprocess.check_output(["node", "-e", script, canvas], cwd=episode, timeout=20)
            event = json.loads(contact)
            self.assertEqual(event["atMs"], 67)
            check_contact(event, 5)
            probe = subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_streams", "-of", "json", "clip.mp4"], cwd=episode, timeout=10
            )
            (stream,) = json.loads(probe)["streams"]
            self.assertEqual(stream["codec_name"], "h264")
            self.assertEqual(stream["pix_fmt"], "yuv420p")
            self.assertEqual(stream["field_order"], "progressive")
            self.assertEqual(stream["sample_aspect_ratio"], "1:1")
            self.assertEqual(stream["r_frame_rate"], "30/1")
            self.assertEqual(stream["nb_frames"], "3")
            pixels = subprocess.check_output(
                ["ffmpeg", "-v", "error", "-i", "clip.mp4", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                cwd=episode,
                timeout=10,
            )
            self.assertEqual([v > 128 for v in pixels[::54 * 96]], [False, True, False])
