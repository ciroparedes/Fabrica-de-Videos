"""Prove the unedited part of a repair by comparing decoded frames and audio blocks."""

from functools import lru_cache
import re

from media import FPS, digest, local, read, run


@lru_cache(maxsize=3)
def frame_hashes(movie, sha):
    # Only called after verifying the bytes. A timestamp, channel or format change
    # invalidates reuse just like a content change. Never compare the delivery.
    rows = run("ffmpeg", "-nostdin", "-xerror", "-v", "error", "-copyts", "-i", movie,
               "-map", "0:v:0", "-map", "0:a:0", "-fps_mode", "passthrough",
               "-c:a", "pcm_f32le", "-f", "framehash", "-").splitlines()
    meta = [r for r in rows if r.startswith("#")]
    if "#tb 0: 1/30" not in meta or "#tb 1: 1/48000" not in meta:
        raise ValueError("Reloj de comparación desconocido")
    blocks = [[], []]
    for r in rows:
        if not r.startswith("#"):
            stream, dts, pts, length, size, content = r.split(",")
            blocks[int(stream)].append((int(pts), int(length), dts, size, content))
    return meta, blocks


def repair_scope(proof, repairs, previous):
    """Shorten detailed checks only after one complete, independent screening."""
    if not repairs or not isinstance(previous, str) or not re.fullmatch(r"[0-9a-f]{64}", previous):
        return None
    movie, report = proof
    frames = report["frames"]
    duration = frames / FPS
    folder = f"episode-{previous}-0-{frames}"
    try:
        root = movie.parent.parent
        old = local(root, folder + "/candidate.mp4")
        prior = read(local(root, folder + "/report.json"))
        note, = read(local(root, folder + "/review.json"))
        director = read(local(root, folder + "/director.json"))
        if (movie.name != "candidate.mp4" or movie.is_symlink() or root.name != "reviews"
                or report.get("cut") != "episode" or prior["inputs"] != previous or note.get("scope") or note["version"] != 4
                or note["candidates"] != {"Episode": prior["sha256"]}
                or director["findings"] + note["findings"] != repairs
                or any(prior.get(k) != report.get(k) for k in
                       ("cut", "frames", "width", "height", "voiceSha256", "claimIds", "claimUses", "reviewPolicy"))
                or digest(old) != prior["sha256"] or digest(movie) != report["sha256"]):
            return None
        # Include entrances/exits. Ambiguous or extensive changes get a fresh full screening.
        spans = []
        for f in sorted(repairs, key=lambda x: x["start"]):
            a, b = max(0, f["start"] - 1), min(duration, f["end"] + 1)
            if not 0 <= a < b <= duration:
                return None
            if spans and a <= spans[-1][1]:
                spans[-1][1] = max(spans[-1][1], b)
            else:
                spans.append([a, b])
        if sum(b - a for a, b in spans) >= duration / 2:
            return None
        prev_meta, before = frame_hashes(old, prior["sha256"])
        meta, after = frame_hashes(movie, report["sha256"])
        if prev_meta != meta or len(after[0]) != frames or not after[1]:
            return None
        for left, right, rate in zip(before, after, (FPS, 48000)):
            if len(left) != len(right):
                return None
            for x, y in zip(left, right):
                if x == y:
                    continue
                if x[:3] != y[:3] or not any(a <= y[0]/rate and (y[0]+y[1])/rate <= b for a, b in spans):
                    return None
        return dict(previous=previous, sha256=prior["sha256"], spans=spans)
    except (OSError, RuntimeError, ValueError, KeyError, TypeError, IndexError):
        return None
