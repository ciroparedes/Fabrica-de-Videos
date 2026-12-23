"""Run an episode's Python drawing code once per job, with a shared, absolute clock."""

import json
import math
import os
import re
import resource
import runpy
import subprocess
import sys
import time
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from pathlib import Path

import skia


WIDTH, HEIGHT = 1080, 1920
FPS, TAKE_FPS = 30, 24
LINEAR = skia.SamplingOptions(skia.FilterMode.kLinear)
RECT = skia.Rect.MakeXYWH
_RENDER_IO = ContextVar("render_io", default=False)


def protect(job):
    """Process budget and Python I/O guardrails. These do not sandbox native extensions."""
    count = len(job.get("stillFrames") or ()) or (job.get("last", job["duration"]) - job.get("first", 0))
    budget = 60 + math.ceil(count / 2)
    limits = resource.getrlimit(resource.RLIMIT_CPU)
    soft, hard = (budget + extra if old == resource.RLIM_INFINITY else min(old, budget + extra)
                  for old, extra in zip(limits, (0, 5)))
    resource.setrlimit(resource.RLIMIT_CPU, (soft, hard))
    mutations = {
        "os.rename", "os.remove", "os.mkdir", "os.rmdir", "os.truncate", "os.chmod", "os.chown", "os.utime",
        "os.link", "os.symlink", "os.chdir", "os.system", "os.fork", "os.forkpty", "os.exec", "os.spawn",
        "os.posix_spawn", "subprocess.Popen", "resource.setrlimit",
    }

    def audit(event, args):
        if _RENDER_IO.get():
            return
        writing = event == "open" and args[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND)
        if writing or event in mutations or event.startswith("socket."):
            raise PermissionError(f"El dibujo debe ser local y de solo lectura. Operación bloqueada: {event}")

    sys.addaudithook(audit)


def start_ffmpeg(*args, **kwargs):
    token = _RENDER_IO.set(True)
    try:
        return subprocess.Popen(*args, **kwargs)
    finally:
        _RENDER_IO.reset(token)


class Context(dict):
    """Both ctx.frame and ctx['frame'] are available to the author."""

    def __getattr__(self, key):
        try:
            return self[key]
        except KeyError as exc:
            raise AttributeError(key) from exc


def active(rows, ms):
    return next((row for row in rows if row["startMs"] <= ms < row["endMs"]), None)


def sample(path, ms, value):
    previous = path[0]
    if ms <= previous["atMs"]:
        return value(previous)
    for row in path[1:]:
        if ms <= row["atMs"]:
            p = (ms - previous["atMs"]) / (row["atMs"] - previous["atMs"])
            return value(previous) * (1 - p) + value(row) * p
        previous = row
    return value(previous)


def placement(item, ms):
    full, circle = item["mode"] == "full", item["mode"] == "circle"
    w, h = (WIDTH, HEIGHT) if full else (184, 184) if circle else (420, 690)
    path = item.get("path")
    if path:
        scale = sample(path, ms, lambda p: p["scale"])
        w, h = w * scale, h * scale
        left = sample(path, ms, lambda p: p["x"]) - w / 2
        top = sample(path, ms, lambda p: p["y"]) - h / 2
    else:
        scale = 1 if full else item.get("scale", 1)
        w, h = math.floor(w * scale + .5), math.floor(h * scale + .5)
        left = 0 if full else 940 - w if item.get("side") == "right" else 64 if circle else 0
        top = 0 if full else 1180 if circle else HEIGHT - h
    return dict(left=left, top=top, width=w, height=h)


def head_crop(heads, ms, side):
    heads = heads or [dict(atMs=ms, x=.28, y=.11, w=.44, h=.34)]
    span = max(max(h["w"], h["h"] * 16 / 9) for h in heads) * 1.28
    w = side / min(1, max(.52, span))
    h = w * 16 / 9
    cx = sample(heads, ms, lambda p: p["x"] + p["w"] / 2)
    cy = sample(heads, ms, lambda p: p["y"] + p["h"] / 2)
    return RECT(min(0, max(side - w, side * .5 - cx * w)), min(0, max(side - h, side * .46 - cy * h)), w, h)


def take_frame(item, frame):
    # Round on the original 24 fps clock *before* subtracting the matte origin.
    first = math.ceil(item.get("takeStartMs", item["startMs"]) * FPS / 1000)
    end = math.floor(item.get("takeEndMs", item["endMs"]) * TAKE_FPS / 1000 + .5)
    origin = round(first * TAKE_FPS / FPS) if item.get("matte") else 0
    return max(0, min(round(frame * TAKE_FPS / FPS), end - 1) - origin)


class Video:
    """A bounded-memory FFmpeg pipe. Repeated 24 fps frames are decoded only once."""

    def __init__(self, path, fps, width, height, *, alpha=False):
        self.path, self.fps, self.alpha = path, fps, alpha
        self.width, self.height = width, height
        self.pixels = bytearray(width * height * 4)
        self.proc = None
        self.index = -1

    def close(self):
        if self.proc:
            proc, self.proc = self.proc, None
            if proc.poll() is None:
                proc.terminate()
            proc.stdout.close()
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            proc.stderr.close()

    def read(self, frame):
        if not self.proc or not self.index <= frame <= self.index + 12:
            self.close()
            # Seek between timestamps so a rounded WebM millisecond never drops the first frame.
            start = max(0, (frame - .5) / self.fps)
            self.proc = start_ffmpeg([
                "ffmpeg", "-nostdin", "-v", "error", "-xerror", "-ss", str(start),
                *(["-c:v", "libvpx-vp9"] if self.alpha else []), "-i", self.path,
                "-map", "0:v:0", "-an", "-vf", f"scale={self.width}:{self.height}",
                "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-threads", "1", "-f", "rawvideo", "-",
            ], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            self.index = frame - 1
        while self.index < frame:
            if self.proc.stdout.readinto(self.pixels) != len(self.pixels):
                error = self.proc.stderr.read().decode(errors="replace")[-1200:]
                raise RuntimeError(f"Falta el fotograma {frame} de {self.path.name}. {error}")
            self.index += 1
        return skia.Image.frombytes(self.pixels, (self.width, self.height), skia.kRGBA_8888_ColorType,
                                    skia.kUnpremul_AlphaType if self.alpha else skia.kOpaque_AlphaType, copy=False)


class Shots3D:
    """Decode only the requested layers. No user-controlled FFmpeg flags or generator jobs."""

    def __init__(self, props):
        self.props = props
        self.active = {}

    def read(self, name, frame):
        if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}", name):
            raise ValueError("Identificador de plano 3D inválido")
        shot = self.props.get("shots3d", {}).get(name)
        if not shot or shot.get("file") != f"shot3d/{name}.mp4":
            raise ValueError(f"Falta el plano 3D preparado: {name}")
        index = frame - shot["firstFrame"]
        if not 0 <= index < shot["frames"]:
            return None
        if name not in self.active:
            path = self.props.assets / shot["file"]
            if not path.is_file() or path.resolve() != self.props.episode.resolve() / "assets" / shot["file"]:
                raise ValueError(f"Recurso 3D externo o ausente: {name}")
            self.active[name] = Video(path, FPS, self.props.pixelWidth, self.props.pixelHeight)
        return self.active[name].read(index)

    def release(self, frame=None):
        for name, video in list(self.active.items()):
            shot = self.props.shots3d[name]
            if frame is None or not 0 <= frame - shot["firstFrame"] < shot["frames"]:
                video.close()
                del self.active[name]


class Presenter:
    def __init__(self):
        self.video = None

    def close(self):
        if self.video:
            self.video.close()
            self.video = None

    def draw(self, canvas, ctx, item):
        if not item:
            self.close()
            return
        path = ctx.assets / (item.get("matte") or "ciro.mp4")
        if not self.video or self.video.path != path:
            self.close()
            self.video = Video(path, TAKE_FPS, 720, 1280, alpha=bool(item.get("matte")))
        image = self.video.read(take_frame(item, ctx.frame))
        first, last = (math.ceil(item[key] * FPS / 1000) for key in ("startMs", "endMs"))
        layout = placement(item, ctx.timeMs)
        ctx["appearance"] = dict(item, placement=layout)
        ctx["progress"] = (ctx.frame - first) / max(1, last - first - 1)
        full, circle = item["mode"] == "full", item["mode"] == "circle"
        visible = 1
        if not full and not item.get("path"):
            fade = min(max(1, (last - first) / 2), FPS * .16)
            visible = min(1, min(ctx.frame - first + 1, last - ctx.frame) / fade)
        reveal = 1 - (1 - visible) ** 3
        w, h = layout["width"], layout["height"]
        saved = canvas.save()
        canvas.translate(layout["left"], layout["top"] + 30 * (1 - reveal))
        if circle:
            if not item.get("path"):
                canvas.drawCircle(w / 2, h / 2, w / 2 + 3,
                                  skia.Paint(AntiAlias=True, Color=skia.ColorWHITE, Alphaf=.78 * reveal))
            canvas.clipPath(skia.Path.Circle(w / 2, h / 2, w / 2), True)
            dest = head_crop(item.get("heads"), ctx.timeMs, w)
        else:
            canvas.clipRect(RECT(0, 0, w, h))
            # A bust is cropped from the top, like object-fit: cover at 50% 0%.
            dest = RECT(0, 0, w, max(h, w * 16 / 9))
        canvas.drawImageRect(image, dest, LINEAR, skia.Paint(Alphaf=reveal))
        canvas.restoreToCount(saved)


def display_face(episode, style):
    for font in style.get("fonts") or []:
        name = font.get("file") if isinstance(font, dict) else None
        if isinstance(name, str) and name and Path(name).name == name:
            face = skia.Typeface.MakeFromFile(str(episode / "data/style-pack/fonts" / name))
            if face:
                return face
    manager = skia.FontMgr.RefDefault()
    return manager.matchFamilyStyle("Arial", skia.FontStyle.Bold()) or manager.matchFamilyStyle(None, skia.FontStyle.Bold())


def wrap(text, font, limit):
    lines, line = [], ""
    for word in text.split():
        if line and font.measureText(line + " " + word) > limit:
            lines.append(line)
            line = ""
        if font.measureText(word) > limit:
            for char in word:
                if line and font.measureText(line + char) > limit:
                    lines.append(line)
                    line = ""
                line += char
        else:
            line = (line + " " + word).lstrip()
    return lines + [line]


class Subtitles:
    def __init__(self, episode, style):
        self.episode, self.style = episode, style
        self.face = self.text = None

    def draw(self, canvas, cue):
        if not cue or not cue.get("text"):
            return
        if self.text != cue["text"]:
            self.text = cue["text"]
            self.face = self.face or display_face(self.episode, self.style)
            for size in range(56, 11, -2):
                self.font = skia.Font(self.face, size)
                self.lines = wrap(self.text, self.font, 884)
                if len(self.lines) * size * 1.32 <= 520:
                    break
            metrics = self.font.getMetrics()
            self.advance = max(size * 1.24, metrics.fDescent - metrics.fAscent)
            self.width = max(map(self.font.measureText, self.lines))
            self.height = self.advance * len(self.lines)
            self.baseline = 1540 - self.height - metrics.fAscent
        panel = RECT((WIDTH - self.width) / 2 - 24, 1540 - self.height - 13, self.width + 48, self.height + 26)
        canvas.drawRoundRect(panel, 16, 16, skia.Paint(AntiAlias=True, Color=0xD4000000))
        paint = skia.Paint(AntiAlias=True, Color=skia.ColorWHITE)
        for index, line in enumerate(self.lines):
            x = (WIDTH - self.font.measureText(line)) / 2
            canvas.drawString(line, x, self.baseline + self.advance * index, self.font, paint)


class PhraseSubtitles:
    """A fixed line layout, revealed on the effective speech clock, also on a random seek."""

    def __init__(self, episode, style, emphasis):
        self.face = display_face(episode, style)
        self.emphasis = None if emphasis is None else set(emphasis)
        self.cue = None
        self.pixmap = skia.Pixmap()

    def layout(self, cue):
        self.cue = cue
        words = cue["words"]
        for size in range(78, 17, -2):
            font = skia.Font(self.face, size)
            font.setSubpixel(True)
            space = font.measureText(" ")
            lines, line, used = [], [], 0
            for word in words:
                text = word["text"].upper()
                width = font.measureText(text)
                if line and used + space + width > 890:
                    lines.append((line, used))
                    line, used = [], 0
                if line:
                    used += space
                line.append((word, text, used, width))
                used += width
            lines.append((line, used))
            if size * len(lines) <= 234 and all(length <= 890 for _, length in lines):
                break
        self.font, self.runs = font, []
        for row, (line, length) in enumerate(lines):
            y = 258 + size * (.71 + 1.17 * row)
            scale = min(1, 890 / max(1, length))
            for word, text, offset, width in line:
                x = (WIDTH - length * scale) / 2 + offset * scale
                if self.emphasis is None:
                    accent = (any(c.isdigit() for c in text) or
                              len(text) >= 6 and text.endswith(("?", "!", ":", ".")))
                else:
                    accent = word.get("id") in self.emphasis
                self.runs.append((word, text, x, y, scale, width, accent))

    def light_background(self, canvas, ctx):
        if not canvas.peekPixels(self.pixmap):
            return False
        # Sample the whole footprint before adding ink, independently of revealed text.
        samples = []
        for _, _, x, y, scale, width, _ in self.runs:
            for f in (.2, .5, .8):
                col = int((x + width * scale * f) * ctx.pixelWidth / WIDTH)
                row = int((y - .37 * self.font.getSize()) * ctx.pixelHeight / HEIGHT)
                color = self.pixmap.getColor(min(ctx.pixelWidth - 1, max(0, col)),
                                             min(ctx.pixelHeight - 1, max(0, row)))
                samples.append(54 * ((color >> 16) & 255) + 183 * ((color >> 8) & 255) + 19 * (color & 255))
        return sorted(samples)[len(samples) // 2] > 146 * 256

    def draw(self, canvas, ctx):
        cue = ctx.caption
        if not cue or not cue.get("words"):
            return
        if self.cue is not cue:
            self.layout(cue)
        light = self.light_background(canvas, ctx)
        ink, red = (0xFF141119, 0xFFBA291E) if light else (0xFFFCFBF6, 0xFFFF4936)
        outline = 0x88FFF9EB if light else 0xAA070811
        for word, text, x, y, scale, width, accent in self.runs:
            elapsed = ctx.timeMs - word["startMs"]
            if elapsed < 0:
                continue
            fade = min(1, (elapsed + 1000 / FPS) / min(85, max(1, word["endMs"] - word["startMs"])))
            canvas.save()
            canvas.translate(x, y)
            canvas.scale(scale, 1)
            edge = skia.Paint(AntiAlias=True, Color=outline, Style=skia.Paint.kStroke_Style,
                              StrokeWidth=4, StrokeJoin=skia.Paint.kRound_Join)
            edge.setAlphaf(edge.getAlphaf() * fade)
            canvas.drawString(text, 0, 1.5, self.font, edge)
            canvas.drawString(text, 0, 0, self.font, skia.Paint(AntiAlias=True, Color=red if accent else ink, Alphaf=fade))
            canvas.restore()


def invoke(callback, canvas, ctx):
    saved = canvas.save()
    try:
        callback(canvas, ctx)
    except Exception as exc:
        exc.add_note(f"Fotograma {ctx.frame}, {ctx.timeMs:.1f} ms, {callback.__name__}()")
        raise
    finally:
        canvas.restoreToCount(saved)


@contextmanager
def encoder(output, width, height, base):
    # Keep the reusable clean plate lossless. Only the delivery pass needs chroma subsampling.
    codec = ["-c:v", "libx264rgb", "-crf", "0", "-pix_fmt", "bgr0"] if base else [
        "-c:v", "libx264", "-crf", "15", "-pix_fmt", "yuv420p"]
    cmd = ["ffmpeg", "-nostdin", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba",
           "-s", f"{width}x{height}", "-r", str(FPS), "-i", "-", "-an", "-vf", "setsar=1",
           *codec, "-preset", "veryfast", "-movflags", "+faststart", output]
    with start_ffmpeg(cmd, stdin=subprocess.PIPE) as proc:
        try:
            yield proc.stdin.write
        finally:
            proc.stdin.close()
        if proc.wait():
            raise RuntimeError("FFmpeg no pudo codificar el montaje Python")


def load(path):
    if not path:
        return {}
    directory = str(Path(path).parent)
    if directory not in sys.path:
        sys.path.append(directory)
    return runpy.run_path(str(path))


def render(job, output):
    started = time.perf_counter()
    episode = Path(job["episode"])
    layer = job.get("layer", "all")
    width, height = job["width"], job["height"]
    first, last, duration = job.get("first", 0), job.get("last", job["duration"]), job["duration"]
    if (job.get("fps", FPS) != FPS or width * HEIGHT != height * WIDTH or not 0 <= first < last <= duration
            or layer not in ("all", "overlay", "base")):
        raise ValueError("Geometría, capa o intervalo de render inválido")
    stills = job.get("stillFrames")
    if stills is not None and (not stills or any(type(n) is not int or not first <= n < last for n in stills)):
        raise ValueError("Fotogramas fuera del intervalo del montaje")
    frames = range(first, last) if stills is None else sorted(set(stills))
    scene = load(job.get("entry"))
    overlay = load(job.get("overlay")) if layer != "base" else {}
    draw, foreground = scene.get("draw"), scene.get("foreground")
    art = overlay.get("foreground") or overlay.get("draw")
    captions = overlay.get("captions") or scene.get("captions")
    video = Video(Path(job["baseVideo"]), FPS, width, height) if job.get("baseVideo") else None
    if not video and (not callable(draw) or layer == "overlay"):
        raise ValueError("Falta draw(canvas, ctx) o el video base")
    if overlay and not callable(art):
        raise ValueError("La capa frontal necesita foreground(canvas, ctx) o draw(canvas, ctx)")

    props = Context(words=[], events={}, style={}, captionGroups=[], pauses=[], sequences=[],
                    presenter=[], dialogueSubtitles=[], embeddedCaptions=False)
    props.update(job.get("props") or {})
    props.update(duration=duration, fps=FPS, width=WIDTH, height=HEIGHT, pixelWidth=width, pixelHeight=height,
                 episode=episode, assets=episode / "assets", durationMs=duration * 1000 / FPS)
    subtitles = Subtitles(episode, props.style)
    progressive = None
    if (not captions and layer != "base" and not props.embeddedCaptions
            and props.style.get("captionTreatment") in ("lupa", "progressive")):
        progressive = PhraseSubtitles(episode, props.style, scene.get("CAPTION_EMPHASIS"))
    presenter = Presenter()
    shots = Shots3D(props)
    pixels = bytearray(width * height * 4)
    info = skia.ImageInfo.Make(width, height, skia.kRGBA_8888_ColorType, skia.kPremul_AlphaType)
    surface = skia.Surface.MakeRasterDirect(info, pixels)
    canvas = surface.getCanvas()
    canvas.scale(width / WIDTH, height / HEIGHT)
    timed = dict(drawMs=0., overlayMs=0., encodeMs=0.)
    visible = 0
    try:
        with encoder(output, width, height, layer == "base") if stills is None else nullcontext() as write:
            for frame in frames:
                now = time.perf_counter()
                ms = frame * 1000 / FPS
                shots.release(frame)
                ctx = Context(props, frame=frame, t=frame / FPS, timeMs=ms, appearance=None, progress=0.,
                              shot3d=lambda name, at=frame: shots.read(name, at),
                              caption=active(props.captionGroups or props.words, ms))
                canvas.clear(skia.ColorBLACK)
                if video:
                    canvas.drawImageRect(video.read(frame), RECT(0, 0, WIDTH, HEIGHT), LINEAR)
                else:
                    invoke(draw, canvas, ctx)
                drawn = time.perf_counter()
                if layer != "base":
                    item = active(props.presenter, ms)
                    presenter.draw(canvas, ctx, item)
                    visible += int(item is not None)
                    if foreground:
                        invoke(foreground, canvas, ctx)
                    if item and art and (item["mode"] == "full" or item.get("foreground")):
                        invoke(art, canvas, ctx)
                    dialogue = active(props.dialogueSubtitles, ms)
                    if dialogue:
                        subtitles.draw(canvas, dialogue)
                    elif captions:
                        invoke(captions, canvas, ctx)
                    elif progressive and ctx.caption and ctx.caption.get("words"):
                        progressive.draw(canvas, ctx)
                    elif not props.embeddedCaptions:
                        subtitles.draw(canvas, ctx.caption)
                    elif item and item["mode"] == "full":
                        subtitles.draw(canvas, active(item.get("captions", ()), ms))
                composed = time.perf_counter()
                if stills is None:
                    write(pixels)
                else:
                    surface.makeImageSnapshot().save(str(output / f"{frame}.png"), skia.kPNG)
                timed["drawMs"] += (drawn - now) * 1000
                timed["overlayMs"] += (composed - drawn) * 1000
                timed["encodeMs"] += (time.perf_counter() - composed) * 1000
            flush = time.perf_counter()
        timed["encodeMs"] += (time.perf_counter() - flush) * 1000
    finally:
        shots.release()
        presenter.close()
        if video:
            video.close()
    return dict(engine="python", layer=layer, frames=len(frames), presenterFrames=visible,
                elapsedMs=round((time.perf_counter() - started) * 1000), **{k: int(v) for k, v in timed.items()})


if __name__ == "__main__":
    job = json.loads(Path(sys.argv[1]).read_text())
    output = Path(sys.argv[2])
    if job.get("stillFrames") is not None:
        output.mkdir(parents=True, exist_ok=True)
    protect(job)
    print(json.dumps(render(job, output)))
