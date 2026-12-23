"""Use an intact rehearsal as optional visual context for cover direction."""
import os
import re

from delivery import episode_sources
from media import FPS, ROOT, cached_proof, digest, fingerprint, local, read, run


def _rehearsal(ep, project):
    # Attaching a cover changes the dossier fingerprint without changing the cut.
    # Only a current delivery inventory can establish that equivalence.
    record = {}
    if (project and project.resolve() == project and ep.parent == project.parent / "episodes"
            and (project / "manifest.json").is_file()):
        state = read(local(project, "manifest.json"))
        if state.get("episodeId") == ep.name:
            record = state.get("preview") or {}
    installed = (record.get("status") == "ready" and record.get("episodeId") == ep.name
                 and record["sources"] == episode_sources(ep))
    if installed:
        key, frames, sha = record["inputs"], record["frames"], record["sha256"]
        voice = record["sources"]["source/master.wav"]
    else:
        preview = read(local(ep, "work/preview.json"))
        match = re.fullmatch(r"work/reviews/creative-([0-9a-f]{64})-0-([1-9]\d*)/candidate\.mp4",
                             preview["candidate"])
        if not match or match[1] != fingerprint(ep, ep / "data"):
            return None
        key, frames, sha = match[1], int(match[2]), preview["sha256"]
        voice = digest(local(ep, "source/master.wav"))
    if not re.fullmatch("[0-9a-f]{64}", key) or type(frames) is not int or frames < 1:
        return None
    folder = ep / f"work/reviews/creative-{key}-0-{frames}"
    if (folder.resolve() != folder or local(folder, "candidate.mp4").stat().st_nlink != 1
            or (installed and record["file"] != os.path.relpath(folder / "candidate.mp4", ROOT))):
        return None
    return cached_proof(folder, dict(cut="episode", creative=True, firstFrame=0, frames=frames,
                                     width=1080, height=1920, inputs=key, sha256=sha, voiceSha256=voice))


def _moments(spec, frames):
    """Prefer the cover's evidence, visible changes of state and authored focus events."""
    wanted = set(spec.get("coverEvidence", []))
    scenes = spec.get("sequences") or [dict(startMs=0, endMs=frames * 1000 / FPS)]
    ranked = []
    for scene in scenes:
        start, end = scene["startMs"], scene["endMs"]
        if not 0 <= start < end <= frames * 1000 / FPS:
            continue
        cues = [e for e in spec.get("events", []) if start <= e["atMs"] < end]
        focus = next((e for e in cues if e["id"] == scene.get("focusEvent")), None)
        focus = focus or next((e for e in cues if e.get("critical") or e.get("kind") == "reveal"), None)
        hits = len(wanted.intersection(scene.get("evidence", [])))
        change = bool(scene.get("states"))
        # Sample a settled image, away from a transition or the onset of an action.
        when = (start + end) / 2
        if focus:
            when = focus["atMs"]
        elif cues and change:
            when = (max(e["atMs"] for e in cues) + end) / 2
        elif cues:
            edges = [start, *sorted(e["atMs"] for e in cues), end]
            a, b = next((a, b) for a, b in zip(edges, edges[1:]) if a <= when < b)
            when = (a + b) / 2
        rank = (bool(hits), hits + change, change, bool(focus), bool(cues))
        ranked.append((rank, min(round(when * FPS / 1000), frames - 1)))
    return list(dict.fromkeys(t for _, t in sorted(ranked, key=lambda pair: pair[0], reverse=True)))


def reference_frames(ep, spec, folder, limit, *, project=None):
    """Extract at most two stills, never opening a path supplied as a video in a manifest."""
    images = []
    try:
        if limit < 1 or ep.resolve() != ep or folder.resolve() != folder:
            return []
        proof = _rehearsal(ep, project)
        if not proof:
            return []
        movie, report = proof
        for frame in _moments(spec, report["frames"])[:min(2, limit)]:
            dest = folder / f"ensayo-{frame:06d}.png"
            if dest.exists() or dest.is_symlink():
                continue
            run("ffmpeg", "-nostdin", "-n", "-v", "error", "-protocol_whitelist", "file",
                "-f", "mov", "-ss", frame / FPS, "-i", movie, "-map", "0:v:0",
                "-frames:v", 1, "-vf", "scale=540:960,setsar=1", dest)
            if dest.is_file() and dest.stat().st_size:
                images.append(local(folder, dest.name))
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, AttributeError):
        # A missing, obsolete or interrupted rehearsal must not block the first cover.
        pass
    return images
