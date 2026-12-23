import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {detectVisualObservations} from '../../../apps/studio/lib/vision.cjs';

const execute = promisify(execFile);

// Analyze only the small circle windows, never the entire episode. Each sample
// owns a short interval so Vision preserves motion rather than one union box.
export async function trackHeads(source, directory, {startMs, endMs}, detect = detectVisualObservations, extract = execute) {
  const durationMs = endMs - startMs;
  const count = Math.max(1, Math.ceil(durationMs / 650));
  const period = durationMs / count;
  await extract('ffmpeg', [
    '-nostdin', '-v', 'error', '-y', '-ss', String(startMs / 1000), '-t', String(durationMs / 1000),
    '-i', source, '-an', '-vf', 'fps=' + (count * 1000) + '/' + durationMs + ',scale=360:-2',
    '-frames:v', String(count), '-start_number', '0', path.join(directory, 'head-%d.jpg'),
  ], {timeout: 12000});
  const segments = Array.from({length: count}, (_, i) => ({
    id: 'sample-' + i, startMs: Math.round(i * period), endMs: Math.round((i + 1) * period),
  }));
  const frames = segments.map((segment, i) => ({
    file: path.join(directory, 'head-' + i + '.jpg'), frameIndex: i,
    atMs: Math.floor((segment.startMs + segment.endMs) / 2),
  })).filter(f => existsSync(f.file));
  const {shots} = await detect({frames, durationMs, segments, workDir: directory});
  return frames.flatMap(({atMs}) => {
    const head = shots.find(s => atMs >= s.startMs && atMs < s.endMs)?.regions?.head;
    return head ? [{atMs: startMs + atMs, ...head}] : [];
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , source, job] = process.argv;
  const windows = JSON.parse(await readFile(job, 'utf8'));
  const result = [];
  for (const [index, window] of windows.entries()) {
    if (process.platform !== 'darwin' || process.env.VOZ_CIRO_DISABLE_VISION === '1') {
      result.push([]);
      continue;
    }
    const dir = path.join(path.dirname(job), 'circle-' + index);
    await mkdir(dir);
    result.push(await trackHeads(source, dir, window).catch(() => []));
  }
  console.log(JSON.stringify(result));
}
