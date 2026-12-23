"""Bind the author's intent to the spoken words. Editorial judgment belongs to the author."""

import hashlib


def seal(text, brief):
    """Match validateStory in editorial.cjs, preserving internal whitespace and line endings."""
    basis = brief.get("narrativeBasis")
    promise = brief.get("singlePromise")
    if not isinstance(promise, str) or not promise.strip():
        raise ValueError("Falta el propósito del guion en singlePromise.")
    if not isinstance(basis, dict):
        raise ValueError("Faltan las citas de apertura y resolución en narrativeBasis.")
    opening, payoff = basis.get("opening"), basis.get("payoff")
    text, promise = text.strip(), promise.strip()
    if not text or "\0" in text or "\0" in promise:
        raise ValueError("Texto o promesa no válidos.")
    if not isinstance(opening, str) or not opening.strip() or not text.startswith(opening.strip()):
        raise ValueError("narrativeBasis.opening debe citar el inicio literal de la locución.")
    if not isinstance(payoff, str) or not payoff.strip() or payoff.strip() not in text:
        raise ValueError("narrativeBasis.payoff debe citar un pasaje literal de la locución.")
    digest = hashlib.sha256((text + "\0" + promise).encode()).hexdigest()
    if "sha256" in basis and basis["sha256"] != digest:
        raise RuntimeError("WORKFLOW_DRAFT_CHANGED: La huella de narrativeBasis no corresponde al guion y a su promesa.")
    brief["singlePromise"] = promise
    brief["narrativeBasis"] = dict(opening=opening.strip(), payoff=payoff.strip(), sha256=digest)
    return hashlib.sha256((text + "\n").encode()).hexdigest()


def check_repair(before, after, text, *, narrative_version=1):
    """Allow metadata fixes, never a cheaper story with its obligations removed."""
    promise = before.get("singlePromise")
    if isinstance(promise, str) and promise.strip() and str(after.get("singlePromise", "")).strip() != promise.strip():
        raise RuntimeError("WORKFLOW_DRAFT_CHANGED: La reparación modificó la promesa.")
    if narrative_version == 2:
        mode = before.get("narrativeMode")
        if mode in ("explanation", "other") and after.get("narrativeMode") != mode:
            raise RuntimeError("WORKFLOW_DRAFT_CHANGED: La reparación modificó el modo narrativo.")
        opening = before.get("openingVisual")
        if (isinstance(opening, str) and opening.strip()
                and str(after.get("openingVisual", "")).strip() != opening.strip()):
            raise RuntimeError("WORKFLOW_DRAFT_CHANGED: La reparación modificó la apertura visual.")
    for key in ("evidence", "storyBeats"):
        old, new = before.get(key), after.get(key)
        if not isinstance(old, list) or not old:
            continue
        if not isinstance(new, list) or len(new) < len(old):
            raise RuntimeError(f"WORKFLOW_DRAFT_CHANGED: Se perdió información de {key}.")
        for original, changed in zip(old, new):
            if not isinstance(original, dict) or not isinstance(changed, dict):
                continue  # The schema validator handles invalid records.
            if key == "evidence":
                quote = original.get("scriptQuote")
                if isinstance(quote, str) and quote and quote in text and changed.get("scriptQuote") != quote:
                    raise RuntimeError("WORKFLOW_DRAFT_CHANGED: Se sustituyó una afirmación.")
                if original.get("kind", "fact") == "fact" and changed.get("kind", "fact") != "fact":
                    raise RuntimeError("WORKFLOW_DRAFT_CHANGED: Se reclasificó un hecho.")
            if original.get("source") and not changed.get("source"):
                raise RuntimeError("WORKFLOW_DRAFT_CHANGED: Se eliminó una fuente.")
