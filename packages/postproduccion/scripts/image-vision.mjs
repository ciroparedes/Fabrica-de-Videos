import {existsSync} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {ensureVisionBinary} from '../../../apps/studio/lib/vision.cjs';
import {workspaceRoot, env} from './runtime.mjs';

function runExec(cmd, args, timeoutMs = 30000) {
  return new Promise(resolve => {
    const child = spawn(cmd, args, {cwd: workspaceRoot, env, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        resolve({code: 124, stdout, stderr: 'timeout'});
      }
    }, timeoutMs);
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', err => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({code: 1, stdout, stderr: err.message});
      }
    });
    child.on('close', code => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({code: code ?? 1, stdout, stderr});
      }
    });
  });
}

/** Detect faces and upper/full-body human bounding boxes on a static image via macOS Vision. */
export async function inspectImageSubjects(imageFile) {
  const empty = {ok: false, width: 0, height: 0, faces: [], humans: [], face: null, head: null, person: null};
  const resolved = path.resolve(imageFile);
  if (!existsSync(resolved)) return empty;
  const binaryPath = await ensureVisionBinary();
  if (!binaryPath) return empty;
  const res = await runExec(binaryPath, ['--image', resolved], 20000);
  if (res.code !== 0) return empty;
  try {
    const parsed = JSON.parse(res.stdout);
    return parsed?.ok ? parsed : empty;
  } catch {
    return empty;
  }
}

/** Batch eye-blink check via native Apple Vision `VNDetectFaceLandmarksRequest` (EAR calibrated on glasses). */
export async function inspectEyeBlinksBatch(imageFiles, {thresholdEar = 0.152} = {}) {
  const list = (Array.isArray(imageFiles) ? imageFiles : [])
    .map(f => path.resolve(String(f || '')))
    .filter(f => f && existsSync(f));
  if (list.length === 0) {
    return {ok: true, available: process.platform === 'darwin', thresholdEar, results: []};
  }
  const binaryPath = await ensureVisionBinary();
  if (!binaryPath) {
    return {ok: false, available: false, thresholdEar, results: []};
  }
  const args = ['--blink-threshold', String(thresholdEar)];
  for (const f of list) {
    args.push('--blink-check', f);
  }
  const res = await runExec(binaryPath, args, Math.max(25000, list.length * 1500));
  if (res.code !== 0) {
    return {ok: false, available: true, thresholdEar, results: [], stderr: res.stderr};
  }
  try {
    const parsed = JSON.parse(res.stdout);
    return parsed?.ok
      ? {ok: true, available: true, thresholdEar: parsed.thresholdEar ?? thresholdEar, results: parsed.results ?? []}
      : {ok: false, available: true, thresholdEar, results: []};
  } catch {
    return {ok: false, available: true, thresholdEar, results: []};
  }
}

function rectArea(r) {
  return r ? Math.max(0, r.w) * Math.max(0, r.h) : 0;
}

function rectCenterX(r) {
  return r.x + r.w * 0.5;
}

function rectsOverlapNear(a, b) {
  const ix0 = Math.max(a.x, b.x);
  const iy0 = Math.max(a.y, b.y);
  const ix1 = Math.min(a.x + a.w, b.x + b.w);
  const iy1 = Math.min(a.y + a.h, b.y + b.h);
  return ix1 > ix0 - 0.04 && iy1 > iy0 - 0.12;
}

function unionRect(a, b) {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return {
    x: Number(x0.toFixed(4)),
    y: Number(y0.toFixed(4)),
    w: Number(Math.max(0.0001, x1 - x0).toFixed(4)),
    h: Number(Math.max(0.0001, y1 - y0).toFixed(4)),
  };
}

/**
 * Pick one target face/person box from Vision output so multi-person photos can isolate
 * left, right, center, largest or a specific normalized box.
 */
export function pickSubjectBoxes(vision, {target = 'largest', box} = {}) {
  if (box && typeof box === 'object' && [box.x, box.y, box.w, box.h].every(Number.isFinite) && box.w > 0 && box.h > 0) {
    return {
      faceBox: vision?.face ?? null,
      personBox: {
        x: Math.max(0, Math.min(0.99, box.x)),
        y: Math.max(0, Math.min(0.99, box.y)),
        w: Math.max(0.01, Math.min(1 - Math.max(0, box.x), box.w)),
        h: Math.max(0.01, Math.min(1 - Math.max(0, box.y), box.h)),
      },
    };
  }

  const faces = Array.isArray(vision?.faces) ? [...vision.faces] : [];
  const humans = Array.isArray(vision?.humans) ? [...vision.humans] : [];

  let chosenFace = vision?.face ?? null;
  if (faces.length > 0) {
    if (target === 'left') {
      chosenFace = faces.sort((a, b) => rectCenterX(a) - rectCenterX(b))[0];
    } else if (target === 'right') {
      chosenFace = faces.sort((a, b) => rectCenterX(b) - rectCenterX(a))[0];
    } else if (target === 'center') {
      chosenFace = faces.sort((a, b) => Math.abs(rectCenterX(a) - 0.5) - Math.abs(rectCenterX(b) - 0.5))[0];
    } else if (typeof target === 'string' && target.startsWith('index:')) {
      const idx = Math.max(0, Math.min(faces.length - 1, Number.parseInt(target.slice(6), 10) || 0));
      chosenFace = faces.sort((a, b) => rectCenterX(a) - rectCenterX(b))[idx];
    } else {
      chosenFace = faces.sort((a, b) => rectArea(b) - rectArea(a))[0];
    }
  }

  let chosenPerson = null;
  if (humans.length > 0) {
    if (chosenFace) {
      const overlapping = humans.filter(h => rectsOverlapNear(h, chosenFace));
      if (overlapping.length > 0) {
        chosenPerson = overlapping.reduce((acc, h) => unionRect(acc, h));
      } else {
        // Synthesize upper-body torso around chosenFace if human detector only tagged another person.
        chosenPerson = {
          x: Math.max(0, Number((chosenFace.x - chosenFace.w * 1.15).toFixed(4))),
          y: Math.max(0, Number((chosenFace.y - chosenFace.h * 0.42).toFixed(4))),
          w: Math.min(1, Number((chosenFace.w * 3.3).toFixed(4))),
          h: Math.min(1, Number((chosenFace.h * 4.6).toFixed(4))),
        };
      }
    } else if (target === 'left') {
      chosenPerson = humans.sort((a, b) => rectCenterX(a) - rectCenterX(b))[0];
    } else if (target === 'right') {
      chosenPerson = humans.sort((a, b) => rectCenterX(b) - rectCenterX(a))[0];
    } else if (target === 'center') {
      chosenPerson = humans.sort((a, b) => Math.abs(rectCenterX(a) - 0.5) - Math.abs(rectCenterX(b) - 0.5))[0];
    } else {
      chosenPerson = humans.sort((a, b) => rectArea(b) - rectArea(a))[0];
    }
  } else if (chosenFace) {
    chosenPerson = {
      x: Math.max(0, Number((chosenFace.x - chosenFace.w * 1.15).toFixed(4))),
      y: Math.max(0, Number((chosenFace.y - chosenFace.h * 0.42).toFixed(4))),
      w: Math.min(1, Number((chosenFace.w * 3.3).toFixed(4))),
      h: Math.min(1, Number((chosenFace.h * 4.6).toFixed(4))),
    };
  }

  if (chosenPerson && chosenFace) {
    chosenPerson = unionRect(chosenPerson, chosenFace);
  }
  return {faceBox: chosenFace, personBox: chosenPerson ?? vision?.person ?? null};
}
