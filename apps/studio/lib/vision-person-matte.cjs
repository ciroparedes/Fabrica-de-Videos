'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { spawn } = require('node:child_process');
const fabrica = require('../../../packages/core/config.cjs');

const SWIFT_SCRIPT_PATH = path.join(__dirname, '../scripts/vision-person-matte.swift');

function runProcess(command, args, { timeoutMs = 180000, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, timeoutMs)
        : null;
    child.stdout.on('data', chunk => {
      stdout += String(chunk);
    });
    child.stderr.on('data', chunk => {
      stderr += String(chunk);
    });
    child.on('error', err => {
      if (timer) clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      if (timedOut) {
        resolve({ code: -1, signal: signal ?? 'SIGKILL', stdout, stderr: `${stderr}\nProcess timed out after ${timeoutMs}ms`.trim() });
        return;
      }
      resolve({ code: code ?? 1, signal: signal ?? null, stdout, stderr });
    });
  });
}

function isVisionPersonMatteSupported() {
  return (
    process.platform === 'darwin' &&
    process.env.VOZ_CIRO_DISABLE_VISION !== '1' &&
    fs.existsSync(SWIFT_SCRIPT_PATH)
  );
}

/**
 * Compiles and caches `apps/studio/scripts/vision-person-matte.swift` in `.runtime/vision/`
 * keyed by the SHA-256 of the Swift source (matching `vision-shots.swift` caching).
 */
async function ensureVisionPersonMatteBinary({ projectRoot = fabrica.root, timeoutMs = 90000 } = {}) {
  if (!isVisionPersonMatteSupported()) {
    return {
      ok: false,
      supported: false,
      binaryPath: null,
      fallback: 'corner-portrait-clean',
      reason:
        process.platform !== 'darwin'
          ? 'non_macos_host'
          : process.env.VOZ_CIRO_DISABLE_VISION === '1'
            ? 'vision_disabled'
            : 'swift_script_missing',
    };
  }
  const swiftBytes = await fsp.readFile(SWIFT_SCRIPT_PATH);
  const sha12 = crypto.createHash('sha256').update(swiftBytes).digest('hex').slice(0, 12);
  const visionCacheDir = path.join(projectRoot, '.runtime/vision');
  const binaryPath = path.join(visionCacheDir, `vision-person-matte-${sha12}`);

  if (fs.existsSync(binaryPath)) {
    return { ok: true, supported: true, cached: true, binaryPath, sha12 };
  }

  await fsp.mkdir(visionCacheDir, { recursive: true });
  const tmpBinary = `${binaryPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    const compiled = await runProcess(
      'xcrun',
      [
        'swiftc',
        '-O',
        '-framework', 'Accelerate',
        '-framework', 'AVFoundation',
        '-framework', 'CoreGraphics',
        '-framework', 'CoreMedia',
        '-framework', 'CoreML',
        '-framework', 'CoreVideo',
        '-framework', 'Vision',
        '-lz',
        SWIFT_SCRIPT_PATH,
        '-o',
        tmpBinary,
      ],
      { timeoutMs },
    );
    if (compiled.code !== 0 || !fs.existsSync(tmpBinary)) {
      return {
        ok: false,
        supported: true,
        binaryPath: null,
        fallback: 'corner-portrait-clean',
        reason: 'swift_compile_failed',
        stderr: compiled.stderr.slice(-1500),
      };
    }
    await fsp.chmod(tmpBinary, 0o755);
    await fsp.rename(tmpBinary, binaryPath);
    return { ok: true, supported: true, cached: false, binaryPath, sha12 };
  } finally {
    await fsp.rm(tmpBinary, { force: true }).catch(() => {});
  }
}

function formatRangesArg(ranges) {
  if (!Array.isArray(ranges) || ranges.length === 0) return null;
  return ranges
    .map(r => {
      const s = Number(r.startSec ?? r.start ?? r[0]);
      const e = Number(r.endSec ?? r.end ?? r[1]);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
        throw new Error(`Invalid person matte time range: ${JSON.stringify(r)}`);
      }
      return `${s.toFixed(4)}-${e.toFixed(4)}`;
    })
    .join(',');
}

/**
 * Generates a transparent VP9 (`yuva420p`, `alpha_mode=1`) `.webm` person cutout clip
 * on demand using Apple Vision (`VNGeneratePersonSegmentationRequest`) + EMA smoothing +
 * blue/cyan studio edge despill. Falls back cleanly on non-macOS hosts.
 */
async function generatePersonMatteWebm({
  inputPath,
  outputPath,
  startSec,
  endSec,
  ranges,
  preserveTimeline = false,
  quality = 'accurate',
  ema = 0.72,
  despill = 0.85,
  edgeChoke = 0.08,
  featherRadius = 3,
  crf = 28,
  cpuUsed = 4,
  threads = 4,
  ffmpegPath = fabrica.resolveMediaBinary('ffmpeg'),
  projectRoot = fabrica.root,
  timeoutMs = 240000,
} = {}) {
  if (!inputPath || !outputPath) {
    throw new Error('generatePersonMatteWebm requires inputPath and outputPath.');
  }
  if (!fs.existsSync(inputPath)) {
    throw new Error(`generatePersonMatteWebm input file not found: ${inputPath}`);
  }

  const bin = await ensureVisionPersonMatteBinary({ projectRoot });
  if (!bin.ok || !bin.binaryPath) {
    return {
      ok: false,
      supported: bin.supported,
      fallback: 'corner-portrait-clean',
      reason: bin.reason,
      stderr: bin.stderr,
    };
  }

  const cliArgs = [
    '--input', path.resolve(inputPath),
    '--output', path.resolve(outputPath),
    '--ffmpeg', ffmpegPath,
    '--quality', quality,
    '--ema', String(ema),
    '--despill', String(despill),
    '--edge-choke', String(edgeChoke),
    '--feather-radius', String(featherRadius),
    '--crf', String(crf),
    '--cpu-used', String(cpuUsed),
    '--threads', String(threads),
  ];

  const csvRanges = formatRangesArg(ranges);
  if (csvRanges) {
    cliArgs.push('--ranges', csvRanges);
  } else {
    if (startSec !== undefined && startSec !== null) cliArgs.push('--start-sec', String(startSec));
    if (endSec !== undefined && endSec !== null) cliArgs.push('--end-sec', String(endSec));
  }
  if (preserveTimeline) cliArgs.push('--preserve-timeline');

  const execRes = await runProcess(bin.binaryPath, cliArgs, { timeoutMs });
  if (execRes.code !== 0) {
    return {
      ok: false,
      supported: true,
      fallback: 'corner-portrait-clean',
      reason: 'vision_matte_execution_failed',
      exitCode: execRes.code,
      ...(execRes.signal ? { signal: execRes.signal } : {}),
      stderr: execRes.stderr.slice(-2000),
    };
  }

  let parsed = null;
  try {
    const lines = execRes.stdout
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);
    const jsonLine = [...lines].reverse().find(l => l.startsWith('{') && l.endsWith('}')) ?? execRes.stdout.trim();
    parsed = JSON.parse(jsonLine);
  } catch {
    return {
      ok: false,
      supported: true,
      fallback: 'corner-portrait-clean',
      reason: 'invalid_json_output',
      stdout: execRes.stdout.slice(-1000),
      stderr: execRes.stderr.slice(-1000),
    };
  }

  return {
    ...parsed,
    supported: true,
    binaryCached: bin.cached,
    binaryPath: bin.binaryPath,
  };
}

/**
 * Exports a single instant transparent RGBA PNG cutout frame of the presenter at `stillAtSec`
 * using Apple Vision (`VNGeneratePersonSegmentationRequest`) + edge despill.
 * Degrades cleanly with `{ ok: false, supported: false, fallback: 'corner-portrait-clean' }`
 * on Windows / non-macOS hosts or when `VOZ_CIRO_DISABLE_VISION=1`.
 */
async function generatePersonMatteStillPng({
  inputPath,
  outputPath,
  stillAtSec = 0,
  quality = 'accurate',
  despill = 0.85,
  edgeChoke = 0.08,
  featherRadius = 3,
  projectRoot = fabrica.root,
  timeoutMs = 60000,
} = {}) {
  if (!inputPath || !outputPath) {
    throw new Error('generatePersonMatteStillPng requires inputPath and outputPath.');
  }
  const safeStillSec = Number(stillAtSec);
  if (!Number.isFinite(safeStillSec) || safeStillSec < 0) {
    throw new Error(`generatePersonMatteStillPng invalid stillAtSec: ${stillAtSec}`);
  }
  if (!fs.existsSync(inputPath)) {
    throw new Error(`generatePersonMatteStillPng input file not found: ${inputPath}`);
  }

  const bin = await ensureVisionPersonMatteBinary({ projectRoot });
  if (!bin.ok || !bin.binaryPath) {
    return {
      ok: false,
      supported: bin.supported,
      mode: 'still',
      stillAtSec: safeStillSec,
      fallback: 'corner-portrait-clean',
      reason: bin.reason,
      stderr: bin.stderr,
    };
  }

  const cliArgs = [
    '--input', path.resolve(inputPath),
    '--output', path.resolve(outputPath),
    '--still-at-sec', String(safeStillSec),
    '--quality', quality,
    '--despill', String(despill),
    '--edge-choke', String(edgeChoke),
    '--feather-radius', String(featherRadius),
  ];

  const execRes = await runProcess(bin.binaryPath, cliArgs, { timeoutMs });
  if (execRes.code !== 0) {
    return {
      ok: false,
      supported: true,
      mode: 'still',
      stillAtSec: safeStillSec,
      fallback: 'corner-portrait-clean',
      reason: 'vision_matte_still_failed',
      exitCode: execRes.code,
      ...(execRes.signal ? { signal: execRes.signal } : {}),
      stderr: execRes.stderr.slice(-2000),
    };
  }

  let parsed = null;
  try {
    const lines = execRes.stdout
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);
    const jsonLine = [...lines].reverse().find(l => l.startsWith('{') && l.endsWith('}')) ?? execRes.stdout.trim();
    parsed = JSON.parse(jsonLine);
  } catch {
    return {
      ok: false,
      supported: true,
      mode: 'still',
      stillAtSec: safeStillSec,
      fallback: 'corner-portrait-clean',
      reason: 'invalid_json_output',
      stdout: execRes.stdout.slice(-1000),
      stderr: execRes.stderr.slice(-1000),
    };
  }

  return {
    ...parsed,
    mode: 'still',
    supported: true,
    binaryCached: bin.cached,
    binaryPath: bin.binaryPath,
  };
}

module.exports = {
  SWIFT_SCRIPT_PATH,
  isVisionPersonMatteSupported,
  ensureVisionPersonMatteBinary,
  generatePersonMatteWebm,
  generatePersonMatteStillPng,
};
