'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const fabrica = require('../../../packages/core/config.cjs');
const {
  isVisionPersonMatteSupported,
  ensureVisionPersonMatteBinary,
  generatePersonMatteWebm,
} = require('../lib/vision-person-matte.cjs');

function hasSwiftAndFfmpeg() {
  if (process.platform !== 'darwin' || process.env.VOZ_CIRO_DISABLE_VISION === '1') return false;
  if (!fs.existsSync(fabrica.python)) return false;
  if (!['ffmpeg', 'ffprobe'].every(name => fs.existsSync(fabrica.resolveMediaBinary(name)))) return false;
  try {
    execFileSync('xcrun', ['swiftc', '--version'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 });
    return true;
  } catch {
    return false;
  }
}

test('vision-person-matte falls back cleanly to corner-portrait-clean when VOZ_CIRO_DISABLE_VISION=1 and rejects missing inputs', async () => {
  await assert.rejects(
    () => generatePersonMatteWebm({ inputPath: '/tmp/does-not-exist-ciro.mp4', outputPath: '/tmp/out.webm' }),
    /input file not found/i,
  );

  const prev = process.env.VOZ_CIRO_DISABLE_VISION;
  process.env.VOZ_CIRO_DISABLE_VISION = '1';
  try {
    assert.equal(isVisionPersonMatteSupported(), false);
    const bin = await ensureVisionPersonMatteBinary();
    assert.equal(bin.ok, false);
    assert.equal(bin.supported, false);
    assert.equal(bin.fallback, 'corner-portrait-clean');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-matte-disabled-'));
    try {
      const dummyIn = path.join(tmpDir, 'in.mp4');
      fs.writeFileSync(dummyIn, 'stub');
      const res = await generatePersonMatteWebm({
        inputPath: dummyIn,
        outputPath: path.join(tmpDir, 'out.webm'),
        startSec: 0,
        endSec: 1,
      });
      assert.equal(res.ok, false);
      assert.equal(res.fallback, 'corner-portrait-clean');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    if (prev === undefined) delete process.env.VOZ_CIRO_DISABLE_VISION;
    else process.env.VOZ_CIRO_DISABLE_VISION = prev;
  }
});

test('vision-person-matte.swift compiles, caches in .runtime/vision, and produces a valid VP9 alpha_mode=1 WebM clip for requested time ranges', async t => {
  if (!hasSwiftAndFfmpeg()) {
    t.skip('macOS xcrun swiftc, FFmpeg, ffprobe or base Python unavailable');
    return;
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-matte-e2e-'));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));

  const ffmpegPath = fabrica.resolveMediaBinary('ffmpeg');
  const ffprobePath = fabrica.resolveMediaBinary('ffprobe');
  const ffEnv = process.env;

  // Synthesize a 2-second 360x640 24fps MP4 portrait clip locally
  const pngPath = path.join(workDir, 'portrait.png');
  execFileSync(
    fabrica.python,
    [
      '-c',
      `import sys, numpy as np
from PIL import Image
W, H = 360, 640
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
img = np.ones((H, W, 3), dtype=np.float32) * np.array([12, 84, 130], dtype=np.float32)
torso = (((xx - 180) / 110)**2 + ((yy - 440) / 180)**2) < 1.0
head = (((xx - 180) / 56)**2 + ((yy - 170) / 72)**2) < 1.0
img[torso] = np.array([28, 32, 40])
img[head] = np.array([218, 172, 144])
Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).save(sys.argv[1])`,
      pngPath,
    ],
    { timeout: 15000 },
  );

  const synthMp4 = path.join(workDir, 'synth.mp4');
  execFileSync(
    ffmpegPath,
    ['-v', 'error', '-y', '-loop', '1', '-i', pngPath, '-t', '2.0', '-r', '24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', synthMp4],
    { env: ffEnv, timeout: 20000 },
  );

  const outWebm = path.join(workDir, 'cutout-range.webm');
  const res = await generatePersonMatteWebm({
    inputPath: synthMp4,
    outputPath: outWebm,
    startSec: 0.5,
    endSec: 1.5,
    quality: 'balanced',
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.width, 360);
  assert.equal(res.height, 640);
  assert.ok(res.framesTotal >= 22 && res.framesTotal <= 26, `Expected ~24 frames for 1s clip, got ${res.framesTotal}`);
  assert.equal(res.framesSegmented, res.framesTotal);
  assert.equal(fs.existsSync(outWebm), true);

  const probeJson = JSON.parse(
    execFileSync(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height:stream_tags=ALPHA_MODE,alpha_mode', '-of', 'json', outWebm],
      { env: ffEnv, encoding: 'utf8', timeout: 10000 },
    ),
  );
  assert.equal(probeJson.streams[0].codec_name, 'vp9');
  const alphaTag = probeJson.streams[0].tags?.ALPHA_MODE ?? probeJson.streams[0].tags?.alpha_mode;
  assert.equal(String(alphaTag), '1', `Expected VP9 alpha_mode=1 in ${JSON.stringify(probeJson)}`);

  // Multi-range with --preserve-timeline skips Vision outside requested windows
  const outTimelineWebm = path.join(workDir, 'cutout-timeline.webm');
  const resTimeline = await generatePersonMatteWebm({
    inputPath: synthMp4,
    outputPath: outTimelineWebm,
    ranges: [{ startSec: 0.25, endSec: 0.75 }, { startSec: 1.25, endSec: 1.75 }],
    preserveTimeline: true,
    quality: 'balanced',
  });
  assert.equal(resTimeline.ok, true, JSON.stringify(resTimeline));
  assert.equal(resTimeline.preserveTimeline, true);
  assert.ok(resTimeline.framesTotal >= 46, `Expected ~48 full-timeline frames, got ${resTimeline.framesTotal}`);
  assert.ok(resTimeline.framesSegmented < resTimeline.framesTotal, 'Expected Vision inference skipped outside requested ranges');
  assert.equal(fs.existsSync(outTimelineWebm), true);

  // Rotated 90-degree mobile MP4 (non-identity preferredTransform) produces upright portrait WebM without segfault
  const rotTmp = path.join(workDir, 'rot90-raw.mp4');
  const rotMp4 = path.join(workDir, 'rot90.mp4');
  const rotWebm = path.join(workDir, 'rot90-cutout.webm');
  execFileSync(
    ffmpegPath,
    ['-v', 'error', '-y', '-i', synthMp4, '-t', '0.5', '-vf', 'transpose=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', rotTmp],
    { env: ffEnv, timeout: 20000 },
  );
  execFileSync(
    ffmpegPath,
    ['-v', 'error', '-y', '-display_rotation', '90', '-i', rotTmp, '-c', 'copy', rotMp4],
    { env: ffEnv, timeout: 10000 },
  );
  const resRot = await generatePersonMatteWebm({
    inputPath: rotMp4,
    outputPath: rotWebm,
    startSec: 0,
    endSec: 0.5,
    quality: 'balanced',
  });
  assert.equal(resRot.ok, true, JSON.stringify(resRot));
  assert.equal(resRot.width, 360);
  assert.equal(resRot.height, 640);
  assert.equal(fs.existsSync(rotWebm), true);
});
