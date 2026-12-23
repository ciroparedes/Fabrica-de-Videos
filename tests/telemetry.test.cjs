'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { Writable } = require('node:stream');

const root = path.resolve(__dirname, '..');
const telemetryMod = require('../packages/core/telemetry.cjs');
const baseCfg = require('../packages/core/config.cjs');
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function loadModule(file, overrides) {
  const module = { exports: {} };
  const req = createRequire(file);
  vm.runInNewContext(
    fs.readFileSync(file, 'utf8'),
    {
      module,
      exports: module.exports,
      require: (id) => (Object.hasOwn(overrides, id) ? overrides[id] : req(id)),
      process,
      Buffer,
      console,
      URL,
      setTimeout,
      clearTimeout,
    },
    { filename: file },
  );
  return module.exports;
}

test('telemetry.cjs tracks stage totals, bottleneck, nested calls, render handoff, and cleans dead-PID orphans while rejecting invalid IDs', (t) => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-telemetry-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const projectsRoot = path.join(temp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  let clock = 1_700_000_000_000;
  const alivePids = new Set([process.pid, 4242]);

  const tel = telemetryMod.createTelemetry({
    projectsRoot,
    studioData,
    nowFn: () => clock,
    pidAlive: (pid) => alivePids.has(pid),
  });

  // 1. Invalid / path-traversal IDs never create files on disk
  for (const ignored of ['../escape', '', 'proj/bad', '..']) {
    const h = tel.beginProjectStep(ignored, { stage: 'voice', stepKey: 'voice.prepare', label: 'Noop' });
    assert.equal(h.noop, true);
    assert.equal(tel.endProjectStep(h, { status: 'ok' }), null);
    assert.equal(tel.readProjectTelemetry(ignored), null);
  }
  assert.equal(fs.existsSync(projectsRoot), false);

  // 2. Reading non-existent telemetry is pure in-memory and writes nothing
  const empty = tel.readProjectTelemetry('proj_main');
  assert.equal(empty.totalDurationMs, 0);
  assert.equal(empty.bottleneckStage, null);
  assert.equal(empty.activeOp, null);
  assert.equal(fs.existsSync(path.join(projectsRoot, 'proj_main', 'telemetry.json')), false);

  // 3. Stage 1 voice step + Stage 2 flow step with nested registerFlow (no double-counting)
  const vStep = tel.beginProjectStep('proj_main', {
    stage: 'voice',
    stepKey: 'voice.prepare',
    label: 'Síntesis 1.0x',
  });
  clock += 18_500;
  tel.endProjectStep(vStep, { status: 'ok', detail: '4 escenas' });

  const fStep = tel.beginProjectStep('proj_main', {
    stage: 'flow',
    stepKey: 'flow.run',
    label: 'Generando clips en Google Flow (Escena 1/4)',
    detail: '0/4 clips listos',
  });
  clock += 30_000;
  const nestedReg = tel.beginProjectStep('proj_main', {
    stage: 'flow',
    stepKey: 'flow.register',
    label: 'Registrando Escena 1',
  });
  assert.equal(nestedReg.nested, true);
  clock += 2_000;
  tel.endProjectStep(nestedReg, { status: 'ok' });

  // Outer activeOp must still be alive and un-clobbered
  const midRead = tel.readProjectTelemetry('proj_main');
  assert.equal(midRead.activeOp.stepKey, 'flow.run');

  tel.updateProjectStep(fStep, {
    label: 'Generando clips en Google Flow (Escena 2/4)',
    detail: '1/4 clips listos',
  });
  clock += 68_000;
  const afterFlow = tel.endProjectStep(fStep, { status: 'ok', detail: '4/4 clips listos' });

  assert.equal(afterFlow.activeOp, null);
  assert.equal(afterFlow.stageTotalsMs.voice, 18_500);
  assert.equal(afterFlow.stageTotalsMs.flow, 100_000);
  assert.equal(afterFlow.totalDurationMs, 118_500);
  assert.equal(afterFlow.bottleneckStage, 'flow');
  assert.equal(afterFlow.steps.length, 2);

  // 4. Handoff takeover (`render.start` -> `render.run`) preserves original start timestamp
  const startHandle = tel.beginProjectStep('proj_main', {
    stage: 'render',
    stepKey: 'render.start',
    label: 'Iniciando render',
    pid: 4242,
  });
  clock += 1_200;
  const runHandle = tel.beginProjectStep('proj_main', {
    stage: 'render',
    stepKey: 'render.run',
    label: 'Renderizando MP4',
    pid: 4242,
    takeoverStepKeys: ['render.start'],
  });
  assert.equal(runHandle.nested, false);
  assert.equal(runHandle.id, startHandle.id);
  clock += 8_800;
  const afterRender = tel.endProjectStep(runHandle, { status: 'ok' });
  assert.equal(afterRender.stageTotalsMs.render, 10_000);
  assert.equal(afterRender.activeOp, null);

  // 5. Orphaned dead-PID activeOp: readOnly (`persist: false`) cleans in memory without mutating disk; default persists cleanup
  tel.beginProjectStep('proj_main', {
    stage: 'montage',
    stepKey: 'montage.sync',
    label: 'Sincronizando Escena 1',
    pid: 4242,
  });
  clock += 4_000;
  tel.updateProjectStep('proj_main', { detail: 'Alineando fonemas' });
  alivePids.delete(4242);
  clock += 999_999; // Simulate hours passing after process crash

  const telPath = path.join(projectsRoot, 'proj_main', 'telemetry.json');
  const beforeDisk = fs.readFileSync(telPath, 'utf8');
  const readOnlyCleaned = tel.readProjectTelemetry('proj_main', { persist: false });
  assert.equal(readOnlyCleaned.activeOp, null);
  assert.equal(readOnlyCleaned.stageTotalsMs.montage, 4_000); // Uses last known updatedAtMs, not 999_999ms phantom gap!
  assert.equal(fs.readFileSync(telPath, 'utf8'), beforeDisk); // Disk untouched in readOnly mode!

  const persistedCleaned = tel.readProjectTelemetry('proj_main');
  assert.equal(persistedCleaned.activeOp, null);
  assert.equal(persistedCleaned.steps.at(-1).status, 'interrupted');
  assert.equal(JSON.parse(fs.readFileSync(telPath, 'utf8')).activeOp, null);
});

test('telemetry.cjs isolates external VOZ_CIRO_DATA_DIR without polluting default workspace and handles cross-stage completed steps + SIGKILL render handoff', (t) => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-tel-isolation-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  // 1. External studioData without explicit projectsRoot stays strictly inside temp
  const isolatedTelFile = telemetryMod.telemetryFile('proj_isolated', { studioData: temp });
  assert.ok(isolatedTelFile.startsWith(temp + path.sep));
  assert.equal(isolatedTelFile.startsWith(baseCfg.projectsRoot + path.sep), false);

  // 2. SIGKILL mid-render (`render.start` -> `render.run` -> crash) + cross-stage `recordCompletedProjectStep`
  let clock = 1_750_000_000_000;
  const alive = new Set([9001]);
  const tel = telemetryMod.createTelemetry({
    projectsRoot: path.join(temp, 'projects'),
    studioData: path.join(temp, 'studio-data'),
    nowFn: () => clock,
    pidAlive: (pid) => alive.has(pid),
  });

  tel.beginProjectStep('proj_kill', {
    stage: 'render',
    stepKey: 'render.start',
    label: 'Iniciando render',
    pid: 9001,
  });
  clock += 500;
  const runHandle = tel.beginProjectStep('proj_kill', {
    stage: 'render',
    stepKey: 'render.run',
    label: 'Renderizando en Remotion',
    pid: 9001,
    takeoverStepKeys: ['render.start'],
  });
  clock += 4_500;
  tel.updateProjectStep(runHandle, { detail: 'Codificando frame 48/96' });

  // Exporting Stage 4 documents while Stage 5 render is active records direction step without clobbering activeOp
  clock += 200;
  const midExport = tel.recordCompletedProjectStep('proj_kill', {
    stage: 'direction',
    stepKey: 'direction.export',
    label: 'Exportando par JSON',
    durationMs: 180,
  });
  assert.equal(midExport.activeOp.stepKey, 'render.run');
  assert.equal(midExport.stageTotalsMs.direction, 180);
  assert.equal(midExport.steps.at(-1).stepKey, 'direction.export');

  // Simulate SIGKILL (`kill -9 9001`) followed by hours of idle time before browser status poll
  alive.delete(9001);
  clock += 3_600_000;
  const telDiskPath = tel.telemetryFile('proj_kill');
  const rawBeforeStatus = fs.readFileSync(telDiskPath, 'utf8');

  const statusView = tel.readProjectTelemetry('proj_kill', { persist: false });
  assert.equal(statusView.activeOp, null);
  assert.equal(statusView.stageTotalsMs.render, 5_000); // 500ms + 4500ms up to last heartbeat, NOT +3_600_000ms!
  assert.equal(fs.readFileSync(telDiskPath, 'utf8'), rawBeforeStatus); // Strictly read-only on disk

  // Next beginProjectStep cleans orphan on disk and starts fresh without phantom inflation
  const retryHandle = tel.beginProjectStep('proj_kill', {
    stage: 'render',
    stepKey: 'render.run',
    label: 'Reintento render',
    pid: process.pid,
  });
  alive.add(process.pid);
  clock += 3_000;
  const finalView = tel.endProjectStep(retryHandle, { status: 'ok' });
  assert.equal(finalView.activeOp, null);
  assert.equal(finalView.stageTotalsMs.render, 8_000);
  assert.equal(finalView.steps.some((s) => s.status === 'interrupted'), true);
});

test('telemetry.cjs supports lightweight real-time stage activity leases across all 8 offices with auto-takeover and clean TTL expiry', (t) => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-tel-lease-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  let clock = 1_800_000_000_000;
  const tel = telemetryMod.createTelemetry({
    projectsRoot: path.join(temp, 'projects'),
    studioData: path.join(temp, 'studio-data'),
    nowFn: () => clock,
    pidAlive: () => false, // No subprocess PID stays alive during agent thinking/writing
  });

  // 1. Start research lease -> stays alive even though pidAlive() is false, never marked stalled
  const started = tel.setStageActivity('proj_live', {
    stage: 'research',
    label: 'Investigando fuentes (Etapa 0)',
    detail: 'Consultando docs oficiales',
    ttlSec: 300,
  });
  assert.equal(started.activeOp.stage, 'research');
  assert.equal(started.activeOp.mode, 'lease');
  assert.equal(started.activeOp.stalled, false);

  // 2. Refresh same stage lease -> updates detail without duplicating step
  clock += 120_000;
  const updated = tel.setStageActivity('proj_live', {
    stage: 'research',
    detail: 'Redactando guion calibrado 1 min',
    ttlSec: 300,
  });
  assert.equal(updated.activeOp.stage, 'research');
  assert.equal(updated.activeOp.detail, 'Redactando guion calibrado 1 min');
  assert.equal(updated.activeOp.stalled, false);
  assert.equal(updated.steps.length, 0);

  // 3. Sealing command (`research.save`) automatically takes over the same-stage lease and preserves total duration
  clock += 30_000;
  const saveHandle = tel.beginProjectStep('proj_live', {
    stage: 'research',
    stepKey: 'research.save',
    label: 'Guardando investigación y guion',
  });
  assert.equal(saveHandle.nested, false);
  clock += 50;
  const afterSave = tel.endProjectStep(saveHandle, { status: 'ok', detail: '3 fuentes · 173 pal' });
  assert.equal(afterSave.activeOp, null);
  assert.equal(afterSave.stageTotalsMs.research, 150_050);
  assert.equal(afterSave.steps.length, 1);
  assert.equal(afterSave.steps[0].status, 'ok');
  assert.equal(afterSave.issueCount, 0);

  // 4. Assets office (`stage: 'assets'`) can activate and switch cleanly to another stage or clear explicitly
  const assetsActive = tel.setStageActivity('proj_live', {
    stage: 'assets',
    detail: 'Recortando activos SAM2 y preparando TSX',
    ttlSec: 60,
  });
  assert.equal(assetsActive.activeOp.stage, 'assets');
  clock += 10_000;
  const cleared = tel.clearStageActivity('proj_live', { stage: 'assets', detail: '6 activos listos' });
  assert.equal(cleared.activeOp, null);
  assert.equal(cleared.stageTotalsMs.assets, 10_000);
  assert.equal(cleared.issueCount, 0);

  // 5. Abandoned lease expires cleanly past TTL without incrementing issueCount
  tel.setStageActivity('proj_live', { stage: 'story', detail: 'Diseñando actos', ttlSec: 30 });
  clock += 5_000;
  tel.setStageActivity('proj_live', { stage: 'story', detail: 'Revisando Filtro Ciego A', ttlSec: 30 });
  clock += 45_000; // Past 30s TTL
  const afterExpiry = tel.readProjectTelemetry('proj_live');
  assert.equal(afterExpiry.activeOp, null);
  assert.equal(afterExpiry.stageTotalsMs.story, 5_000);
  assert.equal(afterExpiry.steps.at(-1).status, 'expired');
  assert.equal(afterExpiry.issueCount, 0);
});

test('telemetry.cjs activeOps supports concurrent parallel stages (flow || assets) without losing state or clobbering durations', async (t) => {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-telemetry-parallel-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const projectsRoot = path.join(temp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  let clock = 1_710_000_000_000;
  const tel = telemetryMod.createTelemetry({
    projectsRoot,
    studioData,
    nowFn: () => clock,
    pidAlive: () => true,
  });

  // Launch Stage 3 (flow) and Stage 4A (assets) concurrently
  const flowStep = tel.beginProjectStep('proj_parallel', {
    stage: 'flow',
    stepKey: 'flow.run',
    label: 'Generando clips de Ciro en Flow',
    detail: 'Oleada 1/2',
  });
  clock += 5_000;
  tel.setStageActivity('proj_parallel', {
    stage: 'assets',
    label: 'Curando activos (Etapa 4A)',
    detail: 'Capturas y marcas SVG',
    ttlSec: 180,
  });

  const bothRunning = tel.readProjectTelemetry('proj_parallel');
  assert.equal(typeof bothRunning.activeOps, 'object');
  assert.deepEqual(Object.keys(bothRunning.activeOps).sort(), ['assets', 'flow']);
  assert.ok(bothRunning.activeOp, 'Legacy activeOp remains populated while activeOps has entries');

  // Verify live-adapter.js marks BOTH offices as active simultaneously
  const { deriveOfficeSnapshots } = await import('../apps/studio/public/factory-canvas/live-adapter.js');
  const liveState = deriveOfficeSnapshots({
    project: { id: 'proj_parallel', name: 'Paralelo', calibration: { status: 'ready' } },
    fabricaStatus: {
      telemetry: bothRunning,
      stages: [
        { id: 'voice', status: 'ready' },
        { id: 'story', status: 'ready' },
        { id: 'flow', status: 'running' },
      ],
      episodeOverview: { storyStatus: 'ready', story: { present: true, beatCount: 4 } },
    },
  });
  assert.equal(liveState.offices.flow_gen.state, 'active');
  assert.equal(liveState.offices.assets_remotion.state, 'active');

  // Finish Stage 4A first -> flow must stay active and un-clobbered
  clock += 12_000;
  const afterAssets = tel.clearStageActivity('proj_parallel', { stage: 'assets', detail: 'Activos sellados' });
  assert.deepEqual(Object.keys(afterAssets.activeOps), ['flow']);
  assert.equal(afterAssets.activeOps.flow.stage, 'flow');
  assert.equal(afterAssets.activeOp.stage, 'flow');
  assert.equal(afterAssets.stageTotalsMs.assets, 12_000);

  // Finish Stage 3 flow -> both stage totals preserved
  clock += 20_000;
  const afterFlow = tel.endProjectStep(flowStep, { status: 'ok', detail: 'Clips listos' });
  assert.deepEqual(Object.keys(afterFlow.activeOps), []);
  assert.equal(afterFlow.activeOp, null);
  assert.equal(afterFlow.stageTotalsMs.flow, 37_000);
  assert.equal(afterFlow.stageTotalsMs.assets, 12_000);
});

test('telemetry.cjs cross-process lock prevents lost updates when two OS child processes (flow || assets) write concurrently', async (t) => {
  const { spawn } = require('node:child_process');
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-telemetry-multiproc-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const projectsRoot = path.join(temp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  const tel = telemetryMod.createTelemetry({ projectsRoot, studioData });

  const workerCode = `
    const path = require('node:path');
    const telemetryMod = require(${JSON.stringify(path.join(root, 'packages/core/telemetry.cjs'))});
    const [projectsRoot, studioData, stage, countStr] = process.argv.slice(1);
    const count = Number(countStr);
    const tel = telemetryMod.createTelemetry({ projectsRoot, studioData });
    for (let i = 0; i < count; i++) {
      const h = tel.beginProjectStep('proj_mp', {
        stage,
        stepKey: stage + '.' + i,
        label: stage + ' ' + i,
      });
      tel.updateProjectStep(h, { detail: 'step-' + i });
      tel.endProjectStep(h, { status: 'ok', detail: 'done-' + i });
    }
  `;

  const runWorker = (stage, count) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', workerCode, projectsRoot, studioData, stage, String(count)], {
        env: { ...process.env, NODE_TEST_CONTEXT: '' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code !== 0) reject(new Error(`Worker ${stage} exited with ${code}: ${stderr}`));
        else resolve();
      });
    });

  await Promise.all([runWorker('flow', 25), runWorker('assets', 25)]);

  const finalDoc = tel.readProjectTelemetry('proj_mp');
  assert.equal(finalDoc.steps.length, 50, `Expected 50 recorded steps without race loss, got ${finalDoc.steps.length}`);
  assert.equal(finalDoc.steps.filter((s) => s.stage === 'flow').length, 25);
  assert.equal(finalDoc.steps.filter((s) => s.stage === 'assets').length, 25);
  assert.deepEqual(finalDoc.activeOps, {});
  assert.equal(finalDoc.activeOp, null);
  assert.equal(
    fs.existsSync(`${tel.telemetryFile('proj_mp')}.lock`),
    false,
    'Cross-process lock file must be cleaned up after completion',
  );
});

test('Component 5 observability & system-health purge: trajectoryAudit persists across writes, retryCount excludes pending_semantic_review, and /api/fabrica/system-health returns 404', async (t) => {
  const { Writable } = require('node:stream');
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-telemetry-c5-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));

  const cfg = {
    projectsRoot: path.join(temp, 'projects'),
    studioData: path.join(temp, 'projects/studio-data'),
    episodesRoot: path.join(temp, 'projects/episodes'),
    deliveryDir: path.join(temp, 'videos-ia'),
    contractsRoot: path.join(root, 'contracts'),
    libraryRoot: path.join(root, 'library'),
    editorialVisualStylesDir: path.join(root, 'library/editorial/visual-styles'),
  };
  const tel = telemetryMod.createTelemetry(cfg);
  const projId = 'proj_c5_obs';
  fs.mkdirSync(path.dirname(tel.telemetryFile(projId)), { recursive: true });

  // Seed a trajectoryAudit report on disk inside telemetry.json
  const seededDoc = {
    schemaVersion: 'fabrica-telemetry-1',
    projectId: projId,
    steps: [
      {
        id: 'st_1',
        stage: 'render',
        stepKey: 'render.preflight',
        label: 'Preflight 1',
        status: 'attention',
        startedAt: '2026-12-08T10:00:00.000Z',
        endedAt: '2026-12-08T10:01:00.000Z',
        durationMs: 60000,
        meta: { visualAuditStatus: 'needs_visual_revision', blockingFindingsCount: 2 },
      },
      {
        id: 'st_2',
        stage: 'render',
        stepKey: 'render.preflight',
        label: 'Preflight handoff',
        status: 'attention',
        startedAt: '2026-12-08T10:02:00.000Z',
        endedAt: '2026-12-08T10:02:30.000Z',
        durationMs: 30000,
        meta: { visualAuditStatus: 'pending_semantic_review', blockingFindingsCount: 0 },
      },
      {
        id: 'st_3',
        stage: 'flow',
        stepKey: 'flow.run',
        label: 'Flow fail',
        status: 'failed',
        startedAt: '2026-12-08T10:03:00.000Z',
        endedAt: '2026-12-08T10:03:20.000Z',
        durationMs: 20000,
      },
    ],
    trajectoryAudit: {
      schemaVersion: 'trajectory-audit-2',
      ok: false,
      preflightRuns: 2,
      domCheckRuns: 3,
      renderEncodeRuns: 1,
      subagentsCount: 4,
      agentStageTotalsMs: { render: 120000, story: 65000 },
      topBottlenecks: [
        { role: 'fabrica_creator_tsx', kind: 'creator', stage: 'render', durationMs: 95000, plannerTurns: 12, toolCalls: 20 },
      ],
      budgetViolations: [{ code: 'DOM_REPAIR_EXCEEDED', message: '2 repair passes' }],
    },
  };
  fs.writeFileSync(tel.telemetryFile(projId), JSON.stringify(seededDoc, null, 2) + '\n', 'utf8');

  // A subsequent telemetry write MUST preserve trajectoryAudit (previously dropped by normalizeDoc)
  const h = tel.beginProjectStep(projId, {
    stage: 'render',
    stepKey: 'render.dom-check',
    label: 'dom-check sc_03',
    meta: { scene: 'sc_03', auditOnly: true },
  });
  tel.endProjectStep(h, { status: 'ok', detail: 'clean' });

  const pub = tel.readProjectTelemetry(projId);
  assert.ok(pub.trajectoryAudit, 'normalizeDoc must preserve trajectoryAudit across writes');
  assert.equal(pub.trajectoryAudit.preflightRuns, 2);
  assert.equal(pub.trajectoryAudit.domCheckRuns, 3);
  assert.equal(pub.trajectoryAudit.topBottlenecks[0].role, 'fabrica_creator_tsx');
  assert.equal(pub.retryCount, 1, 'retryCount must count real attention step but EXCLUDE pending_semantic_review handoff');
  assert.equal(pub.failureCount, 1, 'failureCount must count failed steps');
  assert.equal(pub.budgetViolationCount, 1, 'budgetViolationCount must reflect trajectoryAudit.budgetViolations');
  assert.equal(pub.issueCount, 2, 'issueCount = failureCount (1) + retryCount (1)');
  assert.ok(pub.agentDurationMs >= 0);

  // Verify purged /api/fabrica/system-health endpoints return 404 (or false unhandled)
  const core = loadModule(path.join(root, 'packages/core/projects.cjs'), { './config.cjs': cfg });
  const http = loadModule(path.join(root, 'packages/core/http.cjs'), { './projects.cjs': core });
  for (const urlPath of ['/api/fabrica/system-health', '/api/fabrica/system-health/run', '/api/fabrica/system-health/cancel']) {
    let status = 0;
    const chunks = [];
    const res = new Writable({ write(c, _e, cb) { chunks.push(c); cb(); } });
    res.writeHead = (code) => { status = code; };
    res.end = (c) => { if (c) chunks.push(Buffer.from(c)); };
    const handled = await http.handleFabricaRequest({ url: urlPath, method: 'GET', headers: {} }, res);
    assert.ok(handled === false || status === 404, `Purged route ${urlPath} must not exist (handled=${handled}, status=${status})`);
  }
});
