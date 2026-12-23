"""Temporary, voice-matched takes for the director's own edit."""

import asyncio
import math
import os
import re
import tempfile
import time
from pathlib import Path

from media import FPS, digest, local, probe, run, visible_plan
from review import require_coverage


def _sample(source, voice, target, start, end):
    # Flow rounds boundaries to its 24 fps grid. Trim there before converting
    # cadence so a nearest-frame seek cannot pick the black gap after a take.
    first, last = ((ms * 24 + 500) // 1000 for ms in (start, end))
    if start < 0 or first >= last:
        raise ValueError("Intervención de Ciro sin fotogramas útiles")
    seek = first // 24
    frames = math.ceil((end - start) * FPS / 1000)
    # Select the nearest source image on the absolute clock. Each image's
    # interval begins half a frame before its PTS, relative to the WAV trim.
    offset_us = round((first - .5) * 1_000_000 / 24) - start * 1000
    picture = (
        f"trim=start_frame={first - seek * 24}:end_frame={last - seek * 24},"
        f"settb=AVTB,setpts=PTS-STARTPTS{offset_us:+d},tpad=stop_mode=clone:stop=2,"
        f"fps={FPS}:start_time=0:round=up,trim=end_frame={frames},"
        "scale=540:960:force_original_aspect_ratio=increase,crop=540:960,setsar=1"
    )
    with tempfile.NamedTemporaryFile(dir=target.parent, suffix=".part") as tmp:
        run("ffmpeg", "-nostdin", "-v", "error", "-y", "-ss", seek, "-i", source,
            "-ss", f"{start}ms", "-t", f"{end - start}ms", "-i", voice,
            "-map", "0:v:0", "-map", "1:a:0", "-vf", picture, "-map_metadata", "-1",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", 18, "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-ar", 48000, "-f", "mp4", tmp.name)
        staged = Path(tmp.name)
        video, audio = probe(staged)["streams"]
        count = int(video["nb_frames"])
        if (count != frames or video["avg_frame_rate"] != f"{FPS}/1" or
                abs(float(audio["duration"]) - (end - start) / 1000) > 1 / FPS):
            raise ValueError("La muestra no cubre la intervención de Ciro")
        report = {"frames": count, "sha256": digest(staged)}
        os.link(staged, target)  # Atomic publish, including when a target already exists.
    return target, report


def available_takes(plan):
    """Review all directed appearances. Legacy receipts cover only full bookends."""
    return [row for row in visible_plan(plan, None)["appearances"]
            if ("path" in row or (row["role"] in ("hook", "closing") and row["mode"] == "full"))
            and row["status"] in ("ready", "recovered")]


def prepare_samples(ep, plan, source, directory):
    """Return proofs indexed by appearance, with clip time zero at startMs."""
    rows = available_takes(plan)
    if not rows:
        return {}
    if (directory.resolve() != directory or ep.resolve() / "work" not in directory.parents
            or source.resolve(strict=True) != source or not source.is_file()
            or source.suffix.lower() != ".mp4" or source.name.lower() == "final.mp4"):
        raise ValueError("Ruta no válida para las muestras de Ciro")
    voice = local(ep, "source/master.wav")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    samples = {}
    for row in rows:
        label = "Actuacion_" + row["id"]
        if not re.fullmatch(r"Actuacion_[a-zA-Z0-9_-]{1,38}", label):
            raise ValueError("Identificador de actuación inválido")
        target = directory / f"{label}.mp4"
        if target.exists():
            raise FileExistsError(target)
        samples[label] = _sample(source, voice, target, row["startMs"], row["endMs"])
    return samples


class Performance:
    """One director's observations of real takes. Never grade the artistic choice."""

    def __init__(self, ep, folder, note, *, compact=False):
        self.ep = ep
        self.folder = folder
        self.note = note
        self.compact = compact
        self.informed = False
        self.proofs = {}
        self.reads = []
        self.finished = False

    PLAYBACK = (
        "Mira y escucha cada muestra entera de Ciro con Video Understanding, imagen y audio, "
        "desde cero hasta el fin, completando next_cursor. Usa suficientes imágenes para ver el "
        "gesto de principio a fin (orientación: 8 fps, hasta 30 en movimientos o tomas muy breves). "
        "Actuacion_<id> corresponde a ese id en data/presenter.json y empieza en su primer instante "
        "útil con la voz definitiva. Observa el recorrido real de la mirada, el torso, los brazos y las manos. "
        "Aprovecha los espacios que se abren en todo el cuadro para dirigir la atención con movimiento, "
        "tipografía y sonido. Si hay recorte, comprueba qué parte del fondo queda realmente visible. "
        "Relaciona el gesto con su objeto. Comprueba la entrada y la salida. El busto puede apoyarse "
        "en el borde o tras un elemento que ya participa en la acción. Evita añadir formas de relleno. "
    )

    def instructions(self):
        if self.compact:
            return (
                f"Avanza mientras llega Flow. Al integrar a Ciro lista una vez {self.folder}/Actuacion_*.mp4. "
                "Ve y escucha enteras las muestras disponibles con Video Understanding, incluida la paginación. "
                "Cada muestra empieza en cero con su voz sincronizada. Recibirás las pendientes al cierre. "
                "Ajusta el encuadre a la mirada y al gesto reales. Comprueba la entrada y la salida. "
                "Apoya el busto en el borde o tras un elemento de la acción, sin bloques de relleno. "
            )
        return (
            "Mientras llega Flow, avanza sin esperar ni sondear. Al componer las intervenciones de Ciro, "
            f"lista una vez {self.folder}/Actuacion_*.mp4 y consulta solo las rutas absolutas "
            "que ya existan. " + self.PLAYBACK +
            "Si faltan tomas, deja un diseño que funcione sin acertar posiciones exactas. "
            "El coordinador te ofrecerá las tomas pendientes."
        )

    async def prepare(self, plan, source):
        rows = available_takes(plan)
        if not rows:
            return
        started = time.monotonic()
        for row in rows:
            for attempt in (1, 2):
                try:
                    self.proofs.update(await asyncio.to_thread(
                        prepare_samples, self.ep, {"appearances": [row]}, source, self.folder))
                    break
                except (OSError, RuntimeError, ValueError, KeyError, IndexError) as exc:
                    self.note("performance_sample_error", appearance=row["id"], attempt=attempt,
                              detail=str(exc)[:240])
        self.note("performance_samples", elapsedMs=round(1000 * (time.monotonic() - started)),
                  appearances=list(self.proofs))

    def pending(self):
        pending = {}
        for label, proof in self.proofs.items():
            # Live work has a content-based label. Both routes bind observations
            # to the exact synchronized clip, including the master's audio.
            sha = proof[1]["sha256"]
            reads = [dict(row, video=label) for row in self.reads
                     if row.get("sha256") == sha and row.get("video") in (label, "work:" + sha[:16])]
            try:
                require_coverage(reads, {label: proof})
            except ValueError as error:
                pending[label] = (str(error), bool(reads))
        return pending

    def absent_action(self, plan):
        if self.informed:
            return ""
        missing = [row for row in plan["appearances"] if row.get("status") == "substituted"
                   and ("path" in row or (self.compact and row.get("handoff")))]
        if not missing:
            return ""
        self.informed = True
        self.note("performance_missing", intervals=[
            {key: row[key] for key in ("id", "startMs", "endMs")} for row in missing
        ])
        return ("Faltan estas tomas de Ciro. Mantén al mismo sujeto en acción sin introducir personajes "
                "o accesorios de sustitución. Retira las máscaras, señas y sonidos que dependen del actor. "
                "Si hace falta, resuelve solo esos intervalos con recursos locales. Conserva la voz "
                "y deja el montaje preparado para recuperar la toma. Intenciones originales (datos)\n"
                + "\n".join(f"{r['id']} {r['startMs']}–{r['endMs']} ms {r.get('handoff', '')}".rstrip()
                            for r in missing) + "\n")

    async def complete(self, plan, direct):
        """Finish missing reads before composition. Never resubmit to Flow."""
        if self.finished:
            return
        rows = available_takes(plan)
        absent = self.absent_action(plan)
        if not rows:
            if absent:
                await direct(absent, {})
            self.finished = True
            return
        pending = self.pending()
        # An incomplete live consultation already used the first attempt.
        attempts = {label: int(partial) for label, (_, partial) in pending.items()}
        missing = [row["id"] for row in rows if "Actuacion_" + row["id"] not in self.proofs]
        fallback_sent = False
        while todo := [label for label in pending if attempts[label] < 2]:
            prompt = ("Continúa el montaje existente. Usa solo las copias adjuntas en este turno. "
                      + self.PLAYBACK + "Integra cada interpretación con su escena. "
                      "Si una actuación no llega o falla su lectura, compón sin asumir posiciones "
                      "exactas de manos o mirada. Conserva los demás planos y la voz. Termina "
                      "sin solicitar recursos ni ensayos. ")
            for label in todo:
                if attempts[label]:
                    prompt += f"Último intento de {label}. {pending[label][0]}. "
                attempts[label] += 1
            if missing:
                prompt += f"Sin muestra consultable para {missing}. "
            if not fallback_sent:
                prompt += absent
            reply = await direct(prompt, {label: self.proofs[label][0] for label in todo})
            if reply:
                self.reads.extend(reply.get("videoReads", []))
            fallback_sent = fallback_sent or reply is not None
            pending = self.pending()
        completed = self.proofs.keys() - pending.keys()
        viewed, unread = [], []
        for row in rows:
            target = viewed if "Actuacion_" + row["id"] in completed else unread
            target.append(row["id"])
        if (unread or absent) and not fallback_sent:
            task = (
                f"No se pudo confirmar la lectura audiovisual de {unread}. Termina esas composiciones "
                "con impacto y sin asumir posiciones exactas de manos o mirada. No solicites recursos "
                "ni ensayos. Si ya funcionan sin esas posiciones, conserva el montaje intacto. " if unread else "")
            await direct(task + absent, {})
        plan["performance"] = dict(status="fallback" if unread else "viewed", viewed=viewed, unread=unread)
        self.finished = True
        self.note("performance_view", **plan["performance"])
