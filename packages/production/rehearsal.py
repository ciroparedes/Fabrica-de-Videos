"""One focused rehearsal of the editable mix, before creative delivery."""

import math
import time

from media import FPS, cached_proof, checksum, digest, effective_clock, fingerprint, local, read, save, visible_plan
from review import BOOL, NUMBER, TEXT, collection, fields, require_coverage, samples, video_inputs


SEQUENCE_REVIEW = fields(
    summary=TEXT, complexPhysics=BOOL,
    assessment=collection(fields(video=TEXT, moment=TEXT, at=NUMBER, visible=TEXT, connection=TEXT,
                                 decision=TEXT, unclear=BOOL)),
)


def decisive_time(clock, brief, events, focus):
    duration = clock["source"]["durationMs"]

    def valid(t):
        return type(t) is int and 0 <= t < duration

    if valid(focus.get("atMs")):
        return focus["atMs"], "director"
    for event in sorted(events, key=lambda e: not e.get("critical")):
        if valid(event.get("atMs")) and (event.get("critical") or event.get("kind") == "impact" or "contact" in event):
            return event["atMs"], "event"
    pauses = {p["id"]: p for p in clock.get("pauses", [])}
    words = clock.get("words", [])
    for beat in brief.get("storyBeats", []):
        after = beat.get("after", "")
        if after in ("START", "END"):
            continue
        pause = pauses.get(beat.get("id"))
        if pause:
            return (pause["startMs"] + pause["endMs"]) // 2, "pause"
        offset = beat.get("afterWord")
        if type(offset) is int and 0 < offset <= len(words):
            return min(duration - 1, words[offset-1]["endMs"]), "beat"
        phrase = after.split()
        for i in range(len(phrase), len(words) + 1):
            if phrase and phrase == [w["text"] for w in words[i-len(phrase):i]]:
                return min(duration - 1, words[i-1]["endMs"]), "beat"
    return duration // 2, "middle"


def _story_windows(clock, brief, spec, presenter):
    """Map the script's word boundaries onto the actual take, including authored pauses."""
    duration, words = clock["source"]["durationMs"], clock["words"]
    beats = {b["id"]: b for b in brief["storyBeats"]}
    pauses = {p["id"]: p for p in clock.get("pauses", [])}

    def boundary(name):
        beat = beats.get(name, {})
        count = beat.get("afterWord")
        if type(count) is not int or not 0 <= count <= len(words):
            raise ValueError(f"Falta el ancla de {name} en el reloj de voz")
        if name == "cause":
            # Include the spoken cue itself, even when the action starts in a pause.
            size = max(1, len(beat.get("after", "").split()))
            return words[max(0, count-size)]["startMs"] if count else 0
        if name in pauses:
            return pauses[name]["endMs"]
        return words[count-1]["endMs"] if count else 0

    bridge, cause, effect = map(boundary, ("bridge", "cause", "effect"))
    if not (0 < bridge <= duration and 0 <= cause < effect <= duration):
        raise ValueError("La explicación no tiene intervalos válidos en la locución")
    last = next((i+1 for i in range(len(words)-2, -1, -1)
                 if words[i]["text"].rstrip("»”\"')").endswith((".", "?", "!", "…"))), 0)
    chosen = [(0, min(duration, bridge+500), "inicio", 4),
              (max(0, cause-500), min(duration, effect+500), "demostracion", 4),
              (max(0, words[last]["startMs"]-500), duration, "cierre", 4)]
    payoff = brief.get("narrativeBasis", {}).get("payoff", "").split()
    if payoff:
        tokens = [w["text"] for w in words]
        for end in range(len(tokens), len(payoff)-1, -1):
            if tokens[end-len(payoff):end] == payoff:
                chosen.append((words[end-len(payoff)]["startMs"], words[end-1]["endMs"], "respuesta", 4))
                break
    if presenter:
        plan = visible_plan(presenter, spec.get("presenterCuts"))
        for i, row in enumerate(plan["appearances"], 1):
            role = "ciro" if row["status"] in ("ready", "recovered") else "sustitucion"
            chosen.append((max(0, row["startMs"]-500), min(duration, row["endMs"]+500), f"{role}{i}", 4))
    return chosen, (cause+effect)//2


def intervals(clock, brief, spec, focus, presenter=None):
    """Render each frame once. Sample brief contacts independently of the base cadence."""
    duration = clock["source"]["durationMs"]
    events = spec.get("events", [])
    at, reason = decisive_time(clock, brief, events, focus)
    sequence = brief.get("narrativeMode") == "explanation"
    if sequence:
        chosen, center = _story_windows(clock, brief, spec, presenter)
        if reason not in ("director", "event"):
            at, reason = center, "demonstration"
    else:
        chosen = [(0, min(duration, 3000), "inicio", 4),
                  (max(0, duration - 3000), duration, "cierre", 4)]
    start = max(0, min(at - 2000, duration - 4000))
    end = min(duration, start+4000)
    chosen.append((start, end, "accion", 4 if sequence else 10))
    impacts = {e.get("atMs") for e in events if e.get("kind") == "impact" or "contact" in e}
    if focus.get("contact") is True and reason == "director":
        impacts.add(at)
    contacts = sorted(t for t in impacts if type(t) is int and 0 <= t < duration)
    for i, t in enumerate(contacts):
        # Keep render windows at the base rate where possible. The reader
        # requests only the short, merged contact ranges at native cadence.
        a, b = max(0, t-200), min(duration, t+200)
        if not any(left <= a and b <= right for left, right, _, _ in chosen):
            chosen.append((a, b, f"contacto{i+1}", 0))
    spans = []
    for a, b, name, fps in sorted(chosen):
        if not spans or spans[-1]["endMs"] < a:
            spans.append(dict(startMs=a, endMs=b, moments=[], fps=fps))
        span = spans[-1]
        span["endMs"] = max(b, span["endMs"])
        span["fps"] = max(fps, span["fps"])
        span["moments"].append(name)
        if sequence and not name.startswith("contacto"):
            span.setdefault("cues", {})[name] = [a, b]
    for span in spans:
        if sequence and "accion" in span["moments"]:
            # A long merged passage needs dense sampling only around the decisive action.
            span["actionMs"] = [start, end]
        points = [t for t in contacts if span["startMs"] <= t < span["endMs"]]
        if points:
            span["contactMs"] = points[0]
            if len(points) > 1:
                span["otherContactsMs"] = points[1:]
        if not span["fps"]:
            span["fps"] = FPS
    return dict(atMs=at, reason=reason, spans=spans)


def ranges(span, info):
    n = info["frames"]
    yield 0, n, span["fps"]
    if "actionMs" in span:
        a, b = (math.ceil(t*FPS/1000)-info["firstFrame"] for t in span["actionMs"])
        yield a, b, 10
    if "contactMs" not in span or span["fps"] == FPS:
        return
    merged = []
    for at in [span["contactMs"], *span.get("otherContactsMs", [])]:
        p = min(n - 1, max(0, round(at * FPS / 1000) - info["firstFrame"]))
        a, b = max(0, p-6), min(n, p+6)
        if merged and a <= merged[-1][1]:
            merged[-1] = merged[-1][0], b, FPS
        else:
            merged.append((a, b, FPS))
    yield from merged


def require_frames(rows, total_frames, first, last, fps):
    """Check the received image grid, independently of the requested rate."""
    stamps = samples([r for r in rows if r.get("fps", 0) >= fps], total_frames / FPS)
    frames = sorted({round(t * FPS) for t in stamps if first <= round(t * FPS) < last})
    step = math.ceil(FPS / fps)
    if (not frames or len(frames) < math.ceil((last-first)*fps/FPS) or frames[0] > first + (fps < FPS)
            or any(b-a > step for a, b in zip(frames, frames[1:] + [last]))):
        raise ValueError("Faltan imágenes de la acción")


def missing(proofs, spans, receipts):
    """Neither a broad low-rate read nor an unfinished page proves observation."""
    pending = []
    for label, (movie, info) in proofs.items():
        span = spans[label]
        rows = [r for r in receipts if r["video"] == label and r["sha256"] == info["sha256"]]
        for first, last, fps in ranges(span, info):
            start, end = first / FPS, last / FPS
            try:
                require_coverage(rows, {label: (movie, info)}, scope={"spans": [(start, end)]})
                require_frames(rows, info["frames"], first, last, fps)
            except ValueError as error:
                pending.append(dict(video=label, start=round(start, 6), end=round(end, 6), fps=fps,
                                    startMs=round((info["firstFrame"]+first)*1000/FPS),
                                    endMs=round((info["firstFrame"]+last)*1000/FPS),
                                    reason=str(error)))
    return pending


def instructions(pending, retry, adjusted=False, sequences=None):
    retry_note = "Completa solo las lecturas pendientes del mismo ensayo. " if retry else ""
    lines = [retry_note + ("Conserva la edición intacta." if adjusted else
             "Compara la apertura, la acción y el cierre con su mezcla. ¿Se entiende solo con lo visible "
             "qué cambió y por qué? ¿Coinciden los gestos con la voz? Tras ver los pasajes, ajusta lo que "
             "mejore la continuidad, la lectura, el peso o el sonido. Puedes dejarlo intacto. "
             "Termina sin pedir más recursos ni ensayos."),
             'Usa get_metadata y video_view con modalities=["frames","audio"], resolution=360. '
             'Completa todas las páginas. Tiempos en segundos de cada copia.']
    if sequences:
        if not adjusted:
            lines.append("Sigue la pista inicial hasta la respuesta. Revisa la función y el apoyo físico "
                         "de Ciro en sus entradas y salidas. Si falta una toma, continúa la acción.")
        lines.append("En assessment, por cada momento observado indica video, moment, at, pista visible, "
                     "vínculo con la voz (connection), decisión (decision) y duda pendiente (unclear).")
        for label, span in sequences.items():
            for moment, (a, b) in span.get("cues", {}).items():
                lines.append(f'{label} · {moment} · {max(0, a/1000-span["firstFrame"]/FPS):.3f}'
                             f'–{b/1000-span["firstFrame"]/FPS:.3f} s')
    for row in pending:
        lines.append(f'{row["video"]} de {row["start"]} a {row["end"]} s, fps={row["fps"]} '
                     f'(tiempo original {row["startMs"]}–{row["endMs"]} ms).')
    return "\n".join(lines)


def passage_name(span):
    moments = [name for name in span["moments"] if not name.startswith("contacto")]
    name = "Pasaje_" + "_".join(moments or span["moments"][:1])
    # VideoAccess labels may contain at most 48 characters, even after merging many cues.
    return name if len(name) <= 48 else name[:32] + "_" + str(span["startMs"])


def _assessment(spans, observations):
    """A director's reading is separate from the technical receipt for a clip."""
    expected = {moment for span in spans.values() for moment in span.get("cues", {})}
    current = {}
    for row in observations:
        span = spans.get(row.get("video"))
        if not span or row.get("spanKey") != checksum(span):
            continue
        moment, t = row.get("moment"), row.get("at")
        bounds = span.get("cues", {}).get(moment)
        if not bounds or type(t) not in (int, float) or not 0 <= t < span["frames"]/FPS:
            continue
        absolute = 1000*(t+span["firstFrame"]/FPS)
        if (bounds[0] <= absolute < bounds[1] and type(row.get("unclear")) is bool
                and all(str(row.get(k) or "").strip() for k in ("visible", "connection", "decision"))):
            current[moment] = row
    return dict(status="recorded" if expected == current.keys() else "incomplete",
                missing=sorted(expected-current.keys()), unclear=sorted(k for k, v in current.items() if v["unclear"]))


def restore(ep, project, inputs):
    """Rebuild coverage from the signed excerpt reports, even after an adjustment."""
    if not (project / "work/rehearsal.json").exists():
        return None
    old = read(local(project, "work/rehearsal.json"))
    if old.get("after") != inputs or old.get("episode") != ep.name:
        return None
    if old.pop("checksum", None) != checksum(old):
        raise ValueError("El registro del ensayo cambió")
    proofs, spans = {}, {}
    observed = old["after"] if old.get("version") == 2 else old["before"]
    for span in old["selection"]["spans"]:
        label = passage_name(span)
        a, n = span["firstFrame"], span["frames"]
        folder = ep / "work/reviews" / f"excerpt-{observed}-{a}-{a+n}"
        proof = cached_proof(folder, dict(cut="excerpt", inputs=observed, sha256=span["sha256"],
                                          firstFrame=a, frames=n, width=540, height=960))
        if not proof or a != math.ceil(span["startMs"]*FPS/1000) or a+n != math.ceil(span["endMs"]*FPS/1000):
            raise ValueError("No se pudo validar la copia del ensayo")
        proofs[label], spans[label] = proof, span
    pending = missing(proofs, spans, old["reads"])
    if old.get("version") == 2 and old.get("assessment") != _assessment(spans, old["observations"]):
        raise ValueError("Apreciación del ensayo incoherente")
    if (not proofs or old["attempts"] not in (1, 2) or old["missing"] != pending
            or old["status"] != ("unverified" if pending else "verified")):
        raise ValueError("Cobertura del ensayo incoherente")
    return old, proofs, spans


async def _render_windows(ep, spec, brief, render, note, inputs):
    focus = {}
    if (ep / "work/focus.json").exists():
        path = local(ep, "work/focus.json")
        try:
            value = read(path)
            if isinstance(value, dict):
                focus = value
        except ValueError:
            note("focus_invalid")
    presenter = None
    if brief.get("narrativeMode") == "explanation" and (ep / "data/presenter.json").is_file():
        presenter = read(local(ep, "data/presenter.json"))
    selection = intervals(effective_clock(ep), brief, spec, focus, presenter)
    spans = {passage_name(span): span for span in selection["spans"]}
    proofs = {}
    for label, span in spans.items():
        stats = {}
        interval = span["startMs"], span["endMs"]
        render_start = time.monotonic()
        movie, report = await render(ep, "excerpt", interval, creative=True, cache_stats=stats)
        if (report["inputs"] != inputs or report["cut"] != "excerpt"
                or report["firstFrame"] != math.ceil(interval[0]*FPS/1000)
                or report["frames"]+report["firstFrame"] != math.ceil(interval[1]*FPS/1000)):
            raise ValueError("El ensayo pertenece a otro montaje o intervalo")
        proofs[label] = movie, report
        span.update(sha256=report["sha256"], firstFrame=report["firstFrame"], frames=report["frames"])
        note("rehearsal_excerpt", **span, elapsedMs=round(1000*(time.monotonic()-render_start)),
             cacheHit=bool(stats.get("cacheHit")), mediaReused=bool(stats.get("mediaReused")),
             timings={} if stats.get("cacheHit") else report.get("timings"))
    return selection, proofs, spans


async def perform(ep, project, spec, brief, render, observe, note, ensure, *, guidance=""):
    """One creative adjustment. Sequence rehearsals confirm the current edit in the same retry budget."""
    record = project / "work/rehearsal.json"
    inputs = fingerprint(ep, ep / "data")
    sequence = brief.get("narrativeMode") == "explanation"
    started = time.monotonic()
    restored = restore(ep, project, inputs)
    if restored:
        old, proofs, spans = restored
        note("rehearsal_resume", status=old["status"], inputs=inputs)
        if not old["missing"] or old["attempts"] == 2:
            return old
        selection, receipts = old["selection"], old["reads"]
        observations = old.get("observations", [])
        replaced = old.get("replaced")
        previous_ms, initial = old["elapsedMs"], old["attempts"]
        inputs = old["before"]
    else:
        previous_ms, initial, receipts, observations, replaced = 0, 0, [], [], None
        selection, proofs, spans = await _render_windows(ep, spec, brief, render, note, inputs)
    pending = missing(proofs, spans, receipts)
    for attempt in range(initial, 2):
        ensure()
        videos = video_inputs(proofs)
        labels = {p["video"] for p in pending}
        current = fingerprint(ep, ep / "data") if attempt else inputs
        subset = {k: v for k, v in spans.items() if k in labels} if sequence else None
        try:
            prompt = instructions(pending, attempt, current != inputs or (sequence and attempt), subset)
            if sequence and not attempt:
                prompt = guidance + prompt
            result = await observe(prompt, {k: v for k, v in videos.items() if k in labels})
            reads = [r for r in result.get("videoReads", []) if r.get("video") in labels]
            receipts.extend(reads)
            if sequence:
                for row in result.get("assessment", []):
                    label, t = row.get("video"), row.get("at")
                    if label not in labels or type(t) not in (int, float):
                        continue
                    span = spans[label]
                    seen = [r for r in reads if r["video"] == label and r["sha256"] == span["sha256"]
                            and r["start"] <= t < r["end"]]
                    if any(r.get("frames") for r in seen) and any(r.get("audio") for r in seen):
                        observations.append(dict(row, sha256=span["sha256"], spanKey=checksum(span), inputs=current))
        except RuntimeError as exc:
            if getattr(exc, "code", None) != "WORKFLOW_VIDEO_ACCESS":
                raise
            note("rehearsal_access_error", detail=str(exc)[:240])
        ensure()
        for label, path in videos.items():
            if digest(local(path.parent, path.name)) != proofs[label][1]["sha256"]:
                raise ValueError("Cambió el ensayo durante la observación")
        after = fingerprint(ep, ep / "data")
        if (current != inputs or (sequence and attempt)) and current != after:
            raise ValueError("El reintento técnico modificó el montaje ajustado")
        if sequence and current != after:
            # Cuts, layout and event times can all change. Re-evaluate the actual intervals
            # and carry receipts only where both the position and encoded bytes match.
            prior = spans
            replaced = dict(selection=selection, reads=receipts)
            if (ep / "data/editorial.json").is_file():
                spec = read(local(ep, "data/editorial.json"))
            selection, proofs, spans = await _render_windows(ep, spec, brief, render, note, after)
            same = {key for key, span in spans.items() if span == prior.get(key)}
            receipts = [r for r in receipts if r["video"] in same]
        pending = missing(proofs, spans, receipts)
        result = dict(episode=ep.name, before=inputs, after=after, selection=selection,
                      status="unverified" if pending else "verified", missing=pending,
                      attempts=attempt+1, elapsedMs=previous_ms + round(1000*(time.monotonic()-started)))
        if sequence:
            result.update(version=2, assessment=_assessment(spans, observations))
        evidence = dict(result, reads=receipts)
        if sequence:
            evidence["observations"] = observations
            if replaced:
                evidence["replaced"] = replaced
        save(record, dict(evidence, checksum=checksum(evidence)))
        if not pending:
            break
    note("rehearsal_complete", **result)
    return result
