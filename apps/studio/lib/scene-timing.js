'use strict';

const SAMPLE_RATE = 24000;
const ALLOWED_SECONDS = Object.freeze([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
const FLOW_MIN_SCENE_SECONDS = 4;
const FLOW_INTEGER_ALLOWED_SECONDS = Object.freeze([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
const LEGACY_ALLOWED_SECONDS = Object.freeze([4, 6, 8, 10]);
const MIN_SCENE_SECONDS = 3;
const PREFERRED_LONG_MIN_SECONDS = 10;
const FLOW_SAFE_MIN_SECONDS = 6;
const FLOW_SAFE_MAX_SECONDS = 11;
const FLOW_HARD_PACK_MAX_SECONDS = 11.2;
const FLOW_SOFT_PACK_MAX_SECONDS = 12;
const FLOW_SOFT_MAX_SYLLABLES = 70;
const FLOW_HARD_MAX_SYLLABLES = 74;
const FLOW_CUSHION_MIN_SECONDS = 2.0;
const FLOW_CUSHION_MAX_SLACK_SECONDS = 0.2;
const FLOW_TARGET_SYLLABLES_PER_SEC = 5.9;
const FLOW_NATURAL_VOICE_TAIL_SECONDS = 0.20;
const MAX_SCENE_SECONDS = 15;
const MAX_TAIL_SECONDS = 0.5;
const IDEAL_TAIL_SECONDS = 0.25;
const MIN_FLOW_TAIL_SECONDS = 0.04;
const IDEAL_MAX_PACK_SECONDS = MAX_SCENE_SECONDS - IDEAL_TAIL_SECONDS;
const PRE_PROTECT_SECONDS = 0.035;
const POST_PROTECT_SECONDS = 0.025;
const DURATION_PROFILES = Object.freeze({
  'flow-int-4-15-v7': FLOW_INTEGER_ALLOWED_SECONDS,
  'flow-8-11-v5': ALLOWED_SECONDS,
  'flow-max-15-v4': ALLOWED_SECONDS,
  'flow-3-15-v3': ALLOWED_SECONDS,
  'legacy-4-6-8-10-v1': LEGACY_ALLOWED_SECONDS,
});

const SPANISH_SPECIAL_SYLLABLES = Object.freeze({
  '6.1': { syllables: 4, weight: 10.5 }, // "seis punto uno"
  '5.6': { syllables: 4, weight: 11.0 }, // "cinco punto seis"
  '50%': { syllables: 6, weight: 15.0 }, // "cincuenta por ciento"
  '6': { syllables: 1, weight: 3.5 }, // "seis"
  ia: { syllables: 2, weight: 5.5 }, // "i a"
  ai: { syllables: 2, weight: 5.5 }, // "e i" / "a i"
  gpt: { syllables: 3, weight: 8.0 }, // "ge pe te"
  chatgpt: { syllables: 4, weight: 10.5 }, // "chat ge pe te"
  openai: { syllables: 4, weight: 9.0 }, // "o pen e i"
  gemini: { syllables: 3, weight: 7.5 }, // "ge mi ni"
  api: { syllables: 2, weight: 5.0 }, // "a pi"
  php: { syllables: 3, weight: 8.5 }, // "pe hache pe"
  tiktok: { syllables: 2, weight: 5.5 },
  whatsapp: { syllables: 2, weight: 6.0 },
  youtube: { syllables: 2, weight: 5.5 },
  iphone: { syllables: 2, weight: 5.5 },
});

function countSpanishWordSyllables(rawToken) {
  const clean = String(rawToken || '')
    .replace(/^[¿?¡!.,;:()"'«»“”‘’[\]{}—–-]+|[¿?¡!.,;:()"'«»“”‘’[\]{}—–-]+$/g, '')
    .trim();
  const lower = clean.toLowerCase();
  if (!lower) return 1;
  if (SPANISH_SPECIAL_SYLLABLES[lower]) return SPANISH_SPECIAL_SYLLABLES[lower].syllables;
  if (lower === 'y') return 1;

  // Strip silent 'u' in Spanish qu/gu before e/i (preserving 'gü' diaeresis)
  const phonetic = lower
    .replace(/qu(?=[eéií])/g, 'q')
    .replace(/gu(?=[eéií])/g, 'g')
    .replace(/([a-záéíóúü])y$/g, '$1i')
    .replace(/^y(?=[bcdfghjklmnñpqrstvwxz])/g, 'i');

  const clusters = phonetic.match(/[aeiouáéíóúü]+/g);
  if (!clusters) return Math.max(1, Math.ceil(lower.length / 3));

  const isStrong = (ch) => 'aáeéoó'.includes(ch);
  const isAccentedWeak = (ch) => 'íú'.includes(ch);

  let total = 0;
  for (const cluster of clusters) {
    let nuclei = 1;
    for (let k = 1; k < cluster.length; k++) {
      const prev = cluster[k - 1];
      const curr = cluster[k];
      const hiatus =
        (isStrong(prev) && isStrong(curr)) ||
        (isStrong(prev) && isAccentedWeak(curr)) ||
        (isAccentedWeak(prev) && isStrong(curr)) ||
        (prev === curr);
      if (hiatus) nuclei += 1;
    }
    total += nuclei;
  }
  return Math.max(1, total);
}

function countSpanishSyllables(text) {
  const tokens = String(text || '')
    .replace(/<[^>]+>/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let total = 0;
  for (const tok of tokens) {
    total += countSpanishWordSyllables(tok);
  }
  return total;
}

function computeFlowRequestDurationSec({
  speechEndSec = null,
  durationSec = null,
  syllablesCount = null,
  copy = '',
  cushionSeconds = null,
  allowedSeconds,
} = {}) {
  const allowed = resolveAllowedSeconds({ allowedSeconds });
  const minAllowed = allowed[0] || MIN_SCENE_SECONDS;
  const maxAllowed = allowed[allowed.length - 1] || MAX_SCENE_SECONDS;
  const baseSpeech =
    Number.isFinite(Number(speechEndSec)) && Number(speechEndSec) > 0
      ? Number(speechEndSec)
      : Math.max(1, Number(durationSec) || 8);
  const syl =
    Number.isFinite(Number(syllablesCount)) && Number(syllablesCount) > 0
      ? Number(syllablesCount)
      : countSpanishSyllables(copy);
  const effectiveCushion =
    Number.isFinite(Number(cushionSeconds)) && Number(cushionSeconds) > 0
      ? Number(cushionSeconds)
      : FLOW_CUSHION_MIN_SECONDS;
  const sylFloor = syl > 0 ? syl / FLOW_TARGET_SYLLABLES_PER_SEC + 0.6 : baseSpeech + effectiveCushion;
  const rawTarget = Math.min(
    baseSpeech + effectiveCushion + FLOW_CUSHION_MAX_SLACK_SECONDS,
    Math.max(baseSpeech + effectiveCushion, sylFloor),
  );
  const intTarget = Math.max(minAllowed, Math.min(maxAllowed, Math.round(rawTarget)));
  return allowed.find((s) => s >= intTarget) || maxAllowed;
}

function resolveAllowedSeconds(options = {}) {
  if (Array.isArray(options)) return options;
  if (Array.isArray(options?.allowedSeconds) && options.allowedSeconds.length) return options.allowedSeconds;
  if (options?.policyVersion && DURATION_PROFILES[options.policyVersion]) return DURATION_PROFILES[options.policyVersion];
  if (
    options?.durationProfileId === 'flow_omni_4_15_int_v1' ||
    options?.packingMode === 'continuous-flow-int-4-15' ||
    options?.policyId === 'continuous-flow-int-4-15' ||
    options?.mode === 'continuous-flow-int-4-15'
  ) {
    return FLOW_INTEGER_ALLOWED_SECONDS;
  }
  if (options?.durationProfileId === 'legacy_even_4_10') return LEGACY_ALLOWED_SECONDS;
  return ALLOWED_SECONDS;
}

// Two-stage contiguous speech activity boundary detector:
// 1) Locates voiced syllable nuclei above coreThreshold (~2.5% of peak / >= baseThreshold),
//    ignoring isolated 10 ms clicks and neural TTS vocoder noise floor (-55 to -80 dBFS).
// 2) Extends contiguously outward (allowing <= 50 ms plosive closure dips) down to
//    tailThreshold (~1.2% of peak / 0.9 * baseThreshold) to preserve unvoiced consonants,
//    refines onset/offset to 1 ms (24-sample) precision, and adds 35 ms pre / 25 ms post
//    protective margins.
function measureActivity(samples, sampleRate = SAMPLE_RATE, baseThreshold = 0.0025) {
  if (!samples || !samples.length) return { valid: false, reason: 'audio_empty' };
  const frameSize = Math.max(1, Math.round(sampleRate * 0.01));
  const energies = [];
  let peak = 0;
  for (let start = 0; start < samples.length; start += frameSize) {
    const end = Math.min(samples.length, start + frameSize);
    let sum = 0;
    for (let i = start; i < end; i++) {
      if (!Number.isFinite(samples[i])) return { valid: false, reason: 'audio_non_finite' };
      sum += samples[i] * samples[i];
    }
    const rms = Math.sqrt(sum / (end - start));
    energies.push(rms);
    peak = Math.max(peak, rms);
  }
  // Below one PCM16 quantization step there is no reliable deliverable signal.
  if (peak < 1 / 32768) return { valid: false, reason: 'audio_silent' };
  const coreThreshold = peak < baseThreshold
    ? Math.max(1 / 65536, Math.min(baseThreshold, peak * 0.25))
    : Math.max(baseThreshold * 2, Math.min(0.006, peak * 0.015));
  const tailThreshold = peak < baseThreshold
    ? Math.max(1 / 65536, Math.min(baseThreshold * 0.8, peak * 0.1))
    : Math.max(0.0020, Math.min(baseThreshold, peak * 0.006));
  const n = energies.length;
  const isCoreFrame = (i) =>
    energies[i] >= coreThreshold &&
    (n < 5 ||
      (i > 0 && energies[i - 1] >= tailThreshold) ||
      (i + 1 < n && energies[i + 1] >= tailThreshold));
  let firstCore = energies.findIndex((_, i) => isCoreFrame(i));
  if (firstCore < 0) firstCore = energies.findIndex((rms) => rms >= coreThreshold);
  let lastCore = n - 1;
  while (lastCore >= firstCore && !isCoreFrame(lastCore)) lastCore--;
  if (lastCore < firstCore) {
    lastCore = n - 1;
    while (lastCore >= firstCore && energies[lastCore] < coreThreshold) lastCore--;
  }
  if (firstCore < 0 || lastCore < firstCore) return { valid: false, reason: 'audio_silent' };

  const maxGapFrames = 5; // 50 ms max plosive closure gap
  let firstFrame = firstCore;
  let gap = 0;
  for (let f = firstCore - 1; f >= 0; f--) {
    if (energies[f] >= tailThreshold) {
      firstFrame = f;
      gap = 0;
    } else if (++gap > maxGapFrames) {
      break;
    }
  }
  let lastFrame = lastCore;
  gap = 0;
  for (let f = lastCore + 1; f < n; f++) {
    if (energies[f] >= tailThreshold) {
      lastFrame = f;
      gap = 0;
    } else if (++gap > maxGapFrames) {
      break;
    }
  }

  const subFrameSize = Math.max(1, Math.round(sampleRate * 0.001));
  const subThreshold = tailThreshold * 0.7;
  const subFrameRms = (s0, s1) => {
    let sum = 0;
    for (let i = s0; i < s1; i++) sum += samples[i] * samples[i];
    return Math.sqrt(sum / Math.max(1, s1 - s0));
  };

  let activityStartSample = firstFrame * frameSize;
  const firstFrameEnd = Math.min(samples.length, (firstFrame + 1) * frameSize);
  for (let s = activityStartSample; s < firstFrameEnd; s += subFrameSize) {
    if (subFrameRms(s, Math.min(firstFrameEnd, s + subFrameSize)) >= subThreshold) {
      activityStartSample = s;
      break;
    }
  }
  if (activityStartSample === firstFrame * frameSize && firstFrame > 0) {
    const prevFrameStart = (firstFrame - 1) * frameSize;
    for (let s = activityStartSample; s > prevFrameStart; s -= subFrameSize) {
      const s0 = Math.max(prevFrameStart, s - subFrameSize);
      if (subFrameRms(s0, s) >= subThreshold) activityStartSample = s0;
      else break;
    }
  }

  let activityEndSample = Math.min(samples.length, (lastFrame + 1) * frameSize);
  const lastFrameStart = lastFrame * frameSize;
  for (let s = activityEndSample; s > lastFrameStart; s -= subFrameSize) {
    const s0 = Math.max(lastFrameStart, s - subFrameSize);
    if (subFrameRms(s0, s) >= subThreshold) {
      activityEndSample = s;
      break;
    }
  }
  if (activityEndSample === Math.min(samples.length, (lastFrame + 1) * frameSize) && lastFrame + 1 < n) {
    const nextFrameEnd = Math.min(samples.length, (lastFrame + 2) * frameSize);
    for (let s = activityEndSample; s < nextFrameEnd; s += subFrameSize) {
      const s1 = Math.min(nextFrameEnd, s + subFrameSize);
      if (subFrameRms(s, s1) >= subThreshold) activityEndSample = s1;
      else break;
    }
  }

  const preProtect = Math.round(PRE_PROTECT_SECONDS * sampleRate);
  const postProtect = Math.round(POST_PROTECT_SECONDS * sampleRate);
  return {
    valid: true,
    activityStartSample,
    activityEndSample,
    startSample: Math.max(0, activityStartSample - preProtect),
    endSample: Math.min(samples.length, activityEndSample + postProtect),
    threshold: tailThreshold,
    coreThreshold,
    method: 'contiguous_vocal_core_and_consonant_envelope_10ms',
  };
}

function trimExterior(samples, sampleRate = SAMPLE_RATE, threshold) {
  const bounds = measureActivity(samples, sampleRate, threshold);
  if (!bounds.valid) return { ...bounds, samples: new Float32Array(0) };
  const trimmedSamples = samples.slice(bounds.startSample, bounds.endSample);
  const activityStartSample = bounds.activityStartSample - bounds.startSample;
  const activityEndSample = bounds.activityEndSample - bounds.startSample;
  return {
    ...bounds,
    samples: trimmedSamples,
    activityStartSample,
    activityEndSample,
    protectedSamples: trimmedSamples.length,
    startSeconds: activityStartSample / sampleRate,
    endSeconds: activityEndSample / sampleRate,
    speechSeconds: (activityEndSample - activityStartSample) / sampleRate,
    protectedSeconds: trimmedSamples.length / sampleRate,
  };
}

function checkScene(samples, targetSeconds, sampleRate = SAMPLE_RATE, requireExactLength = true, options = {}) {
  const allowedSeconds = resolveAllowedSeconds(options);
  if (!allowedSeconds.includes(targetSeconds)) return { valid: false, reason: 'invalid_duration' };
  const expectedSamples = targetSeconds * sampleRate;
  if (samples.length > expectedSamples) {
    return {
      valid: false,
      reason: 'speech_overflow',
      sampleCount: samples.length,
      protectedSamples: samples.length,
      expectedSamples,
      protectedSeconds: samples.length / sampleRate,
    };
  }
  if (requireExactLength && samples.length !== expectedSamples) return { valid: false, reason: 'inexact_duration' };
  const activity = measureActivity(samples, sampleRate);
  if (!activity.valid) return activity;
  const tailSamples = expectedSamples - activity.activityEndSample;
  const protectedSamples = requireExactLength ? activity.endSample : samples.length;
  const addedSilenceSamples = Math.max(0, expectedSamples - protectedSamples);
  const maxTailSamples = Math.round(MAX_TAIL_SECONDS * sampleRate);
  return {
    ...activity,
    valid: tailSamples >= 0 && tailSamples <= maxTailSamples,
    reason: tailSamples > maxTailSamples ? 'tail_too_long' : null,
    sampleCount: samples.length,
    protectedSamples,
    addedSilenceSamples,
    expectedSamples,
    startSeconds: activity.activityStartSample / sampleRate,
    endSeconds: activity.activityEndSample / sampleRate,
    speechSeconds: (activity.activityEndSample - activity.activityStartSample) / sampleRate,
    protectedSeconds: protectedSamples / sampleRate,
    addedSilenceSeconds: addedSilenceSamples / sampleRate,
    tailSeconds: tailSamples / sampleRate,
  };
}

function selectSceneDuration(samples, options = {}) {
  const sampleRate = options.sampleRate || SAMPLE_RATE;
  const allowedSeconds = resolveAllowedSeconds(options);
  const lockPreferred = Boolean(options.lockPreferred);
  const preferredTarget = Number(options.preferredTarget);
  const candidates = lockPreferred && allowedSeconds.includes(preferredTarget)
    ? [preferredTarget]
    : allowedSeconds;
  const activity = measureActivity(samples, sampleRate);
  if (!activity.valid) {
    return { valid: false, reason: activity.reason, targetSeconds: candidates[0] || MIN_SCENE_SECONDS, check: activity, boundaryGapSeconds: Infinity, failureZone: 'invalid_audio' };
  }
  const endSeconds = activity.activityEndSample / sampleRate;
  const protectedSamples = samples.length;
  const protectedSeconds = protectedSamples / sampleRate;
  const postProtectSeconds = Math.max(0, protectedSeconds - endSeconds);

  for (const sec of candidates) {
    const check = checkScene(samples, sec, sampleRate, false, { allowedSeconds: candidates });
    if (check.valid) {
      return {
        valid: true,
        reason: null,
        targetSeconds: sec,
        check,
        endSeconds,
        protectedSeconds,
        addedSilenceSeconds: check.addedSilenceSeconds,
        tailSeconds: check.tailSeconds,
        boundaryGapSeconds: 0,
        failureZone: null,
      };
    }
  }

  const minAllowed = candidates[0];
  const maxAllowed = candidates[candidates.length - 1];
  let bestTarget = candidates[0];
  let bestGap = Infinity;
  for (const sec of candidates) {
    const minValidEnd = sec - MAX_TAIL_SECONDS;
    const maxValidEnd = sec - postProtectSeconds;
    const gap = endSeconds < minValidEnd
      ? minValidEnd - endSeconds
      : endSeconds > maxValidEnd
        ? endSeconds - maxValidEnd
        : 0;
    if (gap < bestGap) {
      bestGap = gap;
      bestTarget = sec;
    }
  }
  const check = checkScene(samples, bestTarget, sampleRate, false, { allowedSeconds: candidates });
  const failureZone = protectedSeconds > maxAllowed
    ? 'above_max_duration'
    : endSeconds < minAllowed - MAX_TAIL_SECONDS
      ? 'below_min_duration'
      : 'intermediate_dead_zone';

  return {
    valid: false,
    reason: check.reason || (protectedSeconds > bestTarget ? 'speech_overflow' : 'tail_too_long'),
    targetSeconds: bestTarget,
    check,
    endSeconds,
    protectedSeconds,
    addedSilenceSeconds: Number(Math.max(0, bestTarget - protectedSeconds).toFixed(6)),
    tailSeconds: Number((bestTarget - endSeconds).toFixed(6)),
    boundaryGapSeconds: Number.isFinite(bestGap) ? Number(bestGap.toFixed(6)) : null,
    failureZone,
  };
}

function computeFlowContainerTarget(endSeconds, protectedSeconds, options = {}) {
  const allowed = resolveAllowedSeconds(options);
  const minAllowed = allowed[0] || MIN_SCENE_SECONDS;
  const maxAllowed = allowed[allowed.length - 1] || MAX_SCENE_SECONDS;
  const endSec = Number(endSeconds) || 0;
  const protSec = Number.isFinite(Number(protectedSeconds)) ? Number(protectedSeconds) : endSec + POST_PROTECT_SECONDS;
  const requiredSec = Math.max(
    protSec,
    protSec <= maxAllowed
      ? Math.min(maxAllowed, endSec + MIN_FLOW_TAIL_SECONDS)
      : endSec + MIN_FLOW_TAIL_SECONDS,
  );
  const rawInt = Math.max(minAllowed, Math.ceil(Number(requiredSec.toFixed(6))));
  return allowed.find((s) => s >= rawInt) || maxAllowed;
}

function buildTailGuidance({ endSeconds, startSeconds = 0, targetSeconds, wordCount = 0, allowedSeconds } = {}) {
  const allowed = resolveAllowedSeconds({ allowedSeconds });
  const minAllowed = allowed[0] || MIN_SCENE_SECONDS;
  const endSec = Number(endSeconds) || 0;
  const startSec = Math.max(0, Number(startSeconds) || 0);
  const targetSec = Number(targetSeconds) || computeFlowContainerTarget(endSec, endSec + POST_PROTECT_SECONDS, { allowedSeconds: allowed });
  const tailSeconds = Number(Math.max(0, targetSec - endSec).toFixed(6));
  if (tailSeconds <= MAX_TAIL_SECONDS) {
    return {
      tailSeconds,
      tailOk: true,
      tailStatus: 'ok',
      suggestedAdjustment: null,
    };
  }
  const netSpeechSec = Math.max(0.5, endSec - startSec);
  const wordsPerSec = Math.max(1.8, Math.min(4.2, (Number(wordCount) > 0 ? Number(wordCount) : netSpeechSec * 2.7) / netSpeechSec));
  const addSecNeeded = Math.max(0.1, (targetSec - IDEAL_TAIL_SECONDS) - endSec);
  const addWordsApprox = Math.max(1, Math.round(addSecNeeded * wordsPerSec));
  const lowerTarget = [...allowed].reverse().find((s) => s < targetSec && s >= minAllowed) || null;
  let trimOption = null;
  if (lowerTarget !== null) {
    const desiredLowerEnd = lowerTarget - Math.max(MIN_FLOW_TAIL_SECONDS + 0.08, 0.14);
    const removeSecNeeded = Math.max(0.08, endSec - desiredLowerEnd);
    if (removeSecNeeded <= 0.95) {
      trimOption = {
        targetSec: lowerTarget,
        removeWordsApprox: Math.max(1, Math.round(removeSecNeeded * wordsPerSec)),
      };
    }
  }
  const recommendedAction = trimOption && lowerTarget >= 13 && trimOption.removeWordsApprox <= addWordsApprox
    ? 'trim'
    : 'expand';
  return {
    tailSeconds,
    tailOk: false,
    tailStatus: 'tail_too_long',
    suggestedAdjustment: {
      recommendedAction,
      expandOption: {
        targetSec,
        addWordsApprox,
      },
      ...(trimOption ? { trimOption } : {}),
    },
  };
}

function evaluateIntegerClipTiming(samples, targetSeconds, sampleRate = SAMPLE_RATE, options = {}) {
  const allowedSeconds = options?.allowedSeconds || FLOW_INTEGER_ALLOWED_SECONDS;
  const requireExactLength = options?.requireExactLength ?? true;
  const check = checkScene(samples, targetSeconds, sampleRate, requireExactLength, {
    ...options,
    allowedSeconds,
  });
  if (check.valid || Number.isFinite(check.endSeconds)) {
    const startSeconds = Number((check.startSeconds ?? 0).toFixed(6));
    const endSeconds = Number((check.endSeconds ?? 0).toFixed(6));
    const speechSeconds = Number((check.speechSeconds ?? Math.max(0, endSeconds - startSeconds)).toFixed(6));
    const protectedSeconds = Number((check.protectedSeconds ?? endSeconds).toFixed(6));
    const tailSeconds = Number((check.tailSeconds ?? Math.max(0, targetSeconds - endSeconds)).toFixed(6));
    const outerSilenceSeconds = Number((startSeconds + Math.max(0, tailSeconds)).toFixed(6));
    const overflowSeconds = Number(Math.max(0, protectedSeconds - targetSeconds).toFixed(6));
    return {
      valid: Boolean(check.valid),
      reason: check.reason || null,
      targetSeconds,
      startSeconds,
      endSeconds,
      speechSeconds,
      protectedSeconds,
      tailSeconds,
      outerSilenceSeconds,
      deficitToIntegerSec: Math.max(0, tailSeconds),
      overflowSeconds,
    };
  }
  const activity = samples && samples.length ? measureActivity(samples, sampleRate) : { valid: false, reason: 'audio_empty' };
  const startSeconds = activity.valid ? Number((activity.activityStartSample / sampleRate).toFixed(6)) : 0;
  const endSeconds = activity.valid ? Number((activity.activityEndSample / sampleRate).toFixed(6)) : 0;
  const speechSeconds = activity.valid ? Number(((activity.activityEndSample - activity.activityStartSample) / sampleRate).toFixed(6)) : 0;
  const protectedSamples = activity.valid ? (requireExactLength ? activity.endSample : samples.length) : (samples?.length || 0);
  const protectedSeconds = Number((protectedSamples / sampleRate).toFixed(6));
  const rawTail = Number((targetSeconds - endSeconds).toFixed(6));
  const tailSeconds = Math.max(0, rawTail);
  const outerSilenceSeconds = Number((startSeconds + tailSeconds).toFixed(6));
  const overflowSeconds = Number(Math.max(0, protectedSeconds - targetSeconds).toFixed(6));
  return {
    valid: false,
    reason: check.reason || activity.reason || 'invalid_duration',
    targetSeconds,
    startSeconds,
    endSeconds,
    speechSeconds,
    protectedSeconds,
    tailSeconds,
    outerSilenceSeconds,
    deficitToIntegerSec: tailSeconds,
    overflowSeconds,
  };
}

function assembleScene(samples, targetSeconds, sampleRate = SAMPLE_RATE, options = {}) {
  const check = checkScene(samples, targetSeconds, sampleRate, false, options);
  if (!check.valid) throw new Error(`La escena no cumple la duración: ${check.reason}.`);
  const output = new Float32Array(targetSeconds * sampleRate);
  output.set(samples); // Never truncate, stretch, or alter internal pauses.
  const finalCheck = checkScene(output, targetSeconds, sampleRate, true, options);
  if (!finalCheck.valid) throw new Error(`La escena ensamblada no cumple: ${finalCheck.reason}.`);
  return { samples: output, measurement: finalCheck };
}

module.exports = {
  SAMPLE_RATE,
  ALLOWED_SECONDS,
  FLOW_MIN_SCENE_SECONDS,
  FLOW_INTEGER_ALLOWED_SECONDS,
  LEGACY_ALLOWED_SECONDS,
  MIN_SCENE_SECONDS,
  PREFERRED_LONG_MIN_SECONDS,
  FLOW_SAFE_MIN_SECONDS,
  FLOW_SAFE_MAX_SECONDS,
  FLOW_HARD_PACK_MAX_SECONDS,
  FLOW_SOFT_PACK_MAX_SECONDS,
  FLOW_SOFT_MAX_SYLLABLES,
  FLOW_HARD_MAX_SYLLABLES,
  FLOW_CUSHION_MIN_SECONDS,
  FLOW_TARGET_SYLLABLES_PER_SEC,
  FLOW_NATURAL_VOICE_TAIL_SECONDS,
  SPANISH_SPECIAL_SYLLABLES,
  MAX_SCENE_SECONDS,
  MAX_TAIL_SECONDS,
  IDEAL_TAIL_SECONDS,
  MIN_FLOW_TAIL_SECONDS,
  IDEAL_MAX_PACK_SECONDS,
  PRE_PROTECT_SECONDS,
  POST_PROTECT_SECONDS,
  DURATION_PROFILES,
  resolveAllowedSeconds,
  countSpanishWordSyllables,
  countSpanishSyllables,
  computeFlowRequestDurationSec,
  measureActivity,
  trimExterior,
  checkScene,
  evaluateIntegerClipTiming,
  selectSceneDuration,
  computeFlowContainerTarget,
  buildTailGuidance,
  assembleScene,
};
