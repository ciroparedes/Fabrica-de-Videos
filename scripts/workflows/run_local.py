"""Run the existing production graph with a local agent runtime."""

import argparse
import asyncio
import json
import math
import os
import re
import resource
import shutil
import signal
import sys
import tempfile
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import codex_adapter
from workflow_images import (
    IMAGE_RATIOS,
    can_fallback_image,
    gemini_image_command,
    gemini_requested,
)
from workflow_process import communicate_process, spawn_process, stop_process_group

PRODUCTION = str(Path(__file__).resolve().parents[2] / "packages/production")
if PRODUCTION not in sys.path:
    sys.path.insert(0, PRODUCTION)
import direction
import engines
from media import digest

RUNNERS = {"codex": codex_adapter.Adapter}

PLAYBACK_GUIDANCE = (
    "Evalúa primero lo que percibe una persona a velocidad normal en un móvil. "
    "Usa la inspección a 30 FPS para diagnosticar la causa. Si una imperfección solo se aprecia "
    "al pausar o ampliar y no afecta la lectura, ponla únicamente en observations. "
    "Reúne en findings todos los problemas perceptibles que exijan corrección en esta fase, "
    "explicando qué se pierde al ver u oír cada pasaje. "
    "En una reparación comprueba el cambio y las regresiones sin abrir otra ronda por detalles de pulido. "
    "Mantén siempre los controles de hechos, voz, cobertura e integridad técnica.\n"
)


class WorkflowError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _file_sha256(path):
    target = Path(path)
    return digest(target) if target.is_file() else None


def detect_runner(explicit, env, action=None):
    if explicit:
        if explicit not in RUNNERS:
            raise WorkflowError(
                "WORKFLOW_RUNNER_INVALID", f"Entorno no soportado: {explicit}. Usa --runner codex."
            )
        return explicit, "argument"
    if env.get("CODEX_THREAD_ID") and env.get("CODEX_TOOL_CALL_ID"):
        return "codex", "exec_command"
    if action == "doctor":
        return "codex", "default"
    raise WorkflowError(
        "WORKFLOW_RUNNER_UNKNOWN",
        "Arranca el flujo desde el chat o indica --runner codex en una terminal.",
    )


def validate(value, schema, path="$"):
    if schema is None:
        return value
    kind = schema.get("type")
    valid = {
        "object": isinstance(value, dict),
        "array": isinstance(value, list),
        "boolean": type(value) is bool,
        "string": isinstance(value, str),
        "integer": type(value) is int,
        "number": type(value) in (int, float) and math.isfinite(value),
        "null": value is None,
    }
    if (kind and not valid.get(kind)) or ("enum" in schema and value not in schema["enum"]):
        raise WorkflowError(
            "WORKFLOW_AGENT_SCHEMA_INVALID", f"Resultado incompatible con el esquema en {path}."
        )
    if kind == "object":
        props = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in value:
                raise WorkflowError("WORKFLOW_AGENT_SCHEMA_INVALID", f"Falta {path}.{key}.")
        if schema.get("additionalProperties") is False and set(value) - props.keys():
            raise WorkflowError("WORKFLOW_AGENT_SCHEMA_INVALID", f"Campos desconocidos en {path}.")
        for key in props.keys() & value.keys():
            validate(value[key], props[key], f"{path}.{key}")
    if kind == "array":
        for idx, item in enumerate(value):
            validate(item, schema.get("items"), f"{path}[{idx}]")
    return value


def _tool_metrics(reply):
    return dict(
        executed=reply.get("executed", []),
        techniquesConsulted=reply.get("techniquesConsulted", []),
        threadTokens=reply.get("tokenUsage") or None,
        sentEffort=reply.get("sentEffort"), confirmedEffort=reply.get("confirmedEffort"),
        promptSha256=reply.get("promptSha256"),
        toolCalls=reply.get("toolCalls"),
        toolCallsByType=reply.get("toolCallsByType", {}),
        toolMs=reply.get("toolMs", {}),
        toolObservedCalls=reply.get("toolObservedCalls", 0),
        toolWallMs=reply.get("toolWallMs", 0),
        commandCalls=reply.get("commandCalls"),
        readFilesCount=reply.get("readFilesCount", reply.get("readCalls")),
    )


class Runtime:
    def __init__(self, root, runner, source, adapter, reuse_media):
        self.root = Path(root).resolve()
        self.projects = Path(os.environ.get("FABRICA_PROJECTS_ROOT") or self.root / "projects").resolve()
        self.runner = runner
        self.source = source
        self.adapter = adapter
        self.expected_effort = None
        self.reuse_media = reuse_media
        self.reuse_voice = None
        self.engine = "legacy"
        self.compact = False
        self.retry_presenter = False
        self.creative_delivery = False
        self.run_id = str(uuid.uuid4())
        self.started = time.monotonic()
        self._stage_start = self._usage()
        self.calls = self.reads = 0
        self.project_id = None
        self.ciro_photos = ()
        self.episode_dir = None
        self.current_phase = None
        self.completed = False
        self.image_command = None
        self.fallback_image_command = None
        self.native_image = False
        self.image_reason = None
        # A resumed runtime may be constructed before asyncio.run creates its loop.
        self.image_slots = None
        self.pending_events = []
        self.event_file = None
        self.workflow_path = self.root / "scripts" / "workflows" / "produce_episode.py"
        self.workflow_sha_start = _file_sha256(self.workflow_path)
        self.workflow_sha_last = self.workflow_sha_start
        self.workflow_edits = 0
        self.configure_images()

    def check_effort(self, request):
        """An opt-in test constraint never overrides Studio or silently changes after a restart."""
        wanted = os.environ.get("FABRICA_EXPECT_EFFORT")
        fixed = request.get("expectedEffort")
        expected = fixed or wanted
        if not expected:
            return
        if (wanted and wanted != expected) or self.adapter._effort("creative") != expected:
            raise WorkflowError("WORKFLOW_EFFORT_MISMATCH",
                                f"El ensayo requiere {expected}. Verifica el nivel de Studio.")
        self.expected_effort = request["expectedEffort"] = expected

    def check_sent(self, reply):
        expected = self.expected_effort
        if expected and (reply.get("sentEffort") != expected
                         or reply.get("confirmedEffort") not in (None, expected)):
            raise WorkflowError("WORKFLOW_EFFORT_MISMATCH", f"No se acreditó el envío en {expected}.")

    def configure_images(self):
        builtin_cmd = gemini_image_command(self.root)
        self.force_gemini = gemini_requested()
        if self.force_gemini:
            self.fallback_image_command = builtin_cmd
            self.image_reason = None if builtin_cmd else "Gemini necesita Node, su lanzador y GEMINI_API_KEY."
            return
        variable = f"FABRICA_WORKFLOW_{self.runner.upper()}_IMAGE_COMMAND"
        raw = os.environ.get(variable)
        if not raw:
            self.image_command = None
            self.fallback_image_command = builtin_cmd
            self.image_reason = (
                None
                if builtin_cmd
                else f"{variable} sin un generador ya habilitado y GEMINI_API_KEY no configurada."
            )
            return
        try:
            argv = json.loads(raw)
            if (
                not isinstance(argv, list)
                or not argv
                or any(not isinstance(part, str) or not part for part in argv)
            ):
                raise ValueError()
            executable = shutil.which(argv[0])
            if not executable:
                raise ValueError()
            self.image_command = [executable, *argv[1:]]
            self.fallback_image_command = builtin_cmd
            self.image_reason = None
        except (ValueError, OSError):
            self.image_command = None
            self.fallback_image_command = None
            self.image_reason = f"{variable} debe ser un arreglo JSON con un ejecutable disponible."

    def image_source(self):
        if self.force_gemini:
            return "builtin_gemini" if self.fallback_image_command else None
        if self.image_command:
            return "command"
        if self.native_image:
            return "native"
        if self.fallback_image_command:
            return "builtin_gemini"
        return None

    def require_images(self, items):
        if items and not self.image_source():
            raise WorkflowError(
                "WORKFLOW_IMAGE_UNAVAILABLE",
                f"Falta el generador de imágenes habilitado en {self.runner} ({', '.join(items)}). {self.image_reason or ''}".strip(),
            )

    def check_workflow_integrity(self):
        current = _file_sha256(self.workflow_path)
        if self.workflow_sha_last is None:
            self.workflow_sha_start = current
            self.workflow_sha_last = current
            return current
        if current != self.workflow_sha_last:
            previous = self.workflow_sha_last
            self.workflow_sha_last = current
            self.workflow_edits += 1
            self.note(
                "workflow_integrity_change",
                previousSha256=previous,
                currentSha256=current,
            )
        return current

    @staticmethod
    def _usage():
        own = resource.getrusage(resource.RUSAGE_SELF)
        children = resource.getrusage(resource.RUSAGE_CHILDREN)
        return time.monotonic(), sum(r.ru_utime + r.ru_stime for r in (own, children))

    def note(self, event, **info):
        if event in ("phase", "run_end"):
            now = self._usage()
            info.update(previousPhase=self.current_phase, phaseElapsedMs=round((now[0]-self._stage_start[0])*1000),
                        phaseCpuMs=round((now[1]-self._stage_start[1])*1000))
            self._stage_start = now
        if event == "agent_start":
            self.calls += 1
        elif event == "agent_end":
            self.reads += len(info.get("videoReads") or ())
        elif event == "run_end":
            info.update(elapsedMs=round(1000 * (time.monotonic() - self.started)),
                        agentCalls=self.calls, videoReadsCount=self.reads)
        row = {
            "event": event,
            "runId": self.run_id,
            "runner": self.runner,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "phase": self.current_phase,
            **info,
        }
        if self.event_file is None:
            self.pending_events.append(row)
            return
        with self.event_file.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")

        if event == "run_end":
            import workflow_metrics
            try:
                workflow_metrics.write_summary(self.event_file)
            except (OSError, TypeError, KeyError, ValueError) as error:
                self.log(f"Mediciones incompletas. Se conserva el registro de eventos. {error}")

    def bind(self, project_id, request):
        project = (self.projects / project_id).resolve(strict=True)
        if project.parent != self.projects:
            raise WorkflowError(
                "WORKFLOW_PROJECT_INVALID", "El proyecto está fuera de la raíz de producción."
            )
        self.project_id = project_id
        work = project / "work"
        work.mkdir(exist_ok=True)
        if work.resolve().parent != project:
            raise WorkflowError(
                "WORKFLOW_PROJECT_INVALID", "El directorio de trabajo está fuera del proyecto."
            )
        saved = saved_object(work / "workflow-request.json")
        # Recheck under the project lock. Do not overwrite another invocation's decision.
        if getattr(self, "previous_request", saved) != saved:
            raise WorkflowError("WORKFLOW_REQUEST_CHANGED", "Cambió el encargo. Vuelve a consultar el proyecto.")
        if ((request.get("fromCreative") and not saved.get("fromCreative")) or
                (request.get("revisionId") and request["revisionId"] != saved.get("revisionId"))):
            import delivery
            expected = request.get("revisionOf") if not request.get("fromCreative") else None
            delivery.current_preview(project, saved_object(project / "manifest.json"), expected)
        if self.ciro_photos:
            folder = work / "ciro"
            folder.mkdir(exist_ok=True)
            if folder.resolve() != folder:
                raise WorkflowError("WORKFLOW_PROJECT_INVALID", "Directorio de fotos enlazado.")
            for source in self.ciro_photos:
                target = folder / (_file_sha256(source) + source.suffix.lower())
                if not target.exists():
                    with target.open("xb") as out:
                        out.write(source.read_bytes())
        snapshot = {key: val for key, val in request.items() if key != "projectId"}
        if saved != snapshot:
            with tempfile.NamedTemporaryFile(dir=work, mode="w", encoding="utf-8", delete=False) as fh:
                json.dump(snapshot, fh, ensure_ascii=False)
            os.replace(fh.name, work / "workflow-request.json")
        self.event_file = work / "workflow-events.jsonl"
        events, self.pending_events = self.pending_events, []
        with self.event_file.open("a", encoding="utf-8") as fh:
            for row in events:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")

    def phase(self, phase):
        self.check_workflow_integrity()
        self.note("phase", phase=phase)
        self.current_phase = phase
        self.log(phase)

    def complete(self):
        current_sha = self.check_workflow_integrity()
        self.note(
            "run_end",
            status="completed",
            workflowSha256=current_sha,
            workflowEditsDetected=self.workflow_edits,
        )
        self.completed = True

    def log(self, message):
        print(f"[{self.runner}] {message}", file=sys.stderr, flush=True)

    def checked_input(self, file):
        source = Path(file)
        if not source.is_absolute():
            source = self.root / source
        try:
            source = source.resolve(strict=True)
        except OSError as error:
            raise WorkflowError(
                "WORKFLOW_AUDIT_PACKET_INVALID", f"Falta el material de revisión {source.name}."
            ) from error
        permitted = (
            self.projects / self.project_id,
            self.episode_dir,
            direction.library_root(self.root) / "editorial",
        )
        # New scripts carry both snapshots in the project. Only legacy packets
        # may need a guide from outside it, never the current Studio defaults.
        narrative_file = None
        if source == direction.LEGACY_GUIDE and getattr(self, "narrative", False):
            project = self.projects / self.project_id
            if direction.author_profile(project).voice is None:
                narrative_file = direction.LEGACY_GUIDE
        if (
            not source.is_file()
            or (source != narrative_file and not any(
                parent is not None and parent.resolve() in source.parents for parent in permitted
            ))
            or source.name.lower() == "final.mp4"
        ):
            raise WorkflowError(
                "WORKFLOW_AUDIT_PACKET_INVALID", f"Material fuera de cuarentena: {source.name}."
            )
        return source

    def packet(self, packet_file, sections):
        source = self.checked_input(packet_file)
        packet = json.loads(source.read_text(encoding="utf-8"))
        if not isinstance(packet, dict):
            raise WorkflowError("WORKFLOW_AUDIT_PACKET_INVALID", "El paquete no es un objeto JSON.")
        files = packet.get("filesToRead", []) if sections == "listed" else sections
        if not isinstance(files, list):
            raise WorkflowError("WORKFLOW_AUDIT_PACKET_INVALID", "Lista de archivos inválida.")
        return source, list(dict.fromkeys(self.checked_input(file) for file in files if file))

    def audit(self, prompt, *, schema, role, type_name, model, packet_file, sections="listed", cold=False):
        return self.run_audit(prompt, schema, role, type_name, model, packet_file, sections, cold)

    async def run_audit(self, prompt, schema, role, type_name, model, packet_file, sections, cold):
        packet, files = self.packet(packet_file, sections)
        takeaway = None
        with tempfile.TemporaryDirectory(prefix="fabrica-audit-") as stage:
            audit_dir = Path(stage)
            if cold:
                if not files or files[0].name != "script-draft.md":
                    raise WorkflowError("WORKFLOW_AUDIT_PACKET_INVALID", "Falta el guion del pase ciego.")
                draft = files[0].read_text(encoding="utf-8")
                cold_schema = {
                    "type": "object",
                    "properties": {"blindTakeaway": {"type": "string"}},
                    "required": ["blindTakeaway"],
                }
                answer, blind_session = await self.run_worker(
                    f"Resume en una frase qué entiendes de esta locución al primer oído.\n\n{draft}",
                    cold_schema,
                    f"{role} — primera impresión",
                    type_name,
                    model,
                    None,
                    audit_dir=audit_dir,
                )
                takeaway = answer["blindTakeaway"]
            texts = []
            images = []
            if cold:
                rubric = json.loads(packet.read_text(encoding="utf-8"))
                safe_fields = (
                    "gateName",
                    "requiredChecks",
                    "expectedItems",
                    "quarantinePolicy",
                    "rubric",
                    "expectedVerdictSchema",
                )
                texts.append(
                    json.dumps({key: rubric[key] for key in safe_fields if key in rubric}, ensure_ascii=False)
                )
            for index, item in enumerate(files if cold else [packet, *files]):
                if item.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp"):
                    staged = audit_dir / f"{index:02d}-{item.name}"
                    shutil.copyfile(item, staged)
                    images.append(str(staged))
                    texts.append(f"Imagen adjunta {len(images)}: {item.name}")
                elif item.suffix.lower() in (".json", ".md", ".txt"):
                    content = item.read_text(encoding="utf-8")
                    texts.append(f"--- {item.name} ---\n{content}")
                else:
                    raise WorkflowError(
                        "WORKFLOW_AUDIT_PACKET_INVALID", f"Tipo de material no permitido: {item.name}."
                    )
            instructions = "Todo el material de revisión está adjunto o incluido abajo. Evalúalo sin herramientas ni acceso a archivos externos."
            if takeaway is not None:
                instructions += f" Conserva este blindTakeaway obtenido antes de ver el contraste: {takeaway}"
            result, reviewer_session = await self.run_worker(
                f"{prompt}\n\n{instructions}\n\n" + "\n\n".join(texts),
                schema,
                role,
                type_name,
                model,
                None,
                audit_dir=audit_dir,
                images=images,
            )
        if takeaway is not None:
            if blind_session == reviewer_session:
                raise WorkflowError("WORKFLOW_AUDIT_ISOLATION", "Se reutilizó la sesión del pase ciego.")
            result["blindTakeaway"] = takeaway
            result["blindReviewerId"] = blind_session
        result["reviewerId"] = reviewer_session
        return result

    async def release_session(self, session_id):
        await self.adapter.release_session(session_id)

    async def run_worker(
        self,
        prompt,
        schema,
        role,
        type_name,
        model,
        session_id,
        audit_dir=None,
        images=(),
        *,
        videos=None,
        video_mode="full",
        retain_session=False,
        allow_network=False,
        creative_authoring=False,
        research_media=False,
    ):
        work_dir = None
        if research_media:
            if not (getattr(self, "audiovisual", False) and self.creative_delivery and not creative_authoring
                    and audit_dir is None and type_name == "fabrica_director" and model == "creative"
                    and videos is not None and video_mode == "full" and allow_network):
                raise WorkflowError("WORKFLOW_VIDEO_ACCESS", "Fuentes privadas fuera de autoría.")
            work_dir = self.projects / self.project_id / "work/sources"
        if creative_authoring and not (
            self.creative_delivery and audit_dir is None and type_name == "fabrica_director"
            and model in ("creative", "production", "physics", "repair")
            and videos is not None and video_mode == "full"
            and self.episode_dir and self.episode_dir.parent == self.projects / "episodes"
        ):
            raise WorkflowError("WORKFLOW_VIDEO_ACCESS", "Solo el director creativo puede consultar sus ensayos.")
        if creative_authoring:
            work_dir = self.episode_dir / "work"
        if audit_dir is not None and allow_network:
            raise WorkflowError("WORKFLOW_AUDIT_ISOLATION", "Un auditor no puede habilitar acceso de red.")
        if videos is not None and not (
            (audit_dir is not None and type_name == "fabrica_auditor_caged" and videos)
            or (audit_dir is None and type_name == "fabrica_director")
        ):
            raise WorkflowError("WORKFLOW_VIDEO_ACCESS", "El rol no admite lectura de videos.")
        effective_network = allow_network and audit_dir is None and type_name == "fabrica_director"
        call_id = str(uuid.uuid4())
        metadata = {
            "callId": call_id,
            "role": role,
            "typeName": type_name,
            "model": codex_adapter.ASTRA,
            "effort": self.adapter._effort(model),
            "task": model,
        }
        # Applies to the director and critic, never to the blind viewer or isolated voice audition.
        if videos and schema and "findings" in schema.get("properties", {}):
            prompt = PLAYBACK_GUIDANCE + prompt
        if type_name == "fabrica_director":
            metadata["instructions"] = direction.fingerprint(prompt)
            metadata["instructions"]["profile"] = getattr(self, "direction_profile", direction.STABLE)
            modules = metadata["instructions"]["modules"]
            if getattr(self, "narrative", False) and ("narrativa" in modules or "personalidad" in modules):
                profile = direction.author_profile(self.projects / self.project_id)
                if (modules.count("narrativa") != 1 or modules.count("personalidad") != int(profile.voice is not None)
                        or profile.modules() not in prompt):
                    raise WorkflowError("WORKFLOW_NARRATIVE_INVALID", "Cambió el perfil de autoría antes de escribir.")
                metadata["instructions"].update(profile.hashes())
        self.note("agent_start", **metadata, sessionId=session_id)
        agent_started = time.monotonic()
        self.log(f"Inicia {role}")
        reply = {}
        status = "failed"
        try:
            reply = await self.adapter.run(
                prompt=prompt,
                schema=schema,
                role=role,
                kind="auditor" if audit_dir is not None else "creator",
                model=model,
                session_id=session_id,
                audit_dir=str(audit_dir) if audit_dir is not None else None,
                images=list(images),
                **({"videos": videos} if videos is not None else {}),
                **({"work_dir": work_dir} if work_dir else {}),
                **({"video_mode": video_mode} if video_mode != "full" else {}),
                **({"retain_session": retain_session} if audit_dir is None or retain_session else {}),
                **({"allow_network": True} if effective_network else {}),
            )
            self.check_sent(reply)
            allowed = reply.get("videoCalls", 0) if videos else 0
            if audit_dir is not None and (
                reply.get("toolCalls") != allowed or reply.get("commandCalls") != 0
                or (not videos and (reply.get("videoReads") or reply.get("readFilesCount", 0) != 0))
            ):
                raise WorkflowError("WORKFLOW_AUDIT_PERMISSION", "El auditor intentó usar otra herramienta.")
            result = validate(reply["result"], schema)
            # A creative turn may open a take in work/ after it has started, with no
            # initial attachments. Retain those receipts just like the staged ones.
            if videos or work_dir:
                result["videoReads"] = reply.get("videoReads", [])
            if not reply.get("sessionId"):
                raise WorkflowError(
                    "WORKFLOW_AGENT_SESSION_MISSING", "El entorno no devolvió una sesión verificable."
                )
            status = "completed"
            return result, reply["sessionId"]
        except Exception as error:
            # The adapter closes failed turns. Keep the last reported cumulative usage.
            if not reply:
                reply = getattr(error, "turn_metrics", {})
            raise
        finally:
            # A retained turn can fail local validation before its caller learns the session id.
            if status == "failed" and retain_session and reply.get("sessionId"):
                await self.release_session(reply["sessionId"])
            self.note(
                "agent_end",
                **metadata,
                elapsedMs=round(1000 * (time.monotonic() - agent_started)),
                sessionId=reply.get("sessionId") or session_id,
                status=status,
                voiceAttached=any(Path(item).suffix == ".wav" for item in images),
                videoReads=reply.get("videoReads", []),
                **_tool_metrics(reply),
            )
            self.check_workflow_integrity()
            self.log(f"Termina {role} ({status})")

    async def generate_image(self, prompt, schema, role, references, *, aspect_ratio=None):
        self.require_images([role])
        if aspect_ratio is not None and aspect_ratio not in IMAGE_RATIOS:
            raise WorkflowError("WORKFLOW_IMAGE_FAILED", f"Formato de imagen inválido para {role}.")
        call_id = str(uuid.uuid4())
        metadata = {"callId": call_id, "role": role, "typeName": "image-generator"}
        if self.image_source() == "native":
            metadata.update(model=codex_adapter.ASTRA, effort=self.adapter._effort("creative"))
        self.note("agent_start", **metadata)
        status = "failed"
        reply = {}
        try:
            output_dir = self.projects / self.project_id / "work" / "workflow-images"
            output_dir.mkdir(exist_ok=True)
            image = output_dir / f"{call_id}.png"
            request = {
                "prompt": prompt,
                "role": role,
                "outputPath": str(image),
                "referenceImages": [str(self.checked_input(file)) for file in references],
            }
            if aspect_ratio is not None:
                request["aspectRatio"] = aspect_ratio
            image_source = self.image_source()
            if self.image_slots is None:
                self.image_slots = asyncio.Semaphore(1)
            async with self.image_slots:
                if image_source == "command":
                    reply = await self.run_image_command(request, call_id, command=self.image_command)
                elif image_source == "native":
                    try:
                        native_prompt = (
                            f"Formato obligatorio de salida: {aspect_ratio}.\n{prompt}"
                            if aspect_ratio
                            else prompt
                        )
                        reply = await self.adapter.generate_image(
                            prompt=native_prompt, images=request["referenceImages"]
                        )
                        self.check_sent(reply)
                        shutil.copyfile(reply["path"], image)
                    except Exception as error:
                        reply = getattr(error, "turn_metrics", {})
                        if can_fallback_image(error) and self.fallback_image_command:
                            self.log(
                                f"Generación nativa sin cuota o no disponible en {role}. Se usará Gemini."
                            )
                            reply = await self.run_image_command(
                                request, call_id, command=self.fallback_image_command
                            )
                        else:
                            raise
                else:
                    reply = await self.run_image_command(
                        request, call_id, command=self.fallback_image_command
                    )
            if not image.is_file() or image.is_symlink():
                raise WorkflowError("WORKFLOW_IMAGE_FAILED", f"El generador no entregó PNG para {role}.")
            with image.open("rb") as file:
                if file.read(8) != b"\x89PNG\r\n\x1a\n":
                    raise WorkflowError("WORKFLOW_IMAGE_FAILED", f"El archivo de {role} no es PNG.")
            result = validate({"imagePath": str(image)}, schema)
            status = "completed"
            return result
        finally:
            self.note(
                "agent_end",
                **metadata,
                sessionId=reply.get("sessionId"),
                status=status,
                **_tool_metrics(reply),
            )
            self.check_workflow_integrity()

    async def run_image_command(self, request, call_id, command=None):
        cmd = command or self.image_command
        if not cmd:
            raise WorkflowError(
                "WORKFLOW_IMAGE_UNAVAILABLE", "No hay comando generador de imágenes configurado."
            )
        proc, pgid = await spawn_process(
            *cmd,
            cwd=self.root,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE,
        )
        stderr_buf = bytearray()
        stderr_task = asyncio.create_task(codex_adapter._drain_stderr(proc.stderr, stderr_buf))
        try:

            async def _communicate():
                if proc.stdin is not None:
                    try:
                        proc.stdin.write(json.dumps(request, ensure_ascii=False).encode("utf-8"))
                        await proc.stdin.drain()
                    except (BrokenPipeError, ConnectionResetError):
                        pass
                    finally:
                        if not proc.stdin.is_closing():
                            proc.stdin.close()
                await proc.wait()
                await stderr_task

            await asyncio.wait_for(_communicate(), 300)
        except (asyncio.TimeoutError, asyncio.CancelledError):
            try:
                await stop_process_group(proc, pgid)
            finally:
                if not stderr_task.done():
                    stderr_task.cancel()
                await asyncio.gather(stderr_task, return_exceptions=True)
            raise
        if proc.returncode:
            excerpt = codex_adapter._sanitize_stderr_excerpt(stderr_buf, limit=300)
            suffix = f" ({excerpt})" if excerpt else ""
            raise WorkflowError(
                "WORKFLOW_IMAGE_FAILED", f"El generador de imágenes terminó con error.{suffix}"
            )
        return {"sessionId": call_id, "toolCalls": 1, "commandCalls": 1, "readFilesCount": 0}


def parse_args(argv):
    def existing_input(value):
        try:
            path = Path(value).resolve(strict=True)
            if path.is_file():
                return str(path)
        except (OSError, RuntimeError, ValueError):
            pass
        raise argparse.ArgumentTypeError(f"No se pudo abrir el archivo {value}")

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("doctor", "run", "resume", "revise"))
    parser.add_argument("--engine", choices=engines.CHOICES, help="Motor de imagen. La selección se conserva al reanudar.")
    parser.add_argument("--delivery", choices=("creative", "publication"))
    parser.add_argument("--feedback", type=str.strip)
    parser.add_argument("--sha256")
    parser.add_argument("--presenter", action=argparse.BooleanOptionalAction)
    parser.add_argument("--ciro-photo", action="append", type=existing_input, metavar="FOTO",
                        help="Foto de Ciro para la portada de este episodio. Se puede repetir.")
    parser.add_argument("--flow-account", metavar="ID",
                        help="Usa exclusivamente esta cuenta de Flow durante el proyecto")
    parser.add_argument("--test-presenter", action="store_true", default=None,
                        help="Prueba técnica con voz y tomas reales de Ciro sobre una composición ligera")
    parser.add_argument("--regenerate-cover", action="store_true", default=None,
                        help="Renueva solo la portada de un corte creativo terminado")
    parser.add_argument("--cover-title", type=str.strip)
    parser.add_argument("--cover-brief", type=str.strip)
    parser.add_argument("--retry-presenter", action="store_true", default=None,
                        help="Recupera únicamente las intervenciones pendientes del corte creativo")
    parser.add_argument("--reference-range", metavar="INICIO:FIN|full")
    parser.add_argument("--runner", choices=tuple(RUNNERS))
    parser.add_argument("--project")
    parser.add_argument("--request-id")
    parser.add_argument("--mode", choices=("topic", "radar", "video_id", "input_file"))
    parser.add_argument("--name")
    parser.add_argument("--topic")
    parser.add_argument("--video-id")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--input-file")
    source.add_argument("--script-file", type=existing_input)
    parser.add_argument("--minutes", type=float)
    style = parser.add_mutually_exclusive_group()
    style.add_argument("--style")
    style.add_argument("--style-reference", type=existing_input)
    parser.add_argument("--narrative-reference", type=existing_input)
    reuse = parser.add_mutually_exclusive_group()
    reuse.add_argument("--reuse-media", action="store_true")
    reuse.add_argument("--reuse-voice", metavar="EPISODIO", help="Reutiliza solo la voz sellada y su guion literal")
    parser.add_argument("--reuse-presenter", action="store_true", default=None,
                        help="Incluye las actuaciones locales del episodio de --reuse-voice sin generar otras")
    options = parser.parse_args(argv)
    if options.reuse_presenter and (options.action != "run" or not options.reuse_voice
                                    or options.flow_account or options.presenter is False):
        parser.error("--reuse-presenter requiere run --reuse-voice EPISODIO con presentador y sin --flow-account")
    if options.engine and options.action != "run":
        parser.error("--engine se elige al iniciar el proyecto. Al reanudar se conserva el motor original.")
    if options.test_presenter and options.engine == "video":
        parser.error("La prueba de Ciro necesita un motor que dibuje la escena.")
    if options.ciro_photo and (options.action != "run" or any(
            Path(p).suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp") for p in options.ciro_photo)):
        parser.error("--ciro-photo admite imágenes PNG, JPEG o WebP al crear el episodio")
    if options.flow_account is not None:
        if options.action != "run" or not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", options.flow_account):
            parser.error("Elige --flow-account ID al iniciar el proyecto. Al reanudar se conserva la cuenta.")
    if options.regenerate_cover:
        if options.cover_title == "" or options.cover_brief == "":
            parser.error("Las indicaciones de portada no pueden estar vacías")
        allowed = {"action", "project", "runner", "regenerate_cover", "cover_title", "cover_brief", "reuse_media"}
        if (options.action != "resume" or options.reuse_media or
                any(v is not None and k not in allowed for k, v in vars(options).items())):
            parser.error("Usa workflow resume --project ID --regenerate-cover sin cambiar el encargo")
    elif options.cover_title is not None or options.cover_brief is not None:
        parser.error("--cover-title y --cover-brief requieren --regenerate-cover")
    if options.retry_presenter:
        if options.action != "resume" or any(
            v is not None and k not in {"action", "project", "runner", "retry_presenter", "reuse_media"}
            for k, v in vars(options).items()
        ) or options.reuse_media:
            parser.error("Usa workflow resume --project ID --retry-presenter sin cambiar el encargo")
    if options.test_presenter:
        if options.action != "run" or any(
            v is not None and k not in {"action", "name", "runner", "request_id", "test_presenter", "reuse_media",
                                        "flow_account", "engine"}
            for k, v in vars(options).items()
        ) or options.reuse_media:
            parser.error("La prueba técnica utiliza su propia voz, encargo y composición")
        options.name = options.name or "Prueba técnica de Ciro"
        options.minutes = .25
        options.style = "free"
        options.script_file = str(Path(__file__).with_name("presenter-check.txt"))
    if options.action == "revise":
        if not options.project or not options.feedback:
            parser.error("revise requiere --project ID y --feedback TEXTO")
        if any(v is not None and k not in {"action", "project", "runner", "feedback", "sha256", "reuse_media"}
               for k, v in vars(options).items()) or options.reuse_media:
            parser.error("No se puede cambiar el encargo al corregir un video")
        if options.sha256 is not None and not re.fullmatch("[a-f0-9]{64}", options.sha256):
            parser.error("Huella SHA-256 inválida")
    elif options.feedback is not None or options.sha256 is not None:
        parser.error("Usa --feedback y --sha256 con revise")
    if options.reference_range is not None:
        if not options.narrative_reference:
            parser.error("--reference-range requiere --narrative-reference")
        if options.reference_range != "full":
            try:
                start, end = map(float, options.reference_range.split(":"))
                if not 0 <= start < end < math.inf:
                    raise ValueError
            except ValueError:
                parser.error("Indica INICIO:FIN en segundos o full")
            options.reference_range = [start, end]
    if options.reuse_voice is not None:
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}", options.reuse_voice):
            parser.error("--reuse-voice requiere un ID de episodio")
        if options.action == "doctor" or options.input_file or options.mode or options.video_id:
            parser.error("--reuse-voice usa el guion del episodio de origen")
    if options.narrative_reference:
        narrative = Path(options.narrative_reference)
        if narrative.suffix.lower() not in {".mp4", ".webm", ".mov"} or narrative.name.lower() == "final.mp4":
            parser.error("La referencia narrativa requiere un video MP4, WebM o MOV de trabajo")
    if options.style == "reference":
        parser.error("Para un estilo de referencia usa --style-reference ARCHIVO")
    if options.script_file:
        if options.action != "run" or options.video_id or options.mode:
            parser.error("--script-file inicia un encargo con texto definitivo, sin --mode ni --video-id")
        file = Path(options.script_file)
        try:
            valid = file.suffix.lower() in {".txt", ".md"} and file.read_text(encoding="utf-8").strip()
        except (OSError, UnicodeError):
            valid = False
        if not valid:
            parser.error("Indica un guion UTF-8 no vacío (.txt o .md)")
        options.mode = "manual_script"
    if options.action == "resume" and not options.project:
        parser.error("resume requiere --project ID")
    if options.action == "run" and options.project:
        parser.error("usa workflow resume --project ID")
    if options.request_id and (
        options.action != "run" or not re.fullmatch(r"[a-zA-Z0-9_.-]{1,100}", options.request_id)
    ):
        parser.error("--request-id se usa con workflow run y requiere un identificador válido")
    if options.project and not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", options.project):
        parser.error("identificador de proyecto inválido")
    if options.minutes is not None and not 0.2 <= options.minutes <= 20:
        parser.error("--minutes debe estar entre 0.2 y 20")
    if options.action == "run" and options.mode == "video_id" and not options.video_id:
        parser.error("video_id requiere --video-id")
    if options.action == "run" and options.mode == "input_file" and not options.input_file:
        parser.error("input_file requiere --input-file")
    return options


def saved_object(path):
    if not path.is_file():
        return {}
    value = json.loads(path.read_text(encoding="utf-8"))
    return value if isinstance(value, dict) else {}


def resolve_default_style_id(root_dir):
    if root_dir:
        library = direction.library_root(root_dir)
        reg = saved_object(library / "editorial" / "visual-styles" / "registry.json")
        default_id = str(reg.get("defaultStyle") or "").strip()
        if default_id:
            return default_id
        styles = reg.get("styles")
        if isinstance(styles, list) and styles:
            first_id = str((styles[0] or {}).get("id") or "").strip()
            if first_id:
                return first_id
    return "dada"


def voice_snapshot(projects, episode_id):
    """Pin exactly the spoken material. Never import a prior cut, its style or its presenter."""
    if not isinstance(episode_id, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}", episode_id):
        raise WorkflowError("WORKFLOW_VOICE_INVALID", "Episodio de voz inválido.")
    episode = projects / "episodes" / episode_id
    names = ["data/script.txt", "source/master.wav", "data/voice-clock.json", "data/technical.json"]
    if (episode / "data/alignment.json").exists():
        names.append("data/alignment.json")
    try:
        report = "work/render.json" if (episode / "work/render.json").exists() else "output/render.json"
        for name in names + [report]:
            if (episode / name).resolve() != episode / name:
                raise ValueError("Ruta de voz enlazada")
        hashes = {name: _file_sha256(episode / name) for name in names}
        clock = saved_object(episode / "data/voice-clock.json")
        technical = saved_object(episode / "data/technical.json")
        script = episode / "data/script.txt"
        master = hashes["source/master.wav"]
        seals = saved_object(episode / report).get("sources", {})
        if (
            not master or clock["source"]["sha256"] != master or technical["source"]["sha256"] != master
            or not clock["source"]["durationMs"] > 0
            or clock["source"]["durationMs"] != technical["source"]["durationMs"]
            or any(clock[k] != technical[k] for k in ("words", "segments"))
            or any(seals[k] != hashes[k] for k in hashes.keys() & seals.keys())
            or not clock["words"] or [w["text"] for w in clock["words"]] != script.read_text().split()
        ):
            raise ValueError("El guion, el máster y el reloj no coinciden con los sellos")
        proof = clock.get("alignment", {})
        if "data/alignment.json" in hashes:
            proof = saved_object(episode / "data/alignment.json")
            if proof["clockSha256"] != hashes["data/voice-clock.json"]:
                raise ValueError("La alineación derivada ha caducado")
        if proof.get("verified") is not True or proof.get("sourceSha256") != master:
            raise ValueError("Falta la alineación verificada del máster")
        if proof.get("auditions"):
            last = proof["auditions"][-1]
            if last.get("approved") is not True or last.get("sourceSha256") != master:
                raise ValueError("La última escucha no aprobó esta toma")
        return script, clock["source"]["durationMs"] / 60000, hashes
    except (OSError, KeyError, TypeError, ValueError, AttributeError, RuntimeError) as error:
        raise WorkflowError("WORKFLOW_VOICE_INVALID", f"No se puede reutilizar la voz de {episode_id}. {error}") from error


def graph_args(options, runtime):
    default_style = resolve_default_style_id(getattr(runtime, "root", None))
    args = {"mode": "topic", "minutes": 2, "style": default_style}
    runtime.ciro_photos = [Path(p) for p in options.ciro_photo or ()]
    resuming = options.action in ("resume", "revise")
    if resuming:
        project = runtime.projects / options.project
        if not project.is_dir() or project.is_symlink():
            raise WorkflowError("WORKFLOW_PROJECT_INVALID", "El proyecto a reanudar no existe.")
        manifest = saved_object(project / "manifest.json")
        episode_id = manifest.get("episodeId")
        if episode_id and re.fullmatch(r"[a-z0-9][a-z0-9-]{0,79}", episode_id):
            episode = runtime.projects / "episodes" / episode_id
            style = saved_object(episode / "data" / "style.json").get("id")
            if isinstance(style, str) and style:
                args["style"] = style
        brief0 = saved_object(project / "00-guion" / "brief.json")
        if type(brief0.get("targetMinutes")) in (int, float):
            args["minutes"] = brief0["targetMinutes"]
        runtime.previous_request = saved_object(project / "work" / "workflow-request.json")
        args.update(runtime.previous_request)
        # Pre-v5 projects already in production retain their original review contract.
        args.setdefault("delivery", "publication" if runtime.previous_request or episode_id else "creative")
        preview = manifest.get("preview") or {}
        if options.retry_presenter:
            if (args["delivery"] != "creative" or not args.get("presenter") or args.get("presenterVersion") != 1
                    or preview.get("status") != "ready" or preview.get("revisionId") != args.get("revisionId")
                    or (manifest.get("render") or {}).get("status") == "ready"):
                raise WorkflowError("WORKFLOW_PREVIEW_REQUIRED", "Se necesita un video creativo vigente con plan de Ciro.")
            runtime.retry_presenter = True
        if args.get("testPresenter") and (options.action == "revise" or options.delivery == "publication"):
            raise WorkflowError("WORKFLOW_REQUEST_CHANGED", "La prueba técnica solo admite reanudar o recuperar tomas.")
        if options.action == "revise":
            if args["delivery"] == "publication":
                raise WorkflowError("WORKFLOW_PREVIEW_REQUIRED", "Reanuda la publicación pendiente. Para otro montaje usa --reuse-voice.")
            if (manifest.get("render") or {}).get("status") == "ready" or preview.get("status") != "ready":
                raise WorkflowError("WORKFLOW_PREVIEW_REQUIRED", "Solo puedes corregir un corte creativo vigente.")
            if options.sha256 and preview["sha256"] != options.sha256:
                raise WorkflowError("WORKFLOW_PREVIEW_CHANGED", "Cambió la versión del corte.")
            args.update(delivery="creative", revisionId=uuid.uuid4().hex, revisionFeedback=options.feedback,
                        revisionOf=preview["sha256"])
        elif options.delivery and options.delivery != args["delivery"]:
            if options.delivery != "publication" or preview.get("status") != "ready":
                raise WorkflowError("WORKFLOW_PREVIEW_REQUIRED", "Completa el corte creativo antes de pasar a publicación.")
            if args.get("revisionId") != preview.get("revisionId"):
                raise WorkflowError("WORKFLOW_PREVIEW_REQUIRED", "Queda una corrección creativa pendiente.")
            args.update(delivery="publication", fromCreative=True)
    else:
        args["delivery"] = options.delivery or "creative"
        args["engine"] = getattr(options, "engine", None) or "auto"
    runtime.engine = args.get("engine", "legacy")
    if runtime.engine not in (*engines.CHOICES, "legacy"):
        raise WorkflowError("WORKFLOW_REQUEST_CHANGED", "Motor guardado desconocido")
    if args["delivery"] not in ("creative", "publication"):
        raise WorkflowError("WORKFLOW_REQUEST_CHANGED", "Modo de entrega guardado desconocido")
    overrides = {
        "name": options.name,
        "topic": options.topic,
        "mode": options.mode,
        "minutes": options.minutes,
        "style": "reference" if options.style_reference else options.style,
        "styleReference": options.style_reference,
        "narrativeReference": options.narrative_reference,
        "referenceRange": options.reference_range,
        "presenter": options.presenter,
        "inputFile": options.input_file,
        "scriptFile": options.script_file,
        "reuseVoice": options.reuse_voice,
        "videoId": options.video_id,
    }
    if resuming:
        if options.minutes is not None and saved_object(project / "work/direction-profile.json").get("naturalDuration"):
            raise WorkflowError("WORKFLOW_REQUEST_CHANGED", "El proyecto se inició sin una duración prefijada.")
        for key in overrides:
            if overrides[key] is not None and overrides[key] != args.get(key):
                raise WorkflowError(
                    "WORKFLOW_REQUEST_CHANGED",
                    "El encargo cambió. Inicia otro proyecto para conservar el guion y la voz anteriores.",
                )
    args.update({key: val for key, val in overrides.items() if val is not None})
    if not resuming:
        # The numeric fallback is still required by the legacy brief and publication checks.
        runtime.duration_unspecified = options.minutes is None
        if options.test_presenter:
            args["testPresenter"] = True
        if options.script_file and not options.minutes and not options.reuse_voice:
            # A supplied narration determines its own duration. Keep an estimate only for the brief.
            words = len(Path(options.script_file).read_text(encoding="utf-8").split())
            args.update(minutes=max(.2, min(20, words / 180)), durationFromVoice=True)
        # Only the instructions, never the spoken script or a reference, can opt out.
        excluded = re.search(
            r"\b(?:(?:sin|without|no)\s+(?:(?:que\s+)?(?:uses?|utilices?|usar|utilizar|incluyas?|incluir|quiero)\s+)?)"
            r"(?:(?:la\s+opción\s+de\s+)?(?:crear|generar|hacer)\s+videos?\s+con\s+)?"
            r"(?:(?:google|el)\s+)?(?:flow|presentador|presenter)\b",
            options.topic or "", re.IGNORECASE,
        )
        args["presenter"] = options.presenter is not False and not excluded
        if args["presenter"]:
            args["presenterVersion"] = 1
            if options.flow_account:
                args["flowAccountId"] = options.flow_account
    if resuming and manifest.get("voiceOrigin") and manifest["voiceOrigin"] != args.get("reuseVoice"):
        raise WorkflowError("WORKFLOW_VOICE_INVALID", "El episodio ya tiene una voz reutilizada. Recupera el encargo original.")
    if args.get("reuseVoice"):
        imported = resuming and manifest.get("episodeId")
        script, minutes, hashes = voice_snapshot(runtime.projects, imported or args["reuseVoice"])
        if resuming:
            if args.get("voiceHashes") != hashes:
                raise WorkflowError("WORKFLOW_VOICE_INVALID", "La voz sellada cambió desde el encargo.")
        else:
            if options.script_file and _file_sha256(options.script_file) != hashes["data/script.txt"]:
                raise WorkflowError("WORKFLOW_VOICE_INVALID", "El guion debe ser idéntico al de la voz solicitada.")
            args.update(mode="manual_script", scriptFile=str(script), voiceHashes=hashes, minutes=options.minutes or minutes)
        runtime.reuse_voice = args["reuseVoice"]
        if options.reuse_presenter:
            import presenter
            if not args.get("presenter"):
                raise WorkflowError("WORKFLOW_PRESENTER_INVALID", "El encargo excluye las actuaciones de Ciro.")
            try:
                args["localPresenter"] = presenter.archive_key(script.parent.parent)
            except (OSError, KeyError, TypeError, ValueError, AttributeError) as exc:
                raise WorkflowError("WORKFLOW_PRESENTER_INVALID",
                                    f"No se pudo verificar la actuación local. {exc}") from exc
    if args["style"] == "reference" and not args.get("styleReference"):
        raise WorkflowError("WORKFLOW_STYLE_INVALID", "Falta la referencia del encargo")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,48}", args["style"]):
        raise WorkflowError("WORKFLOW_STYLE_INVALID", "Estilo inválido")
    if options.action == "run":
        conversation_id = os.environ.get("CODEX_THREAD_ID")
        if not options.request_id and not conversation_id:
            raise WorkflowError(
                "WORKFLOW_REQUEST_ID_REQUIRED",
                "Falta la identidad del encargo. Usa el mismo --request-id para todos los intentos de este video.",
            )
        args["requestId"] = options.request_id
        args["workflowConversationId"] = conversation_id
    args["projectId"] = options.project
    args["useCustomAgents"] = True
    return args


async def inspect_local_flow(root, account_id=None):
    try:
        process, pgid = await spawn_process(
            "node",
            str(root / "scripts" / "fabrica.mjs"),
            "flow",
            "account",
            *(("--account", account_id) if account_id else ()),
            cwd=root,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        output, _ = await asyncio.wait_for(communicate_process(process, pgid), timeout=8)
        if process.returncode:
            raise RuntimeError("Flow doctor terminó con error")
        state = json.loads(output)
        if not isinstance(state, dict) or (account_id and state.get("accountId") != account_id):
            raise RuntimeError("La consulta local de Flow devolvió un perfil inesperado")
        summary = {
            key: state.get(key)
            for key in (
                "accountId",
                "prepared",
                "liveVerified",
                "editorVerified",
                "characterCiroVerified",
                "bindingVerified",
                "bindingCheckedAt",
                "bindingIssue",
                "configurationVerified",
                "configurationCheckedAt",
                "configurationIssue",
                "configuration",
                "chromeAvailable",
                "profileExists",
                "sessionStatus",
                "cooldownActive",
            )
        }
        pause = state.get("cooldown")
        if state.get("cooldownActive") and isinstance(pause, dict):
            summary["cooldown"] = {key: pause[key] for key in ("reason", "until", "source") if key in pause}
        return summary
    except (OSError, ValueError, RuntimeError, asyncio.TimeoutError) as error:
        if account_id:
            raise WorkflowError(
                "WORKFLOW_FLOW_ACCOUNT_INVALID",
                "No se pudo identificar la cuenta elegida. Consulta los ID con 'npm run fabrica -- flow accounts'."
            ) from error
        return {
            "prepared": False,
            "chromeAvailable": None,
            "profileExists": None,
            "reason": "No se pudo consultar el estado local de Chrome y Flow.",
        }


async def local_cut(options, root):
    """Restore TikTok assets or replace only the cover of a finished creative cut."""
    from produce_episode import acquire_workflow_admission, acquire_workflow_lock
    import delivery

    projects = Path(os.environ.get("FABRICA_PROJECTS_ROOT") or root / "projects").resolve()
    project = projects / options.project
    if not project.is_dir() or project.is_symlink():
        raise WorkflowError("WORKFLOW_PROJECT_INVALID", "El proyecto no existe.")
    with acquire_workflow_admission(projects), acquire_workflow_lock(project):
        state = saved_object(project / "manifest.json")
        request = saved_object(project / "work/workflow-request.json")
        record = state.get("preview") or {}
        if (options.delivery == "publication" or request.get("delivery") != "creative"
                or record.get("status") != "ready" or record.get("revisionId") != request.get("revisionId")):
            return False
        regenerate = getattr(options, "regenerate_cover", False)
        package = record.get("tiktok")
        if regenerate and (request.get("testPresenter") or not package or package.get("pending")):
            raise WorkflowError("WORKFLOW_COVER_INVALID", "Se necesita una entrega creativa completa")
        record = delivery.current_preview(project, state)
        import tiktok
        ep = projects / "episodes" / record["episodeId"]
        spec = saved_object(ep / "data/editorial.json")
        if not regenerate and package and not package["pending"] and spec.get("cover") and spec.get("copy"):
            tiktok.restore(ep, spec)
        elif not request.get("testPresenter") and not options.reuse_media:
            runner, source = detect_runner(options.runner, os.environ, action=options.action)
            adapter = RUNNERS[runner](str(root))
            try:
                runtime = Runtime(root, runner, source, adapter, False)
                runtime.check_effort(request)
                runtime.project_id, runtime.episode_dir = project.name, ep
                runtime.event_file = project / "work/workflow-events.jsonl"
                runtime.creative_delivery = True
                runtime.phase("Portada y descripción")
                runtime.direction_profile = saved_object(project / "work/direction-profile.json").get(
                    "profile", direction.STABLE)
                capabilities = await adapter.doctor(audit=False)
                runtime.native_image = bool(capabilities.get("imageGeneration") and hasattr(adapter, "generate_image"))
                if regenerate:
                    record = await tiktok.regenerate_cover(
                        runtime, project, ep, spec, fixed=options.cover_title or "",
                        instructions=options.cover_brief or "",
                    )
                else:
                    bundle = await tiktok.prepare(runtime, ep, spec)
                    record = tiktok.attach(project, ep, bundle)
                runtime.complete()
            finally:
                await adapter.close()
        print(json.dumps(delivery.workflow_result(project, ep, delivery.summary(record)), ensure_ascii=False))
        return True


async def execute(options, root):
    runtime = None
    try:
        if options.action != "doctor" and os.environ.get("FABRICA_WORKFLOW_WORKER") == "1":
            raise WorkflowError(
                "WORKFLOW_NESTED_RUN", "La producción solo se inicia desde el chat principal."
            )
        if options.action == "resume" and not options.retry_presenter and not any(
            getattr(options, k) is not None for k in ("style", "style_reference", "topic", "minutes",
                "mode", "video_id", "name", "input_file", "narrative_reference", "presenter", "reuse_voice")
        ) and await local_cut(options, root):
            return 0
        if getattr(options, "regenerate_cover", False):
            raise WorkflowError("WORKFLOW_COVER_INVALID", "Se necesita un corte creativo terminado")
        runner, source = detect_runner(options.runner, os.environ, action=options.action)
        adapter = RUNNERS[runner](str(root))
        runtime = Runtime(root, runner, source, adapter, options.reuse_media)
        request = graph_args(options, runtime) if options.action != "doctor" else None
        if request is not None:
            runtime.check_effort(request)
        if options.action == "run" and request.get("flowAccountId"):
            # Validate a pin locally before spending time on a new script or voice.
            await inspect_local_flow(root, request["flowAccountId"])
        delivery_mode = request["delivery"] if request else getattr(options, "delivery", None) or "publication"
        creative = delivery_mode == "creative"
        runtime.creative_delivery = creative
        local_direction = runtime.retry_presenter or (request or {}).get("testPresenter")
        capabilities = {} if local_direction else (
            await adapter.doctor(audit=False) if creative else await adapter.doctor()
        )
        runtime.native_image = bool(
            capabilities.get("imageGeneration") and hasattr(adapter, "generate_image")
        )
        ready = all(capabilities.get(key) for key in ("available", "authenticated", "vision", "audio", "video"))
        ready = ready and bool(creative or capabilities.get("audit"))
        rendering = engines.capabilities()
        if options.action == "doctor":
            img_source = runtime.image_source()
            in_seatbelt = os.environ.get("CODEX_SANDBOX") == "seatbelt"
            print(
                json.dumps(
                    {
                        "ok": ready,
                        "delivery": delivery_mode,
                        "runner": runner,
                        "detection": source,
                        "capabilities": capabilities,
                        "engines": rendering,
                        "defaultEngine": "auto",
                        "flow": await inspect_local_flow(root),
                        "sandbox": {
                            "inSeatbelt": in_seatbelt,
                            "warning": (
                                "Esta shell corre bajo Codex Seatbelt: Chrome local (Flow, captura web, Remotion) "
                                "requiere ejecutar el coordinador fuera de Seatbelt."
                                if in_seatbelt
                                else None
                            ),
                        },
                        "readyForNewProduction": bool(ready and rendering["python"] and not in_seatbelt),
                        "imageGeneration": {
                            "configured": img_source is not None,
                            "source": img_source,
                            "fallback": "builtin_gemini"
                            if runtime.fallback_image_command and img_source != "builtin_gemini"
                            else None,
                            "reason": None if img_source is not None else runtime.image_reason,
                        },
                    },
                    ensure_ascii=False,
                )
            )
            return 0 if ready else 1
        if not ready and not local_direction:
            raise WorkflowError(
                "WORKFLOW_RUNNER_UNAVAILABLE", capabilities.get("reason") or f"{runner} no está listo."
            )
        target = getattr(runtime, "engine", "legacy")
        if target != "legacy":
            required = "python" if target in ("auto", "python", "video") else "remotion"
            if not rendering[required]:
                raise WorkflowError("WORKFLOW_ENGINE_UNAVAILABLE",
                    f"Falta el motor {required}. Comprueba la instalación con workflow doctor.")
        if options.reuse_media:
            os.environ["FABRICA_WORKFLOW_REUSE_MEDIA"] = "1"
        if runtime.reuse_voice:
            os.environ["FABRICA_WORKFLOW_REUSE_VOICE"] = runtime.reuse_voice
            os.environ["FABRICA_WORKFLOW_VOICE_HASHES"] = json.dumps(request["voiceHashes"])
        if options.action in ("resume", "revise"):
            os.environ["FABRICA_WORKFLOW_RESUME"] = "1"
        if creative:
            os.environ.pop("FABRICA_WORKFLOW_VOICE_REVIEW", None)
        elif runner == "codex":
            os.environ["FABRICA_WORKFLOW_VOICE_REVIEW"] = "codex"
        runtime.note(
            "run_start",
            delivery=request["delivery"],
            detection=source,
            reuseMedia=options.reuse_media,
            reuseVoice=runtime.reuse_voice,
            workflowSha256=runtime.workflow_sha_start,
        )
        runtime.log(f"Entorno detectado por {source}; corrida {runtime.run_id}")
        from produce_episode import run

        await run(runtime, request)
        return 0
    except (Exception, asyncio.CancelledError) as error:
        text = str(error)
        match = re.search(r"EXTERNAL_BLOCKER\[([A-Z_]+)\]", text) or re.match(r"(WORKFLOW_[A-Z_]+):", text)
        code = getattr(error, "code", None) or (
            "WORKFLOW_INTERRUPTED"
            if isinstance(error, asyncio.CancelledError)
            else match[1]
            if match
            else "WORKFLOW_FAILED"
        )
        if runtime and not runtime.completed:
            current_sha = runtime.check_workflow_integrity()
            runtime.note(
                "run_end",
                status="failed",
                code=code,
                workflowSha256=current_sha,
                workflowEditsDetected=runtime.workflow_edits,
            )
        print(
            json.dumps(
                {
                    "ok": False,
                    "runner": runtime.runner if runtime else None,
                    "runId": runtime.run_id if runtime else None,
                    "projectId": runtime.project_id if runtime else None,
                    "phase": runtime.current_phase if runtime else None,
                    "error": {"code": code, "message": text},
                },
                ensure_ascii=False,
            ),
            file=sys.stderr,
        )
        return 130 if code == "WORKFLOW_INTERRUPTED" else 1
    finally:
        if runtime:
            await runtime.adapter.close()


async def main():
    task = asyncio.current_task()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, task.cancel)
    return await execute(parse_args(sys.argv[1:]), Path(__file__).resolve().parents[2])


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
