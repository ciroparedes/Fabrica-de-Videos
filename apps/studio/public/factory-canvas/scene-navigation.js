function timedEntries(entries) {
  return entries
    .filter(entry => Number.isFinite(entry.startSec) && Number.isFinite(entry.endSec) &&
      entry.startSec >= 0 && entry.endSec > entry.startSec)
    .sort((a, b) => a.startSec - b.startSec);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function findSceneAt(scenes, seconds) {
  const last = scenes.at(-1);
  if (seconds === last?.endSec) return last;
  let low = 0;
  let high = scenes.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (scenes[middle].startSec <= seconds) low = middle + 1;
    else high = middle;
  }
  const scene = scenes[low - 1];
  return scene && seconds < scene.endSec ? scene : null;
}

export function layerSegments(scenes, trackId, duration, { prefix = trackId, status = 'pending' } = {}) {
  if (!(duration > 0)) return [];
  return scenes.map((scene, index) => {
    const start = Math.max(0, Math.min(duration, scene.startSec));
    const end = Math.min(duration, scene.endSec);
    if (end <= start) return null;
    return {
      id: `${prefix}_${scene.id}`,
      label: scene.title,
      status: typeof status === 'function' ? status(scene, index) : status,
      startPct: start / duration * 100,
      widthPct: (end - start) / duration * 100,
      meta: { startSec: start, endSec: end, sceneId: scene.id },
    };
  }).filter(Boolean);
}

export function buildAssemblyScenes({ cuts = [], beats = [], voiceOffsets = [] } = {}) {
  const editorial = timedEntries(cuts);
  const storyboard = timedEntries(beats);
  const voice = timedEntries(voiceOffsets);
  const source = editorial.length ? 'cut' : storyboard.length ? 'story' : 'voice';
  const rows = editorial.length ? editorial : storyboard.length ? storyboard : voice;
  return rows.map((row, index) => {
    const beat = source === 'story' ? row : findSceneAt(storyboard, row.startSec + .01);
    const voiceScene = findSceneAt(voice, (row.startSec + row.endSec) / 2);
    return {
      id: `${source}:${row.id ?? row.index ?? row.sceneNum ?? (index + 1)}`,
      title: text(beat?.title).replace(/^\d+\s*[·.:-]\s*/, '') || text(row.modeLabel) || text(row.title) || `Escena ${index + 1}`,
      caption: text(beat?.onScreenText),
      startSec: row.startSec,
      endSec: row.endSec,
      voiceSceneNum: voiceScene?.sceneNum || null,
    };
  });
}

export function timecode(seconds, precise = false) {
  const value = Math.max(0, Number(seconds) || 0);
  const tenths = Math.floor(value * 10 + 1e-6);
  const minutes = Math.floor(tenths / 600);
  const secs = String(Math.floor(tenths / 10) % 60).padStart(2, '0');
  return `${minutes}:${secs}${precise ? `.${tenths % 10}` : ''}`;
}
