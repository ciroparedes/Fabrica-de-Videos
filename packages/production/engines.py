"""Resolve real drawing capabilities without importing an episode into the coordinator."""
from functools import lru_cache
import json
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / "packages/postproduccion"
PYTHON = Path(os.environ.get("STUDIO_PYTHON") or ROOT / ".runtime/python/bin/python")
CHOICES = ("auto", "python", "remotion", "video")


def _probe(args):
    try:
        result = subprocess.run(args, cwd=ENGINE, capture_output=True, timeout=60, check=True)
        return json.loads(result.stdout)
    except (ValueError, OSError, subprocess.SubprocessError):
        return {}


@lru_cache(maxsize=1)
def versions():
    """Track changes to the actual Python modules and codec, including optional installations."""
    installed = _probe([PYTHON, "-I", "-B", "-c", """
import importlib.metadata as m, sys, json
versions = {"python": sys.version.split()[0]}
for name in ("numpy", "skia-python", "opencv-python-headless", "pillow", "scipy", "pymunk"):
    try:
        versions[name] = m.version(name)
    except m.PackageNotFoundError:
        pass
print(json.dumps(versions))
"""])
    installed["ffmpeg"] = subprocess.check_output(["ffmpeg", "-version"], text=True, timeout=15).splitlines()[0]
    return installed


def _clang_available():
    if not shutil.which("clang++"):
        return False
    try:
        version = subprocess.check_output(["clang++", "--version"], text=True,
                                          stderr=subprocess.DEVNULL, timeout=10)
        return "clang" in version.lower()
    except (OSError, subprocess.SubprocessError):
        return False


@lru_cache(maxsize=1)
def capabilities():
    modules = _probe([PYTHON, "-I", "-B", "-c", """
import sys,json,importlib
result = {'py312':sys.version_info[:2] == (3,12)}
for name in ('skia','PIL','numpy','cv2','scipy','pymunk'):
    try:
        importlib.import_module(name)
        result[name] = True
    except Exception:
        result[name] = False
print(json.dumps(result))
"""])
    node = _probe(["node", "-e", """
const result={};
for(const name of ['@remotion/renderer','@remotion/bundler','remotion','three','matter-js','@napi-rs/canvas']){
  try{ require(name); result[name]=true }catch{ result[name]=false }
}
console.log(JSON.stringify(result))
"""])
    browser = os.environ.get("STUDIO_CHROME") or "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
    try:
        encoders = subprocess.check_output(["ffmpeg", "-hide_banner", "-encoders"], timeout=15,
                                           stderr=subprocess.DEVNULL, text=True)
        subprocess.run(["ffprobe", "-version"], check=True, timeout=15, capture_output=True)
        video = all(f" {codec} " in encoders for codec in ("libx264", "aac"))
    except (OSError, subprocess.SubprocessError):
        encoders, video = "", False
    python = video and " libx264rgb " in encoders and all(modules.get(k) for k in ("skia", "numpy", "PIL", "cv2", "py312"))
    remotion = video and os.access(browser, os.X_OK) and all(node.get(k) for k in
               ("remotion", "@remotion/renderer", "@remotion/bundler"))
    return dict(**{k: bool(modules.get(k)) for k in ("scipy", "pymunk", "numpy", "PIL", "cv2", "skia")},
                nativeShots=bool(video and " libx264rgb " in encoders and (python or remotion)
                                 and shutil.which("python3") and _clang_available()),
                **{k: bool(node.get(k)) for k in ("three", "matter-js", "@napi-rs/canvas")},
                python=python, remotion=remotion, video=video, blender=bool(shutil.which("blender")))


def selected(spec):
    if "video" in spec and "entry" not in spec:
        return "video"
    if "video" not in spec and isinstance(spec.get("entry"), str):
        if spec["entry"].endswith(".py") and spec.get("version") == 2:
            return "python"
        if spec["entry"].endswith((".tsx", ".jsx", ".js", ".ts")):
            return "remotion"
    raise ValueError("Se requiere entry de Python v2, entry de Remotion o video precalculado.")


def python_picture(ep, spec):
    if str(spec.get("entry", "")).endswith(".py"):
        return True
    if "video" not in spec or spec.get("version") != 2:
        return False
    overlay = spec.get("presenterOverlay")
    if isinstance(overlay, str):
        return overlay.endswith(".py")
    # Existing video projects retain their original overlay contract.
    return (ep / "work/engine.json").is_file()


def ensure_edit(ep, engine, *, create=True, preview_cache=False):
    from media import asset, local, read, save
    ep = Path(ep)
    for sub in ("data", "work", "scenes"):
        if (ep / sub).resolve() != ep.resolve() / sub:
            raise ValueError("Directorio de montaje enlazado")
    path = ep / "data/editorial.json"
    if (create and engine in ("auto", "python") and not path.exists() and not path.is_symlink()
            and (ep / "scenes/film.py").is_file()):
        asset(ep, "scenes/film.py", "scenes")
        save(path, dict(version=2, entry="scenes/film.py"))
    spec = read(local(ep, "data/editorial.json"))
    if engine == "legacy":
        return spec
    chosen = selected(spec)
    if chosen == "video" and str(spec.get("presenterOverlay")).endswith(".tsx"):
        raise ValueError("Para un video nuevo usa una capa .py o incluye el arte en el video.")
    if engine not in ("auto", chosen):
        raise ValueError(f"El motor solicitado es {engine} y el montaje usa {chosen}.")
    if chosen == "video":
        asset(ep, spec["video"])
    else:
        asset(ep, spec["entry"], "scenes")
    pin = ep / "work/engine.json"
    if pin.exists() or pin.is_symlink():
        saved = read(local(ep, "work/engine.json"))
        if saved.get("selected") != chosen or saved.get("requested") != engine:
            raise ValueError("El motor cambió después de fijar el montaje. Conserva la entrada original.")
    elif create:
        save(pin, dict(requested=engine, selected=chosen,
                       **({"previewCache": 1} if chosen == "python" and preview_cache else {})))
    return spec
