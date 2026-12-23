#!/usr/bin/env python3
"""Zero-cost RGBA alpha verifier, rig-pair overlap checker & peripheral edge cleaner for native-rgba-layers assets.

Run with `.runtime/segmentation/bin/python` (which provides Pillow + NumPy):
    .runtime/segmentation/bin/python packages/postproduccion/scripts/inspect-rgba-alpha.py <png_path> [--clean-edge-threshold 2]
    .runtime/segmentation/bin/python packages/postproduccion/scripts/inspect-rgba-alpha.py --check-rig-pair <base_png_path> <layer_png_path> [--max-overlap-ratio 0.45]
"""

import argparse
import json
import os
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image

RIG_MOVING_LAYER_RE = re.compile(r"^rig-[a-z0-9][a-z0-9-]*-layer[1-9]\d*\.png$", re.IGNORECASE)


def inspect_png_alpha(
    png_path: Path,
    clean_edge_threshold: int = 0,
    is_rig_layer: bool | None = None,
) -> dict:
    if not png_path.is_file():
        raise FileNotFoundError(f"PNG file not found: {png_path}")

    if is_rig_layer is None:
        is_rig_layer = bool(RIG_MOVING_LAYER_RE.match(png_path.name))
    min_opaque_ratio = 0.002 if is_rig_layer else 0.01

    with Image.open(png_path) as im:
        raw_mode = im.mode
        w, h = im.size
        has_alpha_channel = raw_mode in ("RGBA", "LA", "PA") or (
            raw_mode == "P" and "transparency" in im.info
        )
        rgba = im.convert("RGBA")
        arr = np.array(rgba, dtype=np.uint8)

    cleaned_pixels = 0
    if clean_edge_threshold > 0 and has_alpha_channel:
        alpha_pre = arr[:, :, 3]
        already_transparent = alpha_pre.size > 0 and int(alpha_pre.min()) == 0 and float(np.mean(alpha_pre < 24)) >= 0.08
        if already_transparent:
            noise_mask = (alpha_pre > 0) & (alpha_pre <= int(clean_edge_threshold))
            cleaned_pixels = int(noise_mask.sum())
            if cleaned_pixels > 0 or raw_mode != "RGBA":
                if cleaned_pixels > 0:
                    arr[noise_mask] = (0, 0, 0, 0)
                out_img = Image.fromarray(arr)
                tmp_path = png_path.with_name(f".{png_path.name}.{os.getpid()}.tmp.png")
                try:
                    out_img.save(tmp_path, format="PNG")
                    os.replace(tmp_path, png_path)
                finally:
                    if tmp_path.exists():
                        try:
                            tmp_path.unlink()
                        except OSError:
                            pass
                raw_mode = "RGBA"

    alpha = arr[:, :, 3]
    alpha_min = int(alpha.min()) if alpha.size else 255
    corners_max = (
        int(max(alpha[0, 0], alpha[0, w - 1], alpha[h - 1, 0], alpha[h - 1, w - 1]))
        if w > 0 and h > 0
        else 255
    )
    perimeter_max = (
        int(max(alpha[0, :].max(), alpha[-1, :].max(), alpha[:, 0].max(), alpha[:, -1].max()))
        if w > 0 and h > 0
        else 255
    )
    trans_ratio = round(float(np.mean(alpha < 24)), 4) if alpha.size else 0.0
    opaque_ratio = round(float(np.mean(alpha >= 200)), 4) if alpha.size else 0.0

    ys, xs = np.where(alpha > 16)
    bbox_px = (
        [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1]
        if len(xs) > 0
        else None
    )

    reasons = []
    if raw_mode != "RGBA":
        reasons.append(f"mode={raw_mode} (expected RGBA)")
    if alpha_min != 0:
        reasons.append(f"alphaMin={alpha_min} (expected 0)")
    if corners_max != 0:
        reasons.append(f"cornersMax={corners_max} (expected 0)")
    if trans_ratio < 0.08:
        reasons.append(f"transRatio={trans_ratio} (< 0.08)")
    if opaque_ratio < min_opaque_ratio:
        reasons.append(f"opaqueRatio={opaque_ratio} (< {min_opaque_ratio})")

    needs_sam_fallback = bool(
        raw_mode != "RGBA" or alpha_min != 0 or trans_ratio < 0.08 or (corners_max > 24 and trans_ratio < 0.25)
    )

    return {
        "ok": len(reasons) == 0,
        "width": int(w),
        "height": int(h),
        "mode": raw_mode,
        "alphaMin": alpha_min,
        "cornersMax": corners_max,
        "perimeterMax": perimeter_max,
        "transRatio": trans_ratio,
        "opaqueRatio": opaque_ratio,
        "minOpaqueRatio": min_opaque_ratio,
        "isRigLayer": bool(is_rig_layer),
        "needsSamFallback": needs_sam_fallback,
        "bboxPx": bbox_px,
        "cleanedEdgePixels": cleaned_pixels,
        "reasons": reasons,
    }


def inspect_rig_pair_overlap(
    base_png_path: Path,
    layer_png_path: Path,
    max_overlap_ratio: float = 0.45,
) -> dict:
    if not base_png_path.is_file():
        raise FileNotFoundError(f"Base PNG file not found: {base_png_path}")
    if not layer_png_path.is_file():
        raise FileNotFoundError(f"Layer PNG file not found: {layer_png_path}")

    with Image.open(base_png_path) as base_im:
        base_rgba = base_im.convert("RGBA")
        bw, bh = base_rgba.size
        base_arr = np.array(base_rgba, dtype=np.uint8)

    with Image.open(layer_png_path) as layer_im:
        layer_rgba = layer_im.convert("RGBA")
        lw, lh = layer_rgba.size
        layer_arr = np.array(layer_rgba, dtype=np.uint8)

    same_size = (bw, bh) == (lw, lh)
    base_opaque = base_arr[:, :, 3] > 160
    layer_opaque = layer_arr[:, :, 3] > 160
    base_pixels = int(base_opaque.sum())
    layer_pixels = int(layer_opaque.sum())

    reasons = []
    if not same_size:
        reasons.append(f"sizeMismatch: base={bw}x{bh} != layer={lw}x{lh}")
        overlap_pixels = 0
        overlap_ratio = 0.0
        base_coverage_of_layer = 0.0
        layer_coverage_of_base = 0.0
    else:
        overlap_pixels = int((base_opaque & layer_opaque).sum())
        overlap_ratio = round(overlap_pixels / max(1, layer_pixels), 4)
        base_coverage_of_layer = overlap_ratio
        layer_coverage_of_base = round(overlap_pixels / max(1, base_pixels), 4)

    if layer_pixels == 0:
        reasons.append("layerPixels=0 (empty moving layer)")
    if base_pixels == 0:
        reasons.append("basePixels=0 (empty base layer)")
    if same_size and overlap_ratio > max_overlap_ratio:
        reasons.append(f"overlapRatio={overlap_ratio} (> {max_overlap_ratio})")
    if same_size and layer_coverage_of_base > 0.85:
        reasons.append(f"layerCoverageOfBase={layer_coverage_of_base} (> 0.85)")

    return {
        "ok": len(reasons) == 0,
        "overlapRatio": overlap_ratio,
        "baseCoverageOfLayer": base_coverage_of_layer,
        "layerCoverageOfBase": layer_coverage_of_base,
        "layerPixels": layer_pixels,
        "basePixels": base_pixels,
        "overlapPixels": overlap_pixels,
        "sameSize": same_size,
        "reasons": reasons,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Inspect and optionally clean peripheral RGBA alpha noise or check rig-pair overlap.")
    parser.add_argument("png_path", nargs="?", type=Path, help="Path to PNG image to inspect")
    parser.add_argument(
        "--clean-edge-threshold",
        type=int,
        default=0,
        help="Zero out pixels with 0 < alpha <= threshold in-place before evaluating (default: 0)",
    )
    parser.add_argument(
        "--is-rig-layer",
        action="store_true",
        default=None,
        help="Treat PNG as a small isolated moving rig layer (allows opaqueRatio >= 0.002)",
    )
    parser.add_argument(
        "--check-rig-pair",
        nargs=2,
        type=Path,
        metavar=("BASE_PNG", "LAYER_PNG"),
        help="Compare opaque alpha overlap between a rig base PNG and a moving layer PNG",
    )
    parser.add_argument(
        "--max-overlap-ratio",
        type=float,
        default=0.45,
        help="Maximum allowed opaque overlap ratio (overlapPixels / layerPixels) for --check-rig-pair (default: 0.45)",
    )
    args = parser.parse_args()
    try:
        if args.check_rig_pair:
            base_path, layer_path = args.check_rig_pair
            report = inspect_rig_pair_overlap(
                base_path,
                layer_path,
                max_overlap_ratio=float(args.max_overlap_ratio),
            )
        else:
            if args.png_path is None:
                parser.error("png_path is required unless --check-rig-pair is specified")
            report = inspect_png_alpha(
                args.png_path,
                clean_edge_threshold=max(0, args.clean_edge_threshold),
                is_rig_layer=args.is_rig_layer,
            )
        print(json.dumps(report, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
