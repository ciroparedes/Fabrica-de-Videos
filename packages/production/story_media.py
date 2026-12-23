"""Carry selected documentary material from research into the same editable production."""
import hashlib
import json
import os
import re
from pathlib import Path

from media import digest, local, probe


def seal_sources(brief, folder, views):
    """Measure the bytes actually read by the author. Discard unselected downloads on delivery."""
    measured = {}
    for beat in brief.get("storyBeats", []):
        if not isinstance(beat, dict):
            raise ValueError("Cada momento debe ser un objeto")
        source = beat.get("source")
        if not source:
            continue
        name = source.get("file", "")
        if not re.fullmatch(r"assets/[A-Za-z0-9_-]+\.(mp4|webm|jpg|jpeg|png|webp)", name):
            raise ValueError(f"Recurso fuera de las fuentes del encargo: {name}")
        if name not in measured:
            file = local(folder, Path(name).name)
            if file.name.lower().startswith(("final.", "ciro.", "ciro-", "flow-")) or file.stat().st_nlink != 1:
                raise ValueError("Usa solo copias propias para investigación")
            sha = digest(file)
            data = probe(file)
            streams = {s.get("codec_type") for s in data["streams"]}
            if "video" not in streams:
                raise ValueError(f"No hay imagen en {name}")
            movie = file.suffix in (".mp4", ".webm")
            total = round(float(data["format"]["duration"]) * 1000) if movie else None
            measured[name] = sha, total, "audio" in streams
        sha, total, audio = measured[name]
        source["sha256"] = sha
        if total is None:
            continue
        source["durationMs"] = total
        start, end = source["startMs"], source["endMs"]
        if not 0 <= start < end <= total:
            raise ValueError(f"Recorte fuera de {name} ({total} ms)")
        receipts = [v for v in views if v.get("sha256") == sha and
                    v["start"] * 1000 < end and v["end"] * 1000 > start]
        if not any(v.get("frames") for v in receipts):
            raise ValueError(f"Observa el pasaje de {name} en Video Understanding antes de usarlo.")
        if beat.get("sound") == "dialogue":
            heard = start
            for v in sorted(receipts, key=lambda v: v["start"]):
                if v.get("audio") and v["start"] * 1000 <= heard + 40:
                    heard = max(heard, v["end"] * 1000)
            if not audio or heard < end - 40:
                raise ValueError(f"Escucha la orden completa en {name} ({start}–{end} ms) antes de citarla.")


def install_sources(project, ep, brief, locked):
    for beat in brief.get("storyBeats", []):
        source = beat.get("source")
        if not source:
            continue
        name = source["file"]
        dest = ep / name
        if dest.parent != ep / "assets" or dest.resolve() != dest:
            raise ValueError("Destino audiovisual no autorizado")
        if not dest.exists():
            file = local(project, "work/sources/" + dest.name)
            if file.stat().st_nlink != 1 or digest(file) != source["sha256"]:
                raise ValueError(f"Cambió la fuente {name}")
            os.replace(file, dest)
        if digest(local(ep, name)) != source["sha256"]:
            raise ValueError(f"El montaje perdió la fuente original {name}")
        locked[name] = source["sha256"]


def check_reservations(brief, clock):
    rows = [[b["id"], b["afterWord"], b["durationMs"]] for b in brief.get("storyBeats", []) if b["durationMs"]]
    encoded = json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode()
    expected = hashlib.sha256(encoded).hexdigest() if rows else None
    windows = clock.get("pauses", [])
    if clock.get("pausePlanSha256") != expected or len(windows) != len(rows):
        raise ValueError("Las pausas de la grabación no corresponden al guion guardado")
    previous = 0
    for (key, boundary, duration), slot in zip(rows, windows):
        if (slot["id"] != key or slot["afterWord"] != boundary or
                not previous <= slot["startMs"] <= slot["endMs"] - duration or
                slot["endMs"] > clock["source"]["durationMs"]):
            raise ValueError(f"Reserva audiovisual inválida: {key}")
        previous = slot["endMs"]
