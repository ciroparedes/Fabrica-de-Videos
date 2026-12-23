import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {probe, workspaceRoot} from './runtime.mjs';

const require = createRequire(import.meta.url);
const {
  resolveCutoutSegmentsManifestPath,
  normalizeCutoutSegmentAssetRelPath,
} = require('../../core/asset-taxonomy.cjs');

function sha256FileIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

function fileBytesIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return 0;
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

function inferEpisodeDirFromPaths({absOut, absIn, manifestOut}) {
  if (manifestOut) {
    const absMan = path.resolve(manifestOut);
    if (path.basename(path.dirname(absMan)) === 'data') {
      return path.dirname(path.dirname(absMan));
    }
  }
  let cur = path.dirname(absOut);
  for (let depth = 0; depth < 5 && cur && cur !== path.dirname(cur); depth += 1) {
    const base = path.basename(cur);
    const parent = path.dirname(cur);
    if (path.basename(parent) === 'assets') {
      return path.dirname(parent);
    }
    if ((base === 'assets' || base === 'work') && fs.existsSync(path.join(parent, 'data'))) {
      return parent;
    }
    cur = parent;
  }
  if (absIn && path.basename(path.dirname(absIn)) === 'source') {
    const cand = path.dirname(path.dirname(absIn));
    if (fs.existsSync(path.join(cand, 'data'))) return cand;
  }
  return null;
}

function isInsideAssetsDir(filePath) {
  const parts = path.resolve(filePath).split(path.sep);
  return parts.includes('assets');
}

function resolveSegmentsManifestTarget({absOut, stem, manifestOut, episodeDir}) {
  if (manifestOut) {
    const absManifest = path.resolve(manifestOut);
    if (isInsideAssetsDir(absManifest)) {
      throw new Error(`cutout-video: --manifest-out no puede apuntar dentro de assets/: ${absManifest}`);
    }
    return absManifest;
  }
  if (episodeDir && isInsideAssetsDir(absOut)) {
    return resolveCutoutSegmentsManifestPath(episodeDir);
  }
  if (isInsideAssetsDir(absOut)) {
    const parts = path.resolve(absOut).split(path.sep);
    const idx = parts.lastIndexOf('assets');
    const inferredEpDir = parts.slice(0, idx).join(path.sep) || path.sep;
    return resolveCutoutSegmentsManifestPath(inferredEpDir);
  }
  return path.join(path.dirname(absOut), `${stem}.segments.json`);
}

function resolveSegmentAssetRelPath(segPath, episodeDir) {
  if (episodeDir) {
    const rel = path.relative(episodeDir, segPath).replaceAll(path.sep, '/');
    if (rel.startsWith('assets/')) {
      return normalizeCutoutSegmentAssetRelPath(rel);
    }
  }
  return normalizeCutoutSegmentAssetRelPath(path.basename(segPath));
}

function writeJsonAtomicSync(targetPath, payload) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, {recursive: true});
  const tmpPath = `${targetPath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

/**
 * Default +0.30s safe tail padding added to every cutout-video clip so the
 * symmetric 260ms presenter exit transition never freezes on the final frame.
 */
export const SAFE_CUTOUT_TAIL_PAD_SEC = 0.30;

/**
 * Parses `--ranges "0-3.2,16.1-18.8,58.3-60.4,69.1-72.8"` (also accepting `:` separators
 * or an array of `{startSec, endSec}` / `[start, end]`) into validated ascending time windows.
 */
export function parseCutoutRangesOption(rawRanges) {
  if (rawRanges === undefined || rawRanges === null) {
    return [];
  }
  const items = [];
  if (typeof rawRanges === 'string') {
    const tokens = rawRanges
      .split(',')
      .map(t => t.trim())
      .filter(Boolean);
    if (tokens.length === 0) {
      throw new Error('cutout-video: --ranges no puede estar vacío.');
    }
    for (const token of tokens) {
      const sep = token.includes(':') ? ':' : '-';
      const parts = token.split(sep);
      if (parts.length !== 2) {
        throw new Error(`cutout-video: rango inválido en --ranges ("${token}"); usa "inicio-fin", ej. "0-3.2,16.1-18.8".`);
      }
      const startSec = Number(parts[0].trim());
      const endSec = Number(parts[1].trim());
      if (!Number.isFinite(startSec) || startSec < 0 || !Number.isFinite(endSec) || endSec <= startSec) {
        throw new Error(`cutout-video: rango inválido en --ranges ("${token}"); requiere 0 <= inicio < fin.`);
      }
      items.push({startSec, endSec});
    }
  } else if (Array.isArray(rawRanges)) {
    if (rawRanges.length === 0) {
      throw new Error('cutout-video: --ranges no puede estar vacío.');
    }
    for (const r of rawRanges) {
      const startSec = Number(r?.startSec ?? r?.start ?? r?.[0]);
      const endSec = Number(r?.endSec ?? r?.end ?? r?.[1]);
      if (!Number.isFinite(startSec) || startSec < 0 || !Number.isFinite(endSec) || endSec <= startSec) {
        throw new Error(`cutout-video: rango inválido en ranges (${JSON.stringify(r)}); requiere 0 <= inicio < fin.`);
      }
      items.push({startSec, endSec});
    }
  } else {
    throw new Error('cutout-video: --ranges debe ser una lista CSV "inicio-fin,..." o un arreglo de rangos.');
  }
  return items.sort((a, b) => a.startSec - b.startSec);
}

const BLACK_GAP_REASONS = new Set(['story_visual_scene', 'bookend_visual_body', 'missing_flow_scene']);

function snapBoundarySec24(sec) {
  const n = Number(sec);
  if (!Number.isFinite(n)) return 0;
  const frames = n * 24;
  const rounded = Math.round(frames);
  if (Math.abs(frames - rounded) < 0.03) {
    return Number((rounded / 24).toFixed(4));
  }
  return Number(n.toFixed(4));
}

export function resolveCutoutBlackWindows({inputPath, upstreamContextPath, blackWindows} = {}) {
  if (Array.isArray(blackWindows)) {
    return blackWindows
      .map(w => ({
        startSec: snapBoundarySec24(Number(w?.startSec ?? Number(w?.startMs ?? 0) / 1000)),
        endSec: snapBoundarySec24(Number(w?.endSec ?? Number(w?.endMs ?? 0) / 1000)),
        reason: w?.reason || 'black_gap',
      }))
      .filter(w => Number.isFinite(w.startSec) && Number.isFinite(w.endSec) && w.endSec > w.startSec)
      .sort((a, b) => a.startSec - b.startSec);
  }
  const candidatePath =
    upstreamContextPath ||
    (inputPath ? path.resolve(path.dirname(path.resolve(inputPath)), '..', 'data', 'upstream-context.json') : null);
  if (!candidatePath || !fs.existsSync(candidatePath)) return [];
  try {
    const up = JSON.parse(fs.readFileSync(candidatePath, 'utf8'));
    const raw = Array.isArray(up?.mandatoryVisualCoverageWindows) ? up.mandatoryVisualCoverageWindows : [];
    return raw
      .filter(w => w && BLACK_GAP_REASONS.has(w.reason))
      .map(w => ({
        startSec: snapBoundarySec24(Number(w.startMs ?? 0) / 1000),
        endSec: snapBoundarySec24(Number(w.endMs ?? 0) / 1000),
        reason: w.reason,
      }))
      .filter(w => Number.isFinite(w.startSec) && Number.isFinite(w.endSec) && w.endSec > w.startSec)
      .sort((a, b) => a.startSec - b.startSec);
  } catch {
    return [];
  }
}

export function clampRangeAgainstBlackWindows({
  startSec,
  requestedEndSec,
  effectiveEndSec,
  blackWindows = [],
} = {}) {
  const initialStart = Number(startSec);
  const initialReqEnd = requestedEndSec !== undefined && requestedEndSec !== null ? Number(requestedEndSec) : null;
  const initialEffEnd = effectiveEndSec !== undefined && effectiveEndSec !== null ? Number(effectiveEndSec) : undefined;
  if (!Array.isArray(blackWindows) || blackWindows.length === 0) {
    return {
      startSec: initialStart,
      requestedEndSec: initialReqEnd,
      effectiveEndSec: initialEffEnd,
      clampedToBlackWindows: false,
      ...(initialEffEnd !== undefined ? {subRanges: [{startSec: Number(initialStart.toFixed(4)), endSec: Number(initialEffEnd.toFixed(4))}]} : {}),
    };
  }

  const checkEnd = initialReqEnd ?? initialEffEnd;
  for (const bw of blackWindows) {
    if (checkEnd !== undefined && checkEnd !== null && bw.startSec <= initialStart + 0.001 && bw.endSec >= checkEnd - 0.001) {
      throw new Error(
        `cutout-video: el rango solicitado [${initialStart}s..${checkEnd}s] cae íntegramente dentro de un tramo sin presentador ([${bw.startSec}s..${bw.endSec}s], ${bw.reason}).`,
      );
    }
  }

  if (initialEffEnd === undefined) {
    let clampedStart = initialStart;
    let didClamp = false;
    for (const bw of blackWindows) {
      if (bw.startSec <= clampedStart + 0.001 && bw.endSec > clampedStart) {
        clampedStart = bw.endSec;
        didClamp = true;
      }
    }
    return {
      startSec: Number(clampedStart.toFixed(4)),
      requestedEndSec: initialReqEnd !== null ? Number(initialReqEnd.toFixed(4)) : null,
      effectiveEndSec: undefined,
      clampedToBlackWindows: didClamp,
    };
  }

  let intervals = [{startSec: initialStart, endSec: initialEffEnd}];
  let didClamp = false;
  for (const bw of blackWindows) {
    const nextIntervals = [];
    for (const iv of intervals) {
      if (bw.endSec <= iv.startSec + 0.001 || bw.startSec >= iv.endSec - 0.001) {
        nextIntervals.push(iv);
        continue;
      }
      didClamp = true;
      if (bw.startSec > iv.startSec + 0.001) {
        nextIntervals.push({startSec: iv.startSec, endSec: bw.startSec});
      }
      if (bw.endSec < iv.endSec - 0.001) {
        nextIntervals.push({startSec: bw.endSec, endSec: iv.endSec});
      }
    }
    intervals = nextIntervals.filter(iv => iv.endSec - iv.startSec > 0.001);
  }

  if (intervals.length === 0) {
    throw new Error(
      `cutout-video: tras excluir tramos sin presentador, el rango efectivo [${initialStart}s..${initialEffEnd}s] quedó vacío.`,
    );
  }

  const subRanges = intervals.map(iv => ({
    startSec: Number(iv.startSec.toFixed(4)),
    endSec: Number(iv.endSec.toFixed(4)),
  }));
  const firstStart = subRanges[0].startSec;
  const lastEnd = subRanges.at(-1).endSec;
  const clampedReqEnd =
    initialReqEnd !== null ? Number(Math.min(initialReqEnd, lastEnd).toFixed(4)) : null;

  return {
    startSec: firstStart,
    requestedEndSec: clampedReqEnd,
    effectiveEndSec: lastEnd,
    clampedToBlackWindows: didClamp,
    ...(subRanges.length > 1 ? {splitByBlackWindows: true} : {}),
    subRanges,
  };
}

export function computeSafeCutoutRange({
  startSec = 0,
  endSec,
  durationSec = 0,
  tailPadSec = SAFE_CUTOUT_TAIL_PAD_SEC,
  blackWindows = [],
} = {}) {
  const safeStart = Number(startSec ?? 0);
  if (!Number.isFinite(safeStart) || safeStart < 0) {
    throw new Error(`cutout-video: --start-sec inválido (${startSec}).`);
  }
  const safePad = Number(tailPadSec ?? SAFE_CUTOUT_TAIL_PAD_SEC);
  if (!Number.isFinite(safePad) || safePad < 0) {
    throw new Error(`cutout-video: --tail-pad-sec inválido (${tailPadSec}).`);
  }
  const safeDuration = Number.isFinite(Number(durationSec)) && Number(durationSec) > 0 ? Number(durationSec) : 0;

  if (endSec === undefined || endSec === null || endSec === '') {
    if (safeDuration > 0 && safeStart >= safeDuration) {
      throw new Error(`cutout-video: --start-sec (${safeStart}s) supera la duración del video (${safeDuration}s).`);
    }
    const clamped = clampRangeAgainstBlackWindows({
      startSec: safeStart,
      requestedEndSec: safeDuration > 0 ? safeDuration : null,
      effectiveEndSec: safeDuration > 0 ? safeDuration : undefined,
      blackWindows,
    });
    return {
      startSec: clamped.startSec,
      requestedEndSec: clamped.requestedEndSec,
      effectiveEndSec: clamped.effectiveEndSec,
      ...(clamped.clampedToBlackWindows ? {clampedToBlackWindows: true} : {}),
      ...(clamped.splitByBlackWindows ? {splitByBlackWindows: true} : {}),
      ...(clamped.subRanges ? {subRanges: clamped.subRanges} : {}),
      tailPadSec: safePad,
      sourceDurationSec: safeDuration,
    };
  }

  const rawEnd = Number(endSec);
  if (!Number.isFinite(rawEnd) || rawEnd <= safeStart) {
    throw new Error(`cutout-video: --end-sec (${endSec}) debe ser mayor que --start-sec (${safeStart}).`);
  }
  const padded = rawEnd + safePad;
  const effectiveEnd = safeDuration > 0 ? Math.min(safeDuration, padded) : padded;
  if (effectiveEnd <= safeStart) {
    throw new Error(`cutout-video: el rango efectivo [${safeStart}s..${effectiveEnd}s] está fuera de duración (${safeDuration}s).`);
  }
  const clamped = clampRangeAgainstBlackWindows({
    startSec: safeStart,
    requestedEndSec: rawEnd,
    effectiveEndSec: Number(effectiveEnd.toFixed(4)),
    blackWindows,
  });
  return {
    startSec: clamped.startSec,
    requestedEndSec: clamped.requestedEndSec,
    effectiveEndSec: clamped.effectiveEndSec,
    ...(clamped.clampedToBlackWindows ? {clampedToBlackWindows: true} : {}),
    ...(clamped.splitByBlackWindows ? {splitByBlackWindows: true} : {}),
    ...(clamped.subRanges ? {subRanges: clamped.subRanges} : {}),
    tailPadSec: safePad,
    sourceDurationSec: safeDuration,
  };
}

export async function runCutoutStill({
  inputPath,
  outputPath,
  stillAtSec,
  quality = 'balanced',
  despill,
  edgeChoke,
  featherRadius,
  upstreamContextPath,
  blackWindows,
  projectRoot = workspaceRoot,
  probeFn = probe,
  generateStillFn,
} = {}) {
  if (!inputPath || !outputPath) {
    throw new Error('cutout-video (--still-at-sec) requiere inputPath y outputPath.');
  }
  if (
    stillAtSec === undefined ||
    stillAtSec === null ||
    (typeof stillAtSec === 'string' && stillAtSec.trim() === '')
  ) {
    throw new Error(`cutout-video: --still-at-sec inválido (${stillAtSec}).`);
  }
  const safeStillSec = Number(stillAtSec);
  if (!Number.isFinite(safeStillSec) || safeStillSec < 0) {
    throw new Error(`cutout-video: --still-at-sec inválido (${stillAtSec}).`);
  }
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath);
  if (!fs.existsSync(absIn)) {
    throw new Error(`cutout-video: el video de entrada no existe: ${absIn}`);
  }
  const resolvedBlackWindows = resolveCutoutBlackWindows({inputPath: absIn, upstreamContextPath, blackWindows});
  const hitBlack = resolvedBlackWindows.find(bw => safeStillSec >= bw.startSec - 0.02 && safeStillSec < bw.endSec - 0.02);
  if (hitBlack) {
    throw new Error(
      `cutout-video: --still-at-sec (${safeStillSec}s) cae dentro de un tramo sin presentador ([${hitBlack.startSec}s..${hitBlack.endSec}s], ${hitBlack.reason}).`,
    );
  }

  let durationSec = 0;
  try {
    const info = await probeFn(absIn);
    const vStream = (info?.streams ?? []).find(s => s.codec_type === 'video');
    durationSec = Math.max(
      Number(info?.format?.duration) || 0,
      Number(vStream?.duration) || 0,
    );
  } catch {
    durationSec = 0;
  }

  if (durationSec > 0 && safeStillSec > durationSec + 0.001) {
    throw new Error(
      `cutout-video: --still-at-sec (${safeStillSec}s) supera la duración del video (${durationSec}s).`,
    );
  }

  fs.mkdirSync(path.dirname(absOut), {recursive: true});

  const runner =
    generateStillFn ??
    require('../../../apps/studio/lib/vision-person-matte.cjs').generatePersonMatteStillPng;

  const stillRes = await runner({
    inputPath: absIn,
    outputPath: absOut,
    stillAtSec: safeStillSec,
    quality,
    ...(despill !== undefined ? {despill: Number(despill)} : {}),
    ...(edgeChoke !== undefined ? {edgeChoke: Number(edgeChoke)} : {}),
    ...(featherRadius !== undefined ? {featherRadius: Number(featherRadius)} : {}),
    projectRoot,
  });

  return {
    ...stillRes,
    mode: 'still',
    inputPath: absIn,
    outputPath: absOut,
    stillAtSec: safeStillSec,
    sourceDurationSec: durationSec,
  };
}

export async function runCutoutVideo({
  inputPath,
  outputPath,
  manifestOut,
  episodeId,
  sourceSha256,
  voiceClockSha256,
  upstreamContextSha256,
  startSec = 0,
  endSec,
  ranges,
  stillAtSec,
  tailPadSec = SAFE_CUTOUT_TAIL_PAD_SEC,
  preserveTimeline,
  quality = 'balanced',
  ema,
  despill,
  edgeChoke,
  featherRadius,
  crf,
  upstreamContextPath,
  blackWindows,
  projectRoot = workspaceRoot,
  probeFn = probe,
  generateFn,
  generateStillFn,
} = {}) {
  if (stillAtSec !== undefined && stillAtSec !== null && stillAtSec !== '') {
    return runCutoutStill({
      inputPath,
      outputPath,
      stillAtSec,
      quality,
      despill,
      edgeChoke,
      featherRadius,
      upstreamContextPath,
      blackWindows,
      projectRoot,
      probeFn,
      generateStillFn,
    });
  }
  if (!inputPath || !outputPath) {
    throw new Error('cutout-video requiere inputPath y outputPath.');
  }
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath);
  if (!fs.existsSync(absIn)) {
    throw new Error(`cutout-video: el video de entrada no existe: ${absIn}`);
  }

  let durationSec = 0;
  try {
    const info = await probeFn(absIn);
    const vStream = (info?.streams ?? []).find(s => s.codec_type === 'video');
    durationSec = Math.max(
      Number(info?.format?.duration) || 0,
      Number(vStream?.duration) || 0,
    );
  } catch {
    durationSec = 0;
  }

  const resolvedBlackWindows = resolveCutoutBlackWindows({inputPath: absIn, upstreamContextPath, blackWindows});
  const parsedRanges =
    ranges !== undefined && ranges !== null
      ? parseCutoutRangesOption(ranges)
      : [];

  let effectiveRanges;
  let effectivePreserveTimeline;
  let rangeSummary;
  if (parsedRanges.length > 0) {
    let anyClamped = false;
    effectiveRanges = parsedRanges.flatMap(r => {
      const calc = computeSafeCutoutRange({
        startSec: r.startSec,
        endSec: r.endSec,
        durationSec,
        tailPadSec,
        blackWindows: resolvedBlackWindows,
      });
      if (calc.clampedToBlackWindows) anyClamped = true;
      if (Array.isArray(calc.subRanges) && calc.subRanges.length > 0) {
        return calc.subRanges;
      }
      return [{startSec: calc.startSec, endSec: calc.effectiveEndSec}];
    });
    // Multi-range cutaways default to preserveTimeline=true so a single WebM stays 1:1 synced with raw.mp4 across all windows.
    effectivePreserveTimeline =
      preserveTimeline === undefined
        ? parsedRanges.length > 1 || effectiveRanges.length > 1
        : Boolean(preserveTimeline);
    rangeSummary = {
      requestedStartSec: effectiveRanges[0].startSec,
      requestedEndSec: parsedRanges.at(-1).endSec,
      effectiveEndSec: effectiveRanges.at(-1).endSec,
      requestedRanges: parsedRanges,
      effectiveRanges,
      ...(anyClamped ? {clampedToBlackWindows: true} : {}),
      recommendedCutoutStartSec: effectivePreserveTimeline ? 0 : effectiveRanges[0].startSec,
      tailPadSec,
      preserveTimeline: effectivePreserveTimeline,
      sourceDurationSec: durationSec,
    };
  } else {
    const calc = computeSafeCutoutRange({
      startSec,
      endSec,
      durationSec,
      tailPadSec,
      blackWindows: resolvedBlackWindows,
    });
    if (Array.isArray(calc.subRanges) && calc.subRanges.length > 1) {
      effectiveRanges = calc.subRanges;
    }
    effectivePreserveTimeline =
      preserveTimeline === undefined ? Boolean(effectiveRanges && effectiveRanges.length > 1) : Boolean(preserveTimeline);
    rangeSummary = {
      requestedStartSec: calc.startSec,
      requestedEndSec: calc.requestedEndSec,
      effectiveEndSec: calc.effectiveEndSec ?? null,
      ...(effectiveRanges ? {effectiveRanges, splitByBlackWindows: true} : {}),
      ...(calc.clampedToBlackWindows ? {clampedToBlackWindows: true} : {}),
      recommendedCutoutStartSec: effectivePreserveTimeline ? 0 : calc.startSec,
      tailPadSec: calc.tailPadSec,
      preserveTimeline: effectivePreserveTimeline,
      sourceDurationSec: calc.sourceDurationSec,
    };
  }

  fs.mkdirSync(path.dirname(absOut), {recursive: true});

  const runner =
    generateFn ??
    require('../../../apps/studio/lib/vision-person-matte.cjs').generatePersonMatteWebm;

  const ext = path.extname(absOut) || '.webm';
  const stem = path.basename(absOut, ext);
  const dir = path.dirname(absOut);
  const episodeDir = inferEpisodeDirFromPaths({absOut, absIn, manifestOut});
  const resolvedEpisodeId = episodeId ?? (episodeDir ? path.basename(episodeDir) : null);
  const resolvedSourceSha256 = sourceSha256 ?? sha256FileIfExists(absIn);
  const resolvedVoiceClockSha256 =
    voiceClockSha256 !== undefined
      ? voiceClockSha256
      : episodeDir
        ? sha256FileIfExists(path.join(episodeDir, 'data', 'voice-clock.json'))
        : null;
  const resolvedUpstreamFile =
    upstreamContextPath || (episodeDir ? path.join(episodeDir, 'data', 'upstream-context.json') : null);
  const resolvedUpstreamContextSha256 =
    upstreamContextSha256 !== undefined ? upstreamContextSha256 : sha256FileIfExists(resolvedUpstreamFile);
  const manifestRequestedRanges =
    parsedRanges.length > 0
      ? parsedRanges.map(r => [r.startSec, r.endSec])
      : [
          [
            rangeSummary.requestedStartSec,
            rangeSummary.requestedEndSec ?? rangeSummary.effectiveEndSec ?? durationSec,
          ],
        ];

  const writeCutoutSegmentsManifest = (segmentEntries, preserveFlag) => {
    const manifestPath = resolveSegmentsManifestTarget({absOut, stem, manifestOut, episodeDir});
    const manifestPayload = {
      schemaVersion: 'cutout-segments-2',
      ...(resolvedEpisodeId ? {episodeId: resolvedEpisodeId} : {}),
      sourceSha256: resolvedSourceSha256,
      voiceClockSha256: resolvedVoiceClockSha256 ?? null,
      upstreamContextSha256: resolvedUpstreamContextSha256 ?? null,
      preserveTimeline: Boolean(preserveFlag),
      sourceDurationSec: durationSec,
      requestedRanges: manifestRequestedRanges,
      segments: segmentEntries.map(s => ({
        index: s.index,
        file: resolveSegmentAssetRelPath(s.outputPath || s.file, episodeDir),
        sha256: s.sha256 ?? sha256FileIfExists(s.outputPath) ?? null,
        bytes: s.bytes ?? fileBytesIfExists(s.outputPath),
        startSec: s.startSec,
        endSec: s.endSec,
        cutoutStartSec: s.cutoutStartSec,
      })),
    };
    writeJsonAtomicSync(manifestPath, manifestPayload);
    return manifestPath;
  };

  // Segmented mode (`preserveTimeline === false`): emit tightly trimmed `-segN.webm` clips when
  // multiple ranges exist OR an explicit `--ranges` window starts at > 0s (so Coherence Gate 6 enforces cutoutStartSec).
  const emitNumberedSegments =
    !effectivePreserveTimeline &&
    Array.isArray(effectiveRanges) &&
    (effectiveRanges.length > 1 || (parsedRanges.length === 1 && Number(effectiveRanges[0]?.startSec) > 0));

  if (emitNumberedSegments) {
    const segments = [];
    for (let idx = 0; idx < effectiveRanges.length; idx++) {
      const r = effectiveRanges[idx];
      const segOut = path.join(dir, `${stem}-seg${idx + 1}${ext}`);
      const segRes = await runner({
        inputPath: absIn,
        outputPath: segOut,
        startSec: r.startSec,
        endSec: r.endSec,
        preserveTimeline: false,
        quality,
        ...(ema !== undefined ? {ema: Number(ema)} : {}),
        ...(despill !== undefined ? {despill: Number(despill)} : {}),
        ...(edgeChoke !== undefined ? {edgeChoke: Number(edgeChoke)} : {}),
        ...(featherRadius !== undefined ? {featherRadius: Number(featherRadius)} : {}),
        ...(crf !== undefined ? {crf: Number(crf)} : {}),
        projectRoot,
      });
      if (segRes?.ok === false && segRes?.supported === false) {
        return {
          ...segRes,
          segmented: false,
          inputPath: absIn,
          outputPath: absOut,
          ...rangeSummary,
        };
      }
      segments.push({
        index: idx + 1,
        file: resolveSegmentAssetRelPath(segOut, episodeDir),
        startSec: r.startSec,
        endSec: r.endSec,
        cutoutStartSec: r.startSec,
        outputPath: segOut,
        ...segRes,
        sha256: segRes?.sha256 ?? sha256FileIfExists(segOut) ?? null,
        bytes: segRes?.bytes ?? fileBytesIfExists(segOut),
      });
    }
    const allOk = segments.every(s => s.ok !== false);
    const manifestPath = allOk ? writeCutoutSegmentsManifest(segments, false) : null;
    return {
      ok: allOk,
      segmented: true,
      segments,
      ...(manifestPath ? {segmentsManifestPath: manifestPath} : {}),
      inputPath: absIn,
      outputPath: segments[0]?.outputPath ?? absOut,
      ...rangeSummary,
    };
  }

  const matteRes = await runner({
    inputPath: absIn,
    outputPath: absOut,
    ...(effectiveRanges
      ? {ranges: effectiveRanges}
      : {
          startSec: rangeSummary.requestedStartSec,
          ...(rangeSummary.effectiveEndSec !== null ? {endSec: rangeSummary.effectiveEndSec} : {}),
        }),
    preserveTimeline: effectivePreserveTimeline,
    quality,
    ...(ema !== undefined ? {ema: Number(ema)} : {}),
    ...(despill !== undefined ? {despill: Number(despill)} : {}),
    ...(edgeChoke !== undefined ? {edgeChoke: Number(edgeChoke)} : {}),
    ...(featherRadius !== undefined ? {featherRadius: Number(featherRadius)} : {}),
    ...(crf !== undefined ? {crf: Number(crf)} : {}),
    projectRoot,
  });

  let manifestPath = null;
  if (matteRes?.ok !== false && (!effectivePreserveTimeline || manifestOut)) {
    const singleStartSec = Number(rangeSummary.requestedStartSec ?? 0);
    const singleEndSec = Number(
      rangeSummary.effectiveEndSec ?? rangeSummary.requestedEndSec ?? durationSec,
    );
    const singleCutoutStartSec = effectivePreserveTimeline ? 0 : singleStartSec;
    manifestPath = writeCutoutSegmentsManifest(
      [
        {
          index: 1,
          outputPath: absOut,
          startSec: singleStartSec,
          endSec: singleEndSec,
          cutoutStartSec: singleCutoutStartSec,
          sha256: matteRes?.sha256 ?? sha256FileIfExists(absOut) ?? null,
          bytes: matteRes?.bytes ?? fileBytesIfExists(absOut),
        },
      ],
      effectivePreserveTimeline,
    );
  }

  return {
    ...matteRes,
    ...(manifestPath ? {segmentsManifestPath: manifestPath} : {}),
    inputPath: absIn,
    outputPath: absOut,
    ...rangeSummary,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values} = parseArgs({
    options: {
      in: {type: 'string'},
      out: {type: 'string'},
      'manifest-out': {type: 'string'},
      'start-sec': {type: 'string'},
      'end-sec': {type: 'string'},
      ranges: {type: 'string'},
      'still-at-sec': {type: 'string'},
      'tail-pad-sec': {type: 'string'},
      quality: {type: 'string'},
      'preserve-timeline': {type: 'boolean'},
      'no-preserve-timeline': {type: 'boolean'},
    },
  });
  if (!values.in || !values.out) {
    throw new Error(
      'Usage: node scripts/cutout-video.mjs --in <video.mp4> --out <out.webm|out.png> [--manifest-out <cutout-segments.json>] [--start-sec N --end-sec M | --ranges "A-B,C-D" | --still-at-sec T]',
    );
  }
  const hasStill = values['still-at-sec'] !== undefined;
  const hasRanges = values.ranges !== undefined;
  const hasSingleRange = values['start-sec'] !== undefined || values['end-sec'] !== undefined;
  if (hasStill && (hasRanges || hasSingleRange)) {
    throw new Error('cutout-video: --still-at-sec no puede combinarse con --ranges, --start-sec ni --end-sec.');
  }
  if (hasRanges && hasSingleRange) {
    throw new Error('cutout-video: --ranges no puede combinarse con --start-sec ni --end-sec.');
  }
  const preserveTimelineOpt = values['no-preserve-timeline']
    ? false
    : values['preserve-timeline']
      ? true
      : undefined;
  const res = hasStill
    ? await runCutoutStill({
        inputPath: values.in,
        outputPath: values.out,
        stillAtSec: values['still-at-sec'],
        quality: values.quality ?? 'balanced',
      })
    : await runCutoutVideo({
        inputPath: values.in,
        outputPath: values.out,
        ...(values['manifest-out'] ? {manifestOut: values['manifest-out']} : {}),
        ...(hasRanges
          ? {ranges: values.ranges}
          : {
              startSec: values['start-sec'] !== undefined ? Number(values['start-sec']) : 0,
              endSec: values['end-sec'] !== undefined ? Number(values['end-sec']) : undefined,
            }),
        tailPadSec: values['tail-pad-sec'] !== undefined ? Number(values['tail-pad-sec']) : SAFE_CUTOUT_TAIL_PAD_SEC,
        quality: values.quality ?? 'balanced',
        ...(preserveTimelineOpt !== undefined ? {preserveTimeline: preserveTimelineOpt} : {}),
      });
  console.log(JSON.stringify(res, null, 2));
}
