import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {root, run, python, segmentationPython} from './runtime.mjs';
import {inspectImageSubjects, pickSubjectBoxes} from './image-vision.mjs';
import {prepareTransparentCutout} from './brand-transparency.mjs';
import {inspectSvg} from './svg-safety.mjs';

export function parseBoxOption(raw) {
  if (!raw || typeof raw !== 'string') return undefined;
  const parts = raw.split(',').map(v => Number(v.trim()));
  if (parts.length !== 4 || parts.some(v => !Number.isFinite(v))) {
    throw new Error('Invalid --box option; expected normalized "x,y,w,h" in [0..1].');
  }
  const [x, y, w, h] = parts;
  if (w <= 0 || h <= 0) throw new Error('Invalid --box dimensions: width and height must be positive.');
  return {x, y, w, h};
}

/**
 * Isolate a real or generated person/character from any opaque image using macOS Vision
 * bounding boxes + offline SAM2ImagePredictor, then finish with alpha edge cleanup/grading.
 */
async function imageHasTransparentCorners(imageFile) {
  const script = `import json,sys
from PIL import Image
im=Image.open(sys.argv[1])
if 'A' not in im.getbands():
    print(json.dumps(False))
else:
    a=im.convert('RGBA').getchannel('A'); w,h=im.size
    corners=[a.getpixel((0,0)),a.getpixel((w-1,0)),a.getpixel((0,h-1)),a.getpixel((w-1,h-1))]
    print(json.dumps(max(corners)==0))`;
  try {
    return JSON.parse(await run(python, ['-B', '-c', script, imageFile], {capture: true}));
  } catch {
    return false;
  }
}

async function imageHasUniformLightStudioCorners(imageFile) {
  const script = `import json,sys
import numpy as np
from PIL import Image
im=Image.open(sys.argv[1]).convert('RGB')
w,h=im.size; patch=max(4,min(16,w//32,h//32))
arr=np.asarray(im,dtype=np.float32)
cs=np.concatenate([
  arr[:patch,:patch].reshape(-1,3),
  arr[:patch,w-patch:].reshape(-1,3),
  arr[h-patch:,:patch].reshape(-1,3),
  arr[h-patch:,w-patch:].reshape(-1,3),
],axis=0)
mean_luma=float(cs.mean())/255.0
max_std=float(cs.std(axis=0).max())
print(json.dumps(bool(mean_luma>=0.92 and max_std<=4.5)))`;
  try {
    return JSON.parse(await run(python, ['-B', '-c', script, imageFile], {capture: true}));
  } catch {
    return false;
  }
}

/**
 * Dispatch cutout automatically: use alpha cleanup when artwork already has transparent corners,
 * use studio chroma extraction on isolated non-human objects over uniform white studio backdrops,
 * or run Vision + SAM2 person/character isolation when a face/person is detected.
 */
export async function smartCutoutAsset(
  inputFile,
  outputFile,
  {
    mode = 'auto',
    target = 'largest',
    box,
    paddingPx = 4,
    stickerBorderPx = 0,
    toneGrade = null,
    trim = true,
    toSvgFile = null,
  } = {},
) {
  const inPath = path.resolve(inputFile);
  if (mode === 'illustration') {
    return await cutoutIllustrationAsset(inPath, outputFile, {
      paddingPx: paddingPx === 4 ? 16 : paddingPx,
      trim,
      stickerBorderPx,
      toneGrade,
      toSvgFile,
    });
  }
  if (mode === 'alpha') {
    return {
      ...(await prepareTransparentCutout(inPath, outputFile, {paddingPx, stickerBorderPx, toneGrade})),
      mode: 'alpha',
    };
  }
  if (mode === 'person') {
    return await cutoutPersonAsset(inPath, outputFile, {target, box, paddingPx, stickerBorderPx, toneGrade});
  }
  const alreadyAlpha = await imageHasTransparentCorners(inPath);
  if (alreadyAlpha && !box && target === 'largest') {
    return {
      ...(await prepareTransparentCutout(inPath, outputFile, {paddingPx, stickerBorderPx, toneGrade})),
      mode: 'alpha',
    };
  }
  const personCut = await cutoutPersonAsset(inPath, outputFile, {target, box, paddingPx, stickerBorderPx, toneGrade});
  if (
    !box &&
    !personCut.faceBox &&
    !personCut.personBox &&
    Number(personCut.facesCount || 0) === 0 &&
    (await imageHasUniformLightStudioCorners(inPath))
  ) {
    return await cutoutIllustrationAsset(inPath, outputFile, {
      paddingPx: paddingPx === 4 ? 16 : paddingPx,
      trim,
      stickerBorderPx,
      toneGrade,
      toSvgFile,
    });
  }
  return personCut;
}

/**
 * Isolate an editorial line-art / technical illustration from a flat studio background
 * without losing detached strokes or leaving white/dark color halos on anti-aliased edges.
 */
export async function cutoutIllustrationAsset(
  inputFile,
  outputFile,
  {paddingPx = 16, trim = true, stickerBorderPx = 0, toneGrade = null, toSvgFile = null} = {},
) {
  const inPath = path.resolve(inputFile);
  const outPath = path.resolve(outputFile);
  if (!existsSync(inPath)) throw new Error(`Input illustration does not exist: ${inPath}`);
  await mkdir(path.dirname(outPath), {recursive: true});

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'illustration-cutout-'));
  try {
    const rawRgbaFile = path.join(tempDir, 'keyed.png');
    const svgCandidateFile = toSvgFile ? path.resolve(toSvgFile) : '';
    const script = `import json, math, sys
import numpy as np
from PIL import Image

in_path, out_png, out_svg = sys.argv[1], sys.argv[2], sys.argv[3]
im = Image.open(in_path).convert('RGBA')
arr = np.array(im, dtype=np.float32)
h, w = arr.shape[:2]
rgb = arr[:, :, :3]
orig_a = arr[:, :, 3]

if float(np.min(orig_a)) < 16.0 and float(np.max(orig_a)) > 200.0:
    # Already has genuine alpha channel: preserve it directly
    im.save(out_png)
    alpha_final = orig_a.astype(np.uint8)
else:
    band = max(4, min(14, min(h, w) // 40))
    border = np.concatenate([
        rgb[:band, :, :].reshape(-1, 3),
        rgb[-band:, :, :].reshape(-1, 3),
        rgb[:, :band, :].reshape(-1, 3),
        rgb[:, -band:, :].reshape(-1, 3),
    ], axis=0)
    bg_med = np.median(border, axis=0)
    mad = np.median(np.abs(border - bg_med), axis=0) * 1.4826
    bg_sigma = float(max(np.mean(mad), np.mean(np.std(border, axis=0))))

    diff = np.linalg.norm(rgb - bg_med[None, None, :], axis=2)
    low_t = max(14.0, bg_sigma * 2.2)
    high_t = max(38.0, low_t + max(20.0, bg_sigma * 2.6))
    raw_alpha = np.clip((diff - low_t) / max(1.0, high_t - low_t), 0.0, 1.0)

    # Connected components helper (8-way or 4-way)
    import importlib.util
    spec = importlib.util.spec_from_file_location('seg_worker', sys.argv[4])
    seg_mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(seg_mod)

    # Remove isolated dust specks (< 20px) while keeping detached strokes & fine lines
    fg_bool = raw_alpha > 0.08
    fg_lbl, fg_stats = seg_mod._connected_components(fg_bool, connectivity=8)
    keep_fg = {st['label'] for st in fg_stats if st['area'] >= 20 and not (st['touches_border'] and st['area'] < 80)}
    keep_mask = np.isin(fg_lbl, list(keep_fg)) if keep_fg else fg_bool
    raw_alpha = np.where(keep_mask, raw_alpha, 0.0)

    # On dark blueprint backgrounds (luma < 45), preserve enclosed interior faces inside closed strokes
    bg_luma = float(0.2126 * bg_med[0] + 0.7152 * bg_med[1] + 0.0722 * bg_med[2])
    if bg_luma < 45.0:
        bg_bool = raw_alpha <= 0.12
        bg_lbl, bg_stats = seg_mod._connected_components(bg_bool, connectivity=4)
        enclosed = [
            st['label'] for st in bg_stats
            if not st['touches_border'] and (w * h * 0.002) <= st['area'] <= (w * h * 0.28)
        ]
        if enclosed:
            enclosed_mask = np.isin(bg_lbl, enclosed)
            raw_alpha = np.where(enclosed_mask, 1.0, raw_alpha)

    # Un-premultiply edge color decontamination: strip background fringe from semi-transparent strokes
    edge_zone = (raw_alpha > 0.03) & (raw_alpha < 0.98)
    safe_a = np.maximum(raw_alpha[:, :, None], 0.08)
    decontam = np.clip((rgb - (1.0 - raw_alpha[:, :, None]) * bg_med[None, None, :]) / safe_a, 0.0, 255.0)
    clean_rgb = np.where(edge_zone[:, :, None], decontam, rgb)
    alpha_final = np.round(raw_alpha * 255.0).astype(np.uint8)
    out_arr = np.dstack([np.round(clean_rgb).astype(np.uint8), alpha_final])
    Image.fromarray(out_arr, mode='RGBA').save(out_png)

svg_paths = 0
if out_svg:
    # Fast marching-squares outer/inner contour extraction on downsampled binary mask + RDP
    ah, aw = alpha_final.shape
    scale = min(1.0, 512.0 / max(aw, ah))
    sw, sh = max(16, int(round(aw * scale))), max(16, int(round(ah * scale)))
    small_a = np.array(Image.fromarray(alpha_final).resize((sw, sh), Image.Resampling.BILINEAR)) >= 110
    padded = np.pad(small_a, 1, constant_values=False)
    # Collect boundary pixel chains via directed half-edges
    edges = {}
    for y in range(sh + 1):
        for x in range(sw + 1):
            tl = bool(padded[y, x])
            tr = bool(padded[y, x + 1]) if x < sw + 1 else False
    # Horizontal & vertical transitions between True and False
    adj = {}
    for y in range(sh + 1):
        for x in range(sw):
            top = bool(padded[y, x + 1])
            bot = bool(padded[y + 1, x + 1])
            if top != bot:
                p0, p1 = ((x + 1, y), (x, y)) if top else ((x, y), (x + 1, y))
                adj.setdefault(p0, []).append(p1)
    for y in range(sh):
        for x in range(sw + 1):
            left = bool(padded[y + 1, x])
            right = bool(padded[y + 1, x + 1])
            if left != right:
                p0, p1 = ((x, y), (x, y + 1)) if left else ((x, y + 1), (x, y))
                adj.setdefault(p0, []).append(p1)

    def rdp(pts, eps=1.4):
        if len(pts) <= 3:
            return pts
        ax, ay = pts[0]
        bx, by = pts[-1]
        dx, dy = bx - ax, by - ay
        denom = dx * dx + dy * dy
        best_i, best_d = 0, -1.0
        for i in range(1, len(pts) - 1):
            px, py = pts[i]
            t = 0.0 if denom == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / denom))
             d2 = (px - (ax + t * dx)) ** 2 + (py - (ay + t * dy)) ** 2
            if d2 > best_d:
                best_d, best_i = d2, i
        if best_d > eps * eps:
            return rdp(pts[:best_i + 1], eps)[:-1] + rdp(pts[best_i:], eps)
        return [pts[0], pts[-1]]

    loops = []
    while adj:
        start = next(iter(adj))
        chain = [start]
        cur = start
        while cur in adj:
            nxt_list = adj[cur]
            nxt = nxt_list.pop()
            if not nxt_list:
                del adj[cur]
            cur = nxt
            chain.append(cur)
            if cur == start:
                break
        if len(chain) >= 8:
            simp = rdp(chain[:-1], 1.35)
            if len(simp) >= 3:
                inv = 1.0 / scale
                d = 'M ' + ' L '.join(f'{round(px * inv, 1)} {round(py * inv, 1)}' for px, py in simp) + ' Z'
                loops.append(d)
    svg_paths = len(loops)
    svg_doc = f'<svg xmlns="http://www.w3.org/2000/svg" width="{aw}" height="{ah}" viewBox="0 0 {aw} {ah}" fill-rule="evenodd">\\n'
    if loops:
        svg_doc += f'  <path d="{" ".join(loops)}" fill="#E6EAF2"/>\\n'
    svg_doc += '</svg>\\n'
    open(out_svg, 'w', encoding='utf-8').write(svg_doc)

print(json.dumps({'ok': True, 'svgPaths': svg_paths}))
`;
    const workerPath = path.join(root, 'scripts/segment-image.py');
    const fixedScript = script.replace('\n             d2 =', '\n            d2 =');
    const keyedMeta = JSON.parse(
      await run(python, ['-B', '-c', fixedScript, inPath, rawRgbaFile, svgCandidateFile, workerPath], {
        capture: true,
      }),
    );

    let finalized;
    if (trim) {
      finalized = await prepareTransparentCutout(rawRgbaFile, outPath, {
        paddingPx: Math.max(4, Math.round(Number(paddingPx) || 16)),
        stickerBorderPx,
        toneGrade,
        mode: 'generic',
      });
    } else {
      const bytes = await readFile(rawRgbaFile);
      await writeFile(outPath, bytes);
      finalized = {width: 0, height: 0, paddingPx: 0};
    }

    if (svgCandidateFile) {
      await mkdir(path.dirname(svgCandidateFile), {recursive: true});
      await inspectSvg(svgCandidateFile);
    }

    return {
      ...finalized,
      mode: 'illustration',
      trimmed: Boolean(trim),
      ...(svgCandidateFile ? {svgFile: svgCandidateFile, svgPaths: keyedMeta.svgPaths} : {}),
    };
  } finally {
    await rm(tempDir, {recursive: true, force: true});
  }
}

/**
 * Isolate a real or generated person/character from any opaque image using macOS Vision
 * bounding boxes + offline SAM2ImagePredictor, then finish with alpha edge cleanup/grading.
 */
export async function cutoutPersonAsset(
  inputFile,
  outputFile,
  {target = 'largest', box, paddingPx = 4, stickerBorderPx = 0, toneGrade = null} = {},
) {
  const inPath = path.resolve(inputFile);
  const outPath = path.resolve(outputFile);
  if (!existsSync(inPath)) throw new Error(`Input image does not exist: ${inPath}`);

  const vision = await inspectImageSubjects(inPath);
  const picked = pickSubjectBoxes(vision, {target, box});

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'person-cutout-'));
  try {
    const reqFile = path.join(tempDir, 'request.json');
    const rawCutout = path.join(tempDir, 'sam2-cutout.png');
    await writeFile(
      reqFile,
      JSON.stringify({
        input: inPath,
        output: rawCutout,
        faceBox: picked.faceBox,
        personBox: picked.personBox,
      }),
    );
    const worker = path.join(root, 'scripts/segment-image.py');
    const segMeta = JSON.parse(await run(segmentationPython, ['-B', worker, '--request', reqFile], {capture: true}));
    const finalized = await prepareTransparentCutout(rawCutout, outPath, {
      paddingPx,
      stickerBorderPx,
      toneGrade,
      mode: 'person',
      clippedEdges: segMeta.clippedEdges ?? null,
      faceBox: picked.faceBox ?? null,
      personBox: picked.personBox ?? null,
    });
    return {
      ...finalized,
      mode: 'person',
      target,
      sam2Score: segMeta.score,
      clippedEdges: finalized.clippedEdges ?? segMeta.clippedEdges ?? {left: false, right: false, top: false, bottom: false},
      faceBox: finalized.faceBox ?? picked.faceBox ?? null,
      personBox: finalized.personBox ?? picked.personBox ?? null,
      sourceFaceBox: picked.faceBox ?? null,
      sourcePersonBox: picked.personBox ?? null,
      facesCount: vision.faces?.length ?? 0,
    };
  } finally {
    await rm(tempDir, {recursive: true, force: true});
  }
}
