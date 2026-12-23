'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { AsyncLocalStorage } = require('node:async_hooks');
const ffmpegPath = require('ffmpeg-static');
const ffprobeStaticPath = require('ffprobe-static').path;
const defaultCore = require('../../../packages/core/projects.cjs');
const defaultFabrica = require('../../../packages/core/config.cjs');
const {presenterFrameCount} = require('../../../packages/core/presenter-partition.cjs');
const fileLock = require('../../../packages/core/file-lock.cjs');
const sceneTiming = require('./scene-timing');
const flowPhoneticRetime = require('./flow-phonetic-retime.cjs');
const defaultPhoneticWorker = require('./phonetic-align-worker.cjs');
const EPISODE_ID_REGEX = /^[a-z0-9][a-z0-9-]{0,79}$/;

function isValidEpisodeId(value) {
  return typeof value === 'string' && EPISODE_ID_REGEX.test(value);
}

const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

const SR = 24000;
const CFR_FPS = 24;
const STREAM_COPY_SPEC_VERSION = 1;
const DEFAULT_VIDEO_WIDTH = 720;
const DEFAULT_VIDEO_HEIGHT = 1280;

function makeError(message, statusCode = 409, extra = {}) {
  return Object.assign(new Error(message), { statusCode, ...extra });
}

function atomicWriteJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${crypto.randomUUID()}.pending`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, filePath);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
}

function getSessionStampFromWav(wavFileName) {
  const safe = path.basename(String(wavFileName || ''));
  return safe
    .replace(/^tts_voz_ciro_1x_fiel_/, '')
    .replace(/^tts_voz_ciro_/, '')
    .replace(/\.wav$/i, '');
}

function getBlueprintFileNameFromWav(wavFileName) {
  const stamp = getSessionStampFromWav(wavFileName);
  return stamp ? `blueprint_voz_ciro_flow_${stamp}.json` : '';
}

function extractPcmFloat(wavBuf, expectedSr = SR) {
  return defaultPhoneticWorker.extractPcmFloatFromWav(wavBuf, expectedSr).samples;
}

function encodeWavBuf(samples, sr = SR) {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) {
    const c = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(c < 0 ? c * 32768 : c * 32767), 44 + i * 2);
  }
  return buf;
}

function computeSpeechActivityBounds(samples, sampleRate = SR) {
  const bounds = sceneTiming.measureActivity(samples, sampleRate);
  if (!bounds.valid) return { startSec: 0, endSec: 0, thresh: 0.0025 };
  return {
    startSec: Number((bounds.activityStartSample / sampleRate).toFixed(2)),
    endSec: Number((bounds.activityEndSample / sampleRate).toFixed(2)),
    thresh: bounds.threshold,
  };
}

function extractAcousticFeatureMatrix(samples, startSample, endSample, hopSamples = 480, sampleRate = SR) {
  const sliceLen = Math.max(hopSamples, endSample - startSample);
  const numFrames = Math.max(1, Math.floor(sliceLen / hopSamples));
  const winSamples = hopSamples * 2;
  // First-order IIR low-pass (~400 Hz cutoff scaled cleanly to sampleRate)
  const alpha = Math.exp((-2 * Math.PI * 400) / Math.max(8000, sampleRate));
  const oneMinusAlpha = 1 - alpha;

  const rawFeats = [];
  let maxRms = 0.001;

  for (let f = 0; f < numFrames; f++) {
    const s0 = startSample + f * hopSamples;
    const s1 = Math.min(samples.length, s0 + winSamples);
    const n = Math.max(1, s1 - s0);

    let sumSq = 0;
    let lowSq = 0;
    let midSq = 0;
    let highSq = 0;
    let zc = 0;
    let prev = samples[s0] || 0;
    let lp = prev;

    for (let i = s0; i < s1; i++) {
      const x = samples[i];
      sumSq += x * x;
      lp = alpha * lp + oneMinusAlpha * x;
      const hp = x - lp;
      const diff = x - prev;
      lowSq += lp * lp;
      midSq += hp * hp;
      highSq += diff * diff;
      if ((x >= 0 && prev < 0) || (x < 0 && prev >= 0)) zc++;
      prev = x;
    }

    const rmsVal = Math.sqrt(sumSq / n);
    if (rmsVal > maxRms) maxRms = rmsVal;

    rawFeats.push({
      rms: rmsVal,
      logRms: Math.log(rmsVal + 1e-5),
      low: Math.log(Math.sqrt(lowSq / n) + 1e-5),
      mid: Math.log(Math.sqrt(midSq / n) + 1e-5),
      high: Math.log(Math.sqrt(highSq / n) + 1e-5),
      zcr: zc / n,
    });
  }

  const keys = ['logRms', 'low', 'mid', 'high', 'zcr'];
  const stats = {};
  for (const k of keys) {
    const mean = rawFeats.reduce((a, r) => a + r[k], 0) / numFrames;
    const variance = rawFeats.reduce((a, r) => a + (r[k] - mean) ** 2, 0) / numFrames;
    stats[k] = { mean, std: Math.sqrt(variance) || 1 };
  }

  const silThresh = Math.max(0.012, maxRms * 0.08);
  return rawFeats.map((r) => ({
    logRms: (r.logRms - stats.logRms.mean) / stats.logRms.std,
    low: (r.low - stats.low.mean) / stats.low.std,
    mid: (r.mid - stats.mid.mean) / stats.mid.std,
    high: (r.high - stats.high.mean) / stats.high.std,
    zcr: (r.zcr - stats.zcr.mean) / stats.zcr.std,
    isSilence: r.rms < silThresh ? 1 : 0,
  }));
}

function computeSpeechDtwMapping(
  flowSamples,
  flowStartSec,
  flowEndSec,
  ciroSamples,
  ciroStartSec,
  ciroEndSec,
  options = {},
) {
  const flowSampleRate = Number(options.flowSampleRate || SR);
  const ciroSampleRate = Number(options.ciroSampleRate || SR);
  const hopSec = 0.02; // Same 20ms hop per channel regardless of 16kHz vs 24kHz
  const hopSamplesFlow = Math.max(1, Math.round(hopSec * flowSampleRate));
  const hopSamplesCiro = Math.max(1, Math.round(hopSec * ciroSampleRate));

  const fStartS = Math.max(0, Math.round(flowStartSec * flowSampleRate));
  const fEndS = Math.min(flowSamples.length, Math.max(fStartS + hopSamplesFlow, Math.round(flowEndSec * flowSampleRate)));
  const cStartS = Math.max(0, Math.round(ciroStartSec * ciroSampleRate));
  const cEndS = Math.min(ciroSamples.length, Math.max(cStartS + hopSamplesCiro, Math.round(ciroEndSec * ciroSampleRate)));

  const flowFeats = extractAcousticFeatureMatrix(flowSamples, fStartS, fEndS, hopSamplesFlow, flowSampleRate);
  const ciroFeats = extractAcousticFeatureMatrix(ciroSamples, cStartS, cEndS, hopSamplesCiro, ciroSampleRate);

  const N = flowFeats.length;
  const M = ciroFeats.length;

  const INF = 1e12;
  const cost = new Float64Array(N * M).fill(INF);
  const back = new Int8Array(N * M).fill(0);

  const bandWidth = Math.max(25, Math.round(Math.max(N, M) * 0.34));

  function dist(fi, cj) {
    const a = flowFeats[fi];
    const b = ciroFeats[cj];
    const dEnergy = (a.logRms - b.logRms) ** 2;
    const dLow = (a.low - b.low) ** 2;
    const dMid = (a.mid - b.mid) ** 2;
    const dHigh = (a.high - b.high) ** 2;
    const dZcr = (a.zcr - b.zcr) ** 2;
    const dSil = a.isSilence !== b.isSilence ? 3.8 : 0;
    return 1.4 * dEnergy + 1.1 * dLow + 0.9 * dMid + 0.6 * dHigh + 0.5 * dZcr + dSil;
  }

  cost[0] = dist(0, 0);
  for (let j = 0; j < M; j++) {
    const expectedI = Math.round((j / Math.max(1, M - 1)) * (N - 1));
    const iMin = Math.max(0, expectedI - bandWidth);
    const iMax = Math.min(N - 1, expectedI + bandWidth);
    for (let i = iMin; i <= iMax; i++) {
      if (i === 0 && j === 0) continue;
      const d = dist(i, j);
      let bestPrev = INF;
      let bestStep = 1;

      if (i > 0 && j > 0) {
        const cDiag = cost[(i - 1) * M + (j - 1)] + d * 1.0;
        if (cDiag < bestPrev) {
          bestPrev = cDiag;
          bestStep = 1;
        }
      }
      if (i > 0) {
        const cUp = cost[(i - 1) * M + j] + d * 1.12;
        if (cUp < bestPrev) {
          bestPrev = cUp;
          bestStep = 2;
        }
      }
      if (j > 0) {
        const cLeft = cost[i * M + (j - 1)] + d * 1.12;
        if (cLeft < bestPrev) {
          bestPrev = cLeft;
          bestStep = 3;
        }
      }

      cost[i * M + j] = bestPrev;
      back[i * M + j] = bestStep;
    }
  }

  const flowIdxForCiro = new Float64Array(M);
  const countForCiro = new Uint16Array(M);
  let ci = N - 1;
  let cj = M - 1;
  while (ci >= 0 && cj >= 0) {
    flowIdxForCiro[cj] += ci;
    countForCiro[cj] += 1;
    if (ci === 0 && cj === 0) break;
    const step = back[ci * M + cj];
    if (step === 1) {
      ci--;
      cj--;
    } else if (step === 2) {
      ci--;
    } else if (step === 3) {
      cj--;
    } else {
      if (ci > 0) ci--;
      if (cj > 0) cj--;
    }
  }

  const rawMap = new Float64Array(M);
  for (let j = 0; j < M; j++) {
    rawMap[j] = countForCiro[j] > 0 ? flowIdxForCiro[j] / countForCiro[j] : (j / Math.max(1, M - 1)) * (N - 1);
  }

  const smoothedMap = new Float64Array(M);
  for (let j = 0; j < M; j++) {
    let wSum = 0;
    let valSum = 0;
    for (let k = -4; k <= 4; k++) {
      const idx = Math.max(0, Math.min(M - 1, j + k));
      const w = Math.exp(-(k * k) / 8);
      wSum += w;
      valSum += rawMap[idx] * w;
    }
    smoothedMap[j] = valSum / wSum;
  }
  smoothedMap[0] = 0;
  smoothedMap[M - 1] = N - 1;
  for (let j = 1; j < M; j++) {
    if (smoothedMap[j] < smoothedMap[j - 1] + 0.05) {
      smoothedMap[j] = smoothedMap[j - 1] + 0.05;
    }
  }
  const scale = (N - 1) / Math.max(1e-6, smoothedMap[M - 1]);
  for (let j = 0; j < M; j++) {
    smoothedMap[j] *= scale;
  }

  const flowSpanSec = Math.max(0.05, flowEndSec - flowStartSec);
  const ciroSpanSec = Math.max(0.05, ciroEndSec - ciroStartSec);

  return function mapCiroSecToFlowSec(tCiro) {
    if (tCiro <= 0) return 0;
    if (tCiro <= ciroStartSec) {
      return (tCiro / Math.max(0.02, ciroStartSec)) * flowStartSec;
    }
    if (tCiro >= ciroEndSec) {
      const flowTotalSec = flowSamples.length / flowSampleRate;
      const ciroTotalSec = ciroSamples.length / ciroSampleRate;
      const remCiro = Math.max(0.02, ciroTotalSec - ciroEndSec);
      const remFlow = Math.max(0.02, flowTotalSec - flowEndSec);
      return Math.min(flowTotalSec, flowEndSec + ((tCiro - ciroEndSec) / remCiro) * remFlow);
    }
    const relCiro = (tCiro - ciroStartSec) / ciroSpanSec;
    const exactJ = relCiro * (M - 1);
    const j0 = Math.max(0, Math.min(M - 1, Math.floor(exactJ)));
    const j1 = Math.max(0, Math.min(M - 1, j0 + 1));
    const frac = exactJ - j0;
    const interpI = smoothedMap[j0] * (1 - frac) + smoothedMap[j1] * frac;
    const relFlow = interpI / Math.max(1, N - 1);
    return Number((flowStartSec + relFlow * flowSpanSec).toFixed(3));
  };
}

function alignWordsHeuristically(samples, startSample, endSample, rawTokens, offsetSecInBlock, sampleRate = SR) {
  if (!rawTokens || rawTokens.length === 0) return [];
  const totalSliceSamples = Math.max(1, endSample - startSample);
  const frameSamples = Math.max(1, Math.round(0.01 * sampleRate));
  const numFrames = Math.max(1, Math.floor(totalSliceSamples / frameSamples));
  const env = new Float32Array(numFrames);
  for (let i = 0; i < numFrames; i++) {
    let sumSq = 0;
    const base = startSample + i * frameSamples;
    for (let j = 0; j < frameSamples && base + j < endSample; j++) {
      const s = samples[base + j];
      sumSq += s * s;
    }
    env[i] = Math.sqrt(sumSq / frameSamples);
  }
  const isVoiced = new Uint8Array(numFrames).fill(1);
  let silStart = null;
  for (let f = 0; f < numFrames; f++) {
    if (env[f] < 0.011) {
      if (silStart === null) silStart = f;
    } else if (silStart !== null) {
      if (silStart === 0 || f - silStart >= 7) {
        for (let k = silStart; k < f; k++) isVoiced[k] = 0;
      }
      silStart = null;
    }
  }
  if (silStart !== null) {
    for (let k = silStart; k < numFrames; k++) isVoiced[k] = 0;
  }
  const cumVoiced = new Float32Array(numFrames + 1);
  for (let f = 0; f < numFrames; f++) cumVoiced[f + 1] = cumVoiced[f] + (isVoiced[f] ? 1 : 0);
  const totalVoicedFrames = cumVoiced[numFrames] || numFrames;

  const weights = rawTokens.map((tok) => {
    const clean = String(tok || '').replace(/[^\p{L}\p{N}]/gu, '');
    const vowelGroups = (clean.toLowerCase().match(/[aeiouáéíóúü]+/g) || []).length;
    const syl = Math.max(1, vowelGroups);
    const punctPause = /[.?!]$/.test(tok) ? 1.15 : /[,;:]$/.test(tok) ? 0.65 : 0;
    return syl * 0.9 + clean.length * 0.12 + punctPause;
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;

  let cumWeight = 0;
  let prevFrame = 0;
  while (prevFrame < numFrames - 1 && !isVoiced[prevFrame]) prevFrame++;

  return rawTokens.map((tok, idx) => {
    let wStartFrame = prevFrame;
    while (wStartFrame < numFrames - 1 && !isVoiced[wStartFrame]) wStartFrame++;
    cumWeight += weights[idx];
    const targetVoiced = (cumWeight / totalWeight) * totalVoicedFrames;
    let wEndFrame = wStartFrame + 1;
    if (idx === rawTokens.length - 1) {
      wEndFrame = numFrames;
    } else {
      while (wEndFrame < numFrames && cumVoiced[wEndFrame] < targetVoiced) wEndFrame++;
    }
    wEndFrame = Math.min(numFrames, Math.max(wStartFrame + 1, wEndFrame));
    prevFrame = wEndFrame;
    const inicio = Number((offsetSecInBlock + (wStartFrame * frameSamples) / sampleRate).toFixed(2));
    const fin = Number(Math.max(inicio + 0.04, offsetSecInBlock + (wEndFrame * frameSamples) / sampleRate).toFixed(2));
    return { palabra: tok, inicio, fin };
  });
}

function buildAcousticDtwRetimingPlanFallback({
  targetWords = null,
  flowSamples,
  flowDurationSec,
  flowFps = 24,
  ciroSamples,
  ciroDurationSec,
  copyText,
  escenaNum = 1,
  flowTranscript = '',
  sampleRate = SR,
  flowSampleRate = null,
  ciroSampleRate = null,
  flowAudioMuted = false,
  wordAligner = null,
}) {
  const effFlowSr = Number(flowSampleRate || sampleRate || SR);
  const effCiroSr = Number(ciroSampleRate || sampleRate || SR);

  const flowBounds = computeSpeechActivityBounds(flowSamples, effFlowSr);
  const ciroBounds = computeSpeechActivityBounds(ciroSamples, effCiroSr);
  const flowPeakAbs = flowPhoneticRetime.measurePeakAbs(flowSamples);
  const isMuted = Boolean(flowAudioMuted || (flowSamples?.length > 0 && flowPeakAbs < 0.004));

  const flowStartSec = Math.max(0.02, flowBounds.startSec);
  const flowEndSec = Math.min(flowDurationSec - 0.02, Math.max(flowStartSec + 0.5, flowBounds.endSec));
  const ciroStartSec = targetWords?.[0]?.start ?? Math.max(0.02, ciroBounds.startSec);
  const ciroEndSec = targetWords?.at(-1)?.end ?? Math.min(ciroDurationSec - 0.02, Math.max(ciroStartSec + 0.5, ciroBounds.endSec));

  const mapCiroToFlow = computeSpeechDtwMapping(
    flowSamples,
    flowStartSec,
    flowEndSec,
    ciroSamples,
    ciroStartSec,
    ciroEndSec,
    { flowSampleRate: effFlowSr, ciroSampleRate: effCiroSr },
  );

  const rawTokens = String(copyText || '').trim().split(/\s+/).filter(Boolean);
  const startSampleCiro = Math.round(ciroStartSec * effCiroSr);
  const endSampleCiro = Math.round(ciroEndSec * effCiroSr);
  const ciroWords = targetWords
    ? targetWords.map(w => ({ palabra: w.word, inicio: w.start, fin: w.end }))
    : typeof wordAligner === 'function' && effCiroSr === SR
      ? wordAligner(ciroSamples, startSampleCiro, Math.max(startSampleCiro + 240, endSampleCiro - startSampleCiro), rawTokens, ciroStartSec, [])
          .map(({ _startSample, _endSample, ...w }) => w)
      : alignWordsHeuristically(ciroSamples, startSampleCiro, Math.max(startSampleCiro + 240, endSampleCiro), rawTokens, ciroStartSec, effCiroSr);

  const palabrasSincronizadas = ciroWords.map((w) => {
    const fStart = Number(mapCiroToFlow(w.inicio).toFixed(2));
    const fEnd = Number(Math.max(fStart + 0.04, mapCiroToFlow(w.fin)).toFixed(2));
    const driftMs = Math.round((w.inicio - fStart) * 1000);
    return {
      palabra: w.palabra,
      flow_seg: [fStart, fEnd],
      ciro_seg: [w.inicio, w.fin],
      desfase_corregido_ms: driftMs,
    };
  });

  const flowClipStart = flowStartSec > ciroStartSec + 0.04
    ? Number(Math.max(0, flowStartSec - ciroStartSec).toFixed(3))
    : 0;
  const anchors = [{ ciro: 0, flow: flowClipStart, tipoAfter: 'pausa_inicial', texto: '' }];
  if (ciroStartSec >= 0.02 || flowStartSec - flowClipStart >= 0.02) {
    anchors.push({
      ciro: Number(ciroStartSec.toFixed(3)),
      flow: Number(flowStartSec.toFixed(3)),
      tipoAfter: 'voz',
      texto: '',
    });
  } else {
    anchors[0].tipoAfter = 'voz';
  }

  let groupWords = [];
  for (let i = 0; i < ciroWords.length; i++) {
    const w = ciroWords[i];
    groupWords.push(w.palabra);
    const isLast = i === ciroWords.length - 1;
    const hasPunct = /[.?!,;:]$/.test(w.palabra);
    const nextW = !isLast ? ciroWords[i + 1] : null;
    const gapToNext = nextW ? nextW.inicio - w.fin : 0;

    if (!isLast && (gapToNext >= 0.12 || (hasPunct && groupWords.length >= 3) || groupWords.length >= 5)) {
      const cEnd = Number(w.fin.toFixed(3));
      const fEnd = Number(mapCiroToFlow(cEnd).toFixed(3));
      const lastAnchor = anchors[anchors.length - 1];
      if (cEnd - lastAnchor.ciro >= 0.35 && fEnd - lastAnchor.flow >= 0.18) {
        lastAnchor.texto = groupWords.join(' ');
        groupWords = [];

        if (gapToNext >= 0.12) {
          anchors.push({ ciro: cEnd, flow: fEnd, tipoAfter: 'pausa', texto: '' });
          const cNextStart = Number(nextW.inicio.toFixed(3));
          const fNextStart = Number(Math.max(fEnd + 0.04, mapCiroToFlow(cNextStart)).toFixed(3));
          anchors.push({ ciro: cNextStart, flow: fNextStart, tipoAfter: 'voz', texto: '' });
        } else {
          anchors.push({ ciro: cEnd, flow: fEnd, tipoAfter: 'voz', texto: '' });
        }
      }
    }
  }

  if (groupWords.length > 0 && anchors.length > 0) {
    anchors[anchors.length - 1].texto = groupWords.join(' ');
  }

  const lastA = anchors[anchors.length - 1];
  if (ciroEndSec - lastA.ciro >= 0.15) {
    anchors.push({
      ciro: Number(ciroEndSec.toFixed(3)),
      flow: Number(Math.max(lastA.flow + 0.08, flowEndSec).toFixed(3)),
      tipoAfter: 'pausa_final',
      texto: '',
    });
  } else {
    lastA.tipoAfter = 'pausa_final';
  }

  const postLastA = anchors[anchors.length - 1];
  const postCiroDur = Math.max(0.02, ciroDurationSec - postLastA.ciro);
  const postFlowRemaining = Math.max(0.02, flowDurationSec - postLastA.flow);
  const flowClipEnd = postFlowRemaining > postCiroDur
    ? Number(Math.min(flowDurationSec, postLastA.flow + postCiroDur).toFixed(3))
    : Number(Math.max(postLastA.flow + 0.02, flowDurationSec).toFixed(3));

  anchors.push({
    ciro: Number(ciroDurationSec.toFixed(3)),
    flow: flowClipEnd,
    tipoAfter: 'fin',
    texto: '',
  });

  const segmentosVideo = [];
  for (let k = 0; k < anchors.length - 1; k++) {
    const a0 = anchors[k];
    const a1 = anchors[k + 1];
    const dFlow = Math.max(0.02, a1.flow - a0.flow);
    const dCiro = Math.max(0.02, a1.ciro - a0.ciro);
    const speed = Number((dFlow / dCiro).toFixed(3));
    let accion = 'mantener_1x';
    if (speed > 1.04) accion = a0.tipoAfter.includes('pausa') ? 'comprimir_pausa' : 'acelerar_suave';
    else if (speed < 0.96) accion = a0.tipoAfter.includes('pausa') ? 'expandir_pausa' : 'ralentizar_suave';

    segmentosVideo.push({
      segmento: k + 1,
      tipo: a0.tipoAfter,
      texto: a0.texto || undefined,
      flow_rango_seg: [Number(a0.flow.toFixed(2)), Number(a1.flow.toFixed(2))],
      ciro_rango_seg: [Number(a0.ciro.toFixed(3)), Number(a1.ciro.toFixed(3))],
      velocidad_video: speed,
      accion,
      _f0: a0.flow,
      _f1: a1.flow,
      _c0: a0.ciro,
      _c1: a1.ciro,
    });
  }

  const maxDriftMs = palabrasSincronizadas.reduce(
    (max, w) => Math.max(max, Math.abs(w.desfase_corregido_ms)),
    Math.round(Math.abs(ciroStartSec - flowStartSec) * 1000),
  );

  let maxSpeedJump = 0;
  for (let k = 1; k < segmentosVideo.length; k++) {
    if (segmentosVideo[k - 1].tipo === 'voz' && segmentosVideo[k].tipo === 'voz') {
      maxSpeedJump = Math.max(maxSpeedJump, Math.abs(segmentosVideo[k].velocidad_video - segmentosVideo[k - 1].velocidad_video));
    }
  }

  let weightedDevSum = 0;
  let weightedSpeedSum = 0;
  let voiceWeightTotal = 0;
  for (const seg of segmentosVideo) {
    const dur = Math.max(0.05, seg._c1 - seg._c0);
    const w = seg.tipo === 'voz' ? dur * 1.5 : dur * 0.35;
    weightedDevSum += Math.abs(seg.velocidad_video - 1.0) * w;
    weightedSpeedSum += seg.velocidad_video * w;
    voiceWeightTotal += w;
  }
  const avgSpeedDev = voiceWeightTotal > 0 ? weightedDevSum / voiceWeightTotal : 0;
  const avgVoiceSpeed = Number((voiceWeightTotal > 0 ? weightedSpeedSum / voiceWeightTotal : 1.0).toFixed(2));
  const fluidezPct = Math.round(Math.max(58, Math.min(99, 100 - avgSpeedDev * 92)));

  const setptsExpr = flowPhoneticRetime.buildSetptsExpression(segmentosVideo, ciroDurationSec);
  const cleanSegmentos = segmentosVideo.map(({ _f0, _f1, _c0, _c1, ...rest }) => rest);

  const retimingJson = {
    version_formato: 'flow-retiming-1',
    escena: escenaNum || 1,
    duracion_objetivo_seg: Number(ciroDurationSec.toFixed(2)),
    duracion_flow_original_seg: Number(flowDurationSec.toFixed(2)),
    fps: flowFps,
    copy: copyText,
    transcripcion_flow_detectada: flowTranscript || copyText,
    omisiones_flow_detectadas: [],
    resumen_sincronizacion: {
      metodo_alineacion: 'dtw_fallback',
      inicio_voz_flow_seg: Number(flowStartSec.toFixed(2)),
      inicio_voz_ciro_seg: Number(ciroStartSec.toFixed(3)),
      fin_voz_flow_seg: Number(flowEndSec.toFixed(2)),
      fin_voz_ciro_seg: Number(ciroEndSec.toFixed(3)),
      desfase_maximo_corregido_ms: maxDriftMs,
      desfase_inicial_max_ms: maxDriftMs,
      error_residual_anclas_ms: null,
      max_salto_velocidad: Number(maxSpeedJump.toFixed(3)),
      ratio_anclas_validas: 0,
      ...(isMuted ? { flow_audio_mudo: true } : {}),
      velocidad_media_video: avgVoiceSpeed,
      indice_fluidez_pct: fluidezPct,
      audio_ciro_modificado: false,
    },
    segmentos_video: cleanSegmentos,
    palabras_sincronizadas: palabrasSincronizadas,
  };

  return { retimingJson, setptsExpr };
}

function buildFlowToCiroRetimingPlan(options) {
  return flowPhoneticRetime.buildPhoneticRetimingPlan({
    ...options,
    sampleRate: options.sampleRate || SR,
    fallbackBuilder: (fallbackOpts) =>
      buildAcousticDtwRetimingPlanFallback({ ...options, ...fallbackOpts }),
  });
}

function computeTextSimilarityWords(a, b) {
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\p{L}\p{N}\s]/gu, '')
      .split(/\s+/)
      .filter((w) => w.length > 2);
  const setA = new Set(norm(a));
  const arrB = norm(b);
  if (setA.size === 0 || arrB.length === 0) return 0;
  let hits = 0;
  for (const w of arrB) if (setA.has(w)) hits++;
  return hits / Math.max(setA.size, arrB.length);
}

function inferSceneNumberFromFileName(fileName) {
  const m = String(fileName || '').match(/(?:scene|escena)[-_ ]?0*(\d+)/i);
  if (!m) return null;
  const num = Number(m[1]);
  return Number.isInteger(num) && num >= 1 ? num : null;
}

function normalizeVideoDimensions(width = DEFAULT_VIDEO_WIDTH, height = DEFAULT_VIDEO_HEIGHT) {
  const evenW = Math.max(320, Math.round(Number(width || DEFAULT_VIDEO_WIDTH) / 2) * 2);
  const evenH = Math.max(240, Math.round(Number(height || DEFAULT_VIDEO_HEIGHT) / 2) * 2);
  return { evenW, evenH };
}

function buildStreamCopySpec(width, height, frameCount) {
  const { evenW, evenH } = normalizeVideoDimensions(width, height);
  return {
    version: STREAM_COPY_SPEC_VERSION,
    width: evenW,
    height: evenH,
    fps: CFR_FPS,
    pixFmt: 'yuv420p',
    profile: 'high',
    level: '4.0',
    colorRange: 'tv',
    colorspace: 'bt709',
    colorPrimaries: 'bt709',
    colorTrc: 'bt709',
    bf: 0,
    g: 24,
    timescale: 60000,
    frameCount: Number(frameCount),
  };
}

function buildDeterministicH264Flags() {
  return [
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '18',
    '-threads', '4',
    '-pix_fmt', 'yuv420p',
    '-profile:v', 'high',
    '-level:v', '4.0',
    '-color_range', 'tv',
    '-colorspace', 'bt709',
    '-color_primaries', 'bt709',
    '-color_trc', 'bt709',
    '-r', String(CFR_FPS),
    '-fps_mode', 'cfr',
    '-bf', '0',
    '-g', '24',
    '-sc_threshold', '0',
    '-video_track_timescale', '60000',
    '-movflags', '+faststart',
  ];
}

function runFfmpegWithLiveProgress(args, totalDurationSec, onProgress) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, ['-progress', 'pipe:1', ...args]);
    let stderrLog = '';

    const parseTimeChunk = (chunkStr) => {
      const matches = [...chunkStr.matchAll(/(?:out_time|time)=(\d+):(\d+):(\d+(?:\.\d+)?)/g)];
      if (matches.length > 0 && totalDurationSec > 0) {
        const last = matches[matches.length - 1];
        const sec = Number(last[1]) * 3600 + Number(last[2]) * 60 + Number(last[3]);
        if (Number.isFinite(sec) && sec >= 0) {
          const encodedSec = Number(Math.min(totalDurationSec, sec).toFixed(1));
          const ratio = Math.max(0, Math.min(1, sec / totalDurationSec));
          if (typeof onProgress === 'function') {
            onProgress({ encodedSec, totalDurationSec, ratio });
          }
        }
      }
    };

    proc.stdout?.on('data', (chunk) => parseTimeChunk(String(chunk)));
    proc.stderr?.on('data', (chunk) => {
      const s = String(chunk);
      stderrLog = (stderrLog + s).slice(-1800);
      parseTimeChunk(s);
    });
    proc.on('error', (err) => reject(err));
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderrLog.trim().split('\n').pop() || `Código de salida FFmpeg ${code}`));
    });
  });
}

function resolveVisualSceneCoverageReason(scene, blueprint = null) {
  if (
    blueprint?.storyPartition ||
    scene?.storyMode === 'visual' ||
    (Array.isArray(scene?.sourceBeatIds) && scene.sourceBeatIds.length > 0)
  ) {
    return 'story_visual_scene';
  }
  return 'bookend_visual_body';
}

function buildSceneArcMetadataForScenes(scenes) {
  const out = [];
  let offsetMs = 0;
  for (let idx = 0; idx < (scenes || []).length; idx++) {
    const s = scenes[idx];
    const num = Number(s?.escena || idx + 1);
    const durMs = Number.isFinite(Number(s?.duracion_ms))
      ? Number(s.duracion_ms)
      : Math.round(Number(s?.duracion_seg || 0) * 1000);
    const startMs = offsetMs;
    const endMs = offsetMs + durMs;
    const beatIds = Array.isArray(s?.sourceBeatIds) && s.sourceBeatIds.length ? s.sourceBeatIds : undefined;
    out.push({
      sceneIndex: num,
      sceneTitle: s?.nombre_escena || `Escena ${num}`,
      startMs,
      endMs,
      emotion: s?.emocion_principal || s?.registro_voz || 'normal',
      palabrasEnfasis: Array.isArray(s?.palabras_enfasis) ? s.palabras_enfasis : [],
      ...(beatIds ? { sourceBeatIds: beatIds } : {}),
      ...(s?.storyMode ? { storyMode: s.storyMode } : {}),
      hasSharedScenario: Boolean(s?.escenario),
      needsFlow: s?.needsFlow !== false,
    });
    offsetMs = endMs;
  }
  return out;
}

function collectUpstreamCoverageForMerge(dataDir, scenes, meta, flowOmissionsByScene = null, blueprint = null, acceptedFlowAbsences = null) {
  const mandatoryVisualCoverageWindows = [];
  const naturalPauseWindows = [];
  let offsetMs = 0;
  for (const scene of scenes || []) {
    const num = Number(scene?.escena || 1);
    const takeId = meta?.selectedTakeByScene?.[String(num)];
    const take = (meta?.takesByScene?.[String(num)] || []).find((t) => t.takeId === takeId);
    const durMs = Number.isFinite(Number(scene?.duracion_ms))
      ? Number(scene.duracion_ms)
      : Math.round(Number(scene?.duracion_seg || take?.duracionSeg || 0) * 1000);
    if (scene?.needsFlow === false) {
      if (durMs > 0) {
        const reason = resolveVisualSceneCoverageReason(scene, blueprint);
        const beatIds = Array.isArray(scene?.sourceBeatIds) && scene.sourceBeatIds.length ? scene.sourceBeatIds : undefined;
        mandatoryVisualCoverageWindows.push({
          scene: num,
          sceneIndex: num,
          startMs: offsetMs,
          endMs: offsetMs + durMs,
          reason,
          ...(beatIds ? { sourceBeatIds: beatIds } : {}),
          note:
            reason === 'story_visual_scene'
              ? `Escena ${num} (${beatIds ? beatIds.join('+') : 'Modo: visual'}) de historia visual sin clip de Google Flow (cuadro negro en fuente): cubrir 100% en Modo: visual.`
              : `Escena ${num} de desarrollo visual continuo sin clip de Google Flow (cuadro negro en fuente): cubrir 100% en Modo: visual.`,
        });
      }
    } else if (!take) {
      if (durMs > 0) {
        mandatoryVisualCoverageWindows.push({
          sceneIndex: num,
          startMs: offsetMs,
          endMs: offsetMs + durMs,
          reason: 'missing_flow_scene',
          ...(acceptedFlowAbsences?.has(num) ? { flowVisualFallback: true } : {}),
          note: `Escena ${num} sin clip de presentador (cuadro negro en fuente): cubrir 100% en Modo: visual a pantalla completa sin presenter, split ni inset.`,
        });
      }
    } else {
      let sceneOmissionAdded = false;
      let hasCleanPhoneticRetiming = false;
      if (take.retimingFileName) {
        const rPath = path.join(dataDir, take.retimingFileName);
        if (fs.existsSync(rPath)) {
          try {
            const retimingJson = JSON.parse(fs.readFileSync(rPath, 'utf8'));
            const extracted = flowPhoneticRetime.extractUpstreamCoverageWindowsFromRetiming({
              sceneIndex: num,
              sceneStartMs: offsetMs,
              retimingJson,
            });
            if (extracted.mandatoryVisualCoverageWindows.length > 0) {
              mandatoryVisualCoverageWindows.push(...extracted.mandatoryVisualCoverageWindows);
              sceneOmissionAdded = true;
            }
            const resumen = retimingJson?.resumen_sincronizacion || {};
            const method = String(resumen.metodo_alineacion ?? retimingJson?.metodo_alineacion ?? '');
            const omList = Array.isArray(retimingJson?.omisiones_flow_detectadas) ? retimingJson.omisiones_flow_detectadas : [];
            const fluidez = Number(resumen.indice_fluidez_pct ?? retimingJson?.fluidez_pct ?? 0);
            if (
              (method === 'wav2vec2_ctc' || method === 'phonetic_forced_alignment') &&
              omList.length === 0 &&
              fluidez >= 80
            ) {
              hasCleanPhoneticRetiming = true;
            }
            naturalPauseWindows.push(...extracted.naturalPauseWindows);
          } catch {}
        }
      }
      const fsRow = flowOmissionsByScene?.get(num) || null;
      const v = fsRow?.validation || {};
      const dialogueFailure =
        v.dialogue === 'stutter_detected' || v.dialogue === 'no_speech'
          ? v.dialogue
          : 'omissions_detected';
      const isSevereDialogueFailure =
        dialogueFailure === 'stutter_detected' || dialogueFailure === 'no_speech';
      const alreadyHasFullSceneWindow = mandatoryVisualCoverageWindows.some(
        (w) => w.sceneIndex === num && w.startMs <= offsetMs + 20 && w.endMs >= offsetMs + durMs - 20,
      );
      if (
        (!sceneOmissionAdded || (isSevereDialogueFailure && !alreadyHasFullSceneWindow)) &&
        durMs > 0 &&
        fsRow
      ) {
        const matchesTake =
          !fsRow?.file ||
          !take.origUploadName ||
          path.basename(String(fsRow.file)) === String(take.origUploadName);
        const omittedLen = Array.isArray(v.omittedWords) ? v.omittedWords.length : 0;
        const isMajorFlowOmission = Boolean(
          isSevereDialogueFailure ||
          v.tailTruncated ||
          omittedLen >= 3 ||
          (typeof v.coverageRatio === 'number' && v.coverageRatio < 0.93) ||
          (typeof v.minWordScore === 'number' && v.minWordScore < 0.30 && omittedLen > 0),
        );
        if (matchesTake && (!hasCleanPhoneticRetiming || isMajorFlowOmission)) {
          mandatoryVisualCoverageWindows.push({
            sceneIndex: num,
            startMs: offsetMs,
            endMs: offsetMs + durMs,
            reason: dialogueFailure,
            ...(Array.isArray(v.omittedWords) && v.omittedWords.length
              ? { omittedWords: v.omittedWords }
              : {}),
            ...(Array.isArray(v.repeatedSpans) && v.repeatedSpans.length
              ? { repeatedSpans: v.repeatedSpans }
              : {}),
            note:
              dialogueFailure === 'stutter_detected'
                ? `Escena ${num} con tartamudeo o repetición de diálogo detectado en Google Flow: cubrir en Modo: visual a pantalla completa.`
                : dialogueFailure === 'no_speech'
                  ? `Escena ${num} sin habla detectable en Google Flow: cubrir en Modo: visual a pantalla completa.`
                  : `Escena ${num} con omisión de diálogo detectada en Google Flow: cubrir en Modo: visual a pantalla completa.`,
          });
        }
      }
    }
    offsetMs += durMs;
  }
  return { mandatoryVisualCoverageWindows, naturalPauseWindows };
}

const SCENE1_EYE_OPEN_THRESHOLD_EAR = 0.16;
const SCENE1_EYE_CANDIDATE_DELTAS_SEC = Object.freeze([0.08, -0.08, 0.12, -0.12, 0.16, -0.16]);
const SCENE1_EYE_MIN_SPEED = 0.65;
const SCENE1_EYE_MAX_SPEED = 1.35;

function execFileAsync(cmd, args, { cwd = undefined, timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
      });
    });
  });
}

async function ensureStudioVisionBinary(rootDir) {
  if (process.platform !== 'darwin' || process.env.VOZ_CIRO_DISABLE_VISION === '1') return null;
  const resolvedRoot = path.resolve(rootDir || defaultFabrica.root);
  const swiftScript = path.join(resolvedRoot, 'apps/studio/scripts/vision-shots.swift');
  if (!fs.existsSync(swiftScript)) return null;
  const sha12 = crypto.createHash('sha256').update(fs.readFileSync(swiftScript)).digest('hex').slice(0, 12);
  const visionDir = path.join(resolvedRoot, '.runtime/vision');
  const binaryPath = path.join(visionDir, `vision-shots-${sha12}`);
  if (fs.existsSync(binaryPath)) return binaryPath;
  fs.mkdirSync(visionDir, { recursive: true });
  const tmpBinary = `${binaryPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    const compiled = await execFileAsync('xcrun', ['swiftc', '-O', swiftScript, '-o', tmpBinary], {
      cwd: resolvedRoot,
      timeoutMs: 60000,
    });
    if (!compiled.ok || !fs.existsSync(tmpBinary)) return null;
    fs.chmodSync(tmpBinary, 0o755);
    fs.renameSync(tmpBinary, binaryPath);
    return binaryPath;
  } catch {
    return null;
  } finally {
    try { fs.rmSync(tmpBinary, { force: true }); } catch {}
  }
}

async function probeFlowVideoEyeBlinksAtTimes({ sourceVideoPath, timestampsSec, rootDir, thresholdEar = SCENE1_EYE_OPEN_THRESHOLD_EAR }) {
  if (process.platform !== 'darwin' || process.env.VOZ_CIRO_DISABLE_VISION === '1') return null;
  if (!sourceVideoPath || !fs.existsSync(sourceVideoPath)) return null;
  const secs = (Array.isArray(timestampsSec) ? timestampsSec : []).filter((s) => Number.isFinite(Number(s)) && Number(s) >= 0);
  if (!secs.length) return [];
  const binaryPath = await ensureStudioVisionBinary(rootDir);
  if (!binaryPath) return null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'montage-eye-'));
  try {
    const extracted = [];
    for (let i = 0; i < secs.length; i += 1) {
      const sec = Number(secs[i]);
      const outImg = path.join(tmpDir, `frame_${i}.jpg`);
      const ff = await execFileAsync(
        ffmpegPath,
        ['-v', 'error', '-y', '-ss', sec.toFixed(3), '-i', sourceVideoPath, '-frames:v', '1', '-q:v', '4', outImg],
        { timeoutMs: 12000 },
      );
      if (ff.ok && fs.existsSync(outImg)) {
        extracted.push({ sec, file: path.resolve(outImg) });
      }
    }
    if (!extracted.length) return [];
    const args = ['--blink-threshold', String(thresholdEar)];
    for (const item of extracted) {
      args.push('--blink-check', item.file);
    }
    const vis = await execFileAsync(binaryPath, args, { timeoutMs: Math.max(20000, extracted.length * 2000) });
    if (!vis.ok) return null;
    const parsed = JSON.parse(vis.stdout);
    if (!parsed?.ok || !Array.isArray(parsed.results)) return null;
    const byFile = new Map(parsed.results.map((r) => [path.resolve(String(r.file || '')), r]));
    return extracted.map(({ sec, file }) => {
      const hit = byFile.get(file) || null;
      return {
        sec,
        faceDetected: Boolean(hit?.faceDetected),
        leftEar: typeof hit?.leftEar === 'number' ? hit.leftEar : null,
        rightEar: typeof hit?.rightEar === 'number' ? hit.rightEar : null,
        meanEar: typeof hit?.meanEar === 'number' ? hit.meanEar : null,
        eyesClosed: Boolean(hit?.eyesClosed),
      };
    });
  } catch {
    return null;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

function resolveSegmentAction(tipo, speed, existingAccion) {
  if (existingAccion === 'puente_omision_flow') return existingAccion;
  const isPause = String(tipo || '').includes('pausa');
  if (speed > 1.04) return isPause ? 'comprimir_pausa' : 'acelerar_suave';
  if (speed < 0.96) return isPause ? 'expandir_pausa' : 'ralentizar_suave';
  return 'mantener_1x';
}

async function applyScene1OpenEyesStartGuard({
  sourceVideoPath = null,
  retimingJson,
  setptsExpr,
  flowDurationSec = 0,
  ciroDurationSec = 0,
  sceneNum = 1,
  rootDir = defaultFabrica.root,
  probeEyeBlinksAtTimes = null,
  thresholdEar = SCENE1_EYE_OPEN_THRESHOLD_EAR,
} = {}) {
  const unchanged = { retimingJson, setptsExpr, adjustedMs: 0 };
  try {
    if (Number(sceneNum) !== 1) return unchanged;
    const segs = Array.isArray(retimingJson?.segmentos_video) ? retimingJson.segmentos_video : [];
    if (segs.length === 0) return unchanged;
    const flowClipStart = Number(segs[0]?.flow_rango_seg?.[0] ?? 0);
    if (!Number.isFinite(flowClipStart) || flowClipStart <= 0) return unchanged;

    const customProbe = typeof probeEyeBlinksAtTimes === 'function';
    if (!customProbe && (process.platform !== 'darwin' || process.env.VOZ_CIRO_DISABLE_VISION === '1')) {
      return unchanged;
    }
    const probeFn = customProbe
      ? probeEyeBlinksAtTimes
      : (timestampsSec) => probeFlowVideoEyeBlinksAtTimes({ sourceVideoPath, timestampsSec, rootDir, thresholdEar });

    const isOpenEye = (hit) =>
      Boolean(
        hit &&
          hit.faceDetected === true &&
          !hit.eyesClosed &&
          typeof hit.meanEar === 'number' &&
          Number.isFinite(hit.meanEar) &&
          hit.meanEar >= thresholdEar,
      );
    const isClosedEye = (hit) =>
      Boolean(
        hit &&
          hit.faceDetected === true &&
          (hit.eyesClosed === true ||
            (typeof hit.meanEar === 'number' && Number.isFinite(hit.meanEar) && hit.meanEar < thresholdEar)),
      );

    const initialHits = await probeFn([flowClipStart]);
    const initialHit = Array.isArray(initialHits) ? initialHits[0] : null;
    if (!isClosedEye(initialHit)) return unchanged;

    const internalSegs = segs.map((s) => ({
      ...s,
      _f0: Number(s.flow_rango_seg?.[0] ?? 0),
      _f1: Number(s.flow_rango_seg?.[1] ?? 0),
      _c0: Number(s.ciro_rango_seg?.[0] ?? 0),
      _c1: Number(s.ciro_rango_seg?.[1] ?? 0),
    }));
    const hasOpeningPause = internalSegs.length >= 2 && String(internalSegs[0].tipo || '').includes('pausa');
    const feasible = [];

    for (const delta of SCENE1_EYE_CANDIDATE_DELTAS_SEC) {
      const candFlowStart = Number((flowClipStart + delta).toFixed(3));
      if (candFlowStart < 0) continue;
      if (Number.isFinite(flowDurationSec) && flowDurationSec > 0 && candFlowStart > flowDurationSec - 0.10) continue;

      if (hasOpeningPause) {
        const dFlow0 = Math.max(0.02, internalSegs[0]._f1 - internalSegs[0]._f0);
        const dCiro0 = Math.max(0.02, internalSegs[0]._c1 - internalSegs[0]._c0);
        const newF1 = Number((candFlowStart + dFlow0).toFixed(3));
        const dFlow1 = internalSegs[1]._f1 - newF1;
        const dCiro1 = Math.max(0.02, internalSegs[1]._c1 - internalSegs[1]._c0);
        if (dFlow1 < 0.04 || newF1 >= internalSegs[1]._f1 - 0.02) continue;
        const speed0 = dFlow0 / dCiro0;
        const speed1 = dFlow1 / dCiro1;
        if (
          speed0 < SCENE1_EYE_MIN_SPEED || speed0 > SCENE1_EYE_MAX_SPEED ||
          speed1 < SCENE1_EYE_MIN_SPEED || speed1 > SCENE1_EYE_MAX_SPEED
        ) {
          continue;
        }
        feasible.push({ delta, candFlowStart, newF1, speed0, speed1, mode: 'pause_plus_voice' });
      } else {
        const dFlow0 = internalSegs[0]._f1 - candFlowStart;
        const dCiro0 = Math.max(0.02, internalSegs[0]._c1 - internalSegs[0]._c0);
        if (dFlow0 < 0.04) continue;
        const speed0 = dFlow0 / dCiro0;
        if (speed0 < SCENE1_EYE_MIN_SPEED || speed0 > SCENE1_EYE_MAX_SPEED) continue;
        feasible.push({ delta, candFlowStart, newF1: internalSegs[0]._f1, speed0, speed1: null, mode: 'first_segment' });
      }
    }

    if (!feasible.length) return unchanged;
    const candHits = await probeFn(feasible.map((c) => c.candFlowStart));
    if (!Array.isArray(candHits) || candHits.length === 0) return unchanged;

    let chosenIdx = -1;
    for (let i = 0; i < feasible.length; i += 1) {
      if (isOpenEye(candHits[i])) {
        chosenIdx = i;
        break;
      }
    }
    if (chosenIdx < 0) return unchanged;

    const chosen = feasible[chosenIdx];
    const chosenHit = candHits[chosenIdx];
    const nextInternal = internalSegs.map((s) => ({ ...s }));
    if (chosen.mode === 'pause_plus_voice') {
      const s0Speed = Number(chosen.speed0.toFixed(3));
      const s1Speed = Number(chosen.speed1.toFixed(3));
      nextInternal[0]._f0 = chosen.candFlowStart;
      nextInternal[0]._f1 = chosen.newF1;
      nextInternal[0].flow_rango_seg = [Number(chosen.candFlowStart.toFixed(2)), Number(chosen.newF1.toFixed(2))];
      nextInternal[0].velocidad_video = s0Speed;
      nextInternal[0].accion = resolveSegmentAction(nextInternal[0].tipo, s0Speed, nextInternal[0].accion);

      nextInternal[1]._f0 = chosen.newF1;
      nextInternal[1].flow_rango_seg = [Number(chosen.newF1.toFixed(2)), Number(nextInternal[1]._f1.toFixed(2))];
      nextInternal[1].velocidad_video = s1Speed;
      nextInternal[1].accion = resolveSegmentAction(nextInternal[1].tipo, s1Speed, nextInternal[1].accion);
    } else {
      const s0Speed = Number(chosen.speed0.toFixed(3));
      nextInternal[0]._f0 = chosen.candFlowStart;
      nextInternal[0].flow_rango_seg = [Number(chosen.candFlowStart.toFixed(2)), Number(nextInternal[0]._f1.toFixed(2))];
      nextInternal[0].velocidad_video = s0Speed;
      nextInternal[0].accion = resolveSegmentAction(nextInternal[0].tipo, s0Speed, nextInternal[0].accion);
    }

    const effectiveCiroDur = Number(ciroDurationSec || retimingJson.duracion_objetivo_seg || nextInternal[nextInternal.length - 1]._c1 || 1);
    const nextSetptsExpr = flowPhoneticRetime.buildSetptsExpression(nextInternal, effectiveCiroDur);
    const cleanSegments = nextInternal.map(({ _f0, _f1, _c0, _c1, ...rest }) => rest);
    const adjustedMs = Math.round(chosen.delta * 1000);
    const nextRetiming = {
      ...retimingJson,
      resumen_sincronizacion: {
        ...(retimingJson.resumen_sincronizacion || {}),
        audio_ciro_modificado: false,
        inicio_ojo_abierto_ajustado_ms: adjustedMs,
        inicio_ojo_abierto_flow_seg: Number(chosen.candFlowStart.toFixed(3)),
        inicio_ojo_abierto_ear: Number(chosenHit.meanEar.toFixed(4)),
      },
      segmentos_video: cleanSegments,
    };
    return { retimingJson: nextRetiming, setptsExpr: nextSetptsExpr, adjustedMs };
  } catch {
    return unchanged;
  }
}

function createMontageService(deps = {}) {
  const core = deps.core || defaultCore;
  const fabrica = deps.fabrica || core.cfg || defaultFabrica;
  const dataDir = path.resolve(deps.dataDir || fabrica.studioData);
  const projectsRoot = path.resolve(deps.projectsRoot || fabrica.projectsRoot);
  const episodesRoot = path.resolve(deps.episodesRoot || fabrica.episodesRoot || path.join(projectsRoot, 'episodes'));
  const runtimeMontageDir = path.resolve(deps.runtimeMontageDir || fabrica.montageRuntimeRoot || path.join(fabrica.root, '.runtime/montage'));
  const phoneticWorker = deps.phoneticWorker || defaultPhoneticWorker;
  const localPhoneticRetime = deps.flowPhoneticRetime || flowPhoneticRetime;
  const updateJobStatus = deps.updateJobStatus || (() => {});
  const transcribeFallback = deps.transcribeWithGeminiFallback || (async (_apiKey, wavBuf) => (await phoneticWorker.transcribeWavBufferLocalAsync(wavBuf)) || '');
  const wordAligner = deps.alignWordsInBufferSlice || null;
  const probeEyeBlinksAtTimes = deps.probeEyeBlinksAtTimes || null;
  const telemetry = deps.telemetry || core.telemetry || null;

  const sessionMetaLockContext = new AsyncLocalStorage();
  const commitMutexByProject = new Map();

  const readProjectsRaw = deps.readProjectsRaw || (() => {
    const pFile = path.join(dataDir, 'projects.json');
    if (!fs.existsSync(pFile)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(pFile, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  });

  const updateProjectRecord = deps.updateProjectRecord || ((projectId, mutatorFn) => {
    const pFile = path.join(dataDir, 'projects.json');
    return fileLock.withFileLockSync(
      `${pFile}.lock`,
      { action: 'projects.update', timeoutMs: 5000, reentrant: true, coordinationRoot: dataDir },
      () => {
        const all = readProjectsRaw();
        let updated = null;
        const next = all.map((p) => {
          if (p?.id !== projectId) return p;
          const cloned = structuredClone(p);
          updated = mutatorFn(cloned) || cloned;
          updated.updatedAt = new Date().toISOString();
          return updated;
        });
        if (updated) atomicWriteJson(pFile, next);
        return updated;
      },
    );
  });

  const getSessionMetaPath = (wavFileName) => {
    const stamp = getSessionStampFromWav(wavFileName);
    return path.join(dataDir, `session_meta_${stamp}.json`);
  };

  const resolveSessionMetaLockPath = (projectId, wavFileName = '') => {
    let resolvedWav = wavFileName ? path.basename(String(wavFileName)) : '';
    if (!resolvedWav && projectId) {
      const proj = readProjectsRaw().find((p) => p?.id === projectId);
      if (proj?.masterWavFileName) resolvedWav = path.basename(String(proj.masterWavFileName));
    }
    if (resolvedWav) {
      return `${getSessionMetaPath(resolvedWav)}.lock`;
    }
    const safeKey = String(projectId || '_global').replace(/[^a-zA-Z0-9_-]/g, '_');
    return path.join(dataDir, `session_meta_project_${safeKey}.lock`);
  };

  function withCommitMutex(projectId, fn, wavFileName = '') {
    const key = String(projectId || '_global');
    const prev = commitMutexByProject.get(key) || Promise.resolve();
    const runWithDiskLock = async () => {
      fs.mkdirSync(dataDir, { recursive: true });
      const canonicalLock = fileLock.canonicalPath(resolveSessionMetaLockPath(projectId, wavFileName));
      return fileLock.withFileLock(
        canonicalLock,
        {
          action: 'session_meta.commit',
          timeoutMs: 10000,
          reentrant: true,
          coordinationRoot: dataDir,
        },
        () => {
          const outer = sessionMetaLockContext.getStore();
          const nextHeld = new Set(outer ? [...outer] : []);
          nextHeld.add(canonicalLock);
          return sessionMetaLockContext.run(nextHeld, fn);
        },
      );
    };
    const run = prev.then(runWithDiskLock, runWithDiskLock);
    const tail = run.then(
      () => { if (commitMutexByProject.get(key) === tail) commitMutexByProject.delete(key); },
      () => { if (commitMutexByProject.get(key) === tail) commitMutexByProject.delete(key); },
    );
    commitMutexByProject.set(key, tail);
    return run;
  }

  const readSessionMeta = deps.readSessionMeta || ((wavFileName) => {
    const fallback = { masterWavFileName: wavFileName, sceneWavs: [], takesByScene: {}, selectedTakeByScene: {}, finalVideo: null, documents: [] };
    try { return { ...fallback, ...JSON.parse(fs.readFileSync(getSessionMetaPath(wavFileName), 'utf8')) }; }
    catch { return fallback; }
  });

  const rawSaveSessionMeta = deps.saveSessionMeta || ((wavFileName, metaObj) => {
    atomicWriteJson(getSessionMetaPath(wavFileName), metaObj);
  });
  const saveSessionMeta = (wavFileName, metaObj) => {
    fs.mkdirSync(dataDir, { recursive: true });
    const canonicalLock = fileLock.canonicalPath(`${getSessionMetaPath(wavFileName)}.lock`);
    const heldInAsyncCtx = sessionMetaLockContext.getStore();
    if (heldInAsyncCtx && heldInAsyncCtx.has(canonicalLock)) {
      return rawSaveSessionMeta(wavFileName, metaObj);
    }
    return fileLock.withFileLockSync(
      canonicalLock,
      {
        action: 'session_meta.write',
        timeoutMs: 10000,
        reentrant: true,
        coordinationRoot: dataDir,
      },
      () => rawSaveSessionMeta(wavFileName, metaObj),
    );
  };

  const sessionFingerprint = deps.sessionFingerprint || ((blueprint, meta) =>
    crypto.createHash('sha256').update(JSON.stringify({
      revision: meta.revision || meta.masterWavFileName,
      scenes: (blueprint?.escenas || []).map((s) => [
        s.escena,
        s.copy,
        s.duracion_seg,
        s.voice_id,
        s.needsFlow === false ? null : meta.selectedTakeByScene?.[String(s.escena)],
      ]),
    })).digest('hex')
  );

  const invalidateFinal = deps.invalidateFinal || ((meta) => {
    if (meta.finalVideo) meta.previousFinalVideos = [...(meta.previousFinalVideos || []), meta.finalVideo];
    meta.finalVideo = null;
    meta.documents = [];
    meta.documentsFingerprint = null;
  });

  const requireCurrentProjectSession = deps.requireCurrentProjectSession || ((projectId, wavFileName = '') => {
    const project = readProjectsRaw().find((p) => p.id === projectId);
    if (
      !project ||
      !project.masterWavFileName ||
      (project.calibration && project.calibration.status !== 'ready') ||
      (wavFileName && path.basename(wavFileName) !== project.masterWavFileName)
    ) {
      throw makeError('La voz de esta revisión no está lista o la sesión está desactualizada. Completa la etapa 1.', 409);
    }
    return project;
  });

  const findProjectByWavOrId = deps.findProjectByWavOrId || ((projectId, wavFileName) => {
    const all = readProjectsRaw();
    if (projectId && all.some((p) => p.id === projectId)) return projectId;
    if (wavFileName) {
      const byWav = all.find((p) => p.masterWavFileName === wavFileName);
      if (byWav) return byWav.id;
    }
    return null;
  });

  const getProbeSpec = () =>
    typeof fabrica?.resolveFastFfprobe === 'function'
      ? fabrica.resolveFastFfprobe()
      : typeof core?.resolveFastFfprobe === 'function'
        ? core.resolveFastFfprobe()
        : { binary: ffprobeStaticPath, env: process.env, timeout: 45000 };

  const probeFlowVideo = deps.probeFlowVideo || ((videoPath) => {
    const probeSpec = getProbeSpec();
    return new Promise((resolve, reject) => {
      execFile(
        probeSpec.binary,
        [
          '-v', 'error',
          '-show_entries',
          'format=duration:stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,duration,nb_frames,sample_rate',
          '-of', 'json',
          videoPath,
        ],
        { env: probeSpec.env, timeout: probeSpec.timeout, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout) => {
          if (err) return reject(new Error(`No se pudo analizar el video de Flow con ffprobe: ${err.message}`));
          try {
            const info = JSON.parse(stdout || '{}');
            const streams = info.streams || [];
            const vStream = streams.find((s) => s.codec_type === 'video') || {};
            const aStream = streams.find((s) => s.codec_type === 'audio');
            let fps = 24;
            const rateStr = vStream.r_frame_rate || vStream.avg_frame_rate || '24/1';
            if (rateStr.includes('/')) {
              const [num, den] = rateStr.split('/').map(Number);
              if (num > 0 && den > 0) fps = Math.round(num / den);
            } else if (Number(rateStr) > 0) {
              fps = Math.round(Number(rateStr));
            }
            fps = Math.max(15, Math.min(60, fps || 24));
            const durationSec = Number(info.format?.duration || vStream.duration || 8);
            resolve({
              durationSec: Number(durationSec.toFixed(3)),
              fps,
              width: Number(vStream.width || DEFAULT_VIDEO_WIDTH),
              height: Number(vStream.height || DEFAULT_VIDEO_HEIGHT),
              hasAudio: Boolean(aStream),
              raw: info,
            });
          } catch (parseErr) {
            reject(parseErr);
          }
        },
      );
    });
  });

  function resolveAllowedLocalVideoPath(candidatePath) {
    if (!candidatePath || typeof candidatePath !== 'string') return null;
    const resolved = path.isAbsolute(candidatePath)
      ? path.resolve(candidatePath)
      : path.resolve(fabrica.root, candidatePath);
    const allowedRoots = [projectsRoot, dataDir];
    const inAllowedRoot = allowedRoots.some(
      (rootDir) => resolved.startsWith(`${rootDir}${path.sep}`) && fs.existsSync(resolved),
    );
    if (!inAllowedRoot) {
      throw makeError('Ruta local de video fuera de producciones o inexistente.', 400);
    }
    return resolved;
  }

  function isPathInsideProjectFlowDir(absPath, projectId) {
    if (!absPath || !projectId) return false;
    const flowDir = path.resolve(projectsRoot, String(projectId), '02-flow');
    return path.resolve(absPath).startsWith(`${flowDir}${path.sep}`);
  }

  function resolveBlueprintForProject(project, safeWav) {
    const explicitBpName = project?.jsonFileName ? path.basename(String(project.jsonFileName)) : '';
    const bpCandidate =
      explicitBpName && fs.existsSync(path.join(dataDir, explicitBpName))
        ? explicitBpName
        : getBlueprintFileNameFromWav(safeWav);
    if (bpCandidate && fs.existsSync(path.join(dataDir, bpCandidate))) {
      return JSON.parse(fs.readFileSync(path.join(dataDir, bpCandidate), 'utf8'));
    }
    return null;
  }

  function readProjectManifest(projectId) {
    if (!projectId) return null;
    const mPath = path.join(projectsRoot, String(projectId), 'manifest.json');
    if (!fs.existsSync(mPath)) return null;
    try { return JSON.parse(fs.readFileSync(mPath, 'utf8')); } catch { return null; }
  }

  function resolveDeterministicVideoSpec(sessionMeta, manifest, fallbackProbe = null) {
    if (sessionMeta?.montageVideoSpec?.version === STREAM_COPY_SPEC_VERSION) {
      const { evenW, evenH } = normalizeVideoDimensions(sessionMeta.montageVideoSpec.width, sessionMeta.montageVideoSpec.height);
      return { width: evenW, height: evenH, fps: CFR_FPS };
    }
    for (const takes of Object.values(sessionMeta?.takesByScene || {})) {
      for (const t of Array.isArray(takes) ? takes : []) {
        if (t?.streamCopySpec?.version === STREAM_COPY_SPEC_VERSION && t.streamCopySpec.width > 0 && t.streamCopySpec.height > 0) {
          const { evenW, evenH } = normalizeVideoDimensions(t.streamCopySpec.width, t.streamCopySpec.height);
          return { width: evenW, height: evenH, fps: CFR_FPS };
        }
      }
    }
    const flowScenes = manifest?.flow?.scenes || [];
    for (const row of flowScenes) {
      if (row?.status === 'ready' && row?.validation?.width > 0 && row?.validation?.height > 0) {
        const { evenW, evenH } = normalizeVideoDimensions(row.validation.width, row.validation.height);
        return { width: evenW, height: evenH, fps: CFR_FPS };
      }
    }
    if (fallbackProbe?.width > 0 && fallbackProbe?.height > 0) {
      const { evenW, evenH } = normalizeVideoDimensions(fallbackProbe.width, fallbackProbe.height);
      return { width: evenW, height: evenH, fps: CFR_FPS };
    }
    return { width: DEFAULT_VIDEO_WIDTH, height: DEFAULT_VIDEO_HEIGHT, fps: CFR_FPS };
  }

  function inspectMontagePlan(projectId) {
    const ctx = core.context(projectId);
    const bpScenes = ctx.blueprint?.escenas || [];
    const sessionMeta = ctx.project?.masterWavFileName
      ? readSessionMeta(ctx.project.masterWavFileName)
      : (ctx.session || {});

    const latestFlowByScene = new Map();
    for (const item of ctx.manifest?.flow?.scenes || []) {
      if (item.inputHash === ctx.inputHash) {
        latestFlowByScene.set(Number(item.scene), item);
      }
    }

    const scenes = [];
    const pendingSyncScenes = [];
    const syncedScenes = [];
    const missingVideoScenes = [];
    const missingFlowScenes = [];
    const visualBodyScenes = [];

    for (const bpScene of bpScenes) {
      const scNum = Number(bpScene.escena);
      const key = String(scNum);
      const specFrames =
        Number.isInteger(bpScene.frame_count_24fps) && bpScene.frame_count_24fps > 0
          ? bpScene.frame_count_24fps
          : Math.max(1, Math.round(Number(bpScene.duracion_seg || 5) * CFR_FPS));

      if (bpScene.needsFlow === false) {
        const row = { scene: scNum, needsFlow: false, status: 'visual_body', frameCount: specFrames, durationSec: Number(bpScene.duracion_seg || 0) };
        scenes.push(row);
        visualBodyScenes.push(row);
        continue;
      }

      const flowItem = latestFlowByScene.get(scNum) || null;
      const takes = sessionMeta?.takesByScene?.[key] || [];
      const selId = sessionMeta?.selectedTakeByScene?.[key];
      const take = takes.find((t) => t.takeId === selId) || null;
      const expectedRev = sessionMeta?.sceneRevisions?.[key] || sessionMeta?.revision || ctx.project?.masterWavFileName;
      const syncedFileOk = Boolean(take?.syncedVideoFileName && fs.existsSync(path.join(dataDir, take.syncedVideoFileName)));
      const revOk = (!sessionMeta?.revision || take?.audioRevision === expectedRev) &&
        (!ctx.blueprint?.storyPartition?.timingSha256 ||
          take?.timingSha256 === ctx.blueprint.storyPartition.timingSha256);
      const expectedCfrDurSec = Number((specFrames / CFR_FPS).toFixed(6));
      const durOk = Boolean(
        take &&
          (Math.abs(Number(take.duracionSeg) - expectedCfrDurSec) <= 0.025 ||
            Math.abs(Number(take.duracionSeg) - Number(bpScene.duracion_seg)) <= 0.025),
      );

      if (flowItem?.status === 'ready' && flowItem.file) {
        let shaMatch = false;
        if (take) {
          if (take.origVideoSha256 && flowItem.sha256) {
            shaMatch = take.origVideoSha256 === flowItem.sha256;
          } else if (take.origVideoRelPath && flowItem.sha256) {
            try {
              const abs = core.resolveFile(take.origVideoRelPath);
              shaMatch = fs.existsSync(abs) && core.fileHash(abs) === flowItem.sha256;
            } catch {}
          } else if (take.origVideoFileName && flowItem.sha256) {
            const origPath = path.join(dataDir, take.origVideoFileName);
            shaMatch = fs.existsSync(origPath) && core.fileHash(origPath) === flowItem.sha256;
          } else {
            shaMatch = take.origUploadName === path.basename(flowItem.file);
          }
        }
        const isSynced = Boolean(syncedFileOk && revOk && durOk && shaMatch);
        const row = {
          scene: scNum,
          needsFlow: true,
          status: isSynced ? 'synced' : 'pending_sync',
          frameCount: specFrames,
          durationSec: Number(bpScene.duracion_seg || 0),
          flowItem,
          take,
        };
        scenes.push(row);
        if (isSynced) syncedScenes.push(row);
        else pendingSyncScenes.push(row);
      } else if (syncedFileOk && revOk && durOk && flowItem?.visualFallback !== true) {
        const row = {
          scene: scNum,
          needsFlow: true,
          status: 'synced_manual',
          frameCount: specFrames,
          durationSec: Number(bpScene.duracion_seg || 0),
          flowItem,
          take,
        };
        scenes.push(row);
        syncedScenes.push(row);
      } else if (flowItem?.status === 'missing_video') {
        const row = {
          scene: scNum,
          needsFlow: true,
          status: 'missing_video',
          frameCount: specFrames,
          durationSec: Number(bpScene.duracion_seg || 0),
          flowItem,
          take: null,
        };
        scenes.push(row);
        missingVideoScenes.push(row);
      } else {
        const row = {
          scene: scNum,
          needsFlow: true,
          status: 'missing_flow_clip',
          frameCount: specFrames,
          durationSec: Number(bpScene.duracion_seg || 0),
          flowItem,
          take: null,
        };
        scenes.push(row);
        missingFlowScenes.push(row);
      }
    }

    return {
      projectId,
      revision: ctx.revision,
      inputHash: ctx.inputHash,
      masterWavFileName: ctx.project?.masterWavFileName || '',
      blueprint: ctx.blueprint,
      manifest: ctx.manifest,
      sessionMeta,
      montageVideoSpec: resolveDeterministicVideoSpec(sessionMeta, ctx.manifest),
      scenes,
      pendingSyncScenes,
      syncedScenes,
      missingVideoScenes,
      missingFlowScenes,
      visualBodyScenes,
    };
  }

  async function ensureBlackGapClip({ width, height, frameCount }) {
    const { evenW, evenH } = normalizeVideoDimensions(width, height);
    const cacheDir = path.join(runtimeMontageDir, 'black-gaps');
    fs.mkdirSync(cacheDir, { recursive: true });
    const clipName = `black_${evenW}x${evenH}_${frameCount}f_v${STREAM_COPY_SPEC_VERSION}.mp4`;
    const clipPath = path.join(cacheDir, clipName);
    if (fs.existsSync(clipPath) && fs.statSync(clipPath).size > 256) {
      return clipPath;
    }
    const tmpPath = path.join(cacheDir, `.${clipName}.${process.pid}.${crypto.randomUUID()}.tmp.mp4`);
    const gapDur = ((frameCount + 2) / CFR_FPS).toFixed(6);
    const vf = `setsar=1,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709,fps=${CFR_FPS},format=yuv420p,trim=end_frame=${frameCount},setpts=N/(${CFR_FPS}*TB)`;
    const args = [
      '-y',
      '-f', 'lavfi',
      '-t', gapDur,
      '-i', `color=c=black:s=${evenW}x${evenH}:r=${CFR_FPS}`,
      '-vf', vf,
      '-an',
      ...buildDeterministicH264Flags(),
      tmpPath,
    ];
    try {
      await runFfmpegWithLiveProgress(args, frameCount / CFR_FPS);
      fs.renameSync(tmpPath, clipPath);
      return clipPath;
    } finally {
      try { if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true }); } catch {}
    }
  }

  const renderRetimedFlowVideoWithFfmpeg = deps.renderRetimedFlowVideoWithFfmpeg || (async ({
    flowVideoPath,
    ciroWavBuf,
    setptsExpr,
    targetDurationSec,
    frameCount = null,
    targetWidth = DEFAULT_VIDEO_WIDTH,
    targetHeight = DEFAULT_VIDEO_HEIGHT,
    outVideoPath,
    escenaNum = 1,
    onProgress = null,
  }) => {
    const tmpCiroWav = `${outVideoPath}.${process.pid}.ciro_1x.wav`;
    fs.writeFileSync(tmpCiroWav, ciroWavBuf);

    const { evenW, evenH } = normalizeVideoDimensions(targetWidth, targetHeight);
    const specFrames =
      Number.isInteger(frameCount) && frameCount > 0
        ? frameCount
        : Math.max(1, Math.round(Number(targetDurationSec || 5) * CFR_FPS));
    const totalSamples48k = specFrames * 2000;
    const vfFilter =
      `setpts='(${setptsExpr})/TB',` +
      `scale=${evenW}:${evenH}:force_original_aspect_ratio=decrease,` +
      `pad=${evenW}:${evenH}:(ow-iw)/2:(oh-ih)/2,` +
      `setsar=1,` +
      `setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709,` +
      `tpad=stop_mode=clone:stop_duration=3,` +
      `fps=${CFR_FPS},format=yuv420p,trim=end_frame=${specFrames},setpts=N/(${CFR_FPS}*TB)`;
    const afFilter = `aresample=48000,apad,atrim=end_sample=${totalSamples48k},asetpts=N/SR/TB`;

    const args = [
      '-y',
      '-i', flowVideoPath,
      '-i', tmpCiroWav,
      '-vf', vfFilter,
      '-af', afFilter,
      '-map', '0:v:0',
      '-map', '1:a:0',
      ...buildDeterministicH264Flags(),
      '-c:a', 'flac',
      '-strict', '-2',
      '-ar', '48000',
      outVideoPath,
    ];

    try {
      await runFfmpegWithLiveProgress(args, targetDurationSec || specFrames / CFR_FPS, (info) => {
        if (typeof onProgress === 'function') {
          onProgress(info);
        } else {
          const pct = Math.min(97, Math.round(56 + info.ratio * 41));
          updateJobStatus({
            active: true,
            jobType: 'retime',
            step: 4,
            totalSteps: 4,
            progress: pct,
            title: `Paso 4/4 · Renderizando MP4 CFR 24fps (Escena ${escenaNum})`,
            detail: `Codificando fotogramas en FFmpeg: ${info.encodedSec}s / ${targetDurationSec}s (${Math.round(info.ratio * 100)}%)...`,
          });
        }
      });
    } finally {
      try { if (fs.existsSync(tmpCiroWav)) fs.unlinkSync(tmpCiroWav); } catch {}
    }

    if (!fs.existsSync(outVideoPath)) {
      throw new Error('Error al renderizar video sincronizado con FFmpeg.');
    }
    return {
      outVideoPath,
      streamCopySpec: buildStreamCopySpec(evenW, evenH, specFrames),
    };
  });

  function canUseStreamCopyMerge(sceneVideoSpecs, evenW, evenH) {
    if (process.env.VOZ_CIRO_DISABLE_STREAM_COPY_MERGE === '1') return false;
    if (!Array.isArray(sceneVideoSpecs) || sceneVideoSpecs.length === 0) return false;
    let hasAnyReal = false;
    for (const spec of sceneVideoSpecs) {
      if (spec.isBlackGap || !spec.videoPath) continue;
      hasAnyReal = true;
      const sc = spec.streamCopySpec;
      if (
        !sc ||
        sc.version !== STREAM_COPY_SPEC_VERSION ||
        Number(sc.width) !== evenW ||
        Number(sc.height) !== evenH ||
        Number(sc.fps) !== CFR_FPS ||
        Number(sc.bf) !== 0 ||
        Number(sc.g) !== 24 ||
        sc.colorspace !== 'bt709' ||
        Number(sc.frameCount) !== Number(spec.frameCount)
      ) {
        return false;
      }
    }
    return hasAnyReal || sceneVideoSpecs.every((s) => s.isBlackGap);
  }

  async function validateStreamCopyMergedMp4(outVideoPath, expectedFrames) {
    const info = await probeFlowVideo(outVideoPath);
    const streams = info.raw?.streams || [];
    const vStream = streams.find((s) => s.codec_type === 'video');
    const aStream = streams.find((s) => s.codec_type === 'audio');
    const fmtDur = Number(info.raw?.format?.duration || info.durationSec || 0);
    const expectedDur = expectedFrames / CFR_FPS;
    const valid =
      Boolean(vStream) &&
      Number(vStream.nb_frames) === expectedFrames &&
      vStream.r_frame_rate === '24/1' &&
      vStream.avg_frame_rate === '24/1' &&
      Math.abs(fmtDur - expectedDur) < 0.002 &&
      aStream?.codec_name === 'flac' &&
      Number(aStream.sample_rate) === 48000;
    return { valid, probe: info };
  }

  async function mergeViaStreamCopy({ sceneVideoSpecs, continuousWavPath, evenW, evenH, totalFrames, outVideoPath }) {
    const concatListDir = fs.mkdtempSync(path.join(os.tmpdir(), 'montage-concat-'));
    const concatListFile = path.join(concatListDir, 'inputs.txt');
    try {
      const lines = [];
      for (const spec of sceneVideoSpecs) {
        const specFrames =
          Number.isInteger(spec.frameCount) && spec.frameCount > 0
            ? spec.frameCount
            : Math.max(1, Math.round(Number(spec.durationSec || 5) * CFR_FPS));
        const absFile =
          spec.isBlackGap || !spec.videoPath
            ? await ensureBlackGapClip({ width: evenW, height: evenH, frameCount: specFrames })
            : path.resolve(spec.videoPath);
        const escaped = absFile.replace(/'/g, "'\\''");
        lines.push(`file '${escaped}'`);
      }
      fs.writeFileSync(concatListFile, lines.join('\n') + '\n', 'utf8');

      const totalSamples48k = totalFrames * 2000;
      const afFilter = `aresample=48000,apad,atrim=end_sample=${totalSamples48k},asetpts=N/SR/TB`;
      const args = [
        '-y',
        '-f', 'concat',
        '-safe', '0',
        '-i', concatListFile,
        '-i', continuousWavPath,
        '-map', '0:v:0',
        '-map', '1:a:0',
        '-c:v', 'copy',
        '-video_track_timescale', '60000',
        '-af', afFilter,
        '-c:a', 'flac',
        '-strict', '-2',
        '-ar', '48000',
        '-movflags', '+faststart',
        outVideoPath,
      ];
      await runFfmpegWithLiveProgress(args, totalFrames / CFR_FPS);
      if (!fs.existsSync(outVideoPath)) return false;
      const { valid } = await validateStreamCopyMergedMp4(outVideoPath, totalFrames);
      if (!valid) {
        try { fs.rmSync(outVideoPath, { force: true }); } catch {}
        return false;
      }
      return true;
    } catch {
      try { if (fs.existsSync(outVideoPath)) fs.rmSync(outVideoPath, { force: true }); } catch {}
      return false;
    } finally {
      try { fs.rmSync(concatListDir, { recursive: true, force: true }); } catch {}
    }
  }

  async function mergeViaFiltergraphReencode({
    sceneVideoSpecs,
    continuousWavPath,
    evenW,
    evenH,
    totalDurationSec,
    outVideoPath,
  }) {
    const K = sceneVideoSpecs.length;
    const args = ['-y'];
    const resolvedFramesPerSpec = [];
    for (const spec of sceneVideoSpecs) {
      const specFrames =
        Number.isInteger(spec.frameCount) && spec.frameCount > 0
          ? spec.frameCount
          : Math.max(1, Math.round(Number(spec.durationSec || 5) * CFR_FPS));
      resolvedFramesPerSpec.push(specFrames);
      if (spec.isBlackGap || !spec.videoPath) {
        const gapDur = ((specFrames + 2) / CFR_FPS).toFixed(6);
        args.push('-f', 'lavfi', '-t', gapDur, '-i', `color=c=black:s=${evenW}x${evenH}:r=${CFR_FPS}`);
      } else {
        args.push('-i', spec.videoPath);
      }
    }
    args.push('-i', continuousWavPath);

    const filterParts = [];
    const concatInputs = [];
    let totalFrames = 0;
    for (let k = 0; k < K; k++) {
      const spec = sceneVideoSpecs[k];
      const specFrames = resolvedFramesPerSpec[k];
      totalFrames += specFrames;
      if (spec.isBlackGap || !spec.videoPath) {
        filterParts.push(
          `[${k}:v:0]setsar=1,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709,fps=${CFR_FPS},format=yuv420p,trim=end_frame=${specFrames},setpts=N/(${CFR_FPS}*TB)[v${k}]`,
        );
      } else {
        filterParts.push(
          `[${k}:v:0]scale=${evenW}:${evenH}:force_original_aspect_ratio=decrease,pad=${evenW}:${evenH}:(ow-iw)/2:(oh-ih)/2,setsar=1,setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709,fps=${CFR_FPS},format=yuv420p,tpad=stop_mode=clone:stop_duration=2,trim=end_frame=${specFrames},setpts=N/(${CFR_FPS}*TB)[v${k}]`,
        );
      }
      concatInputs.push(`[v${k}]`);
    }
    filterParts.push(`${concatInputs.join('')}concat=n=${K}:v=1:a=0,setpts=N/(${CFR_FPS}*TB)[vout]`);
    const totalSamples48k = totalFrames * 2000;
    filterParts.push(`[${K}:a:0]aresample=48000,apad,atrim=end_sample=${totalSamples48k},asetpts=N/SR/TB[aout]`);

    const exactTotalDurationSec = Number((totalFrames / CFR_FPS).toFixed(6));
    args.push(
      '-filter_complex', filterParts.join(';'),
      '-map', '[vout]',
      '-map', '[aout]',
      ...buildDeterministicH264Flags(),
      '-c:a', 'flac',
      '-strict', '-2',
      '-ar', '48000',
      outVideoPath,
    );

    await runFfmpegWithLiveProgress(args, totalDurationSec || exactTotalDurationSec, ({ encodedSec, ratio }) => {
      const pct = Math.min(97, Math.round(22 + ratio * 75));
      updateJobStatus({
        active: true,
        jobType: 'merge',
        step: 2,
        totalSteps: 3,
        progress: pct,
        title: `Paso 2/3 · Ensamblando Video Final Maestro (${K} escenas)`,
        detail: `Uniendo clips a 24fps CFR y Audio 1.0x FLAC sin deriva: ${encodedSec}s / ${exactTotalDurationSec}s (${Math.round(ratio * 100)}%)...`,
      });
    });

    if (!fs.existsSync(outVideoPath)) {
      throw new Error('Error al ensamblar el video final con FFmpeg.');
    }
    return outVideoPath;
  }

  const mergeSceneVideosWithContinuousAudio = deps.mergeSceneVideosWithContinuousAudio || (async ({
    sceneVideoSpecs,
    continuousWavPath,
    targetWidth = DEFAULT_VIDEO_WIDTH,
    targetHeight = DEFAULT_VIDEO_HEIGHT,
    totalDurationSec,
    outVideoPath,
  }) => {
    if (!Array.isArray(sceneVideoSpecs) || sceneVideoSpecs.length === 0) {
      throw new Error('No hay videos sincronizados para unir.');
    }
    const { evenW, evenH } = normalizeVideoDimensions(targetWidth, targetHeight);
    const totalFrames = sceneVideoSpecs.reduce(
      (sum, s) => sum + (Number.isInteger(s.frameCount) && s.frameCount > 0 ? s.frameCount : Math.max(1, Math.round(Number(s.durationSec || 5) * CFR_FPS))),
      0,
    );

    if (canUseStreamCopyMerge(sceneVideoSpecs, evenW, evenH)) {
      const copied = await mergeViaStreamCopy({
        sceneVideoSpecs,
        continuousWavPath,
        evenW,
        evenH,
        totalFrames,
        outVideoPath,
      });
      if (copied) {
        return { outVideoPath, streamCopyUsed: true, mergeMode: 'stream-copy' };
      }
    }

    await mergeViaFiltergraphReencode({
      sceneVideoSpecs,
      continuousWavPath,
      evenW,
      evenH,
      totalDurationSec,
      outVideoPath,
    });
    return { outVideoPath, streamCopyUsed: false, mergeMode: 'reencode' };
  });

  // Keep the original millisecond timeline for the merged movie. Only the
  // video warp needs local seconds, relative to the absolute 24 fps cut.
  function verifiedClock(episodeId, blueprint, masterWavName) {
    const partition = blueprint?.storyPartition;
    const required = partition?.presenterVersion === 1;
    const invalid = () => makeError('La voz o el reloj de Ciro no coinciden con el montaje.', 409,
      { code: 'FLOW_VOICE_INTEGRITY' });
    const dir = isValidEpisodeId(episodeId) && path.join(episodesRoot, episodeId, 'data');
    const file = dir && path.join(dir, 'voice-clock.json');
    if (!file || !fs.existsSync(file)) {
      if (required) throw invalid();
      return null;
    }
    const raw = fs.readFileSync(file);
    const clock = JSON.parse(raw);
    const correction = path.join(dir, 'alignment.json');
    const bytes = fs.existsSync(correction) && fs.readFileSync(correction);
    const alignment = bytes ? JSON.parse(bytes) : clock.alignment;
    if (!required && !bytes && !alignment?.verified) return null; // Legacy per-clip alignment.
    const timingSha256 = sha256(bytes || raw);
    const source = clock.source;
    const words = bytes ? alignment?.words : clock.words;
    if (!source?.sha256 || !Number.isInteger(source.durationMs) || alignment?.verified !== true || alignment.sourceSha256 !== source.sha256 ||
        (required && partition.timingSha256 !== timingSha256) ||
        (bytes && alignment.clockSha256 !== sha256(raw)) ||
        !Array.isArray(words) || !words.length || words.length !== clock.words?.length ||
        !masterWavName || sha256(fs.readFileSync(path.join(dataDir, masterWavName))) !== source.sha256) {
      throw invalid();
    }

    const uncertain = new Map((alignment.uncertainWords || []).map(w => [w.id, w.score]));
    // A verified word is a fixed target. Keep the lower weight of any uncertain word.
    function target(w, start = 0, end = source.durationMs) {
      return { word: w.text, start: (Math.max(start, w.startMs) - start) / 1000,
        end: (Math.min(end, w.endMs) - start) / 1000, score: uncertain.get(w.id) ?? 1 };
    }
    const byScene = new Map();
    let index = 0, frames = 0;
    for (const [i, scene] of (blueprint.escenas || []).entries()) {
      const start = Math.round(frames * 1000 / CFR_FPS);
      const count = scene.frame_count_24fps || Math.round(scene.duracion_seg * CFR_FPS);
      if (!Number.isInteger(count) || count <= 0) throw invalid();
      frames += count;
      const end = Math.round(frames * 1000 / CFR_FPS);
      const tokens = String(scene.copy || '').trim().split(/\s+/).filter(Boolean);
      const local = tokens.map(token => {
        const w = words[index], original = clock.words[index++];
        if (!w || !original || w.id !== original.id || w.text !== original.text || token !== w.text ||
            !Number.isInteger(w.startMs) || !Number.isInteger(w.endMs) || w.startMs < 0 ||
            w.endMs > source.durationMs || w.endMs <= w.startMs || w.startMs >= end || w.endMs <= start) {
          throw invalid();
        }
        return target(w, start, end);
      });
      byScene.set(Number(scene.escena || i + 1), local);
    }
    if (index !== words.length || (required && frames !== presenterFrameCount(clock))) {
      throw invalid();
    }
    byScene.set(0, words.map(w => target(w)));
    return { words, source, byScene, timingSha256 };
  }

  function tryEmitMontageCiroWords({ episodeId, blueprint, sessionMeta, ciroWordsByScene = null, totalDurationMs, clock }) {
    if (!episodeId || !blueprint || !Array.isArray(blueprint.escenas) || !blueprint.escenas.length) return null;
    if (!isValidEpisodeId(String(episodeId))) return null;

    const epDataDir = path.join(episodesRoot, String(episodeId), 'data');
    if (!fs.existsSync(epDataDir)) return null;
    if (clock === undefined) clock = verifiedClock(episodeId, blueprint, sessionMeta?.masterWavFileName);
    const outPath = path.join(epDataDir, 'montage-ciro-words.json');
    if (clock) {
      atomicWriteJson(outPath, {
        schemaVersion: 'montage-ciro-words-1', clockAlignmentMethod: 'wav2vec2_ctc',
        source: clock.source, timingSha256: clock.timingSha256, words: clock.words,
        updatedAt: new Date().toISOString(),
      });
      return outPath;
    }

    const allWords = [];
    let cumFrames = 0;
    let lastWordStartMs = 0;
    let allScenesPhonetic = true;
    let voiceClockWords = null;
    try {
      const vcPath = path.join(epDataDir, 'voice-clock.json');
      if (fs.existsSync(vcPath)) {
        const vc = JSON.parse(fs.readFileSync(vcPath, 'utf8'));
        if (vc?.clockAlignmentMethod === 'wav2vec2_ctc' && Array.isArray(vc.words) && vc.words.length > 0) {
          voiceClockWords = vc.words;
        }
      }
    } catch {}
    let vcWordCursor = 0;

    const sliceVoiceClockWordsForScene = (expectedTokens, cursor, sceneStartMs) => {
      if (!voiceClockWords || cursor + expectedTokens.length > voiceClockWords.length) return null;
      return expectedTokens.map((tok, wIdx) => {
        const vw = voiceClockWords[cursor + wIdx];
        return {
          word: tok,
          start: Math.max(0, (Number(vw?.startMs ?? sceneStartMs) - sceneStartMs) / 1000),
          end: Math.max(0.001, (Number(vw?.endMs ?? sceneStartMs + 1) - sceneStartMs) / 1000),
        };
      });
    };

    for (let idx = 0; idx < blueprint.escenas.length; idx++) {
      const sc = blueprint.escenas[idx];
      const scNum = Number(sc.escena || idx + 1);
      const specFrames =
        Number.isInteger(sc.frame_count_24fps) && sc.frame_count_24fps > 0
          ? sc.frame_count_24fps
          : Math.max(1, Math.round(Number(sc.duracion_seg || 0) * CFR_FPS));
      const sceneStartMs = Math.round((cumFrames * 1000) / CFR_FPS);
      const nextCumFrames = cumFrames + specFrames;
      const sceneEndMs =
        idx === blueprint.escenas.length - 1 && totalDurationMs > sceneStartMs
          ? totalDurationMs
          : Math.min(totalDurationMs, Math.round((nextCumFrames * 1000) / CFR_FPS));

      let sceneCiroWords = ciroWordsByScene?.get(scNum) || null;
      const expectedTokens = String(sc.copy || '').trim().split(/\s+/).filter(Boolean);

      if (expectedTokens.length === 0) {
        sceneCiroWords = [];
      }

      if (!sceneCiroWords && sc.needsFlow === false) {
        sceneCiroWords = sliceVoiceClockWordsForScene(expectedTokens, vcWordCursor, sceneStartMs);
      }

      if (!sceneCiroWords) {
        const sw = (sessionMeta?.sceneWavs || []).find((w) => Number(w.escena) === scNum);
        const swPath = sw?.fileName ? path.join(dataDir, sw.fileName) : null;
        if (swPath && fs.existsSync(swPath)) {
          try {
            const cached = phoneticWorker.readCiroAlignmentCache(fs.readFileSync(swPath), sc.copy);
            if (cached?.words?.length === expectedTokens.length) sceneCiroWords = cached.words;
          } catch {}
        }
      }

      if (!sceneCiroWords) {
        const key = String(scNum);
        const selId = sessionMeta?.selectedTakeByScene?.[key];
        const take = (sessionMeta?.takesByScene?.[key] || []).find((t) => t.takeId === selId);
        if (take?.retimingFileName) {
          const rPath = path.join(dataDir, path.basename(take.retimingFileName));
          if (fs.existsSync(rPath)) {
            try {
              const rj = JSON.parse(fs.readFileSync(rPath, 'utf8'));
              if (
                rj?.resumen_sincronizacion?.metodo_alineacion === 'wav2vec2_ctc' &&
                Array.isArray(rj.palabras_sincronizadas) &&
                rj.palabras_sincronizadas.length === expectedTokens.length
              ) {
                sceneCiroWords = rj.palabras_sincronizadas.map((p) => ({
                  word: p.palabra,
                  start: Number(p.ciro_seg?.[0] ?? 0),
                  end: Number(p.ciro_seg?.[1] ?? 0),
                }));
              }
            } catch {}
          }
        }
      }

      // Reuse immutable Stage 1 voice-clock words for visual fallback / missing_video Flow scenes
      if (!sceneCiroWords) {
        sceneCiroWords = sliceVoiceClockWordsForScene(expectedTokens, vcWordCursor, sceneStartMs);
      }

      if (!Array.isArray(sceneCiroWords) || sceneCiroWords.length !== expectedTokens.length) {
        allScenesPhonetic = false;
        break;
      }

      for (let wIdx = 0; wIdx < sceneCiroWords.length; wIdx++) {
        const cw = sceneCiroWords[wIdx];
        const text = expectedTokens[wIdx];
        let wStart = sceneStartMs + Math.max(0, Math.round(Number(cw.start || 0) * 1000));
        let wEnd = sceneStartMs + Math.max(1, Math.round(Number(cw.end || 0) * 1000));
        if (wStart < lastWordStartMs) wStart = lastWordStartMs;
        const maxStart = Math.max(lastWordStartMs, Math.min(totalDurationMs - 1, sceneEndMs - 1));
        if (wStart > maxStart) wStart = maxStart;
        if (wEnd <= wStart) wEnd = Math.min(totalDurationMs, wStart + 1);
        if (wEnd > sceneEndMs && sceneEndMs > wStart) wEnd = sceneEndMs;
        if (wEnd <= wStart) {
          wStart = Math.max(lastWordStartMs, Math.min(wStart, totalDurationMs - 1));
          wEnd = Math.max(wStart + 1, totalDurationMs);
        }
        const wid = `w${String(allWords.length + 1).padStart(6, '0')}`;
        allWords.push({ id: wid, text, startMs: wStart, endMs: wEnd });
        lastWordStartMs = wStart;
      }

      vcWordCursor += expectedTokens.length;
      cumFrames = nextCumFrames;
    }

    if (!allScenesPhonetic || allWords.length === 0) return null;

    atomicWriteJson(outPath, {
      schemaVersion: 'montage-ciro-words-1',
      clockAlignmentMethod: 'wav2vec2_ctc',
      source: { durationMs: totalDurationMs },
      words: allWords,
      updatedAt: new Date().toISOString(),
    });
    return outPath;
  }

  /**
   * Pure compute phase: never acquires `.operation.lock`, never writes `session_meta` / `projects.json` / `telemetry.json`.
   */
  async function prepareSceneSync(itemBody = {}, runtimeOpts = {}) {
    const itemProjectId = String(itemBody.projectId || '').trim();
    const resourceId = String(itemBody.resourceId || '').trim();
    let {
      videoBase64,
      videoBuffer,
      videoFilePath,
      videoFileName,
      targetScene = 'auto',
      selectedWavFileName = '',
      customCiroWavBase64,
      customCopy,
      preferLatestTake = false,
      apiKey = '',
    } = itemBody;

    const project = requireCurrentProjectSession(itemProjectId, selectedWavFileName);
    if (customCiroWavBase64) {
      throw makeError('La etapa 2 utiliza los audios aprobados de la etapa 1.', 400);
    }

    const hasNonEmptyVideoBuffer = Buffer.isBuffer(videoBuffer) && videoBuffer.length > 0;
    let resolvedLocalVideo = videoFilePath ? resolveAllowedLocalVideoPath(videoFilePath) : null;
    if (!videoBase64 && !hasNonEmptyVideoBuffer && !resolvedLocalVideo && itemProjectId && resourceId) {
      const resItem = (project?.resources || []).find((r) => r.id === resourceId);
      if (resItem?.fileName && fs.existsSync(path.join(dataDir, resItem.fileName))) {
        resolvedLocalVideo = path.join(dataDir, resItem.fileName);
        videoFileName = resItem.name || resItem.fileName;
      }
    }

    if (!videoBase64 && !hasNonEmptyVideoBuffer && !resolvedLocalVideo) {
      throw makeError('Sube el archivo de video (.mp4 o .mov) generado en Google Flow.', 400);
    }

    if (!selectedWavFileName && project?.masterWavFileName) {
      selectedWavFileName = project.masterWavFileName;
    }

    const masterWavName = selectedWavFileName ? path.basename(String(selectedWavFileName)) : '';
    const masterWavPath = masterWavName ? path.join(dataDir, masterWavName) : '';
    if (!masterWavPath || !fs.existsSync(masterWavPath)) {
      throw makeError('Primero genera la locución (Voz 1.0x + JSON) en este proyecto antes de sincronizar los videos.', 400);
    }

    const bpObj = resolveBlueprintForProject(project, masterWavName);
    const sessionMeta = readSessionMeta(masterWavName);
    const manifest = readProjectManifest(itemProjectId);
    const clock = verifiedClock(manifest?.episodeId, bpObj, masterWavName);

    const stamp = `${new Date().toISOString().replace(/[:.]/g, '-')}_${crypto.randomBytes(2).toString('hex')}`;
    const ext = path.extname(videoFileName || resolvedLocalVideo || '.mp4') || '.mp4';

    // Zero duplicate copy when clip already lives in `projects/<id>/02-flow/`
    const isFromProjectFlow = Boolean(resolvedLocalVideo && isPathInsideProjectFlowDir(resolvedLocalVideo, itemProjectId));
    let sourceVideoPath = null;
    let origVideoFileName = null;
    let origVideoRelPath = null;
    let origVideoSha256 = null;
    let sourceVideoBytesLength = 0;

    if (isFromProjectFlow) {
      sourceVideoPath = resolvedLocalVideo;
      origVideoFileName = null;
      origVideoRelPath = typeof core.relative === 'function' ? core.relative(resolvedLocalVideo) : path.relative(fabrica.root, resolvedLocalVideo).split(path.sep).join('/');
      origVideoSha256 = typeof core.fileHash === 'function' ? core.fileHash(resolvedLocalVideo) : crypto.createHash('sha256').update(fs.readFileSync(resolvedLocalVideo)).digest('hex');
      sourceVideoBytesLength = fs.statSync(resolvedLocalVideo).size;
      if (!videoFileName) videoFileName = path.basename(resolvedLocalVideo);
    } else {
      origVideoFileName = `flow_original_${stamp}${ext}`;
      sourceVideoPath = path.join(dataDir, origVideoFileName);
      if (resolvedLocalVideo) {
        fs.copyFileSync(resolvedLocalVideo, sourceVideoPath);
        sourceVideoBytesLength = fs.statSync(sourceVideoPath).size;
        if (!videoFileName) videoFileName = path.basename(resolvedLocalVideo);
      } else {
        const rawVideoBuf = Buffer.isBuffer(videoBuffer) ? videoBuffer : Buffer.from(videoBase64, 'base64');
        sourceVideoBytesLength = rawVideoBuf.length;
        fs.writeFileSync(sourceVideoPath, rawVideoBuf);
      }
      origVideoSha256 = typeof core.fileHash === 'function' ? core.fileHash(sourceVideoPath) : crypto.createHash('sha256').update(fs.readFileSync(sourceVideoPath)).digest('hex');
    }

    // Reuse pre-probed videoMeta (from syncPendingScenes) or sealed manifest.flow.scenes[].validation to skip ffprobe
    let videoMeta =
      runtimeOpts.preProbedVideoMeta &&
      Number(runtimeOpts.preProbedVideoMeta.width) > 0 &&
      Number(runtimeOpts.preProbedVideoMeta.height) > 0 &&
      Number(runtimeOpts.preProbedVideoMeta.durationSec) > 0
        ? runtimeOpts.preProbedVideoMeta
        : null;
    if (!videoMeta && origVideoSha256 && Array.isArray(manifest?.flow?.scenes)) {
      const sealed = manifest.flow.scenes.find(
        (row) =>
          row?.sha256 === origVideoSha256 &&
          row?.validation?.width > 0 &&
          row?.validation?.height > 0 &&
          row?.validation?.fps > 0 &&
          row?.validation?.durationSec > 0 &&
          typeof row?.validation?.hasAudio === 'boolean',
      );
      if (sealed) {
        videoMeta = {
          durationSec: Number(sealed.validation.durationSec),
          fps: Math.max(15, Math.min(60, Math.round(Number(sealed.validation.fps)))),
          width: Number(sealed.validation.width),
          height: Number(sealed.validation.height),
          hasAudio: Boolean(sealed.validation.hasAudio),
        };
      }
    }

    const extractStartMs = Date.now();
    let flowAudio = runtimeOpts.preExtractedAudio16k || null;
    const ownsFlowAudio = !flowAudio;
    try {
      if (!videoMeta && !flowAudio) {
        [videoMeta, flowAudio] = await Promise.all([
          probeFlowVideo(sourceVideoPath),
          phoneticWorker.extractFlowAudio16kAsync(sourceVideoPath),
        ]);
      } else {
        if (!videoMeta) videoMeta = await probeFlowVideo(sourceVideoPath);
        if (!flowAudio) flowAudio = await phoneticWorker.extractFlowAudio16kAsync(sourceVideoPath);
      }
      const extractMs = ownsFlowAudio ? Math.max(0, Date.now() - extractStartMs) : 0;

      const escenas = bpObj?.escenas || [];
      if (targetScene === 'auto' && !customCopy && escenas.length > 0) {
        const inferred = inferSceneNumberFromFileName(videoFileName);
        if (inferred !== null && escenas.some((e) => Number(e.escena) === inferred && e.needsFlow !== false)) {
          targetScene = inferred;
        }
      }

      const needsAutoTranscript = targetScene === 'auto' && !customCopy;
      const flowTranscript = needsAutoTranscript
        ? await transcribeFallback(apiKey, flowAudio.wavBuf)
        : (customCopy || '');

      let ciroSamples = null;
      let ciroSliceWavBuf = null;
      let ciroSceneWavPath = null;
      let matchedSceneNum = 1;
      let matchedCopy = customCopy || flowTranscript || '';
      let targetDurationSec = videoMeta.durationSec;
      let matchedFrameCount = null;

      if (targetScene === 'all' || escenas.length === 0) {
        const masterWavBuf = fs.readFileSync(masterWavPath);
        ciroSamples = extractPcmFloat(masterWavBuf, SR);
        ciroSliceWavBuf = masterWavBuf;
        ciroSceneWavPath = masterWavPath;
        targetDurationSec = clock ? clock.source.durationMs / 1000 : Number((ciroSamples.length / SR).toFixed(2));
        matchedFrameCount = Math.max(1, Math.round(targetDurationSec * CFR_FPS));
        matchedSceneNum = 0;
        matchedCopy = escenas.length > 0 ? escenas.map((e) => e.copy).join(' ') : flowTranscript || '';
      } else {
        let chosenIdx = escenas.findIndex((e) => e && e.needsFlow !== false);
        if (chosenIdx < 0) chosenIdx = 0;
        if (targetScene !== 'auto' && !Number.isNaN(Number(targetScene))) {
          const reqNum = Number(targetScene);
          const foundIdx = escenas.findIndex((e, i) => Number(e.escena || i + 1) === reqNum);
          if (foundIdx >= 0) chosenIdx = foundIdx;
        } else if (flowTranscript && escenas.length > 1) {
          let bestSim = -1;
          escenas.forEach((e, i) => {
            if (e?.needsFlow === false) return;
            const sim = computeTextSimilarityWords(flowTranscript, e.copy);
            if (sim > bestSim) {
              bestSim = sim;
              chosenIdx = i;
            }
          });
        }

        const chosenScene = escenas[chosenIdx];
        if (chosenScene?.needsFlow === false) {
          throw makeError(`La escena ${chosenScene.escena || chosenIdx + 1} es de desarrollo visual continuo y no requiere clip de Google Flow.`, 400);
        }
        const resolveSceneCfrFrames = (sc) =>
          Number.isInteger(sc?.frame_count_24fps) && sc.frame_count_24fps > 0
            ? sc.frame_count_24fps
            : Math.max(1, Math.round(Number(sc?.duracion_seg || 10) * CFR_FPS));

        matchedSceneNum = Number(chosenScene.escena || chosenIdx + 1);
        matchedCopy = String(chosenScene.copy || flowTranscript || '').trim();
        matchedFrameCount = resolveSceneCfrFrames(chosenScene);
        targetDurationSec = Number((matchedFrameCount / CFR_FPS).toFixed(6));

        const sceneWavEntry = (sessionMeta.sceneWavs || []).find((sw) => Number(sw.escena) === matchedSceneNum);
        if (sceneWavEntry && fs.existsSync(path.join(dataDir, sceneWavEntry.fileName))) {
          ciroSceneWavPath = path.join(dataDir, sceneWavEntry.fileName);
          ciroSliceWavBuf = fs.readFileSync(ciroSceneWavPath);
          if (clock && sceneWavEntry.sha256 && sha256(ciroSliceWavBuf) !== sceneWavEntry.sha256) {
            throw makeError('El WAV de la escena de Ciro cambió.', 409, { code: 'FLOW_VOICE_INTEGRITY' });
          }
          ciroSamples = extractPcmFloat(ciroSliceWavBuf, SR);
        } else {
          let cumFrames = 0;
          for (let i = 0; i < chosenIdx; i++) {
            cumFrames += resolveSceneCfrFrames(escenas[i]);
          }
          const masterWavBuf = fs.readFileSync(masterWavPath);
          const masterSamples = extractPcmFloat(masterWavBuf, SR);
          const s0 = Math.max(0, Math.round((cumFrames * SR) / CFR_FPS));
          const s1 = Math.min(
            masterSamples.length,
            Math.round(((cumFrames + matchedFrameCount) * SR) / CFR_FPS),
          );
          ciroSamples = masterSamples.slice(s0, s1);
          ciroSliceWavBuf = encodeWavBuf(ciroSamples, SR);
        }
      }

      const targetWords = clock?.byScene.get(matchedSceneNum);
      const alignStartMs = Date.now();
      const dualAlignment = runtimeOpts.hasPrecomputedDualAlignment
        ? (runtimeOpts.precomputedDualAlignment || null)
        : await localPhoneticRetime.alignDualPhoneticWordsAsync({
            targetWords,
            ciroSamples,
            flowSamples: flowAudio.floatSamples,
            ciroWavFile: ciroSceneWavPath,
            ciroWavBuf: ciroSliceWavBuf,
            flowWavFile: flowAudio.wavPath,
            flowCacheKey: flowAudio.flowCacheKey || null,
            ciroSampleRate: SR,
            flowSampleRate: flowAudio.sampleRate || 16000,
            copyText: matchedCopy,
          });

      let { retimingJson, setptsExpr } = buildFlowToCiroRetimingPlan({
        targetWords,
        flowSamples: flowAudio.floatSamples,
        flowSampleRate: flowAudio.sampleRate || 16000,
        flowDurationSec: videoMeta.durationSec,
        flowFps: videoMeta.fps,
        ciroSamples,
        ciroSampleRate: SR,
        ciroDurationSec: targetDurationSec,
        copyText: matchedCopy,
        escenaNum: matchedSceneNum,
        flowTranscript,
        dualAlignment,
        usePhonetic: false,
        wordAligner,
      });
      if (clock) retimingJson.resumen_sincronizacion.reloj_ciro_sha256 = clock.timingSha256;
      if (matchedSceneNum === 1) {
        const guarded = await applyScene1OpenEyesStartGuard({
          sourceVideoPath,
          retimingJson,
          setptsExpr,
          flowDurationSec: videoMeta.durationSec,
          ciroDurationSec: targetDurationSec,
          sceneNum: matchedSceneNum,
          rootDir: fabrica.root,
          probeEyeBlinksAtTimes,
        });
        retimingJson = guarded.retimingJson;
        setptsExpr = guarded.setptsExpr;
      }
      const alignMs = Math.max(0, Date.now() - alignStartMs);

      const videoSpec = runtimeOpts.videoSpec || resolveDeterministicVideoSpec(sessionMeta, manifest, videoMeta);
      const outVideoFileName = `video_flow_sincronizado_escena${matchedSceneNum || 'all'}_${stamp}.mp4`;
      const outVideoPath = path.join(dataDir, outVideoFileName);
      const outRetimingFileName = `retiming_escena${matchedSceneNum || 'all'}_${stamp}.json`;
      const outRetimingPath = path.join(dataDir, outRetimingFileName);

      if (typeof runtimeOpts.onAligned === 'function') {
        runtimeOpts.onAligned({ scene: matchedSceneNum, alignMs, ciroCacheHit: Boolean(dualAlignment?.ciroCacheHit) });
      }

      const encodeStartMs = Date.now();
      const renderRes = await renderRetimedFlowVideoWithFfmpeg({
        flowVideoPath: sourceVideoPath,
        ciroWavBuf: ciroSliceWavBuf,
        setptsExpr,
        targetDurationSec,
        frameCount: matchedFrameCount,
        targetWidth: videoSpec.width,
        targetHeight: videoSpec.height,
        outVideoPath,
        escenaNum: matchedSceneNum,
        onProgress: runtimeOpts.onEncodeProgress,
      });
      const encodeMs = Math.max(0, Date.now() - encodeStartMs);

      fs.writeFileSync(outRetimingPath, JSON.stringify(retimingJson, null, 2), 'utf8');

      const scKey = String(matchedSceneNum);
      const expectedSceneRevision = sessionMeta.sceneRevisions?.[scKey] || sessionMeta.revision || masterWavName;
      const syncSummary = retimingJson.resumen_sincronizacion || {};
      const extractedCov = flowPhoneticRetime.extractUpstreamCoverageWindowsFromRetiming({
        sceneIndex: matchedSceneNum,
        sceneStartMs: 0,
        retimingJson,
      });

      const origVideoUrl = isFromProjectFlow
        ? `/api/fabrica/projects/${encodeURIComponent(itemProjectId)}/file?kind=flow&scene=${matchedSceneNum}&sha=${origVideoSha256.slice(0, 16)}`
        : `/history/${encodeURIComponent(origVideoFileName)}`;

      return {
        projectId: itemProjectId,
        masterWavName,
        stamp,
        escena: matchedSceneNum,
        expectedSceneRevision,
        preferLatestTake: Boolean(preferLatestTake),
        isFromProjectFlow,
        resourceId,
        videoFileName: videoFileName || `flow_escena_${matchedSceneNum}.mp4`,
        sourceVideoBytesLength,
        videoMeta,
        videoSpec,
        outVideoFileName,
        outRetimingFileName,
        origVideoFileName,
        origVideoRelPath,
        origVideoSha256,
        origVideoUrl,
        retimingJson,
        streamCopySpec: renderRes?.streamCopySpec || buildStreamCopySpec(videoSpec.width, videoSpec.height, matchedFrameCount),
        ciroCacheHit: Boolean(dualAlignment?.ciroCacheHit),
        ciroWords: targetWords || dualAlignment?.ciroWords || null,
        timing: { extractMs, alignMs, encodeMs },
        takeDraft: {
          ...(clock ? { timingSha256: clock.timingSha256 } : {}),
          audioRevision: expectedSceneRevision,
          takeId: `take_${stamp}`,
          origUploadName: videoFileName || `flow_escena_${matchedSceneNum}.mp4`,
          escena: matchedSceneNum,
          duracionSeg: targetDurationSec,
          frameCount: matchedFrameCount,
          width: videoSpec.width,
          height: videoSpec.height,
          fps: CFR_FPS,
          syncedVideoFileName: outVideoFileName,
          syncedVideoUrl: `/history/${encodeURIComponent(outVideoFileName)}`,
          origVideoFileName,
          origVideoRelPath,
          origVideoSha256,
          origVideoUrl,
          retimingFileName: outRetimingFileName,
          retimingUrl: `/history/${encodeURIComponent(outRetimingFileName)}`,
          streamCopySpec: renderRes?.streamCopySpec || buildStreamCopySpec(videoSpec.width, videoSpec.height, matchedFrameCount),
          fluidezPct: syncSummary.indice_fluidez_pct ?? 92,
          velocidadMedia: syncSummary.velocidad_media_video ?? 1.0,
          maxDriftMs: syncSummary.desfase_maximo_corregido_ms ?? 0,
          errorResidualMs: syncSummary.error_residual_anclas_ms ?? null,
          metodoAlineacion: syncSummary.metodo_alineacion || 'wav2vec2_ctc',
          omisionesCount: Array.isArray(retimingJson.omisiones_flow_detectadas) ? retimingJson.omisiones_flow_detectadas.length : 0,
          mandatoryVisualWindowsCount: extractedCov.mandatoryVisualCoverageWindows.length,
          inicioVozCiro: syncSummary.inicio_voz_ciro_seg ?? 0.2,
          finVozCiro: syncSummary.fin_voz_ciro_seg ?? targetDurationSec - 0.14,
          createdAt: new Date().toISOString(),
        },
      };
    } catch (prepErr) {
      if (!isFromProjectFlow && origVideoFileName && sourceVideoPath && fs.existsSync(sourceVideoPath)) {
        try { fs.rmSync(sourceVideoPath, { force: true }); } catch {}
      }
      throw prepErr;
    } finally {
      if (ownsFlowAudio) flowAudio?.cleanup?.();
    }
  }

  /**
   * Serialized atomic commit phase: validates ONLY `sceneRevisions[scKey]` (no global 409 between concurrent scenes).
   */
  async function commitSceneSync(prepared) {
    return withCommitMutex(prepared.projectId, async () => {
      requireCurrentProjectSession(prepared.projectId, prepared.masterWavName);
      const sessionMeta = readSessionMeta(prepared.masterWavName);
      const scKey = String(prepared.escena);

      if (prepared.escena > 0) {
        const currentSceneRev = sessionMeta.sceneRevisions?.[scKey] || sessionMeta.revision || prepared.masterWavName;
        if (prepared.expectedSceneRevision && currentSceneRev && currentSceneRev !== prepared.expectedSceneRevision) {
          throw makeError(
            `La voz de la escena ${prepared.escena} cambió mientras se sincronizaba. Vuelve a sincronizar esta escena.`,
            409,
          );
        }
      }

      if (!sessionMeta.montageVideoSpec && prepared.videoSpec) {
        sessionMeta.montageVideoSpec = buildStreamCopySpec(prepared.videoSpec.width, prepared.videoSpec.height, 24);
        delete sessionMeta.montageVideoSpec.frameCount;
      }

      let createdTake = null;
      if (prepared.masterWavName && sessionMeta && prepared.escena > 0) {
        if (!sessionMeta.takesByScene || typeof sessionMeta.takesByScene !== 'object') sessionMeta.takesByScene = {};
        if (!sessionMeta.selectedTakeByScene || typeof sessionMeta.selectedTakeByScene !== 'object') sessionMeta.selectedTakeByScene = {};
        const existingTakes = Array.isArray(sessionMeta.takesByScene[scKey]) ? sessionMeta.takesByScene[scKey] : [];
        const takeNum = existingTakes.length + 1;
        createdTake = {
          ...prepared.takeDraft,
          takeNumber: takeNum,
          label: `Toma ${takeNum}`,
        };
        existingTakes.push(createdTake);
        sessionMeta.takesByScene[scKey] = existingTakes;

        const currSelId = sessionMeta.selectedTakeByScene[scKey];
        const currSelTake = existingTakes.find((t) => t.takeId === currSelId);
        if (
          prepared.preferLatestTake ||
          !currSelTake ||
          createdTake.fluidezPct >= (currSelTake.fluidezPct || 0) ||
          (createdTake.origUploadName && currSelTake.origUploadName === createdTake.origUploadName)
        ) {
          invalidateFinal(sessionMeta);
          sessionMeta.selectedTakeByScene[scKey] = createdTake.takeId;
        }
        saveSessionMeta(prepared.masterWavName, sessionMeta);
      }

      const resolvedProjId = findProjectByWavOrId(prepared.projectId, prepared.masterWavName);
      let updatedProj = null;
      if (resolvedProjId) {
        if (!prepared.isFromProjectFlow && !prepared.resourceId && prepared.origVideoFileName) {
          updatedProj = updateProjectRecord(resolvedProjId, (p) => {
            const newRes = {
              id: `res_${prepared.stamp}`,
              name: prepared.videoFileName,
              kind: 'flow_video',
              mediaType: 'video',
              escena: prepared.escena,
              fileName: prepared.origVideoFileName,
              url: `/history/${encodeURIComponent(prepared.origVideoFileName)}`,
              sizeKb: Math.max(1, Math.round(prepared.sourceVideoBytesLength / 1024)),
              durationSec: Number(prepared.videoMeta?.durationSec || 10),
              createdAt: new Date().toISOString(),
            };
            p.resources = [newRes, ...(p.resources || [])];
            return p;
          });
        } else {
          updatedProj = readProjectsRaw().find((p) => p.id === resolvedProjId) || null;
        }
      }

      return {
        projectId: resolvedProjId || prepared.projectId,
        escena: prepared.escena,
        take: createdTake,
        sessionMeta,
        project: updatedProj,
        syncedVideoUrl: `/history/${encodeURIComponent(prepared.outVideoFileName)}`,
        syncedVideoFileName: prepared.outVideoFileName,
        origVideoUrl: prepared.origVideoUrl,
        origVideoFileName: prepared.origVideoFileName,
        origVideoRelPath: prepared.origVideoRelPath,
        retimingUrl: `/history/${encodeURIComponent(prepared.outRetimingFileName)}`,
        retimingFileName: prepared.outRetimingFileName,
        retiming: prepared.retimingJson,
        timing: prepared.timing,
        ciroCacheHit: prepared.ciroCacheHit,
        ciroWords: prepared.ciroWords,
      };
    }, prepared.masterWavName);
  }

  async function syncSingleScene(itemBody = {}, runtimeOpts = {}) {
    const prepared = await prepareSceneSync(itemBody, runtimeOpts);
    return commitSceneSync(prepared);
  }

  /**
   * Producer-Consumer overlapped pipeline:
   * 1. Parallel 16k WAV extraction (pool of 4)
   * 2. Producer: sequential GPU/MPS wav2vec2 FP16 alignment (`batch=1`)
   * 3. Consumers: concurrent FFmpeg Pass 1 encoding (`concurrency = 2`, `-threads 4`) + serialized `commitSceneSync`
   */
  async function syncPendingScenes(projectId, options = {}) {
    const plan = options.plan || inspectMontagePlan(projectId);
    const force = Boolean(options.force);
    const precomputedByScene = options.precomputedByScene instanceof Map ? options.precomputedByScene : new Map();
    const targets = Array.isArray(options.targetItems)
      ? options.targetItems
      : force
        ? plan.scenes.filter((s) => s.needsFlow && s.flowItem?.status === 'ready' && s.flowItem.file).map((s) => s.flowItem)
        : plan.pendingSyncScenes.map((s) => s.flowItem);

    const results = [];
    const ciroWordsByScene = new Map();
    let extractMs = 0;
    let alignMs = 0;
    let encodeMs = 0;
    let ciroCacheHits = 0;
    let pipelinedPrecomputedScenes = 0;

    if (targets.length === 0 && precomputedByScene.size === 0) {
      return {
        results,
        ciroWordsByScene,
        timing: { extractMs: 0, alignMs: 0, encodeMs: 0 },
        ciroCacheHits: 0,
        pipelinedPrecomputedScenes: 0,
      };
    }

    const clock = verifiedClock(plan.manifest?.episodeId, plan.blueprint, plan.masterWavFileName);
    // Deduplicate targets keeping the latest attempt per scene, then split precomputed vs pending work
    const latestByScene = new Map();
    for (const item of targets) {
      if (!item || !item.file) continue;
      latestByScene.set(Number(item.scene), item);
    }
    const dedupedTargets = [...latestByScene.values()].sort((a, b) => Number(a.scene) - Number(b.scene));
    const toProcess = [];
    const precomputedToCommit = [];
    for (const item of dedupedTargets) {
      const scNum = Number(item.scene);
      const pre = precomputedByScene.get(scNum);
      if (pre && (!clock || pre.takeDraft?.timingSha256 === clock.timingSha256) &&
          (!item.sha256 || !pre.origVideoSha256 || pre.origVideoSha256 === item.sha256)) {
        precomputedToCommit.push(pre);
      } else {
        toProcess.push(item);
      }
    }

    const totalWork = precomputedToCommit.length + toProcess.length;
    const sceneProgress = new Map();
    let lastReportedPct = 4;
    const reportAggregatedProgress = (sceneNum, frac, phaseLabel, detail) => {
      if (sceneNum != null) sceneProgress.set(Number(sceneNum), Math.max(0, Math.min(1, frac)));
      let sum = 0;
      for (const v of sceneProgress.values()) sum += v;
      const avg = totalWork > 0 ? sum / totalWork : 1;
      const pct = Math.max(lastReportedPct, Math.min(92, Math.round(6 + avg * 84)));
      lastReportedPct = pct;
      const step = avg < 0.15 ? 1 : avg < 0.55 ? 2 : 3;
      updateJobStatus({
        active: true,
        projectId,
        jobType: options.jobType || 'montage',
        step,
        totalSteps: 4,
        progress: pct,
        title: phaseLabel,
        detail,
      });
    };

    // Commit any already-precomputed scenes first
    for (const pre of precomputedToCommit) {
      const committed = await commitSceneSync(pre);
      pipelinedPrecomputedScenes++;
      if (committed.ciroCacheHit) ciroCacheHits++;
      if (committed.ciroWords) ciroWordsByScene.set(committed.escena, committed.ciroWords);
      results.push(committed);
      reportAggregatedProgress(committed.escena, 1.0, `Sincronizando montaje (${results.length}/${totalWork})`, `Escena ${committed.escena} lista desde pipeline Flow.`);
    }

    if (toProcess.length > 0) {
      // Phase A: Parallel 16k WAV extraction (pool of 4)
      reportAggregatedProgress(null, 0, `Paso 1/4 · Extrayendo audio 16 kHz (${toProcess.length} clips)`, 'Extracción paralela en lote...');
      const extractStart = Date.now();
      const resolvedPaths = toProcess.map((item) => resolveAllowedLocalVideoPath(item.file));
      const extractedAudios = await phoneticWorker.extractFlowAudios16kBatchAsync(resolvedPaths, 4);
      extractMs = Math.max(0, Date.now() - extractStart);
      for (const item of toProcess) sceneProgress.set(Number(item.scene), 0.15);

      const encodeConcurrency = Math.max(1, Math.min(2, Number(options.encodeConcurrency || 2)));
      const encodeQueue = [];
      let producerDone = false;
      let firstError = null;
      let wakeConsumers = null;

      const notifyConsumers = () => {
        if (wakeConsumers) {
          const fn = wakeConsumers;
          wakeConsumers = null;
          fn();
        }
      };

      const runProducer = async () => {
        try {
          for (let i = 0; i < toProcess.length; i++) {
            if (firstError) break;
            const item = toProcess[i];
            const scNum = Number(item.scene);
            const flowAudio = extractedAudios[i];

            reportAggregatedProgress(
              scNum,
              0.25,
              `Paso 2/4 · Alineación fonética wav2vec2 (Escena ${scNum})`,
              `Procesando escena ${i + 1}/${toProcess.length} en GPU/MPS...`,
            );

            // Compute pure alignment + retiming plan sequentially on MPS (`batch=1`)
            const itemAlignStart = Date.now();
            const absVideo = resolvedPaths[i];
            const clipSha = item.sha256 || (typeof core.fileHash === 'function' ? core.fileHash(absVideo) : null);
            const sealed =
              item.validation?.width > 0 && item.validation?.height > 0 && item.validation?.fps > 0 && item.validation?.durationSec > 0
                ? {
                    durationSec: Number(item.validation.durationSec),
                    fps: Math.max(15, Math.min(60, Math.round(Number(item.validation.fps)))),
                    width: Number(item.validation.width),
                    height: Number(item.validation.height),
                    hasAudio: Boolean(item.validation.hasAudio ?? true),
                  }
                : await probeFlowVideo(absVideo);

            const bpScene = (plan.blueprint?.escenas || []).find((e) => Number(e.escena) === scNum);
            const sw = (plan.sessionMeta?.sceneWavs || []).find((w) => Number(w.escena) === scNum);
            const swPath = sw?.fileName && fs.existsSync(path.join(dataDir, sw.fileName)) ? path.join(dataDir, sw.fileName) : null;
            const ciroWavBuf = swPath ? fs.readFileSync(swPath) : null;
            const ciroSamples = ciroWavBuf ? extractPcmFloat(ciroWavBuf, SR) : null;

            const didAttemptAlignment = Boolean(ciroSamples);
            const dualAlignment =
              didAttemptAlignment
                ? await localPhoneticRetime.alignDualPhoneticWordsAsync({
                    targetWords: clock?.byScene.get(scNum),
                    ciroSamples,
                    flowSamples: flowAudio.floatSamples,
                    ciroWavFile: swPath,
                    ciroWavBuf,
                    flowWavFile: flowAudio.wavPath,
                    flowCacheKey: flowAudio.flowCacheKey || null,
                    ciroSampleRate: SR,
                    flowSampleRate: flowAudio.sampleRate || 16000,
                    copyText: bpScene?.copy || '',
                  })
                : null;
            const itemAlignMs = Math.max(0, Date.now() - itemAlignStart);
            alignMs += itemAlignMs;
            if (dualAlignment?.ciroCacheHit) ciroCacheHits++;

            sceneProgress.set(scNum, 0.5);
            encodeQueue.push({
              item,
              scNum,
              flowAudio,
              didAttemptAlignment,
              dualAlignment,
              clipSha,
              videoMeta: sealed,
              itemAlignMs,
            });
            notifyConsumers();
          }
        } catch (err) {
          if (!firstError) firstError = err;
        } finally {
          producerDone = true;
          notifyConsumers();
        }
      };

      const runConsumer = async () => {
        while (true) {
          if (firstError) break;
          if (encodeQueue.length === 0) {
            if (producerDone) break;
            await new Promise((resolve) => {
              const prev = wakeConsumers;
              wakeConsumers = () => { if (prev) prev(); resolve(); };
            });
            continue;
          }
          const job = encodeQueue.shift();
          if (!job) continue;
          try {
            const prepared = await prepareSceneSync(
              {
                projectId,
                targetScene: job.scNum,
                videoFilePath: job.item.file,
                videoFileName: path.basename(job.item.file),
                preferLatestTake: true,
                apiKey: options.apiKey || '',
              },
              {
                preExtractedAudio16k: job.flowAudio,
                preProbedVideoMeta: job.videoMeta,
                hasPrecomputedDualAlignment: job.didAttemptAlignment,
                precomputedDualAlignment: job.dualAlignment,
                videoSpec: plan.montageVideoSpec,
                onEncodeProgress: ({ ratio }) => {
                  reportAggregatedProgress(
                    job.scNum,
                    0.5 + ratio * 0.45,
                    `Paso 3/4 · Codificando CFR 24fps (${results.length + 1}/${totalWork})`,
                    `Escena ${job.scNum} (${Math.round(ratio * 100)}%)...`,
                  );
                },
              },
            );
            if (!job.didAttemptAlignment && prepared.timing?.alignMs) {
              alignMs += prepared.timing.alignMs;
              if (prepared.ciroCacheHit) ciroCacheHits++;
            }
            encodeMs += prepared.timing.encodeMs;
            const committed = await commitSceneSync(prepared);
            if (committed.ciroWords) ciroWordsByScene.set(committed.escena, committed.ciroWords);
            results.push(committed);
            reportAggregatedProgress(
              job.scNum,
              1.0,
              `Paso 3/4 · Escenas sincronizadas (${results.length}/${totalWork})`,
              `✓ Escena ${job.scNum} lista (${committed.take?.fluidezPct ?? 94}% fluidez).`,
            );
          } catch (err) {
            if (!firstError) firstError = err;
            notifyConsumers();
          } finally {
            job.flowAudio?.cleanup?.();
          }
        }
      };

      try {
        await Promise.all([
          runProducer(),
          ...Array.from({ length: encodeConcurrency }, () => runConsumer()),
        ]);
      } finally {
        for (const audio of extractedAudios) audio?.cleanup?.();
      }

      if (firstError) throw firstError;
    }

    results.sort((a, b) => Number(a.escena) - Number(b.escena));

    return {
      results,
      ciroWordsByScene,
      timing: { extractMs, alignMs, encodeMs },
      ciroCacheHits,
      pipelinedPrecomputedScenes,
    };
  }

  async function mergeProject(projectId, options = {}) {
    const selectedWavFileName = options.selectedWavFileName || '';
    const project = requireCurrentProjectSession(String(projectId || ''), selectedWavFileName);
    const safeWav = project.masterWavFileName;
    const blueprint = resolveBlueprintForProject(project, safeWav);
    let meta = readSessionMeta(safeWav);
    const scenes = blueprint?.escenas || [];
    const originalSelection = JSON.stringify(meta.selectedTakeByScene);
    if (!scenes.length) throw makeError('El proyecto no contiene escenas.', 409);

    const overrides = options.selectedTakes || {};
    for (const [key, id] of Object.entries(overrides)) {
      if (!(meta.takesByScene[key] || []).some((t) => t.takeId === id)) {
        throw makeError(`Toma no válida para la escena ${key}.`, 409);
      }
      meta.selectedTakeByScene[key] = id;
    }

    const flowMissingSet = new Set();
    const acceptedFlowAbsences = new Set();
    const flowOmissionsByScene = new Map();
    let episodeUpstreamPath = '';
    let episodeIdForWords = null;
    try {
      const pCtx = core.context(project.id);
      for (const fsRow of pCtx.manifest?.flow?.scenes || []) {
        if (fsRow.inputHash !== pCtx.inputHash) continue;
        const scN = Number(fsRow.scene);
        if (fsRow.status === 'missing_video') {
          flowMissingSet.add(scN);
          if (fsRow.visualFallback === true) acceptedFlowAbsences.add(scN);
          flowOmissionsByScene.delete(scN);
        } else if (fsRow.status === 'ready') {
          flowMissingSet.delete(scN);
          acceptedFlowAbsences.delete(scN);
          const dlgStatus = fsRow.validation?.dialogue;
          if (
            dlgStatus === 'omissions_detected' ||
            dlgStatus === 'stutter_detected' ||
            dlgStatus === 'no_speech'
          ) {
            flowOmissionsByScene.set(scN, fsRow);
          } else {
            flowOmissionsByScene.delete(scN);
          }
        }
      }
      // A presenter-only retry stages the new track in Studio. The coordinator
      // keeps the previous episode and its timing intact until composition.
      if (!options.preserveEpisode && isValidEpisodeId(pCtx.manifest?.episodeId)) {
        episodeIdForWords = pCtx.manifest.episodeId;
        if (!pCtx.manifest?.imported) {
          const candUp = path.join(episodesRoot, pCtx.manifest.episodeId, 'data/upstream-context.json');
          if (fs.existsSync(candUp)) episodeUpstreamPath = candUp;
        }
      }
    } catch {}

    const allowMissingVideo = options.allowMissingScenes === true;
    const clock = verifiedClock(episodeIdForWords || readProjectManifest(projectId)?.episodeId, blueprint, safeWav);
    const sceneVideoSpecs = [];
    const missing = [];
    const missingVideoScenes = [];

    for (const scene of scenes) {
      const scNum = Number(scene.escena);
      const key = String(scene.escena);
      if (acceptedFlowAbsences.has(scNum)) delete meta.selectedTakeByScene[key];
      const take = (meta.takesByScene[key] || []).find((t) => t.takeId === meta.selectedTakeByScene[key]);
      const audio = (meta.sceneWavs || []).find((w) => Number(w.escena) === scNum);
      const expectedRevision = meta.sceneRevisions?.[key] || meta.revision || safeWav;
      if (!audio || !fs.existsSync(path.join(dataDir, audio.fileName))) {
        missing.push(scene.escena);
        continue;
      }
      const specFrames =
        Number.isInteger(scene.frame_count_24fps) && scene.frame_count_24fps > 0
          ? scene.frame_count_24fps
          : Math.max(1, Math.round(Number(scene.duracion_seg || 5) * CFR_FPS));
      const specDurSec = Number((specFrames / CFR_FPS).toFixed(6));

      if (scene.needsFlow === false) {
        sceneVideoSpecs.push({
          escena: scNum,
          durationSec: specDurSec,
          frameCount: specFrames,
          takeId: null,
          videoPath: null,
          isBlackGap: true,
          reason: resolveVisualSceneCoverageReason(scene, blueprint),
        });
        continue;
      }

      const hasValidTake =
        Boolean(take) &&
        Boolean(take.syncedVideoFileName) &&
        fs.existsSync(path.join(dataDir, take.syncedVideoFileName)) &&
        (!meta.revision || take.audioRevision === expectedRevision) &&
        (!blueprint.storyPartition?.timingSha256 || take.timingSha256 === clock?.timingSha256) &&
        (Math.abs(Number(take.duracionSeg) - specDurSec) <= 0.025 ||
          Math.abs(Number(take.duracionSeg) - Number(scene.duracion_seg)) <= 0.025);

      if (!hasValidTake) {
        if (allowMissingVideo || flowMissingSet.has(scNum)) {
          missingVideoScenes.push(scNum);
          sceneVideoSpecs.push({
            escena: scNum,
            durationSec: specDurSec,
            frameCount: specFrames,
            takeId: null,
            videoPath: null,
            isBlackGap: true,
          });
          continue;
        }
        missing.push(scene.escena);
        continue;
      }

      sceneVideoSpecs.push({
        escena: scNum,
        durationSec: specDurSec,
        frameCount: specFrames,
        takeId: take.takeId,
        videoPath: path.join(dataDir, take.syncedVideoFileName),
        streamCopySpec: take.streamCopySpec || null,
        isBlackGap: false,
      });
    }

    if (missing.length) {
      throw makeError(
        `Faltan tomas vigentes o audios de las escenas: ${missing.join(', ')}. El video final requiere todas las escenas.`,
        409,
        { missingScenes: missing },
      );
    }

    const fingerprint = sessionFingerprint(blueprint, meta);
    const mergeStep = !options.skipTelemetry
      ? telemetry?.beginProjectStep(project.id, {
          stage: 'montage',
          stepKey: 'montage.merge',
          label: `Uniendo montaje base (${scenes.length} escenas)`,
        }) || null
      : null;

    const mergeStartMs = Date.now();
    try {
      updateJobStatus({
        active: true,
        projectId: project.id,
        jobType: options.jobType || 'merge',
        step: options.jobType === 'montage' ? 4 : 1,
        totalSteps: options.jobType === 'montage' ? 4 : 3,
        progress: options.jobType === 'montage' ? 92 : 15,
        title: 'Ensamblando todas las escenas',
        detail: 'Uniendo clips 24fps CFR + FLAC 1.0x sin deriva...',
        startedAt: Date.now(),
      });

      const firstRealSpec = sceneVideoSpecs.find((s) => !s.isBlackGap && s.videoPath);
      const targetSpec =
        firstRealSpec?.streamCopySpec?.version === STREAM_COPY_SPEC_VERSION
          ? { width: firstRealSpec.streamCopySpec.width, height: firstRealSpec.streamCopySpec.height, fps: CFR_FPS }
          : firstRealSpec
            ? await probeFlowVideo(firstRealSpec.videoPath)
            : resolveDeterministicVideoSpec(meta, readProjectManifest(project.id));

      const totalFrames = sceneVideoSpecs.reduce((sum, s) => sum + s.frameCount, 0);
      const totalDurationSec = Number((totalFrames / CFR_FPS).toFixed(6));
      const totalDurationMs = Math.round((totalFrames * 1000) / CFR_FPS);
      const fileName = `video_final_completo_${getSessionStampFromWav(safeWav)}_${Date.now()}.mp4`;

      const mergeOut = await mergeSceneVideosWithContinuousAudio({
        sceneVideoSpecs,
        continuousWavPath: path.join(dataDir, safeWav),
        targetWidth: targetSpec.width,
        targetHeight: targetSpec.height,
        targetFps: CFR_FPS,
        totalDurationSec,
        outVideoPath: path.join(dataDir, fileName),
      });
      const streamCopyUsed = Boolean(mergeOut?.streamCopyUsed);
      const mergeMode = mergeOut?.mergeMode || (streamCopyUsed ? 'stream-copy' : 'reencode');
      const mergeMs = Math.max(0, Date.now() - mergeStartMs);

      // Commit serialized against concurrent background takes
      const committed = await withCommitMutex(project.id, async () => {
        requireCurrentProjectSession(project.id, safeWav);
        const latestMeta = readSessionMeta(safeWav);
        if (JSON.stringify(latestMeta.selectedTakeByScene) !== originalSelection) {
          throw makeError('La selección cambió durante el montaje. Vuelve a ensamblar.', 409);
        }
        const renderedSelection = { ...meta.selectedTakeByScene };
        const mergedMeta = latestMeta;
        mergedMeta.selectedTakeByScene = renderedSelection;
        invalidateFinal(mergedMeta);

        const upstreamCoverage = collectUpstreamCoverageForMerge(dataDir, scenes, mergedMeta, flowOmissionsByScene, blueprint, acceptedFlowAbsences);
        if (episodeUpstreamPath && upstreamCoverage) {
          try {
            const prevUp = JSON.parse(fs.readFileSync(episodeUpstreamPath, 'utf8'));
            atomicWriteJson(episodeUpstreamPath, {
              ...prevUp,
              mandatoryVisualCoverageWindows: upstreamCoverage.mandatoryVisualCoverageWindows,
              naturalPauseWindows: upstreamCoverage.naturalPauseWindows,
              sceneArcMetadata: buildSceneArcMetadataForScenes(scenes),
            });
          } catch {}
        }

        const montageWordsPath = tryEmitMontageCiroWords({
          clock,
          episodeId: episodeIdForWords,
          blueprint,
          sessionMeta: mergedMeta,
          ciroWordsByScene: options.ciroWordsByScene || null,
          totalDurationMs,
        });

        mergedMeta.finalVideo = {
          fileName,
          url: `/history/${encodeURIComponent(fileName)}`,
          durationSec: totalDurationSec,
          width: targetSpec.width,
          height: targetSpec.height,
          fps: CFR_FPS,
          mergeMode,
          streamCopyUsed,
          scenesIncluded: scenes.map((s) => s.escena),
          missingVideoScenes,
          totalScenes: scenes.length,
          createdAt: new Date().toISOString(),
          fingerprint,
          selectedTakes: { ...mergedMeta.selectedTakeByScene },
          revision: mergedMeta.revision || safeWav,
          ...(upstreamCoverage ? { upstreamCoverage } : {}),
        };
        saveSessionMeta(safeWav, mergedMeta);
        const updated = updateProjectRecord(project.id, (p) => p);
        return { meta: mergedMeta, updated, montageWordsPath };
      }, safeWav);

      mergeStep && telemetry?.endProjectStep(mergeStep, {
        status: 'ok',
        detail: `${scenes.length} escenas · ${totalDurationSec}s (${mergeMode})`,
        meta: { timing: { mergeMs, streamCopyUsed } },
      });

      updateJobStatus({
        active: false,
        projectId: project.id,
        jobType: options.jobType || 'merge',
        progress: 100,
        title: 'Video final completo listo',
        detail: `${scenes.length} escenas · ${totalDurationSec}s${streamCopyUsed ? ' · Stream-copy' : ''}`,
      });

      return {
        projectId: project.id,
        finalVideo: committed.meta.finalVideo,
        missingVideoScenes,
        mergeMode,
        streamCopyUsed,
        mergeMs,
        montageWordsPath: committed.montageWordsPath || null,
        sessionMeta: committed.meta,
        project: committed.updated,
      };
    } catch (mergeErr) {
      if (mergeStep) telemetry?.endProjectStep(mergeStep, { status: 'failed', detail: mergeErr?.message || 'Error' });
      throw mergeErr;
    }
  }

  function summarizeSceneDiagnostics(sessionMeta, blueprint) {
    const list = [];
    for (const sc of blueprint?.escenas || []) {
      const scNum = Number(sc.escena);
      const key = String(scNum);
      const selId = sessionMeta?.selectedTakeByScene?.[key];
      const take = (sessionMeta?.takesByScene?.[key] || []).find((t) => t.takeId === selId);
      if (!take) continue;
      let omisionesCount = Number.isFinite(Number(take.omisionesCount)) ? Number(take.omisionesCount) : 0;
      let errorResidualMs = take.errorResidualMs ?? null;
      let mandatoryVisualWindowsCount = Number.isFinite(Number(take.mandatoryVisualWindowsCount))
        ? Number(take.mandatoryVisualWindowsCount)
        : 0;
      if ((errorResidualMs === null || take.omisionesCount === undefined) && take.retimingFileName) {
        const rPath = path.join(dataDir, path.basename(take.retimingFileName));
        if (fs.existsSync(rPath)) {
          try {
            const rj = JSON.parse(fs.readFileSync(rPath, 'utf8'));
            omisionesCount = Array.isArray(rj.omisiones_flow_detectadas) ? rj.omisiones_flow_detectadas.length : 0;
            errorResidualMs = rj.resumen_sincronizacion?.error_residual_anclas_ms ?? null;
            mandatoryVisualWindowsCount = flowPhoneticRetime.extractUpstreamCoverageWindowsFromRetiming({
              sceneIndex: scNum,
              sceneStartMs: 0,
              retimingJson: rj,
            }).mandatoryVisualCoverageWindows.length;
          } catch {}
        }
      }
      list.push({
        scene: scNum,
        takeId: take.takeId,
        fluidezPct: take.fluidezPct ?? null,
        errorResidualMs,
        omisionesCount,
        mandatoryVisualWindowsCount,
      });
    }
    return list;
  }

  /**
   * Canonical end-to-end Montage orchestration (acquires `.operation.lock` ONCE, emits ONE telemetry step `montage.run`).
   */
  async function runMontage(projectId, options = {}) {
    const release = options.skipLock ? () => {} : core.lock(projectId, 'montage.run');
    const runStartMs = Date.now();
    const runStep = telemetry?.beginProjectStep(projectId, {
      stage: 'montage',
      stepKey: 'montage.run',
      label: 'Ejecutando Montaje Base (sync + merge 24fps CFR)',
    }) || null;

    try {
      const plan = inspectMontagePlan(projectId);
      const syncOut = await syncPendingScenes(projectId, {
        plan,
        force: Boolean(options.force),
        precomputedByScene: options.precomputedByScene || null,
        apiKey: options.apiKey || '',
        jobType: 'montage',
      });

      const mergeOut = await mergeProject(projectId, {
        allowMissingScenes: Boolean(options.allowMissingScenes),
        preserveEpisode: Boolean(options.preserveEpisode),
        selectedTakes: options.selectedTakes,
        selectedWavFileName: options.selectedWavFileName || plan.masterWavFileName,
        skipTelemetry: true,
        jobType: 'montage',
        ciroWordsByScene: syncOut.ciroWordsByScene,
      });

      const totalMs = Math.max(0, Date.now() - runStartMs);
      const timing = {
        extractMs: syncOut.timing.extractMs,
        alignMs: syncOut.timing.alignMs,
        encodeMs: syncOut.timing.encodeMs,
        mergeMs: mergeOut.mergeMs,
        streamCopyUsed: mergeOut.streamCopyUsed,
        ciroCacheHits: syncOut.ciroCacheHits,
        pipelinedPrecomputedScenes: syncOut.pipelinedPrecomputedScenes,
        totalMs,
      };

      const sceneDiagnostics = summarizeSceneDiagnostics(mergeOut.sessionMeta, plan.blueprint);
      const autoSyncedScenes = syncOut.results.map((r) => {
        const diag = sceneDiagnostics.find((d) => d.scene === r.escena) || {};
        return {
          scene: r.escena,
          takeId: r.take?.takeId || null,
          fluidezPct: r.take?.fluidezPct ?? null,
          errorResidualMs: diag.errorResidualMs ?? r.take?.errorResidualMs ?? null,
          omisionesCount: diag.omisionesCount ?? r.take?.omisionesCount ?? 0,
          mandatoryVisualWindowsCount: diag.mandatoryVisualWindowsCount ?? r.take?.mandatoryVisualWindowsCount ?? 0,
        };
      });

      runStep && telemetry?.endProjectStep(runStep, {
        status: 'ok',
        detail: `${syncOut.results.length} sync · ${mergeOut.mergeMode} · ${(totalMs / 1000).toFixed(1)}s`,
        meta: { timing },
      });

      return {
        ok: true,
        projectId,
        autoSyncedScenes,
        scenes: sceneDiagnostics,
        finalVideo: mergeOut.finalVideo,
        fileName: mergeOut.finalVideo?.fileName || null,
        durationSec: mergeOut.finalVideo?.durationSec ?? null,
        width: mergeOut.finalVideo?.width ?? null,
        height: mergeOut.finalVideo?.height ?? null,
        missingVideoScenes: mergeOut.missingVideoScenes || [],
        mergeMode: mergeOut.mergeMode,
        streamCopyUsed: mergeOut.streamCopyUsed,
        timing,
        sessionMeta: mergeOut.sessionMeta,
        project: mergeOut.project,
        stages: core.status(projectId).stages,
      };
    } catch (err) {
      if (runStep) telemetry?.endProjectStep(runStep, { status: 'failed', detail: err?.message || 'Error' });
      throw err;
    } finally {
      release();
    }
  }

  return {
    inspectMontagePlan,
    prepareSceneSync,
    commitSceneSync,
    syncSingleScene,
    syncPendingScenes,
    mergeProject,
    runMontage,
    probeFlowVideo,
    renderRetimedFlowVideoWithFfmpeg,
    mergeSceneVideosWithContinuousAudio,
    ensureBlackGapClip,
    canUseStreamCopyMerge,
    buildStreamCopySpec,
    resolveDeterministicVideoSpec,
    tryEmitMontageCiroWords,
  };
}

module.exports = {
  SR,
  CFR_FPS,
  STREAM_COPY_SPEC_VERSION,
  extractPcmFloat,
  encodeWavBuf,
  computeSpeechActivityBounds,
  computeSpeechDtwMapping,
  buildAcousticDtwRetimingPlanFallback,
  buildFlowToCiroRetimingPlan,
  applyScene1OpenEyesStartGuard,
  collectUpstreamCoverageForMerge,
  computeTextSimilarityWords,
  inferSceneNumberFromFileName,
  normalizeVideoDimensions,
  buildStreamCopySpec,
  buildDeterministicH264Flags,
  EPISODE_ID_REGEX,
  isValidEpisodeId,
  createMontageService,
};
