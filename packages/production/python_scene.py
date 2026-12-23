"""Native drawing jobs and independent, content-addressed picture caches."""
import fcntl
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import tempfile

import engines

PREVIEW_ITEMS = 12
PREVIEW_BYTES = 256 * 1024 * 1024
_PREVIEW_FILE = re.compile(r"[0-9a-f]{64}-[0-9a-f]{64}\.mp4")


def phrase_subtitles(words, pauses):
    """Keep short spoken phrases readable when each new cue replaces the preceding one."""
    boundaries = {row["afterWord"] for row in pauses}
    weak = set("a al con de del el en entre hacia la las le les lo los mi ni o para por que se sin su sus tu un una unos unas y".split())
    negations = {"no", "nunca", "jamás", "tampoco"}
    # Dynamic programming keeps the last word of a sentence from landing alone on a flash frame.
    n = len(words)
    # Minimize broken negations first, then optimize length and rhythm. Even if no
    # clean break exists (e.g. an oversized word) the partition must be complete.
    best = [(math.inf, math.inf)] * n + [(0, 0)]
    following = [None] * n
    for i in range(n - 1, -1, -1):
        chars = 0
        for j in range(i, min(n, i + 7)):
            word = words[j]
            text = word["text"]
            chars += len(text) + int(j > i)
            if j > i and chars > 27:
                break
            stop = j + 1
            duration = word["endMs"] - words[i]["startMs"]
            gap = words[stop]["startMs"] - word["endMs"] if stop < n else 0
            hard = (stop == n or stop in boundaries or gap > 360 or text.endswith((".", "?", "!", "…")))
            cost = 1 + ((chars - 19) / 11) ** 2 + max(0, duration / 1000 - 1.85) ** 2
            if duration < 380:
                cost += 3
            splits, rest = best[stop]
            if not hard:
                token = text.casefold().lstrip('¿¡«“"(')
                # A disappearing "no" can reverse the meaning of the remaining line.
                if token in negations:
                    splits += 1
                if token in weak:
                    cost += 4
                if text.endswith((",", ";", ":")) or gap > 140:
                    cost -= .95
            score = (splits, cost + rest)
            if score < best[i]:
                best[i], following[i] = score, stop
            if hard:
                break
    i, groups = 0, []
    while i < n:
        stop = following[i]
        groups.append(dict(firstWordId=words[i]["id"], lastWordId=words[stop - 1]["id"]))
        i = stop
    return groups


def subtitles(words, pauses):
    """A complete, overridable partition with no text bridging a planned pause."""
    boundaries = {row["afterWord"] for row in pauses}
    groups, current = [], []
    for i, word in enumerate(words):
        if current and (i in boundaries or word["startMs"] - current[-1]["endMs"] > 360
                        or current[-1]["text"].endswith((".", "?", "!"))
                        or len(" ".join(w["text"] for w in [*current, word])) > 28):
            groups.append(dict(firstWordId=current[0]["id"], lastWordId=current[-1]["id"]))
            current = []
        current.append(word)
    if current:
        groups.append(dict(firstWordId=current[0]["id"], lastWordId=current[-1]["id"]))
    return groups


def _execute(job, output, tmp):
    """One interpreter per scene. No credentials, project settings or inherited Python path."""
    from media import save
    path = tmp / "draw-job.json"
    save(path, job)
    env = {k: os.environ[k] for k in ("PATH", "LANG", "LC_ALL", "SYSTEMROOT") if k in os.environ}
    env.update(HOME=str(tmp), TMPDIR=str(tmp), OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1")
    args = [engines.PYTHON, "-I", "-B", engines.ENGINE / "scripts/compose_python.py", path, output]
    with tempfile.TemporaryFile() as log, tempfile.TemporaryFile() as errors:
        proc = subprocess.Popen(args, cwd=job["episode"], env=env, stdout=log, stderr=errors,
                                stdin=subprocess.DEVNULL, start_new_session=True)
        try:
            proc.wait(timeout=max(45, 30 + (job["last"] - job["first"]) * 2))
        except BaseException:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()
            raise
        def tail(stream):
            stream.seek(max(0, stream.tell() - 4000))
            return stream.read().decode(errors="replace").strip()
        if proc.returncode:
            raise RuntimeError("Error de composición Python. " + tail(errors))
        try:
            return json.loads(tail(log).splitlines()[-1])
        except (ValueError, IndexError) as exc:
            raise RuntimeError("El proceso de dibujo no devolvió la medición del corte") from exc


def compose(ep, tmp, spec, props, duration, first, last, width, output, *,
            layer="all", background=None, stills=None, timing=None):
    from media import asset, FPS
    overlay = spec.get("presenterOverlay")
    if "video" in spec:
        background = asset(ep, spec["video"])
    job = dict(episode=str(ep), layer=layer, props=props, fps=FPS,
               duration=math.ceil(duration * FPS / 1000), first=first, last=last,
               width=width, height=width * 16 // 9, stillFrames=stills,
               entry=str(asset(ep, spec["entry"], "scenes")) if "entry" in spec else None,
               overlay=str(asset(ep, overlay, "scenes")) if isinstance(overlay, str) else None,
               baseVideo=str(background) if background else None)
    result = _execute(job, output, tmp)
    if timing is not None:
        for key in ("drawMs", "overlayMs", "encodeMs", "presenterFrames"):
            timing[key] = timing.get(key, 0) + result.get(key, 0)
    return output


def cached_layer(ep, key, layer, build):
    """Only reuse complete, locally validated, immutable pictures. One slot per layer."""
    from media import digest, local, read, save
    root = ep / "work" / ("python-" + layer)
    if root.resolve() != root:
        raise ValueError("Caché de composición enlazada")
    picture = root / "picture.mp4"
    try:
        receipt = read(local(root, "receipt.json"))
        if receipt["key"] == key and receipt["sha256"] == digest(local(root, picture.name)):
            return picture, True
    except (OSError, ValueError, KeyError, TypeError):
        pass
    if build is None:
        return None, False
    root.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root.parent) as directory:
        tmp = Path(directory)
        target = tmp / "new"
        target.mkdir()
        build(tmp, target / picture.name)
        save(target / "receipt.json", dict(key=key, sha256=digest(local(target, picture.name))))
        if root.exists():
            os.replace(root, tmp / "stale")
        os.replace(target, root)
    return picture, False


class PreviewCache:
    """Disposable silent pictures. Proofs, source files and audio live outside this quota."""

    def __init__(self, ep, tmp):
        self.root = ep / "work/python-excerpts"
        if self.root.resolve() != self.root:
            raise ValueError("Caché de fragmentos enlazada")
        self.output = tmp / "picture.mp4"
        self.key = None

    def picture(self, key, build):
        from media import checksum, digest, local
        # Validate the exact copy passed to the muxer, even if another job evicts it.
        for entry in self.root.glob(f"{key}-*.mp4"):
            if not _PREVIEW_FILE.fullmatch(entry.name):
                continue
            try:
                source = local(self.root, entry.name)
                if not 0 < source.stat().st_size <= PREVIEW_BYTES:
                    continue
                shutil.copyfile(source, self.output)
                if entry.stem == f"{key}-{checksum([key, digest(self.output)])}":
                    os.utime(source, follow_symlinks=False)
                    return self.output, True
            except (ValueError, OSError):
                pass
            self.output.unlink(missing_ok=True)
        build(self.output.parent, self.output)
        self.key = key
        return self.output, False

    def commit(self):
        """Publish only after mux, format, voice and input verification succeeded."""
        from media import checksum, digest
        if self.key is None:
            return
        try:
            if self.root.resolve() != self.root:
                return
            size = self.output.stat().st_size
            if not 0 < size <= PREVIEW_BYTES:
                return
            self.root.mkdir(mode=0o700, exist_ok=True)
            signature = checksum([self.key, digest(self.output)])
            target = self.root / f"{self.key}-{signature}.mp4"
            # No lock while rendering or hashing. Serialize only insertion and eviction.
            fd = os.open(self.root / ".lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, "w") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                entries = []
                for path in self.root.iterdir():
                    if _PREVIEW_FILE.fullmatch(path.name) and path != target:
                        meta = path.lstat()
                        if stat.S_ISREG(meta.st_mode):
                            entries.append((meta.st_mtime_ns, path, meta.st_size))
                count = 1
                for _, path, length in sorted(entries, reverse=True):
                    if path.name.startswith(self.key + "-") or count >= PREVIEW_ITEMS or size + length > PREVIEW_BYTES:
                        path.unlink(missing_ok=True)
                    else:
                        size += length
                        count += 1
                os.replace(self.output, target)
        except OSError:
            # This optimization must not invalidate an otherwise complete proof.
            return


def picture_key(sources, spec, props, geometry, *, base=False, excerpt=False):
    from media import FPS, checksum, picture_inputs
    signature = picture_inputs(sources, spec, props)
    if excerpt:
        # A free-form scene can inspect any event, shared module, asset or even
        # sample a sound file. Only renderer-supplied props may be time-local.
        # Gain, mixing and track offsets never enter the drawing context.
        clock = [sources.get(path) for path in ("data/voice-clock.json", "data/alignment.json")]
        return checksum(dict(picture=signature, clock=clock, geometry=geometry, fps=FPS, version=spec["version"]))
    tracks = {t.get("file") for t in spec.get("tracks", [])}
    for path, sha in list(signature["inputs"].items()):
        if (path in tracks and path.endswith((".wav", ".mp3", ".aac", ".flac", ".m4a"))
                or base and path in ("assets/ciro.mp4", f"assets/ciro-{sha[:20]}.webm")):
            del signature["inputs"][path]
    return checksum(dict(signature=signature, geometry=geometry, base=base, fps=FPS,
                         version=signature["renderer"]))


def background(ep, sources, spec, props, duration, *, create, timing=None):
    from media import FPS
    frames = math.ceil(duration * FPS / 1000)
    key = picture_key(sources, spec, props, [duration, frames, 1080], base=True)
    def build(tmp, path):
        compose(ep, tmp, spec, props, duration, 0, frames, 1080, path, layer="base", timing=timing)
    return cached_layer(ep, key, "base", build if create else None)


def picture(ep, sources, spec, props, duration, first, last, width, base_props, timing, *, full, preview=None):
    geometry = [duration, first, last, width]
    key = picture_key(sources, spec, props, geometry, excerpt=preview is not None)
    def build(tmp, target):
        clean = None
        if full and base_props and "data/presenter.json" in sources:
            clean, timing["baseReused"] = background(ep, sources, spec, base_props, duration,
                                                      create=True, timing=timing)
        compose(ep, tmp, spec, props, duration, first, last, width, target, timing=timing,
                layer="overlay" if clean else "all", background=clean)
    slot = "picture" if full else "preview"
    output, timing["pictureReused"] = (preview.picture(key, build) if preview is not None else
                                       cached_layer(ep, key, slot, build))
    return output


def stills(ep, tmp, spec, props, duration, first, last, width, frames, inputs):
    from media import checksum, local, digest, save
    if not frames or len(frames) > 48 or any(type(f) is not int or not first <= f < last for f in frames):
        raise ValueError("Indica entre 1 y 48 fotogramas absolutos dentro del intervalo")
    folder = ep / "work/reviews" / ("frames-" + checksum([inputs, width, frames]))
    if folder.resolve() != folder:
        raise ValueError("Carpeta de pruebas enlazada")
    output = tmp / "png"
    output.mkdir()
    compose(ep, tmp, spec, props, duration, first, last, width, output, stills=frames)
    names = [f"{n}.png" for n in frames]
    if len(names) > 1:
        program = """from PIL import Image
import sys, math
files=sys.argv[1:]
cols=min(len(files),6)
sheet=Image.new('RGB',(cols*216,math.ceil(len(files)/cols)*384))
for i,name in enumerate(files):
    with Image.open(name) as im:
        sheet.paste(im.convert('RGB').resize((216,384)), (i%cols*216,i//cols*384))
sheet.save('contact.png')"""
        subprocess.run([engines.PYTHON, "-I", "-B", "-c", program, *names], cwd=output, check=True)
        names.append("contact.png")
    report = dict(inputs=inputs, frames=frames, files={name: digest(local(output, name)) for name in names})
    save(output / "frames.json", report)
    folder.mkdir(exist_ok=True, parents=True)
    for name in [*names, "frames.json"]:
        os.replace(output / name, folder / name)
    return folder / names[-1], report
