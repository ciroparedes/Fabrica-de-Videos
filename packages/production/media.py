"""Compile one authored cut, mix from the immutable clock and measure the encoded proof."""

import hashlib
import json
import math
import os
import shutil
import subprocess
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path

import engines
import python_scene

ROOT = engines.ROOT
ENGINE = engines.ENGINE
SCRIPTS = ENGINE / "scripts"
PYTHON = engines.PYTHON
FPS = 30
REVIEW_POLICY = 4
# Bump for changes to encoding/trim semantics. Editorial or review changes
# invalidate the dossier via source_hashes(), not the encoded picture and mix.
ENCODE_POLICY = 1
# Closed renderer snapshots from before shot3d. Only a pinned, full creative
# proof may match these signatures. Never mix individual hashes across versions.
PRE_SHOTS_TSX = {
    "packages/postproduccion/scripts/compose.mjs": "7913b49da03aa5dc8811f52bd56e319cfe6c57e6c0c26932136d58da9e6ef258",
    "packages/postproduccion/src/Presenter.tsx": "c542ea85117ca591292a83dfecb343170ff8fca78d419c1f74ad354c72859ab4",
    "packages/postproduccion/src/PresenterArt.tsx": "ab9fe9210ac4e7de82a7817b389240acea1fd35ac28119e3db83d65a79e8570b",
}
# The earlier compatibility path used the 235c591 presenter pair with the
# pre-shot3d compositor. Keep the original restrictions on this pair.
LEGACY_PRESENTER_TSX = {
    "packages/postproduccion/scripts/compose.mjs": PRE_SHOTS_TSX["packages/postproduccion/scripts/compose.mjs"],
    "packages/postproduccion/src/Presenter.tsx": "8ba12472a4a3ba635d63dc609d19cd6c6abdd0ef7e52205d2f4f9c122c79b485",
    "packages/postproduccion/src/PresenterArt.tsx": "914f3c1fab3af411d27399399a41380a05564640939cd3fb4247709097e21418",
}
PRE_SHOTS_PYTHON = {
    "packages/production/engines.py": "2a4c2f67885944bbb21f39dec17ab1b5e9663f9983a02c904157e11a5651d5cf",
    "packages/production/python_scene.py": "340cd06f3f3bd7ac611fccb2204dd9bcd5d57910a5a39820ff6c1894b3540c54",
    "packages/postproduccion/scripts/compose_python.py": "d5f3e792ac863c225c1aac749d414ce938273f2b349278a5319b3341f41ddb55",
}
PRE_LUPA_PYTHON = {
    "packages/production/engines.py": PRE_SHOTS_PYTHON["packages/production/engines.py"],
    "packages/production/python_scene.py": "191a5ad51dbcc63f4f13bb48474514f06a8a4baba6ef9d93237df6a72ebfa4d5",
    "packages/postproduccion/scripts/compose_python.py": "2eb81851356cd0587a09f3bfa56425014546b77bda175c54f331556ca3fb9e23",
}


def run(*args):
    job = subprocess.run(list(map(str, args)), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if job.returncode:
        raise RuntimeError(f"{args[0]}: {job.stderr[-2400:]}")
    return job.stdout


def read(path):
    return json.loads(path.read_text())


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as out:
        json.dump(data, out, ensure_ascii=False, indent=2, allow_nan=False)
    os.replace(out.name, path)


def digest(file):
    with file.open("rb") as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
        return h.hexdigest()


def local(root, name):
    file = (root / name).resolve(strict=True)
    if (
        not file.is_file()
        or not file.is_relative_to(root.resolve())
        or file != root.resolve() / name
        or Path(name).is_absolute()
    ):
        raise ValueError(f"Archivo externo o enlace: {name}")
    return file


def probe(file):
    return json.loads(run("ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", file))


def measure(file):
    proc = subprocess.run(
        [
            "ffmpeg",
            "-hide_banner",
            "-nostats",
            "-i",
            file,
            "-vn",
            "-af",
            "loudnorm=print_format=json",
            "-f",
            "null",
            "-",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    levels = json.JSONDecoder().raw_decode(proc.stderr[proc.stderr.rindex("{") :])[0]
    return {"truePeakDbtp": float(levels["input_tp"]), "lufs": float(levels["input_i"])}


def check(file, frames, width=1080, height=1920, *, silent_excerpt=False):
    info = probe(file)
    video, audio = info["streams"]
    if (
        video["codec_name"],
        video["width"],
        video["height"],
        video["avg_frame_rate"],
        int(video["nb_frames"]),
    ) != ("h264", width, height, "30/1", frames):
        raise ValueError("Formato o reloj de imagen incorrecto")
    if (audio["codec_name"], audio["channels"], audio["sample_rate"]) != ("aac", 2, "48000"):
        raise ValueError("Se requiere AAC estéreo 48 kHz")
    if abs(float(audio["duration"]) - frames / FPS) > 1 / FPS or abs(float(audio["start_time"])) > 1 / FPS:
        raise ValueError("Desfase audiovisual")
    levels = measure(file)
    if silent_excerpt and levels["lufs"] == -math.inf and levels["truePeakDbtp"] <= -1:
        peak = levels["truePeakDbtp"]
        return dict(lufs=None, truePeakDbtp=peak if math.isfinite(peak) else None,
                    outsideTarget=False, intentionalSilence=True)
    if not math.isfinite(levels["lufs"]) or levels["truePeakDbtp"] > -1:
        raise ValueError(f"Silencio o pico AAC excesivo. Ajustar pistas añadidas: {levels}")
    levels["outsideTarget"] = not -18 <= levels["lufs"] <= -14
    return levels


def asset(base, name, folder="assets"):
    if not isinstance(name, str) or Path(name).parts[:1] != (folder,):
        raise ValueError(f"Recurso fuera de {folder}")
    return local(base, name)


def effective_clock(ep):
    clock = read(local(ep, "data/voice-clock.json"))
    if (ep / "data/alignment.json").exists():
        aligned = read(local(ep, "data/alignment.json"))
        if (
            aligned.get("verified") is not True
            or aligned["sourceSha256"] != clock["source"]["sha256"]
            or aligned["clockSha256"] != digest(ep / "data/voice-clock.json")
            or [(w["id"], w["text"]) for w in aligned["words"]]
            != [(w["id"], w["text"]) for w in clock["words"]]
        ):
            raise ValueError("Corrección fonética caducada")
        clock.update(words=aligned["words"], segments=aligned["segments"])
    return clock


def meaningful(value):
    return isinstance(value, str) and len(value.split()) >= 2 and len(set(value.strip())) >= 4


def visual_jumps(movie, frames, cues):
    """Suggest close reads of isolated local changes. A cut, flash or smear can be intentional.

    FFmpeg computes absolute luminance differences *before* reducing them to
    9 × 16 tiles. Only 144 bytes per frame reach Python, even for a 1080p master.
    Row zero describes the transition from frame zero to frame one.
    """
    if frames < 3:
        return []
    grid = 9 * 16
    job = subprocess.run(
        [
            "ffmpeg", "-nostdin", "-v", "error", "-i", str(movie), "-an", "-vf",
            "scale=144:256:flags=area,format=gray,tblend=all_mode=difference,scale=9:16:flags=area",
            "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "-",
        ],
        capture_output=True,
    )
    if job.returncode or len(job.stdout) != (frames - 1) * grid:
        raise ValueError("El análisis de continuidad no cubrió el corte. " + job.stderr[-640:].decode(errors="replace"))
    rows = [job.stdout[i:i + grid] for i in range(0, len(job.stdout), grid)]
    # Compare each tile with its two neighbours on either side. This separates
    # one-frame jumps from ordinary travel. Lower the area threshold at authored
    # cues to include fine details such as a short name written on an object.
    scores = []
    # Pad only for the two-frame context. Never posit movement outside the cut.
    rows = [bytes(grid)] * 2 + rows + [bytes(grid)] * 2
    for i in range(2, len(rows) - 2):
        if max(rows[i]) < 32:
            continue
        jump = flash = 0
        for a, b, c, d, e in zip(*rows[i - 2:i + 3]):
            if c < 32:
                continue
            if c >= 3 * max(b, d) and c >= 2 * max(a, e):
                jump += c
            if c >= 4 * b and d >= 4 * e and abs(c - d) <= c / 5 and c >= 2 * a:
                flash += c
        frame = i - 1
        # An object that disappears and immediately returns changes the same
        # tiles twice. A sustained full-frame edit is usually a deliberate cut.
        if flash >= 5 * 32 and flash > 2 * max(sum(rows[i - 1]), sum(rows[i + 2])):
            scores.append((frame, flash))
        elif (
            jump >= (3 if frame in cues else 14) * 32
            and sum(v >= 16 for v in rows[i]) < grid * 0.30
            and 2 * jump >= sum(rows[i - 1]) + sum(rows[i + 1])
        ):
            scores.append((frame, jump))
    # Repeated changes during a single brief gesture need only one close read.
    peaks = []
    for frame, score in scores:
        if peaks and frame - peaks[-1][0] < FPS // 3:
            if score > peaks[-1][1]:
                peaks[-1] = frame, score
        else:
            peaks.append((frame, score))
    return [frame for frame, _ in peaks]


def check_contact(event, frames):
    """A generator may supply homologous surface points in the same space.

    Compare the two points to one another, not to absolute screen coordinates:
    a moving surface or a camera move must not be mistaken for sliding.
    """
    contact = event["contact"]
    label = event["id"]
    if not isinstance(contact, dict) or not isinstance(contact.get("hold", []), list):
        raise ValueError(f"Geometría de contacto inválida en {label}")
    tolerance = contact.get("tolerance")
    if type(tolerance) not in (int, float) or not math.isfinite(tolerance) or tolerance < 0:
        raise ValueError(f"Tolerancia de contacto inválida en {label}")
    first = contact.get("frame")
    if type(first) is not int or abs(first * 1000 - event["atMs"] * FPS) > 1000:
        raise ValueError(f"Contacto de {label} fuera del instante de la acción")
    dimensions = None
    for index, sample in enumerate([contact, *contact.get("hold", [])]):
        if (
            not isinstance(sample, dict)
            or type(sample.get("frame")) is not int
            or sample["frame"] != first + index
            or not 0 <= sample["frame"] < frames
        ):
            raise ValueError(f"Falta un cuadro del apoyo de {label} o queda fuera del corte")
        a, b = sample.get("a"), sample.get("b")
        if (
            not isinstance(a, list) or not isinstance(b, list)
            or len(a) not in (2, 3) or len(a) != len(b)
            or dimensions is not None and len(a) != dimensions
            or not all(type(v) in (int, float) and math.isfinite(v) for v in a + b)
        ):
            raise ValueError(f"Puntos de contacto incompatibles en {label}")
        dimensions = len(a)
        if math.dist(a, b) > tolerance:
            raise ValueError(f"Contacto perdido en {label}, cuadro {sample['frame']}")


def review_points(spec, events, movie, first, last):
    """Times belong to the rendered candidate, including range previews."""
    focus = {s.get("focusEvent") for s in spec.get("sequences", [])}
    points = []
    cues = set()
    critical = set()
    for key, event in events.items():
        at = event["atMs"] - first * 1000 / FPS
        if not 0 <= at < (last - first) * 1000 / FPS:
            continue
        frame = min(round(at * FPS / 1000), last - first - 1)
        cues.add(frame)
        kind = event.get("kind", "change")
        close = kind == "impact" or event.get("critical") is True or "contact" in event
        if close or key in focus or kind in ("transition", "reveal"):
            point = dict(id=key, atMs=round(at), kind=kind)
            if close:
                point["critical"] = True
                critical.add(frame)
            points.append(point)
    if spec["version"] == 2:
        for frame in visual_jumps(movie, last - first, cues):
            if frame not in critical:
                points.append(dict(
                    id=f"jump-{first + frame}", atMs=round(frame * 1000 / FPS),
                    kind="visual-jump", critical=True,
                ))
    return sorted(points, key=lambda p: p["atMs"])


def check_annotations(base, spec, events, words):
    """Check declared anchors, sources and continuity without prescribing the staging."""
    style = read(local(base, "data/style.json"))
    if any(t["role"] == "music" for t in spec.get("tracks", [])) and style.get("musicAllowed") is not True:
        raise ValueError("Este estilo no admite música")
    brief = read(local(base, "data/brief.json"))
    claims = {c["id"] for c in brief.get("evidence", [])}
    states = {}
    for i, scene in enumerate(spec.get("sequences", []), 1):
        start, end = scene["startMs"], scene["endMs"]
        if "wordId" in scene:
            word = words.get(scene["wordId"])
            if not word or word["endMs"] <= start or word["startMs"] >= end:
                raise ValueError(f"Palabra ajena a la secuencia {i}")
        if "focusEvent" in scene:
            ev = events.get(scene["focusEvent"])
            if not ev or not start <= ev["atMs"] < end:
                raise ValueError(f"Evento ajeno a la secuencia {i}")
        ids = scene.get("evidence", [])
        if not isinstance(ids, list) or not set(ids) <= claims:
            raise ValueError(f"Evidencia desconocida en secuencia {i}")
        transitions = scene.get("states", {})
        if not isinstance(transitions, dict):
            raise ValueError("states debe asociar cada objeto con su estado anterior y posterior")
        observed = set()
        for name, change in transitions.items():
            if not isinstance(change, dict):
                raise ValueError(f"Falta el estado de {name}")
            before, after = change.get("before"), change.get("after")
            identity = " ".join(name.casefold().split())
            if (
                not identity
                or identity in observed
                or name != name.strip()
                or not isinstance(before, str)
                or not before.strip()
                or not isinstance(after, str)
                or not after.strip()
                or states.get(identity, before) != before
            ):
                raise ValueError(f"Estado discontinuo de {name} en secuencia {i}")
            observed.add(identity)
            states[identity] = after
    for field in ("publicationEvidence", "coverEvidence"):
        if not isinstance(spec.get(field, []), list) or not set(spec.get(field, [])) <= claims:
            raise ValueError("Fuente desconocida para portada o publicación")


def factual_uses(spec, evidence):
    facts = {c["id"] for c in evidence if c["kind"] == "fact"}
    uses = [{"id": c["id"], "surface": "voice"} for c in evidence if c["id"] in facts and c["scriptQuote"]]
    for i, scene in enumerate(spec.get("sequences", []), 1):
        for claim in sorted(facts.intersection(scene.get("evidence", []))):
            uses.append(dict(id=claim, surface=f"scene-{i}", startMs=scene["startMs"], endMs=scene["endMs"]))
    for key, surface in (("coverEvidence", "cover"), ("publicationEvidence", "copy")):
        uses.extend(dict(id=c, surface=surface) for c in sorted(facts.intersection(spec.get(key, []))))
    return uses


def caption_groups(words, groups, pauses=()):
    """Resolve an authored partition of the effective clock. The voice owns spelling and timing."""
    if not isinstance(groups, list):
        raise ValueError("captionGroups debe ser una lista")
    indices = {word["id"]: i for i, word in enumerate(words)}
    boundaries = sorted({pause["afterWord"] for pause in pauses})
    cues, cursor = [], 0
    for group in groups:
        if (not isinstance(group, dict) or set(group) != {"firstWordId", "lastWordId"}
                or not all(isinstance(value, str) for value in group.values())):
            raise ValueError("Cada grupo de captionGroups requiere solo firstWordId y lastWordId")
        first, last = indices.get(group["firstWordId"]), indices.get(group["lastWordId"])
        if first != cursor or last is None or last < cursor:
            raise ValueError("captionGroups debe seguir las palabras en orden, sin saltos ni solapamientos")
        for stop in [n for n in boundaries if first < n <= last] + [last + 1]:
            parts = words[first:stop]
            cues.append(dict(firstWordId=parts[0]["id"], lastWordId=parts[-1]["id"],
                             words=parts, text=" ".join(w["text"] for w in parts),
                             startMs=parts[0]["startMs"], endMs=parts[-1]["endMs"]))
            first = stop
        cursor = last + 1
    if cursor != len(words):
        raise ValueError("captionGroups debe cubrir todas las palabras del reloj")
    return cues


@dataclass
class StoryMedia:
    """Only the coordinator creates sound and translations for locked pauses."""
    tracks: list = field(default_factory=list)
    subtitles: list = field(default_factory=list)
    drops: list = field(default_factory=list)


def compile_story_media(ep, clock):
    media = StoryMedia()
    pauses = clock.get("pauses", [])
    if not pauses and not (ep / "data/brief.json").is_file():
        return media
    words, duration = clock["words"], clock["source"]["durationMs"]
    reservations = {}
    previous_end = 0
    for pause in pauses:
        start, end, count = (pause.get(k) for k in ("startMs", "endMs", "afterWord"))
        key = pause.get("id")
        if (not isinstance(key, str) or not key or key in reservations
                or any(type(t) is not int for t in (start, end, count))
                or not 0 <= count <= len(words) or not previous_end <= start < end <= duration
                or (count and words[count - 1]["endMs"] > start)
                or (count < len(words) and words[count]["startMs"] < end)):
            raise ValueError("Pausa fuera del reloj o solapada con la locución")
        reservations[key] = pause
        previous_end = end
    # A reused voice can carry silent windows without the original production's footage.
    brief = read(local(ep, "data/brief.json"))
    for beat in brief.get("storyBeats", []):
        if not beat["durationMs"]:
            continue
        key = beat["id"]
        pause = reservations.pop(key, None)
        if (not pause or beat.get("afterWord") != pause["afterWord"]
                or beat["durationMs"] > pause["endMs"] - pause["startMs"]):
            raise ValueError(f"Falta la reserva de voz de {key}")
        start, end = pause["startMs"], pause["endMs"]
        if beat["sound"] == "silence":
            media.drops.append(dict(id=key, startMs=start, endMs=end, fadeMs=0, scope="all-added"))
        if beat["sound"] != "dialogue":
            continue
        source = beat.get("source") or {}
        path = asset(ep, source.get("file"))
        if (path.suffix.lower() not in (".mp4", ".webm") or path.name.lower().startswith(("ciro.", "ciro-", "flow-"))
                or digest(path) != source.get("sha256")):
            raise ValueError(f"Fuente de diálogo inválida o modificada en {key}")
        a, b, total = (source.get(k) for k in ("startMs", "endMs", "durationMs"))
        if (any(type(t) is not int for t in (a, b, total))
                or not 0 <= a < b <= total or b - a > beat["durationMs"]):
            raise ValueError(f"El diálogo excede la fuente o la pausa de {key}")
        media.tracks.append(dict(id="dialogue-" + key, role="dialogue", resourceId=key,
                                 file=str(path), sha256=source["sha256"], startMs=start, endMs=start + b - a,
                                 sourceStartMs=a, sourceEndMs=b))
        cues = beat.get("subtitles")
        if not isinstance(cues, list) or not cues:
            raise ValueError(f"Faltan los subtítulos en español del diálogo {key}")
        cursor = 0
        for cue in cues:
            left, right, text = (cue.get(k) for k in ("startMs", "endMs", "text"))
            if (type(left) is not int or type(right) is not int or not cursor <= left < right <= b - a
                    or not isinstance(text, str) or not text.strip()
                    or math.ceil((start + left) * FPS / 1000) >= math.ceil((start + right) * FPS / 1000)):
                raise ValueError(f"Subtítulo de diálogo inválido o fuera de su recorte en {key}")
            media.subtitles.append(dict(startMs=start + left, endMs=start + right, text=text.strip()))
            cursor = right
    return media


def compile_cut(base, spec, clock):
    """Preserve the original timeline API used by existing episode scripts."""
    duration, events, tracks, _ = _compile_cut(base, spec, clock)
    return duration, events, tracks


def _compile_cut(base, spec, clock, *, story=None):
    if spec.get("version") not in (1, 2) or set(spec) - {
        "version",
        "entry",
        "video",
        "events",
        "tracks",
        "sequences",
        "copy",
        "cover",
        "coverPrompt",
        "coverReferences",
        "ducking",
        "dramaticDrops",
        "silence",
        "publicationEvidence",
        "coverEvidence",
        "presenterCaptions",
        "presenterCuts",
        "presenterOverlay",
        "presenterLayout",
        "captionGroups",
    }:
        raise ValueError("Contrato audiovisual inválido")
    if "presenterCaptions" in spec and (spec["version"] != 2 or type(spec["presenterCaptions"]) is not bool):
        raise ValueError("presenterCaptions debe ser un booleano en la versión 2")
    if "presenterCuts" in spec and (spec["version"] != 2 or not isinstance(spec["presenterCuts"], dict)):
        raise ValueError("presenterCuts debe ser un objeto en la versión 2")
    if "presenterLayout" in spec and (spec["version"] != 2 or not isinstance(spec["presenterLayout"], dict)):
        raise ValueError("presenterLayout debe ser un objeto en la versión 2")
    groups = None
    if "captionGroups" in spec:
        if spec["version"] != 2:
            raise ValueError("captionGroups requiere la versión 2")
        groups = caption_groups(clock["words"], spec["captionGroups"], clock.get("pauses", ()))
    native = engines.python_picture(base, spec)
    if "entry" in spec and native:
        if spec["version"] != 2:
            raise ValueError("El montaje Python requiere versión 2")
        if groups is None:
            pauses = clock.get("pauses", ())
            style = read(local(base, "data/style.json")) if (base / "data/style.json").exists() else {}
            partition = (python_scene.phrase_subtitles if style.get("captionTreatment") in ("lupa", "progressive")
                         else python_scene.subtitles)
            groups = caption_groups(clock["words"], partition(clock["words"], pauses), pauses)
    if "presenterOverlay" in spec:
        layer = spec["presenterOverlay"]
        if spec["version"] != 2 or not (isinstance(layer, bool) or
                isinstance(layer, str) and layer.endswith(".py" if native else ".tsx") and ".." not in Path(layer).parts):
            raise ValueError("presenterOverlay admite un booleano o una capa del mismo motor en scenes en la versión 2")
        if isinstance(layer, str):
            asset(base, layer, "scenes")
    if bool(spec.get("entry")) == bool(spec.get("video")):
        raise ValueError("Indica entry de Python, TSX o video precalculado")
    engines.selected(spec)
    for key, folder in (("entry", "scenes"), ("video", "assets"), ("cover", "assets")):
        if key in spec:
            asset(base, spec[key], folder)
    for field in ("sequences", "events", "tracks"):
        if field in spec and not isinstance(spec[field], list):
            raise ValueError(f"{field} debe ser una lista")
    duration = clock["source"]["durationMs"]
    cursor = 0 if spec.get("sequences") else duration
    for scene in spec.get("sequences", []):
        if (
            not isinstance(scene, dict)
            or type(scene.get("startMs")) is not int
            or scene["startMs"] != cursor
            or type(scene.get("endMs")) is not int
            or scene["endMs"] <= cursor
        ):
            raise ValueError("Secuencias discontinuas o vacías")
        cursor = scene["endMs"]
    if type(cursor) is not int or not 0 < cursor <= duration:
        raise ValueError("La secuencia excede el reloj de voz")
    events = {}
    pending_impacts = set()
    for event in spec.get("events", []):
        if (
            not isinstance(event, dict)
            or not isinstance(event.get("id"), str)
            or not event["id"].strip()
            or event["id"] in events
            or type(event.get("atMs")) is not int
            or not 0 <= event["atMs"] < cursor
            or type(event.get("critical", False)) is not bool
            or type(event.get("silent", False)) is not bool
        ):
            raise ValueError("Evento duplicado, fuera del reloj o con marcas no booleanas")
        if spec["version"] == 2:
            if "contact" in event:
                check_contact(event, math.ceil(cursor * FPS / 1000))
            if event.get("kind") == "impact" and not event.get("silent"):
                pending_impacts.add(event["id"])
        events[event["id"]] = event
    words = {w["id"]: w for w in clock["words"]}
    if spec["version"] == 2:
        check_annotations(base, spec, events, words)

    def at(ref):
        if isinstance(ref, dict):
            point = (
                events[ref["$event"]]["atMs"]
                if "$event" in ref
                else words[ref["wordId"]][ref.get("edge", "start") + "Ms"]
            )
            ref = point + ref.get("offsetMs", 0)
        if not 0 <= ref <= cursor:
            raise ValueError("Tiempo fuera del corte")
        return ref

    story = story if story is not None else compile_story_media(base, clock)
    tracks = list(story.tracks)
    for track in spec.get("tracks", []):
        path = asset(base, track["file"])
        item = {**track, "sha256": digest(path), "file": str(path), "startMs": at(track["startMs"])}
        if track["role"] == "dialogue" or any(item["sha256"] == t["sha256"] or item["id"] == t["id"]
                                               for t in story.tracks):
            raise ValueError("El diálogo se incorpora desde el guion. Evita duplicarlo en tracks.")
        anchor = track["startMs"]
        identity = anchor.get("$event") if isinstance(anchor, dict) else None
        if identity in pending_impacts and track["role"] in ("sfx", "reaction"):
            item["impactAtMs"] = events[identity]["atMs"]
            pending_impacts.remove(identity)
        if "endMs" in item:
            item["endMs"] = at(item["endMs"])
            if item["endMs"] <= item["startMs"]:
                raise ValueError("Pista sin duración")
        if item["startMs"] >= cursor:
            raise ValueError("Pista fuera del corte")
        tracks.append(item)
    if pending_impacts:
        raise ValueError(f"Impacto sin pista anclada al contacto: {', '.join(sorted(pending_impacts))}")
    return cursor, events, tracks, groups


def source_hashes(ep, base):
    native = engines.python_picture(ep, read(local(base, "editorial.json")))
    paths = [
        ep / "data/technical.json",
        ep / "data/voice-clock.json",
        base / "editorial.json",
        Path(__file__),
        Path(__file__).with_name("review.py"),
        Path(__file__).with_name("repair.py"),
        SCRIPTS / "mix.py",
        ENGINE / "requirements.lock",
    ]
    if native:
        paths.extend((SCRIPTS / "compose_python.py", Path(__file__).with_name("python_scene.py"),
                      Path(__file__).with_name("engines.py"), ENGINE / "requirements-extra.lock"))
    else:
        paths.extend((
            SCRIPTS / "compose.mjs",
            SCRIPTS / "runtime.mjs",
            SCRIPTS / "render-browser.sh",
            ENGINE / "src/index.tsx",
            ENGINE / "package-lock.json",
        ))

    if (ep / "assets/shot3d").exists():
        paths.append(Path(__file__).with_name("shot3d.py"))
        if not native:
            paths.append(ENGINE / "src/Shot3D.tsx")
    for group in (
        ep / "assets",
        ep / "creative",
        ep / "scenes",
        ep / "data/script.txt",
        ep / "data/direction.md",
        ep / "data/style.json",
        ep / "data/brief.json",
        ep / "data/style-pack",
        ep / "data/narrative-reference.json",
        ep / "data/alignment.json",
        ep / "data/presenter.json",
        *([] if native else [ENGINE / "src/Presenter.tsx", ENGINE / "src/PresenterArt.tsx"]),
        *([ep / "data/animatic-approval.json"] if base == ep / "data" else []),
    ):
        if group.is_dir():
            if group.is_symlink():
                raise ValueError("Directorio enlazado")
            for p in sorted(group.rglob("*")):
                if p.is_symlink():
                    raise ValueError(f"Enlace inesperado: {p}")
                if p.is_file() and p.name != ".DS_Store" and "__pycache__" not in p.parts:
                    paths.append(p)
        elif group.exists():
            paths.append(group)
    if any(f.is_symlink() for f in paths):
        raise ValueError("Entrada enlazada")
    return [
        (str(f.relative_to(ep) if f.is_relative_to(ep) else f.relative_to(ROOT)), digest(f)) for f in paths
    ]


def dossier_key(sources):
    return hashlib.sha256(json.dumps(sources).encode()).hexdigest()


def fingerprint(ep, base):
    return dossier_key(source_hashes(ep, base))


def checksum(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, allow_nan=False).encode()).hexdigest()


def mix_design(clock, tracks, spec):
    return dict(
        tracks=tracks, words=clock["words"], ducking=spec.get("ducking"),
        dramaticDrops=spec.get("dramaticDrops", []),
    )


def signal_inputs(design):
    # compile_cut resolves all event and word offsets and hashes each track's actual bytes.
    # Moving an identical sound to a new path does not change its signal.
    return {**design, "tracks": [{k: v for k, v in t.items() if k != "file"} for t in design["tracks"]]}


def mix_audio(ep, tmp, voice, clock, tracks, spec, *, timing=None):
    """Reuse one complete, verified mix per episode across visual cuts and preview ranges."""
    design = mix_design(clock, tracks, spec)
    binary = shutil.which("ffmpeg")
    source = clock["source"]
    inputs = dict(
        design=signal_inputs(design),
        voice=source["sha256"], duration=source["durationMs"],
        mixer=digest(SCRIPTS / "mix.py"), dependencies=digest(ENGINE / "requirements.lock"),
        decoder=run(binary, "-version").splitlines()[0],
    )
    key = checksum(inputs)
    directory = ep / "work/mix-cache"
    if directory.resolve() != directory:
        raise ValueError("Caché de mezcla enlazada")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = tmp / "mix.wav"
    try:
        stored = read(local(directory, "mix.json"))
        if stored["inputs"] == key:
            shutil.copyfile(local(directory, "mix.wav"), target)
            # Check the private copy actually used by FFmpeg, even during a concurrent replacement.
            if stored["checksum"] == checksum([key, digest(target), stored["report"]]):
                if timing is not None:
                    timing["mixReused"] = True
                return stored["report"]
    except (OSError, KeyError, ValueError, TypeError):
        # Miss, damaged/partial cache or a previous version. Never reuse incomplete evidence.
        pass
    target.unlink(missing_ok=True)
    save(tmp / "mix.json", design)
    mix = json.loads(run(PYTHON, "-B", SCRIPTS / "mix.py", voice, tmp / "mix.json", target, binary))
    if abs(mix["duration"] * 1000 - source["durationMs"]) > 1 or mix["voiceGain"] != 1:
        raise ValueError("Reloj o ganancia de voz inconsistente")
    if digest(voice) != source["sha256"] or any(digest(Path(t["file"])) != t["sha256"] for t in tracks):
        raise ValueError("Las pistas cambiaron durante la mezcla")
    # Bound disk usage. The metadata is the commit point. Never store cropped intelligibility risks.
    with tempfile.TemporaryDirectory(dir=directory) as staging:
        staged = Path(staging) / "mix.wav"
        shutil.copyfile(target, staged)
        signature = checksum([key, digest(target), mix])
        os.replace(staged, directory / "mix.wav")
        save(directory / "mix.json", dict(inputs=key, report=mix, checksum=signature))
    return mix


def _presenter_cutout(source, directory, row):
    """Keep the 24 fps source origin, even when the edit later trims the shot."""
    first_visible_frame = math.ceil(row["startMs"] * FPS / 1000)
    first = round(first_visible_frame * 24 / FPS)
    last = math.floor(row["endMs"] * 24 / 1000 + .5)
    if first >= last:
        raise ValueError("Faltan fotogramas para el recorte de Ciro")
    staged = directory / "ciro.webm"
    result = json.loads(run(
        "node", SCRIPTS / "cutout-video.mjs", "--in", source, "--out", staged,
        "--start-sec", first / 24, "--end-sec", last / 24, "--tail-pad-sec", 0, "--no-preserve-timeline",
        "--quality", "accurate" if row["mode"] == "full" else "balanced",
        "--manifest-out", directory / "segments.json",
    ))
    if not result.get("ok") or min(result["framesSegmented"], result["framesTotal"]) < last - first:
        raise ValueError("No se pudo recortar la intervención completa")
    # A VP9 alpha tag alone is not sufficient. A failed segmentation can still
    # produce a valid WebM whose frames are completely empty or opaque.
    stats = run("ffmpeg", "-v", "error", "-ss", ((last - first) // 2) / 24, "-c:v", "libvpx-vp9", "-i", staged,
                "-vf", "alphaextract,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=-",
                "-frames:v", 1, "-f", "null", "-")
    alpha = next((line.split("=")[-1] for line in stats.splitlines() if line.startswith("lavfi.signalstats.YAVG=")), 0)
    if not 2 < float(alpha) < 253:
        raise ValueError("Falta transparencia en el recorte")
    return staged


def _prepare_matte(ep, source, source_hash, row, cache_root):
    """Store a pointer in the real episode, leaving installation to the track transaction."""
    # The local cutout tool also skips reserved gaps described by the montage.
    context = "data/upstream-context.json"
    key = checksum([source_hash, row["startMs"], row["endMs"], row["mode"], FPS,
                    digest(local(ep, context)) if (ep / context).exists() else None,
                    digest(SCRIPTS / "cutout-video.mjs"),
                    digest(ROOT / "apps/studio/lib/vision-person-matte.cjs"),
                    digest(ROOT / "apps/studio/scripts/vision-person-matte.swift")])
    cache = cache_root / "work/presenter-mattes"
    work = ep / "work"
    if cache.resolve() != cache or work.resolve() != work:
        raise ValueError("Caché de recortes enlazada")
    index = cache / (key + ".json")
    work.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=work) as folder:
        tmp = Path(folder)
        try:
            meta = read(local(cache, index.name))
            sha = meta["sha256"]
            if isinstance(sha, str) and len(sha) == 64 and meta["checksum"] == checksum([key, sha]):
                name = f"assets/ciro-{sha[:20]}.webm"
                cached = asset(cache_root, name)
                if ep != cache_root:
                    # Verify a private copy. A failed or abandoned edit must not affect the installed cut.
                    cached = shutil.copyfile(cached, tmp / "cached.webm")
                if digest(cached) == sha:
                    if ep != cache_root:
                        os.replace(cached, ep / name)
                    row.update(matte=name, matteSha256=sha)
                    return "reused"
        except (OSError, KeyError, TypeError, ValueError):
            # An index left by interrupted staging cannot be used before its WebM exists.
            pass
        staged = _presenter_cutout(source, tmp, row)
        sha = digest(staged)
        name = f"assets/ciro-{sha[:20]}.webm"
        os.replace(staged, ep / name)
        save(index, dict(sha256=sha, checksum=checksum([key, sha])))
        row.update(matte=name, matteSha256=sha)
    return "segmented"


def prepare_presenter(ep, plan, *, cache_root=None):
    """Finish only available takes, without ever changing the master or its clock."""
    metrics = dict(segmentationMs=0, segmented=0, reused=0, fallbacks=0)
    ready = [a for a in plan["appearances"] if a["status"] in ("ready", "recovered")]
    if not ready:
        return metrics
    source = asset(ep, "assets/ciro.mp4")
    masked = []
    for row in ready:
        row.pop("matte", None)
        row.pop("matteSha256", None)
        if row["mode"] == "full" and row.get("fallbackReason") == "MATTE_UNAVAILABLE":
            row.pop("fallbackReason", None)
        if row["mode"] == "bust" or (row["mode"] == "full" and row.get("integrateBackground") is True):
            masked.append(row)
    if masked or not plan.get("montageSha256"):
        plan["montageSha256"] = digest(source)
    for row in masked:
        started = time.perf_counter()
        try:
            outcome = _prepare_matte(ep, source, plan["montageSha256"], row, cache_root or ep)
            metrics[outcome] += 1
        except (OSError, RuntimeError, KeyError, TypeError, ValueError, IndexError) as exc:
            detail = next((line for line in str(exc).splitlines() if line.startswith("Error:")), str(exc))
            metrics.setdefault("errors", []).append(dict(appearance=row["id"], detail=detail[:500],
                                                         startMs=row["startMs"], endMs=row["endMs"]))
            metrics["fallbacks"] += 1
            row["fallbackReason"] = "MATTE_UNAVAILABLE"
            if row["mode"] == "bust":
                row.update(requestedMode="bust", mode="circle")
        metrics["segmentationMs"] += elapsed(started)
    circles = [a for a in ready if a["mode"] == "circle"]
    if circles:
        try:
            with tempfile.TemporaryDirectory(dir=ep / "work") as folder:
                job = Path(folder) / "circles.json"
                save(job, [dict(startMs=a["startMs"], endMs=a["endMs"]) for a in circles])
                heads = json.loads(run("node", SCRIPTS / "presenter-track.mjs", source, job))
                if not isinstance(heads, list) or len(heads) != len(circles):
                    raise ValueError("Faltan posiciones de seguimiento")
                for row, boxes in zip(circles, heads):
                    row["heads"] = boxes
        except (OSError, RuntimeError, TypeError, ValueError):
            # The original centered portrait is usable on machines without Vision.
            for row in circles:
                row["heads"] = []
    return metrics


def presenter_captions(words, start, end, pauses=()):
    """Group the actual spoken words into short cues, on the absolute, corrected voice clock."""
    cues = []
    boundaries = {pause["afterWord"] for pause in pauses}
    for index, word in enumerate(words):
        a, b = max(start, word["startMs"]), min(end, word["endMs"])
        if a >= b:
            continue
        text = word["text"]
        previous = cues[-1] if cues else None
        if previous and index not in boundaries and a - previous["endMs"] <= 360:
            previous["endMs"] = a
            if len(previous["text"]) + len(text) < 28 and not previous["text"].endswith((".", "?", "!")):
                previous.update(text=previous["text"] + " " + text, endMs=b)
                continue
        cues.append(dict(startMs=a, endMs=b, text=text))
    return cues


def visible_plan(plan, cuts):
    """Edit only the visible range. The source, word IDs and Flow request remain immutable."""
    if not cuts and not any(row.get("syncWindow") for row in plan["appearances"]):
        return plan
    cuts = cuts or {}
    if set(cuts) - {row["id"] for row in plan["appearances"]}:
        raise ValueError("presenterCuts menciona una aparición desconocida")
    rows = []
    for row in plan["appearances"]:
        cut = cuts.get(row["id"], {})
        if (not isinstance(cut, dict) or set(cut) - {"startMs", "endMs"}
                or any(type(v) is not int for v in cut.values())):
            raise ValueError("Corte de presentador inválido")
        start, end = cut.get("startMs", row["startMs"]), cut.get("endMs", row["endMs"])
        if not (row["startMs"] <= start < end <= row["endMs"]
                and math.ceil(start * FPS / 1000) < math.ceil(end * FPS / 1000)):
            raise ValueError("El corte de Ciro debe quedar dentro de su toma")
        safe = row.get("syncWindow", row)
        first, last = max(start, safe["startMs"]), min(end, safe["endMs"])
        if math.ceil(first * FPS / 1000) >= math.ceil(last * FPS / 1000):
            rows.append({**row, **cut, "status": "substituted", "reason": "FLOW_RETIME_LIMIT"})
            continue
        rows.append({**row, "startMs": first, "endMs": last, "takeStartMs": row["startMs"],
                     "takeEndMs": min(row["endMs"], safe["endMs"])})
    return {**plan, "appearances": rows}


def presenter_path(points, duration, *, bust_anchor=None):
    """Absolute voice times; off-canvas positions are valid entrances and exits."""
    if bust_anchor not in (None, "bottom", "scene"):
        raise ValueError("Apoyo de busto desconocido")
    if not isinstance(points, list) or not points:
        raise ValueError("Falta la trayectoria del presentador")
    previous = -1
    for point in points:
        if (not isinstance(point, dict) or set(point) != {"atMs", "x", "y", "scale"}
                or type(point["atMs"]) is not int or not previous < point["atMs"] <= duration
                or any(type(point[k]) not in (int, float) or not math.isfinite(point[k])
                       for k in ("x", "y", "scale")) or point["scale"] <= 0):
            raise ValueError("Trayectoria de Ciro inválida. Usa tiempos crecientes y escala positiva")
        previous = point["atMs"]
    if bust_anchor == "bottom":
        # Both renderers interpolate centre and scale linearly. If every keyframe
        # reaches the bottom edge, the intervening frames do too. Preserve exits.
        return [dict(p, y=max(p["y"], 1920 - 690 * p["scale"] / 2)) for p in points]
    return points


def presenter_props(ep, clock, sources, first, last, plan, *, captions=False, cuts=None,
                    layout=None, foreground=False, groups=None):
    """A pending or substituted window always shows the director's own image."""
    if layout:
        if not plan or set(layout) - {row["id"] for row in plan["appearances"]}:
            raise ValueError("presenterLayout menciona una aparición desconocida")
        for points in layout.values():
            presenter_path(points, clock["source"]["durationMs"])
    if not plan:
        return []
    plan = visible_plan(plan, cuts)
    ready = [row for row in plan["appearances"] if row["status"] in ("ready", "recovered")]
    if not ready or not read(local(ep, "data/brief.json")).get("presenter"):
        return []
    if (plan.get("version") != 1 or plan["voiceSha256"] != clock["source"]["sha256"]
            or plan["durationMs"] != clock["source"]["durationMs"]
            or (plan.get("clockSha256") and plan["clockSha256"] != checksum(clock["words"]))
            or not plan.get("montageSha256") or plan["montageSha256"] != sources.get("assets/ciro.mp4")):
        raise ValueError("La pista de Ciro no coincide con la voz o el montaje")
    appearances = []
    previous = 0
    for row in ready:
        start, end = row["startMs"], row["endMs"]
        if not previous <= start < end <= plan["durationMs"]:
            raise ValueError("Intervenciones de Ciro fuera del reloj o superpuestas")
        previous = end
        if math.ceil(end * FPS / 1000) <= first or math.ceil(start * FPS / 1000) >= last:
            continue
        path = (layout or {}).get(row["id"], row.get("path"))
        # The order of serialized props is part of the original proof.
        keys = ("id", "role", "mode", "side", "startMs", "endMs") if path is None else (
            "id", "role", "mode", "startMs", "endMs")
        item = {key: row[key] for key in keys}
        if row.get("handoff"):
            item["handoff"] = row["handoff"]
        if row.get("takeEndMs", end) != end:
            item["takeEndMs"] = row["takeEndMs"]
        if row["mode"] not in ("full", "circle", "bust"):
            raise ValueError("Modo de Ciro desconocido")
        if path is not None:
            anchor = row.get("bustAnchor") if row["mode"] == "bust" else None
            item["path"] = presenter_path(path, plan["durationMs"], bust_anchor=anchor)
            if foreground:
                item["foreground"] = True
        else:
            # Reproduce the geometry of a legacy plan when no layout was authored.
            lo, hi = {"circle": (.75, 1.35), "bust": (.65, 1), "full": (1, 1)}[row["mode"]]
            item["scale"] = max(lo, min(hi, row.get("scale", 1)))
        if row["mode"] == "full" and row.get("integrateBackground") is True:
            item["integrateBackground"] = True
            if row.get("fallbackReason"):
                item["fallbackReason"] = row["fallbackReason"]
        if row["mode"] == "bust" or (item.get("integrateBackground") and row.get("matte")):
            matte = row["matte"]
            if row.get("takeStartMs", start) != start:
                item["takeStartMs"] = row["takeStartMs"]
            if (not isinstance(matte, str) or not matte.startswith("assets/ciro-") or not sources.get(matte)
                    or sources[matte] != row.get("matteSha256")):
                raise ValueError("Cambió el recorte de Ciro")
            item["matte"] = matte.removeprefix("assets/")
        if row["mode"] == "circle":
            item["heads"] = row.get("heads", [])
        if captions and (row["mode"] == "full" or item.get("foreground")):
            item["captions"] = (presenter_captions(clock["words"], start, end, clock.get("pauses", ())) if groups is None else [
                dict(startMs=max(start, cue["startMs"]), endMs=min(end, cue["endMs"]), text=cue["text"])
                for cue in groups if cue["startMs"] < end and cue["endMs"] > start
            ])
        appearances.append(item)
    return appearances


def presenter_art(ep, sources, clock, events):
    """Share the locked clock and the style's own display face with either foreground."""
    style = read(local(ep, "data/style.json"))
    style.pop("presenterFont", None)
    for font in style.get("fonts") or []:
        name = font.get("file") if isinstance(font, dict) else None
        if not isinstance(name, str) or not name or Path(name).name != name:
            continue
        source = "data/style-pack/fonts/" + name
        if source in sources and sources[source] == font.get("sha256"):
            style["presenterFont"] = "__fonts/" + name
            break
    return dict(style=style, words=clock["words"], events=events)


def scene_props(ep, spec, clock, events, groups, *, story=None):
    """Keep fact identifiers in the dossier, outside the component's props."""
    scenes = spec.get("sequences", [])
    if spec["version"] == 2:
        scenes = [{k: v for k, v in s.items() if k != "evidence"} for s in scenes]
    props = dict(words=clock["words"], events=events, sequences=scenes, style=read(local(ep, "data/style.json")))
    if (ep / "assets/shot3d").exists():
        import shot3d
        props["shots3d"] = shot3d.catalog(ep)
    if groups is not None:
        props["captionGroups"] = groups
    if clock.get("pauses"):
        props["pauses"] = clock["pauses"]
        story = story if story is not None else compile_story_media(ep, clock)
        if story.subtitles:
            props["dialogueSubtitles"] = story.subtitles
    return props


def picture_inputs(sources, spec, props):
    if props is None:
        return sources[str(Path(spec["video"]))]
    # A component can load any public resource, import modules, and iterate
    # events in insertion order. Hash the exact props passed to the renderer.
    cover = spec.get("cover") if spec["version"] == 2 else None
    native = "packages/production/python_scene.py" in sources
    return dict(
        **(dict(renderer=sources["packages/production/python_scene.py"],
                engine=sources["packages/production/engines.py"],
                runtime=engines.versions()) if native else {}),
        **(dict(video=spec["video"]) if native and "video" in spec else {}),
        entry=spec.get("entry"), props=json.dumps(props, allow_nan=False),
        # A Python overlay can provide captions even during an interval without Ciro.
        overlay=spec.get("presenterOverlay") if native or props.get("presenterArt") else None,
        inputs={name: sha for name, sha in sources.items()
                if name.startswith(("assets/", "scenes/", "creative/", "data/style-pack/",
                                    "packages/postproduccion/", "packages/production/shot3d.py")) and name != cover},
    )


def media_key(sources, spec, clock, tracks, props, duration, geometry):
    """Hash the actual picture and sound inputs, independently of review policy."""
    return checksum(dict(
        encoder=ENCODE_POLICY, version=spec["version"], fps=FPS, duration=duration, **geometry,
        voiceDuration=clock["source"]["durationMs"],
        picture=picture_inputs(sources, spec, props), sound=signal_inputs(mix_design(clock, tracks, spec)),
        mixer=sources["packages/postproduccion/scripts/mix.py"],
        dependencies=sources["packages/postproduccion/requirements.lock"],
    ))


def matching_promotion_sources(previous, sources, spec, voice_sha):
    """Check the preview inventory, including files outside the component's props."""
    if not isinstance(previous, dict) or not {"data/brief.json", "data/editorial.json"} <= previous.keys():
        return False
    current = {k: v for k, v in sources.items() if not k.startswith("packages/")}
    current["source/master.wav"] = voice_sha
    # Publication can add evidence, copy and a new cover. media_key still
    # verifies the resulting picture, props, tracks and voice clock in full.
    for key in ("data/brief.json", "data/editorial.json"):
        current[key] = previous[key]
    cover = spec.get("cover")
    if isinstance(cover, str) and cover.startswith("assets/") and cover not in previous:
        current.pop(cover, None)
    return current == previous


def historical_promotion_matches(expected, sources, spec, clock, tracks, props, duration, geometry, directed):
    """Recompute the complete media key, keeping live scene, sound, clock and runtime inputs."""
    if "packages/production/shot3d.py" in sources:
        return False
    if "packages/production/python_scene.py" in sources:
        versions = (PRE_SHOTS_PYTHON, PRE_LUPA_PYTHON)
    elif directed or "captionGroups" in spec or "presenterLayout" in spec:
        versions = (PRE_SHOTS_TSX,)
    else:
        versions = (PRE_SHOTS_TSX, LEGACY_PRESENTER_TSX)
    return any(version.keys() <= sources.keys()
               and media_key(sources | version, spec, clock, tracks, props, duration, geometry) == expected
               for version in versions)


def cached_proof(folder, expected):
    """Only consider complete reports paired with their own intact local MP4."""
    try:
        if folder.resolve(strict=True) != folder:
            return None
        saved = read(local(folder, "report.json"))
        first = expected["firstFrame"]
        if not isinstance(saved, dict):
            return None
        kind = "creative" if saved.get("creative") and expected["cut"] == "episode" else expected["cut"]
        if (
            any(saved.get(k) != v for k, v in expected.items())
            or folder.name != f"{kind}-{saved['inputs']}-{first}-{first + expected['frames']}"
            or saved["checksum"] != checksum({k: v for k, v in saved.items() if k != "checksum"})
            or saved["mix"]["voiceGain"] != 1
        ):
            return None
        movie = local(folder, "candidate.mp4")
        if digest(movie) == saved["sha256"]:
            return movie, saved
    except (OSError, KeyError, TypeError, ValueError, RuntimeError):
        # Partial, old or damaged entries are misses, never approvals.
        return None


def find_proof(cache, expected, required):
    """A promotion is pinned to one specific proof, even on an exact cache hit."""
    if required is not None:
        movie, report = required
        if report.get("mediaKey") != expected["mediaKey"]:
            raise ValueError("Cambió la imagen, el sonido o el reloj del corte. Genera un nuevo corte creativo.")
        if (movie.name != "candidate.mp4" or movie.parent.parent != cache.parent
                or cached_proof(movie.parent, expected) != required):
            raise ValueError("El candidato creativo o su informe cambió o no pertenece al episodio")
        if movie.parent == cache:
            return required
    current = cached_proof(cache, expected)
    if current:
        if required is not None and current[1]["sha256"] != report["sha256"]:
            raise ValueError("El candidato en caché no coincide con el corte creativo")
        return current
    if required is not None:
        return required
    first = expected["firstFrame"]
    for folder in sorted(cache.parent.glob(f"*-{first}-{first + expected['frames']}")):
        if folder != cache and (match := cached_proof(folder, expected)):
            return match
    return None


def elapsed(start):
    return round((time.perf_counter() - start) * 1000)


def ready_picture(info, first, last, width, height, *, for_overlay=False):
    """Require the exact frame count and cadence, allowing MP4 duration rounding within the same frame."""
    if first or len(info["streams"]) != 1:
        return False
    stream = info["streams"][0]
    required = dict(
        codec_type="video", codec_name="h264", codec_tag_string="avc1", pix_fmt="yuv420p",
        field_order="progressive", width=width, height=height, sample_aspect_ratio="1:1",
        r_frame_rate="30/1", avg_frame_rate="30/1", start_pts=0, nb_frames=str(last),
    )
    if for_overlay:
        if "sample_aspect_ratio" not in stream:
            del required["sample_aspect_ratio"]
        if (stream.get("width", 0) >= width and stream.get("height", 0) >= height
                and stream["width"] * height == stream["height"] * width):
            required.update(width=stream["width"], height=stream["height"])
    return (not stream.get("side_data_list") and all(stream.get(k) == v for k, v in required.items())
            and abs(float(stream.get("duration", 0)) * FPS - last) < 0.5)


def stage_asset(source, dest):
    try:
        os.link(source, dest)
    except OSError:
        # Removable volumes need not support hard links.
        shutil.copyfile(source, dest)


def public_assets(ep, tmp, spec, exclude=(), *, stage=False):
    # Keep resources omitted from the picture key out of the browser too.
    assets = ep / "assets"
    omitted = {ep / name for name in exclude}
    if spec["version"] == 2 and "cover" in spec:
        omitted.add(asset(ep, spec["cover"]))
    if not omitted and not stage:
        return assets
    return shutil.copytree(
        assets, tmp / "assets", copy_function=stage_asset,
        ignore=lambda folder, names: [n for n in names if Path(folder) / n in omitted],
    )


def compose(ep, tmp, spec, entry, props, duration, first, last, width, output, *, exclude=(), clean=None, **options):
    art = props.get("presenterArt")
    layer = spec.get("presenterOverlay")
    if art and isinstance(layer, str):
        options["overlayEntry"] = str(asset(ep, layer, "scenes"))
    font = art and art["style"].get("presenterFont")
    # Sparse stock overlays read only the presenter, mattes and (for transparent shots)
    # the base. A custom component may refer to any public episode asset.
    if "baseFrames" in props and "overlayEntry" not in options:
        assets = tmp / "assets"
        assets.mkdir()
        files = {"ciro.mp4", *(a["matte"] for a in props["presenter"] if a.get("matte"))}
        if props["baseFrames"] and props.get("baseVideo"):
            files.add(props["baseVideo"])
        for name in files:
            src = asset(ep, "assets/" + name)
            dest = assets / src.relative_to((ep / "assets").resolve())
            dest.parent.mkdir(parents=True, exist_ok=True)
            stage_asset(src, dest)
    else:
        assets = public_assets(ep, tmp, spec, exclude, stage=bool(font or clean))
    if font:
        (assets / "__fonts").mkdir()
        stage_asset(local(ep, "data/style-pack/fonts/" + Path(font).name), assets / font)
    if clean:
        (assets / "__frames").mkdir()
        for n in props["baseFrames"]:
            stage_asset(local(clean, f"{n}.png"), assets / "__frames" / f"{n}.png")
    job = tmp / "job.json"
    save(job, dict(entry=str(entry), assets=str(assets), duration=math.ceil(duration * FPS / 1000),
                   scale=width / 1080, range=[first, last - 1], props=props, **options))
    run("node", SCRIPTS / "compose.mjs", job, output)


def _frame_digest(folder, count):
    return checksum([digest(local(folder, f"{n}.png")) for n in range(count)])


def clean_base(ep, sources, spec, props, duration, *, create):
    """One lossless background per episode. Only the coordinator owns the presenter layer."""
    cache = ep / "work/base-cache"
    if cache.resolve() != cache:
        raise ValueError("Caché de imagen enlazada")
    if not create and not cache.exists():
        return None, False
    frames = math.ceil(duration * FPS / 1000)
    picture = picture_inputs(sources, spec, props)
    overlay = {name for name, sha in picture["inputs"].items()
               if name == "assets/ciro.mp4" or name == f"assets/ciro-{sha[:20]}.webm"}
    for name in overlay:
        del picture["inputs"][name]
    key = checksum(dict(picture=picture, frames=frames, fps=FPS, width=1080, height=1920,
                        renderer=sources["packages/production/media.py"]))
    try:
        meta = read(local(cache, "base.json"))
        if meta["key"] == key and meta["checksum"] == checksum([key, _frame_digest(cache, frames)]):
            return cache, True
    except (OSError, KeyError, TypeError, ValueError):
        pass
    if not create:
        return None, False
    cache.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cache.parent) as folder:
        tmp = Path(folder)
        clean = tmp / "clean"
        clean.mkdir()
        compose(ep, tmp, spec, local(ep, spec["entry"]), props, duration, 0, frames, 1080, clean,
                exclude=overlay, frames=None)
        signature = checksum([key, _frame_digest(clean, frames)])
        if dict(source_hashes(ep, ep / "data")) != sources:
            raise ValueError("La escena cambió al preparar la imagen base")
        save(clean / "base.json", dict(key=key, checksum=signature))
        if cache.exists():
            os.replace(cache, tmp / "old")
        os.replace(clean, cache)
    return cache, False


def prerender_base(ep):
    """Overlap a pending Flow job with rendering the author's clean background."""
    started = time.perf_counter()
    ep = ep.resolve(strict=True)
    spec = read(local(ep, "data/editorial.json"))
    if spec.get("version") != 2 or "entry" not in spec or not read(local(ep, "data/brief.json")).get("presenter"):
        return dict(renderMs=0, cached=False, skipped=True)
    sources = dict(source_hashes(ep, ep / "data"))
    clock = effective_clock(ep)
    story = compile_story_media(ep, clock)
    duration, events, _, groups = _compile_cut(ep, spec, clock, story=story)
    if (ep / "assets/shot3d").exists():
        import shot3d
        shot3d.validate_shots(ep, sources, width=1080, frames=math.ceil(duration * FPS / 1000))
    if duration != clock["source"]["durationMs"] or digest(local(ep, "source/master.wav")) != clock["source"]["sha256"]:
        raise ValueError("La imagen base no coincide con la locución")
    props = scene_props(ep, spec, clock, events, groups, story=story)
    timings = {}
    if engines.python_picture(ep, spec):
        _, cached = python_scene.background(ep, sources, spec, props, duration, create=True, timing=timings)
    else:
        _, cached = clean_base(ep, sources, spec, props, duration, create=True)
    return dict(renderMs=elapsed(started), cached=cached, skipped=False, **timings)


def presenter_frames(appearances):
    """Only opaque full shots can omit the visual scene underneath Ciro."""
    windows, selected, background = [], [], []
    for row in appearances:
        frames = range(math.ceil(row["startMs"] * FPS / 1000), math.ceil(row["endMs"] * FPS / 1000))
        windows.append(frames)
        selected.extend(frames)
        # A transformed full take can expose the scene behind it, too.
        transformed = any((p["x"], p["y"], p["scale"]) != (540, 960, 1) for p in row.get("path", []))
        if row["mode"] != "full" or row.get("matte") or transformed:
            background.extend(frames)
    return windows, selected, background


def overlay_picture(ep, tmp, spec, clean, props, duration, count):
    """Render only the exact visible frames, then encode once from the complete PNG sequence."""
    frames = tmp / "frames"
    frames.mkdir()
    _, selected, background = presenter_frames(props.get("presenter", []))
    if selected:
        compose(ep, tmp, spec, ENGINE / "src/Presenter.tsx", dict(props, baseFrames=background),
                duration, 0, count, 1080, frames, clean=clean, frames=selected)
    for n in set(range(count)).difference(selected):
        stage_asset(local(clean, f"{n}.png"), frames / f"{n}.png")
    picture = tmp / "picture.mp4"
    run("ffmpeg", "-v", "error", "-framerate", FPS, "-start_number", 0, "-i", frames / "%d.png",
        "-an", "-vf", "setsar=1", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", 15, picture)
    return picture


def overlay_video(ep, tmp, spec, source, props, duration, count, width, output, selection):
    """Keep the base in FFmpeg and only ask Remotion for visible presenter frames."""
    frames = tmp / "takes"
    frames.mkdir()
    windows, selected, background = selection
    compose(ep, tmp, spec, ENGINE / "src/Presenter.tsx", dict(props, baseFrames=background),
            duration, 0, count, width, frames, frames=selected)

    # image2 expects consecutive file numbers. Restore the absolute presentation
    # times at each gap, without repeating a presenter frame through the gap.
    for index, n in enumerate(selected):
        frame = local(frames, f"{n}.png")
        if n != index:
            frame.rename(frames / f"{index}.png")
    offsets, visible = ["N"], []
    previous = index = 0
    for window in windows:
        a, b = window.start, window.stop
        if a > previous:
            offsets.append(f"{a - previous}*gte(N,{index})")
        visible.append(f"between(n,{a},{b - 1})")
        index += b - a
        previous = b
    graph = (f"[1:v]settb=1/{FPS},setpts='{'+'.join(offsets)}'[shots];"
             f"[0:v]scale={width}:{width * 16 // 9},setsar=1[base];"
             f"[base][shots]overlay=enable='{'+'.join(visible)}':eof_action=pass")
    run("ffmpeg", "-v", "error", "-i", source, "-framerate", FPS, "-start_number", 0, "-i", frames / "%d.png",
        "-filter_complex", graph, "-an", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast",
        "-crf", 15, output)


def validate_video(info, version, duration, width, height):
    """Both compositors need the same frame geometry and full-length source."""
    if version == 2:
        video = next((s for s in info["streams"] if s["codec_type"] == "video"), {})
        if (video.get("width", 0) < width or video.get("height", 0) < height
                or video["width"] * 16 != video["height"] * 9
                or video.get("avg_frame_rate") != f"{FPS}/1"
                or abs(int(video.get("nb_frames", 0)) - math.ceil(duration * FPS / 1000)) > 1):
            raise ValueError(
                f"Se requiere una imagen 9:16 original de al menos {width} × {height}, {FPS} FPS y duración completa"
            )
    if abs(float(info["format"]["duration"]) * 1000 - duration) > 1000 / FPS:
        raise ValueError("El generador alteró la duración solicitada")


def render_picture(ep, tmp, spec, props, duration, first, last, width, height, *, timing=None):
    picture = tmp / "picture.mp4"
    if "video" in spec:
        source = asset(ep, spec["video"])
        info = probe(source)
        validate_video(info, spec["version"], duration, width, height)
        if ready_picture(info, first, last, width, height, for_overlay=props is not None):
            if props is None:
                return source
            selection = presenter_frames(props.get("presenter", []))
            visible = len(selection[1])
            if spec["version"] == 2 and 0 < visible < last and not props.get("dialogueSubtitles"):
                try:
                    with tempfile.TemporaryDirectory(dir=tmp) as folder:
                        staging = Path(folder)
                        overlay_video(ep, staging, spec, source, props, duration, last, width, picture, selection)
                    if timing is not None:
                        timing["presenterFrames"] = visible
                    return picture
                except (OSError, RuntimeError, ValueError):
                    # An unsupported sparse job must not discard a usable full composition.
                    picture.unlink(missing_ok=True)
                    if timing is not None:
                        timing["presenterFallback"] = True
    if props is not None:
        entry = local(ep, spec["entry"]) if "entry" in spec else ENGINE / "src/Presenter.tsx"
        compose(ep, tmp, spec, entry, props, duration, first, last, width, picture)
    else:
        run(
            "ffmpeg",
            "-v",
            "error",
            "-i",
            source,
            "-an",
            "-vf",
            f"fps=30,trim=start_frame={first}:end_frame={last},setpts=PTS-STARTPTS,scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,setsar=1",
            "-pix_fmt",
            "yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "15",
            picture,
        )
    return picture


def mux(picture, sound, pending, first, last):
    run(
        "ffmpeg",
        "-v",
        "error",
        "-i",
        picture,
        "-i",
        sound,
        "-map",
        "0:v",
        "-map",
        "1:a",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-af",
        f"atrim=start_sample={first * 1600}:end_sample={last * 1600},asetpts=PTS-STARTPTS",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "256k",
        "-movflags",
        "+faststart",
        pending,
    )


def render(ep, cut="episode", interval=None, *, reuse_proof=None, creative=False, cache_stats=None,
           promotion_sources=None, still_frames=None):
    started = time.perf_counter()
    ep = ep.resolve(strict=True)
    # An excerpt uses the author's full scene and absolute clock, but must never
    # replace a full-resolution proof, even when the selected range spans the film.
    excerpt = cut == "excerpt"
    if excerpt and (not creative or interval is None or reuse_proof is not None):
        raise ValueError("Un fragmento del montaje requiere un intervalo de ensayo creativo")
    if cut not in ("episode", "animatic", "experiment", "excerpt") or creative and cut not in ("episode", "excerpt"):
        raise ValueError("Corte desconocido")
    base = ep / "data" if cut == "episode" or excerpt else ep / "work" / cut
    width, height = (1080, 1920) if cut == "episode" else (540, 960)
    clock = effective_clock(ep)
    voice = local(ep, "source/master.wav")
    if digest(voice) != clock["source"]["sha256"]:
        raise ValueError("La voz cambió")
    if base.resolve() != base:
        raise ValueError("Directorio de producción enlazado")
    spec = read(local(base, "editorial.json"))
    native = engines.python_picture(ep, spec)
    cache_excerpts = False
    if base == ep / "data" and (ep / "work/engine.json").exists():
        pin = read(local(ep, "work/engine.json"))
        engines.ensure_edit(ep, pin["requested"], create=False)
        cache_excerpts = (excerpt and native and type(pin.get("previewCache")) is int
                          and pin["previewCache"] == 1 and os.environ.get("FABRICA_PREVIEW_CACHE") != "0")
    story = compile_story_media(ep, clock)
    if story.drops:
        spec = dict(spec, dramaticDrops=spec.get("dramaticDrops", []) + story.drops)
    duration, events, tracks, groups = _compile_cut(ep, spec, clock, story=story)
    if cut != "experiment" and duration != clock["source"]["durationMs"]:
        raise ValueError("El episodio debe cubrir toda la voz")
    start, end = interval or (0, duration)
    if not 0 <= start < end <= duration:
        raise ValueError("Intervalo de revisión inválido")
    first, last = math.ceil(start * FPS / 1000), math.ceil(end * FPS / 1000)
    if first >= last:
        raise ValueError("El intervalo no contiene fotogramas")
    sources = source_hashes(ep, base)
    if (ep / "assets/shot3d").exists():
        import shot3d
        shot3d.validate_shots(ep, dict(sources), width=width,
                              frames=math.ceil(clock["source"]["durationMs"] * FPS / 1000))
    key = dossier_key(sources)
    kind = "creative" if creative and not excerpt else cut
    folder = ep / "work/reviews"
    cache = folder / f"{kind}-{key}-{first}-{last}"
    if cache.resolve() != cache:
        raise ValueError("Caché enlazada")
    geometry = dict(cut=cut, width=width, height=height, firstFrame=first, frames=last - first,
                    voiceSha256=clock["source"]["sha256"])
    inventory = dict(sources)
    base_props = scene_props(ep, spec, clock, events, groups, story=story) if "entry" in spec else None
    plan = read(local(ep, "data/presenter.json")) if "data/presenter.json" in inventory else {}
    directed = spec["version"] == 2 and any("path" in a for a in plan.get("appearances", []))
    default_art = spec["version"] == 2 and not directed and plan.get("fullArt", False)
    art = spec.get("presenterOverlay", default_art)
    default_captions = bool(art) or (directed and "presenterOverlay" not in spec)
    appearances = presenter_props(ep, clock, inventory, first, last, plan,
                                  captions=spec.get("presenterCaptions", default_captions),
                                  cuts=spec.get("presenterCuts"), layout=spec.get("presenterLayout"),
                                  foreground=isinstance(art, str), groups=groups)
    props = base_props
    if props is None and (story.subtitles or appearances):
        props = dict(baseVideo=spec["video"].removeprefix("assets/"))
        if story.subtitles:
            props["dialogueSubtitles"] = story.subtitles
    if appearances:
        props = dict(props, presenter=appearances)
        if art and any(a["mode"] == "full" or a.get("foreground") for a in appearances):
            props["presenterArt"] = presenter_art(ep, inventory, clock, events)
            if groups is not None:
                props["presenterArt"]["captionGroups"] = groups
    if native and "video" in spec:
        validate_video(probe(asset(ep, spec["video"])), spec["version"], duration, width, height)
        props = {**scene_props(ep, spec, clock, events, groups, story=story), **(props or {}),
                 "embeddedCaptions": True}
    if still_frames is not None:
        if not native:
            raise ValueError("Las muestras de fotogramas requieren el compositor Python.")
        folder.mkdir(exist_ok=True, parents=True)
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            return python_scene.stills(ep, Path(tmp), spec, props, duration, first, last,
                                       min(540, width), still_frames, key)
    signature = media_key(inventory, spec, clock, tracks, props, duration, geometry)
    if (reuse_proof is not None and not creative and cut == "episode" and interval is None
            and props is not None and spec["version"] == 2 and reuse_proof[1].get("creative") is True
            and reuse_proof[1].get("mediaKey") != signature
            and matching_promotion_sources(promotion_sources, inventory, spec, geometry["voiceSha256"])
            and historical_promotion_matches(reuse_proof[1].get("mediaKey"), inventory, spec, clock,
                                             tracks, props, duration, geometry, directed)):
        # Keep the original mediaKey. find_proof still checks the required
        # candidate, sealed report, exact signature and geometry before copying.
        signature = reuse_proof[1]["mediaKey"]
    expected = dict(**geometry, mediaKey=signature)
    timing = dict(renderMs=0, mixMs=0, muxMs=0)
    if native:
        timing.update(drawMs=0, overlayMs=0, encodeMs=0)
    now = time.perf_counter()
    prior = find_proof(cache, expected, reuse_proof)
    if (reuse_proof is None and kind == "episode" and props is not None and cache.exists()
            and (not prior or prior[0].parent != cache)):
        # A later manual preview has the same dossier path as the promoted
        # proof, but a different renderer. Never replace a reviewed candidate.
        promoted = cached_proof(cache, dict(**geometry, mediaReused=True))
        if promoted and promoted[1].get("mediaKey") != signature:
            cache = folder / "preview" / cache.name
            if cache.resolve() != cache:
                raise ValueError("Caché enlazada")
            prior = cached_proof(cache, expected) or prior
    cache_hit = bool(prior and prior[0].parent == cache and prior[1].get("reviewPolicy") == REVIEW_POLICY)
    if cache_stats is not None:
        # An exact hit returns an existing, sealed report. Keep metrics for
        # the current invocation separate from its original encoding costs.
        cache_stats.update(cacheHit=cache_hit, mediaReused=bool(prior))
    if cache_hit:
        return prior
    cache.mkdir(exist_ok=True, parents=True)
    candidate = cache / "candidate.mp4"
    with tempfile.TemporaryDirectory(dir=cache) as tmp:
        tmp = Path(tmp)
        pending = tmp / "proof.mp4"
        preview = None
        if prior:
            shutil.copyfile(prior[0], pending)
            if digest(pending) != prior[1]["sha256"]:
                raise ValueError("El candidato cambió durante la copia")
            mix = prior[1]["mix"]
        timing["cacheMs"] = elapsed(now)
        if not prior:
            now = time.perf_counter()
            clean = None
            if (not native and base_props and spec["version"] == 2 and cut == "episode" and interval is None
                    and "data/presenter.json" in inventory and read(local(ep, "data/brief.json")).get("presenter")):
                missing = any(row["status"] == "substituted" for row in plan["appearances"])
                # Keep a reusable background if any take is missing. A healthy
                # first run with Flow already done stays a single direct render.
                clean, timing["baseReused"] = clean_base(ep, inventory, spec, base_props, duration, create=missing)
            if native:
                if cache_excerpts:
                    preview = python_scene.PreviewCache(ep, tmp)
                picture = python_scene.picture(ep, inventory, spec, props, duration, first, last, width,
                                               base_props, timing, full=cut == "episode" and interval is None,
                                               preview=preview)
            elif clean:
                picture = overlay_picture(ep, tmp, spec, clean, props, duration, last)
            else:
                picture = render_picture(ep, tmp, spec, props, duration, first, last, width, height, timing=timing)
            timing["renderMs"] = elapsed(now)
            now = time.perf_counter()
            mix = mix_audio(ep, tmp, voice, clock, tracks, spec, timing=timing)
            timing["mixMs"] = elapsed(now)
            now = time.perf_counter()
            mux(picture, tmp / "mix.wav", pending, first, last)
            timing["muxMs"] = elapsed(now)
        now = time.perf_counter()
        silent_excerpt = interval is not None and any(
            p["startMs"] <= start and end <= p["endMs"] for p in story.drops
        )
        metrics = check(pending, last - first, width, height, silent_excerpt=silent_excerpt)
        points = [] if creative else review_points(spec, events, pending, first, last)
        timing["checkMs"] = elapsed(now)
        intelligence = mix["intelligibility"]
        if not prior and interval and "risks" in intelligence:
            lo, hi = first * 1000 / FPS, last * 1000 / FPS
            intelligence["risks"] = [
                dict(r, startMs=max(r["startMs"], lo) - lo, endMs=min(r["endMs"], hi) - lo)
                for r in intelligence["risks"]
                if r["endMs"] > lo and r["startMs"] < hi
            ]
        if fingerprint(ep, base) != key or digest(voice) != clock["source"]["sha256"]:
            raise ValueError("Entradas modificadas durante la revisión")
        claim_ids = {claim for s in spec.get("sequences", []) for claim in s.get("evidence", [])}
        claim_ids.update(spec.get("coverEvidence", []))
        claim_ids.update(spec.get("publicationEvidence", []))
        uses = factual_uses(spec, read(ep / "data/brief.json").get("evidence", [])) if spec["version"] == 2 else []
        claim_ids.update(item["id"] for item in uses)
        result = dict(
            **expected,
            inputs=key,
            sha256=prior[1]["sha256"] if prior else digest(pending),
            reviewPolicy=REVIEW_POLICY,
            creative=creative,
            mediaReused=bool(prior),
            engine=engines.selected(spec),
            compositor="python" if native else ("remotion" if props else "ffmpeg"),
            timings=dict(**timing, totalMs=elapsed(started)),
            claimIds=sorted(claim_ids),
            claimUses=uses,
            points=points,
            **metrics,
            mix=mix,
        )
        result["checksum"] = checksum(result)
        os.replace(pending, candidate)
        save(cache / "report.json", result)
        if preview is not None:
            preview.commit()
        return candidate, result


if __name__ == "__main__":
    import sys

    episode = Path(sys.argv[1]).resolve(strict=True)
    interval = tuple(map(int, sys.argv[3].split(":"))) if len(sys.argv) > 3 and sys.argv[3] else None
    frames = [int(x) for x in sys.argv[4].split(",")] if len(sys.argv) > 4 and sys.argv[4] else None
    file, report = render(episode, sys.argv[2] if len(sys.argv) > 2 else "episode", interval, still_frames=frames)
    print(json.dumps({"preview": str(file), **(report if frames is not None else
                     {"sha256": report["sha256"], "audio": report["lufs"]})}))
