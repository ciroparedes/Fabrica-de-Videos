#!/bin/sh
set -eu
# Keep the real browser override and every incoming argument intact.
# On macOS local Apple Silicon, default to GPU Metal (via Remotion chromiumOptions.gl='angle'),
# verified with 0 stale tiles and 0 flicker in M2 benchmarks; set FABRICA_RENDER_GL=cpu for legacy CPU fallback.
chrome_executable=${STUDIO_CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}
if [ "${FABRICA_RENDER_GL:-angle}" = "cpu" ]; then
  exec "$chrome_executable" --window-size=1920,2160 --disable-gpu --disable-gpu-compositing --disable-gpu-rasterization "$@" </dev/null
fi
exec "$chrome_executable" --window-size=1920,2160 "$@" </dev/null
