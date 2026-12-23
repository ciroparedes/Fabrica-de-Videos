'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const fabrica = require('../../../packages/core/config.cjs');
const { buildVisionSampleTargets, carveSkipWindowsFromVisual, detectVisualObservations } = require('../lib/vision.cjs');

function hasSwiftAndPil() {
  if (process.platform !== 'darwin') return false;
  if (!fs.existsSync(fabrica.python)) return false;
  try {
    execFileSync('xcrun', ['swiftc', '--version'], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 });
    return true;
  } catch {
    return false;
  }
}

test('detectVisualObservations skips cleanly when frames are empty or VOZ_CIRO_DISABLE_VISION=1', async () => {
  assert.deepEqual(
    await detectVisualObservations({ frames: [], durationMs: 4000, segments: [] }),
    { hasPresenter: null, hasBurnedInCaptions: null, shots: [] },
  );

  const prev = process.env.VOZ_CIRO_DISABLE_VISION;
  process.env.VOZ_CIRO_DISABLE_VISION = '1';
  try {
    assert.deepEqual(
      await detectVisualObservations({
        frames: [{ atMs: 0, frameIndex: 0, file: '/tmp/nonexistent.png' }],
        durationMs: 4000,
        segments: [{ id: 's1', startMs: 0, endMs: 4000 }],
      }),
      { hasPresenter: null, hasBurnedInCaptions: null, shots: [] },
    );
  } finally {
    if (prev === undefined) delete process.env.VOZ_CIRO_DISABLE_VISION;
    else process.env.VOZ_CIRO_DISABLE_VISION = prev;
  }
});

test('vision-shots.swift compiles and returns valid top-left [0..1] visual observations and burned-in caption detection', async t => {
  if (!hasSwiftAndPil()) {
    t.skip('macOS xcrun swiftc or base Python PIL unavailable');
    return;
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-shots-test-'));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));

  const clean1 = path.join(workDir, 'clean-1.png');
  const clean2 = path.join(workDir, 'clean-2.png');
  const broll = path.join(workDir, 'broll.png');
  const cap1 = path.join(workDir, 'cap-1.png');
  const cap2 = path.join(workDir, 'cap-2.png');

  const drawScript = `
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

out_clean1, out_clean2, out_broll, out_cap1, out_cap2 = sys.argv[1:6]

def draw_portrait(with_caption=False, caption_text="SUBTITULO QUEMADO EN VIDEO"):
    W, H = 720, 1280
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    img = np.ones((H, W, 3), dtype=np.float32) * np.array([228, 232, 238], dtype=np.float32)

    # Torso & shoulders (3D shaded suit)
    tx = (xx - 360.0) / 215.0
    ty = (yy - 830.0) / 360.0
    torso = (tx**2 + ty**2) < 1.0
    img[torso] = np.array([34, 46, 64]) * (1.0 - 0.25 * (tx[torso]**2))[:, None]

    # Neck cylinder
    neck = (np.abs(xx - 360.0) < 46.0) & (yy > 395.0) & (yy < 515.0)
    nx = (xx[neck] - 360.0) / 46.0
    img[neck] = np.array([198, 152, 124]) * (0.95 - 0.22 * (nx**2))[:, None]

    # Back hair volume
    hx = (xx - 360.0) / 128.0
    hy = (yy - 270.0) / 155.0
    hair_back = (hx**2 + hy**2) < 1.0
    img[hair_back] = np.array([32, 24, 20])

    # 3D Lambertian-shaded face ellipsoid (reliably detected by VNDetectFaceRectanglesRequest)
    fx = (xx - 360.0) / 102.0
    fy = (yy - 305.0) / 132.0
    r2 = fx**2 + fy**2
    face = r2 < 1.0
    fz = np.sqrt(np.clip(1.0 - r2[face], 0.0, 1.0))
    light = np.clip(-0.12 * fx[face] - 0.28 * fy[face] + 0.94 * fz, 0.35, 1.08)
    skin = np.array([226, 178, 148], dtype=np.float32)[None, :] * light[:, None]
    cheek_l = np.exp(-(((xx[face] - 300.0) / 34.0)**2 + ((yy[face] - 332.0) / 26.0)**2))
    cheek_r = np.exp(-(((xx[face] - 420.0) / 34.0)**2 + ((yy[face] - 332.0) / 26.0)**2))
    skin[:, 0] += 10.0 * (cheek_l + cheek_r)
    skin[:, 1] -= 5.0 * (cheek_l + cheek_r)
    img[face] = np.clip(skin, 0, 255)

    # Top hair line
    hair_top = (((xx - 360.0) / 114.0)**2 + ((yy - 205.0) / 76.0)**2 < 1.0) & (yy < 245.0 + 18.0 * ((xx - 360.0) / 100.0)**2)
    img[hair_top] = np.array([28, 20, 17])

    # Eye sockets & nose bridge shading
    for ex in (318.0, 402.0):
        sock = np.exp(-(((xx - ex) / 28.0)**2 + ((yy - 292.0) / 16.0)**2))
        img -= (sock * 28.0)[:, :, None]
    bridge = np.exp(-(((xx - 360.0) / 11.0)**2 + ((yy - 322.0) / 30.0)**2))
    img += (bridge * 18.0)[:, :, None]
    nostril_s = np.exp(-(((xx - 360.0) / 22.0)**2 + ((yy - 354.0) / 9.0)**2))
    img -= (nostril_s * 32.0)[:, :, None]

    im = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8))
    d = ImageDraw.Draw(im)
    # Brows, eyes, nostrils, mouth
    d.polygon([(288, 272), (315, 263), (344, 269), (342, 276), (315, 271), (290, 278)], fill=(38, 26, 20))
    d.polygon([(376, 269), (405, 263), (432, 272), (430, 278), (405, 271), (378, 276)], fill=(38, 26, 20))
    for ex in (318, 402):
        d.ellipse((ex - 20, 285, ex + 20, 303), fill=(246, 246, 248))
        d.ellipse((ex - 9, 285, ex + 9, 303), fill=(62, 44, 32))
        d.ellipse((ex - 4, 290, ex + 4, 298), fill=(12, 12, 14))
        d.ellipse((ex - 6, 288, ex - 2, 292), fill=(255, 255, 255))
        d.arc((ex - 21, 283, ex + 21, 304), start=185, end=355, fill=(32, 22, 18), width=3)
    d.ellipse((345, 346, 354, 353), fill=(95, 62, 50))
    d.ellipse((366, 346, 375, 353), fill=(95, 62, 50))
    d.polygon([(328, 378), (348, 371), (360, 374), (372, 371), (392, 378), (375, 390), (345, 390)], fill=(168, 92, 88))
    d.line((329, 379, 391, 379), fill=(92, 42, 40), width=3)

    if with_caption:
        d.rounded_rectangle((80, 960, 640, 1050), radius=14, fill=(12, 14, 18))
        try:
            font = ImageFont.load_default(size=34)
        except TypeError:
            font = ImageFont.load_default()
        d.text((110, 985), caption_text, fill=(255, 255, 255), font=font)
    return im

def draw_broll():
    W, H = 720, 1280
    im = Image.new("RGB", (W, H), (18, 26, 36))
    d = ImageDraw.Draw(im)
    for idx, bar_h in enumerate((260, 420, 580, 340)):
        x0 = 110 + idx * 135
        d.rounded_rectangle((x0, 900 - bar_h, x0 + 90, 900), radius=10, fill=(24, 152, 168))
    return im

draw_portrait(False).save(out_clean1)
draw_portrait(False).save(out_clean2)
draw_broll().save(out_broll)
draw_portrait(True, "ESTUDIO OFICIAL DE AUDITORIA").save(out_cap1)
draw_portrait(True, "RESULTADO MEDIDO EN PRODUCCION").save(out_cap2)
`;

  execFileSync(fabrica.python, ['-B', '-c', drawScript, clean1, clean2, broll, cap1, cap2], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const cleanResult = await detectVisualObservations({
    frames: [
      { atMs: 0, frameIndex: 0, file: clean1 },
      { atMs: 2000, frameIndex: 48, file: clean2 },
    ],
    durationMs: 4000,
    segments: [{ id: 's1', startMs: 0, endMs: 4000 }],
    workDir,
  });

  assert.equal(cleanResult.hasPresenter, true);
  assert.equal(cleanResult.hasBurnedInCaptions, false);
  assert.equal(cleanResult.shots.length, 1);
  assert.equal(cleanResult.shots[0].startMs, 0);
  assert.equal(cleanResult.shots[0].endMs, 4000);
  assert.ok(cleanResult.shots[0].regions.face);
  assert.ok(cleanResult.shots[0].regions.head);
  // Verify top-left [0..1] conversion (face is in upper half y < 0.45, NOT Vision bottom-left y > 0.55)
  assert.ok(cleanResult.shots[0].regions.face.y > 0.08 && cleanResult.shots[0].regions.face.y < 0.42);
  assert.ok(cleanResult.shots[0].regions.head.y <= cleanResult.shots[0].regions.face.y);
  assert.ok(cleanResult.shots[0].regions.head.w >= cleanResult.shots[0].regions.face.w);
  assert.deepEqual(cleanResult.shots[0].protectedRegionIds, ['head', 'face']);
  assert.ok(!cleanResult.shots[0].protectedRegionIds.includes('person'));
  assert.ok(cleanResult.shots[0].freeZones.length >= 1);

  const captionedResult = await detectVisualObservations({
    frames: [
      { atMs: 0, frameIndex: 0, file: cap1 },
      { atMs: 2000, frameIndex: 48, file: cap2 },
    ],
    durationMs: 4000,
    segments: [
      { id: 's1', startMs: 0, endMs: 2000 },
      { id: 's2', startMs: 2000, endMs: 4000 },
    ],
    workDir,
  });

  assert.equal(captionedResult.hasPresenter, true);
  assert.equal(captionedResult.hasBurnedInCaptions, true);
  assert.ok(captionedResult.shots.length >= 1);

  // Multi-cut test: presenter -> full-screen B-roll -> presenter
  // 1) Single default segment [0..4000]: splits intra-segment cuts at midpoints [0..750], [750..2250], [2250..4000]
  const singleSegCuts = await detectVisualObservations({
    frames: [
      { atMs: 0, frameIndex: 0, file: clean1 },
      { atMs: 1500, frameIndex: 36, file: broll },
      { atMs: 3000, frameIndex: 72, file: clean2 },
    ],
    durationMs: 4000,
    segments: [{ id: 's1', startMs: 0, endMs: 4000 }],
    workDir,
  });
  assert.equal(singleSegCuts.hasPresenter, true);
  assert.equal(singleSegCuts.shots.length, 3);
  assert.deepEqual(singleSegCuts.shots.map(s => [s.startMs, s.endMs]), [[0, 750], [750, 2250], [2250, 4000]]);
  assert.ok(singleSegCuts.shots[0].regions.face);
  assert.deepEqual(singleSegCuts.shots[1].regions, {});
  assert.deepEqual(singleSegCuts.shots[1].protectedRegionIds, []);
  assert.ok(singleSegCuts.shots[2].regions.face);

  // 2) Explicit 3-segment boundaries [0..1500], [1500..3000], [3000..4000]: preserves exact segment cuts without leaking presenter onto B-roll
  const multiSegCuts = await detectVisualObservations({
    frames: [
      { atMs: 0, frameIndex: 0, file: clean1 },
      { atMs: 1500, frameIndex: 36, file: broll },
      { atMs: 3000, frameIndex: 72, file: clean2 },
    ],
    durationMs: 4000,
    segments: [
      { id: 's1', startMs: 0, endMs: 1500 },
      { id: 's2', startMs: 1500, endMs: 3000 },
      { id: 's3', startMs: 3000, endMs: 4000 },
    ],
    workDir,
  });
  assert.equal(multiSegCuts.hasPresenter, true);
  assert.equal(multiSegCuts.shots.length, 3);
  assert.deepEqual(multiSegCuts.shots.map(s => [s.startMs, s.endMs]), [[0, 1500], [1500, 3000], [3000, 4000]]);
  assert.ok(multiSegCuts.shots[0].regions.face);
  assert.deepEqual(multiSegCuts.shots[1].regions, {});
  assert.deepEqual(multiSegCuts.shots[1].protectedRegionIds, []);
  assert.ok(multiSegCuts.shots[2].regions.face);

  for (const res of [cleanResult, captionedResult]) {
    let lastEnd = 0;
    for (const shot of res.shots) {
      assert.ok(shot.startMs >= lastEnd);
      assert.ok(shot.endMs > shot.startMs && shot.endMs <= 4000);
      lastEnd = shot.endMs;
      for (const box of [...Object.values(shot.regions || {}), ...(shot.freeZones || [])]) {
        assert.ok(box.x >= 0 && box.x < 1);
        assert.ok(box.y >= 0 && box.y < 1);
        assert.ok(box.w > 0 && box.h > 0);
        assert.ok(box.x + box.w <= 1 && box.y + box.h <= 1);
      }
      for (const pid of shot.protectedRegionIds || []) {
        assert.ok(Object.hasOwn(shot.regions, pid));
        assert.notEqual(pid, 'person');
      }
    }
  }

});

test('buildVisionSampleTargets samples densely (~900ms) across Hook (0..4.5s) and Closing (last 4.5s)', () => {
  const targets = buildVisionSampleTargets(30000, [
    { startMs: 0, endMs: 12000 },
    { startMs: 12000, endMs: 25000 },
    { startMs: 25000, endMs: 30000 },
  ]);
  const hookSamples = targets.filter(t => t <= 4500);
  const closingSamples = targets.filter(t => t >= 25500);
  assert.ok(hookSamples.length >= 5, `Expected >= 5 dense Hook samples in 0..4.5s, got ${hookSamples.length}`);
  assert.ok(closingSamples.length >= 5, `Expected >= 5 dense Closing samples in last 4.5s, got ${closingSamples.length}`);
  for (let i = 1; i < targets.length; i++) {
    assert.ok(targets[i] - targets[i - 1] >= 350, 'Deduplicated targets maintain >= 350ms spacing');
  }
});

test('buildVisionSampleTargets skips mandatoryVisualCoverageWindows black body gaps and carveSkipWindowsFromVisual clears body regions', () => {
  const skipWindows = [{ startMs: 4000, endMs: 25000, reason: 'bookend_visual_body', scene: 2 }];
  const targets = buildVisionSampleTargets(
    30000,
    [
      { startMs: 0, endMs: 4000 },
      { startMs: 4000, endMs: 25000 },
      { startMs: 25000, endMs: 30000 },
    ],
    { skipWindows },
  );
  assert.equal(
    targets.some((t) => t >= 4000 && t < 25000),
    false,
    `Expected zero Vision samples inside skipWindow [4000..25000], got ${JSON.stringify(targets)}`,
  );
  assert.ok(targets.filter((t) => t < 4000).length >= 4);
  assert.ok(targets.filter((t) => t >= 25000).length >= 5);

  const carved = carveSkipWindowsFromVisual(
    {
      hasPresenter: true,
      hasBurnedInCaptions: false,
      shots: [
        {
          id: 'shot_1',
          startMs: 0,
          endMs: 30000,
          framing: 'closeup',
          regions: { face: { x: 0.3, y: 0.15, w: 0.4, h: 0.28 } },
          protectedRegionIds: ['face'],
          freeZones: [],
        },
      ],
    },
    skipWindows,
    30000,
  );
  assert.equal(carved.shots.length, 3);
  assert.deepEqual(Object.keys(carved.shots[0].regions), ['face']);
  assert.deepEqual(carved.shots[1].regions, {});
  assert.equal(carved.shots[1].startMs, 4000);
  assert.equal(carved.shots[1].endMs, 25000);
  assert.deepEqual(Object.keys(carved.shots[2].regions), ['face']);

  // Fractional 24fps durationMs (490 frames -> 20416.666666666668ms) must clamp endMs <= durationMs and pass validateTechnical
  const fracDurationMs = (490 * 1000) / 24;
  const carvedFrac = carveSkipWindowsFromVisual(
    {
      hasPresenter: true,
      hasBurnedInCaptions: false,
      shots: [
        {
          id: 'shot_1',
          startMs: 0,
          endMs: Math.round(fracDurationMs),
          regions: { face: { x: 0.3, y: 0.15, w: 0.4, h: 0.28 } },
          protectedRegionIds: ['face'],
          freeZones: [],
        },
      ],
    },
    [{ startMs: 4000, endMs: 16417, reason: 'bookend_visual_body', scene: 2 }],
    fracDurationMs,
  );
  assert.equal(carvedFrac.shots.length, 3);
  assert.deepEqual(carvedFrac.shots[1].regions, {});
  assert.ok(carvedFrac.shots.at(-1).endMs <= fracDurationMs);

  const carvedEmptyFrac = carveSkipWindowsFromVisual(
    { hasPresenter: false, hasBurnedInCaptions: false, shots: [] },
    [{ startMs: 4000, endMs: 20417, reason: 'bookend_visual_body', scene: 2 }],
    fracDurationMs,
  );
  assert.equal(carvedEmptyFrac.shots.length, 2);
  assert.ok(carvedEmptyFrac.shots.at(-1).endMs <= fracDurationMs);
});

test('buildVisionSampleTargets samples 1-2 points across every non-skipped 13-15s body segment for avatar-bottom (zIndex: 999) and supports direct skipWindows array', () => {
  const durationMs = 56000;
  const segments = [
    { id: 's1', startMs: 0, endMs: 14000 },
    { id: 's2', startMs: 14000, endMs: 29000 },
    { id: 's3', startMs: 29000, endMs: 43000 },
    { id: 's4', startMs: 43000, endMs: 56000 },
  ];

  // 1. All 4 continuous 13-15s Flow scenes active (skipWindows = [])
  const allActive = buildVisionSampleTargets(durationMs, segments, []);
  const hookPts = allActive.filter((t) => t <= 4500);
  const s1BodyPts = allActive.filter((t) => t > 4500 && t < 14000);
  const s2Pts = allActive.filter((t) => t >= 14000 && t < 29000);
  const s3Pts = allActive.filter((t) => t >= 29000 && t < 43000);
  const s4BodyPts = allActive.filter((t) => t >= 43000 && t < 51500);
  const closePts = allActive.filter((t) => t >= 51500);

  assert.ok(hookPts.length >= 5, `Expected >= 5 dense Hook samples, got ${hookPts.length}`);
  assert.ok(s1BodyPts.length >= 1 && s1BodyPts.length <= 2, `Expected 1-2 points in Scene 1 post-hook body, got ${s1BodyPts.length}`);
  assert.ok(s2Pts.length >= 1 && s2Pts.length <= 2, `Expected 1-2 points in intermediate Scene 2, got ${s2Pts.length}`);
  assert.ok(s3Pts.length >= 1 && s3Pts.length <= 2, `Expected 1-2 points in intermediate Scene 3, got ${s3Pts.length}`);
  assert.ok(s4BodyPts.length >= 1 && s4BodyPts.length <= 2, `Expected 1-2 points in Scene 4 pre-close body, got ${s4BodyPts.length}`);
  assert.ok(closePts.length >= 5, `Expected >= 5 dense Closing samples, got ${closePts.length}`);
  for (let i = 1; i < allActive.length; i++) {
    assert.ok(allActive[i] - allActive[i - 1] >= 350, 'All sample targets maintain >= 350ms spacing');
  }

  // 2. Scene 3 missing in Flow (direct skipWindows array arg) -> Scene 2 keeps exact 1-2 samples, Scene 3 has 0 samples
  const withSkippedS3 = buildVisionSampleTargets(durationMs, segments, [
    { startMs: 29000, endMs: 43000, reason: 'missing_flow_scene', sceneIndex: 3 },
  ]);
  const skippedS2Pts = withSkippedS3.filter((t) => t >= 14000 && t < 29000);
  assert.ok(
    skippedS2Pts.length >= 1 && skippedS2Pts.length <= 2,
    `Expected 1-2 points in Scene 2 even when Scene 3 is skipped, got ${skippedS2Pts.length} (${JSON.stringify(skippedS2Pts)})`,
  );
  assert.equal(withSkippedS3.filter((t) => t >= 29000 && t < 43000).length, 0);

  // 3. Partial omission window inside Scene 2 ([18000..21000]) -> 0 samples inside omission, 1-2 samples in each unskipped sub-span
  const withPartialOmission = buildVisionSampleTargets(durationMs, segments, [
    { startMs: 18000, endMs: 21000, reason: 'omissions_detected', sceneIndex: 2 },
  ]);
  assert.equal(withPartialOmission.filter((t) => t >= 18000 && t < 21000).length, 0);
  const preOmissionPts = withPartialOmission.filter((t) => t >= 14000 && t < 18000);
  const postOmissionPts = withPartialOmission.filter((t) => t >= 21000 && t < 29000);
  assert.ok(preOmissionPts.length >= 1 && preOmissionPts.length <= 2);
  assert.ok(postOmissionPts.length >= 1 && postOmissionPts.length <= 2);

  // 4. Unsegmented fallback (segments = [] or segments without startMs/endMs) still samples body continuously every ~6.5s
  for (const segArg of [[], [{ id: 's1', firstWordId: 'w1', lastWordId: 'w12' }]]) {
    const unsegmented = buildVisionSampleTargets(45000, segArg);
    const unsegBody = unsegmented.filter((t) => t > 4500 && t < 40500);
    assert.ok(unsegBody.length >= 4, `Expected continuous body coverage, got ${unsegBody.length}`);
  }
});



