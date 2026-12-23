#!/bin/sh
set -eu
ALIGNMENT_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ALIGNMENT_WORKSPACE=$(CDPATH= cd -- "$ALIGNMENT_ROOT/../.." && pwd)
ALIGNMENT_ENV="$ALIGNMENT_WORKSPACE/.runtime/alignment"
command -v uv >/dev/null 2>&1 || { echo 'Se requiere uv para preparar el entorno aislado.' >&2; exit 1; }
if [ ! -x "$ALIGNMENT_ENV/bin/python" ]; then
  uv venv --python 3.11 "$ALIGNMENT_ENV"
fi
if [ -f "$ALIGNMENT_ROOT/requirements.lock.txt" ]; then
  uv pip sync --python "$ALIGNMENT_ENV/bin/python" "$ALIGNMENT_ROOT/requirements.lock.txt"
else
  uv pip install --python "$ALIGNMENT_ENV/bin/python" -r "$ALIGNMENT_ROOT/requirements.txt"
  uv pip freeze --python "$ALIGNMENT_ENV/bin/python" > "$ALIGNMENT_ROOT/requirements.lock.txt"
fi
"$ALIGNMENT_ENV/bin/python" "$ALIGNMENT_ROOT/setup_models.py"
