"""Summarize append-only production events, including resumed and overlapping work."""
from collections import Counter, defaultdict
from datetime import datetime
import json
import os
import tempfile


def wall_ms(ranges):
    total = 0
    through = 0
    for start, end in sorted(ranges):
        total += max(0, end - max(start, through))
        through = max(end, through)
    return total


def report(events):
    threads, stages, ranges = {}, defaultdict(Counter), defaultdict(list)
    totals = Counter()
    operations = defaultdict(lambda: defaultdict(list))
    started, run_spans = {}, []
    first_turn, first_preview = {}, {}
    uncached, incomplete = Counter(), set()
    retries = Counter()
    runs, efforts, trials, missing = {}, defaultdict(set), [], 0
    engine = {}
    fields = ("inputTokens", "cachedInputTokens", "outputTokens", "totalTokens")
    for row in events:
        kind = row.get("event")
        phase = row.get("phase", "")
        window = row.get("runId"), phase
        stamp = row.get("timestamp")
        end = round(datetime.fromisoformat(stamp).timestamp()*1000) if stamp else None
        if kind == "run_end":
            runs[row["runId"]] = {"status": row["status"], "elapsedMs": row.get("elapsedMs")}
            if end is not None and type(row.get("elapsedMs")) is int:
                run_spans.append((end-row["elapsedMs"], end))
        if (kind in ("phase", "run_end") and row.get("previousPhase") and end is not None
                and type(row.get("phaseElapsedMs")) is int):
            ranges[row["previousPhase"]].append((end - row["phaseElapsedMs"], end))
        if kind == "composition":
            engine.update(requested=row.get("requested", "legacy"), selected=row.get("source"))
        if kind == "render" and row.get("engine"):
            engine["used"] = row["engine"]
            engine["compositor"] = row.get("compositor")
        if kind == "agent_start":
            guide = row.get("instructions") or {}
            if "bytes" in guide:
                stages[phase]["instructionBytes"] += guide["bytes"]
            if end is not None:
                first_turn.setdefault(window, end)
        if kind in ("rehearsal_excerpt", "rehearsal") and end is not None:
            # Never include downtime across a resume. Count the model's actual
            # cumulative deltas through the first playable excerpt of this run.
            if window in first_turn and window not in first_preview and end >= first_turn[window]:
                first_preview[window] = dict(
                    runId=window[0], phase=phase, elapsedMs=end-first_turn[window],
                    uncachedInputTokens=uncached.get(window) if window not in incomplete else None,
                    cacheHit=bool(row.get("cacheHit")))
        if kind in ("render", "rehearsal", "rehearsal_excerpt", "render_base") and not row.get("cacheHit"):
            timings = row if kind == "render_base" else (row.get("timings") or {})
            for key in ("drawMs", "overlayMs", "encodeMs", "mixMs", "muxMs", "checkMs"):
                if type(timings.get(key)) is int:
                    stages[phase][key] += timings[key]
            for key in ("baseReused", "pictureReused", "mixReused"):
                if timings.get(key):
                    stages[phase][key] += 1
        if kind == "agent_start" and end is not None:
            started[row["callId"]] = end
        operation = {"agent_end": "generation", "render": "render", "rehearsal": "rehearsal",
                     "rehearsal_complete": "rehearsal", "rehearsal_excerpt": "excerpts",
                     "flow": "flow", "voice": "voice", "tiktok": "packaging"}.get(kind)
        if operation and end is not None:
            begin = started.pop(row.get("callId"), None) if kind == "agent_end" else None
            if begin is None and isinstance(row.get("elapsedMs"), (int, float)):
                begin = end - row["elapsedMs"]
            if begin is not None:
                operations[operation][phase].append((begin, end))
        if kind == "rehearsal_resume":
            stages[phase]["rehearsalsResumed"] += 1
        if kind == "flow" and row.get("retry"):
            retries["presenter"] += 1
            stages[phase]["presenterRetries"] += 1
        if kind == "rehearsal_complete":
            retries["rehearsal"] += max(0, row["attempts"] - 1)
            stages[phase]["rehearsalRetries"] += max(0, row["attempts"] - 1)
            trials.append({k: row[k] for k in ("status", "attempts", "elapsedMs", "selection", "missing")})
        if kind in ("rehearsal_excerpt", "rehearsal", "render"):
            stages[phase]["reused"] += int(bool(row.get("cacheHit") or row.get("mediaReused")))
        if kind != "agent_end":
            continue
        stage = stages[phase]
        stage["interventions"] += 1
        if row.get("task") == "repair":
            retries["repair"] += 1
            stage["repairs"] += 1
        if row.get("task") == "repair" or row.get("status") == "failed":
            stage["repairsOrFailures"] += 1
        if row.get("effort"):
            efforts[phase].add((row.get("model"), row["effort"], row.get("sentEffort"), row.get("confirmedEffort")))
        thread, usage = row.get("sessionId"), row.get("threadTokens")
        if not thread or not usage or any(type(usage.get(k)) is not int for k in fields):
            incomplete.add(window)
            missing += 1
            stage["callsWithoutUsage"] += 1
            continue
        previous = threads.get(thread, {})
        if any(usage[key] < previous.get(key, 0) for key in fields):
            incomplete.add(window)
            missing += 1
            stage["callsWithoutUsage"] += 1
            continue
        uncached[window] += (usage["inputTokens"] - previous.get("inputTokens", 0)
                             - usage["cachedInputTokens"] + previous.get("cachedInputTokens", 0))
        for key in fields:
            delta = usage[key] - previous.get(key, 0)
            stage[key] += delta
            totals[key] += delta
        threads[thread] = usage
    times = {}
    for name, groups in operations.items():
        times[name] = wall_ms([span for spans in groups.values() for span in spans])
        for phase, spans in groups.items():
            stages[phase][name + "Ms"] = wall_ms(spans)
    for phase, spans in ranges.items():
        stages[phase]["wallMs"] = wall_ms(spans)
    for counter in [totals, *stages.values()]:
        if "inputTokens" in counter:
            counter["uncachedInputTokens"] = counter["inputTokens"] - counter["cachedInputTokens"]
            counter["uncachedPlusOutput"] = counter["uncachedInputTokens"] + counter["outputTokens"]
    def models(values):
        return [dict(model=model, requested=req, sent=sent, confirmed=confirmed)
                for model, req, sent, confirmed in sorted(values, key=str)]

    by_phase = {phase: dict(counts, models=models(efforts[phase])) for phase, counts in stages.items()}
    return dict(runs=runs, engine=engine, activeMs=wall_ms(run_spans or [span for group in ranges.values() for span in group]),
                operationsMs=times, retries=dict(retries), unfinishedCalls=len(started),
                stages=by_phase, tokens=dict(totals), sessions=len(threads), callsWithoutUsage=missing,
                models=models(set().union(*efforts.values())), rehearsals=trials,
                firstPreviews=list(first_preview.values()))


def write_summary(source):
    with source.open(encoding="utf-8") as stream:
        result = report(json.loads(line) for line in stream if line.strip())
    with tempfile.NamedTemporaryFile("w", dir=source.parent, delete=False, encoding="utf-8") as out:
        json.dump(result, out, ensure_ascii=False, indent=2)
    os.replace(out.name, source.with_name("workflow-metrics.json"))
