'use strict';

const sceneTiming = require('./scene-timing');
const phoneticWorker = require('./phonetic-align-worker.cjs');

const DEFAULT_SR = 24000;
const ANCHOR_MIN_SCORE = 0.45;
const OMISSION_MAX_FLOW_SCORE = 0.35;
const MICRO_PAUSE_COLLAPSE_SEC = 0.08;
const MAX_SMOOTH_SHIFT_SEC = 0.042; // <= 1 frame @ 24fps
const SPEED_JUMP_THRESHOLD = 0.40;
const MUTE_PEAK_THRESHOLD = 0.004;

function isAlnumChar(ch) {
  return /^[\p{L}\p{N}]$/u.test(String(ch || ''));
}

function cleanWordToken(word) {
  return String(word || '').replace(/[^\p{L}\p{N}]/gu, '').trim();
}

function measurePeakAbs(samples) {
  if (!samples || !samples.length) return 0;
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const a = Math.abs(samples[i]);
    if (a > maxAbs) maxAbs = a;
  }
  return maxAbs;
}

function measureSpeechBounds(samples, sampleRate = DEFAULT_SR) {
  const bounds = sceneTiming.measureActivity(samples, sampleRate);
  if (!bounds || !bounds.valid) {
    return { valid: false, startSec: 0, endSec: 0, thresh: 0.0025 };
  }
  return {
    valid: true,
    startSec: Number((bounds.activityStartSample / sampleRate).toFixed(3)),
    endSec: Number((bounds.activityEndSample / sampleRate).toFixed(3)),
    thresh: bounds.threshold,
  };
}

function refineAlignedWordsFromSegments(segments, activityStartSec = 0, activityEndSec = 0) {
  const words = [];
  for (const seg of segments || []) {
    const segWords = seg.words || [];
    const segChars = (seg.chars || []).filter((c) => c && c.char !== ' ');
    let cursor = 0;
    for (const w of segWords) {
      const wText = String(w.word || '');
      const wChars = Array.isArray(w.chars) && w.chars.length > 0
        ? w.chars.filter((c) => c && c.char !== ' ')
        : segChars.slice(cursor, cursor + wText.length);
      cursor += wText.length;
      const item = { word: wText };
      const alnum = wChars.filter(
        (c) => isAlnumChar(c.char) && Number.isFinite(c.start) && Number.isFinite(c.end),
      );
      if (alnum.length > 0) {
        const s = Number(alnum[0].start);
        const e = Math.max(s + 0.04, Number(alnum[alnum.length - 1].end));
        const scores = alnum.map((c) => Number(c.score)).filter((v) => Number.isFinite(v));
        const sc = scores.length > 0
          ? Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(3))
          : Number(w.score || 0);
        item.start = Number(s.toFixed(3));
        item.end = Number(e.toFixed(3));
        item.score = sc;
        item._lastCharStart = Number(alnum[alnum.length - 1].start);
        item._lastCharEnd = Number(alnum[alnum.length - 1].end);
      } else {
        const s = Number(w.start || 0);
        const e = Math.max(s + 0.04, Number(w.end ?? s + 0.04));
        item.start = Number(s.toFixed(3));
        item.end = Number(e.toFixed(3));
        item.score = Number(Number(w.score || 0).toFixed(3));
      }
      if (activityStartSec > 0.15 && item.end <= activityStartSec) {
        item.score = Math.min(item.score, 0.2);
      }
      words.push(item);
    }
  }
  if (words.length > 0 && activityEndSec > 0) {
    const last = words[words.length - 1];
    const lcs = Number.isFinite(last._lastCharStart) ? last._lastCharStart : last.start;
    const lce = Number.isFinite(last._lastCharEnd) ? last._lastCharEnd : last.end;
    const clampedEnd = Math.min(lce, Math.max(lcs + 0.06, Number(activityEndSec)));
    last.end = Number(Math.max(last.start + 0.04, clampedEnd).toFixed(3));
  }
  return words.map(({ _lastCharStart, _lastCharEnd, ...rest }) => rest);
}

function alignDualPhoneticWords({
  ciroSamples,
  flowSamples,
  sampleRate = DEFAULT_SR,
  ciroSampleRate = null,
  flowSampleRate = null,
  copyText,
  ciroBounds,
  flowBounds,
}) {
  if (process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN === '1') return null;
  const effCiroSr = Number(ciroSampleRate || sampleRate || DEFAULT_SR);
  const effFlowSr = Number(flowSampleRate || sampleRate || DEFAULT_SR);
  const resolvedCiroBounds = ciroBounds || measureSpeechBounds(ciroSamples, effCiroSr);
  const resolvedFlowBounds = flowBounds || measureSpeechBounds(flowSamples, effFlowSr);
  const aligned = phoneticWorker.alignDualPhoneticSync({
    ciroSamples,
    flowSamples,
    sampleRate,
    ciroSampleRate: effCiroSr,
    flowSampleRate: effFlowSr,
    copyText,
    ciroBounds: resolvedCiroBounds,
    flowBounds: resolvedFlowBounds,
  });
  if (!aligned) return null;
  return {
    ...aligned,
    ciroBounds: resolvedCiroBounds,
    flowBounds: resolvedFlowBounds,
  };
}

async function alignDualPhoneticWordsAsync({
  ciroSamples = null,
  targetWords = null,
  flowSamples = null,
  ciroWavFile = null,
  ciroWavBuf = null,
  flowWavFile = null,
  flowCacheKey = null,
  sampleRate = DEFAULT_SR,
  ciroSampleRate = null,
  flowSampleRate = null,
  copyText,
  ciroBounds,
  flowBounds,
}) {
  if (process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN === '1') return null;
  const effCiroSr = Number(ciroSampleRate || sampleRate || DEFAULT_SR);
  const effFlowSr = Number(flowSampleRate || sampleRate || DEFAULT_SR);
  const resolvedCiroBounds = ciroBounds || (ciroSamples?.length ? measureSpeechBounds(ciroSamples, effCiroSr) : { valid: true, startSec: 0, endSec: 0 });
  const resolvedFlowBounds = flowBounds || (flowSamples?.length ? measureSpeechBounds(flowSamples, effFlowSr) : { valid: true, startSec: 0, endSec: 0 });
  const aligned = await phoneticWorker.alignDualPhoneticAsync({
    targetWords,
    ciroSamples,
    flowSamples,
    ciroWavFile,
    ciroWavBuf,
    flowWavFile,
    flowCacheKey,
    sampleRate,
    ciroSampleRate: effCiroSr,
    flowSampleRate: effFlowSr,
    copyText,
    ciroBounds: resolvedCiroBounds,
    flowBounds: resolvedFlowBounds,
  });
  if (!aligned) return null;
  return {
    ...aligned,
    ciroBounds: resolvedCiroBounds,
    flowBounds: resolvedFlowBounds,
  };
}

function buildSetptsExpression(segmentosVideo, ciroDurationSec) {
  let setptsExpr = `${Number(ciroDurationSec).toFixed(4)}`;
  for (let k = segmentosVideo.length - 1; k >= 0; k--) {
    const seg = segmentosVideo[k];
    const f0 = seg._f0.toFixed(4);
    const f1 = seg._f1.toFixed(4);
    const c0 = seg._c0.toFixed(4);
    const invSpeed = ((seg._c1 - seg._c0) / Math.max(0.01, seg._f1 - seg._f0)).toFixed(5);
    const linearPiece = `(${c0}+max(0,T-${f0})*${invSpeed})`;
    if (k === segmentosVideo.length - 1) {
      setptsExpr = linearPiece;
    } else {
      setptsExpr = `if(lt(T,${f1}),${linearPiece},${setptsExpr})`;
    }
  }
  return setptsExpr;
}

function evaluatePiecewiseFlowForCiro(segmentosVideo, tCiro) {
  if (!segmentosVideo.length) return tCiro;
  for (let k = 0; k < segmentosVideo.length; k++) {
    const seg = segmentosVideo[k];
    if (tCiro <= seg._c1 || k === segmentosVideo.length - 1) {
      const spanC = Math.max(0.001, seg._c1 - seg._c0);
      const frac = Math.max(0, Math.min(1, (tCiro - seg._c0) / spanC));
      return seg._f0 + frac * (seg._f1 - seg._f0);
    }
  }
  return segmentosVideo[segmentosVideo.length - 1]._f1;
}

function buildPhoneticRetimingPlan({
  flowSamples,
  targetWords = null,
  flowDurationSec,
  flowFps = 24,
  ciroSamples,
  ciroDurationSec,
  copyText,
  escenaNum = 1,
  flowTranscript = '',
  sampleRate = DEFAULT_SR,
  flowSampleRate = null,
  ciroSampleRate = null,
  dualAlignment = null,
  usePhonetic = true,
  fallbackBuilder = null,
}) {
  const effFlowSr = Number(flowSampleRate || sampleRate || DEFAULT_SR);
  const effCiroSr = Number(ciroSampleRate || sampleRate || DEFAULT_SR);
  const flowBounds = dualAlignment?.flowBounds || measureSpeechBounds(flowSamples, effFlowSr);
  const ciroBounds = dualAlignment?.ciroBounds || measureSpeechBounds(ciroSamples, effCiroSr);
  const flowPeakAbs = measurePeakAbs(flowSamples);
  const hasExplicitMockFlowBounds = Boolean(
    dualAlignment?.flowBounds &&
    dualAlignment.flowBounds.valid !== false &&
    Number(dualAlignment.flowBounds.endSec) > 0,
  );
  const flowAudioMuted =
    Boolean(flowSamples?.length) &&
    flowPeakAbs < MUTE_PEAK_THRESHOLD &&
    !hasExplicitMockFlowBounds;

  const aligned =
    dualAlignment ||
    (usePhonetic !== false
      ? alignDualPhoneticWords({
          ciroSamples,
          flowSamples,
          sampleRate,
          ciroSampleRate: effCiroSr,
          flowSampleRate: effFlowSr,
          copyText,
          ciroBounds,
          flowBounds,
        })
      : null);

  const ciroWords = targetWords || aligned?.ciroWords || [];
  const flowWords = aligned?.flowWords || [];
  const W = ciroWords.length;

  const fallbackOptions = {
    flowSamples,
    flowDurationSec,
    flowFps,
    ciroSamples,
    ciroDurationSec,
    copyText,
    escenaNum,
    flowTranscript,
    sampleRate,
    flowSampleRate: effFlowSr,
    ciroSampleRate: effCiroSr,
    flowAudioMuted,
  };

  if (!W || W !== flowWords.length) {
    if (typeof fallbackBuilder === 'function') {
      return fallbackBuilder(fallbackOptions);
    }
    throw new Error('No se pudo obtener la alineación fonética dual para la escena.');
  }

  // 1. Identify words omitted by Flow (content words with flowScore < 0.35 while ciroScore >= 0.45)
  const isCoreOmitted = new Array(W).fill(false);
  for (let i = 0; i < W; i++) {
    const cleanLen = cleanWordToken(ciroWords[i].word).length;
    if (cleanLen >= 3 && Number(flowWords[i].score) < OMISSION_MAX_FLOW_SCORE && Number(ciroWords[i].score) >= ANCHOR_MIN_SCORE) {
      isCoreOmitted[i] = true;
    }
  }
  const isOmitted = [...isCoreOmitted];
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < W; i++) {
      if (
        !isOmitted[i] &&
        Number(flowWords[i].score) < OMISSION_MAX_FLOW_SCORE &&
        ((i > 0 && isOmitted[i - 1]) || (i + 1 < W && isOmitted[i + 1]))
      ) {
        isOmitted[i] = true;
      }
    }
    for (let i = 1; i < W - 1; i++) {
      if (!isOmitted[i] && isOmitted[i - 1] && isOmitted[i + 1]) {
        isOmitted[i] = true;
      }
    }
  }

  // 2. Identify valid dual anchor words (score >= 0.45 in both audios and strictly monotonic)
  const isAnchor = new Array(W).fill(false);
  let prevC = -1;
  let prevF = -1;
  let anchorCount = 0;
  for (let i = 0; i < W; i++) {
    const c = ciroWords[i];
    const f = flowWords[i];
    if (!isOmitted[i] && Number(c.score) >= ANCHOR_MIN_SCORE && Number(f.score) >= ANCHOR_MIN_SCORE) {
      if (c.start >= prevC - 0.03 && f.start >= prevF - 0.03 && c.end > prevC + 0.01 && f.end > prevF + 0.01) {
        isAnchor[i] = true;
        anchorCount++;
        prevC = c.end;
        prevF = f.end;
      }
    }
  }

  const firstAnchorIdx = isAnchor.findIndex(Boolean);
  if (firstAnchorIdx < 0) {
    if (typeof fallbackBuilder === 'function') {
      return fallbackBuilder(fallbackOptions);
    }
    throw new Error('No hay suficientes palabras ancla con soporte fonético en ambos audios.');
  }

  let lastAnchorIdx = W - 1;
  while (lastAnchorIdx >= 0 && !isAnchor[lastAnchorIdx]) lastAnchorIdx--;

  // 3. Paso 2: Pre-roll trim at 1.0x when Flow has excess initial silent wait (f0 > c0 + 0.04)
  const cFirst = Number(ciroWords[firstAnchorIdx].start);
  const fFirst = Number(flowWords[firstAnchorIdx].start);
  const flowClipStart = fFirst > cFirst + 0.04 ? Number(Math.max(0, fFirst - cFirst).toFixed(3)) : 0;

  const anchors = [{ ciro: 0, flow: flowClipStart, tipoAfter: 'pausa_inicial', texto: '' }];

  if (firstAnchorIdx > 0) {
    const prefixText = ciroWords.slice(0, firstAnchorIdx).map((w) => w.word).join(' ');
    const hasHeadOmission = isOmitted.slice(0, firstAnchorIdx).some(Boolean);
    const c0 = Math.max(0.02, Number(ciroWords[0].start.toFixed(3)));
    const f0 = Number(Math.min(fFirst - 0.04, flowClipStart + c0).toFixed(3));
    if (c0 >= 0.02 && f0 >= flowClipStart + 0.02) {
      anchors.push({
        ciro: c0,
        flow: f0,
        tipoAfter: 'voz',
        texto: prefixText,
        ...(hasHeadOmission ? { accionOverride: 'puente_omision_flow' } : {}),
      });
    } else {
      anchors[0].tipoAfter = 'voz';
      anchors[0].texto = prefixText;
      if (hasHeadOmission) anchors[0].accionOverride = 'puente_omision_flow';
    }
    const cPrefEnd = Number(ciroWords[firstAnchorIdx - 1].end.toFixed(3));
    const fPrefEnd = Number(Math.min(fFirst - 0.02, flowClipStart + cPrefEnd).toFixed(3));
    if (!hasHeadOmission && cFirst - cPrefEnd >= 0.12 && fFirst - fPrefEnd >= 0.04 && fPrefEnd > anchors[anchors.length - 1].flow + 0.02) {
      anchors.push({
        ciro: cPrefEnd,
        flow: fPrefEnd,
        tipoAfter: 'pausa',
        texto: '',
      });
    }
    const prevBeforeFirst = anchors[anchors.length - 1];
    anchors.push({
      ciro: Number(Math.max(prevBeforeFirst.ciro + 0.02, cFirst).toFixed(3)),
      flow: Number(Math.max(prevBeforeFirst.flow + 0.02, fFirst).toFixed(3)),
      tipoAfter: 'voz',
      texto: '',
    });
  } else {
    const c0 = Math.max(0.02, Number(cFirst.toFixed(3)));
    const f0 = Number(Math.max(flowClipStart + 0.02, fFirst).toFixed(3));
    anchors.push({
      ciro: c0,
      flow: f0,
      tipoAfter: 'voz',
      texto: '',
    });
  }

  // 4. Paso 3: Sub-phrases (3-5 words or punctuation/real pause >= 0.12s) and bridges for Flow omissions
  let groupWords = [];
  let i = firstAnchorIdx;
  while (i <= lastAnchorIdx) {
    const cW = ciroWords[i];
    const fW = flowWords[i];
    groupWords.push(cW.word);

    if (i === lastAnchorIdx) break;

    if (isOmitted[i + 1]) {
      let omEnd = i + 1;
      while (omEnd + 1 <= lastAnchorIdx && isOmitted[omEnd + 1]) omEnd++;
      let nextAnc = omEnd + 1;
      while (nextAnc <= lastAnchorIdx && !isAnchor[nextAnc]) nextAnc++;

      const fBridgeTarget = Number(flowWords[nextAnc].start);
      const cBridgeTarget = Number(ciroWords[nextAnc].start);

      const cEnd = Number(cW.end.toFixed(3));
      const maxFlowBeforeBridge = isAnchor[nextAnc]
        ? Number((fBridgeTarget - 0.105).toFixed(3))
        : Number(fW.end.toFixed(3));
      const fEnd = Number(
        Math.max(anchors[anchors.length - 1].flow + 0.04, Math.min(fW.end, maxFlowBeforeBridge)).toFixed(3),
      );
      const lastA = anchors[anchors.length - 1];
      if (cEnd - lastA.ciro >= 0.20 && fEnd - lastA.flow >= 0.12) {
        lastA.texto = groupWords.join(' ');
        groupWords = [];
        anchors.push({ ciro: cEnd, flow: fEnd, tipoAfter: 'voz', texto: '' });
      }

      const bridgeWords = [...groupWords];
      for (let k = i + 1; k < nextAnc; k++) bridgeWords.push(ciroWords[k].word);
      groupWords = [];

      const bridgeStartA = anchors[anchors.length - 1];

      if (fBridgeTarget - bridgeStartA.flow < 0.095) {
        let extendIdx = nextAnc;
        while (extendIdx <= lastAnchorIdx) {
          bridgeWords.push(ciroWords[extendIdx].word);
          if (extendIdx === lastAnchorIdx) {
            break;
          }
          if (isAnchor[extendIdx] && /[.?!,;:]$/.test(ciroWords[extendIdx].word)) {
            break;
          }
          if (isAnchor[extendIdx] && flowWords[extendIdx].end - bridgeStartA.flow >= 0.14) {
            break;
          }
          extendIdx++;
        }
        const cExtEnd = Number(ciroWords[extendIdx].end.toFixed(3));
        const fExtEnd = Number(flowWords[extendIdx].end.toFixed(3));
        bridgeStartA.texto = bridgeWords.join(' ');
        bridgeStartA.accionOverride = 'puente_omision_flow';
        if (extendIdx < lastAnchorIdx) {
          const nextW = extendIdx + 1;
          const cGap = ciroWords[nextW].start - ciroWords[extendIdx].end;
          const fGap = flowWords[nextW].start - flowWords[extendIdx].end;
          if (cGap >= 0.12 && fGap >= 0.08 && isAnchor[nextW]) {
            anchors.push({ ciro: cExtEnd, flow: fExtEnd, tipoAfter: 'pausa', texto: '' });
            anchors.push({
              ciro: Number(ciroWords[nextW].start.toFixed(3)),
              flow: Number(flowWords[nextW].start.toFixed(3)),
              tipoAfter: 'voz',
              texto: '',
            });
          } else {
            anchors.push({ ciro: cExtEnd, flow: fExtEnd, tipoAfter: 'voz', texto: '' });
          }
        }
        i = extendIdx + 1;
        continue;
      } else {
        bridgeStartA.texto = bridgeWords.join(' ');
        bridgeStartA.accionOverride = 'puente_omision_flow';
        anchors.push({
          ciro: Number(cBridgeTarget.toFixed(3)),
          flow: Number(fBridgeTarget.toFixed(3)),
          tipoAfter: 'voz',
          texto: '',
        });
        i = nextAnc;
        continue;
      }
    }

    if (isAnchor[i]) {
      const hasPunct = /[.?!,;:]$/.test(cW.word);
      const nextW = ciroWords[i + 1];
      const nextF = flowWords[i + 1];
      const gapCiro = nextW ? nextW.start - cW.end : 0;
      const gapFlow = nextF ? nextF.start - fW.end : 0;
      const isRealPause =
        Boolean(isAnchor[i + 1]) &&
        ((hasPunct && (gapCiro >= 0.12 || gapFlow >= 0.12) && gapCiro >= 0.04 && gapFlow >= 0.04) ||
          (gapCiro >= 0.18 && gapFlow >= 0.03) ||
          (gapFlow >= 0.18 && gapCiro >= 0.02));

      if (isRealPause || (hasPunct && groupWords.length >= 2) || groupWords.length >= 4) {
        const cEnd = Number(cW.end.toFixed(3));
        const fEnd = Number(fW.end.toFixed(3));
        const lastA = anchors[anchors.length - 1];
        const minCiroSpan = isRealPause ? 0.18 : 0.35;
        const minFlowSpan = isRealPause ? 0.10 : 0.18;
        if (cEnd - lastA.ciro >= minCiroSpan && fEnd - lastA.flow >= minFlowSpan) {
          lastA.texto = groupWords.join(' ');
          groupWords = [];
          const hasPauseGap =
            isRealPause ||
            (Boolean(isAnchor[i + 1]) && (gapCiro >= 0.14 || gapFlow >= 0.14) && gapCiro >= 0.02 && gapFlow >= 0.02);
          if (hasPauseGap) {
            anchors.push({ ciro: cEnd, flow: fEnd, tipoAfter: 'pausa', texto: '' });
            anchors.push({
              ciro: Number(nextW.start.toFixed(3)),
              flow: Number(Math.max(fEnd + 0.03, nextF.start).toFixed(3)),
              tipoAfter: 'voz',
              texto: '',
            });
          } else {
            anchors.push({ ciro: cEnd, flow: fEnd, tipoAfter: 'voz', texto: '' });
          }
        }
      }
    }
    i++;
  }

  // Flush anchored groupWords up to lastAnchorIdx (do NOT glue trailing non-anchor/omitted words here)
  if (groupWords.length > 0 && anchors.length > 0) {
    const prevText = anchors[anchors.length - 1].texto;
    anchors[anchors.length - 1].texto = prevText
      ? `${prevText} ${groupWords.join(' ')}`
      : groupWords.join(' ');
    groupWords = [];
  }

  // 5. Paso 2: Handle trailing words [lastAnchorIdx+1..W-1] as explicit `voz` (with `puente_omision_flow` if omitted)
  // before starting `pausa_final` strictly after ciroWords[W-1].end!
  const cLastEnd = Number(ciroWords[lastAnchorIdx].end.toFixed(3));
  const fLastEnd = Number(flowWords[lastAnchorIdx].end.toFixed(3));
  let cSpeechEnd = cLastEnd;
  let fSpeechEnd = fLastEnd;

  if (lastAnchorIdx < W - 1) {
    const tailWords = ciroWords.slice(lastAnchorIdx + 1);
    const tailText = tailWords.map((w) => w.word).join(' ');
    const hasTailOmission = isOmitted.slice(lastAnchorIdx + 1).some(Boolean);

    const lastA = anchors[anchors.length - 1];
    if (cLastEnd - lastA.ciro >= 0.06 && fLastEnd - lastA.flow >= 0.04 && cLastEnd < ciroDurationSec - 0.02) {
      anchors.push({
        ciro: cLastEnd,
        flow: fLastEnd,
        tipoAfter: 'voz',
        texto: tailText,
        ...(hasTailOmission ? { accionOverride: 'puente_omision_flow' } : {}),
      });
    } else if (!lastA.texto) {
      lastA.tipoAfter = 'voz';
      lastA.texto = tailText;
      if (hasTailOmission) lastA.accionOverride = 'puente_omision_flow';
    } else {
      const cStep = Math.max(lastA.ciro + 0.04, cLastEnd);
      const fStep = Math.max(lastA.flow + 0.02, fLastEnd);
      if (cStep < ciroDurationSec - 0.02) {
        anchors.push({
          ciro: Number(cStep.toFixed(3)),
          flow: Number(fStep.toFixed(3)),
          tipoAfter: 'voz',
          texto: tailText,
          ...(hasTailOmission ? { accionOverride: 'puente_omision_flow' } : {}),
        });
      } else {
        // Tail starts within 20ms of clip end: absorb into lastA without creating a zero-width or backward anchor
        lastA.tipoAfter = 'voz';
        lastA.texto = `${lastA.texto} ${tailText}`.trim();
        if (hasTailOmission) lastA.accionOverride = 'puente_omision_flow';
      }
    }

    const tailAnchor = anchors[anchors.length - 1];
    const rawTailCiroEnd = Number(ciroWords[W - 1].end.toFixed(3));
    const rawTailFlowEnd = Number(flowWords[W - 1].end.toFixed(3));
    cSpeechEnd = Number(
      Math.min(ciroDurationSec - 0.02, Math.max(tailAnchor.ciro + 0.04, rawTailCiroEnd)).toFixed(3),
    );
    const maxUsableFlowEnd = Math.max(tailAnchor.flow + 0.04, flowDurationSec - 0.02);
    fSpeechEnd = Number(
      Math.min(maxUsableFlowEnd, Math.max(tailAnchor.flow + 0.04, rawTailFlowEnd)).toFixed(3),
    );

    if (cSpeechEnd > tailAnchor.ciro + 0.02 && ciroDurationSec - cSpeechEnd >= 0.04 && flowDurationSec - fSpeechEnd >= 0.02) {
      anchors.push({
        ciro: cSpeechEnd,
        flow: fSpeechEnd,
        tipoAfter: 'pausa_final',
        texto: '',
      });
    }
  } else {
    const lastA = anchors[anchors.length - 1];
    if (cLastEnd - lastA.ciro >= 0.12 && fLastEnd - lastA.flow >= 0.06) {
      anchors.push({
        ciro: cLastEnd,
        flow: fLastEnd,
        tipoAfter: 'pausa_final',
        texto: '',
      });
    } else if (!lastA.texto && lastA.accionOverride !== 'puente_omision_flow') {
      lastA.tipoAfter = 'pausa_final';
    } else if (
      cLastEnd > lastA.ciro + 0.02 &&
      ciroDurationSec - cLastEnd >= 0.04 &&
      flowDurationSec - Math.max(lastA.flow + 0.02, fLastEnd) >= 0.02
    ) {
      anchors.push({
        ciro: cLastEnd,
        flow: Number(Math.max(lastA.flow + 0.02, fLastEnd).toFixed(3)),
        tipoAfter: 'pausa_final',
        texto: '',
      });
    }
  }

  const tailStartA = anchors[anchors.length - 1];
  const remCiro = Math.max(0.02, ciroDurationSec - tailStartA.ciro);
  const remFlow = Math.max(0.02, flowDurationSec - tailStartA.flow);
  const flowClipEnd = remFlow > remCiro
    ? Number(Math.min(flowDurationSec, tailStartA.flow + remCiro).toFixed(3))
    : Number(Math.max(tailStartA.flow + 0.02, flowDurationSec).toFixed(3));

  anchors.push({
    ciro: Number(ciroDurationSec.toFixed(3)),
    flow: flowClipEnd,
    tipoAfter: 'fin',
    texto: '',
  });

  // 5a. Collapse micro-pauses (< 0.08s) into adjacent `voz` segment to avoid 1-frame micro-stutters
  for (let k = anchors.length - 2; k >= 1; k--) {
    const a0 = anchors[k];
    const a1 = anchors[k + 1];
    const prevA = anchors[k - 1];
    if (
      a0.tipoAfter === 'pausa' &&
      !a0.texto &&
      prevA.tipoAfter === 'voz' &&
      prevA.accionOverride !== 'puente_omision_flow' &&
      a1.ciro - a0.ciro < MICRO_PAUSE_COLLAPSE_SEC
    ) {
      anchors.splice(k, 1);
    }
  }

  // 5b. Smooth extreme pause speeds (> 1.85x or < 0.35x) including pausa_inicial & pausa_final
  for (let k = 0; k < anchors.length - 1; k++) {
    const a0 = anchors[k];
    const a1 = anchors[k + 1];
    if (!a0.tipoAfter.includes('pausa')) continue;
    const dFlow = Math.max(0.02, a1.flow - a0.flow);
    const dCiro = Math.max(0.02, a1.ciro - a0.ciro);
    const speed = dFlow / dCiro;

    if (a0.tipoAfter === 'pausa' && k >= 1 && k + 2 < anchors.length) {
      const prevA = anchors[k - 1];
      const nextA = anchors[k + 2];
      if (speed > 1.85) {
        const targetFlowSpan = Math.max(0.06, dCiro * 1.72);
        const excess = Math.max(0, dFlow - targetFlowSpan);
        const maxShiftLeft = Math.min(0.22, Math.max(0, (a0.flow - prevA.flow) * 0.40));
        const maxShiftRight = Math.min(0.22, Math.max(0, (nextA.flow - a1.flow) * 0.40));
        const shiftLeft = Math.min(maxShiftLeft, excess * 0.5);
        const shiftRight = Math.min(maxShiftRight, excess - shiftLeft);
        const remShiftLeft = Math.min(maxShiftLeft - shiftLeft, Math.max(0, excess - shiftLeft - shiftRight));
        const finalShiftLeft = shiftLeft + remShiftLeft;
        if (a1.flow - shiftRight - (a0.flow + finalShiftLeft) >= 0.05) {
          a0.flow = Number((a0.flow + finalShiftLeft).toFixed(3));
          a1.flow = Number((a1.flow - shiftRight).toFixed(3));
        }
      } else if (speed < 0.35) {
        const targetFlowSpan = Math.max(0.08, dCiro * 0.45);
        const deficit = Math.max(0, targetFlowSpan - dFlow);
        const maxExpandLeft = Math.min(0.10, Math.max(0, (a0.flow - prevA.flow) * 0.25));
        const maxExpandRight = Math.min(0.10, Math.max(0, (nextA.flow - a1.flow) * 0.25));
        const expandLeft = Math.min(maxExpandLeft, deficit * 0.5);
        const expandRight = Math.min(maxExpandRight, deficit - expandLeft);
        if (a0.flow - expandLeft > prevA.flow + 0.08 && a1.flow + expandRight < nextA.flow - 0.08) {
          a0.flow = Number((a0.flow - expandLeft).toFixed(3));
          a1.flow = Number((a1.flow + expandRight).toFixed(3));
        }
      }
    } else if (a0.tipoAfter === 'pausa_inicial' && k === 0 && anchors.length >= 3) {
      const nextA = anchors[2];
      if (a1.accionOverride === 'puente_omision_flow') continue;
      if (speed > 1.85) {
        const targetFlowSpan = Math.max(0.04, dCiro * 1.72);
        const shift = Math.min(MAX_SMOOTH_SHIFT_SEC, Math.max(0, dFlow - targetFlowSpan));
        if (a1.flow - shift > a0.flow + 0.02) {
          a1.flow = Number((a1.flow - shift).toFixed(3));
        }
      } else if (speed < 0.35) {
        const targetFlowSpan = Math.max(0.05, dCiro * 0.45);
        const shift = Math.min(MAX_SMOOTH_SHIFT_SEC, Math.max(0, targetFlowSpan - dFlow));
        if (a1.flow + shift < nextA.flow - 0.08) {
          a1.flow = Number((a1.flow + shift).toFixed(3));
        }
      }
    } else if (a0.tipoAfter === 'pausa_final' && k >= 1 && k === anchors.length - 2) {
      const prevA = anchors[k - 1];
      if (prevA.accionOverride === 'puente_omision_flow') continue;
      if (speed > 1.85) {
        const targetFlowSpan = Math.max(0.04, dCiro * 1.72);
        const shift = Math.min(MAX_SMOOTH_SHIFT_SEC, Math.max(0, dFlow - targetFlowSpan));
        if (a1.flow - (a0.flow + shift) >= 0.02 && a0.flow + shift < a1.flow - 0.02) {
          a0.flow = Number((a0.flow + shift).toFixed(3));
        }
      } else if (speed < 0.35) {
        const targetFlowSpan = Math.max(0.06, dCiro * 0.45);
        const deficit = Math.max(0, targetFlowSpan - dFlow);
        const expandRight = Math.min(deficit, Math.max(0, flowDurationSec - a1.flow));
        if (expandRight > 0.005) {
          a1.flow = Number(Math.min(flowDurationSec, a1.flow + expandRight).toFixed(3));
        }
        const remDeficit = Math.max(0, targetFlowSpan - (a1.flow - a0.flow));
        const shiftLeft = Math.min(MAX_SMOOTH_SHIFT_SEC, remDeficit, Math.max(0, (a0.flow - prevA.flow) * 0.25));
        if (shiftLeft > 0.005 && a0.flow - shiftLeft > prevA.flow + 0.08) {
          a0.flow = Number((a0.flow - shiftLeft).toFixed(3));
        }
      }
    }
  }

  // 5c. Smooth sharp speed jumps |v_k - v_{k-1}| > 0.40 between consecutive `voz` segments within ±42ms (<= 1 frame @ 24fps)
  for (let k = 1; k < anchors.length - 1; k++) {
    const prevA = anchors[k - 1];
    const midA = anchors[k];
    const nextA = anchors[k + 1];
    if (
      prevA.tipoAfter !== 'voz' ||
      midA.tipoAfter !== 'voz' ||
      prevA.accionOverride === 'puente_omision_flow' ||
      midA.accionOverride === 'puente_omision_flow'
    ) {
      continue;
    }
    const dC1 = Math.max(0.02, midA.ciro - prevA.ciro);
    const dF1 = Math.max(0.02, midA.flow - prevA.flow);
    const dC2 = Math.max(0.02, nextA.ciro - midA.ciro);
    const dF2 = Math.max(0.02, nextA.flow - midA.flow);
    const v1 = dF1 / dC1;
    const v2 = dF2 / dC2;
    if (Math.abs(v2 - v1) <= SPEED_JUMP_THRESHOLD) continue;

    const targetFlow = prevA.flow + (nextA.flow - prevA.flow) * (dC1 / (dC1 + dC2));
    const rawDelta = targetFlow - midA.flow;
    const clampedDelta = Math.max(-MAX_SMOOTH_SHIFT_SEC, Math.min(MAX_SMOOTH_SHIFT_SEC, rawDelta));
    const candFlow = Number((midA.flow + clampedDelta).toFixed(3));
    if (candFlow >= prevA.flow + 0.04 && candFlow <= nextA.flow - 0.04) {
      midA.flow = candFlow;
    }
  }

  // 6. Build segments and speeds
  const segmentosVideo = [];
  for (let k = 0; k < anchors.length - 1; k++) {
    const a0 = anchors[k];
    const a1 = anchors[k + 1];
    const dFlow = Math.max(0.02, a1.flow - a0.flow);
    const dCiro = Math.max(0.02, a1.ciro - a0.ciro);
    const speed = Number((dFlow / dCiro).toFixed(3));
    let accion = a0.accionOverride || 'mantener_1x';
    if (!a0.accionOverride) {
      if (speed > 1.04) accion = a0.tipoAfter.includes('pausa') ? 'comprimir_pausa' : 'acelerar_suave';
      else if (speed < 0.96) accion = a0.tipoAfter.includes('pausa') ? 'expandir_pausa' : 'ralentizar_suave';
    }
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

  // 7. Build synchronized word table + honest lip-sync metrics
  const palabrasSincronizadas = ciroWords.map((cW, idx) => {
    const fW = flowWords[idx];
    const cStart = Number(cW.start.toFixed(3));
    const cEnd = Number(cW.end.toFixed(3));
    const fStart = Number(fW.start.toFixed(2));
    const fEnd = Number(Math.max(fStart + 0.04, fW.end).toFixed(2));
    const driftMs = Math.round((cStart - fStart) * 1000);
    return {
      palabra: cW.word,
      flow_seg: [fStart, fEnd],
      ciro_seg: [cStart, cEnd],
      desfase_corregido_ms: driftMs,
    };
  });

  const maxDriftMs = palabrasSincronizadas.reduce(
    (max, w) => Math.max(max, Math.abs(w.desfase_corregido_ms)),
    Math.round(Math.abs(cFirst - fFirst) * 1000),
  );

  // Measure actual residual anchor lip-sync error (mean absolute ms error across valid anchor words)
  let residualSumMs = 0;
  let residualCount = 0;
  for (let idx = 0; idx < W; idx++) {
    if (!isAnchor[idx]) continue;
    const mappedFlow = evaluatePiecewiseFlowForCiro(segmentosVideo, ciroWords[idx].start);
    residualSumMs += Math.abs(mappedFlow - flowWords[idx].start) * 1000;
    residualCount++;
  }
  const errorResidualAnclasMs = residualCount > 0 ? Math.round(residualSumMs / residualCount) : 0;

  let maxSpeedJump = 0;
  for (let k = 1; k < segmentosVideo.length; k++) {
    const prev = segmentosVideo[k - 1];
    const cur = segmentosVideo[k];
    if (prev.tipo === 'voz' && cur.tipo === 'voz') {
      const jump = Math.abs(cur.velocidad_video - prev.velocidad_video);
      if (jump > maxSpeedJump) maxSpeedJump = jump;
    }
  }
  const ratioAnclasValidas = Number((anchorCount / Math.max(1, W)).toFixed(3));

  let weightedDevSum = 0;
  let weightedSpeedSum = 0;
  let voiceWeightTotal = 0;
  for (const seg of segmentosVideo) {
    const dur = Math.max(0.05, seg._c1 - seg._c0);
    const w = seg.tipo === 'voz' ? (seg.accion === 'puente_omision_flow' ? dur * 0.6 : dur * 1.5) : dur * 0.35;
    weightedDevSum += Math.abs(seg.velocidad_video - 1.0) * w;
    weightedSpeedSum += seg.velocidad_video * w;
    voiceWeightTotal += w;
  }
  const avgSpeedDev = voiceWeightTotal > 0 ? weightedDevSum / voiceWeightTotal : 0;
  const avgVoiceSpeed = Number((voiceWeightTotal > 0 ? weightedSpeedSum / voiceWeightTotal : 1.0).toFixed(2));
  const fluidezPct = Math.round(Math.max(58, Math.min(99, 100 - avgSpeedDev * 92)));

  const setptsExpr = buildSetptsExpression(segmentosVideo, ciroDurationSec);
  const cleanSegmentos = segmentosVideo.map(({ _f0, _f1, _c0, _c1, ...rest }) => rest);

  const inicioCiro = Number(ciroWords[0].start.toFixed(3));
  const inicioFlow = Number(fFirst.toFixed(2));

  const omisionesFlowDetectadas = [];
  let omIdx = 0;
  while (omIdx < W) {
    if (!isOmitted[omIdx]) {
      omIdx++;
      continue;
    }
    const runStart = omIdx;
    while (omIdx + 1 < W && isOmitted[omIdx + 1]) {
      omIdx++;
    }
    const runEnd = omIdx;
    const omittedSlice = ciroWords.slice(runStart, runEnd + 1);
    omisionesFlowDetectadas.push({
      texto: omittedSlice.map((w) => w.word).join(' '),
      ciro_rango_seg: [
        Number(omittedSlice[0].start.toFixed(2)),
        Number(Math.max(omittedSlice[0].start + 0.04, omittedSlice[omittedSlice.length - 1].end).toFixed(2)),
      ],
      indices_palabra: [runStart, runEnd],
    });
    omIdx++;
  }

  const observedWords = ciroWords.filter((_, idx) => !isOmitted[idx]).map((w) => w.word);
  const resolvedFlowTranscript =
    String(flowTranscript || '').trim() ||
    (omisionesFlowDetectadas.length > 0
      ? observedWords.join(' ')
      : String(aligned?.observedFlowTranscript || '').trim()) ||
    observedWords.join(' ') ||
    copyText;

  const retimingJson = {
    version_formato: 'flow-retiming-1',
    escena: escenaNum || 1,
    duracion_objetivo_seg: Number(ciroDurationSec.toFixed(2)),
    duracion_flow_original_seg: Number(flowDurationSec.toFixed(2)),
    fps: flowFps,
    copy: copyText,
    transcripcion_flow_detectada: resolvedFlowTranscript,
    omisiones_flow_detectadas: omisionesFlowDetectadas,
    resumen_sincronizacion: {
      metodo_alineacion: 'wav2vec2_ctc',
      inicio_voz_flow_seg: inicioFlow,
      inicio_voz_ciro_seg: inicioCiro,
      fin_voz_flow_seg: Number(fSpeechEnd.toFixed(2)),
      fin_voz_ciro_seg: Number((targetWords?.at(-1).end ?? cSpeechEnd).toFixed(3)),
      desfase_maximo_corregido_ms: maxDriftMs,
      desfase_inicial_max_ms: maxDriftMs,
      error_residual_anclas_ms: errorResidualAnclasMs,
      max_salto_velocidad: Number(maxSpeedJump.toFixed(3)),
      ratio_anclas_validas: ratioAnclasValidas,
      ...(flowAudioMuted ? { flow_audio_mudo: true } : {}),
      velocidad_media_video: avgVoiceSpeed,
      indice_fluidez_pct: fluidezPct,
      audio_ciro_modificado: false,
    },
    segmentos_video: cleanSegmentos,
    palabras_sincronizadas: palabrasSincronizadas,
  };

  return {
    retimingJson,
    setptsExpr,
  };
}

function extractUpstreamCoverageWindowsFromRetiming({ sceneIndex, sceneStartMs = 0, retimingJson }) {
  const mandatoryVisualCoverageWindows = [];
  const naturalPauseWindows = [];
  if (!retimingJson || !Array.isArray(retimingJson.segmentos_video)) {
    return { mandatoryVisualCoverageWindows, naturalPauseWindows };
  }
  const resolvedScene = Number(sceneIndex || retimingJson.escena || 1);
  const offsetMs = Math.max(0, Math.round(Number(sceneStartMs || 0)));

  for (const seg of retimingJson.segmentos_video) {
    const c0 = Number(seg?.ciro_rango_seg?.[0] ?? 0);
    const c1 = Number(seg?.ciro_rango_seg?.[1] ?? 0);
    const durMs = Math.round((c1 - c0) * 1000);
    if (!Number.isFinite(durMs) || durMs <= 0) continue;

    const vel = Number(seg?.velocidad_video ?? 1);
    const tipo = String(seg?.tipo || '');
    const accion = String(seg?.accion || '');
    const startMs = offsetMs + Math.round(c0 * 1000);
    const endMs = offsetMs + Math.round(c1 * 1000);

    let reason = null;
    if (accion === 'puente_omision_flow') {
      reason = 'puente_omision_flow';
    } else if (tipo === 'voz' && (vel < 0.48 || vel > 1.55) && durMs >= 380) {
      reason = vel < 0.48 ? 'presenter_slow_motion' : 'presenter_hyper_warp';
    } else if (tipo.includes('pausa') && vel < 0.35 && durMs >= 450) {
      reason = 'pause_extreme_freeze';
    }

    if (reason) {
      mandatoryVisualCoverageWindows.push({
        sceneIndex: resolvedScene,
        startMs,
        endMs,
        durationMs: durMs,
        localRangeSec: [Number(c0.toFixed(2)), Number(c1.toFixed(2))],
        velocidadVideo: vel,
        reason,
        text: String(seg?.texto || ''),
      });
    }

    if (tipo.includes('pausa') && durMs >= 160) {
      naturalPauseWindows.push({
        sceneIndex: resolvedScene,
        startMs,
        endMs,
        durationMs: durMs,
        pauseType: tipo,
      });
    }
  }

  // Backup guard: ensure every detected Flow omission range is covered even if not emitted as a segment override
  const omissions = Array.isArray(retimingJson.omisiones_flow_detectadas)
    ? retimingJson.omisiones_flow_detectadas
    : [];
  for (const om of omissions) {
    const o0 = Number(om?.ciro_rango_seg?.[0]);
    const o1 = Number(om?.ciro_rango_seg?.[1]);
    if (!Number.isFinite(o0) || !Number.isFinite(o1) || !(o1 > o0)) continue;
    const omStartMs = offsetMs + Math.round(o0 * 1000);
    const omEndMs = offsetMs + Math.round(o1 * 1000);
    const omDurMs = omEndMs - omStartMs;
    if (omDurMs <= 0) continue;
    const coveredByBridge = mandatoryVisualCoverageWindows.some((w) => {
      if (w.reason !== 'puente_omision_flow') return false;
      const overlap = Math.min(w.endMs, omEndMs) - Math.max(w.startMs, omStartMs);
      return overlap >= Math.min(omDurMs * 0.5, 40);
    });
    if (!coveredByBridge) {
      mandatoryVisualCoverageWindows.push({
        sceneIndex: resolvedScene,
        startMs: omStartMs,
        endMs: omEndMs,
        durationMs: omDurMs,
        localRangeSec: [Number(o0.toFixed(2)), Number(o1.toFixed(2))],
        velocidadVideo: 1,
        reason: 'puente_omision_flow',
        text: String(om?.texto || ''),
      });
    }
  }

  // Low phonetic confidence guard (DTW fallback, <50% valid anchors, or mute Flow audio)
  const resumen = retimingJson.resumen_sincronizacion || {};
  const isLowConfidence =
    resumen.metodo_alineacion === 'dtw_fallback' ||
    (typeof resumen.ratio_anclas_validas === 'number' && Number.isFinite(resumen.ratio_anclas_validas) && resumen.ratio_anclas_validas < 0.50) ||
    resumen.flow_audio_mudo === true;
  if (isLowConfidence) {
    const sceneDurMs = Math.round(Number(retimingJson.duracion_objetivo_seg || 0) * 1000);
    if (sceneDurMs > 0) {
      mandatoryVisualCoverageWindows.push({
        sceneIndex: resolvedScene,
        startMs: offsetMs,
        endMs: offsetMs + sceneDurMs,
        durationMs: sceneDurMs,
        localRangeSec: [0, Number(Number(retimingJson.duracion_objetivo_seg || 0).toFixed(2))],
        velocidadVideo: Number(resumen.velocidad_media_video || 1),
        reason: 'low_phonetic_confidence',
        text: String(retimingJson.copy || ''),
      });
    }
  }

  return {
    mandatoryVisualCoverageWindows,
    naturalPauseWindows,
  };
}

module.exports = {
  measurePeakAbs,
  measureSpeechBounds,
  refineAlignedWordsFromSegments,
  alignDualPhoneticWords,
  alignDualPhoneticWordsAsync,
  buildSetptsExpression,
  buildPhoneticRetimingPlan,
  extractUpstreamCoverageWindowsFromRetiming,
};
