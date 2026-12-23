'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn, execFile, execFileSync } = require('node:child_process');
const ffmpegPath = require('ffmpeg-static');
const fabrica = require('../../../packages/core/config.cjs');

const WORKER_SCRIPT = path.join(__dirname, 'phonetic_worker.py');
const IDLE_TIMEOUT_MS = Number(process.env.VOZ_CIRO_PHONETIC_IDLE_MS || 45000);
const DEFAULT_SR = 24000;

let workerProc = null;
let workerRl = null;
let nextRequestId = 1;
let idleTimer = null;
let keepAliveLeases = 0;
const pendingRequests = new Map();
const flowAudioMemoryCache = new Map();
const FLOW_AUDIO_CACHE_MAX = 16;

function computeFlowFileKey(videoPath) {
  if (!videoPath || typeof videoPath !== 'string') return null;
  try {
    const resolved = path.resolve(videoPath);
    const stat = fs.statSync(resolved);
    return `${resolved}:${stat.size}:${Math.trunc(stat.mtimeMs)}`;
  } catch {
    return null;
  }
}

function putFlowAudioMemoryCache(key, entry) {
  if (!key || !entry) return;
  if (flowAudioMemoryCache.has(key)) flowAudioMemoryCache.delete(key);
  flowAudioMemoryCache.set(key, entry);
  while (flowAudioMemoryCache.size > FLOW_AUDIO_CACHE_MAX) {
    const oldest = flowAudioMemoryCache.keys().next().value;
    flowAudioMemoryCache.delete(oldest);
  }
}

function getEngineVersion() {
  const engine = String(process.env.VOZ_CIRO_PHONETIC_ENGINE || '').trim().toLowerCase();
  if (engine === 'whisperx') return 'whisperx-v1';
  const fp16 = process.env.VOZ_CIRO_ALIGN_FP16 === '0' ? 'fp32' : 'fp16';
  return `wav2vec2-${fp16}-numpy-v1`;
}

function resolveCiroCacheDir() {
  return process.env.VOZ_CIRO_CIRO_CACHE_DIR || fabrica.ciroCacheDir || path.join(fabrica.root, '.runtime/alignment/ciro-cache');
}

function normalizeCopyForCache(copyText) {
  return String(copyText || '').trim().split(/\s+/).filter(Boolean).join(' ');
}

function computeCiroCacheKey(sceneWavBytes, copyText) {
  const normalizedCopy = normalizeCopyForCache(copyText);
  const engineVersion = getEngineVersion();
  const h = crypto.createHash('sha256');
  h.update(sceneWavBytes);
  h.update('\0');
  h.update(normalizedCopy, 'utf8');
  h.update('\0');
  h.update(engineVersion, 'utf8');
  const fullKey = h.digest('hex');
  return { sha16: fullKey.slice(0, 16), fullKey, normalizedCopy, engineVersion };
}

function readCiroAlignmentCache(sceneWavBytes, copyText) {
  if (process.env.VOZ_CIRO_DISABLE_CIRO_CACHE === '1') return null;
  if (!Buffer.isBuffer(sceneWavBytes) || sceneWavBytes.length < 44) return null;
  const { sha16, fullKey, engineVersion } = computeCiroCacheKey(sceneWavBytes, copyText);
  const cacheFile = path.join(resolveCiroCacheDir(), `${sha16}.json`);
  if (!fs.existsSync(cacheFile)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (
      parsed &&
      parsed.keyHash === fullKey &&
      parsed.engineVersion === engineVersion &&
      Array.isArray(parsed.words) &&
      parsed.words.length > 0
    ) {
      return parsed;
    }
  } catch {}
  return null;
}

function writeCiroAlignmentCache(sceneWavBytes, copyText, words, device = 'mps') {
  if (process.env.VOZ_CIRO_DISABLE_CIRO_CACHE === '1') return false;
  if (!Buffer.isBuffer(sceneWavBytes) || sceneWavBytes.length < 44 || !Array.isArray(words) || !words.length) {
    return false;
  }
  const { sha16, fullKey, normalizedCopy, engineVersion } = computeCiroCacheKey(sceneWavBytes, copyText);
  const dir = resolveCiroCacheDir();
  const cacheFile = path.join(dir, `${sha16}.json`);
  const tmpFile = `${cacheFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const payload = {
      version: 1,
      keyHash: fullKey,
      engineVersion,
      device,
      copyText: normalizedCopy,
      words,
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(tmpFile, JSON.stringify(payload) + '\n', 'utf8');
    fs.renameSync(tmpFile, cacheFile);
    return true;
  } catch {
    try { fs.rmSync(tmpFile, { force: true }); } catch {}
    return false;
  }
}

function extractPcmFloatFromWav(wavBuf, expectedSr = null) {
  if (
    !Buffer.isBuffer(wavBuf) ||
    wavBuf.length < 12 ||
    wavBuf.toString('ascii', 0, 4) !== 'RIFF' ||
    wavBuf.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('El audio recibido no es un WAV válido.');
  }
  let format = null;
  let start = -1;
  let size = 0;
  for (let offset = 12; offset + 8 <= wavBuf.length;) {
    const chunk = wavBuf.toString('ascii', offset, offset + 4);
    const length = wavBuf.readUInt32LE(offset + 4);
    if (offset + 8 + length > wavBuf.length) throw new Error('El WAV está incompleto.');
    if (chunk === 'fmt ' && length >= 16) {
      format = {
        codec: wavBuf.readUInt16LE(offset + 8),
        channels: wavBuf.readUInt16LE(offset + 10),
        rate: wavBuf.readUInt32LE(offset + 12),
        bits: wavBuf.readUInt16LE(offset + 22),
      };
    }
    if (chunk === 'data' && start < 0) {
      start = offset + 8;
      size = length;
    }
    offset += 8 + length + (length % 2);
  }
  if (!format || format.codec !== 1 || format.channels !== 1 || format.bits !== 16) {
    throw new Error('Se requiere WAV PCM de 16 bits y mono.');
  }
  if (expectedSr && format.rate !== expectedSr) {
    throw new Error(`Se requiere WAV PCM de 16 bits, mono y ${expectedSr / 1000} kHz.`);
  }
  if (start < 0 || size === 0 || size % 2) throw new Error('El WAV no contiene muestras PCM completas.');
  const count = size / 2;
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = wavBuf.readInt16LE(start + i * 2) / 32768;
  }
  return { samples: out, sampleRate: format.rate };
}

function extractFlowAudio16kAsync(videoPath, outWavPath = null) {
  const fileKey = !outWavPath ? computeFlowFileKey(videoPath) : null;
  if (fileKey && flowAudioMemoryCache.has(fileKey)) {
    const cached = flowAudioMemoryCache.get(fileKey);
    flowAudioMemoryCache.delete(fileKey);
    flowAudioMemoryCache.set(fileKey, cached);
    return Promise.resolve({
      wavPath: null,
      wavBuf: cached.wavBuf,
      floatSamples: cached.floatSamples,
      sampleRate: cached.sampleRate,
      durationSec: cached.durationSec,
      flowCacheKey: fileKey,
      cacheHit: true,
      cleanup: () => {},
    });
  }
  return new Promise((resolve, reject) => {
    let ownedTmpDir = null;
    let targetPath = outWavPath;
    if (!targetPath) {
      ownedTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-16k-'));
      targetPath = path.join(ownedTmpDir, 'flow_16k.wav');
    }
    const cleanup = () => {
      try {
        if (ownedTmpDir) fs.rmSync(ownedTmpDir, { recursive: true, force: true });
        else if (targetPath && fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      } catch {}
    };
    execFile(
      ffmpegPath,
      ['-v', 'error', '-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', targetPath],
      { env: { ...process.env, DYLD_LIBRARY_PATH: path.dirname(ffmpegPath) }, timeout: 30000 },
      (err) => {
        if (err || !fs.existsSync(targetPath)) {
          cleanup();
          return reject(
            new Error('El video de Flow no contiene pista de audio de referencia o no pudo extraerse.'),
          );
        }
        try {
          const wavBuf = fs.readFileSync(targetPath);
          const { samples, sampleRate } = extractPcmFloatFromWav(wavBuf, 16000);
          const durationSec = Number((samples.length / sampleRate).toFixed(3));
          const resolvedKey = fileKey || computeFlowFileKey(videoPath);
          if (resolvedKey && !outWavPath) {
            putFlowAudioMemoryCache(resolvedKey, { wavBuf, floatSamples: samples, sampleRate, durationSec });
          }
          resolve({
            wavPath: targetPath,
            wavBuf,
            floatSamples: samples,
            sampleRate,
            durationSec,
            flowCacheKey: resolvedKey,
            cacheHit: false,
            cleanup,
          });
        } catch (readErr) {
          cleanup();
          reject(readErr);
        }
      },
    );
  });
}

async function extractFlowAudios16kBatchAsync(items, concurrency = 4) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  const limit = Math.max(1, Math.min(concurrency, list.length || 1));
  let cursor = 0;
  let firstErr = null;

  async function worker() {
    while (!firstErr && cursor < list.length) {
      const idx = cursor++;
      const entry = list[idx];
      const videoPath = typeof entry === 'string' ? entry : entry.videoPath;
      const outWavPath = typeof entry === 'object' ? entry.outWavPath || null : null;
      try {
        const extracted = await extractFlowAudio16kAsync(videoPath, outWavPath);
        if (firstErr) {
          try { extracted?.cleanup?.(); } catch {}
          return;
        }
        results[idx] = extracted;
      } catch (err) {
        if (!firstErr) firstErr = err;
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  if (firstErr) {
    for (const r of results) {
      try { r?.cleanup?.(); } catch {}
    }
    throw firstErr;
  }
  return results;
}

function resolveAlignmentPaths() {
  const alignmentRoot = process.env.VOZ_CIRO_ALIGNMENT_ROOT || fabrica.alignmentRoot;
  const pythonBin = process.env.VOZ_CIRO_ALIGNMENT_PYTHON || fabrica.alignmentPython;
  const modelDir = path.join(alignmentRoot, 'models', 'alignment');
  const asrModelDir = path.join(alignmentRoot, 'models', 'asr');
  const nltkDir = path.join(alignmentRoot, 'nltk_data');
  return {
    alignmentRoot,
    pythonBin,
    modelDir,
    asrModelDir,
    nltkDir,
    alignReady: fs.existsSync(pythonBin) && fs.existsSync(modelDir) && fs.existsSync(WORKER_SCRIPT),
    asrReady: fs.existsSync(pythonBin) && fs.existsSync(asrModelDir) && fs.existsSync(WORKER_SCRIPT),
  };
}

function buildWorkerEnv(nltkDir) {
  return {
    ...process.env,
    HF_HUB_OFFLINE: '1',
    TRANSFORMERS_OFFLINE: '1',
    HF_DATASETS_OFFLINE: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    NLTK_DATA: nltkDir,
    TOKENIZERS_PARALLELISM: 'false',
    PYTHONDONTWRITEBYTECODE: '1',
  };
}

function acquirePhoneticWorkerLease() {
  keepAliveLeases += 1;
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  return keepAliveLeases;
}

function releasePhoneticWorkerLease() {
  keepAliveLeases = Math.max(0, keepAliveLeases - 1);
  if (keepAliveLeases === 0) {
    touchIdleTimer();
  }
  return keepAliveLeases;
}

function touchIdleTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (!workerProc || pendingRequests.size > 0 || keepAliveLeases > 0) return;
  workerProc.stdin?.unref?.();
  workerProc.stdout?.unref?.();
  workerProc.stderr?.unref?.();
  idleTimer = setTimeout(() => {
    if (pendingRequests.size === 0 && keepAliveLeases === 0) shutdownPhoneticWorker();
  }, IDLE_TIMEOUT_MS);
  if (typeof idleTimer.unref === 'function') idleTimer.unref();
}

function shutdownPhoneticWorker() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  if (workerRl) {
    try { workerRl.close(); } catch {}
    workerRl = null;
  }
  if (workerProc) {
    const proc = workerProc;
    workerProc = null;
    try {
      proc.stdin.write(JSON.stringify({ id: 0, action: 'shutdown' }) + '\n');
    } catch {}
    try { proc.stdin.end(); } catch {}
    try { proc.kill('SIGTERM'); } catch {}
  }
  for (const [, entry] of pendingRequests) {
    clearTimeout(entry.timer);
    entry.reject(new Error('Phonetic worker shut down.'));
  }
  pendingRequests.clear();
  flowAudioMemoryCache.clear();
}

function ensurePersistentWorker(paths) {
  if (workerProc && !workerProc.killed) return workerProc;
  const child = spawn(paths.pythonBin, ['-B', '-u', WORKER_SCRIPT], {
    env: buildWorkerEnv(paths.nltkDir),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (typeof child.unref === 'function') child.unref();
  child.stderr.resume();
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const entry = pendingRequests.get(msg.id);
    if (!entry) return;
    pendingRequests.delete(msg.id);
    clearTimeout(entry.timer);
    touchIdleTimer();
    if (msg.ok) entry.resolve(msg);
    else entry.reject(new Error(msg.error || 'Phonetic worker request failed.'));
  });
  const onExit = () => {
    if (workerProc === child) {
      workerProc = null;
      workerRl = null;
    }
    for (const [id, entry] of pendingRequests) {
      // A timed-out worker may exit after its replacement accepted the retry.
      if (entry.child !== child) continue;
      pendingRequests.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error('Phonetic worker exited unexpectedly.'));
    }
  };
  child.on('exit', onExit);
  child.on('error', onExit);
  workerProc = child;
  workerRl = rl;
  return child;
}

function requestWorkerAsync(payload, timeoutMs = 45000) {
  const paths = resolveAlignmentPaths();
  if (!fs.existsSync(paths.pythonBin) || !fs.existsSync(WORKER_SCRIPT)) {
    return Promise.resolve(null);
  }
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const child = ensurePersistentWorker(paths);
  child.stdout?.ref?.();
  const id = nextRequestId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      shutdownPhoneticWorker();
      reject(new Error(`Phonetic worker timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    pendingRequests.set(id, { resolve, reject, timer, child });
    try {
      child.stdin.write(JSON.stringify({ ...payload, id }) + '\n');
    } catch (err) {
      pendingRequests.delete(id);
      clearTimeout(timer);
      reject(err);
    }
  });
}

async function warmupPhoneticWorkerAsync() {
  if (process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN === '1') return null;
  const paths = resolveAlignmentPaths();
  if (!paths.alignReady) return null;
  try {
    return await requestWorkerAsync({
      action: 'warmup',
      modelDir: paths.modelDir,
    }, 60000);
  } catch {
    return null;
  }
}

function writeRawTempFile(tmpDir, fileName, samples) {
  const f32 = samples instanceof Float32Array ? samples : Float32Array.from(samples);
  const rawFile = path.join(tmpDir, fileName);
  fs.writeFileSync(rawFile, Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength));
  return { rawFile, len: f32.length };
}

function writeDualRawTempFiles({ ciroSamples, flowSamples }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-phonetic-'));
  const ciro = writeRawTempFile(tmpDir, 'ciro.f32', ciroSamples);
  const flow = writeRawTempFile(tmpDir, 'flow.f32', flowSamples);
  return {
    tmpDir,
    ciroRawFile: ciro.rawFile,
    flowRawFile: flow.rawFile,
    ciroLen: ciro.len,
    flowLen: flow.len,
  };
}

async function alignSinglePhoneticAsync({
  wavFile = null,
  wavBuf = null,
  samples = null,
  sampleRate = DEFAULT_SR,
  copyText,
  startSec = 0,
  endSec = null,
  useCiroCache = false,
  strict = false,
  timeoutMs = 60000,
}) {
  if (process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN === '1') return null;
  const normalizedCopy = normalizeCopyForCache(copyText);
  if (!normalizedCopy) return null;
  const paths = resolveAlignmentPaths();
  if (!paths.alignReady) return null;

  let cacheBytes = Buffer.isBuffer(wavBuf) ? wavBuf : null;
  if (!cacheBytes && wavFile && fs.existsSync(wavFile)) {
    try { cacheBytes = fs.readFileSync(wavFile); } catch {}
  }

  if (useCiroCache && cacheBytes) {
    const cached = readCiroAlignmentCache(cacheBytes, normalizedCopy);
    if (cached) {
      return {
        words: cached.words,
        device: cached.device || 'mps',
        ciroCacheHit: true,
      };
    }
  }

  let tmpDir = null;
  try {
    const req = {
      action: 'align_single',
      modelDir: paths.modelDir,
      copyText: normalizedCopy,
      startSec: Number(startSec || 0),
    };
    if (Number.isFinite(Number(endSec)) && Number(endSec) > 0) {
      req.endSec = Number(endSec);
    }

    if (wavFile && fs.existsSync(wavFile)) {
      req.wavFile = wavFile;
    } else if (Buffer.isBuffer(wavBuf) && wavBuf.length >= 44) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'single-phonetic-'));
      const tmpWav = path.join(tmpDir, 'input.wav');
      fs.writeFileSync(tmpWav, wavBuf);
      req.wavFile = tmpWav;
    } else if (samples?.length) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'single-phonetic-'));
      const raw = writeRawTempFile(tmpDir, 'input.f32', samples);
      req.rawFile = raw.rawFile;
      req.sampleRate = sampleRate;
      if (!req.endSec) req.endSec = raw.len / sampleRate;
    } else {
      return null;
    }

    const parsed = await requestWorkerAsync(req, timeoutMs);
    if (!parsed?.ok || !Array.isArray(parsed.words)) {
      if (strict) throw new Error(parsed?.error?.message || parsed?.error || 'Respuesta fonética sin palabras.');
      return null;
    }

    if (useCiroCache && cacheBytes && parsed.words.length > 0) {
      writeCiroAlignmentCache(cacheBytes, normalizedCopy, parsed.words, parsed.device || 'cpu');
    }

    return {
      words: parsed.words,
      device: parsed.device || 'cpu',
      durationSec: parsed.durationSec ?? null,
      ciroCacheHit: false,
    };
  } catch (error) {
    if (strict) throw error;
    return null;
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }
}

async function alignDualPhoneticAsync({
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
  const normalizedCopy = normalizeCopyForCache(copyText);
  if (!normalizedCopy) return null;
  const hasCiroInput = Boolean((ciroWavFile && fs.existsSync(ciroWavFile)) || Buffer.isBuffer(ciroWavBuf) || ciroSamples?.length);
  const hasFlowInput = Boolean((flowWavFile && fs.existsSync(flowWavFile)) || flowSamples?.length || flowCacheKey);
  if (!hasCiroInput || !hasFlowInput) return null;

  const paths = resolveAlignmentPaths();
  if (!paths.alignReady) return null;

  const effCiroSr = Number(ciroSampleRate || sampleRate || DEFAULT_SR);
  const effFlowSr = Number(flowSampleRate || sampleRate || DEFAULT_SR);

  let ciroCacheBytes = Buffer.isBuffer(ciroWavBuf) ? ciroWavBuf : null;
  if (!ciroCacheBytes && ciroWavFile && fs.existsSync(ciroWavFile)) {
    try { ciroCacheBytes = fs.readFileSync(ciroWavFile); } catch {}
  }

  // A verified master timeline is stronger than the cache for a sliced WAV.
  // It is scoped to this request and must never replace generic acoustic data.
  const cachedCiro = targetWords?.length
    ? { words: targetWords }
    : ciroCacheBytes ? readCiroAlignmentCache(ciroCacheBytes, normalizedCopy) : null;
  let tmpDir = null;

  try {
    const req = {
      action: 'align_dual',
      modelDir: paths.modelDir,
      sampleRate,
      ciroSampleRate: effCiroSr,
      flowSampleRate: effFlowSr,
      copyText: normalizedCopy,
      ciroStartSec: Number(ciroBounds?.startSec || 0),
      flowStartSec: Number(flowBounds?.startSec || 0),
      ...(flowCacheKey ? { flowCacheKey } : {}),
    };

    if (cachedCiro) {
      req.skipCiro = true;
      req.cachedCiroWords = cachedCiro.words;
    } else if (ciroWavFile && fs.existsSync(ciroWavFile)) {
      req.ciroWavFile = ciroWavFile;
    } else if (Buffer.isBuffer(ciroWavBuf) && ciroWavBuf.length >= 44) {
      tmpDir = tmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'flow-phonetic-'));
      const tmpCiroWav = path.join(tmpDir, 'ciro.wav');
      fs.writeFileSync(tmpCiroWav, ciroWavBuf);
      req.ciroWavFile = tmpCiroWav;
    } else {
      tmpDir = tmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'flow-phonetic-'));
      const cRaw = writeRawTempFile(tmpDir, 'ciro.f32', ciroSamples);
      req.ciroRawFile = cRaw.rawFile;
      req.ciroEndSec = Number(ciroBounds?.endSec || cRaw.len / effCiroSr);
    }

    if (flowWavFile && fs.existsSync(flowWavFile)) {
      req.flowWavFile = flowWavFile;
    } else if (flowSamples?.length) {
      tmpDir = tmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'flow-phonetic-'));
      const fRaw = writeRawTempFile(tmpDir, 'flow.f32', flowSamples);
      req.flowRawFile = fRaw.rawFile;
      req.flowEndSec = Number(flowBounds?.endSec || fRaw.len / effFlowSr);
    }

    if (ciroBounds?.endSec && !req.ciroEndSec) req.ciroEndSec = Number(ciroBounds.endSec);
    if (flowBounds?.endSec && !req.flowEndSec) req.flowEndSec = Number(flowBounds.endSec);

    const parsed = await requestWorkerAsync(req, 60000);
    if (!parsed?.ok || !Array.isArray(parsed.ciroWords) || !Array.isArray(parsed.flowWords)) return null;

    if (!cachedCiro && ciroCacheBytes && parsed.ciroWords.length > 0) {
      writeCiroAlignmentCache(ciroCacheBytes, normalizedCopy, parsed.ciroWords, parsed.device || 'cpu');
    }

    return {
      ciroWords: parsed.ciroWords,
      flowWords: parsed.flowWords,
      observedFlowTranscript: parsed.observedFlowTranscript || '',
      omittedWords: Array.isArray(parsed.omittedWords) ? parsed.omittedWords : [],
      device: parsed.device || 'cpu',
      ciroCacheHit: Boolean(cachedCiro),
      flowCacheHit: Boolean(parsed.flowCacheUsed),
      ciroBounds,
      flowBounds,
    };
  } catch {
    return null;
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }
}

function alignDualPhoneticSync({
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
  const normalizedCopy = normalizeCopyForCache(copyText);
  if (!normalizedCopy || !ciroSamples?.length || !flowSamples?.length) return null;
  const paths = resolveAlignmentPaths();
  if (!paths.alignReady) return null;

  const effCiroSr = Number(ciroSampleRate || sampleRate || DEFAULT_SR);
  const effFlowSr = Number(flowSampleRate || sampleRate || DEFAULT_SR);

  const { tmpDir, ciroRawFile, flowRawFile, ciroLen, flowLen } = writeDualRawTempFiles({ ciroSamples, flowSamples });
  const reqFile = path.join(tmpDir, 'request.json');
  const outFile = path.join(tmpDir, 'output.json');
  try {
    fs.writeFileSync(
      reqFile,
      JSON.stringify({
        action: 'align_dual',
        modelDir: paths.modelDir,
        sampleRate,
        ciroSampleRate: effCiroSr,
        flowSampleRate: effFlowSr,
        copyText: normalizedCopy,
        ciroRawFile,
        flowRawFile,
        ciroStartSec: Number(ciroBounds?.startSec || 0),
        ciroEndSec: Number(ciroBounds?.endSec || ciroLen / effCiroSr),
        flowStartSec: Number(flowBounds?.startSec || 0),
        flowEndSec: Number(flowBounds?.endSec || flowLen / effFlowSr),
        outputFile: outFile,
      }),
      'utf8',
    );
    execFileSync(paths.pythonBin, ['-B', WORKER_SCRIPT, '--oneshot', reqFile, outFile], {
      env: buildWorkerEnv(paths.nltkDir),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 45000,
    });
    if (!fs.existsSync(outFile)) return null;
    const parsed = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    if (!parsed?.ok || !Array.isArray(parsed.ciroWords) || !Array.isArray(parsed.flowWords)) return null;
    return {
      ciroWords: parsed.ciroWords,
      flowWords: parsed.flowWords,
      observedFlowTranscript: parsed.observedFlowTranscript || '',
      omittedWords: Array.isArray(parsed.omittedWords) ? parsed.omittedWords : [],
      device: parsed.device || 'cpu',
      ciroBounds,
      flowBounds,
    };
  } catch {
    return null;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

async function auditFlowClipDialogueAsync({ videoPath, expectedCopy }) {
  if (process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN === '1') {
    return { dialogue: 'not_checked', omittedWords: [], coverageRatio: null, observedTranscript: '' };
  }
  const normalizedCopy = normalizeCopyForCache(expectedCopy);
  const paths = resolveAlignmentPaths();
  if (!normalizedCopy || !videoPath || !paths.alignReady || !ffmpegPath || !fs.existsSync(ffmpegPath)) {
    return { dialogue: 'not_checked', omittedWords: [], coverageRatio: null, observedTranscript: '' };
  }
  let extracted = null;
  let tmpAuditDir = null;
  try {
    extracted = await extractFlowAudio16kAsync(videoPath);
    const req = {
      action: 'audit_flow_clip',
      modelDir: paths.modelDir,
      ...(paths.asrReady ? { asrModelDir: paths.asrModelDir } : {}),
      ...(extracted.flowCacheKey ? { flowCacheKey: extracted.flowCacheKey } : {}),
      copyText: normalizedCopy,
    };
    if (extracted.wavPath && fs.existsSync(extracted.wavPath)) {
      req.wavFile = extracted.wavPath;
    } else {
      tmpAuditDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-audit-raw-'));
      const raw = writeRawTempFile(tmpAuditDir, 'flow.f32', extracted.floatSamples);
      req.rawFile = raw.rawFile;
      req.sampleRate = extracted.sampleRate || 16000;
    }
    const parsed = await requestWorkerAsync(req, 75000);
    if (!parsed?.ok) {
      return { dialogue: 'not_checked', omittedWords: [], repeatedSpans: [], coverageRatio: null, observedTranscript: '' };
    }
    const omittedWords = Array.isArray(parsed.omittedWords) ? parsed.omittedWords : [];
    const repeatedSpans = Array.isArray(parsed.repeatedSpans) ? parsed.repeatedSpans : [];
    return {
      dialogue: parsed.dialogueStatus || 'not_checked',
      speechFrames: Array.isArray(parsed.speechFrames) ? parsed.speechFrames : [],
      gateTier: parsed.gateTier || 'wav2vec2',
      minWordScore: typeof parsed.minWordScore === 'number' ? parsed.minWordScore : null,
      minWindow3Score: typeof parsed.minWindow3Score === 'number' ? parsed.minWindow3Score : null,
      omittedWords,
      omittedCount: Number.isFinite(Number(parsed.omittedCount)) ? Number(parsed.omittedCount) : omittedWords.length,
      repeatedSpans,
      contentWordCount: Number.isFinite(Number(parsed.contentWordCount)) ? Number(parsed.contentWordCount) : 0,
      tailTruncated: Boolean(parsed.tailTruncated),
      coverageRatio: typeof parsed.coverageRatio === 'number' ? parsed.coverageRatio : null,
      wordCountRatio: typeof parsed.wordCountRatio === 'number' ? parsed.wordCountRatio : null,
      whisperTranscript: parsed.whisperTranscript || null,
      observedTranscript: parsed.observedTranscript || '',
    };
  } catch {
    return { dialogue: 'not_checked', omittedWords: [], repeatedSpans: [], coverageRatio: null, observedTranscript: '' };
  } finally {
    if (tmpAuditDir) {
      try { fs.rmSync(tmpAuditDir, { recursive: true, force: true }); } catch {}
    }
    extracted?.cleanup?.();
  }
}

function auditFlowClipDialogueSync({ videoPath, expectedCopy }) {
  if (process.env.VOZ_CIRO_DISABLE_PHONETIC_ALIGN === '1') {
    return { dialogue: 'not_checked', omittedWords: [], repeatedSpans: [], coverageRatio: null, observedTranscript: '' };
  }
  const normalizedCopy = normalizeCopyForCache(expectedCopy);
  const paths = resolveAlignmentPaths();
  if (!normalizedCopy || !videoPath || !paths.alignReady || !ffmpegPath || !fs.existsSync(ffmpegPath)) {
    return { dialogue: 'not_checked', omittedWords: [], repeatedSpans: [], coverageRatio: null, observedTranscript: '' };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-audit-'));
  const wavFile = path.join(tmpDir, 'clip_16k.wav');
  const reqFile = path.join(tmpDir, 'request.json');
  const outFile = path.join(tmpDir, 'output.json');
  try {
    execFileSync(
      ffmpegPath,
      ['-v', 'error', '-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wavFile],
      {
        env: { ...process.env, DYLD_LIBRARY_PATH: path.dirname(ffmpegPath) },
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15000,
      },
    );
    if (!fs.existsSync(wavFile)) {
      return { dialogue: 'not_checked', omittedWords: [], repeatedSpans: [], coverageRatio: null, observedTranscript: '' };
    }
    fs.writeFileSync(
      reqFile,
      JSON.stringify({
        action: 'audit_flow_clip',
        modelDir: paths.modelDir,
        ...(paths.asrReady ? { asrModelDir: paths.asrModelDir } : {}),
        wavFile,
        copyText: normalizedCopy,
      }),
      'utf8',
    );
    execFileSync(paths.pythonBin, ['-B', WORKER_SCRIPT, '--oneshot', reqFile, outFile], {
      env: buildWorkerEnv(paths.nltkDir),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 60000,
    });
    if (!fs.existsSync(outFile)) {
      return { dialogue: 'not_checked', omittedWords: [], repeatedSpans: [], coverageRatio: null, observedTranscript: '' };
    }
    const parsed = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    if (!parsed?.ok) {
      return { dialogue: 'not_checked', omittedWords: [], repeatedSpans: [], coverageRatio: null, observedTranscript: '' };
    }
    const omittedWords = Array.isArray(parsed.omittedWords) ? parsed.omittedWords : [];
    const repeatedSpans = Array.isArray(parsed.repeatedSpans) ? parsed.repeatedSpans : [];
    return {
      dialogue: parsed.dialogueStatus || 'not_checked',
      gateTier: parsed.gateTier || 'wav2vec2',
      minWordScore: typeof parsed.minWordScore === 'number' ? parsed.minWordScore : null,
      minWindow3Score: typeof parsed.minWindow3Score === 'number' ? parsed.minWindow3Score : null,
      omittedWords,
      omittedCount: Number.isFinite(Number(parsed.omittedCount)) ? Number(parsed.omittedCount) : omittedWords.length,
      repeatedSpans,
      contentWordCount: Number.isFinite(Number(parsed.contentWordCount)) ? Number(parsed.contentWordCount) : 0,
      tailTruncated: Boolean(parsed.tailTruncated),
      coverageRatio: typeof parsed.coverageRatio === 'number' ? parsed.coverageRatio : null,
      whisperTranscript: parsed.whisperTranscript || null,
      observedTranscript: parsed.observedTranscript || '',
    };
  } catch {
    return { dialogue: 'not_checked', omittedWords: [], repeatedSpans: [], coverageRatio: null, observedTranscript: '' };
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

async function transcribeWavBufferLocalAsync(wavBuf, language = 'es') {
  if (!Buffer.isBuffer(wavBuf) || wavBuf.length < 100) return null;
  const paths = resolveAlignmentPaths();
  if (!paths.asrReady) return null;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-asr-'));
  const wavFile = path.join(tmpDir, 'input.wav');
  try {
    fs.writeFileSync(wavFile, wavBuf);
    const parsed = await requestWorkerAsync({
      action: 'transcribe_local',
      asrModelDir: paths.asrModelDir,
      wavFile,
      language,
    }, 60000);
    if (!parsed?.ok || typeof parsed.transcript !== 'string') return null;
    return parsed.transcript.trim();
  } catch {
    return null;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

process.once('exit', shutdownPhoneticWorker);

module.exports = {
  getEngineVersion,
  resolveCiroCacheDir,
  computeCiroCacheKey,
  readCiroAlignmentCache,
  writeCiroAlignmentCache,
  extractPcmFloatFromWav,
  extractFlowAudio16kAsync,
  extractFlowAudios16kBatchAsync,
  resolveAlignmentPaths,
  acquirePhoneticWorkerLease,
  releasePhoneticWorkerLease,
  warmupPhoneticWorkerAsync,
  alignSinglePhoneticAsync,
  alignDualPhoneticAsync,
  alignDualPhoneticSync,
  auditFlowClipDialogueAsync,
  auditFlowClipDialogueSync,
  transcribeWavBufferLocalAsync,
  shutdownPhoneticWorker,
};
