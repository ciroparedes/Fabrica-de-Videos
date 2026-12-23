"""Configuration and error classification shared by both image entrypoints."""

import os
from pathlib import Path
import re
import shutil


IMAGE_RATIOS = {"9:16", "16:9", "3:4", "1:1"}
_FALLBACK_CODES = {"WORKFLOW_IMAGE_LIMIT", "WORKFLOW_IMAGE_UNAVAILABLE", "WORKFLOW_AGENT_ROLE_INVALID"}
_TRANSIENT_QUOTA_RE = re.compile(
    r"\b(quota(?:[_ ]?exceeded)?|rate[ _-]?limit(?:ed)?|too many requests|resource_exhausted|429|temporarily unavailable)\b",
    re.IGNORECASE,
)
_POLICY_REJECT_RE = re.compile(
    r"\b(policy|safety|content_filter|blocked|prohibited|schema|invalid_argument)\b",
    re.IGNORECASE,
)


def gemini_requested():
    return os.environ.get("FABRICA_IMAGE_BACKEND", "").strip().lower() == "gemini"


def _has_gemini_api_key(root):
    if (os.environ.get("GEMINI_API_KEY") or "").strip():
        return True
    if os.environ.get("VOZ_CIRO_DISABLE_DOTENV") == "1":
        return False
    env_path = Path(os.environ.get("FABRICA_DOTENV_PATH") or Path(root) / ".env")
    try:
        for line in env_path.read_text(encoding="utf-8").splitlines():
            key, _eq, value = line.strip().partition("=")
            if key.strip() == "GEMINI_API_KEY" and value.strip().strip("'\"").strip():
                return True
    except OSError:
        return False
    return False


def gemini_image_command(root):
    script = Path(root) / "scripts" / "workflows" / "generate_image_gemini.mjs"
    node = shutil.which("node")
    return [node, str(script)] if node and script.is_file() and _has_gemini_api_key(root) else None


def can_fallback_image(error):
    code = getattr(error, "code", None)
    if code:
        return code in _FALLBACK_CODES
    message = str(error).strip().lower()
    if re.match(r"^(workflow_image_limit|workflow_image_unavailable|workflow_agent_role_invalid)(?=[:\s]|$)", message):
        return True
    # Older native Antigravity versions report a missing role as plain text.
    if re.fullmatch(r"unknown agent type[: ]+['\"]?image-generator['\"]?(?: unavailable)?[.]?", message):
        return True
    # Plain-text quota / rate-limit / 429 errors without an explicit policy/schema refusal.
    if _TRANSIENT_QUOTA_RE.search(message) and not _POLICY_REJECT_RE.search(message):
        return True
    return False
