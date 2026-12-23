"""Compare the two real picture engines with one workload and a shared FFmpeg encoder."""

import json
from pathlib import Path
import re
import subprocess
import tempfile
import time


ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / ".runtime/benchmark-drawing"
SCRIPTS = ROOT / "packages/postproduccion/scripts"
PYTHON = ROOT / ".runtime/python/bin/python"
WIDTH, HEIGHT, FPS, FIRST, LAST = 1080, 1920, 30, 30, 150

SKIA = """
import skia
from math import sin, cos, pi

def draw(canvas, ctx):
    t = ctx.t
    canvas.clear(0xFF122233)
    canvas.drawRect(skia.Rect.MakeXYWH(0, 1450, 1080, 470), skia.Paint(Color=0xFF245566))
    for i in range(8):
        a = pi * (t + i / 8)
        x, y = 120 + 120 * i, 1400 - abs(sin(a)) * (690 + 180 * cos(a))
        s = 20 + (y - 400) / 26
        canvas.drawOval(skia.Rect.MakeXYWH(x-s, 1460, 2*s, 20), skia.Paint(Color=0xFF122233, AntiAlias=True))
        canvas.drawCircle(x, y, 50, skia.Paint(Color=0xFFEE8833 if i%2 else 0xFF55CCBB, AntiAlias=True))
        canvas.drawCircle(x-14, y-15, 13, skia.Paint(Color=0xFFFFFEEE, AntiAlias=True))
"""

REACT = """
import React from 'react';
export default function Scene({frame}) {
  const t = frame/30;
  return <svg width="1080" height="1920">
    <rect width="1080" height="1920" fill="#122233" />
    <rect y="1450" width="1080" height="470" fill="#245566" />
    {Array.from({length:8}, (_,i) => {
      const a = Math.PI * (t + i/8);
      const x = 120 + 120*i, y = 1400 - Math.abs(Math.sin(a)) * (690 + 180*Math.cos(a));
      const s = 20 + (y-400)/26;
      return <g key={i}>
        <ellipse cx={x} cy="1470" rx={s} ry="10" fill="#122233" />
        <circle cx={x} cy={y} r="50" fill={i%2 ? '#EE8833' : '#55CCBB'} />
        <circle cx={x-14} cy={y-15} r="13" fill="#FFFEEE" />
      </g>
    })}
  </svg>;
}
"""


def timed(command):
    start = time.perf_counter()
    subprocess.run(command, check=True, timeout=240)
    return round((time.perf_counter() - start) * 1000)


def render(engine):
    python = engine == "python"
    scene = OUT / ("movie.py" if python else "movie.tsx")
    scene.write_text(SKIA if python else REACT)
    job = dict(entry=str(scene), props={}, duration=6 * FPS, assets=str(OUT / "assets"))
    if python:
        job.update(episode=str(OUT), width=WIDTH, height=HEIGHT, fps=FPS, layer="all", first=FIRST, last=LAST,
                   stillFrames=list(range(FIRST, LAST)))
        driver = [PYTHON, "-I", "-B", SCRIPTS / "compose_python.py"]
    else:
        job.update(scale=1, range=[FIRST, LAST - 1], frames=None)
        driver = ["node", SCRIPTS / "compose.mjs"]
    path = OUT / f"{engine}.json"
    path.write_text(json.dumps(job))
    output = OUT / f"{engine}.mp4"
    with tempfile.TemporaryDirectory(dir=OUT) as frames:
        draw = timed([*driver, path, frames])
        if {p.stem for p in Path(frames).glob("*.png")} != set(map(str, range(FIRST, LAST))):
            raise ValueError(f"Fotogramas inesperados en {engine}")
        encode = timed(["ffmpeg", "-v", "error", "-y", "-framerate", str(FPS), "-start_number", str(FIRST),
                        "-i", Path(frames) / "%d.png", "-an", "-vf", "setsar=1", "-c:v", "libx264",
                        "-crf", "15", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-movflags", "+faststart", output])
    stream, = json.loads(subprocess.check_output(
        ["ffprobe", "-v", "error", "-show_streams", "-of", "json", output]))["streams"]
    expected = dict(width=WIDTH, height=HEIGHT, nb_frames=str(LAST-FIRST), avg_frame_rate=f"{FPS}/1",
                    codec_name="h264", pix_fmt="yuv420p")
    if any(stream.get(k) != v for k, v in expected.items()):
        raise ValueError(f"Salida inesperada en {engine}")
    return dict(drawPngMs=draw, encodeMs=encode, totalMs=draw+encode, bytes=output.stat().st_size)


def main():
    (OUT / "assets").mkdir(parents=True, exist_ok=True)
    results = dict(width=WIDTH, height=HEIGHT, fps=FPS, first=FIRST, lastExclusive=LAST, frames=LAST-FIRST,
                   tokens=None, encoding="libx264 veryfast crf 15 yuv420p")
    for engine in ("python", "remotion"):
        results[engine] = render(engine)
        print(engine, results[engine], flush=True)
    log = subprocess.run(["ffmpeg", "-i", OUT / "python.mp4", "-i", OUT / "remotion.mp4",
                          "-lavfi", "ssim", "-f", "null", "-"], check=True, capture_output=True, text=True)
    results["ssim"] = float(re.search(r"All:([\d.]+)", log.stderr).group(1))
    (OUT / "benchmark.json").write_text(json.dumps(results, indent=2) + "\n")
    print(json.dumps(results, indent=2))
    if results["ssim"] < .99:
        raise ValueError("La comparación de las geometrías falló")


if __name__ == "__main__":
    main()
