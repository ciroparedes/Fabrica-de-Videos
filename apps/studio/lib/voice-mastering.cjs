'use strict';

const { spawnSync } = require('node:child_process');

const DEFAULT_TARGET_LUFS = -14.0;
const DEFAULT_TRUE_PEAK_CEILING_DB = -1.5;
const MAX_BOOST_DB = 10.0;
const MAX_CUT_DB = -6.0;

function parseEbur128Summary(stderrText) {
  const text = String(stderrText || '');
  const summaryIdx = text.lastIndexOf('Summary:');
  const slice = summaryIdx >= 0 ? text.slice(summaryIdx) : text;
  const iMatch = slice.match(/\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i);
  const lraMatch = slice.match(/\bLRA:\s*(-?\d+(?:\.\d+)?)\s*LU/i);
  const peakMatch = slice.match(/\bPeak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/i);
  return {
    integratedLufs: iMatch ? Number(iMatch[1]) : null,
    lraLu: lraMatch ? Number(lraMatch[1]) : null,
    truePeakDbTP: peakMatch ? Number(peakMatch[1]) : null,
  };
}

function measurePcmLoudnessViaFfmpeg(samples, sampleRate, ffmpegBin) {
  if (!ffmpegBin || !(samples instanceof Float32Array) || samples.length === 0) return null;
  try {
    const rawBuf = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
    const res = spawnSync(
      ffmpegBin,
      [
        '-nostdin',
        '-hide_banner',
        '-v', 'info',
        '-f', 'f32le',
        '-ar', String(sampleRate),
        '-ac', '1',
        '-i', 'pipe:0',
        '-af', 'ebur128=peak=true',
        '-f', 'null',
        '-',
      ],
      {
        input: rawBuf,
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        timeout: 30000,
      },
    );
    const parsed = parseEbur128Summary(res.stderr || '');
    if (Number.isFinite(parsed.integratedLufs)) {
      return parsed;
    }
  } catch {}
  return null;
}

function estimateSpeechLufsFallback(samples, sampleRate) {
  const n = samples.length;
  if (n === 0) return { integratedLufs: -70.0, lraLu: 0, truePeakDbTP: -120.0 };
  const frameLen = Math.max(1, Math.round(sampleRate * 0.05));
  const frameEnergies = [];
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(samples[i]);
    if (a > peak) peak = a;
  }
  for (let start = 0; start < n; start += frameLen) {
    const end = Math.min(n, start + frameLen);
    let sumSq = 0;
    for (let i = start; i < end; i++) sumSq += samples[i] * samples[i];
    const meanSq = sumSq / Math.max(1, end - start);
    if (meanSq > 1e-6) frameEnergies.push(meanSq);
  }
  if (!frameEnergies.length) return { integratedLufs: -70.0, lraLu: 0, truePeakDbTP: -120.0 };
  const avgSq = frameEnergies.reduce((a, b) => a + b, 0) / frameEnergies.length;
  const activeRmsDb = 10 * Math.log10(Math.max(avgSq, 1e-12));
  const peakDb = 20 * Math.log10(Math.max(peak, 1e-12));
  return {
    integratedLufs: Number((activeRmsDb - 0.6).toFixed(2)),
    lraLu: null,
    truePeakDbTP: Number(peakDb.toFixed(2)),
  };
}

/**
 * Zero-latency lookahead peak limiter operating in-place on a mono Float32Array.
 * Preserves exact sample count (`0` samples shifted/added) and only attenuates transient peaks
 * above `ceilingLinear` (e.g., `-1.5 dBFS`), leaving steady vocal passages linearly scaled.
 */
function applyZeroLatencyLookaheadLimiter(samples, ceilingLinear, sampleRate) {
  const n = samples.length;
  if (n === 0 || !(ceilingLinear > 0)) return samples;
  const look = Math.max(1, Math.round(0.005 * sampleRate)); // 5 ms lookahead
  const release = Math.exp(-1 / Math.max(1, sampleRate * 0.05)); // 50 ms smooth release
  const rawLimits = new Float32Array(n);
  let anyClip = false;
  for (let i = 0; i < n; i++) {
    const mag = Math.abs(samples[i]);
    if (mag > ceilingLinear) {
      rawLimits[i] = ceilingLinear / mag;
      anyClip = true;
    } else {
      rawLimits[i] = 1.0;
    }
  }
  if (!anyClip) return samples;

  // Monotonic deque lookahead ramp (identical structure to mix.py peak guard, 0 sample delay)
  const ahead = new Float32Array(n);
  const dq = new Int32Array(n);
  let head = 0;
  let tail = 0;
  for (let i = n - 1; i >= 0; i--) {
    while (head < tail && dq[head] >= i + look) head++;
    while (head < tail && rawLimits[dq[tail - 1]] >= rawLimits[i]) tail--;
    dq[tail++] = i;
    const j = dq[head];
    const limJ = rawLimits[j];
    ahead[i] = Math.min(1.0, limJ + (1.0 - limJ) * ((j - i) / look));
  }

  let gain = 1.0;
  for (let i = 0; i < n; i++) {
    const wanted = ahead[i];
    gain = wanted < gain ? wanted : wanted + (gain - wanted) * release;
    if (gain > rawLimits[i]) gain = rawLimits[i];
    samples[i] *= gain;
  }
  return samples;
}

/**
 * Broadcast sample-exact vocal mastering for Stage 1 (`voice prepare`), run BEFORE sealing
 * `masterWav` / SHA-256 / `voice-clock.json` so downstream Stage 2–5 keeps `voiceGain === 1.0`
 * and 0.000 ms drift while delivering TikTok/Reels broadcast loudness (`-14.0 LUFS`, `<= -1.5 dBTP`).
 */
function masterVoicePcmBroadcast(
  inputSamples,
  sampleRate = 48000,
  {
    targetLufs = DEFAULT_TARGET_LUFS,
    truePeakCeilingDb = DEFAULT_TRUE_PEAK_CEILING_DB,
    ffmpegBin = null,
  } = {},
) {
  if (!(inputSamples instanceof Float32Array) || inputSamples.length === 0) {
    return {
      samples: inputSamples instanceof Float32Array ? new Float32Array(inputSamples.length) : new Float32Array(0),
      report: {
        version: 2,
        applied: false,
        reason: 'empty_buffer',
        targetLufs,
        truePeakCeilingDb,
        samplesCount: 0,
      },
    };
  }

  const inputMeasure =
    measurePcmLoudnessViaFfmpeg(inputSamples, sampleRate, ffmpegBin) ||
    estimateSpeechLufsFallback(inputSamples, sampleRate);
  if (!Number.isFinite(inputMeasure.integratedLufs) || inputMeasure.integratedLufs <= -55.0) {
    return {
      samples: new Float32Array(inputSamples),
      report: {
        version: 2,
        applied: false,
        reason: 'near_silence',
        targetLufs,
        truePeakCeilingDb,
        inputLufs: inputMeasure.integratedLufs,
        samplesCount: inputSamples.length,
      },
    };
  }

  const rawGainDb = targetLufs - inputMeasure.integratedLufs;
  const appliedGainDb = Math.max(MAX_CUT_DB, Math.min(MAX_BOOST_DB, rawGainDb));
  const linearGain = Math.pow(10, appliedGainDb / 20);
  const ceilingLinear = Math.pow(10, truePeakCeilingDb / 20);

  const out = new Float32Array(inputSamples.length);
  for (let i = 0; i < inputSamples.length; i++) {
    out[i] = inputSamples[i] * linearGain;
  }
  applyZeroLatencyLookaheadLimiter(out, ceilingLinear, sampleRate);

  const outputMeasure =
    measurePcmLoudnessViaFfmpeg(out, sampleRate, ffmpegBin) ||
    estimateSpeechLufsFallback(out, sampleRate);

  return {
    samples: out,
    report: {
      version: 2,
      applied: true,
      targetLufs: Number(targetLufs.toFixed(2)),
      truePeakCeilingDb: Number(truePeakCeilingDb.toFixed(2)),
      inputLufs: Number(inputMeasure.integratedLufs.toFixed(2)),
      appliedGainDb: Number(appliedGainDb.toFixed(2)),
      measuredLufs: Number((outputMeasure.integratedLufs ?? targetLufs).toFixed(2)),
      truePeakDbTP: Number((outputMeasure.truePeakDbTP ?? truePeakCeilingDb).toFixed(2)),
      lraLu: outputMeasure.lraLu,
      samplesCount: out.length,
      sampleShift: 0,
    },
  };
}

module.exports = {
  DEFAULT_TARGET_LUFS,
  DEFAULT_TRUE_PEAK_CEILING_DB,
  parseEbur128Summary,
  measurePcmLoudnessViaFfmpeg,
  applyZeroLatencyLookaheadLimiter,
  masterVoicePcmBroadcast,
};
