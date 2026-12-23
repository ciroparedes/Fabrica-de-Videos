import {mkdir, mkdtemp, rm, stat, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {env, ffmpeg, probe, root, run} from './runtime.mjs';

const DEFAULT_HEADERS = {
  'User-Agent': 'FabricaDeVideos/1.0 (Local Documentary Engine; macOS)',
  Accept: 'video/mp4,video/webm,video/*;q=0.9,*/*;q=0.5',
};

function looksLikeHtml(buffer) {
  const head = buffer.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
  return head.startsWith('<!doctype') || head.startsWith('<html');
}

function buildScaleFilter(fit) {
  if (fit === 'cover-vertical') {
    return 'scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920';
  }
  if (fit === 'hd') {
    return "scale='trunc(min(1920,iw)/2)*2':-2";
  }
  return "scale='trunc(iw/2)*2':'trunc(ih/2)*2'";
}

export async function inspectVideoLuminance(videoFile) {
  const raw = await new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      [
        '-v', 'error',
        '-nostdin',
        '-i', videoFile,
        '-vf', 'scale=32:32,format=gray',
        '-r', '2',
        '-frames:v', '20',
        '-c:v', 'rawvideo',
        '-pix_fmt', 'gray',
        '-f', 'image2pipe',
        'pipe:1',
      ],
      {cwd: root, env, stdio: ['ignore', 'pipe', 'pipe']},
    );
    const chunks = [];
    let err = '';
    child.stdout.on('data', chunk => chunks.push(chunk));
    child.stderr.on('data', chunk => {
      err += chunk;
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Error(`ffmpeg exited with ${code}: ${err.slice(-1200)}`));
    });
  });

  const frameBytes = 32 * 32;
  const sampledFrames = Math.floor(raw.length / frameBytes);
  if (sampledFrames <= 0) {
    return {sampledFrames: 0, meanLuma: null, maxLuma: null};
  }
  const usableBytes = sampledFrames * frameBytes;
  let sum = 0;
  let max = 0;
  for (let i = 0; i < usableBytes; i++) {
    const val = raw[i];
    sum += val;
    if (val > max) max = val;
  }
  return {
    sampledFrames,
    meanLuma: Number((sum / usableBytes).toFixed(2)),
    maxLuma: max,
  };
}

/**
 * Download or ingest a public/local video clip, verify real video stream via ffprobe,
 * and transcode deterministically to silent 24fps CFR H.264 yuv420p MP4 with short GOP
 * for frame-accurate <OffthreadVideo /> playback in Remotion.
 */
export async function fetchPublicVideo({
  url,
  file,
  outFile,
  startSec = 0,
  durationSec = 10,
  fps = 24,
  fit = 'hd',
  timeoutMs = 60000,
} = {}) {
  if (Boolean(url) === Boolean(file)) {
    throw new Error('Provide exactly one of url or file for fetch-video.');
  }
  if (!outFile || typeof outFile !== 'string') {
    throw new Error('Provide outFile (.mp4) for fetch-video.');
  }
  if (!['hd', 'cover-vertical', 'source'].includes(fit)) {
    throw new Error(`Unsupported fit mode "${fit}". Use hd, cover-vertical or source.`);
  }
  const dest = path.resolve(outFile);
  if (!dest.toLowerCase().endsWith('.mp4')) {
    throw new Error('fetch-video output must use a .mp4 extension for deterministic H.264 CFR playback.');
  }
  await mkdir(path.dirname(dest), {recursive: true});

  const start = Math.max(0, Number(startSec) || 0);
  const maxDuration = Math.max(0.5, Math.min(60, Number(durationSec) || 10));
  const targetFps = Math.max(12, Math.min(60, Math.round(Number(fps) || 24)));

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'fetch-video-'));
  try {
    let sourcePath;
    if (file) {
      sourcePath = path.resolve(file);
      if (!existsSync(sourcePath)) {
        throw new Error(`Video file does not exist: ${sourcePath}`);
      }
    } else {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        throw new Error(`Invalid video URL: ${url}`);
      }
      if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw new Error(`Unsupported URL protocol for fetch-video: ${parsed.protocol}`);
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response;
      try {
        response = await fetch(url, {
          headers: DEFAULT_HEADERS,
          redirect: 'follow',
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        throw new Error(`Failed to fetch video (${response.status} ${response.statusText}): ${url}`);
      }
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        throw new Error(`URL returned an HTML page instead of video bytes (${contentType}): ${url}`);
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length < 256 || looksLikeHtml(bytes)) {
        throw new Error(`Downloaded payload from ${url} is not a valid video container.`);
      }
      const extHint = /\.webm($|\?)/i.test(url) ? '.webm' : '.bin';
      sourcePath = path.join(tempDir, `downloaded${extHint}`);
      await writeFile(sourcePath, bytes);
    }

    const rawInfo = await probe(sourcePath);
    const rawVideo = (rawInfo.streams ?? []).find(
      s => s.codec_type === 'video' && !s.disposition?.attached_pic,
    );
    if (!rawVideo) {
      throw new Error('Input media does not contain an active video stream.');
    }

    const vf = buildScaleFilter(fit);
    const args = [
      '-v', 'error',
      '-nostdin',
      '-y',
      ...(start > 0 ? ['-ss', String(start)] : []),
      '-i', sourcePath,
      '-t', String(maxDuration),
      '-an',
      '-vf', vf,
      '-r', String(targetFps),
      '-fps_mode', 'cfr',
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '19',
      '-pix_fmt', 'yuv420p',
      '-g', String(targetFps),
      '-keyint_min', String(targetFps),
      '-sc_threshold', '0',
      '-movflags', '+faststart',
      dest,
    ];
    await run(ffmpeg, args, {capture: true});

    const outInfo = await probe(dest);
    const outStream = (outInfo.streams ?? []).find(
      s => s.codec_type === 'video' && !s.disposition?.attached_pic,
    );
    if (!outStream) {
      throw new Error('Normalized MP4 failed ffprobe video stream verification.');
    }
    const fileStats = await stat(dest);
    const outDuration = Number(outStream.duration || outInfo.format?.duration || 0);
    if (!(outDuration > 0.2)) {
      throw new Error(`Normalized video duration is too short (${outDuration}s).`);
    }
    const luminance = await inspectVideoLuminance(dest);
    if (luminance.sampledFrames > 0 && luminance.maxLuma !== null && (luminance.maxLuma <= 10 || luminance.meanLuma <= 4.5)) {
      await rm(dest, {force: true});
      throw new Error(
        `Normalized video appears blank/black (meanLuma=${luminance.meanLuma}, maxLuma=${luminance.maxLuma} across ${luminance.sampledFrames} sampled frames). Choose another video clip.`,
      );
    }

    return {
      file: dest,
      ...(url ? {sourceUrl: url} : {}),
      origin: url ? 'public-web-video' : 'local-video-normalized',
      format: 'mp4',
      codec: outStream.codec_name,
      width: Number(outStream.width),
      height: Number(outStream.height),
      fps: targetFps,
      durationSec: Number(outDuration.toFixed(3)),
      durationMs: Math.round(outDuration * 1000),
      bytes: fileStats.size,
      luminance,
      fit,
    };
  } finally {
    await rm(tempDir, {recursive: true, force: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {values} = parseArgs({
    allowPositionals: true,
    options: {
      url: {type: 'string'},
      in: {type: 'string'},
      out: {type: 'string'},
      start: {type: 'string', default: '0'},
      duration: {type: 'string', default: '10'},
      fps: {type: 'string', default: '24'},
      fit: {type: 'string', default: 'hd'},
    },
  });
  const result = await fetchPublicVideo({
    url: values.url,
    file: values.in,
    outFile: values.out,
    startSec: Number(values.start),
    durationSec: Number(values.duration),
    fps: Number(values.fps),
    fit: values.fit,
  });
  console.log(JSON.stringify(result, null, 2));
}
