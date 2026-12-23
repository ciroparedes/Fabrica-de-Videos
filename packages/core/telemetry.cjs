'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const defaultCfg = require('./config.cjs');
const fileLock = require('./file-lock.cjs');

const STAGES = ['research', 'voice', 'story', 'flow', 'montage', 'direction', 'assets', 'render'];
const MAX_STEPS_HISTORY = 1000;
const STALE_HEARTBEAT_MS = 90000;
const DEFAULT_LEASE_TTL_MS = 10 * 60 * 1000;
const MAX_LEASE_TTL_MS = 60 * 60 * 1000;

function isValidProjectId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
}

function defaultPidAlive(pid) {
  return fileLock.pidAlive(pid);
}

function resolveEnv(opts = {}) {
  const cfgObj = opts.cfg || null;
  const explicitProjectsRoot =
    opts.projectsRoot || cfgObj?.projectsRoot || process.env.FABRICA_PROJECTS_ROOT || null;
  const explicitStudioData =
    opts.studioData || cfgObj?.studioData || process.env.VOZ_CIRO_DATA_DIR || null;
  let projectsRoot = explicitProjectsRoot || defaultCfg.projectsRoot;
  if (!explicitProjectsRoot && explicitStudioData) {
    const resolvedStudio = path.resolve(explicitStudioData);
    const resolvedDefaultProjects = path.resolve(defaultCfg.projectsRoot);
    if (
      resolvedStudio !== resolvedDefaultProjects &&
      !resolvedStudio.startsWith(resolvedDefaultProjects + path.sep)
    ) {
      projectsRoot = path.join(resolvedStudio, '_projects');
    }
  }
  const studioData = explicitStudioData || path.join(projectsRoot, 'studio-data');
  const pidAlive = opts.pidAlive || defaultPidAlive;
  const nowFn = opts.nowFn || Date.now;
  return { projectsRoot, studioData, pidAlive, nowFn };
}

function telemetryFile(projectId, opts = {}) {
  if (!isValidProjectId(projectId)) return null;
  const { projectsRoot } = resolveEnv(opts);
  return path.join(projectsRoot, projectId, 'telemetry.json');
}

const TELEMETRY_LOCK_STALE_MS = 15000;
const TELEMETRY_LOCK_TIMEOUT_MS = 5000;

function withTelemetryLock(file, fn) {
  if (!file) return fn();
  const absFile = path.resolve(file);
  return fileLock.withFileLockSync(
    `${absFile}.lock`,
    {
      action: 'telemetry',
      timeoutMs: TELEMETRY_LOCK_TIMEOUT_MS,
      staleMs: TELEMETRY_LOCK_STALE_MS,
      initialDelayMs: 4,
      maxDelayMs: 50,
      reentrant: true,
      busyCode: 'TELEMETRY_LOCK_BUSY',
    },
    fn,
  );
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.pending`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function emptyStageTotals() {
  return { research: 0, voice: 0, story: 0, flow: 0, montage: 0, direction: 0, assets: 0, render: 0 };
}

function computeAggregates(stageTotalsMs) {
  const totals = emptyStageTotals();
  let totalDurationMs = 0;
  let bottleneckStage = null;
  let maxMs = 0;
  for (const stage of STAGES) {
    const val = Math.max(0, Math.round(Number(stageTotalsMs?.[stage]) || 0));
    totals[stage] = val;
    totalDurationMs += val;
    if (val > maxMs) {
      maxMs = val;
      bottleneckStage = stage;
    }
  }
  return { stageTotalsMs: totals, totalDurationMs, bottleneckStage };
}

function pickPrimaryActiveOp(activeOps) {
  const entries = Object.values(activeOps || {}).filter((op) => op && typeof op === 'object');
  if (!entries.length) return null;
  entries.sort((a, b) => {
    const ta = Number.isFinite(a.updatedAtMs) ? Number(a.updatedAtMs) : Number(a.startedAtMs) || 0;
    const tb = Number.isFinite(b.updatedAtMs) ? Number(b.updatedAtMs) : Number(b.startedAtMs) || 0;
    if (tb !== ta) return tb - ta;
    return (Number(b.startedAtMs) || 0) - (Number(a.startedAtMs) || 0);
  });
  return entries[0];
}

function sanitizeStoredOp(op, nowMs) {
  if (!op || typeof op !== 'object' || !STAGES.includes(op.stage)) return null;
  return {
    id: String(op.id || ''),
    ...(op.mode === 'lease' ? { mode: 'lease' } : {}),
    pid: op.mode === 'lease' ? 0 : (Number(op.pid) || process.pid),
    stage: op.stage,
    stepKey: String(op.stepKey || op.stage),
    label: String(op.label || ''),
    detail: String(op.detail || ''),
    startedAtMs: Number(op.startedAtMs) || nowMs,
    ...(Number.isFinite(op.updatedAtMs) ? { updatedAtMs: Number(op.updatedAtMs) } : {}),
    ...(op.mode === 'lease' && Number.isFinite(op.expiresAtMs)
      ? { expiresAtMs: Number(op.expiresAtMs) }
      : {}),
  };
}

function emptyTelemetry(projectId) {
  return {
    schemaVersion: 1,
    projectId,
    updatedAt: null,
    activeOp: null,
    activeOps: {},
    stageTotalsMs: emptyStageTotals(),
    totalDurationMs: 0,
    wallClockDurationMs: 0,
    agentDurationMs: 0,
    firstStartedAt: null,
    failureCount: 0,
    retryCount: 0,
    budgetViolationCount: 0,
    issueCount: 0,
    bottleneckStage: null,
    steps: [],
    trajectoryAudit: null,
  };
}

function summarizeTrajectoryAuditPublic(ta) {
  if (!ta || typeof ta !== 'object') return null;
  const budgetViolations = Array.isArray(ta.budgetViolations) ? ta.budgetViolations : [];
  let topBottlenecks = Array.isArray(ta.topBottlenecks) ? ta.topBottlenecks : null;
  if (!topBottlenecks && Array.isArray(ta.subagents) && ta.subagents.length > 0) {
    topBottlenecks = [...ta.subagents]
      .sort((a, b) => {
        const dDiff = (Number(b?.durationMs) || 0) - (Number(a?.durationMs) || 0);
        if (dDiff !== 0) return dDiff;
        return (Number(b?.plannerTurns) || 0) - (Number(a?.plannerTurns) || 0);
      })
      .slice(0, 3)
      .map((a) => ({
        role: a.role || a.kind || 'subagent',
        kind: a.kind || 'creator',
        durationMs: Number.isFinite(Number(a.durationMs)) ? Number(a.durationMs) : 0,
        plannerTurns: Number.isFinite(Number(a.plannerTurns)) ? Number(a.plannerTurns) : 0,
        toolCalls: Number.isFinite(Number(a.toolCalls)) ? Number(a.toolCalls) : 0,
      }));
  }
  return {
    ok: Boolean(ta.ok),
    evaluatedAt: ta.evaluatedAt || null,
    preflightRuns: Number(ta.preflightRuns || 0),
    domCheckRuns: Number(ta.domCheckRuns || 0),
    renderEncodeRuns: Number(ta.renderEncodeRuns || 0),
    subagentsCount: Number(ta.subagentsCount || (Array.isArray(ta.subagents) ? ta.subagents.length : 0)),
    tokenTotals: ta.tokenTotals || null,
    budgetViolations,
    ...(ta.agentStageTotalsMs && typeof ta.agentStageTotalsMs === 'object'
      ? { agentStageTotalsMs: ta.agentStageTotalsMs }
      : {}),
    topBottlenecks: topBottlenecks || [],
  };
}

function isNormalHandoffAttentionStep(st) {
  if (!st || st.status !== 'attention') return false;
  const detail = String(st.detail || '').trim();
  const auditStatus = String(st.meta?.visualAuditStatus || '').trim();
  return detail === 'pending_semantic_review' || auditStatus === 'pending_semantic_review';
}

function computeWallClockMetrics(steps, activeOps, totalDurationMs, nowMs = Date.now(), trajectoryAudit = null) {
  let minStart = Infinity;
  let maxEnd = -Infinity;
  let failureCount = 0;
  let retryCount = 0;
  for (const st of Array.isArray(steps) ? steps : []) {
    if (!st) continue;
    if (st.status === 'failed' || st.status === 'interrupted') {
      failureCount += 1;
    } else if (st.status === 'attention' && !isNormalHandoffAttentionStep(st)) {
      retryCount += 1;
    }
    const sMs = Date.parse(st.startedAt || '');
    const eMs = Date.parse(st.at || '');
    if (Number.isFinite(sMs) && sMs < minStart) minStart = sMs;
    if (Number.isFinite(eMs) && eMs > maxEnd) maxEnd = eMs;
  }
  const opList =
    activeOps && typeof activeOps === 'object'
      ? Object.values(activeOps).filter(Boolean)
      : [];
  for (const op of opList) {
    const opStart = Number(op.startedAtMs);
    if (Number.isFinite(opStart) && opStart < minStart) minStart = opStart;
    if (Number.isFinite(nowMs) && nowMs > maxEnd) maxEnd = nowMs;
  }
  const hasSpan = Number.isFinite(minStart) && Number.isFinite(maxEnd) && maxEnd >= minStart;
  const rawWall = hasSpan ? Math.round(maxEnd - minStart) : 0;
  const cliMs = Math.max(0, Number(totalDurationMs) || 0);
  const wallClockDurationMs = Math.max(cliMs, rawWall);
  const agentDurationMs = Math.max(0, wallClockDurationMs - cliMs);
  const budgetViolationCount = Array.isArray(trajectoryAudit?.budgetViolations)
    ? trajectoryAudit.budgetViolations.length
    : 0;
  return {
    firstStartedAt: Number.isFinite(minStart) ? new Date(minStart).toISOString() : null,
    wallClockDurationMs,
    agentDurationMs,
    failureCount,
    retryCount,
    budgetViolationCount,
    issueCount: failureCount + retryCount,
  };
}

function readRawJson(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function normalizeDoc(raw, projectId, { pidAlive, nowMs, skipOrphanCheckForOpId = null }) {
  if (!raw || typeof raw !== 'object') {
    return { doc: emptyTelemetry(projectId), cleanedOrphan: false };
  }
  const { stageTotalsMs } = computeAggregates(raw.stageTotalsMs);
  const steps = Array.isArray(raw.steps) ? raw.steps.slice(-MAX_STEPS_HISTORY) : [];
  const candidateOps = {};
  if (raw.activeOps && typeof raw.activeOps === 'object') {
    for (const [key, val] of Object.entries(raw.activeOps)) {
      if (val && typeof val === 'object') {
        const stg = STAGES.includes(val.stage) ? val.stage : (STAGES.includes(key) ? key : null);
        if (stg) candidateOps[stg] = { ...val, stage: stg };
      }
    }
  }
  if (raw.activeOp && typeof raw.activeOp === 'object' && STAGES.includes(raw.activeOp.stage)) {
    const stg = raw.activeOp.stage;
    const existing = candidateOps[stg];
    const rawTs = Number(raw.activeOp.updatedAtMs ?? raw.activeOp.startedAtMs) || 0;
    const exTs = existing ? (Number(existing.updatedAtMs ?? existing.startedAtMs) || 0) : -1;
    if (!existing || rawTs >= exTs) {
      candidateOps[stg] = { ...raw.activeOp, stage: stg };
    }
  }

  const activeOps = {};
  let cleanedOrphan = false;

  for (const op of Object.values(candidateOps)) {
    const isLease = op.mode === 'lease';
    const isSameClosingOp = skipOrphanCheckForOpId && op.id === skipOrphanCheckForOpId;
    const leaseExpiresMs = Number(op.expiresAtMs);
    const alive =
      isSameClosingOp ||
      (isLease
        ? Number.isFinite(leaseExpiresMs) && nowMs < leaseExpiresMs
        : Number.isInteger(op.pid) && pidAlive(op.pid));
    if (!alive) {
      const startedMs = Number(op.startedAtMs) || nowMs;
      const lastKnownMs =
        Number.isFinite(op.updatedAtMs) && op.updatedAtMs >= startedMs
          ? op.updatedAtMs
          : startedMs;
      const knownDurationMs = Math.max(0, Math.round(lastKnownMs - startedMs));
      if (STAGES.includes(op.stage) && knownDurationMs > 0) {
        stageTotalsMs[op.stage] += knownDurationMs;
      }
      steps.push({
        id: op.id || `op_${crypto.randomUUID().slice(0, 8)}`,
        stage: STAGES.includes(op.stage) ? op.stage : 'render',
        stepKey: String(op.stepKey || op.stage || 'step'),
        label: String(
          op.label ||
            op.stepKey ||
            (isLease ? 'Etapa finalizada por inactividad' : 'Operación interrumpida'),
        ),
        detail: isLease
          ? op.detail
            ? `${op.detail} · cierre automático por TTL`
            : 'Cierre automático por TTL'
          : op.detail
            ? `${op.detail} · proceso terminado`
            : 'Proceso terminado inesperadamente',
        durationMs: knownDurationMs,
        status: isLease ? 'expired' : 'interrupted',
        startedAt: new Date(startedMs).toISOString(),
        at: new Date(nowMs).toISOString(),
      });
      cleanedOrphan = true;
    } else {
      const clean = sanitizeStoredOp(op, nowMs);
      if (clean) activeOps[clean.stage] = clean;
    }
  }

  const agg = computeAggregates(stageTotalsMs);
  const primaryActiveOp = pickPrimaryActiveOp(activeOps);

  return {
    cleanedOrphan,
    doc: {
      schemaVersion: 1,
      projectId,
      updatedAt: cleanedOrphan ? new Date(nowMs).toISOString() : raw.updatedAt || null,
      activeOp: primaryActiveOp,
      activeOps,
      stageTotalsMs: agg.stageTotalsMs,
      totalDurationMs: agg.totalDurationMs,
      bottleneckStage: agg.bottleneckStage,
      steps: steps.slice(-MAX_STEPS_HISTORY),
      ...(raw.trajectoryAudit && typeof raw.trajectoryAudit === 'object'
        ? { trajectoryAudit: raw.trajectoryAudit }
        : {}),
    },
  };
}

function toPublicOp(op, nowMs, staleHeartbeatMs) {
  if (!op) return null;
  const lastBeatMs = Number.isFinite(op.updatedAtMs)
    ? Number(op.updatedAtMs)
    : Number(op.startedAtMs) || nowMs;
  const { updatedAtMs: _ignored, ...rest } = op;
  return {
    ...rest,
    heartbeatAtMs: lastBeatMs,
    stalled:
      op.mode === 'lease'
        ? false
        : Boolean(staleHeartbeatMs > 0 && nowMs - lastBeatMs > staleHeartbeatMs),
  };
}

function toPublicTelemetry(doc, { nowMs = Date.now(), staleHeartbeatMs = STALE_HEARTBEAT_MS } = {}) {
  if (!doc) return null;
  const activeOps = {};
  for (const [stg, op] of Object.entries(doc.activeOps || {})) {
    const pub = toPublicOp(op, nowMs, staleHeartbeatMs);
    if (pub) activeOps[stg] = pub;
  }
  const primary = pickPrimaryActiveOp(doc.activeOps || {}) || doc.activeOp || null;
  const activeOp = primary ? (activeOps[primary.stage] || toPublicOp(primary, nowMs, staleHeartbeatMs)) : null;
  const steps = doc.steps.slice(-MAX_STEPS_HISTORY);
  const trajectoryAudit = summarizeTrajectoryAuditPublic(doc.trajectoryAudit);
  const wall = computeWallClockMetrics(steps, doc.activeOps, doc.totalDurationMs, nowMs, doc.trajectoryAudit);
  return {
    schemaVersion: 1,
    projectId: doc.projectId,
    updatedAt: doc.updatedAt,
    activeOp,
    activeOps,
    stageTotalsMs: { ...doc.stageTotalsMs },
    totalDurationMs: doc.totalDurationMs,
    wallClockDurationMs: wall.wallClockDurationMs,
    agentDurationMs: wall.agentDurationMs,
    firstStartedAt: wall.firstStartedAt,
    failureCount: wall.failureCount,
    retryCount: wall.retryCount,
    budgetViolationCount: wall.budgetViolationCount,
    issueCount: wall.issueCount,
    bottleneckStage: doc.bottleneckStage,
    steps,
    trajectoryAudit,
  };
}

function syncPrimaryActiveOp(doc) {
  doc.activeOp = pickPrimaryActiveOp(doc.activeOps);
  return doc;
}

// The coordinator owns the outer clock. Studio steps and simultaneous agents run
// inside those phases, so adding either set of durations to the phases double counts.
const WORKFLOW_PHASES = {
  0: 'research', 1: 'voice', 2: 'flow', 3: 'direction', 4: 'production', 5: 'review', 6: 'render',
};

function workflowTiming(projectId, env, nowMs) {
  const dir = path.resolve(env.projectsRoot, projectId);
  const file = path.join(dir, 'work/workflow-events.jsonl');
  let lines;
  try {
    if (fs.realpathSync(file) !== path.join(fs.realpathSync(env.projectsRoot), projectId, 'work/workflow-events.jsonl')
        || !fs.statSync(file).isFile()) return null;
    lines = fs.readFileSync(file, 'utf8').split('\n');
  } catch { return null; }

  let run = null, first = null, last = 0, failureCount = 0, retryCount = 0, runCount = 0;
  let agentDurationMs = 0;
  const agents = new Set();
  const totals = {research: 0, voice: 0, flow: 0, direction: 0, animaticReview: 0, production: 0, review: 0, render: 0};
  function advance(to) {
    const elapsed = Math.max(0, to - last);
    totals[run.stage] += elapsed;
    if (agents.size) agentDurationMs += elapsed;
    last += elapsed;
  }
  for (const line of lines) {
    if (!line) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; } // Live append may still be in progress.
    const at = Date.parse(row?.timestamp);
    if (!Number.isFinite(at) || !row.runId) continue;
    if (row.event === 'run_start') {
      if (run?.id === row.runId) continue;
      if (run && !run.ended) failureCount += 1;
      if (run && (!run.ended || run.failed)) retryCount += 1;
      runCount += 1;
      agents.clear();
      first ??= at;
      last = Math.max(last, at);
      run = {id: row.runId, stage: 'research', phase: null, started: last};
      continue;
    }
    if (!run || run.ended || row.runId !== run.id) continue;
    advance(at);
    if (row.event === 'phase' && typeof row.phase === 'string') {
      run.phase = row.phase;
      run.stage = /^3\. Revisión/.test(row.phase) ? 'animaticReview' : WORKFLOW_PHASES[row.phase[0]] || run.stage;
      run.started = last;
    } else if (row.event === 'agent_start' && row.callId) {
      agents.add(row.callId);
    } else if (row.event === 'agent_end') {
      agents.delete(row.callId);
    } else if (row.event === 'run_end') {
      run.ended = true;
      run.failed = row.status === 'failed';
      if (run.failed) failureCount += 1;
    }
  }
  if (!run) return null;
  // Never let an abandoned run accumulate all the time until the next resume.
  const ownerFile = path.join(dir, '.workflow.lock.owner.json');
  const owner = !run.ended && !fs.lstatSync(ownerFile, {throwIfNoEntry: false})?.isSymbolicLink()
    ? readRawJson(ownerFile) : null;
  const active = Number.isInteger(owner?.pid) && owner.pid > 0 && env.pidAlive(owner.pid);
  if (active) advance(nowMs);
  const failed = !!run.failed || (!active && !run.ended);
  if (!active && !run.ended) failureCount += 1;
  const totalDurationMs = Object.values(totals).reduce((sum, ms) => sum + ms, 0);
  const wallClockDurationMs = last - first;
  const bottleneckStage = totalDurationMs
    ? Object.keys(totals).reduce((a, b) => totals[b] > totals[a] ? b : a) : null;
  return {
    stageTotalsMs: totals, totalDurationMs, wallClockDurationMs, agentDurationMs,
    firstStartedAt: new Date(first).toISOString(), updatedAt: new Date(last).toISOString(),
    failureCount, retryCount, issueCount: failureCount, bottleneckStage,
    workflow: {
      runCount, idleDurationMs: wallClockDurationMs - totalDurationMs,
      snapshotAtMs: nowMs, agentActive: active && agents.size > 0,
      progress: {
        active, failed, phase: run.phase, startedAtMs: run.started, phaseKey: run.stage,
        stage: run.stage === 'animaticReview' ? 'direction' : run.stage,
      },
    },
  };
}

function readProjectTelemetry(projectId, opts = {}) {
  if (!isValidProjectId(projectId)) return null;
  const env = resolveEnv(opts);
  const file = telemetryFile(projectId, opts);
  const raw = readRawJson(file);
  const nowMs = env.nowFn();
  const timing = workflowTiming(projectId, env, nowMs);
  function summary(doc) {
    const data = toPublicTelemetry(doc, {nowMs, staleHeartbeatMs: opts.staleHeartbeatMs ?? STALE_HEARTBEAT_MS});
    if (!timing) return data;
    const progress = timing.workflow.progress;
    if (progress.active && !data.activeOp) {
      data.activeOp = {stage: progress.stage, label: progress.phase, startedAtMs: progress.startedAtMs};
    }
    return {...data, ...timing};
  }
  const { doc, cleanedOrphan } = normalizeDoc(raw, projectId, { pidAlive: env.pidAlive, nowMs });
  if (cleanedOrphan && opts.persist !== false) {
    return withTelemetryLock(file, () => {
      const latestRaw = readRawJson(file);
      const locked = normalizeDoc(latestRaw, projectId, { pidAlive: env.pidAlive, nowMs });
      if (locked.cleanedOrphan) {
        atomicWrite(file, locked.doc);
      }
      return summary(locked.doc);
    });
  }
  return summary(doc);
}

function beginProjectStep(projectId, spec = {}, opts = {}) {
  const stage = spec.stage;
  if (!isValidProjectId(projectId) || !STAGES.includes(stage)) {
    return { noop: true, projectId: projectId || null };
  }
  const env = resolveEnv(opts);
  const file = telemetryFile(projectId, opts);
  return withTelemetryLock(file, () => {
    const nowMs = env.nowFn();
    const raw = readRawJson(file);
    const { doc } = normalizeDoc(raw, projectId, { pidAlive: env.pidAlive, nowMs });

    const stepKey = String(spec.stepKey || stage);
    const label = String(spec.label || stepKey);
    const detail = String(spec.detail || '');
    const pid = Number.isInteger(spec.pid) && spec.pid > 0 ? spec.pid : process.pid;
    const takeoverKeys = Array.isArray(spec.takeoverStepKeys) ? spec.takeoverStepKeys : [];

    const sameStageOp = doc.activeOps[stage] || null;
    const takeoverOp =
      (sameStageOp && (takeoverKeys.includes(sameStageOp.stepKey) || sameStageOp.mode === 'lease')
        ? sameStageOp
        : null) ||
      Object.values(doc.activeOps).find((op) => op && takeoverKeys.includes(op.stepKey)) ||
      null;

    if (takeoverOp) {
      const inheritedStart = Number(takeoverOp.startedAtMs) || nowMs;
      const inheritedId = takeoverOp.id || `op_${crypto.randomUUID().slice(0, 10)}`;
      if (takeoverOp.stage !== stage) {
        delete doc.activeOps[takeoverOp.stage];
      }
      doc.activeOps[stage] = {
        id: inheritedId,
        pid,
        stage,
        stepKey,
        label,
        detail,
        startedAtMs: inheritedStart,
        updatedAtMs: nowMs,
      };
      syncPrimaryActiveOp(doc);
      doc.updatedAt = new Date(nowMs).toISOString();
      atomicWrite(file, doc);
      return {
        noop: false,
        nested: false,
        id: inheritedId,
        projectId,
        stage,
        stepKey,
        label,
        startedAtMs: inheritedStart,
      };
    }

    if (sameStageOp) {
      if (spec.propagateDetailToParent && (detail || label)) {
        doc.activeOps[stage] = {
          ...sameStageOp,
          detail: detail || label,
          updatedAtMs: nowMs,
        };
        syncPrimaryActiveOp(doc);
        doc.updatedAt = new Date(nowMs).toISOString();
        atomicWrite(file, doc);
      }

      return {
        noop: false,
        nested: true,
        parentOpId: sameStageOp.id,
        projectId,
        stage,
        stepKey,
        label,
        startedAtMs: nowMs,
      };
    }

    const id = `op_${crypto.randomUUID().slice(0, 10)}`;
    doc.activeOps[stage] = {
      id,
      pid,
      stage,
      stepKey,
      label,
      detail,
      startedAtMs: nowMs,
      updatedAtMs: nowMs,
    };
    syncPrimaryActiveOp(doc);
    doc.updatedAt = new Date(nowMs).toISOString();
    atomicWrite(file, doc);
    return {
      noop: false,
      nested: false,
      id,
      projectId,
      stage,
      stepKey,
      label,
      startedAtMs: nowMs,
    };
  });
}

function updateProjectStep(projectIdOrHandle, patch = {}, opts = {}) {
  const handle =
    typeof projectIdOrHandle === 'object' && projectIdOrHandle !== null ? projectIdOrHandle : null;
  const projectId = handle ? handle.projectId : projectIdOrHandle;
  if (handle?.noop || !isValidProjectId(projectId)) return null;

  const env = resolveEnv(opts);
  const file = telemetryFile(projectId, opts);
  return withTelemetryLock(file, () => {
    const nowMs = env.nowFn();
    const raw = readRawJson(file);
    if (!raw) return null;
    const { doc } = normalizeDoc(raw, projectId, {
      pidAlive: env.pidAlive,
      nowMs,
      skipOrphanCheckForOpId: handle?.id || null,
    });

    let targetOp = null;
    if (handle) {
      const targetId = handle.nested ? handle.parentOpId : handle.id;
      targetOp =
        Object.values(doc.activeOps).find((op) => op && op.id === targetId) ||
        null;
      if (!targetOp) return toPublicTelemetry(doc, { nowMs });
    } else {
      const requestedStage = patch.stage && STAGES.includes(patch.stage) ? patch.stage : null;
      targetOp = requestedStage ? doc.activeOps[requestedStage] : doc.activeOp;
      if (!targetOp) return toPublicTelemetry(doc, { nowMs });
    }

    if (!handle?.nested && patch.label !== undefined) {
      targetOp.label = String(patch.label || '');
    }
    if (patch.detail !== undefined) {
      targetOp.detail = String(patch.detail || '');
    }
    if (!handle?.nested && Number.isInteger(patch.pid) && patch.pid > 0) {
      targetOp.pid = patch.pid;
    }
    targetOp.updatedAtMs = nowMs;
    doc.activeOps[targetOp.stage] = targetOp;
    syncPrimaryActiveOp(doc);
    doc.updatedAt = new Date(nowMs).toISOString();
    atomicWrite(file, doc);
    return toPublicTelemetry(doc, { nowMs });
  });
}

function endProjectStep(handle, outcome = {}, opts = {}) {
  if (!handle || handle.noop || handle.nested || !isValidProjectId(handle.projectId)) {
    return null;
  }
  const env = resolveEnv(opts);
  const file = telemetryFile(handle.projectId, opts);
  return withTelemetryLock(file, () => {
    const nowMs = env.nowFn();
    const raw = readRawJson(file);
    const { doc } = normalizeDoc(raw, handle.projectId, {
      pidAlive: env.pidAlive,
      nowMs,
      skipOrphanCheckForOpId: handle.id,
    });

    const matchingActive =
      Object.values(doc.activeOps).find((op) => op && op.id === handle.id) || null;
    const startedMs = Number(matchingActive?.startedAtMs ?? handle.startedAtMs ?? nowMs);
    const durationMs = Math.max(0, Math.round(nowMs - startedMs));
    const stage = STAGES.includes(handle.stage) ? handle.stage : matchingActive?.stage || 'render';
    const finalLabel = String(outcome.label ?? matchingActive?.label ?? handle.label ?? handle.stepKey ?? stage);
    const finalDetail = String(
      outcome.detail !== undefined ? outcome.detail : (matchingActive?.detail ?? ''),
    );
    const status = outcome.status || 'ok';

    doc.stageTotalsMs[stage] = Math.max(0, Math.round((doc.stageTotalsMs[stage] || 0) + durationMs));
    doc.steps.push({
      id: handle.id,
      stage,
      stepKey: String(handle.stepKey || matchingActive?.stepKey || stage),
      label: finalLabel,
      detail: finalDetail,
      durationMs,
      status,
      startedAt: new Date(startedMs).toISOString(),
      at: new Date(nowMs).toISOString(),
      ...(outcome.meta && typeof outcome.meta === 'object' ? { meta: outcome.meta } : {}),
    });
    doc.steps = doc.steps.slice(-MAX_STEPS_HISTORY);
    if (matchingActive) {
      delete doc.activeOps[matchingActive.stage];
    }
    syncPrimaryActiveOp(doc);
    const agg = computeAggregates(doc.stageTotalsMs);
    doc.stageTotalsMs = agg.stageTotalsMs;
    doc.totalDurationMs = agg.totalDurationMs;
    doc.bottleneckStage = agg.bottleneckStage;
    doc.updatedAt = new Date(nowMs).toISOString();
    atomicWrite(file, doc);
    return toPublicTelemetry(doc, { nowMs });
  });
}

function recordCompletedProjectStep(projectId, spec = {}, opts = {}) {
  const stage = spec.stage;
  if (!isValidProjectId(projectId) || !STAGES.includes(stage)) return null;
  const env = resolveEnv(opts);
  const file = telemetryFile(projectId, opts);
  return withTelemetryLock(file, () => {
    const nowMs = env.nowFn();
    const raw = readRawJson(file);
    const { doc } = normalizeDoc(raw, projectId, { pidAlive: env.pidAlive, nowMs });
    const startedMs = Number.isFinite(spec.startedAtMs) ? Number(spec.startedAtMs) : nowMs;
    const durationMs = Math.max(
      0,
      Math.round(Number.isFinite(spec.durationMs) ? Number(spec.durationMs) : nowMs - startedMs),
    );
    const sameActiveStage = Boolean(doc.activeOps[stage]);
    if (!sameActiveStage) {
      doc.stageTotalsMs[stage] = Math.max(0, Math.round((doc.stageTotalsMs[stage] || 0) + durationMs));
    }
    doc.steps.push({
      id: `op_${crypto.randomUUID().slice(0, 10)}`,
      stage,
      stepKey: String(spec.stepKey || stage),
      label: String(spec.label || spec.stepKey || stage),
      detail: String(spec.detail || ''),
      durationMs,
      status: spec.status || 'ok',
      startedAt: new Date(startedMs).toISOString(),
      at: new Date(nowMs).toISOString(),
    });
    doc.steps = doc.steps.slice(-MAX_STEPS_HISTORY);
    const agg = computeAggregates(doc.stageTotalsMs);
    doc.stageTotalsMs = agg.stageTotalsMs;
    doc.totalDurationMs = agg.totalDurationMs;
    doc.bottleneckStage = agg.bottleneckStage;
    doc.updatedAt = new Date(nowMs).toISOString();
    atomicWrite(file, doc);
    return toPublicTelemetry(doc, { nowMs });
  });
}

function startStepHeartbeat(handle, intervalMs = 3000, opts = {}) {
  if (!handle || handle.noop) return () => {};
  const ms = Math.max(500, Number(intervalMs) || 3000);
  const timer = setInterval(() => {
    try {
      updateProjectStep(handle, {}, opts);
    } catch {}
  }, ms);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
}

async function withProjectStep(projectId, spec, fn, opts = {}) {
  const handle = beginProjectStep(projectId, spec, opts);
  const stopBeat = startStepHeartbeat(handle, spec?.heartbeatMs || 3000, opts);
  try {
    const result = await fn(handle);
    stopBeat();
    endProjectStep(handle, { status: 'ok' }, opts);
    return result;
  } catch (err) {
    stopBeat();
    endProjectStep(handle, { status: 'failed', detail: err?.message || 'Error' }, opts);
    throw err;
  }
}

function findProjectIdByEpisodeId(episodeId, opts = {}) {
  if (!episodeId || typeof episodeId !== 'string') return null;
  const target = episodeId.trim();
  if (!target) return null;
  const { projectsRoot, studioData } = resolveEnv(opts);
  const projectsList = readRawJson(path.join(studioData, 'projects.json'));
  if (!Array.isArray(projectsList)) return null;

  for (const proj of projectsList) {
    const pid = proj?.id;
    if (!isValidProjectId(pid)) continue;
    const manifest = readRawJson(path.join(projectsRoot, pid, 'manifest.json'));
    if (manifest?.episodeId === target) return pid;
  }

  for (const proj of projectsList) {
    const pid = proj?.id;
    if (!isValidProjectId(pid)) continue;
    const ptrHash = crypto.createHash('sha256').update(String(pid)).digest('hex').slice(0, 32);
    const ptr = readRawJson(path.join(studioData, 'stage3/projects', `${ptrHash}.json`));
    if (ptr?.jobId) {
      const job = readRawJson(path.join(studioData, 'stage3/jobs', ptr.jobId, 'job.json'));
      if (job?.episodeId === target) return pid;
    }
  }
  return null;
}

function resolveProjectIdFromOutPath(filePath, opts = {}) {
  if (!filePath || typeof filePath !== 'string') return null;
  const { projectsRoot } = resolveEnv(opts);
  const episodesRoot = path.resolve(projectsRoot, 'episodes');
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(episodesRoot + path.sep)) return null;
  const rel = path.relative(episodesRoot, resolved);
  const episodeId = rel.split(path.sep)[0];
  if (!episodeId) return null;
  return findProjectIdByEpisodeId(episodeId, opts);
}

function resetStages(projectId, stageIds = ['flow', 'montage'], opts = {}) {
  if (!isValidProjectId(projectId)) return null;
  const targetStages = new Set(
    (Array.isArray(stageIds) ? stageIds : [stageIds]).filter((s) => STAGES.includes(s)),
  );
  const env = resolveEnv(opts);
  const file = telemetryFile(projectId, opts);
  return withTelemetryLock(file, () => {
    const nowMs = env.nowFn();
    const raw = readRawJson(file);
    if (!raw) return emptyTelemetry(projectId);
    const { doc } = normalizeDoc(raw, projectId, { pidAlive: env.pidAlive, nowMs });
    doc.steps = doc.steps.filter((st) => st && !targetStages.has(st.stage));
    for (const stage of targetStages) {
      delete doc.activeOps[stage];
      doc.stageTotalsMs[stage] = 0;
    }
    syncPrimaryActiveOp(doc);
    const agg = computeAggregates(doc.stageTotalsMs);
    doc.stageTotalsMs = agg.stageTotalsMs;
    doc.totalDurationMs = agg.totalDurationMs;
    doc.bottleneckStage = agg.bottleneckStage;
    doc.updatedAt = new Date(nowMs).toISOString();
    atomicWrite(file, doc);
    return toPublicTelemetry(doc, { nowMs });
  });
}

const DEFAULT_STAGE_LABELS = {
  research: 'Investigando tema, fuentes y redactando guion (Etapa 0)',
  voice: 'Preparando voz maestra 1.0x y bloques (Etapa 1)',
  story: 'Diseñando Historia Visual y actos (Etapa 2)',
  flow: 'Generando clips de Ciro en Google Flow (Etapa 3)',
  montage: 'Sincronizando montaje base 1.0x (Etapa 3)',
  direction: 'Dirigiendo ritmo, polaridad y SFX (Etapa 4)',
  assets: 'Preparando activos visuales y escenas (Etapa 4)',
  render: 'Auditando fotogramas QA y renderizando 1080×1920 (Etapa 5)',
};

function resolveLeaseTtlMs(ttlSec) {
  const n = Number(ttlSec);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LEASE_TTL_MS;
  return Math.max(5000, Math.min(MAX_LEASE_TTL_MS, Math.round(n * 1000)));
}

function setStageActivity(projectId, spec = {}, opts = {}) {
  const stage = String(spec.stage || '').trim();
  if (!isValidProjectId(projectId) || !STAGES.includes(stage)) return null;
  const env = resolveEnv(opts);
  const file = telemetryFile(projectId, opts);
  return withTelemetryLock(file, () => {
    const nowMs = env.nowFn();
    const raw = readRawJson(file);
    const { doc } = normalizeDoc(raw, projectId, { pidAlive: env.pidAlive, nowMs });

    const existingSameStage = doc.activeOps[stage] || null;
    if (existingSameStage && existingSameStage.mode !== 'lease' && !spec.force) {
      return toPublicTelemetry(doc, { nowMs });
    }

    const ttlMs = resolveLeaseTtlMs(spec.ttlSec);
    const stepKey = String(spec.stepKey || `${stage}.live`);
    const hasLabel = spec.label !== undefined && String(spec.label).trim() !== '';
    const hasDetail = spec.detail !== undefined;

    if (existingSameStage && existingSameStage.mode === 'lease') {
      doc.activeOps[stage] = {
        ...existingSameStage,
        stepKey: spec.stepKey ? stepKey : existingSameStage.stepKey,
        label: hasLabel ? String(spec.label).trim() : (existingSameStage.label || DEFAULT_STAGE_LABELS[stage] || stage),
        detail: hasDetail ? String(spec.detail || '').trim() : existingSameStage.detail,
        updatedAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
      };
      syncPrimaryActiveOp(doc);
      doc.updatedAt = new Date(nowMs).toISOString();
      atomicWrite(file, doc);
      return toPublicTelemetry(doc, { nowMs });
    }

    doc.activeOps[stage] = {
      id: `op_${crypto.randomUUID().slice(0, 10)}`,
      mode: 'lease',
      pid: 0,
      stage,
      stepKey,
      label: hasLabel ? String(spec.label).trim() : (DEFAULT_STAGE_LABELS[stage] || stage),
      detail: hasDetail ? String(spec.detail || '').trim() : '',
      startedAtMs: nowMs,
      updatedAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
    };
    syncPrimaryActiveOp(doc);
    doc.updatedAt = new Date(nowMs).toISOString();
    atomicWrite(file, doc);
    return toPublicTelemetry(doc, { nowMs });
  });
}

function clearStageActivity(projectId, spec = {}, opts = {}) {
  if (!isValidProjectId(projectId)) return null;
  const targetStage = spec.stage ? String(spec.stage).trim() : null;
  const env = resolveEnv(opts);
  const file = telemetryFile(projectId, opts);
  return withTelemetryLock(file, () => {
    const nowMs = env.nowFn();
    const raw = readRawJson(file);
    if (!raw) return emptyTelemetry(projectId);
    const { doc, cleanedOrphan } = normalizeDoc(raw, projectId, { pidAlive: env.pidAlive, nowMs });

    const candidates = targetStage
      ? (doc.activeOps[targetStage] ? [doc.activeOps[targetStage]] : [])
      : Object.values(doc.activeOps);
    const clearable = candidates.filter((op) => op && (op.mode === 'lease' || Boolean(spec.force)));

    if (!clearable.length) {
      if (cleanedOrphan) atomicWrite(file, doc);
      return toPublicTelemetry(doc, { nowMs });
    }

    for (const prevOp of clearable) {
      const startedMs = Number(prevOp.startedAtMs) || nowMs;
      const durationMs = Math.max(0, Math.round(nowMs - startedMs));
      const stage = STAGES.includes(prevOp.stage) ? prevOp.stage : 'render';
      doc.stageTotalsMs[stage] = Math.max(0, Math.round((doc.stageTotalsMs[stage] || 0) + durationMs));
      doc.steps.push({
        id: prevOp.id || `op_${crypto.randomUUID().slice(0, 10)}`,
        stage,
        stepKey: String(prevOp.stepKey || stage),
        label: String(spec.label || prevOp.label || prevOp.stepKey || stage),
        detail: String(spec.detail !== undefined ? spec.detail : (prevOp.detail || '')),
        durationMs,
        status: spec.status || 'ok',
        startedAt: new Date(startedMs).toISOString(),
        at: new Date(nowMs).toISOString(),
      });
      delete doc.activeOps[stage];
    }
    doc.steps = doc.steps.slice(-MAX_STEPS_HISTORY);
    syncPrimaryActiveOp(doc);
    const agg = computeAggregates(doc.stageTotalsMs);
    doc.stageTotalsMs = agg.stageTotalsMs;
    doc.totalDurationMs = agg.totalDurationMs;
    doc.bottleneckStage = agg.bottleneckStage;
    doc.updatedAt = new Date(nowMs).toISOString();
    atomicWrite(file, doc);
    return toPublicTelemetry(doc, { nowMs });
  });
}

function createTelemetry(boundOpts = {}) {
  return {
    STAGES,
    DEFAULT_LEASE_TTL_MS,
    isValidProjectId,
    telemetryFile: (projectId, extra) => telemetryFile(projectId, { ...boundOpts, ...extra }),
    readProjectTelemetry: (projectId, extra) => readProjectTelemetry(projectId, { ...boundOpts, ...extra }),
    beginProjectStep: (projectId, spec, extra) => beginProjectStep(projectId, spec, { ...boundOpts, ...extra }),
    updateProjectStep: (target, patch, extra) => updateProjectStep(target, patch, { ...boundOpts, ...extra }),
    endProjectStep: (handle, outcome, extra) => endProjectStep(handle, outcome, { ...boundOpts, ...extra }),
    setStageActivity: (projectId, spec, extra) => setStageActivity(projectId, spec, { ...boundOpts, ...extra }),
    clearStageActivity: (projectId, spec, extra) => clearStageActivity(projectId, spec, { ...boundOpts, ...extra }),
    recordCompletedProjectStep: (projectId, spec, extra) =>
      recordCompletedProjectStep(projectId, spec, { ...boundOpts, ...extra }),
    resetStages: (projectId, stageIds, extra) => resetStages(projectId, stageIds, { ...boundOpts, ...extra }),
    withProjectStep: (projectId, spec, fn, extra) => withProjectStep(projectId, spec, fn, { ...boundOpts, ...extra }),
    startStepHeartbeat: (handle, intervalMs, extra) =>
      startStepHeartbeat(handle, intervalMs, { ...boundOpts, ...extra }),
    findProjectIdByEpisodeId: (episodeId, extra) => findProjectIdByEpisodeId(episodeId, { ...boundOpts, ...extra }),
    resolveProjectIdFromOutPath: (filePath, extra) => resolveProjectIdFromOutPath(filePath, { ...boundOpts, ...extra }),
  };
}

module.exports = {
  STAGES,
  STALE_HEARTBEAT_MS,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_STAGE_LABELS,
  isValidProjectId,
  telemetryFile,
  readProjectTelemetry,
  beginProjectStep,
  updateProjectStep,
  endProjectStep,
  setStageActivity,
  clearStageActivity,
  recordCompletedProjectStep,
  resetStages,
  startStepHeartbeat,
  withProjectStep,
  findProjectIdByEpisodeId,
  resolveProjectIdFromOutPath,
  createTelemetry,
};
