'use strict';

// Optional cutaways share Flow's transport and account-wide pacing. They never
// register a speaking take, edit the voice blueprint or enter Ciro's montage.
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const core = require('../projects.cjs');
const { runProjectFlow } = require('./index.cjs');
const { PRIMARY } = require('./state.cjs');
const { canRecoverSubmission } = require('./recovery.cjs');
const { FLOW_PRESENTER_SPEC } = require('./profile.cjs');

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function checked(file) {
  if (fs.realpathSync(file) !== file) fail('FLOW_SUPPORT_PATH', 'Ruta de apoyo enlazada.');
  return file;
}

function inputFor(api, projectId, requestFile) {
  const ctx = api.context(projectId);
  const workflow = api.editorial.workflowRequest(projectId, { cfg: api.cfg });
  if (workflow?.presenter !== true || workflow.testPresenter || workflow.reuseMedia || workflow.fromCreative ||
      process.env.FABRICA_WORKFLOW_WORKER === '1' || process.env.FABRICA_WORKFLOW_REUSE_MEDIA === '1') {
    fail('WORKFLOW_FLOW_DISABLED', 'El encargo no autoriza generar planos de apoyo.');
  }
  const ep = api.episodeDirectory(ctx);
  if (!ep || api.voiceStatus(ctx) !== 'ready' || ctx.manifest.render?.status === 'ready' ||
      ctx.manifest.preview?.status === 'ready') {
    fail('FLOW_SUPPORT_INACTIVE', 'Falta un episodio activo con voz vigente.');
  }
  const file = path.resolve(ep, requestFile);
  if (path.dirname(file) !== path.join(ep, 'work/flow-support') ||
      !/^[a-z][a-z0-9-]{0,47}\.json$/.test(path.basename(file))) {
    fail('FLOW_SUPPORT_PATH', 'Se requiere work/flow-support/<id>.json en este episodio.');
  }
  const data = api.read(checked(file));
  if (data?.reference != null) {
    fail('FLOW_SUPPORT_REFERENCE_UNAVAILABLE', 'Este perfil admite el estilo descrito en el texto. No se envió la referencia.');
  }
  const { id, prompt, durationSec } = data || {};
  if (!data || Object.keys(data).some(k => !['id', 'prompt', 'durationSec', 'reference'].includes(k)) ||
      id !== path.basename(file, '.json') || !Number.isInteger(durationSec) || durationSec < 4 || durationSec > 15 ||
      typeof prompt !== 'string' || !prompt.trim() || /@|personaje[_ ]ciro|\[\s*(scene|escena|shot)\b/i.test(prompt)) {
    fail('FLOW_SUPPORT_REQUEST', 'Indica id, prompt sin menciones y durationSec entero de 4 a 15 segundos.');
  }
  const text = prompt.replace(/\s+/gu, ' ').trim();
  const key = api.hash(api.canonical([projectId, ctx.revision, ctx.inputHash, ep, id, text, durationSec, FLOW_PRESENTER_SPEC.model]));
  return { ctx, ep, id, key, text, durationSec };
}

// Remove every external audio track without re-encoding the picture. Only the
// director's own sound design and locked master can be heard in the edit.
function silentAsset(api, ep, id, key, source, durationSec) {
  const assets = checked(path.join(ep, 'assets'));
  const file = 'assets/flow-' + id + '-' + key.slice(0, 12) + '.mp4';
  const dest = path.join(ep, file);
  const ffmpeg = createRequire(path.join(api.cfg.studioRoot, 'package.json'))('ffmpeg-static');
  const temp = fs.mkdtempSync(path.join(assets, '.support-'));
  try {
    const silent = path.join(temp, 'silent.mp4');
    execFileSync(ffmpeg, [
      '-v', 'error', '-nostdin', '-i', checked(source), '-map', '0:v:0', '-c:v', 'copy', '-an',
      '-map_metadata', '-1', '-movflags', '+faststart', silent,
    ], { timeout: 30000, env: { ...process.env, DYLD_LIBRARY_PATH: path.dirname(ffmpeg) } });
    const { videoStream: v, hasAudioStream, actualDurationSec } = api.probeFlowVideo(silent);
    if (hasAudioStream || v.width < 720 || v.width * 16 !== v.height * 9 ||
        Math.abs(actualDurationSec - durationSec) > 0.65) {
      fail('FLOW_SUPPORT_FORMAT', 'El recurso no cumple el formato vertical o la duración solicitada.');
    }
    const sha256 = api.fileHash(silent);
    if (fs.existsSync(dest)) {
      if (api.fileHash(checked(dest)) !== sha256) fail('FLOW_SUPPORT_CONFLICT', 'El destino de apoyo está ocupado.');
    } else {
      fs.linkSync(silent, dest);
    }
    return { file, sha256, durationSec: actualDurationSec };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function runSupport(projectId, requestFile, overrides = {}) {
  const api = overrides.core || core;
  const readInput = () => inputFor(api, projectId, requestFile);
  const { ctx, ep, id, key, text, durationSec } = readInput();
  // Resolve the destination before a paid submission, including episodes
  // whose director has not created any other assets yet.
  const assets = path.join(ep, 'assets');
  if (!fs.existsSync(assets)) fs.mkdirSync(assets);
  if (!fs.statSync(checked(assets)).isDirectory()) fail('FLOW_SUPPORT_PATH', 'Destino de apoyo inválido.');
  let directory = checked(api.projectDir(projectId));
  for (const part of ['02-flow', ctx.revision, 'support', id]) {
    directory = path.join(directory, part);
    if (!fs.existsSync(directory)) fs.mkdirSync(directory);
    checked(directory);
  }
  const journal = path.join(directory, 'job.json');
  const pinned = fs.existsSync(journal) && api.read(checked(journal));
  if (pinned && pinned.key !== key) fail('FLOW_SUPPORT_CONFLICT', 'El identificador ya se usó para otro plano.');
  const record = pinned || { key, id };
  const save = () => api.atomic(journal, record);
  const current = () => {
    const latest = readInput();
    if (latest.key !== key) fail('FLOW_SUPPORT_CONFLICT', 'Cambió el encargo del plano.');
    return latest.ctx;
  };
  const result = (cached, timing) => {
    const asset = record.asset;
    if (asset.file !== 'assets/flow-' + id + '-' + key.slice(0, 12) + '.mp4' ||
        api.fileHash(checked(path.join(ep, asset.file))) !== asset.sha256) {
      fail('FLOW_SUPPORT_CONFLICT', 'El archivo del plano ya no coincide con la toma recibida.');
    }
    return { ok: true, id, file: asset.file, sha256: asset.sha256, durationSec: asset.durationSec, cached, timing };
  };
  if (record.asset) return result(true);
  if (record.attempt && !canRecoverSubmission(record.attempt)) {
    fail(record.attempt.code || 'FLOW_ATTEMPTS_EXHAUSTED', 'La solicitud ya tuvo su único envío.');
  }
  const marker = '[Shot ' + key.slice(0, 16) + ']';
  const body = marker + ' [Escena 01/01] Silent cutaway. No speech or subtitles. ' + text;
  const row = {
    scene: 1, sceneContentHash: key, duration: durationSec, status: 'pending', supportMarker: marker,
    promptScaffoldEn: body, copy: body, visualAttempt: record.attempt,
  };
  // Implement only the transport's persistence operations. The scoped, single
  // reservation is durable before the click and independent of the presenter.
  const supportJob = {
    context: api.context, voiceStatus: api.voiceStatus, fileHash: api.fileHash, probeFlowVideo: api.probeFlowVideo,
    prepareFlow: () => ({
      revision: ctx.revision, inputHash: ctx.inputHash, flowStorySha256: key, scenes: [row],
      downloadDirectory: directory, flowBlocker: ctx.manifest.flow?.visualPlan?.blocker,
    }),
    status: () => ({ flow: { scenes: [row] } }),
    reserveFlowVisualAttempt(_project, { reservation }) {
      if (fs.existsSync(journal)) return 0;
      const blocker = current().manifest.flow?.visualPlan?.blocker;
      if (blocker) fail(blocker.code, blocker.reason);
      record.attempt = { count: 1, outcome: 'uncertain', submissions: [
        { ...reservation, phase: 'reserved', attempt: 1, observed: {} },
      ] };
      fs.writeFileSync(journal, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      return 1;
    },
    noteFlowVisualAttempt(_project, { phase, at, details }) {
      const item = record.attempt.submissions[0];
      Object.assign(item, details);
      if (phase) {
        item.phase = phase;
        item.observed[phase] ||= at;
      }
      save();
    },
    finishFlowVisualAttempt(_project, { outcome, code, reason }) {
      Object.assign(record.attempt, { outcome, code, reason });
      save();
    },
    registerFlow(_project, { file }) {
      const saved = record.attempt?.submissions[0]?.savedClip;
      if (!saved || path.dirname(file) !== directory || path.basename(file) !== saved.name ||
          api.fileHash(checked(file)) !== saved.sha256) {
        fail('FLOW_SUPPORT_CONFLICT', 'No se confirmó el origen del plano de apoyo.');
      }
      current();
      record.asset = silentAsset(api, ep, id, key, file, durationSec);
      save();
      return { scene: 1, ...record.asset };
    },
  };
  const outcome = await runProjectFlow(projectId, {
    accountId: record.attempt ? record.attempt.submissions[0].accountId ?? PRIMARY : undefined,
    supportJob, collectOnly: Boolean(record.attempt), visualFallback: true,
    generationTimeoutMs: 120000, overrides,
  });
  if (!record.asset) {
    const issue = outcome.pendingScenes?.[0] || outcome.flowBlocker || record.attempt;
    fail(issue?.code || 'FLOW_SUPPORT_PENDING', issue?.reason || 'El plano no llegó. No se enviará otra copia.');
  }
  return result(false, outcome.timing);
}

module.exports = { runSupport };
