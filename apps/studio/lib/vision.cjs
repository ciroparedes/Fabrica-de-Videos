'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fabrica = require('../../../packages/core/config.cjs');
function runProcess(command, args, { env, onProgress, timeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', timer = null, timedOut = false;
    if (timeoutMs > 0) timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', b => { stdout = (stdout + b.toString()).slice(-1024 * 1024); });
    child.stderr.on('data', b => { stderr = (stderr + b.toString()).slice(-1024 * 1024); onProgress?.(b.toString().trim()); });
    child.on('error', err => { if (timer) clearTimeout(timer); reject(err); });
    child.on('close', code => {
      if (timer) clearTimeout(timer);
      if (timedOut) reject(new Error(`Process timed out after ${timeoutMs}ms`));
      else resolve({ code, stdout, stderr });
    });
  });
}

function normalizeSkipWindows(rawSkipWindows, durationMs) {
  if (!Array.isArray(rawSkipWindows) || !(durationMs > 0)) return [];
  const maxEndMs = Math.max(1, Math.floor(Number(durationMs)));
  const raw = rawSkipWindows
    .map(w => ({
      startMs: Math.max(0, Math.round(Number(w?.startMs ?? 0))),
      endMs: Math.min(maxEndMs, Math.round(Number(w?.endMs ?? 0))),
    }))
    .filter(w => Number.isFinite(w.startMs) && Number.isFinite(w.endMs) && w.endMs > w.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  const merged = [];
  for (const win of raw) {
    const prev = merged.at(-1);
    if (prev && win.startMs <= prev.endMs) {
      prev.endMs = Math.max(prev.endMs, win.endMs);
    } else {
      merged.push({ ...win });
    }
  }
  return merged;
}

function subtractSkipWindows(spanStart, spanEnd, skipWindows) {
  let intervals = [[spanStart, spanEnd]];
  for (const win of skipWindows) {
    const next = [];
    for (const [a, b] of intervals) {
      if (b <= win.startMs || a >= win.endMs) {
        next.push([a, b]);
        continue;
      }
      if (a < win.startMs) next.push([a, win.startMs]);
      if (b > win.endMs) next.push([win.endMs, b]);
    }
    intervals = next;
  }
  return intervals.filter(([a, b]) => b > a);
}

function buildVisionSampleTargets(durationMs, segments = [], options = {}) {
  if (!(durationMs > 0) || !Number.isFinite(durationMs)) return [];
  const rawSkip = Array.isArray(options) ? options : options?.skipWindows;
  const maxEndMs = Math.max(1, Math.floor(Number(durationMs)));
  const exactSkipWindows = normalizeSkipWindows(rawSkip, durationMs);
  const skipWindows = exactSkipWindows.map((w) => ({
    startMs: w.startMs > 0 ? Math.max(0, w.startMs - 100) : 0,
    endMs: w.endMs < maxEndMs ? Math.min(maxEndMs, w.endMs + 100) : maxEndMs,
  }));
  const isSkipped = t => skipWindows.some(w => t >= w.startMs && t < w.endMs);

  const raw = new Set([0, Math.max(0, Math.floor(durationMs - 100))]);
  const bookendSpanMs = Math.min(4500, durationMs);
  const stepMs = 900;
  // Dense ~0.9s sampling across the opening 4.5s Hook and closing 4.5s Bookend for accurate headBox envelopes
  for (let t = 0; t <= bookendSpanMs; t += stepMs) {
    raw.add(Math.round(t));
  }
  const tailStart = Math.max(0, durationMs - bookendSpanMs);
  for (let t = tailStart; t < durationMs - 80; t += stepMs) {
    raw.add(Math.round(t));
  }

  const validSegs = Array.isArray(segments)
    ? segments.filter(
        s =>
          s &&
          s.startMs != null &&
          s.endMs != null &&
          Number.isFinite(Number(s.startMs)) &&
          Number.isFinite(Number(s.endMs)) &&
          Number(s.endMs) > Number(s.startMs),
      )
    : [];
  const normalizedSegs = validSegs.length > 0 ? validSegs : [{ startMs: 0, endMs: durationMs }];

  const addBodyIntervalSamples = (uStart, uEnd) => {
    const span = uEnd - uStart;
    if (!(span > 0)) return;
    if (span > 16000) {
      // Unsegmented long body span: sample ~2 points per 13-15s window (~6.5s step) for continuous avatar-bottom tracking
      const bodyStepMs = 6500;
      for (let t = uStart + Math.round(bodyStepMs * 0.5); t < uEnd - 200; t += bodyStepMs) {
        raw.add(Math.round(t));
      }
    } else if (span >= 2200) {
      raw.add(Math.round(uStart + span / 3));
      raw.add(Math.round(uStart + (span * 2) / 3));
    } else {
      raw.add(Math.round((uStart + uEnd) * 0.5));
    }
  };

  for (const s of normalizedSegs) {
    const sStart = Math.max(0, Number(s.startMs));
    const sEnd = Math.min(durationMs, Number(s.endMs));
    if (!(sEnd > sStart)) continue;

    // Sample 1-2 points across every unskipped body portion of each segment so Vision tracks Ciro's face/head for avatar-bottom (zIndex: 999)
    const unskippedParts = subtractSkipWindows(sStart, sEnd, skipWindows);
    for (const [uStart, uEnd] of unskippedParts) {
      const bodyStart = Math.max(uStart, bookendSpanMs);
      const bodyEnd = Math.min(uEnd, tailStart);
      if (bodyEnd > bodyStart) {
        addBodyIntervalSamples(bodyStart, bodyEnd);
      } else {
        const hasExisting = [...raw].some(t => t >= uStart && t < uEnd && !isSkipped(t));
        if (!hasExisting) {
          raw.add(Math.round((uStart + uEnd) * 0.5));
        }
      }
    }
  }

  const sorted = [...raw].filter(t => t >= 0 && t < durationMs && !isSkipped(t)).sort((a, b) => a - b);
  const deduped = [];
  const lastCandidate = sorted.at(-1);
  for (const t of sorted) {
    const prev = deduped.at(-1);
    if (prev === undefined || t - prev >= 350) {
      deduped.push(t);
    } else if (t === lastCandidate) {
      if (deduped.length === 1 || t - deduped.at(-2) >= 350) {
        deduped[deduped.length - 1] = t;
      }
    }
  }
  return deduped;
}

function carveSkipWindowsFromVisual(visual, rawSkipWindows, durationMs) {
  if (!visual || typeof visual !== 'object' || visual.hasPresenter === null) return visual;
  const skipWindows = normalizeSkipWindows(rawSkipWindows, durationMs);
  if (!skipWindows.length) return visual;
  const maxEndMs = Math.max(1, Math.floor(Number(durationMs)));
  let pieces = Array.isArray(visual.shots) && visual.shots.length
    ? visual.shots.map(s => ({
        ...s,
        startMs: Math.max(0, Math.min(maxEndMs, Math.floor(Number(s.startMs || 0)))),
        endMs: Math.max(0, Math.min(maxEndMs, Math.floor(Number(s.endMs || 0)))),
      }))
    : [{ id: 'shot_1', startMs: 0, endMs: maxEndMs, regions: {}, protectedRegionIds: [], freeZones: [{ x: 0.04, y: 0.06, w: 0.92, h: 0.88 }] }];
  for (const win of skipWindows) {
    const next = [];
    let inserted = false;
    const emptyShot = {
      id: 'skip',
      startMs: win.startMs,
      endMs: win.endMs,
      regions: {},
      protectedRegionIds: [],
      freeZones: [{ x: 0.04, y: 0.06, w: 0.92, h: 0.88 }],
    };
    for (const shot of pieces) {
      if (shot.endMs <= win.startMs) {
        next.push(shot);
        continue;
      }
      if (shot.startMs >= win.endMs) {
        if (!inserted) {
          next.push(emptyShot);
          inserted = true;
        }
        next.push(shot);
        continue;
      }
      if (shot.startMs < win.startMs) {
        next.push({ ...shot, endMs: win.startMs });
      }
      if (!inserted) {
        next.push(emptyShot);
        inserted = true;
      }
      if (shot.endMs > win.endMs) {
        next.push({ ...shot, startMs: win.endMs });
      }
    }
    if (!inserted) next.push(emptyShot);
    pieces = next;
  }
  const normalizedShots = pieces
    .filter(s => s.endMs > s.startMs)
    .sort((a, b) => a.startMs - b.startMs)
    .map((s, idx) => ({ ...s, id: `shot_${idx + 1}` }));
  const candidate = {
    hasPresenter: normalizedShots.some(s => Object.keys(s.regions || {}).length > 0),
    hasBurnedInCaptions: Boolean(visual.hasBurnedInCaptions),
    shots: normalizedShots,
  };
  return validateVisionVisual(candidate, durationMs) || visual;
}

function isValidNormalizedRect(b) {
  return Boolean(b && typeof b === 'object' && !Array.isArray(b)
    && [b.x, b.y, b.w, b.h].every(Number.isFinite)
    && b.x >= 0 && b.x < 1 && b.y >= 0 && b.y < 1
    && b.w > 0 && b.h > 0
    && b.x + b.w <= 1 && b.y + b.h <= 1);
}

function validateVisionVisual(visual, durationMs) {
  if (!visual || typeof visual !== 'object' || Array.isArray(visual)) return null;
  if (typeof visual.hasPresenter !== 'boolean' || typeof visual.hasBurnedInCaptions !== 'boolean') return null;
  if (!Array.isArray(visual.shots)) return null;
  let lastEnd = 0;
  for (const shot of visual.shots) {
    if (!shot || typeof shot.id !== 'string' || !shot.id.trim()) return null;
    if (!Number.isFinite(shot.startMs) || !Number.isFinite(shot.endMs)) return null;
    if (shot.startMs < lastEnd || shot.endMs <= shot.startMs || shot.endMs > durationMs) return null;
    lastEnd = shot.endMs;
    if (shot.regions !== undefined) {
      if (!shot.regions || typeof shot.regions !== 'object' || Array.isArray(shot.regions)) return null;
      for (const box of Object.values(shot.regions)) if (!isValidNormalizedRect(box)) return null;
    }
    if (shot.protectedRegionIds !== undefined) {
      const regionNames = new Set(Object.keys(shot.regions || {}));
      if (!Array.isArray(shot.protectedRegionIds) || new Set(shot.protectedRegionIds).size !== shot.protectedRegionIds.length
        || shot.protectedRegionIds.some(id => typeof id !== 'string' || !regionNames.has(id))) return null;
    }
    if (shot.freeZones !== undefined) {
      if (!Array.isArray(shot.freeZones) || shot.freeZones.some(z => !isValidNormalizedRect(z))) return null;
    }
  }
  return { hasPresenter: visual.hasPresenter, hasBurnedInCaptions: visual.hasBurnedInCaptions, shots: visual.shots };
}

async function ensureVisionBinary() {
  if (process.platform !== 'darwin' || process.env.VOZ_CIRO_DISABLE_VISION === '1') return null;
  const swiftScript = path.join(__dirname, '../scripts/vision-shots.swift');
  if (!fs.existsSync(swiftScript)) return null;
  try {
    const swiftBytes = await fsp.readFile(swiftScript);
    const sha12 = crypto.createHash('sha256').update(swiftBytes).digest('hex').slice(0, 12);
    const visionCacheDir = path.join(fabrica.root, '.runtime/vision');
    const binaryPath = path.join(visionCacheDir, `vision-shots-${sha12}`);
    if (!fs.existsSync(binaryPath)) {
      await fsp.mkdir(visionCacheDir, { recursive: true });
      const tmpBinary = `${binaryPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
      try {
        const compiled = await runProcess('xcrun', ['swiftc', '-O', swiftScript, '-o', tmpBinary], { timeoutMs: 60000 });
        if (compiled.code !== 0 || !fs.existsSync(tmpBinary)) return null;
        await fsp.chmod(tmpBinary, 0o755);
        await fsp.rename(tmpBinary, binaryPath);
      } finally {
        await fsp.rm(tmpBinary, { force: true });
      }
    }
    return binaryPath;
  } catch {
    return null;
  }
}

async function detectVisualObservations({ frames, durationMs, segments = [], workDir }) {
  const empty = { hasPresenter: null, hasBurnedInCaptions: null, shots: [] };
  if (!Array.isArray(frames) || !frames.length) return empty;
  const binaryPath = await ensureVisionBinary();
  if (!binaryPath) return empty;
  try {
    const targetDir = workDir || path.dirname(binaryPath);
    await fsp.mkdir(targetDir, { recursive: true });
    const reqFile = path.join(targetDir, workDir ? 'vision-request.json' : `vision-request-${process.pid}-${crypto.randomUUID()}.json`);
    try {
      await fsp.writeFile(reqFile, JSON.stringify({ durationMs, frames, segments }, null, 2) + '\n');
      const execRes = await runProcess(binaryPath, ['--request', reqFile], { timeoutMs: 30000 });
      if (execRes.code !== 0) return empty;
      const parsed = JSON.parse(execRes.stdout);
      if (!parsed?.ok) return empty;
      return validateVisionVisual(parsed.visual, durationMs) || empty;
    } finally {
      if (!workDir) await fsp.rm(reqFile, { force: true });
    }
  } catch {
    return empty;
  }
}

module.exports={buildVisionSampleTargets,carveSkipWindowsFromVisual,detectVisualObservations,ensureVisionBinary};
