#!/usr/bin/env python3
"""Offline SAM2 static image cutout worker for public portraits and generated characters."""
from pathlib import Path
import argparse, hashlib, json, os

os.environ.update(
    HF_HUB_OFFLINE='1',
    TRANSFORMERS_OFFLINE='1',
    HF_HUB_DISABLE_TELEMETRY='1',
    DO_NOT_TRACK='1',
    PYTHONDONTWRITEBYTECODE='1',
    PYTORCH_ENABLE_MPS_FALLBACK='0',
)

ROOT = Path(__file__).resolve().parents[3]


def checksum(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as f:
        for b in iter(lambda: f.read(1024 * 1024), b''):
            h.update(b)
    return h.hexdigest()


def select_device(torch):
    if torch.backends.mps.is_available():
        try:
            probe = torch.ones((1, 1, 2, 2), device='mps')
            resized = torch.nn.functional.interpolate(probe, size=(4, 4), mode='bicubic', align_corners=False, antialias=True)
            if float(resized.sum().cpu()) == 16:
                return 'mps'
        except Exception:
            pass
    return 'cpu'


def estimate_prompts(arr_rgb, width, height, face_box, person_box):
    import numpy as np

    points = []
    labels = []
    box = None

    if person_box:
        x0 = max(0.0, float(person_box['x']))
        y0 = max(0.0, float(person_box['y']))
        x1 = min(1.0, x0 + float(person_box['w']))
        y1 = min(1.0, y0 + float(person_box['h']))
        # Expand slightly around hair and shoulders without spilling off frame.
        pad_x = (x1 - x0) * 0.08
        pad_top = (y1 - y0) * 0.10
        pad_bot = (y1 - y0) * 0.04
        bx0 = max(0.0, x0 - pad_x)
        by0 = max(0.0, y0 - pad_top)
        bx1 = min(1.0, x1 + pad_x)
        by1 = min(1.0, y1 + pad_bot)
        box = np.array([bx0 * width, by0 * height, bx1 * width, by1 * height], dtype=np.float32)

    if face_box:
        fx = float(face_box['x']) + float(face_box['w']) * 0.5
        fy = float(face_box['y']) + float(face_box['h']) * 0.5
        points.append([fx * width, fy * height])
        labels.append(1)
        # Upper torso anchor below face.
        chest_y = min(0.95, float(face_box['y']) + float(face_box['h']) * 1.9)
        points.append([fx * width, chest_y * height])
        labels.append(1)
    elif box is not None:
        cx = 0.5 * (box[0] + box[2])
        points.append([cx, box[1] + 0.30 * (box[3] - box[1])])
        labels.append(1)
        points.append([cx, box[1] + 0.62 * (box[3] - box[1])])
        labels.append(1)
    else:
        # Fallback for stylized/illustrated/masked subjects without face detection:
        # inspect border colors to distinguish studio backdrop vs subject interior.
        border = np.concatenate([
            arr_rgb[0, :, :],
            arr_rgb[-1, :, :],
            arr_rgb[:, 0, :],
            arr_rgb[:, -1, :],
        ], axis=0).astype(np.float32)
        bg_med = np.median(border, axis=0)
        bg_std = float(np.mean(np.std(border, axis=0)))
        diff = np.linalg.norm(arr_rgb.astype(np.float32) - bg_med, axis=2)
        fg_mask = diff > max(22.0, bg_std * 1.8)
        ys, xs = np.nonzero(fg_mask)
        if len(xs) > 32 and len(xs) < (width * height * 0.90):
            x0, x1 = int(xs.min()), int(xs.max())
            y0, y1 = int(ys.min()), int(ys.max())
            box = np.array([max(0, x0 - 4), max(0, y0 - 4), min(width - 1, x1 + 4), min(height - 1, y1 + 4)], dtype=np.float32)
            cy = int(np.median(ys))
            cx = int(np.median(xs))
            points.append([float(cx), float(cy)])
            labels.append(1)
        else:
            box = np.array([width * 0.14, height * 0.06, width * 0.86, height * 0.96], dtype=np.float32)
            points.append([width * 0.5, height * 0.42])
            labels.append(1)

    # Add negative corner hints when corners sit outside the subject bounding box.
    for nx, ny in [(0.02, 0.02), (0.98, 0.02), (0.02, 0.98), (0.98, 0.98)]:
        px, py = nx * width, ny * height
        if box is None or px < box[0] or px > box[2] or py < box[1] or py > box[3]:
            points.append([px, py])
            labels.append(0)

    pts_arr = np.array(points, dtype=np.float32) if points else None
    lbl_arr = np.array(labels, dtype=np.int32) if labels else None
    return pts_arr, lbl_arr, box


def _connected_components(mask_bool, connectivity=8):
    """Fast scanline run-length connected components in pure numpy + stdlib."""
    import numpy as np

    m = np.asarray(mask_bool, dtype=bool)
    h, w = m.shape
    if h == 0 or w == 0 or not np.any(m):
        return np.zeros((h, w), dtype=np.int32), []

    padded = np.pad(m, ((0, 0), (1, 1)), constant_values=False)
    diff = padded[:, 1:] != padded[:, :-1]
    ys, xs = np.nonzero(diff)
    n_runs = len(xs) // 2
    if n_runs == 0:
        return np.zeros((h, w), dtype=np.int32), []

    run_y = ys[0::2]
    run_x0 = xs[0::2]
    run_x1 = xs[1::2]
    parent = list(range(n_runs))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb

    row_starts = np.searchsorted(run_y, np.arange(h), side='left')
    row_ends = np.searchsorted(run_y, np.arange(h), side='right')
    pad_touch = 1 if connectivity == 8 else 0

    for r in range(h - 1):
        a_idx, a_end = int(row_starts[r]), int(row_ends[r])
        b_idx, b_end = int(row_starts[r + 1]), int(row_ends[r + 1])
        i, j = a_idx, b_idx
        while i < a_end and j < b_end:
            ax0, ax1 = int(run_x0[i]), int(run_x1[i])
            bx0, bx1 = int(run_x0[j]), int(run_x1[j])
            if max(ax0, bx0) < min(ax1, bx1) + pad_touch:
                union(i, j)
            if ax1 < bx1:
                i += 1
            else:
                j += 1

    root_to_label = {}
    stats = []
    run_labels = [0] * n_runs
    for idx in range(n_runs):
        root = find(idx)
        lbl = root_to_label.get(root)
        y = int(run_y[idx])
        x0 = int(run_x0[idx])
        x1 = int(run_x1[idx])
        span = x1 - x0
        touches_border = (y == 0) or (y == h - 1) or (x0 == 0) or (x1 == w)
        if lbl is None:
            lbl = len(stats) + 1
            root_to_label[root] = lbl
            stats.append({
                'label': lbl,
                'area': span,
                'x0': x0,
                'y0': y,
                'x1': x1,
                'y1': y + 1,
                'touches_border': touches_border,
            })
        else:
            st = stats[lbl - 1]
            st['area'] += span
            if x0 < st['x0']:
                st['x0'] = x0
            if y < st['y0']:
                st['y0'] = y
            if x1 > st['x1']:
                st['x1'] = x1
            if y + 1 > st['y1']:
                st['y1'] = y + 1
            if touches_border:
                st['touches_border'] = True
        run_labels[idx] = lbl

    labels_img = np.zeros((h, w), dtype=np.int32)
    for idx in range(n_runs):
        labels_img[int(run_y[idx]), int(run_x0[idx]):int(run_x1[idx])] = run_labels[idx]
    return labels_img, stats


def clean_foreground_mask(mask_bool, max_hole_ratio=0.06):
    """Keep primary subject component and fill trapped interior holes/islands."""
    import numpy as np

    fg = np.asarray(mask_bool, dtype=bool)
    if not np.any(fg):
        return fg.copy()

    fg_labels, fg_stats = _connected_components(fg, connectivity=8)
    if not fg_stats:
        return fg.copy()

    primary = max(fg_stats, key=lambda s: s['area'])
    max_area = primary['area']
    keep_labels = {primary['label']}
    for st in fg_stats:
        if st['label'] == primary['label']:
            continue
        # Preserve only major co-subject parts separated by <=6px shadow gap (e.g. collar/neck split).
        if st['area'] >= max_area * 0.14:
            gap_x = max(0, max(primary['x0'], st['x0']) - min(primary['x1'], st['x1']))
            gap_y = max(0, max(primary['y0'], st['y0']) - min(primary['y1'], st['y1']))
            if gap_x <= 6 and gap_y <= 6:
                keep_labels.add(st['label'])

    cleaned = np.isin(fg_labels, list(keep_labels))
    fg_area = int(np.count_nonzero(cleaned))
    max_hole_area = max(64, int(round(fg_area * float(max_hole_ratio))))

    bg_labels, bg_stats = _connected_components(~cleaned, connectivity=4)
    fill_labels = [
        st['label']
        for st in bg_stats
        if (not st['touches_border']) and st['area'] <= max_hole_area
    ]
    if fill_labels:
        cleaned = cleaned | np.isin(bg_labels, fill_labels)
    return cleaned


def detect_clipped_edges(alpha_u8, threshold=24, min_ratio=0.06):
    """Detect which frame boundaries amputated the subject before cropping."""
    import numpy as np

    a = np.asarray(alpha_u8, dtype=np.uint8)
    h, w = a.shape
    if h == 0 or w == 0:
        return {'left': False, 'right': False, 'top': False, 'bottom': False}
    return {
        'left': bool(float(np.mean(a[:, 0] > threshold)) > min_ratio),
        'right': bool(float(np.mean(a[:, -1] > threshold)) > min_ratio),
        'top': bool(float(np.mean(a[0, :] > threshold)) > min_ratio),
        'bottom': bool(float(np.mean(a[-1, :] > threshold)) > min_ratio),
    }


def decontaminate_rgba_edges(rgb_u8, alpha_u8, passes=10):
    """Replace background-contaminated edge RGB (0 < alpha < 245) with nearest interior subject RGB."""
    import numpy as np

    rgb = np.asarray(rgb_u8, dtype=np.uint8)
    alpha = np.asarray(alpha_u8, dtype=np.uint8)
    solid = alpha >= 245
    if not np.any(solid):
        solid = alpha >= 128
    if not np.any(solid):
        return rgb.copy()

    known = solid.copy()
    work = rgb.astype(np.float32)
    work[~known] = 0.0

    for _ in range(int(passes)):
        need = (~known) & (alpha > 0)
        if not np.any(need):
            break
        pw = np.pad(work * known[..., None], ((1, 1), (1, 1), (0, 0)), mode='constant')
        pk = np.pad(known.astype(np.float32), ((1, 1), (1, 1)), mode='constant')
        acc_rgb = (
            pw[:-2, :-2] + pw[:-2, 1:-1] + pw[:-2, 2:]
            + pw[1:-1, :-2] + pw[1:-1, 2:]
            + pw[2:, :-2] + pw[2:, 1:-1] + pw[2:, 2:]
        )
        acc_cnt = (
            pk[:-2, :-2] + pk[:-2, 1:-1] + pk[:-2, 2:]
            + pk[1:-1, :-2] + pk[1:-1, 2:]
            + pk[2:, :-2] + pk[2:, 1:-1] + pk[2:, 2:]
        )
        fillable = (~known) & (acc_cnt > 0)
        if not np.any(fillable):
            break
        work[fillable] = acc_rgb[fillable] / acc_cnt[fillable, None]
        known[fillable] = True

    edge = (alpha > 0) & (alpha < 245) & known
    if not np.any(edge):
        return rgb.copy()

    out = rgb.astype(np.float32)
    blend = np.clip((245.0 - alpha.astype(np.float32)) / 145.0, 0.0, 1.0)[..., None]
    out = np.where(edge[..., None], out * (1.0 - blend) + work * blend, out)
    return np.round(np.clip(out, 0.0, 255.0)).astype(np.uint8)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', type=Path, required=True)
    args = parser.parse_args()
    req = json.loads(args.request.read_text())

    import numpy as np
    import torch
    from PIL import Image, ImageFilter, ImageOps
    from sam2.build_sam import build_sam2
    from sam2.sam2_image_predictor import SAM2ImagePredictor

    torch.set_num_threads(min(4, os.cpu_count() or 1))
    manifest_file = ROOT / 'models/segmentation/manifest.json'
    manifest = json.loads(manifest_file.read_text())
    checkpoint = manifest_file.parent / manifest['checkpointFile']
    if not checkpoint.is_file() or checksum(checkpoint) != manifest['sha256']:
        raise RuntimeError('Local SAM2 checkpoint is missing or differs from models/segmentation/manifest.json.')

    with Image.open(req['input']) as raw:
        rgb_img = ImageOps.exif_transpose(raw).convert('RGB')
    width, height = rgb_img.size
    arr_rgb = np.array(rgb_img, dtype=np.uint8)

    device = select_device(torch)
    model = build_sam2(manifest['config'], str(checkpoint), device=device, apply_postprocessing=False)
    predictor = SAM2ImagePredictor(model)

    points, labels, box = estimate_prompts(
        arr_rgb, width, height, req.get('faceBox'), req.get('personBox')
    )

    with torch.inference_mode():
        predictor.set_image(arr_rgb)
        masks, scores, _ = predictor.predict(
            point_coords=points,
            point_labels=labels,
            box=box,
            multimask_output=True,
        )

    best_idx = int(np.argmax(scores))
    raw_fg = clean_foreground_mask(masks[best_idx] > 0.0)
    mask = raw_fg.astype(np.uint8) * 255
    alpha = Image.fromarray(mask).filter(ImageFilter.GaussianBlur(radius=0.55))
    alpha_arr = np.array(alpha, dtype=np.uint8)
    clipped_edges = detect_clipped_edges(alpha_arr, threshold=24, min_ratio=0.06)
    decontam_rgb = decontaminate_rgba_edges(arr_rgb, alpha_arr)

    rgba = Image.fromarray(np.dstack([decontam_rgb, alpha_arr]), mode='RGBA')
    out_path = Path(req['output'])
    out_path.parent.mkdir(parents=True, exist_ok=True)
    rgba.save(out_path, format='PNG')
    print(json.dumps({
        'ok': True,
        'width': width,
        'height': height,
        'score': round(float(scores[best_idx]), 4),
        'device': device,
        'clippedEdges': clipped_edges,
    }))


if __name__ == '__main__':
    main()
