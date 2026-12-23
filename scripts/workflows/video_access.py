"""Codex Video Understanding for one turn. Only the two read methods are in scope."""

import hashlib
import json
import math
import re
import shutil
from pathlib import Path

CONNECTOR = "connector_openai_video_tool"
METADATA = "video_understanding.get_metadata"
VIEW = "video_understanding.video_view"
TOOLS = {METADATA, VIEW}


class VideoAccessError(RuntimeError):
    code = "WORKFLOW_VIDEO_ACCESS"


def settings(config):
    """These overrides apply only to a child app-server, never to the user's config."""
    extra = []
    for key, app in (config.get("apps") or {}).items():
        if key in ("_default", CONNECTOR) or app.get("enabled") is not True:
            continue
        if not re.fullmatch(r"[\w-]+", key, re.ASCII):
            raise VideoAccessError("No se puede aislar una aplicación configurada en Codex.")
        extra.append(f"apps.{key}.enabled=false")
    # Quoted dotted tool names must be keys of a TOML table, not dotted CLI overrides.
    tools = ",".join(f'"{name}"={{enabled=true}}' for name in sorted(TOOLS))
    return (
        "features.apps=true",
        "features.code_mode.enabled=false",
        "apps._default.enabled=false",
        *extra,
        f"apps.{CONNECTOR}.enabled=true",
        f"apps.{CONNECTOR}.default_tools_enabled=false",
        f"apps.{CONNECTOR}.tools={{{tools}}}",
    )


def isolated(config):
    apps = config.get("apps") or {}
    connector = apps.get(CONNECTOR) or {}
    allowed = {k for k, v in (connector.get("tools") or {}).items() if v.get("enabled") is True}
    return (
        (config.get("features") or {}).get("apps") is True
        and ((config.get("features") or {}).get("code_mode") or {}).get("enabled") is False
        and (apps.get("_default") or {}).get("enabled") is False
        and connector.get("enabled") is True
        and connector.get("default_tools_enabled") is False
        and allowed == TOOLS
        and all(app.get("enabled") is not True for key, app in apps.items() if key != CONNECTOR)
    )


def checksum(path):
    with path.open("rb") as src:
        sha = hashlib.sha256()
        for block in iter(lambda: src.read(1024 * 1024), b""):
            sha.update(block)
    return sha.hexdigest()


class VideoAccess:
    """Bind connector results to exact copies. Never persist upload handles or media data."""

    def __init__(self, folder, videos, mode="full", continuing=False, *, work_dir=None):
        if mode not in ("full", "visual", "supplement") or (mode == "supplement" and not continuing):
            raise VideoAccessError("Modalidad de evidencia inválida.")
        self.mode = mode
        self.work_dir = work_dir
        self.research = bool(work_dir and work_dir.parts[-2:] == ("work", "sources"))
        if work_dir is not None and (mode != "full" or not work_dir.is_absolute()
                                     or (work_dir.name != "work" and not self.research)
                                     or work_dir.resolve() != work_dir):
            raise VideoAccessError("Directorio de ensayos inválido.")
        self.continuing = continuing
        self.files = {}
        self.refs = {}
        self.calls = set()
        self.reads = []
        self.pages = {}
        for label, source in videos.items():
            path = Path(source).resolve(strict=True)
            if (
                not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,47}", label)
                or path.suffix.lower() not in (".mp4", ".webm")
                or path.name.lower() == "final.mp4"
                or not path.is_file()
            ):
                raise VideoAccessError("Entrada de video protegida o inválida.")
            staged = folder / (label + path.suffix.lower())
            shutil.copyfile(path, staged)
            self.files[staged] = (label, checksum(staged))

    def instructions(self):
        work = (
            f"\nOpcionalmente puedes consultar con get_metadata y video_view tus ensayos MP4 o WebM "
            f"dentro de {self.work_dir}. Usa rutas absolutas, sin enlaces ni final.mp4. "
            "Usa solo source_ref obtenidos durante este turno. Para entender el montaje con sonido "
            'usa modalities=["frames","audio"] en video_view. Escucha la locución, los silencios y '
            "los efectos mientras observas la acción y lees el texto. Para el conjunto recorre la duración "
            "en ventanas contiguas y completa next_cursor. Para juzgar movimiento, ritmo o transiciones, "
            "vuelve a los pasajes decisivos con suficiente frecuencia de imágenes para seguir la acción "
            "de antes a después. Un muestreo espaciado puede ocultar repeticiones y cambios rápidos. "
            "Si falta audio y el archivo lo tiene, pide la pista del mismo intervalo por separado. "
            "Puedes aislar fotogramas para geometría o detalle."
        ) if self.work_dir else ""
        if self.research:
            work = (f"\nPara investigar usa get_metadata sobre tus copias MP4 o WebM dentro de {self.work_dir}. "
                    "Rutas absolutas sin enlaces ni final.mp4. Usa en video_view el source_ref de este turno, "
                    'modalities=["frames","audio"] si hay sonido y completa next_cursor para cada tramo.')
        if not self.files:
            return work
        paths = "\n".join(f"{label} = {path}" for path, (label, _) in self.files.items())
        if self.mode == "visual":
            return (
                "\nLectura muda. Usa solo get_metadata y video_view con modalities=[\"frames\"]. "
                "Prohibido pedir o usar audio. Completa todas las páginas con los mismos parámetros. "
                "Solo estas rutas temporales y referencias de este turno.\n" + paths
            )
        if self.mode == "supplement":
            return (
                "\nCompleta únicamente la evidencia pendiente o el formato. Si necesitas más material, "
                "usa get_metadata y video_view solo en estas rutas, con las modalidades necesarias "
                "y completando la paginación. No reutilices referencias de carga anteriores.\n" + paths
            )
        integrated = (
            "\nEnsayoIntegrado contiene la composición del episodio. Escúchala y mírala completa con "
            'modalities=["frames","audio"], desde 0 hasta el fin, en ventanas contiguas si hace falta. '
            "Ajusta los FPS al movimiento y usa el reloj de la copia para seguir momentos concretos en detalle. "
            "Atiende lo que se entiende sin leer el encargo, incluyendo textos visibles y apariciones."
        ) if any(label == "EnsayoIntegrado" for label, _ in self.files.values()) else ""
        return (
            "\nVideos de este turno disponibles en Video Understanding. Usa get_metadata una vez por "
            "ruta que consultes y video_view con el source_ref recién recibido. Consulta imagen y audio cuando "
            "exista. Respeta la frecuencia e intervalos pedidos. Si hay next_cursor, completa la consulta con el mismo "
            "intervalo y parámetros. Puedes volver a inspeccionar cualquier momento a mayor detalle. "
            "No reutilices referencias de turnos anteriores. Rutas autorizadas de este turno:\n"
            + paths + work + integrated
        )

    def _work_video(self, path):
        # A draft may be created and replaced within the turn. It is never
        # added to the immutable evidence packet or counted towards its coverage.
        if (self.work_dir and path.is_relative_to(self.work_dir) and ".." not in path.parts
                and path.name.lower() != "final.mp4" and path.suffix.lower() in (".mp4", ".webm")):
            try:
                if path.resolve(strict=True) == path and path.is_file() and path.stat().st_nlink == 1:
                    sha = checksum(path)
                    return ("work:" + sha[:16], sha)
            except (OSError, RuntimeError):
                pass
        raise VideoAccessError("El video solicitado no está en el paquete de este turno.")

    def observe(self, item, completed):
        tool = item.get("tool")
        args = item.get("arguments") or {}
        if item.get("server") != "codex_apps" or tool not in TOOLS or not isinstance(args, dict):
            raise VideoAccessError("Se intentó usar una herramienta ajena a Video Understanding.")
        if tool == METADATA:
            path = Path(args.get("path") or "")
            if set(args) != {"path"}:
                raise VideoAccessError("El video solicitado no está en el paquete de este turno.")
            source = self.files.get(path) or self._work_video(path)
        elif args.get("source_ref") not in self.refs:
            raise VideoAccessError("La consulta no corresponde a un video registrado en este turno.")
        result = item.get("result") or {}
        content = result.get("content") or []
        if self.mode == "visual":
            if tool == VIEW and args.get("modalities") != ["frames"]:
                raise VideoAccessError("Lectura visual aislada: solo se admiten imágenes.")
            # Reject unexpected audio even on failed calls, metadata and malformed receipts.
            if any(block.get("type") == "audio" for block in content):
                raise VideoAccessError("La lectura visual recibió audio.")
        self.calls.add(item["id"])
        if not completed or item.get("status") != "completed":
            return
        if tool == METADATA:
            meta = result.get("structuredContent") or {}
            ref = meta.get("source_ref")
            if ref:
                self.refs[ref] = (*source, meta.get("has_audio") is True)
            return
        self._record(args, content, item.get("durationMs"))

    def _record(self, args, content, elapsed):
        if not content or content[0].get("type") != "text":
            return
        # Above 1 MiB App Server may replace an item notification with the
        # clipped JSON serialization of its result. The first block is the
        # complete connector receipt, before the clipped base64 payload.
        header = content[0].get("text", "")
        wrapped = len(content) == 1 and header.startswith('{"content":[')
        try:
            if wrapped:
                first, _ = json.JSONDecoder().raw_decode(header, len('{"content":['))
                if first.get("type") != "text":
                    return
                header = first["text"]
            data = json.loads(header)
        except (ValueError, KeyError):
            return
        if not isinstance(data, dict):
            return
        sound = data.get("audio_status") == "present"
        if self.mode == "visual" and sound:
            raise VideoAccessError("La lectura visual recibió audio.")
        if not data.get("window_seconds") or "next_cursor" not in data:
            return
        label, sha, has_audio = self.refs[args["source_ref"]]
        start, end = data["window_seconds"]
        if not (math.isfinite(start) and math.isfinite(end) and 0 <= start < end):
            raise VideoAccessError("Intervalo de video no válido.")
        # A paginated call only counts after the last page of the same request.
        # A and B can have simultaneous pages with identical cursors. Compare the
        # actual window and normalized parameters, not the raw JSON of a call.
        key = (
            args["source_ref"],
            start,
            end,
            args.get("fps", 1),
            json.dumps(args.get("resolution", 360), sort_keys=True),
            tuple(sorted(args.get("modalities") or ["frames", "audio"])),
        )
        if args.get("cursor"):
            record = self.pages.pop((key, args["cursor"]), None)
            if record is None:
                # Ignore orphaned pages. A fresh complete read can still succeed.
                return
        else:
            record = dict(
                video=label,
                sha256=sha,
                start=start,
                end=end,
                hasAudio=has_audio,
                fps=args.get("fps", 1),
                resolution=args.get("resolution", 360),
                frames=0,
                audio=False,
            )
        frames = data.get("frame_count")
        if type(frames) is not int or frames < 0:
            return
        if wrapped:
            record["receiptOnly"] = True
        elif frames != sum(1 for x in content if x.get("type") == "image" and x.get("data")) or (
            sound and not any(x.get("type") == "audio" and x.get("data") for x in content)
        ):
            return
        if not wrapped and frames:
            stamps = [
                float(match[1])
                for block in content
                if block.get("type") == "text"
                if (match := re.match(r"Frame at ([0-9.]+) seconds", block.get("text", "")))
            ]
            if len(stamps) == frames and all(start - 0.04 <= t <= end + 0.04 for t in stamps):
                record.setdefault("frameTimes", []).extend(stamps)
        record["frames"] += frames
        record["audio"] |= sound
        if type(elapsed) is int and elapsed >= 0:
            record["videoViewMs"] = record.get("videoViewMs", 0) + elapsed
        if data.get("next_cursor"):
            self.pages[key, data["next_cursor"]] = record
        elif record["frames"] or record["audio"]:
            self.reads.append(record)

    def verify(self, *, defer_coverage=False):
        for path, (_, sha) in self.files.items():
            if path.is_symlink() or checksum(path) != sha:
                raise VideoAccessError("El video preparado cambió durante su lectura.")
        # The caller merges receipts for this same cut and verifies completeness by hash.
        if self.mode == "supplement" or (self.mode == "visual" and self.continuing):
            return
        for label, _ in self.files.values():
            views = [r for r in self.reads if r["video"] == label]
            if self.work_dir and (label in ("Ensayo", "EnsayoIntegrado") or label.startswith(("Plano_", "Pasaje_"))):
                # Coverage is reported by the creative director, never a publication gate.
                continue
            if defer_coverage and (label in ("Episode", "Animatic", "Referencia", "Voz", "ReferenciaNarrativa")
                                   or (self.mode == "full" and label.startswith("Actuacion_"))):
                # These reviews verify both modalities over the accumulated, hash-bound receipts.
                continue
            if not views and (label.startswith("EstiloOpcional") or (label == "NarrativaOpcional" and self.continuing)):
                continue
            if label == "VozLimpia" and any(v[0] in ("Episode", "Animatic") for v in self.files.values()):
                # The optional reference never replaces the obligatory audiovisual inspection.
                if views and not any(r["audio"] for r in views):
                    raise VideoAccessError("Falta el audio de la referencia de voz.")
                continue
            if not any(r["frames"] for r in views) or (
                self.mode != "visual" and any(r["hasAudio"] for r in views) and not any(r["audio"] for r in views)
            ):
                raise VideoAccessError(f"Video Understanding no devolvió evidencia audiovisual para {label}.")
