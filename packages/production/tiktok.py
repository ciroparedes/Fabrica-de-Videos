"""TikTok artwork and caption. Never open the delivered movie or request a new performance."""
import asyncio
import json
import os
import re
import shutil
import tempfile
import time
from pathlib import Path

import cover
import delivery
import direction
import styles
from cover import normalize
from media import ROOT, asset, checksum, digest, local, read, run, save

PNG = delivery.OUTPUT_FILES["cover"]
TXT = delivery.OUTPUT_FILES["description"]


def pictures(folder):
    if folder.is_dir() and folder.resolve() == folder:
        return [p for p in sorted(folder.iterdir()) if p.is_file() and not p.is_symlink()
                and p.suffix.lower() in styles.IMAGE]
    return []


def identity(ep, project):
    photos = pictures(project / "work/ciro") or pictures(ep / "data/ciro")
    if photos:
        return photos
    if (ep / "data/presenter.json").is_file() and (ep / "assets/ciro.mp4").is_file():
        plan = read(local(ep, "data/presenter.json"))
        video = local(ep, "assets/ciro.mp4")
        if plan.get("montageSha256") == digest(video):
            for item in plan["appearances"]:
                if item["status"] not in ("ready", "recovered"):
                    continue
                t = (item["startMs"] + item["endMs"]) / 2000
                photo = ep / "work" / f"ciro-{plan['montageSha256'][:16]}-{t}.jpg"
                if not photo.exists():
                    try:
                        run("ffmpeg", "-nostdin", "-v", "error", "-ss", t, "-i", video,
                            "-frames:v", 1, "-q:v", 2, photo)
                    except RuntimeError:
                        photo.unlink(missing_ok=True)
                if not photo.is_symlink() and photo.is_file() and photo.stat().st_size:
                    photos.append(photo)
    workspace = Path(os.environ.get("FABRICA_WORKSPACE_ROOT") or ROOT)
    library = Path(os.environ.get("FABRICA_LIBRARY_ROOT") or workspace / "library")
    return photos or pictures(library.resolve() / "editorial/ciro-identity")


def cover_context(project, ep, spec, *, regenerate=False):
    """Use this episode's pinned identity, intent and sourced facts, including on resume."""
    request = (read(local(project, "work/workflow-request.json"))
               if (project / "work/workflow-request.json").exists() else {})
    brief = read(local(ep, "data/brief.json")) if (ep / "data/brief.json").exists() else {}
    raw = read(local(ep, "data/style.json"))
    style = styles.artistic_identity(raw)
    # New artwork may borrow missing finish details, without updating the sealed episode.
    finish = ("materials", "lighting", "texture", "variations")
    style_id = style.get("id")
    pin = "data/style-pack/manifest.json"
    if (regenerate and style_id and style_id == request.get("style") and style_id not in ("free", "reference")
            and not all(k in style for k in finish) and (ep / pin).is_file()):
        manifest = read(local(ep, pin))
        if manifest.get("mode") == "saved" and manifest.get("id") == style_id:
            try:
                pack = styles._read_pack(style_id)
                current = styles.artistic_identity(pack["styleSpec"])
                if current.get("id") == pack.get("id") == style_id:
                    for key in finish:
                        if key in current:
                            style.setdefault(key, current[key])
            except (OSError, ValueError, RuntimeError, KeyError, TypeError):
                pass  # An unavailable or retired style still has its pinned identity.
    guide = "data/style-pack/guide.md"
    if (ep / guide).is_file() and (not style.get("identity") or not styles.STAGING_KEYS.intersection(raw)):
        style["guia"] = local(ep, guide).read_text()
    facts = {}
    for item in brief.get("evidence", []):
        source = item.get("source") or {}
        if (item.get("kind") == "fact" and item.get("claim") and source.get("fragment")
                and source.get("url", "").startswith("https://")):
            facts[item["id"]] = dict(id=item["id"], claim=item["claim"],
                                     source={k: source[k] for k in ("url", "date", "fragment") if k in source})
    selected = spec.get("coverEvidence") or spec.get("publicationEvidence") or facts
    return dict(encargo=request.get("topic") or request.get("name") or brief.get("title") or "",
                promesa=brief.get("singlePromise") or "", evidencias=[facts[k] for k in selected if k in facts],
                guion=local(ep, "data/script.txt").read_text(), estilo=style)


def montage_idea(spec):
    idea = spec["coverPrompt"].strip() if isinstance(spec.get("coverPrompt"), str) else ""
    # Older packages overwrote the director's idea with the image generator's instructions.
    if spec.get("cover") and idea.startswith("Portada TikTok vertical 3:4 a sangre,"):
        return ""
    return idea


async def write_caption(runtime, context):
    prompt = (direction.TIKTOK_COPY + "Usa solo el material proporcionado, sin herramientas. Guion definitivo:\n"
              + context["guion"] + "\nEstilo: " + json.dumps(context["estilo"], ensure_ascii=False))
    for _ in range(2):
        authored, _session = await runtime.run_worker(
            prompt, cover.fields(copy=cover.TEXT), "Entrega TikTok", "fabrica_director", "creative", None)
        text = authored["copy"].strip()
        if re.search(r"(?<!\S)#[^\W_]", text) and re.search(r"\w", re.sub(r"(?<!\S)#\S+", "", text)):
            return text
        prompt += "\nFaltó la frase o el hashtag. Incluye ambos en copy."
    raise ValueError("Falta una descripción con hashtags para TikTok")


async def prepare(runtime, ep, spec, *, regenerate=False, fixed="", instructions=""):
    """Reuse finished covers unless the user explicitly requests a new one."""
    start = time.monotonic()
    result = {"copy": spec["copy"].strip()} if isinstance(spec.get("copy"), str) else {}
    try:
        if spec.get("cover") and not regenerate:
            result["image"] = local(ep, spec["cover"])
        if result.get("copy") and "image" in result:
            return result
        if getattr(runtime, "reuse_media", False) and "image" not in result:
            raise ValueError("Generación desactivada por --reuse-media")
        project = runtime.projects / runtime.project_id
        context = cover_context(project, ep, spec, regenerate=regenerate)
        if not result.get("copy"):
            result["copy"] = await write_caption(runtime, context)
        if "image" not in result:
            refs = await asyncio.to_thread(identity, ep, project)
            if not refs:
                raise ValueError("Falta una referencia de identidad de Ciro")
            resources = list(dict.fromkeys(asset(ep, p) for p in spec.get("coverReferences", [])
                                           if Path(p).suffix.lower() in styles.IMAGE))[:4]
            # Share the five image slots between the presenter, episode assets and rehearsal frames.
            refs = refs[:min(2, 5 - len(resources))]
            # A technical render retry can revisit this step before the first cover is installed.
            idea = montage_idea(spec)
            preview = ep / "work/preview.json"
            key = (ep, context, idea, fixed, instructions, tuple(digest(p) for p in refs + resources), len(refs),
                   checksum({k: spec.get(k) for k in ("coverEvidence", "sequences", "events")}),
                   digest(preview) if preview.is_file() and preview.resolve() == preview else None)
            previous, artwork = getattr(runtime, "prepared_cover", (None, None))
            if regenerate or previous != key or not artwork["image"].is_file():
                artwork = await cover.generate(runtime, ep, context, idea, refs, resources,
                                               fixed=fixed, instructions=instructions, spec=spec)
                if not regenerate:
                    runtime.prepared_cover = (key, artwork)
            result.update(artwork)
    except (OSError, ValueError, KeyError, RuntimeError, TypeError) as exc:
        result["error"] = str(exc)[:320]
    finally:
        if hasattr(runtime, "note"):
            runtime.note("tiktok", elapsedMs=round((time.monotonic()-start)*1000), error=result.get("error"))
    return result


def stage(tmp, bundle):
    files = []
    if bundle.get("copy"):
        (tmp / TXT).write_text(bundle["copy"].strip(), encoding="utf-8")
        files.append(TXT)
    if bundle.get("image"):
        normalize(bundle["image"], tmp / PNG)
        files.append(PNG)
    return files


def metadata(ep, tmp, spec, bundle):
    changes = {}
    updated = dict(spec)
    if bundle.get("copy"):
        updated["copy"] = bundle["copy"]
    if bundle.get("selection"):
        if not montage_idea(spec):
            updated.pop("coverPrompt", None)
        save(tmp / "actual.json", bundle["selection"])
        changes[ep / "work/portadas/actual.json"] = tmp / "actual.json"
    if bundle.get("image") and (not spec.get("cover") or bundle.get("selection")):
        updated["cover"] = "assets/" + PNG
        shutil.copyfile(tmp / PNG, tmp / "art.png")
        changes[ep / updated["cover"]] = tmp / "art.png"
    if updated != spec:
        save(tmp / "editorial.json", updated)
        changes[ep / "data/editorial.json"] = tmp / "editorial.json"
    return changes


def for_review(ep, spec, bundle):
    with tempfile.TemporaryDirectory(dir=ep / "work") as folder:
        tmp = Path(folder)
        stage(tmp, bundle)
        with delivery.replace_files(tmp, metadata(ep, tmp, spec, bundle)):
            return read(local(ep, "data/editorial.json"))


def restore(ep, spec):
    """An intact source cover and caption need no model call or video processing."""
    if all((ep / "output" / name).is_file() for name in (PNG, TXT)):
        return []
    with tempfile.TemporaryDirectory(dir=ep / "work") as folder:
        tmp = Path(folder)
        changes = {}
        for name in (PNG, TXT):
            dest = ep / "output" / name
            if dest.is_file() and not dest.is_symlink():
                continue
            if name == TXT:
                (tmp / TXT).write_text(spec["copy"].strip(), encoding="utf-8")
            else:
                normalize(local(ep, spec["cover"]), tmp / PNG)
            changes[dest] = tmp / name
        with delivery.replace_files(tmp, changes):
            return list(changes)


def attach(project, ep, bundle):
    manifest = project / "manifest.json"
    state = read(manifest)
    record = delivery.current_preview(project, state)
    spec = read(local(ep, "data/editorial.json"))
    with tempfile.TemporaryDirectory(dir=ep / "work") as folder:
        tmp = Path(folder)
        try:
            files = stage(tmp, bundle)
        except RuntimeError as exc:
            bundle.pop("image", None)
            bundle.pop("selection", None)
            bundle["error"] = str(exc)[:320]
            files = stage(tmp, bundle)
        changes = {}
        for name in (PNG, TXT, "tiktok.md"):
            dest = ep / "output" / name
            if name in files:
                if not dest.is_file() or dest.is_symlink() or digest(dest) != digest(tmp / name):
                    changes[dest] = tmp / name
            elif dest.exists():
                changes[dest] = None
        changes.update(metadata(ep, tmp, spec, bundle))
        with delivery.replace_files(tmp, changes):
            record["sources"] = delivery.episode_sources(ep)
            record["tiktok"] = dict(files=files, pending=[n for n in (PNG, TXT) if n not in files])
            if bundle.get("error"):
                record["tiktok"]["error"] = bundle["error"]
            save(manifest, state)
    return record


async def regenerate_cover(runtime, project, ep, spec, *, fixed="", instructions=""):
    """Commit only the new artwork and its provenance, preserving the existing caption and cut."""
    if not spec.get("copy") or not spec.get("cover"):
        raise ValueError("Primero completa la entrega original con workflow resume")
    old = local(ep, "output/" + PNG)
    bundle = await prepare(runtime, ep, spec, regenerate=True, fixed=fixed, instructions=instructions)
    if not bundle.get("selection"):
        raise ValueError(bundle.get("error", "No se pudo crear la nueva portada"))
    manifest = local(project, "manifest.json")
    state = read(manifest)
    record = delivery.current_preview(project, state)
    if read(local(ep, "data/editorial.json")) != spec or state["episodeId"] != ep.name:
        raise ValueError("Cambió el montaje durante la generación")
    job = ep / "work/portadas" / bundle["selection"]["carpeta"]
    shutil.copyfile(old, job / "anterior.png")
    save(job / "anterior.json", {k: spec.get(k) for k in ("cover", "coverPrompt")})
    with tempfile.TemporaryDirectory(dir=ep / "work") as folder:
        tmp = Path(folder)
        normalize(bundle["image"], tmp / PNG)
        changes = metadata(ep, tmp, spec, bundle)
        changes[old] = tmp / PNG
        with delivery.replace_files(tmp, changes):
            record["sources"] = delivery.episode_sources(ep)
            save(manifest, state)
    return record
