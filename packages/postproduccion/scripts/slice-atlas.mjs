import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {run, python} from './runtime.mjs';
import {inspectBrandAsset, prepareTransparentCutout} from './brand-transparency.mjs';

export const MAX_PROPS_PER_ATLAS = 6;
export const DEFAULT_MIN_PROP_PX = 96;

function normalizePropName(raw) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/\.png$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  if (!cleaned || !/^[a-z0-9][a-z0-9._-]{0,79}$/.test(cleaned)) {
    throw Object.assign(new Error(`Invalid prop name "${raw}". Use lowercase alphanumeric slugs (e.g. factura-roja).`), {
      code: 'INVALID_PROP_NAME',
    });
  }
  return cleaned;
}

export function parsePropNamesCsv(namesInput) {
  const list = Array.isArray(namesInput)
    ? namesInput
    : String(namesInput ?? '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
  if (!list.length) {
    throw Object.assign(new Error('Prop Atlas requires at least one prop name in --names.'), {
      code: 'INVALID_PROP_NAMES',
    });
  }
  const normalized = list.map(normalizePropName);
  const seen = new Set();
  for (const name of normalized) {
    if (seen.has(name)) {
      throw Object.assign(new Error(`Duplicate prop name "${name}" in --names.`), {
        code: 'DUPLICATE_PROP_NAME',
      });
    }
    seen.add(name);
  }
  return normalized;
}

const SLICE_ATLAS_PY = `import importlib.util, json, math, os, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageFilter

cfg = json.loads(sys.argv[1])
seg_path = Path(cfg['segmentScript'])
spec = importlib.util.spec_from_file_location('fabrica_segment_image', str(seg_path))
seg_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(seg_mod)
_connected_components = seg_mod._connected_components
decontaminate_rgba_edges = seg_mod.decontaminate_rgba_edges

in_path = Path(cfg['input'])
tmp_dir = Path(cfg['tmpDir'])
cols = int(cfg['cols'])
rows = int(cfg['rows'])
names = list(cfg['names'])
expected_count = len(names)
min_prop_px = int(cfg.get('minPropPx', 96))
explicit_tol = cfg.get('tolerance')

with Image.open(in_path) as raw_im:
    rgba_in = raw_im.convert('RGBA')
arr_in = np.array(rgba_in, dtype=np.uint8)
h, w = arr_in.shape[:2]
rgb = arr_in[:, :, :3].astype(np.float32)
in_alpha = arr_in[:, :, 3]

# 1. Estimate backdrop color from 4px outer perimeter using median + MAD
ring = min(4, max(1, min(h, w) // 20))
border_pixels = np.concatenate([
    rgb[:ring, :, :].reshape(-1, 3),
    rgb[h - ring:, :, :].reshape(-1, 3),
    rgb[:, :ring, :].reshape(-1, 3),
    rgb[:, w - ring:, :].reshape(-1, 3),
], axis=0)
bg_med = np.median(border_pixels, axis=0)
border_dist = np.linalg.norm(border_pixels - bg_med[None, :], axis=1)
med_d = float(np.median(border_dist))
mad_d = float(np.median(np.abs(border_dist - med_d)))
p95_d = float(np.percentile(border_dist, 95.0))
if explicit_tol is not None:
    bg_tol = float(explicit_tol)
else:
    bg_tol = max(9.0, min(32.0, max(med_d + max(6.5, 4.5 * mad_d), p95_d + 2.5)))

dist_map = np.linalg.norm(rgb - bg_med[None, None, :], axis=2)
bg_candidate = (dist_map <= bg_tol) | (in_alpha < 16)

# 2. 4-connected flood-fill from outer perimeter + surgical interior #D8DCE2 cavity punch
# (Never perforates white/cream/colored props; ONLY punches enclosed pockets matching the exact cool-gray backdrop)
bg_labels, bg_stats = _connected_components(bg_candidate, connectivity=4)
border_bg_ids = [st['label'] for st in bg_stats if st['touches_border']]
if border_bg_ids:
    exterior_bg = np.isin(bg_labels, border_bg_ids)
else:
    exterior_bg = np.zeros((h, w), dtype=bool)

interior_bg = np.zeros((h, w), dtype=bool)
bg_mean_luma = float(np.mean(bg_med))
bg_cool_tint = float(bg_med[2] - bg_med[0])
# Only run interior backdrop punch when backdrop itself is non-white neutral/cool gray (e.g. #D8DCE2)
if bg_mean_luma < 242.0:
    max_interior_dist = min(float(bg_tol) * 0.72, 14.0)
    max_interior_area = max(64, int(round(h * w * 0.22)))
    interior_ids = []
    for st in bg_stats:
        if st['touches_border']:
            continue
        area = int(st['area'])
        if area < 32 or area > max_interior_area:
            continue
        comp_mask = bg_labels == st['label']
        comp_rgb = np.median(rgb[comp_mask], axis=0)
        comp_dist = float(np.linalg.norm(comp_rgb - bg_med))
        if comp_dist > max_interior_dist:
            continue
        # If backdrop has cool tint (#D8DCE2: B - R >= 4), require pocket to share cool tint so warm/white paper stays intact
        if bg_cool_tint >= 3.0 and float(comp_rgb[2] - comp_rgb[0]) < 2.0:
            continue
        interior_ids.append(st['label'])
    if interior_ids:
        interior_bg = np.isin(bg_labels, interior_ids)

all_bg = exterior_bg | interior_bg
fg_mask = ~all_bg

# Smooth 1-2px anti-aliased edge alpha on foreground pixels bordering transparent backdrop
pad_ext = np.pad(all_bg, ((1, 1), (1, 1)), mode='constant', constant_values=True)
touches_ext_1 = (
    pad_ext[:-2, 1:-1] | pad_ext[2:, 1:-1] | pad_ext[1:-1, :-2] | pad_ext[1:-1, 2:]
    | pad_ext[:-2, :-2] | pad_ext[:-2, 2:] | pad_ext[2:, :-2] | pad_ext[2:, 2:]
)
alpha_f = np.where(fg_mask, 255.0, 0.0).astype(np.float32)
edge_band = fg_mask & touches_ext_1 & (dist_map < (bg_tol * 2.1))
if np.any(edge_band):
    soft = np.clip((dist_map - bg_tol * 0.75) / max(10.0, bg_tol * 1.15), 0.0, 1.0) * 255.0
    alpha_f = np.where(edge_band, np.maximum(soft, 28.0), alpha_f)
alpha_u8 = np.round(np.clip(alpha_f, 0.0, 255.0)).astype(np.uint8)
alpha_u8 = np.where(in_alpha < 255, np.minimum(alpha_u8, in_alpha), alpha_u8)
alpha_u8[all_bg] = 0

# Decontaminate edge RGB against backdrop halo using segment-image.py helper
decontam_rgb = decontaminate_rgba_edges(arr_in[:, :, :3], alpha_u8, passes=10)

# 3. Extract 8-connected foreground islands and filter tiny specks
fg_labels, fg_stats = _connected_components(fg_mask, connectivity=8)
min_speck_area = max(24, int(round(h * w * 0.00012)))
cell_w = float(w) / float(max(1, cols))
cell_h = float(h) / float(max(1, rows))
max_spark_gap = max(10.0, min(cell_w, cell_h) * 0.085)

valid_comps = [st for st in fg_stats if st['area'] >= min_speck_area]
if not valid_comps:
    print(json.dumps({
        'ok': False,
        'code': 'COUNT_MISMATCH',
        'message': f'No foreground props detected (expected {expected_count}).',
        'expectedCount': expected_count,
        'detectedCount': 0,
        'backdropRgb': [round(float(c), 1) for c in bg_med],
        'backdropTolerance': round(float(bg_tol), 2),
        'boxes': [],
    }))
    sys.exit(0)

# Build mutable groups that track constituent fg_labels and pixel masks
groups = []
for st in valid_comps:
    groups.append({
        'labels': {st['label']},
        'area': int(st['area']),
        'x0': int(st['x0']),
        'y0': int(st['y0']),
        'x1': int(st['x1']),
        'y1': int(st['y1']),
        'mask': None,
    })

def bbox_gap(a, b):
    gx = max(0, max(a['x0'], b['x0']) - min(a['x1'], b['x1']))
    gy = max(0, max(a['y0'], b['y0']) - min(a['y1'], b['y1']))
    return math.hypot(gx, gy)

# Proximity merge for sparks/detached sub-parts that remain safely within one cell
merged_any = True
while merged_any and len(groups) > 1:
    merged_any = False
    groups.sort(key=lambda g: g['area'], reverse=True)
    for i in range(len(groups)):
        for j in range(len(groups) - 1, i, -1):
            a, b = groups[i], groups[j]
            dist = bbox_gap(a, b)
            bw, bh = b['x1'] - b['x0'], b['y1'] - b['y0']
            # Never merge two full prop-sized islands when we do not have excess components;
            # only absorb tiny detached sparks (< min_prop_px) or close sub-parts when over-segmented
            is_tiny_spark = max(bw, bh) < min_prop_px and b['area'] < max(a['area'] * 0.15, 1600)
            over_segmented = len(groups) > expected_count
            if dist <= max_spark_gap and (is_tiny_spark or over_segmented):
                nx0, ny0 = min(a['x0'], b['x0']), min(a['y0'], b['y0'])
                nx1, ny1 = max(a['x1'], b['x1']), max(a['y1'], b['y1'])
                if (nx1 - nx0) <= cell_w * 1.18 and (ny1 - ny0) <= cell_h * 1.18:
                    a['labels'] |= b['labels']
                    a['area'] += b['area']
                    a['x0'], a['y0'], a['x1'], a['y1'] = nx0, ny0, nx1, ny1
                    groups.pop(j)
                    merged_any = True
                    break
        if merged_any:
            break

# Materialize exact boolean masks per group
for g in groups:
    g['mask'] = np.isin(fg_labels, list(g['labels']))

# Projection-valley fallback if two props barely touch (len(groups) < expected_count)
def try_split_group(g):
    gw = g['x1'] - g['x0']
    gh = g['y1'] - g['y0']
    sub = g['mask'][g['y0']:g['y1'], g['x0']:g['x1']]
    best_split = None
    # Try horizontal split (two side-by-side props) if wide
    if cols > 1 and gw >= cell_w * 1.32:
        col_proj = np.sum(sub, axis=0)
        lo, hi = int(gw * 0.25), int(gw * 0.75)
        if hi > lo:
            rel_idx = lo + int(np.argmin(col_proj[lo:hi]))
            valley_val = int(col_proj[rel_idx])
            if valley_val <= max(4, int(gh * 0.08)):
                best_split = ('x', g['x0'] + rel_idx, valley_val / max(1.0, float(gh)))
    # Try vertical split (two stacked props) if tall
    if rows > 1 and gh >= cell_h * 1.32:
        row_proj = np.sum(sub, axis=1)
        lo, hi = int(gh * 0.25), int(gh * 0.75)
        if hi > lo:
            rel_idx = lo + int(np.argmin(row_proj[lo:hi]))
            valley_val = int(row_proj[rel_idx])
            ratio = valley_val / max(1.0, float(gw))
            if valley_val <= max(4, int(gw * 0.08)) and (best_split is None or ratio < best_split[2]):
                best_split = ('y', g['y0'] + rel_idx, ratio)
    if best_split is None:
        return None
    axis, cut_pos, _ = best_split
    m1 = g['mask'].copy()
    m2 = g['mask'].copy()
    if axis == 'x':
        m1[:, cut_pos:] = False
        m2[:, :cut_pos] = False
    else:
        m1[cut_pos:, :] = False
        m2[:cut_pos, :] = False
    out = []
    for m in (m1, m2):
        ys, xs = np.nonzero(m)
        if len(xs) < min_speck_area:
            return None
        out.append({
            'labels': set(),
            'area': int(len(xs)),
            'x0': int(xs.min()),
            'y0': int(ys.min()),
            'x1': int(xs.max()) + 1,
            'y1': int(ys.max()) + 1,
            'mask': m,
        })
    return out

split_guard = 0
while len(groups) < expected_count and split_guard < expected_count:
    split_guard += 1
    did_split = False
    groups.sort(key=lambda g: max((g['x1'] - g['x0']) / max(1.0, cell_w), (g['y1'] - g['y0']) / max(1.0, cell_h)), reverse=True)
    for idx, g in enumerate(groups):
        parts = try_split_group(g)
        if parts:
            groups.pop(idx)
            groups.extend(parts)
            did_split = True
            break
    if not did_split:
        break

# Fail-fast check: MERGED_PROPS vs COUNT_MISMATCH
if len(groups) != expected_count:
    has_oversized = any(
        ((g['x1'] - g['x0']) >= cell_w * 1.32 and cols > 1) or
        ((g['y1'] - g['y0']) >= cell_h * 1.32 and rows > 1)
        for g in groups
    )
    err_code = 'MERGED_PROPS' if (len(groups) < expected_count and has_oversized) else 'COUNT_MISMATCH'
    print(json.dumps({
        'ok': False,
        'code': err_code,
        'message': f'Expected {expected_count} props in {cols}x{rows} atlas, detected {len(groups)} ({err_code}).',
        'expectedCount': expected_count,
        'detectedCount': len(groups),
        'backdropRgb': [round(float(c), 1) for c in bg_med],
        'backdropTolerance': round(float(bg_tol), 2),
        'boxes': [{'x0': g['x0'], 'y0': g['y0'], 'x1': g['x1'], 'y1': g['y1'], 'w': g['x1'] - g['x0'], 'h': g['y1'] - g['y0']} for g in groups],
    }))
    sys.exit(0)

# 4. Row-tolerant row-major sorting
for g in groups:
    g['cx'] = 0.5 * (g['x0'] + g['x1'])
    g['cy'] = 0.5 * (g['y0'] + g['y1'])
    g['w'] = g['x1'] - g['x0']
    g['h'] = g['y1'] - g['y0']

med_h = float(np.median([g['h'] for g in groups]))
row_tol = max(24.0, min(cell_h * 0.48, med_h * 0.55))
groups.sort(key=lambda g: g['cy'])
row_buckets = []
for g in groups:
    placed = False
    for bucket in row_buckets:
        bucket_cy = float(np.mean([it['cy'] for it in bucket]))
        if abs(g['cy'] - bucket_cy) <= row_tol:
            bucket.append(g)
            placed = True
            break
    if not placed:
        row_buckets.append([g])
row_buckets.sort(key=lambda b: float(np.mean([it['cy'] for it in b])))
ordered = []
for bucket in row_buckets:
    bucket.sort(key=lambda g: g['cx'])
    ordered.extend(bucket)

# 5. Per-prop edge clipping & size checks + raw cropped RGBA emission
clipped_errors = []
tiny_errors = []
exported_raw = []
for idx, (g, prop_name) in enumerate(zip(ordered, names)):
    m = g['mask']
    # Check if prop touches the outer border of the atlas image
    left_touch = g['x0'] <= 1 and float(np.mean(m[g['y0']:g['y1'], 0])) > 0.04
    right_touch = g['x1'] >= w - 1 and float(np.mean(m[g['y0']:g['y1'], w - 1])) > 0.04
    top_touch = g['y0'] <= 1 and float(np.mean(m[0, g['x0']:g['x1']])) > 0.04
    bottom_touch = g['y1'] >= h - 1 and float(np.mean(m[h - 1, g['x0']:g['x1']])) > 0.04
    if left_touch or right_touch or top_touch or bottom_touch:
        clipped_errors.append({
            'name': prop_name,
            'edges': {'left': left_touch, 'right': right_touch, 'top': top_touch, 'bottom': bottom_touch},
            'bbox': {'x0': g['x0'], 'y0': g['y0'], 'x1': g['x1'], 'y1': g['y1'], 'w': g['w'], 'h': g['h']},
        })
    if max(g['w'], g['h']) < min_prop_px:
        tiny_errors.append({
            'name': prop_name,
            'width': g['w'],
            'height': g['h'],
            'minPropPx': min_prop_px,
        })

if clipped_errors:
    print(json.dumps({
        'ok': False,
        'code': 'CLIPPED_PROP_EDGE',
        'message': f"Prop(s) clipped against atlas outer edge: {', '.join(e['name'] for e in clipped_errors)}",
        'clippedProps': clipped_errors,
        'backdropRgb': [round(float(c), 1) for c in bg_med],
        'backdropTolerance': round(float(bg_tol), 2),
    }))
    sys.exit(0)

if tiny_errors:
    print(json.dumps({
        'ok': False,
        'code': 'TINY_PROP',
        'message': f"Prop(s) smaller than {min_prop_px}px: {', '.join(e['name'] for e in tiny_errors)}",
        'tinyProps': tiny_errors,
        'backdropRgb': [round(float(c), 1) for c in bg_med],
        'backdropTolerance': round(float(bg_tol), 2),
    }))
    sys.exit(0)

tmp_dir.mkdir(parents=True, exist_ok=True)
for idx, (g, prop_name) in enumerate(zip(ordered, names)):
    x0, y0, x1, y1 = g['x0'], g['y0'], g['x1'], g['y1']
    crop_rgb = decontam_rgb[y0:y1, x0:x1].copy()
    crop_mask = g['mask'][y0:y1, x0:x1]
    crop_alpha = np.where(crop_mask, alpha_u8[y0:y1, x0:x1], 0).astype(np.uint8)
    # Zero RGB on completely transparent pixels for crisp PNG compression
    crop_rgb[crop_alpha == 0] = 0
    raw_out = tmp_dir / f'{prop_name}.raw.png'
    Image.fromarray(np.dstack([crop_rgb, crop_alpha]), mode='RGBA').save(raw_out, format='PNG')
    exported_raw.append({
        'index': idx,
        'name': prop_name,
        'rawFile': str(raw_out),
        'bbox': {'x0': x0, 'y0': y0, 'x1': x1, 'y1': y1, 'w': g['w'], 'h': g['h']},
        'area': g['area'],
    })

print(json.dumps({
    'ok': True,
    'atlasWidth': w,
    'atlasHeight': h,
    'backdropRgb': [round(float(c), 1) for c in bg_med],
    'backdropTolerance': round(float(bg_tol), 2),
    'items': exported_raw,
}))
`;

/**
 * Slices a raw Prop Atlas (<= 6 props on neutral #D8DCE2 studio backdrop) into individual
 * decontaminated transparent PNG cutouts in outDir (assets/png-front/).
 */
export async function slicePropAtlas({
  inputFile,
  cols,
  rows,
  names,
  outDir,
  paddingPx = 8,
  minPropPx = DEFAULT_MIN_PROP_PX,
  tolerance = null,
  stickerBorderPx = 0,
  toneGrade = null,
} = {}) {
  const absIn = path.resolve(String(inputFile ?? ''));
  if (!absIn || !fs.existsSync(absIn) || !fs.statSync(absIn).isFile()) {
    throw Object.assign(new Error(`Prop Atlas input file not found: ${inputFile}`), {
      code: 'ATLAS_INPUT_MISSING',
    });
  }
  const c = Number(cols);
  const r = Number(rows);
  if (!Number.isInteger(c) || c < 1 || !Number.isInteger(r) || r < 1) {
    throw Object.assign(new Error(`Invalid atlas grid dimensions: cols=${cols}, rows=${rows}`), {
      code: 'INVALID_ATLAS_GRID',
    });
  }
  const propNames = parsePropNamesCsv(names);
  if (propNames.length > MAX_PROPS_PER_ATLAS) {
    throw Object.assign(
      new Error(`Prop Atlas supports at most ${MAX_PROPS_PER_ATLAS} props per sheet (received ${propNames.length}). Split across multiple sheets.`),
      {code: 'ATLAS_TOO_MANY_PROPS'},
    );
  }
  if (propNames.length > c * r) {
    throw Object.assign(
      new Error(`Prop Atlas names count (${propNames.length}) exceeds grid capacity ${c}x${r}=${c * r}.`),
      {code: 'ATLAS_GRID_CAPACITY_EXCEEDED'},
    );
  }
  const absOutDir = path.resolve(String(outDir ?? ''));
  if (!absOutDir) {
    throw Object.assign(new Error('Prop Atlas requires --out-dir.'), {code: 'MISSING_OUT_DIR'});
  }

  let resolvedTolerance = null;
  if (tolerance !== null && tolerance !== undefined) {
    const t = Number(tolerance);
    if (!Number.isFinite(t) || t <= 0 || t > 120) {
      throw Object.assign(
        new Error(`Invalid --tolerance value "${tolerance}". Expected a finite number in (0, 120].`),
        {code: 'INVALID_TOLERANCE'},
      );
    }
    resolvedTolerance = t;
  }

  const segmentScript = path.join(path.dirname(fileURLToPath(import.meta.url)), 'segment-image.py');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-slice-atlas-'));
  const writtenFiles = [];
  try {
    const pyPayload = {
      input: absIn,
      tmpDir,
      segmentScript,
      cols: c,
      rows: r,
      names: propNames,
      minPropPx: Number(minPropPx) || DEFAULT_MIN_PROP_PX,
      ...(resolvedTolerance !== null ? {tolerance: resolvedTolerance} : {}),
    };
    const stdout = await run(python, ['-B', '-c', SLICE_ATLAS_PY, JSON.stringify(pyPayload)], {
      capture: true,
    });
    const parsed = JSON.parse(stdout);
    if (!parsed.ok) {
      throw Object.assign(new Error(parsed.message || `Prop Atlas slicing failed (${parsed.code}).`), {
        code: parsed.code || 'SLICE_ATLAS_FAILED',
        details: parsed,
      });
    }

    fs.mkdirSync(absOutDir, {recursive: true});
    const props = [];
    for (const item of parsed.items) {
      const outPath = path.join(absOutDir, `${item.name}.png`);
      const stagedPath = path.join(tmpDir, `${item.name}.final.png`);
      const prepared = await prepareTransparentCutout(item.rawFile, stagedPath, {
        paddingPx,
        stickerBorderPx,
        toneGrade,
      });
      const verified = await inspectBrandAsset(stagedPath, {
        id: item.name,
        representation: 'brand',
        format: 'png',
      });
      const finalBytes = fs.readFileSync(stagedPath);
      const tmpDest = `${outPath}.${process.pid}.${Date.now()}.pending`;
      fs.writeFileSync(tmpDest, finalBytes);
      fs.renameSync(tmpDest, outPath);
      writtenFiles.push(outPath);
      props.push({
        index: item.index,
        name: item.name,
        file: outPath,
        width: prepared.width,
        height: prepared.height,
        alphaMin: verified.alphaMin,
        alphaMax: verified.alphaMax,
        perimeterMax: verified.perimeterMax,
        cornersMax: verified.cornersMax,
        perimeterTransparent: verified.perimeterTransparent,
        bbox: item.bbox,
        sha256: createHash('sha256').update(finalBytes).digest('hex'),
      });
    }

    return {
      ok: true,
      input: absIn,
      outDir: absOutDir,
      cols: c,
      rows: r,
      atlasWidth: parsed.atlasWidth,
      atlasHeight: parsed.atlasHeight,
      backdropRgb: parsed.backdropRgb,
      backdropTolerance: parsed.backdropTolerance,
      count: props.length,
      props,
    };
  } catch (err) {
    for (const f of writtenFiles) {
      try {
        fs.rmSync(f, {force: true});
      } catch {}
    }
    throw err;
  } finally {
    fs.rmSync(tmpDir, {recursive: true, force: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values} = parseArgs({
    options: {
      in: {type: 'string'},
      cols: {type: 'string'},
      rows: {type: 'string'},
      names: {type: 'string'},
      'out-dir': {type: 'string'},
      pad: {type: 'string'},
      'min-px': {type: 'string'},
      tolerance: {type: 'string'},
      'sticker-border': {type: 'string'},
      tone: {type: 'string'},
    },
  });
  slicePropAtlas({
    inputFile: values.in,
    cols: Number(values.cols),
    rows: Number(values.rows),
    names: values.names,
    outDir: values['out-dir'],
    paddingPx: values.pad !== undefined ? Number(values.pad) : 8,
    minPropPx: values['min-px'] !== undefined ? Number(values['min-px']) : DEFAULT_MIN_PROP_PX,
    tolerance: values.tolerance !== undefined ? Number(values.tolerance) : null,
    stickerBorderPx: values['sticker-border'] !== undefined ? Number(values['sticker-border']) : 0,
    toneGrade: values.tone || null,
  })
    .then(res => {
      process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    })
    .catch(err => {
      process.stderr.write(
        JSON.stringify({ok: false, code: err.code || 'SLICE_ATLAS_FAILED', message: err.message, ...(err.details ? {details: err.details} : {})}, null, 2) + '\n',
      );
      process.exitCode = 1;
    });
}
