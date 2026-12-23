"""Prepare a trusted, editable Miniaturas shot outside the read-only drawing process."""

import argparse
import fcntl
import json
import math
import os
from pathlib import Path
import re
import resource
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time

from media import FPS, asset, checksum, digest, local, read, save
import techniques

ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}")
PACK = "creative/techniques/miniaturas-3d/1"
CLOCK = ("data/voice-clock.json", "data/alignment.json")
FLAGS = ["-std=c++17", "-O3", "-Werror=date-time"]
RGB = ["-map", "0:v:0", "-an", "-pix_fmt", "rgb24", "-c:v", "rawvideo", "-threads", "1",
       "-f", "hash", "-hash", "sha256", "-"]
DRIVER = r"""
#include <miniaturas.hpp>
#include <cstdio>
#include <cstdlib>
#include <cstring>

namespace shot3d {
    int width, height, first, end;
    int count;
    char** values;
    double param(const char* key, double fallback=0) {
        for (int k=0; k<count; k+=2)
            if (!std::strcmp(key, values[k])) return std::atof(values[k+1]);
        return fallback;
    }
}
#include SOURCE
int main(int argc, char** argv) {
    using namespace shot3d;
    width = std::atoi(argv[1]); height = std::atoi(argv[2]);
    first = std::atoi(argv[3]); end = std::atoi(argv[4]);
    count = argc-5; values = argv+5;
    miniaturas::Renderer renderer(width, height);
    for (int frame=first; frame<end; ++frame) {
        try {
            miniaturas::Model model;
            miniaturas::Camera camera;
            miniaturas::Light light;
            draw3d(model, camera, light, frame, frame/30.0);
            const auto& rgb = renderer.render(model, camera, light, frame);
            if (std::fwrite(rgb.data(), 1, rgb.size(), stdout) != rgb.size()) return 2;
        } catch (const std::exception& error) {
            std::fprintf(stderr, "Fotograma %d: %s\n", frame, error.what());
            return 1;
        }
    }
    return std::fflush(stdout) == 0 ? 0 : 2;
}
"""


def geometry(first, count, width):
    if (not all(type(v) is int for v in (first, count, width)) or first < 0 or count < 1
            or first + count > 2**31 - 1 or not 9 <= width <= 1080 or width % 9):
        raise ValueError("Se requiere un intervalo de fotogramas [inicio, fin) y ancho 9:16 hasta 1080")
    return width * 16 // 9


def metadata(ep):
    folder = techniques.checked(ep / "assets/shot3d")
    if not folder.exists():
        return
    files = {p.name for p in folder.iterdir() if p.name != ".DS_Store"}
    for name in sorted(f for f in files if f.endswith(".json")):
        key = name[:-5]
        row = read(local(folder, name))
        if (not ID.fullmatch(key) or not isinstance(row, dict) or row.get("stale")
                or row.get("version") != 1 or row.get("fps") != FPS
                or row.get("file") != f"shot3d/{key}.mp4" or f"{key}.mp4" not in files
                or row.get("height") != geometry(row.get("firstFrame"), row.get("frames"), row.get("width"))
                or row.get("key") != checksum({k: v for k, v in row.items() if k not in ("key", "sha256")})):
            raise ValueError(f"Plano 3D ausente o desactualizado: {key}. Vuelve a prepararlo con shot3d.py")
        files.remove(name)
        files.remove(f"{key}.mp4")
        yield key, row
    if files:
        raise ValueError(f"Recurso 3D sin índice válido: {sorted(files)[0]}")


def catalog(ep):
    """Only the five presentation fields are visible to a scene."""
    return {key: {k: row[k] for k in ("file", "firstFrame", "frames", "width", "height")}
            for key, row in metadata(Path(ep).resolve())}


def validate_shots(ep, sources=None, *, width=None, frames=None):
    """Never compile or launch a process while validating or resuming a sealed episode."""
    ep = Path(ep).resolve()
    known = dict(sources) if sources is not None else None

    def fingerprint(name):
        return known.get(name) if known is not None else digest(local(ep, name))

    for key, row in metadata(ep):
        deps = row.get("inputs")
        if (not isinstance(deps, dict) or row.get("source") not in deps or f"{PACK}/miniaturas.hpp" not in deps
                or not all(p.startswith("creative/") or p in CLOCK for p in deps)
                or any((ep / p).exists() != (p in deps) for p in CLOCK)
                or any(fingerprint(p) != sha for p, sha in deps.items())
                or fingerprint("assets/" + row["file"]) != row.get("sha256")):
            raise ValueError(f"Cambió el generador, el reloj o el recurso 3D {key}. Vuelve a prepararlo")
        if width is not None and row["width"] < width:
            raise ValueError(f"El plano 3D {key} es de ensayo. Regenera sin --width para la entrega")
        if frames is not None and row["firstFrame"] + row["frames"] > frames:
            raise ValueError(f"El plano 3D {key} excede el reloj de la voz")


def run(args, env, cwd, *, stdin=subprocess.DEVNULL, timeout=60):
    result = subprocess.run(args, env=env, cwd=cwd, stdin=stdin, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=timeout)
    if result.returncode:
        raise RuntimeError(f"{args[0]}: {result.stderr[-2400:].decode(errors='replace')}")
    return result.stdout.decode().strip()


def compile_info(ep, tmp, env, source):
    main = tmp / "main.cpp"
    main.write_text(DRIVER.replace("#include SOURCE", f'#include "{source}"'))
    args = ["clang++", *FLAGS, "-I", PACK, "-I", ".", main]
    tool = run(["clang++", "--version"], env, ep)
    # Ask the same preprocessor to find transitive user headers, including paths containing spaces.
    deps = run([*args, "-MM", "-MT", "shot"], env, ep)
    inputs = {}
    for item in shlex.split(deps.split(":", 1)[1].replace("\\\n", " ")):
        if Path(item) == main:
            continue
        # Apple Clang reports its SDK metadata even with -MM (user headers only).
        if (sys.platform == "darwin" and item.startswith(("/Applications/Xcode", "/Library/Developer/"))
                and item.endswith(".sdk/SDKSettings.json")):
            tool += digest(Path(item))
            continue
        name = str((ep / item).relative_to(ep))
        path = asset(ep, name, "creative")
        if path.name == "miniaturas.hpp" and name != f"{PACK}/miniaturas.hpp":
            raise ValueError("El generador debe incluir la cabecera Miniaturas fijada")
        inputs[name] = digest(path)
    if source not in inputs or f"{PACK}/miniaturas.hpp" not in inputs:
        raise ValueError("Faltan las fuentes del plano 3D")
    return args, inputs, checksum(dict(driver=DRIVER, source=source, compiler=tool, flags=FLAGS, inputs=inputs))


def compile_cached(cache, args, key, env, ep, tmp):
    executable, receipt = cache / "draw", cache / "build.json"
    try:
        data = read(local(cache, "build.json"))
        if data["key"] == key and digest(local(cache, "draw")) == data["sha256"] and os.access(executable, os.X_OK):
            return executable, True
    except (OSError, ValueError, TypeError, KeyError):
        pass
    run([*args, "-o", tmp / "draw"], env, ep)
    os.replace(tmp / "draw", executable)
    save(receipt, dict(key=key, sha256=digest(executable)))
    return executable, False


def limits():
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (1024 * 1024, 1024 * 1024))


def encode(executable, row, params, env, tmp):
    target = tmp / "shot.mp4"
    width, height, first, count = (row[k] for k in ("width", "height", "firstFrame", "frames"))
    args = [executable, str(width), str(height), str(first), str(first + count)]
    for name, value in sorted(params.items()):
        args.extend([name, str(value)])
    # The native generator is trusted local episode code. On the studio Mac additionally
    # prohibit writes, network access and launching other programs during the draw.
    if sys.platform == "darwin":
        policy = ('(version 1)(allow default)(deny network*)(deny file-write*)(deny process-fork)'
                  '(deny process-exec)(allow process-exec (literal ' + json.dumps(str(executable)) + '))')
        args = ["/usr/bin/sandbox-exec", "-p", policy, *args]
    timeout = 60 + 2 * count
    with tempfile.TemporaryFile(dir=tmp) as errors:
        proc = subprocess.Popen(args, env=env, cwd=tmp, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=errors, start_new_session=True, preexec_fn=limits)
        try:
            raw = run(["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-f", "rawvideo",
                       "-pixel_format", "rgb24", "-video_size", f"{width}x{height}", "-framerate", str(FPS),
                       "-i", "-", "-an", "-c:v", "libx264rgb", "-crf", "0", "-preset", "veryfast",
                       "-g", "15", "-threads", "2", "-pix_fmt", "rgb24", target, *RGB],
                      env, tmp, stdin=proc.stdout, timeout=timeout)
            proc.wait(timeout=5)
            if proc.returncode:
                raise RuntimeError("El generador 3D terminó con error")
        except BaseException as error:
            if proc.poll() is None:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()
            errors.seek(max(0, errors.tell() - 2000))
            details = errors.read().decode(errors="replace").strip()
            if details and isinstance(error, Exception):
                raise RuntimeError(f"{error}\n{details}") from error
            raise
        finally:
            proc.stdout.close()
    info = json.loads(run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", target], env, tmp))
    streams = info["streams"]
    if (len(streams) != 1 or streams[0].get("codec_name") != "h264" or streams[0].get("pix_fmt") != "gbrp"
            or streams[0].get("avg_frame_rate") != f"{FPS}/1" or streams[0].get("nb_frames") != str(count)
            or streams[0].get("width") != width or streams[0].get("height") != height
            or abs(float(streams[0]["duration"]) - count / FPS) > .00001 or float(streams[0]["start_time"]) != 0):
        raise ValueError("Duración, color o resolución incorrectos en el recurso 3D")
    decoded = run(["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-threads", "2", "-i", target, *RGB],
                  env, tmp, timeout=timeout)
    if not raw.startswith("SHA256=") or decoded != raw:
        raise ValueError("El plano 3D decodificado no conserva los píxeles RGB originales")
    return target


def cached(folder, name, key):
    try:
        row = read(local(folder, name + ".json"))
        if (row["key"] == key and row["sha256"] == digest(local(folder, name + ".mp4"))):
            return row["sha256"]
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return None


def install(out, name, row, cache, tmp):
    """Commit only a checked clip. Restore the prior bytes if index installation fails."""
    target, receipt = out / (name + ".mp4"), out / (name + ".json")
    staged, backup = tmp / "shot.mp4", tmp / "previous.mp4"
    save(tmp / "index.json", row)
    if not staged.exists():
        os.replace(tmp / "index.json", receipt)
        return
    if target.is_file():
        # Same-volume link preserves the previous clip without copying a full-HD stream.
        os.link(target, backup)
    if backup.exists() and receipt.exists():
        try:
            previous = read(receipt)
            if previous["width"] != row["width"] and not previous.get("stale"):
                if digest(backup) == previous["sha256"]:
                    os.link(backup, tmp / "other.mp4")
                    os.replace(tmp / "other.mp4", cache / "other.mp4")
                    save(cache / "other.json", previous)
        except (OSError, ValueError, KeyError, TypeError):
            pass  # A corrupt or unavailable cache cannot invalidate the new verified clip.
    os.replace(staged, target)
    try:
        os.replace(tmp / "index.json", receipt)
    except BaseException:
        if backup.exists():
            os.replace(backup, target)
        else:
            target.unlink()
        raise


def build(ep, source, name, start, end, width, params, cache, out, tmp):
    env = {k: os.environ[k] for k in ("PATH", "LANG", "LC_ALL") if k in os.environ}
    env.update(HOME=str(tmp), TMPDIR=str(tmp))
    height = geometry(start, end - start, width)
    if any(not re.fullmatch(r"[a-zA-Z_]\w*", k) or not math.isfinite(v) for k, v in params.items()):
        raise ValueError("Parámetro 3D inválido")
    if not re.fullmatch(r"creative/[\w ./-]+\.cpp", source) or source.startswith("creative/techniques/"):
        raise ValueError("Usa un generador editable .cpp de creative/")
    asset(ep, source, "creative")
    compiler = shutil.which("clang++")
    if not compiler or not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        raise ValueError("El recurso 3D requiere clang++, ffmpeg y ffprobe")
    pinned = techniques.verify_pins(ep)
    pack = techniques.pin(ep, techniques.catalog_root(), "miniaturas-3d", 1)
    techniques.verify_pins(ep, pinned)
    args, inputs, code = compile_info(ep, tmp, env, source)
    for clock in CLOCK:
        if (ep / clock).exists():
            inputs[clock] = digest(local(ep, clock))
    if CLOCK[0] in inputs:
        duration = read(local(ep, CLOCK[0]))["source"]["durationMs"]
        if end > math.ceil(duration * FPS / 1000):
            raise ValueError("El plano excede el reloj de la voz")
    row = dict(version=1, file=f"shot3d/{name}.mp4", source=source, inputs=inputs, params=params,
               firstFrame=start, frames=end - start, fps=FPS, width=width, height=height,
               compilerKey=code, technique=pack["sha256"], bridge=digest(Path(__file__)),
               encoder=run(["ffmpeg", "-version"], env, tmp).splitlines()[0])
    key = row["key"] = checksum(row)
    current = cached(out, name, key)
    reused = current is not None
    build_reused = None
    if not current:
        current = cached(cache, "other", key)
        if current:
            os.link(cache / "other.mp4", tmp / "shot.mp4")
            reused = True
        else:
            executable, build_reused = compile_cached(cache, args, code, env, ep, tmp)
            current = digest(encode(executable, row, params, env, tmp))
    if any(digest(local(ep, path)) != value for path, value in inputs.items()):
        raise ValueError("Las fuentes 3D cambiaron durante el render")
    row["sha256"] = current
    install(out, name, row, cache, tmp)
    return dict(id=name, file="assets/" + row["file"], firstFrame=start, frames=end - start, width=width,
                height=height, reused=reused, buildReused=build_reused, sha256=current)


def prepare(ep, source, start, end, *, width=1080, name=None, params=None):
    ep = Path(ep).resolve(strict=True)
    name = name or Path(source).stem
    if not ID.fullmatch(name):
        raise ValueError("Usa un identificador 3D breve sin espacios")
    if (ep / "work/render.json").exists() or (ep / "output/render.json").exists():
        raise ValueError("No se modifican planos de una entrega sellada")
    started = time.monotonic()
    # Lock on the installed bridge, not the episode, to bound native work across projects.
    with Path(__file__).open("rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        out = techniques.checked(ep / "assets/shot3d")
        cache = techniques.checked(ep / "work/shot3d" / name)
        out.mkdir(exist_ok=True, parents=True)
        cache.mkdir(exist_ok=True, parents=True)
        receipt = techniques.checked(out / (name + ".json"))
        techniques.checked(out / (name + ".mp4"))
        try:
            with tempfile.TemporaryDirectory(dir=cache) as temp:
                result = build(ep, source, name, start, end, width, params or {}, cache, out, Path(temp))
        except BaseException:
            try:
                record = read(receipt)
                if isinstance(record, dict):
                    save(receipt, dict(record, stale=True))
            except (OSError, ValueError):
                pass  # Keep the generator diagnostic even if its prior receipt was already unreadable.
            raise
    return dict(result, elapsedMs=round((time.monotonic() - started) * 1000))


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--episode", required=True, type=Path)
    parser.add_argument("--source", required=True, help="creative/plano.cpp con draw3d(Model&, Camera&, Light&, int frame, double t)")
    parser.add_argument("--id", help="Por defecto se usa el nombre del archivo sin .cpp")
    parser.add_argument("--start", required=True, type=int, help="Primer fotograma absoluto a 30 fps")
    parser.add_argument("--end", required=True, type=int, help="Primer fotograma excluido")
    parser.add_argument("--width", default=1080, type=int, choices=(540, 1080))
    parser.add_argument("--param", action="append", default=[], help="nombre=valor numérico para shot3d::param")
    args = parser.parse_args()
    params = {}
    for item in args.param:
        name, value = item.split("=", 1)
        params[name] = float(value)
    print(json.dumps(prepare(args.episode, args.source, args.start, args.end, width=args.width, name=args.id,
                             params=params), ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.SubprocessError) as exc:
        sys.exit(f"No se pudo preparar el plano 3D: {exc}")
