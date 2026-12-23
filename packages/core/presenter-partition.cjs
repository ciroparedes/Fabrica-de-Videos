'use strict';

const { createHash } = require('node:crypto');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const FPS = 24;
const MAX_FRAMES = 15 * FPS;
const seconds = frames => Number((frames / FPS).toFixed(6));
const milliseconds = frames => Math.round(frames * 1000 / FPS);

// The paused master consists of whole frames (1000 PCM samples each). A
// second ceiling after ms rounding would invent a final frame for e.g. 6042 ms.
function presenterFrameCount(clock) {
  const frames = clock.source.durationMs * FPS / 1000;
  return clock.pauses?.length ? Math.round(frames) : Math.ceil(frames);
}

// Placement is edited locally, outside the Flow fingerprint. Validate before spending on takes.
function validPath(points, durationMs) {
  return Array.isArray(points) && points.length > 0 && points.every((point, i) =>
    Number.isSafeInteger(point?.atMs) && point.atMs >= 0 && point.atMs <= durationMs &&
    (!i || points[i - 1].atMs < point.atMs) && Number.isFinite(point.x) &&
    Number.isFinite(point.y) && Number.isFinite(point.scale) && point.scale > 0);
}

// Derive the presenter track from the *same* words used by the director, never
// from old TTS block numbers, estimated sentence lengths or a previous montage.
function presenterPartition({ plan, clock, script, profile, normalizeEmotion }) {
  const { words, source } = clock;
  if (plan?.version !== 1 || plan.voiceSha256 !== source.sha256 || plan.durationMs !== source.durationMs ||
      !Array.isArray(plan.appearances) || !plan.appearances.length ||
      !words.length || words.map(w => w.text).join(' ') !== script.trim().split(/\s+/u).join(' ')) {
    throw new Error('El plan del presentador no corresponde a la voz y al guion actuales.');
  }
  const indexes = new Map();
  for (const [i, w] of words.entries()) {
    if (!w.id || indexes.has(w.id) || !Number.isSafeInteger(w.startMs) || !Number.isSafeInteger(w.endMs) ||
        w.startMs < 0 || w.endMs > source.durationMs || w.startMs >= w.endMs ||
        (i && w.startMs < words[i - 1].startMs)) {
      throw new Error('Reloj de palabras inválido para el presentador.');
    }
    indexes.set(w.id, i);
  }
  // Reserved PCM is already on the master. Undo the clock's ms rounding at
  // each absolute 24 fps cut rather than dividing a long pause at its midpoint.
  const pauses = new Map();
  for (const {afterWord, startMs, endMs} of clock.pauses || []) {
    if (!Number.isSafeInteger(afterWord) || afterWord < 0 || afterWord > words.length || pauses.has(afterWord) ||
        !Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs >= endMs ||
        startMs < (words[afterWord - 1]?.endMs ?? 0) || endMs > (words[afterWord]?.startMs ?? source.durationMs)) {
      throw new Error('La pausa de Ciro no coincide con el reloj de palabras.');
    }
    pauses.set(afterWord, {start:Math.round(startMs * FPS / 1000), end:Math.round(endMs * FPS / 1000)});
  }
  const ids = new Set();
  const appearances = plan.appearances.map(item => {
    const first = indexes.get(item.firstWordId), last = indexes.get(item.lastWordId);
    if (!item.id || ids.has(item.id) || !(first <= last) ||
        !['hook', 'inset', 'closing'].includes(item.role) ||
        !['full', 'circle', 'bust'].includes(item.mode) ||
        (item.path !== undefined && !validPath(item.path, source.durationMs)) ||
        !Number.isSafeInteger(item.startMs) || !Number.isSafeInteger(item.endMs) ||
        item.startMs < 0 || item.startMs >= item.endMs || item.endMs > source.durationMs) {
      throw new Error('Intervención de Ciro no válida.');
    }
    for (const cut of pauses.keys()) {
      if (first < cut && cut <= last) throw new Error('La intervención de Ciro cruza una pausa reservada.');
    }
    ids.add(item.id);
    return {...item, scenes: []};
  });

  // At a shared syllable in a very short video the opening and closing may use
  // a single take. The visibility windows remain separate.
  const groups = [];
  for (const item of appearances) {
    const first = indexes.get(item.firstWordId), last = indexes.get(item.lastWordId);
    const previous = groups.at(-1);
    if (previous && first < previous.first) throw new Error('Apariciones de Ciro fuera de orden.');
    if (previous && first <= previous.last) {
      previous.last = Math.max(last, previous.last);
      previous.items.push(item);
    } else groups.push({ first, last, items:[item] });
  }
  const totalFrames = presenterFrameCount(clock);
  // Round absolute cut positions exactly once. Cumulative rounding of the
  // lengths of individual scenes would move Ciro relative to the master WAV.
  function boundary(index) {
    if (index === 0) return 0;
    if (index === words.length) return totalFrames;
    return Math.round((words[index-1].endMs + words[index].startMs) * FPS / 2000);
  }

  const scenes = [];
  let first = 0, from = 0;
  function append(end, to, group) {
    // Visual-only spans can contain zero words. They are never sent to Flow or TTS.
    if (end < first || (group && end === first) || to <= from) {
      throw new Error('No se puede separar el diálogo en fotogramas completos.');
    }
    const needsFlow = Boolean(group);
    const copy = words.slice(first, end).map(w => w.text).join(' ');
    const frames = to - from;
    const escena = scenes.length + 1;
    const scene = {
      escena, needsFlow, copy,
      frame_count_24fps: frames,
      duracion_seg: seconds(frames),
      duracion_ms: milliseconds(to) - milliseconds(from),
      storyMode: 'visual',
    };
    if (needsFlow) {
      const items = group.items.filter(item => indexes.get(item.firstWordId) < end && indexes.get(item.lastWordId) >= first);
      const main = items[0];
      const emotion = normalizeEmotion(main.emotion);
      const mode = main.requestedMode || main.mode;
      // Pin the framing in the partition so retries keep the original prompt and hash.
      const fullAction = mode === 'full' && plan.fullArt === true;
      const framing = mode === 'bust' ? 'cutout-bust' : mode === 'circle' ? (main.path ? 'portrait' : 'avatar-bottom') :
        fullAction ? 'full-action' : 'waist-up';
      scene.storyMode = main.role === 'hook' ? 'presenter-hook' : main.role === 'closing' ? 'presenter-cierre' : framing;
      scene.framingHint = framing;
      if (!main.path && !fullAction && main.role === 'hook' && escena === 1) scene.hookCameraPreset = main.hookCameraPreset || 'default';
      if (emotion !== 'normal') scene.emocion_principal = emotion;
      scene.sourceBeatIds = items.map(item => item.id);
      scene.flow_duracion_seg = Math.min(15, Math.max(4, Math.ceil(frames / FPS) + 1));
      const speechEnd = Math.min(scene.duracion_seg, (words[end-1].endMs - milliseconds(from)) / 1000);
      scene.tiempos_voz_seg = {
        inicio_voz: Math.max(0, (words[first].startMs - milliseconds(from)) / 1000),
        fin_voz: speechEnd,
        pausa_final: Number((scene.duracion_seg - speechEnd).toFixed(6)),
      };
      if (main.direction?.acting || fullAction || main.path) {
        // Only performance notes come from the director. Always lock dialogue to the WAV.
        const note = s => String(s || '').replace(/\s+/g, ' ').trim();
        const acting = note(main.direction?.acting) || (main.path
          ? 'Use a natural, expressive performance timed to the spoken emphasis.'
          : main.role === 'hook'
          ? 'Draw the viewer into the question or idea with an expressive gesture timed to the opening words.'
          : 'Resolve the thought with a gesture on the spoken emphasis and let your gaze settle on the viewer.');
        const alternative = note(main.direction?.alternative);
        if ([acting, alternative].some(s => /@|\[\s*(?:scene|escena)\s+\d+|speaks these exact words/i.test(s)))
          throw new Error('La actuación no puede añadir un personaje ni otro diálogo a Flow.');
        scene.direction = {
          acting, alternative: alternative === acting ? '' : alternative,
          spokenSec: Number((speechEnd - scene.tiempos_voz_seg.inicio_voz).toFixed(3)),
        };
      }
      for (const item of items) {
        // Both endpoints are exclusive cut positions for the preceding
        // interval. The compositor rounds milliseconds up to its next frame.
        if (!item.scenes.length) item.startMs = Math.max(item.startMs, Math.floor(from * 1000 / FPS));
        item.scenes.push(escena);
        if (indexes.get(item.lastWordId) < end) {
          item.endMs = Math.min(item.endMs, Math.floor(to * 1000 / FPS));
          if (item.endMs <= item.startMs) throw new Error('El intervalo visible de Ciro no coincide con sus palabras.');
        }
      }
    }
    scene.sceneContentHash = hash([source.sha256, from, to, copy, scene.framingHint, scene.emocion_principal,
      scene.hookCameraPreset, scene.flow_duracion_seg, needsFlow && profile, ...(scene.direction ? [scene.direction] : [])]);
    scenes.push(scene);
    first = end;
    from = to;
  }

  for (const group of groups) {
    // A very short connector can share its frame with the first word of a
    // take. Keep it in that take's dialogue rather than insert a zero-frame gap.
    const start = pauses.get(group.first)?.end ?? boundary(group.first);
    if (start > from) append(group.first, start, null);
    const end = group.last + 1;
    const to = pauses.get(end)?.start ?? boundary(end);
    // Prefer phrase boundaries over chopping a sentence at the 15 s limit.
    // The spoken text may include a long block imported from a voice-only cut.
    while (to - from > MAX_FRAMES) {
      const target = (to - from) / Math.ceil((to - from) / MAX_FRAMES);
      let best = null;
      for (let i = first + 1; i < end; i++) {
        const frames = boundary(i) - from;
        if (frames <= 0) continue;
        if (frames > MAX_FRAMES) break;
        const penalty = /[.!?,;:…]$/u.test(words[i-1].text) ? 0 : FPS;
        const score = Math.abs(frames - target) + penalty;
        if (!best || score < best.score) best = {i, score};
      }
      if (!best) throw new Error('La intervención de Ciro excede 15 segundos sin un corte entre palabras.');
      append(best.i, boundary(best.i), group);
    }
    append(end, to, group);
  }
  if (first < words.length || from < totalFrames) append(words.length, totalFrames, null);
  const partitionSha256 = hash([source.sha256, profile, scenes]);
  return { scenes, appearances, partitionSha256 };
}

module.exports = { presenterPartition, presenterFrameCount };
