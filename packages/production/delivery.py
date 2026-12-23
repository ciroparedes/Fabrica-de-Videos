"""Install a complete MP4 atomically. Keep the working copy for playback and future edits."""

import os
import re
import shutil
import tempfile
from contextlib import contextmanager
from pathlib import Path

from media import ROOT, digest, dossier_key, local, read, save, source_hashes, visible_plan
from presenter import summarize as summarize_presenter

OUTPUT_FILES = {"video": "final.mp4", "cover": "portada-tiktok.png", "description": "descripcion.txt"}


def workflow_result(project, ep, result):
    """Keep the same public files on first delivery and resume, apart from workflow diagnostics."""
    release_scratch(project, ep, result)
    files = {}
    pending = (result.get("tiktok") or {}).get("pending", [])
    if result.get("status") == "ready":
        for key, name in OUTPUT_FILES.items():
            path = ep / "output" / name
            if name not in pending and path.resolve() == path and path.is_file() and path.stat().st_size:
                files[key] = os.path.relpath(path, ROOT)
    return dict(ok=True, projectId=project.name, episodeId=ep.name, delivery=dict(result, files=files))


def episode_sources(ep, *, expected=None):
    inventory = source_hashes(ep, ep / "data")
    if expected is not None and dossier_key(inventory) != expected:
        raise ValueError("El montaje cambió antes de guardar el video")
    sources = {k: v for k, v in inventory if not k.startswith("packages/")}
    sources["source/master.wav"] = digest(local(ep, "source/master.wav"))
    return sources


def candidate(ep, record, *, current=True):
    if (record.get("status") != "ready" or record.get("episodeId") != ep.name
            or not re.fullmatch("[a-f0-9]{64}", record.get("inputs", ""))
            or type(record.get("frames")) is not int or record["frames"] <= 0):
        raise ValueError("Falta un corte creativo vigente")
    folder = f"work/reviews/creative-{record['inputs']}-0-{record['frames']}"
    movie = local(ep, folder + "/candidate.mp4")
    report = read(local(ep, folder + "/report.json"))
    if (record["file"] != os.path.relpath(movie, ROOT) or report["cut"] != "episode"
            or (report["width"], report["height"]) != (1080, 1920)
            or any(record[k] != report[k] for k in ("inputs", "sha256", "frames"))
            or digest(movie) != record["sha256"]):
        raise ValueError("El archivo ya no corresponde al corte presentado")
    if current and record["sources"] != episode_sources(ep):
        raise ValueError("Las fuentes del corte cambiaron. Recupera la versión original.")
    return movie, report


def archive_preview(state):
    old = state.pop("preview", None)
    if old:
        old.pop("finalFile", None)
        state.setdefault("previewHistory", []).append(old)


@contextmanager
def replace_presenter(ep, stage):
    """Only promote the staged layer if rendering and the atomic delivery both succeed."""
    changed = []
    try:
        context = stage / "data/upstream-context.json"
        items = [*sorted((stage / "assets").iterdir()), stage / "work/flow.json", stage / "data/presenter.json"]
        if context.is_file():
            items.append(context)
        for item in items:
            name = str(item.relative_to(stage))
            if not re.fullmatch(r"assets/ciro(?:\.mp4|-[a-f0-9]{20}\.webm)|work/flow\.json|data/(?:presenter|upstream-context)\.json", name):
                raise ValueError("Recurso inesperado en la pista de Ciro")
            dest = ep / name
            if dest.resolve() != dest or (dest.exists() and not dest.is_file()):
                raise ValueError("Ruta de la pista de Ciro inválida")
            backup = stage / ("old-" + item.name)
            if dest.exists():
                os.replace(dest, backup)
            changed.append((dest, backup))
            os.replace(local(stage, name), dest)
        yield
    except BaseException:
        for dest, backup in reversed(changed):
            if backup.exists():
                os.replace(backup, dest)
            else:
                dest.unlink(missing_ok=True)
        raise


def install(ep, manifest, state, proof, tmp, extras=()):
    """Commit all files or restore the previous edition, without reading the final."""
    movie, report = proof
    output = ep / "output"
    if output.resolve() != output:
        raise ValueError("El directorio de entrega está enlazado")
    output.mkdir(exist_ok=True)
    pending = tmp / "delivery.mp4"
    shutil.copyfile(movie, pending)
    if digest(pending) != report["sha256"]:
        raise ValueError("Falló la copia del candidato")
    changes = {(ep / "work" if n == "render.json" else output) / n: tmp / n for n in extras}
    changes[output / "final.mp4"] = pending
    with replace_files(tmp, changes):
        save(manifest, state)


@contextmanager
def replace_files(tmp, changes):
    changed = []
    try:
        for i, (dest, source) in enumerate(changes.items()):
            old = tmp / f"backup-{i}"
            if dest.resolve() != dest or (dest.exists() and not dest.is_file()):
                raise ValueError("Destino de entrega inválido")
            if dest.exists():
                os.replace(dest, old)
            changed.append((dest, old))
            if source is not None:
                os.replace(source, dest)
        yield
    except BaseException:
        for dest, old in reversed(changed):
            if old.exists():
                os.replace(old, dest)
            else:
                dest.unlink(missing_ok=True)
        raise


def cut_presenter(ep):
    plan = read(local(ep, "data/presenter.json"))
    return summarize_presenter(visible_plan(plan, read(local(ep, "data/editorial.json")).get("presenterCuts")))


def register(project, ep, proof, request, author, *, rehearsal=None):
    movie, report = proof
    path = local(project, "manifest.json")
    state = read(path)
    if state["episodeId"] != ep.name or (state.get("render") or {}).get("status") == "ready":
        raise ValueError("Cambió el episodio activo")
    record = dict(status="ready", episodeId=ep.name, file=os.path.relpath(movie, ROOT),
                  finalFile=os.path.relpath(ep / "output/final.mp4", ROOT),
                  sha256=report["sha256"], inputs=report["inputs"], frames=report["frames"],
                  sources=episode_sources(ep, expected=report["inputs"]), author=author, revisionId=request.get("revisionId"))
    if rehearsal:
        if rehearsal["after"] != report["inputs"] or rehearsal["episode"] != ep.name:
            raise ValueError("El montaje cambió tras el ensayo")
        record["rehearsal"] = {k: rehearsal[k] for k in ("status", "missing", "attempts")}
        record["rehearsal"]["adjusted"] = rehearsal["before"] != report["inputs"]
        if rehearsal.get("version") == 2:
            record["rehearsal"].update(version=2, assessment=rehearsal["assessment"])
    candidate(ep, record, current=False)
    warnings = read(local(ep, "data/voice-clock.json")).get("voiceWarnings")
    if warnings:
        record["voiceWarnings"] = warnings
    if "data/presenter.json" in record["sources"]:
        record["presenter"] = cut_presenter(ep)
    previous = state.get("preview") or {}
    if previous.get("tiktok") and previous.get("revisionId") == record["revisionId"]:
        record["tiktok"] = previous["tiktok"]
    archive_preview(state)
    state["preview"] = record
    with tempfile.TemporaryDirectory(dir=ep / "work") as tmp:
        install(ep, path, state, proof, Path(tmp))
    return record


def current_preview(project, state, expected=None):
    record = state.get("preview") or {}
    episode = state.get("episodeId") or ""
    if not re.fullmatch("[a-zA-Z0-9_-]{1,100}", episode) or (state.get("render") or {}).get("status") == "ready":
        raise ValueError("Falta el corte creativo del proyecto")
    ep = project.parent / "episodes" / episode
    if ep.resolve() != ep or (expected and record.get("sha256") != expected):
        raise ValueError("Cambió la versión del corte")
    proof = candidate(ep, record)
    folder = project / "00-guion"
    if (local(folder, "script-draft.md").read_text().strip() != local(ep, "data/script.txt").read_text().strip()
            or digest(local(folder, "brief.json")) != record["sources"]["data/brief.json"]):
        raise ValueError("El guion o el encargo cambió después del corte")
    final = ep / "output/final.mp4"
    if final.resolve() != final or record.get("finalFile") != os.path.relpath(final, ROOT):
        raise ValueError("Ruta de entrega incorrecta")
    if not final.is_file() or final.stat().st_size != proof[0].stat().st_size:
        with tempfile.TemporaryDirectory(dir=ep / "work") as tmp:
            install(ep, local(project, "manifest.json"), state, proof, Path(tmp))
    return record


def summary(record):
    return dict(status="ready", file=record["finalFile"], sha256=record["sha256"],
                inputs=record["inputs"], frames=record["frames"],
                **({"rehearsal": record["rehearsal"]} if "rehearsal" in record else {}),
                **({"voiceWarnings": record["voiceWarnings"]} if record.get("voiceWarnings") else {}),
                **({"tiktok": record["tiktok"]} if "tiktok" in record else {}),
                **({"presenter": record["presenter"]} if "presenter" in record else {}))


def release_scratch(project, ep, result):
    """Only after a successful install, under the workflow lock. Never traverse arbitrary work/."""
    if result.get("status") != "ready" or not result.get("sha256"):
        return
    if (project.resolve() != project or ep.resolve() != ep or ep.parent != project.parent / "episodes"
            or not re.fullmatch(r"[a-zA-Z0-9_-]+", ep.name)):
        return
    try:
        pin = project / "work/direction-profile.json"
        if not pin.exists() or not read(local(project, "work/direction-profile.json")).get("audiovisual"):
            return
        state = read(local(project, "manifest.json"))
        active = state.get("preview") or state.get("render") or {}
        if (state.get("episodeId") != ep.name or active.get("sha256") != result["sha256"]
                or active.get("status") != "ready"
                or (state.get("preview") and (active.get("tiktok") or {}).get("pending") != [])):
            return
        for name in (OUTPUT_FILES["cover"], OUTPUT_FILES["description"]):
            if not local(ep, "output/" + name).stat().st_size:
                return
    except (OSError, RuntimeError, ValueError):
        return
    for folder in [ep / "work" / name for name in ("base-cache", "mix-cache", "scratch")] + [project / "work/sources"]:
        try:
            if not folder.exists() or folder.resolve() != folder or not folder.is_dir():
                continue
            # A link, shared inode or mount point indicates a non-disposable directory.
            if folder.is_mount() or any(p.is_symlink() or p.is_mount() or
                                       (not p.is_dir() and (not p.is_file() or p.stat().st_nlink != 1))
                                       for p in folder.rglob("*")):
                continue
            shutil.rmtree(folder)
        except (OSError, RuntimeError) as error:
            result.setdefault("cleanupWarnings", []).append(f"{folder.name}: {error}")
