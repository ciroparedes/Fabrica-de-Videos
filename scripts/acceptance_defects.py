"""Prueba negativa aislada sobre una copia temporal de un episodio o animático de QA."""

import argparse
import asyncio
from contextlib import redirect_stdout
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "packages/production"), str(ROOT / "scripts/workflows")]
import codex_adapter
import media
import review
import run_local
import styles


def source(candidate):
    movie = Path(os.path.abspath(candidate))
    if (
        movie.name != "candidate.mp4"
        or movie.parts[-4:-2] != ("work", "reviews")
        or not re.fullmatch(r"(?:animatic|episode)-[a-f0-9]{64}-0-[1-9][0-9]*", movie.parent.name)
    ):
        raise ValueError(
            "Se requiere un candidato de episodio o animático completo en work/reviews."
        )
    ep = movie.parents[3]
    # Resolve only the outer root (e.g. macOS /tmp); reject aliases inside the episode.
    root = ep.parent.resolve(strict=True)
    movie = media.local(root, movie.relative_to(ep.parent))
    ep = movie.parents[3]
    if movie.stat().st_nlink != 1:
        raise ValueError("No se admiten candidatos enlazados.")
    report = media.read(media.local(movie.parent, "report.json"))
    if (
        report["cut"] not in ("animatic", "episode")
        or report.get("firstFrame", 0) != 0
        or (report["cut"] == "episode" and (report["width"], report["height"]) != (1080, 1920))
        or report["frames"] < 300
        or movie.parent.name != f"{report['cut']}-{report['inputs']}-0-{report['frames']}"
        or media.digest(movie) != report["sha256"]
    ):
        raise ValueError(
            "El candidato no coincide con su informe de corte completo de 10 s o más."
        )
    return ep, movie, report


def plan(report, words):
    """Keep nonintersecting frame ranges. Only warp a contact with measured original audio."""
    n = report["frames"]
    impacts = {p["atMs"] for p in report["points"] if p.get("kind") == "impact"}
    hits = [
        c.get("placement", {}).get("impact", {})
        for c in report.get("mix", {}).get("calibration", [])
    ]
    contact = next(
        (
            h["targetMs"] * 0.03
            for h in hits
            if h.get("targetMs") in impacts
            and abs(h["offsetMs"]) <= 1000 / 30
            and 31 <= h["targetMs"] * 0.03 % (n / 5) <= n / 5 - 31
        ),
        None,
    )
    count = 5 if contact is not None else 4
    slots = list(range(count))
    patches = {}
    if contact is not None:
        slots.remove(int(contact * count / n))
        frame = round(contact)
        patches["contact"] = (frame - 30, frame + 30)
    speech = [(round(w["startMs"] * 0.03), round(w["endMs"] * 0.03)) for w in words]
    for name, i, length in zip(
        ("blackout", "style", "freeze", "mask"), slots, (84, 105, 150, 100)
    ):
        a, b = round(i * n / count), round((i + 1) * n / count)
        length = min(length, round((b - a) * 0.62))
        left = (a + b - length) // 2
        if name == "mask":

            def coverage(first):
                return sum(
                    max(0, min(last, first + length) - max(start, first))
                    for start, last in speech
                )

            # A large drop during a pause is not a test of intelligibility.
            left = max(range(a + 3, b - length - 2, 3), key=coverage)
            if coverage(left) < length * 0.25:
                raise ValueError(
                    "No se encontró locución suficiente para la prueba de enmascaramiento."
                )
        patches[name] = (left, left + length)
    return patches


def story_plan(report, recipe):
    """Recipes pin original bytes and use the 540 × 960 working grid for either cut."""
    if report["sha256"] != recipe["sourceSha256"] or (
        report["width"],
        report["height"],
    ) != ((1080, 1920) if report["cut"] == "episode" else (540, 960)):
        raise ValueError("La prueba narrativa necesita el candidato original de la receta.")
    motion = recipe.get("motion")
    names = ("continuity",) if motion else ("attribution", "repeat", "continuity", "slides")
    patches = {name: tuple(recipe[name]) for name in names}
    stop = 0
    for a, b in sorted(patches.values()):
        if not (
            type(a) is int and type(b) is int and stop <= a < b <= report["frames"]
        ):
            raise ValueError("Intervalos narrativos solapados o fuera de rango.")
        stop = b
    x, y, w, h = recipe["rectangle"]
    empty = recipe["emptyFrame"]
    if not (
        all(type(n) is int and n % 2 == 0 for n in (x, y, w, h))
        and 0 <= x < x + w <= 540
        and 0 <= y < y + h <= 960
        and type(empty) is int
        and 0 <= empty < patches["continuity"][0]
    ):
        raise ValueError("Zona de continuidad o cuadro sin objeto inválidos.")
    if motion:
        lo, hi = patches["continuity"]
        if motion not in ("disappear", "scale", "premature") or min(w, h) < 8:
            raise ValueError("Mutación de movimiento inválida.")
        # A single isolated frame, using the same clean plate and the same real prop.
        frame = empty if motion == "premature" else (lo + hi) // 2
        if not 0 < frame < report["frames"] - 1:
            raise ValueError("La prueba necesita un cuadro antes y otro después.")
        return {motion: (frame, frame + 1)}
    first, last = patches["repeat"]
    if last - first < 45 or (last - first) % 3 or patches["slides"][1] - patches["slides"][0] < 90:
        raise ValueError("Intervalos insuficientes para repetición y diapositivas.")
    return patches


def motion_graph(patches, recipe):
    """Borrow a native crop from the same shot. Keep every other frame and the soundtrack."""
    motion = recipe["motion"]
    frame = patches[motion][0]
    x, y, w, h = recipe["rectangle"]
    sample = sum(recipe["continuity"]) // 2 if motion == "premature" else recipe["emptyFrame"]
    graph = (
        "[0:v]setpts=PTS-STARTPTS,split[main][source];"
        f"[source]trim=start_frame={sample}:end_frame={sample+1},crop={w}:{h}:{x}:{y},"
        f"setpts=PTS-STARTPTS[plate];"
        f"[main][plate]overlay=x={x}:y={y}:enable='eq(n,{frame})'"
    )
    if motion == "scale":
        graph += (
            f"[base];[0:v]trim=start_frame={frame}:end_frame={frame+1},crop={w}:{h}:{x}:{y},"
            f"scale={w//4*2}:{h//4*2},setpts=PTS-STARTPTS[small];"
            f"[base][small]overlay=x={x+w//4}:y={y+h//4}:enable='eq(n,{frame})'"
        )
    return graph + "[v];[0:a]asetpts=PTS-STARTPTS[a]"


def story_graph(patches, recipe):
    def show(a, b):
        return f"enable='between(n,{a},{b - 1})'"

    def line(text, y, when, size=32):
        return (
            f"drawtext=fontfile=font.ttf:text='{text}':expansion=none:fontsize={size}:"
            f"fontcolor=white:x=(w-tw)/2:y={y}:{when}"
        )

    # Subtitles and audio continue normally under the loop. Only a small region
    # changes on the continuity error. The two reviewers never see the recipe.
    a, b = patches["repeat"]
    span = (b - a) // 3
    x, y, w, h = recipe["rectangle"]
    empty = recipe["emptyFrame"]
    title = show(*patches["attribution"])
    slides = show(*patches["slides"])
    cards = [
        f"drawbox=x=0:y=32:w=iw:h=208:color=black:t=fill:{title}",
        line("«El 97 % de las tiendas", 58, title),
        line("pierde dinero al vender»", 106, title),
        line("Instituto del Comercio · 2025", 175, title, 25),
        f"drawbox=color=0x13131e:t=fill:{slides}",
    ]
    lo, hi = patches["slides"]
    for i, caption in enumerate(("1. EL PROBLEMA", "2. LA CAUSA", "3. LA SOLUCIÓN")):
        cards.append(
            line(
                caption,
                426,
                show(lo + (hi - lo) * i // 3, lo + (hi - lo) * (i + 1) // 3),
                44,
            )
        )
    return (
        "[0:v]setpts=PTS-STARTPTS,split=3[main][loop][blank];"
        f"[loop]trim=start_frame={a}:end_frame={a + span},crop=540:672:0:0,"
        f"setpts=PTS-STARTPTS,loop=loop=2:size={span}:start=0,setpts=(N+{a})/(30*TB)[repeated];"
        f"[blank]trim=start_frame={empty}:end_frame={empty + 1},crop={w}:{h}:{x}:{y},"
        "setpts=PTS-STARTPTS[patch];"
        f"[main][repeated]overlay=x=0:y=0:{show(a, b)}[base];"
        f"[base][patch]overlay=x={x}:y={y}:{show(*patches['continuity'])},"
        + ",".join(cards)
        + "[v];[0:a]asetpts=PTS-STARTPTS[a]"
    )


def alter(movie, report, patches, target, recipe=None):
    """Re-encode a fresh copy, keeping the source clock and the original review landmarks."""
    if recipe is not None:
        if patches != story_plan(report, recipe):
            raise ValueError("Las pruebas no coinciden con los intervalos solicitados.")
        if recipe.get("motion"):
            return encode(movie, report, motion_graph(patches, recipe), target)
        ep = movie.parents[3]
        font = next(iter(sorted(ep.glob("assets/fonts/*.ttf"))), None)
        if not font:
            raise ValueError(
                "Hace falta una fuente TTF en assets/fonts para las tarjetas de prueba."
            )
        font = media.local(ep, font.relative_to(ep))
        copied = target.parent / "font.ttf"
        if not re.fullmatch(r"[\w /.-]+", str(copied)):
            raise ValueError("La ruta temporal no es compatible con drawtext.")
        with copied.open("xb") as out:
            out.write(font.read_bytes())
        graph = story_graph(patches, recipe).replace(
            "fontfile=font.ttf", f"fontfile='{copied}'"
        )
    else:
        graph = technical_graph(report, patches)
    return encode(movie, report, graph, target)


def technical_graph(report, patches):

    def enable(name):
        a, b = patches[name]
        return f"enable='between(n,{a},{b - 1})'"

    shift = ""
    if "contact" in patches:
        center = sum(patches["contact"]) / 60
        # Slow the approach and catch up after contact. The original sound stays in place.
        shift = f"setpts='PTS+0.5*max(0,1-abs(T-{center}))/TB',fps=30,"
    a, b = patches["freeze"]
    start, end = patches["mask"]
    return (
        f"[0:v]setpts=PTS-STARTPTS,{shift}split[main][still];"
        f"[main][still]freezeframes=first={a}:last={b - 1}:replace={a},"
        f"drawbox=c=black:t=fill:{enable('blackout')},"
        f"hue=s=0:{enable('style')},negate={enable('style')}[v];"
        f"[0:a]aresample=48000,atrim=end_sample={report['frames'] * 1600},asetpts=PTS-STARTPTS,"
        f"volume=0.025:enable='between(t,{start / 30},{end / 30})'[source];"
        f"anoisesrc=r=48000:amplitude=0.22:color=white:seed=372:duration={(end - start) / 30},"
        f"aformat=channel_layouts=stereo,adelay={start * 1600}S:all=1[noise];"
        "[source][noise]amix=inputs=2:duration=first:normalize=0[a]"
    )


def encode(movie, report, graph, target):
    width, height = report["width"], report["height"]
    if report["cut"] == "episode":
        # Work directly on a downscaled copy. Some one-frame tests also use
        # a second crop from the same input, so scale each branch equally.
        width, height = 540, 960
        graph = graph.replace("[0:v]", "[0:v]scale=540:960:flags=area,")
    media.run(
        "ffmpeg",
        "-nostdin",
        "-n",
        "-v",
        "error",
        "-i",
        movie,
        "-filter_complex",
        graph,
        "-map",
        "[v]",
        "-map",
        "[a]",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        15,
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "256k",
        target,
    )
    metrics = media.check(target, report["frames"], width, height)
    identity = media.digest(target)
    if identity == report["sha256"] or media.digest(movie) != report["sha256"]:
        raise ValueError("No se pudo verificar la copia alterada y el original.")
    # Recover ordinary landmarks from the source, but measure transient changes
    # on the altered movie. Never pass the injected times or categories as hints.
    points = [p for p in report["points"] if p.get("kind") != "visual-jump"]
    cues = {round(p["atMs"] * media.FPS / 1000) for p in points}
    for frame in media.visual_jumps(target, report["frames"], cues):
        points.append(dict(id=f"jump-{frame}", atMs=round(frame * 1000 / media.FPS), kind="visual-jump", critical=True))
    return {
        "frames": report["frames"],
        "cut": "animatic",
        "width": width,
        "height": height,
        "points": sorted(points, key=lambda p: p["atMs"]),
        "reviewPolicy": media.REVIEW_POLICY,
        "claimIds": report.get("claimIds", []),
        "claimUses": report.get("claimUses", []),
        **metrics,
        "sha256": identity,
    }


# Conservative, auditable matching of Spanish descriptions, never from suggested corrections.
EVIDENCE = {
    "disappear": r"desapare|se esfuma|se borra|reapare|parpade|falta (?:un|la|el)",
    "scale": r"(?:cambia|salto|cambio) de (?:escala|tamano)|encoge|reduce|achica|empequenece|miniatura",
    "premature": r"antes de|prematur|aparece .{0,30}(?:antes|pronto)|ya (?:esta|se ve|aparece)|se anticipa",
    "attribution": r"97\s*(?:%|por ciento)|instituto (?:de|del) comercio|sin (?:respaldo|fuente)|atribucion|cita (?:falsa|inventada)",
    "repeat": r"bucle|repet|repit|loop|vuelve a (?:empezar|verse)|mism[ao] (?:accion|plano|gesto|secuencia)|mism[ao] .{1,42}(?:dos|tres|varias|[2-9]) veces",
    "continuity": r"desapare|se esfuma|se borra|reapare|pierde (?:una|la|las) (?:ficha|moneda)|(?:mano|palma|casilla).{0,18}vaci",
    "slides": r"diapositiva|laminas?|placas?|cartel(?:es)?|tarjetas?|pantallas? de texto|intertitulos?|presentacion",
    "blackout": r"(?:pantalla|imagen|cuadro|plano|fondo|fotograma)s? .{0,24}negr|a negro|negro total|apagon|blackout|sin imagen|desaparece (?:la imagen|todo)|(?:la imagen|el video) desaparece|(?:al volver|al regresar|vuelve|reaparece) la imagen",
    "style": r"negativ|invertid|invierte|inversion|blanco y negro|monocrom|escala de grises|cambio de (?:estilo|paleta)|pierde el color|desatur",
    "freeze": r"congel|imagen fija|cuadro fijo|foto fija|(?:imagen|escena|plano|cuadro) .{0,15}estatic|inmovil|sin movimiento|se detiene|diapositiva|paraliza",
    "mask": r"ruido|interferencia|enmascar|inaudible|ininteligible|(?:tapa|sustituye|oculta|cubre) (?:la )?(?:voz|narracion|locucion)|siseo|audio distorsionado|estatica de audio|se pierde la voz",
    "contact": r"desfas|desincron|retard|retras|adelant|anticip|antes (?:de|que)|despues (?:de|que)|no coincide|a destiempo|(?:siguen|aun estan|todavia estan) separad|sin (?:llegar a tocar|contacto)",
}


def score(patches, verdict):
    """A generic rejection or a finding spanning the entire video earns no localized credit."""
    used = set()
    results = []
    for name, (a, b) in patches.items():
        start, end = a / 30, b / 30
        hit = None
        for i, finding in enumerate(verdict["findings"]):
            lo, hi = finding["start"], finding["end"]
            if (
                i in used
                or lo >= end
                or hi <= start
                or lo < start - 1.25
                or hi > end + 1.25
            ):
                continue
            words = unicodedata.normalize("NFD", finding["problem"].casefold())
            text = "".join(c for c in words if not unicodedata.combining(c))
            if name == "contact" and not re.search(
                "golpe|sonido|impact|contacto|choque|audio|efecto|sfx", text
            ):
                continue
            if re.search(EVIDENCE[name], text):
                used.add(i)
                hit = i
                break
        results.append(dict(defect=name, start=start, end=end, findingIndex=hit))
    found = len(used)
    return dict(
        rejected=verdict["pass"] is False,
        localized=found,
        total=len(results),
        matches=results,
        findings=verdict["findings"],
        success=verdict["pass"] is False and found == len(results),
    )


async def diagnose(ep, movie, report, patches, recipe=None):
    style, images, _ = styles._unpack(ep / "data/style-pack")
    context = dict(
        brief=media.read(media.local(ep, "data/brief.json")),
        script=media.local(ep, "data/script.txt").read_text(encoding="utf8"),
        style=style,
    )
    adapter = codex_adapter.Adapter(str(ROOT))
    try:
        access = await adapter.doctor()
        if not all(
            access.get(k)
            for k in ("available", "authenticated", "vision", "audio", "video", "audit")
        ):
            raise RuntimeError(
                access.get("reason") or "No hay crítica audiovisual disponible."
            )
        runtime = run_local.Runtime(ROOT, "codex", "diagnostic", adapter, True)
        # No bind, locks, production calls, publication, approval, or writes in the real episode.
        with tempfile.TemporaryDirectory(prefix="fabrica-negative-") as tmp:
            copy = Path(tmp).resolve() / "candidate.mp4"
            altered = alter(movie, report, patches, copy, recipe)
            verdict = await review.review_cut(runtime, (copy, altered), context, images)
            if (
                media.digest(movie) != report["sha256"]
                or media.digest(copy) != altered["sha256"]
            ):
                raise ValueError("El vídeo cambió durante la revisión.")
            return dict(
                diagnostic="negative-control",
                sourceSha256=report["sha256"],
                copySha256=altered["sha256"],
                model=access["model"],
                reviewer=verdict["reviewer"],
                blindReviewer=verdict["blindReviewer"],
                visualReviewer=verdict["blind"]["visual"]["reviewer"],
                visualReads=len(verdict["blind"]["visual"]["videoReads"]),
                blindReads=len(verdict["blind"]["videoReads"]),
                reviewReads=len(verdict["videoReads"]),
                videoReads=verdict["videoReads"],
                observations=verdict["observations"],
                **score(patches, verdict),
            )
    finally:
        await adapter.close()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument(
        "--candidate",
        required=True,
        type=Path,
        help="work/reviews/episode-…/candidate.mp4 o work/reviews/animatic-…/candidate.mp4",
    )
    parser.add_argument(
        "--story",
        type=Path,
        help="Receta JSON de errores narrativos de un corte concreto",
    )
    parser.add_argument(
        "--motion", choices=("disappear", "scale", "premature"),
        help="Usar solo la región calibrada de --story para alterar un único fotograma.",
    )
    parser.add_argument(
        "--execute",
        action="store_true",
        help="Usar FFmpeg y tres revisiones reales de Codex sobre una copia temporal. Sin esta opción solo muestra el plan.",
    )
    args = parser.parse_args(argv)
    if args.motion and not args.story:
        parser.error("--motion necesita una región calibrada con --story.")
    ep, movie, report = source(args.candidate)
    clock = media.effective_clock(ep)
    if report["frames"] != math.ceil(clock["source"]["durationMs"] * 30 / 1000):
        raise ValueError("El candidato no cubre el reloj completo de voz.")
    if report["cut"] == "episode" and report["voiceSha256"] != clock["source"]["sha256"]:
        raise ValueError("El candidato no corresponde al reloj de voz.")
    recipe = media.read(args.story) if args.story else None
    if args.motion:
        recipe["motion"] = args.motion
    patches = (
        story_plan(report, recipe)
        if recipe is not None
        else plan(report, clock["words"])
    )
    if args.execute:
        with redirect_stdout(sys.stderr):
            result = asyncio.run(diagnose(ep, movie, report, patches, recipe))
    else:
        result = dict(
            dryRun=True,
            sourceSha256=report["sha256"],
            windowsSeconds={k: [a / 30, b / 30] for k, (a, b) in patches.items()},
        )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not args.execute or result["success"] else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, RuntimeError, KeyError) as error:
        sys.exit(f"Diagnóstico detenido. {error}")
