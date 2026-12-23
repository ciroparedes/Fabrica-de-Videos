'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {setTimeout, clearTimeout} = require('node:timers');
const core = require('./projects.cjs');
const fileLock = require('./file-lock.cjs');
const defaultRealCfg = require('./config.cjs');
const {cfg} = core;
const REAL_REPO_ROOT = path.resolve(__dirname, '../..');
const REAL_REPO_PROJECTS_ROOT = path.join(REAL_REPO_ROOT, 'projects');

function activeVisionBinaryNames(studioRoot) {
  const keep = new Set();
  const specs = [
    {prefix: 'vision-person-matte-', file: path.join(studioRoot, 'scripts/vision-person-matte.swift')},
    {prefix: 'vision-shots-', file: path.join(studioRoot, 'scripts/vision-shots.swift')},
    {prefix: 'semantic-embed-', file: path.join(studioRoot, 'scripts/semantic-embed.swift')},
  ];
  for (const {prefix, file} of specs) {
    if (fs.existsSync(file)) {
      try {
        const sha12 = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12);
        keep.add(`${prefix}${sha12}`);
      } catch {}
    }
  }
  return keep;
}

function pruneObsoleteVisionBinaries(visionDir, studioRoot) {
  const removed = [];
  let bytesFreed = 0;
  if (!visionDir || !fs.existsSync(visionDir)) {
    return {removed, bytesFreed};
  }
  const keep = activeVisionBinaryNames(studioRoot);
  for (const entry of fs.readdirSync(visionDir, {withFileTypes: true})) {
    if (!entry.isFile()) continue;
    if (!/^(?:vision-person-matte|vision-shots|semantic-embed)-[a-f0-9]{12}$/i.test(entry.name)) continue;
    if (keep.has(entry.name)) continue;
    const full = path.join(visionDir, entry.name);
    try {
      const sz = fs.statSync(full).size;
      fs.rmSync(full, {force: true});
      removed.push(entry.name);
      bytesFreed += sz;
    } catch {}
  }
  return {removed, bytesFreed};
}

function directoryBytes(targetDir) {
  if (!targetDir || !fs.existsSync(targetDir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(targetDir, {withFileTypes: true})) {
    const full = path.join(targetDir, entry.name);
    try {
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) total += directoryBytes(full);
      else if (st.isFile()) total += st.size;
    } catch {}
  }
  return total;
}

function assertNoActiveOperations(projectsRoot, {flowRuntimeRoot = cfg.flowRuntimeRoot, workspaceBase = null} = {}) {
  if (projectsRoot && fs.existsSync(projectsRoot)) {
    for (const entry of fs.readdirSync(projectsRoot, {withFileTypes: true})) {
      if (!entry.isDirectory()) continue;
      const opLock = path.join(projectsRoot, entry.name, '.operation.lock');
      const opInfo = fileLock.inspectActiveLock(opLock, {cfg});
      if (opInfo.active && opInfo.holder?.pid !== process.pid) {
        throw new Error(
          `Hay una operación activa en "${entry.name}" (PID ${opInfo.holder?.pid ?? '?'}, acción ${opInfo.holder?.action || 'desconocida'}). Espera a que termine antes de purgar.`,
        );
      }
      const wfLock = path.join(projectsRoot, entry.name, '.workflow.lock');
      const wfInfo = fileLock.inspectActiveLock(wfLock);
      if (wfInfo.active && wfInfo.holder?.pid !== process.pid) {
        throw new Error(
          `Hay una corrida de workflow activa en "${entry.name}" (PID ${wfInfo.holder?.pid ?? '?'}). Espera a que termine antes de purgar.`,
        );
      }
    }

    const episodesDir = path.join(projectsRoot, 'episodes');
    if (fs.existsSync(episodesDir)) {
      for (const epEnt of fs.readdirSync(episodesDir, {withFileTypes: true})) {
        if (!epEnt.isDirectory()) continue;
        const semDir = path.join(episodesDir, epEnt.name, 'work', '.dom-check-sem');
        if (!fs.existsSync(semDir)) continue;
        for (const slotEnt of fs.readdirSync(semDir, {withFileTypes: true})) {
          if (!slotEnt.isFile() || !/^slot-\d+\.lock$/i.test(slotEnt.name)) continue;
          const slotPath = path.join(semDir, slotEnt.name);
          const slotInfo = fileLock.inspectActiveLock(slotPath, {cfg});
          if (slotInfo.active && slotInfo.holder?.pid !== process.pid) {
            throw new Error(
              `Hay un chequeo DOM activo en "${epEnt.name}" (${slotEnt.name}, PID ${slotInfo.holder?.pid ?? '?'}). Espera a que termine antes de purgar.`,
            );
          }
        }
      }
    }
  }

  const flowLockCandidates = new Set();
  if (flowRuntimeRoot) flowLockCandidates.add(path.resolve(flowRuntimeRoot, '.flow.lock'));
  if (workspaceBase) flowLockCandidates.add(path.resolve(workspaceBase, '.runtime/flow/.flow.lock'));
  for (const flowLockPath of flowLockCandidates) {
    const flowInfo = fileLock.inspectActiveLock(flowLockPath, {coordinationRoot: path.dirname(flowLockPath)});
    if (flowInfo.active && flowInfo.holder?.pid !== process.pid) {
      throw new Error(
        `Hay una operación de Flow activa (PID ${flowInfo.holder?.pid ?? '?'}, acción ${flowInfo.holder?.action || 'flow'}). Espera a que termine antes de purgar.`,
      );
    }
  }
}

function archiveCompactTelemetryBeforePurge({
  projectsRoot = cfg.projectsRoot,
  studioData = cfg.studioData,
  archiveFile,
  archivedFinals = [],
  maintenanceToken = null,
} = {}) {
  if (!archiveFile || !projectsRoot || !fs.existsSync(projectsRoot)) {
    return {archivedCount: 0, archiveFile: archiveFile || null};
  }
  const absArchive = path.resolve(archiveFile);
  const deliveredByProj = new Map();
  for (const row of archivedFinals || []) {
    if (row?.projectId) deliveredByProj.set(row.projectId, row);
  }
  const projectsIndex = core.read(path.join(studioData, 'projects.json'), []);
  const projMetaById = new Map(
    (Array.isArray(projectsIndex) ? projectsIndex : []).filter(p => p?.id).map(p => [p.id, p]),
  );

  const summaries = [];
  for (const entry of fs.readdirSync(projectsRoot, {withFileTypes: true})) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (['episodes', 'studio-data', 'exports'].includes(entry.name)) continue;
    const projDir = path.join(projectsRoot, entry.name);
    const telPath = path.join(projDir, 'telemetry.json');
    const manPath = path.join(projDir, 'manifest.json');
    const tel = core.read(telPath, null);
    const man = core.read(manPath, null);
    if (!tel && !man) continue;

    const projectId = tel?.projectId || man?.id || entry.name;
    const delivered = deliveredByProj.get(projectId) || null;
    const idxRec = projMetaById.get(projectId) || null;
    const steps = Array.isArray(tel?.steps) ? tel.steps : (Array.isArray(tel?.stepsHistory) ? tel.stepsHistory : []);
    const startedAt = tel?.startedAt || steps[0]?.startedAt || idxRec?.createdAt || null;
    const finishedAt =
      man?.render?.finishedAt ||
      tel?.updatedAt ||
      steps.at(-1)?.endedAt ||
      steps.at(-1)?.finishedAt ||
      null;
    const startMs = startedAt ? Date.parse(startedAt) : NaN;
    const endMs = finishedAt ? Date.parse(finishedAt) : NaN;
    const wallClockMs = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs ? endMs - startMs : null;

    const stagesSummary = {};
    for (const s of steps) {
      const stKey = s?.stage || 'other';
      if (!stagesSummary[stKey]) stagesSummary[stKey] = {count: 0, failed: 0, totalMs: 0};
      stagesSummary[stKey].count += 1;
      if (s?.status === 'failed') stagesSummary[stKey].failed += 1;
      if (Number.isFinite(Number(s?.durationMs))) stagesSummary[stKey].totalMs += Number(s.durationMs);
    }

    const traj = tel?.trajectoryAudit || null;
    const trajectorySummary = traj
      ? {
          ok: Boolean(traj.ok),
          runner: traj.runner || null,
          subagentsCount: Number(traj.subagentsCount || 0),
          preflightRuns: Number(traj.preflightRuns || 0),
          renderEncodeRuns: Number(traj.renderEncodeRuns || 0),
          violationCodes: Array.isArray(traj.budgetViolations) ? traj.budgetViolations.map(v => v?.code).filter(Boolean) : [],
        }
      : null;

    const deliveredSha256 = delivered?.sha256 || man?.render?.sha256 || null;
    const deliveredDir = delivered?.deliveredDir || (man?.render?.deliveredFile ? path.dirname(man.render.deliveredFile) : null);
    summaries.push({
      archivedAt: new Date().toISOString(),
      projectId,
      name: man?.name || idxRec?.name || projectId,
      episodeId: man?.episodeId || null,
      status: delivered ? 'delivered' : (man?.render?.status || 'in_progress'),
      deliveredDir,
      deliveredSha256,
      startedAt,
      finishedAt,
      wallClockMs,
      stagesSummary,
      trajectorySummary,
    });
  }

  if (summaries.length === 0) {
    return {archivedCount: 0, archiveFile: absArchive};
  }

  let archivedCount = 0;
  fileLock.withFileLockSync(
    `${absArchive}.lock`,
    {action: 'purge.telemetry-archive', timeoutMs: 3000, busyCode: 'TELEMETRY_ARCHIVE_BUSY', maintenanceToken, cfg},
    () => {
      fs.mkdirSync(path.dirname(absArchive), {recursive: true});
      const seenKeys = new Set();
      if (fs.existsSync(absArchive)) {
        const existingLines = fs.readFileSync(absArchive, 'utf8').split('\n');
        for (const line of existingLines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            if (parsed?.projectId) {
              seenKeys.add(`${parsed.projectId}::${parsed.deliveredSha256 || parsed.finishedAt || ''}`);
            }
          } catch {}
        }
      }
      const toAppend = [];
      for (const row of summaries) {
        const key = `${row.projectId}::${row.deliveredSha256 || row.finishedAt || ''}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        toAppend.push(JSON.stringify(row));
      }
      if (toAppend.length > 0) {
        fs.appendFileSync(absArchive, toAppend.join('\n') + '\n', 'utf8');
        archivedCount = toAppend.length;
      }
    },
  );

  return {archivedCount, archiveFile: absArchive};
}

function pruneRuntimeVisualSheetsAndStudioLogs(workspaceBase) {
  const prunedVisualStyleSheets = [];
  const prunedStudioLogs = [];
  let bytesFreed = 0;
  if (!workspaceBase) return {prunedVisualStyleSheets, prunedStudioLogs, bytesFreed};

  const runtimeDir = path.join(workspaceBase, '.runtime');
  const sheetsDir = path.join(runtimeDir, 'visual-style-sheets');
  if (fs.existsSync(sheetsDir)) {
    for (const entry of fs.readdirSync(sheetsDir, {withFileTypes: true})) {
      if (!entry.isFile() || !/\.jpe?g$/i.test(entry.name)) continue;
      const full = path.join(sheetsDir, entry.name);
      try {
        const sz = fs.statSync(full).size;
        fs.rmSync(full, {force: true});
        prunedVisualStyleSheets.push(entry.name);
        bytesFreed += sz;
      } catch {}
    }
  }

  if (fs.existsSync(runtimeDir)) {
    const studioLock = fileLock.inspectActiveLock(path.join(runtimeDir, 'studio-server.lock'));
    const liveTokens = new Set();
    if (studioLock.active && studioLock.holder) {
      if (studioLock.holder.pid) liveTokens.add(String(studioLock.holder.pid));
      if (studioLock.holder.port) liveTokens.add(String(studioLock.holder.port));
    }
    for (const entry of fs.readdirSync(runtimeDir, {withFileTypes: true})) {
      if (!entry.isFile() || !/^studio-(?!server\.lock$)/i.test(entry.name)) continue;
      const isLiveStudioArtifact = [...liveTokens].some(
        tok =>
          entry.name === `studio-${tok}.log` ||
          entry.name === `studio-server-${tok}.log` ||
          entry.name.startsWith(`studio-${tok}.`) ||
          entry.name.startsWith(`studio-server-${tok}.`),
      );
      if (isLiveStudioArtifact) continue;
      const full = path.join(runtimeDir, entry.name);
      try {
        const sz = fs.statSync(full).size;
        fs.rmSync(full, {force: true});
        prunedStudioLogs.push(entry.name);
        bytesFreed += sz;
      } catch {}
    }
  }

  return {prunedVisualStyleSheets, prunedStudioLogs, bytesFreed};
}

function collectFinishedRendersForArchive() {
  const candidates = new Map();
  const projectsIndexFile = path.join(cfg.studioData, 'projects.json');
  const registered = core.read(projectsIndexFile, []);
  if (Array.isArray(registered)) {
    for (const proj of registered) {
      if (!proj?.id) continue;
      candidates.set(proj.id, {id: proj.id, name: proj.name || proj.id});
    }
  }
  if (fs.existsSync(cfg.projectsRoot)) {
    for (const entry of fs.readdirSync(cfg.projectsRoot, {withFileTypes: true})) {
      if (!entry.isDirectory()) continue;
      const mFile = path.join(cfg.projectsRoot, entry.name, 'manifest.json');
      if (!fs.existsSync(mFile)) continue;
      const m = core.read(mFile, null);
      if (m?.id && !candidates.has(m.id)) {
        candidates.set(m.id, {id: m.id, name: m.name || m.id});
      }
    }
  }

  const archivedFinals = [];
  for (const {id, name} of candidates.values()) {
    const manifest = core.read(path.join(cfg.projectsRoot, id, 'manifest.json'), null);
    if (!manifest || manifest.preview || manifest.render?.status !== 'ready') continue;
    const request = core.editorial.workflowRequest(id,{cfg});
    if (request?.delivery === 'creative' || (request?.delivery && !manifest.render.file)) continue;
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(manifest.episodeId || '')) continue;
    const episodeDir = path.join(cfg.episodesRoot, manifest.episodeId);
    const finalMp4 = path.join(episodeDir, 'output/final.mp4');
    if (manifest.render.file && manifest.render.file !== path.relative(cfg.root, finalMp4)) continue;
    if (!fs.existsSync(finalMp4) || fs.realpathSync(finalMp4) !== path.join(fs.realpathSync(cfg.episodesRoot), manifest.episodeId, 'output/final.mp4')) continue;
    const stat = fs.statSync(finalMp4);
    if (!stat.isFile() || stat.size <= 0) continue;
    const actualSha = core.fileHash(finalMp4);
    if (manifest.render?.sha256 && manifest.render.sha256 !== actualSha) continue;
    const saved = core.archiveFinalToDeliveryDir({
      projectName: name || manifest.name || id,
      projectId: id,
      finalFile: finalMp4,
      expectedSha256: actualSha,
      deliveryDir: cfg.deliveryDir,
      episodeDir,
    });
    archivedFinals.push({
      projectId: id,
      projectName: name || manifest.name || id,
      deliveredDir: saved.dir,
      deliveredFile: saved.file,
      deliveredCoverFile: saved.coverFile,
      coverStatus: saved.coverStatus,
      deliveredMarkdownFile: saved.markdownFile,
      sha256: saved.sha256,
      reused: saved.reused,
    });
  }
  return archivedFinals;
}

function resetProjectsDirectory(flowRuntimeRoot) {
  fs.mkdirSync(cfg.projectsRoot, {recursive: true});
  const preserve = [
    path.join(cfg.projectsRoot, '.runtime'),
    path.join(cfg.studioData, '.runtime'),
    cfg.deliveryDir,
    flowRuntimeRoot,
  ].filter(Boolean).flatMap(location => [path.resolve(location), fileLock.canonicalPath(location)]);
  const removeChildren = dir => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const target = path.resolve(dir, entry.name);
      if (preserve.includes(target)) continue;
      if (preserve.some(location => location.startsWith(target + path.sep))) {
        if (entry.isDirectory()) removeChildren(target);
        continue;
      }
      fs.rmSync(target, {recursive: true, force: true});
    }
  };
  removeChildren(fileLock.canonicalPath(cfg.projectsRoot));
  fs.mkdirSync(cfg.episodesRoot, {recursive: true});
  fs.mkdirSync(cfg.exportsRoot, {recursive: true});
  fs.mkdirSync(cfg.studioData, {recursive: true});
  core.atomic(path.join(cfg.studioData, 'projects.json'), []);
}

function holdWorkflowAdmission(projectsRoot) {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [path.join(REAL_REPO_ROOT, 'scripts/workflows/hold_purge_admission.py'), projectsRoot, REAL_REPO_ROOT], {
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let ready = false;
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('No se pudo reservar a tiempo el acceso exclusivo al workspace.'));
    }, 5000);
    child.stdin.on('error', () => {});
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', code => {
      clearTimeout(timeout);
      const activeWorkflow = code === 75; // EX_TEMPFAIL from the admission helper.
      if (!ready) reject(Object.assign(new Error(activeWorkflow
        ? 'Hay una corrida de workflow activa. Espera a que termine antes de purgar.'
        : 'No se pudo reservar el acceso exclusivo al workspace.'), {
        code: activeWorkflow ? 'WORKSPACE_BUSY' : 'WORKSPACE_ADMISSION_FAILED',
      }));
    });
    child.stdout.once('data', bytes => {
      if (bytes.toString().trim() !== 'ready') return;
      ready = true;
      clearTimeout(timeout);
      resolve(() => new Promise(done => {
        if (child.exitCode !== null || child.signalCode !== null) return done();
        child.once('exit', done);
        child.stdin.end();
      }));
    });
  });
}

function acquireMaintenanceScopes(resources) {
  const releases = new Map();
  const close = () => {
    for (const release of [...releases.values()].reverse()) {
      try { release(); } catch {}
    }
  };
  try {
    for (const resource of resources) {
      const {file, options} = resource;
      const db = fileLock.databasePathForLock(file, {cfg, ...options});
      if (releases.has(db)) continue;
      releases.set(db, fileLock.acquireMaintenanceLockSync(file, {
        cfg, ...options, ignoreActions: ['studio.server'], registerExitCleanup: true,
        busyMessage: holder => `Hay una operación activa (${holder?.action || 'coordinación'}). Espera a que termine antes de purgar.`,
      }));
    }
  } catch (error) {
    close();
    throw error;
  }
  return {close, tokenFor: (file, options) => releases.get(fileLock.databasePathForLock(file, {cfg, ...options}))?.token};
}

async function purgeWorkspace({
  archiveDelivered = true,
  resetRegistry = false,
  allowProductionPurgeInTest = false,
  telemetryArchiveFile = null,
} = {}) {
  if (
    process.env.NODE_TEST_CONTEXT &&
    !allowProductionPurgeInTest &&
    path.resolve(cfg.projectsRoot) === REAL_REPO_PROJECTS_ROOT
  ) {
    throw new Error(
      'Seguridad: purgeWorkspace rechazó ejecutarse sobre el directorio real projects/ dentro de un entorno de pruebas (NODE_TEST_CONTEXT). Aísla cfg/FABRICA_PROJECTS_ROOT en os.tmpdir().',
    );
  }
  const workspaceBase = process.env.FABRICA_WORKSPACE_ROOT
    ? path.resolve(process.env.FABRICA_WORKSPACE_ROOT)
    : path.resolve(cfg.root);
  const isCustomRoot = workspaceBase !== REAL_REPO_ROOT;
  const skipRealRepoRuntimeInTest = Boolean(
    process.env.NODE_TEST_CONTEXT &&
    path.resolve(cfg.projectsRoot) !== REAL_REPO_PROJECTS_ROOT &&
    !isCustomRoot,
  );
  const {resolveFlowPaths} = require('./flow/state.cjs');
  const flowPaths = resolveFlowPaths({cfg});
  const flowOptions = {coordinationRoot: flowPaths.runtimeRoot};
  const flowIsRealRuntime = fileLock.canonicalPath(flowPaths.runtimeRoot) === fileLock.canonicalPath(defaultRealCfg.flowRuntimeRoot);
  const coordinateFlow = !(skipRealRepoRuntimeInTest && flowIsRealRuntime);
  const workspaceOwnsFlow = coordinateFlow && !process.env.FABRICA_FLOW_RUNTIME_DIR;
  const resolvedTelemetryArchiveFile = telemetryArchiveFile ||
    (!skipRealRepoRuntimeInTest ? path.join(workspaceBase, '.runtime/telemetry-archive/runs.jsonl') : null);
  const archiveLockPath = resolvedTelemetryArchiveFile && `${path.resolve(resolvedTelemetryArchiveFile)}.lock`;
  const engineRootScope = process.env.FABRICA_WORKSPACE_ROOT ||
    (path.resolve(cfg.projectsRoot) === path.join(cfg.root, 'projects') ? cfg.root : cfg.projectsRoot);
  const engineLock = {file: path.join(engineRootScope, '.studio.lock'), options: {coordinationRoot: engineRootScope}};
  const resources = [
    {file: path.join(cfg.projectsRoot, '.maintenance-scope.lock')},
    {file: path.join(cfg.studioData, 'projects.json.lock')},
    ...(!skipRealRepoRuntimeInTest ? [{file: path.join(workspaceBase, '.runtime/studio-server.lock')}] : []),
    ...(coordinateFlow ? [{file: flowPaths.lockFile, options: flowOptions}] : []),
    ...(archiveLockPath ? [{file: archiveLockPath}] : []),
    engineLock,
  ];
  const releaseAdmission = await holdWorkflowAdmission(cfg.projectsRoot);
  let maintenance;
  try {
    maintenance = acquireMaintenanceScopes(resources);
    assertNoActiveOperations(cfg.projectsRoot, {
      flowRuntimeRoot: coordinateFlow ? flowPaths.runtimeRoot : null,
      workspaceBase: skipRealRepoRuntimeInTest ? null : workspaceBase,
    });
    return await executePurge({archiveDelivered, resetRegistry, workspaceBase, isCustomRoot, skipRealRepoRuntimeInTest,
      flowPaths, workspaceOwnsFlow, resolvedTelemetryArchiveFile,
      flowMaintenanceToken: coordinateFlow && maintenance.tokenFor(flowPaths.lockFile, flowOptions),
      archiveMaintenanceToken: archiveLockPath && maintenance.tokenFor(archiveLockPath),
      engineMaintenanceToken: maintenance.tokenFor(engineLock.file, engineLock.options),
    });
  } finally {
    try { maintenance?.close(); } finally { await releaseAdmission(); }
  }
}

async function executePurge({archiveDelivered, resetRegistry, workspaceBase, isCustomRoot, skipRealRepoRuntimeInTest,
  flowPaths, workspaceOwnsFlow, resolvedTelemetryArchiveFile, flowMaintenanceToken, archiveMaintenanceToken, engineMaintenanceToken}) {

  const ciroCacheDir = isCustomRoot
    ? path.join(workspaceBase, '.runtime/alignment/ciro-cache')
    : (cfg.ciroCacheDir || path.join(workspaceBase, '.runtime/alignment/ciro-cache'));
  const montageRuntimeDir = isCustomRoot
    ? path.join(workspaceBase, '.runtime/montage')
    : (cfg.montageRuntimeRoot || path.join(workspaceBase, '.runtime/montage'));
  const runtimeExtraCacheDirs = skipRealRepoRuntimeInTest
    ? []
    : [
        path.join(workspaceBase, '.runtime/clock-probe-cache'),
        path.join(workspaceBase, '.runtime/voice-energy-cache'),
        path.join(workspaceBase, '.runtime/webpack-cache'),
      ];
  const visionRuntimeDir = skipRealRepoRuntimeInTest
    ? null
    : path.join(workspaceBase, '.runtime/vision');
  const projectsBytesBefore = directoryBytes(cfg.projectsRoot);
  const runtimeCacheBytesBefore =
    (skipRealRepoRuntimeInTest ? 0 : directoryBytes(ciroCacheDir) + directoryBytes(montageRuntimeDir)) +
    runtimeExtraCacheDirs.reduce((sum, dir) => sum + directoryBytes(dir), 0);

  const visualStylesDir = path.join(cfg.libraryRoot, 'editorial', 'visual-styles');
  const hadVisualStylesBefore = fs.existsSync(path.join(visualStylesDir, 'registry.json'));
  const archivedFinals = archiveDelivered ? collectFinishedRendersForArchive() : [];
  const telemetryArchive = resolvedTelemetryArchiveFile
    ? archiveCompactTelemetryBeforePurge({
        projectsRoot: cfg.projectsRoot,
        studioData: cfg.studioData,
        archiveFile: resolvedTelemetryArchiveFile,
        archivedFinals,
        maintenanceToken: archiveMaintenanceToken,
      })
    : {archivedCount: 0, archiveFile: null};
  const editorialRegistryFile = path.join(cfg.libraryRoot, 'editorial', 'topics-registry.json');
  const hadEditorialRegistryBefore = fs.existsSync(editorialRegistryFile);
  let prunedOrphanTopics = {removedCount: 0, removedIds: []};

  let episodicConsolidation = {consolidatedCount: 0};
  if (resetRegistry) {
    resetProjectsDirectory(flowPaths.runtimeRoot);
    if (core.editorial && typeof core.editorial.saveRegistry === 'function') {
      try {
        const currentReg = core.editorial.readRegistry ? core.editorial.readRegistry({cfg}) : {topics: []};
        prunedOrphanTopics = {
          removedCount: Array.isArray(currentReg?.topics) ? currentReg.topics.length : 0,
          removedIds: Array.isArray(currentReg?.topics) ? currentReg.topics.map(t => t?.id || t?.slug).filter(Boolean) : [],
        };
        core.editorial.saveRegistry({schemaVersion: 'editorial-topics-registry-1', topics: []}, {cfg});
        if (typeof core.editorial.saveEpisodicLessons === 'function') {
          core.editorial.saveEpisodicLessons({lessonsByStage: {research: [], story: [], direction: [], tsx: []}}, {cfg});
        }
      } catch {}
    }
    if (!skipRealRepoRuntimeInTest) {
      const editorialDir = path.join(cfg.libraryRoot, 'editorial');
      for (const transientCache of ['radar-cache.json', 'video-inspections-cache.json']) {
        const targetCache = path.join(editorialDir, transientCache);
        if (fs.existsSync(targetCache)) {
          try {
            fs.rmSync(targetCache, {force: true});
          } catch {}
        }
      }
    }
  } else if (!archiveDelivered) {
    resetProjectsDirectory(flowPaths.runtimeRoot);
    if (core.editorial && typeof core.editorial.pruneOrphanInProductionTopics === 'function') {
      try {
        prunedOrphanTopics = core.editorial.pruneOrphanInProductionTopics({cfg});
      } catch {}
    }
  } else {
    if (core.editorial && typeof core.editorial.consolidateEpisodicLessonsFromWorkspace === 'function') {
      try {
        episodicConsolidation = core.editorial.consolidateEpisodicLessonsFromWorkspace({cfg});
      } catch {}
    }
    if (core.editorial && typeof core.editorial.syncRegistryFromWorkspaceAndDelivery === 'function') {
      try {
        core.editorial.syncRegistryFromWorkspaceAndDelivery({cfg});
      } catch {}
    }
    resetProjectsDirectory(flowPaths.runtimeRoot);
    if (core.editorial && typeof core.editorial.pruneOrphanInProductionTopics === 'function') {
      try {
        prunedOrphanTopics = core.editorial.pruneOrphanInProductionTopics({cfg});
      } catch {}
    }
  }
  const {cleanFlowRuntimeArtifacts} = require('./flow/state.cjs');
  if (workspaceOwnsFlow) {
    cleanFlowRuntimeArtifacts({activeProjectIds: [], cfg, maintenanceToken: flowMaintenanceToken});
  }

  if (!skipRealRepoRuntimeInTest) {
    const pycacheDir = isCustomRoot
      ? path.join(workspaceBase, 'models/alignment/__pycache__')
      : path.join(cfg.alignmentRoot, '__pycache__');
    if (fs.existsSync(pycacheDir)) {
      fs.rmSync(pycacheDir, {recursive: true, force: true});
    }
    if (fs.existsSync(ciroCacheDir)) {
      fs.rmSync(ciroCacheDir, {recursive: true, force: true});
    }
    if (fs.existsSync(montageRuntimeDir)) {
      fs.rmSync(montageRuntimeDir, {recursive: true, force: true});
    }
    for (const cacheDir of runtimeExtraCacheDirs) {
      if (fs.existsSync(cacheDir)) {
        fs.rmSync(cacheDir, {recursive: true, force: true});
      }
    }
  }
  const visionPrune = visionRuntimeDir
    ? pruneObsoleteVisionBinaries(visionRuntimeDir, cfg.studioRoot)
    : {removed: [], bytesFreed: 0};
  const runtimeExtrasPrune = !skipRealRepoRuntimeInTest
    ? pruneRuntimeVisualSheetsAndStudioLogs(workspaceBase)
    : {prunedVisualStyleSheets: [], prunedStudioLogs: [], bytesFreed: 0};

  const projectsBytesAfter = directoryBytes(cfg.projectsRoot);
  const runtimeCacheBytesAfter =
    (skipRealRepoRuntimeInTest ? 0 : directoryBytes(ciroCacheDir) + directoryBytes(montageRuntimeDir)) +
    runtimeExtraCacheDirs.reduce((sum, dir) => sum + directoryBytes(dir), 0);
  const bytesFreed = Math.max(
    0,
    (projectsBytesBefore - projectsBytesAfter)
      + Math.max(0, runtimeCacheBytesBefore - runtimeCacheBytesAfter)
      + visionPrune.bytesFreed
      + runtimeExtrasPrune.bytesFreed,
  );

  const integrityChecks = {
    projectsIndexEmpty: Array.isArray(core.read(path.join(cfg.studioData, 'projects.json'), null)) && core.read(path.join(cfg.studioData, 'projects.json'), []).length === 0,
    episodesDirReady: fs.existsSync(cfg.episodesRoot),
    exportsDirReady: fs.existsSync(cfg.exportsRoot),
    fontsManifestIntact: fs.existsSync(path.join(cfg.libraryRoot, 'fonts/manifest.json')),
    voicesIntact: fs.existsSync(cfg.voiceRoot),
    editorialRegistryIntact: !hadEditorialRegistryBefore || fs.existsSync(editorialRegistryFile),
    visualStylesIntact: !hadVisualStylesBefore || fs.existsSync(path.join(visualStylesDir, 'registry.json')),
  };
  const systemIntegrity = Object.values(integrityChecks).every(Boolean) ? 'verified' : 'degraded';
  if (systemIntegrity !== 'verified') {
    throw new Error(`La verificación posterior a purge detectó anomalías: ${JSON.stringify(integrityChecks)}`);
  }

  return {
    status: 'purged',
    bytesFreed,
    mbFreed: Number((bytesFreed / (1024 * 1024)).toFixed(2)),
    deliveryDir: cfg.deliveryDir,
    archivedFinals,
    archivedTelemetryCount: telemetryArchive.archivedCount,
    telemetryArchiveFile: telemetryArchive.archiveFile,
    prunedOrphanTopics,
    episodicConsolidation,
    prunedVisionBinaries: visionPrune.removed,
    prunedVisualStyleSheets: runtimeExtrasPrune.prunedVisualStyleSheets,
    prunedStudioLogs: runtimeExtrasPrune.prunedStudioLogs,
    systemIntegrity,
  };
}

module.exports = {
  purgeWorkspace,
  assertNoActiveOperations,
  archiveCompactTelemetryBeforePurge,
  pruneRuntimeVisualSheetsAndStudioLogs,
  directoryBytes,
  activeVisionBinaryNames,
  pruneObsoleteVisionBinaries,
};
