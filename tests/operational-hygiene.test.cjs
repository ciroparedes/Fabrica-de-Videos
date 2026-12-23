'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const defaultCfg = require('../packages/core/config.cjs');
const core = require('../packages/core/projects.cjs');
const editorial = require('../packages/core/editorial.cjs');
const purgeMod = require('../packages/core/purge-workspace.cjs');
const {inspectActiveLock} = require('../packages/core/file-lock.cjs');
const cdp = require('../packages/core/flow/cdp.cjs');
const { acquireStudioServerLock } = require('../apps/studio/server.js');

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function spawnAliveChild(t) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => {
    try { child.kill('SIGKILL'); } catch {}
  });
  return child;
}

test('archiveFinalToDeliveryDir writes .fabrica-delivery.json sidecar and syncRegistryFromWorkspaceAndDelivery avoids duplicates across rename/conflict/purge', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'op-hygiene-delivery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const projectsRoot = path.join(root, 'projects');
  const episodesRoot = path.join(projectsRoot, 'episodes');
  const studioData = path.join(projectsRoot, 'studio-data');
  const deliveryDir = path.join(root, 'Videos IA');
  const editorialRoot = path.join(root, 'library/editorial');
  const registryFile = path.join(editorialRoot, 'topics-registry.json');
  const pillarsFile = path.join(editorialRoot, 'pillars.json');

  fs.mkdirSync(path.join(projectsRoot, 'proj_deliv_1'), { recursive: true });
  fs.mkdirSync(path.join(episodesRoot, 'ep-deliv-1/output'), { recursive: true });
  fs.mkdirSync(studioData, { recursive: true });
  fs.mkdirSync(editorialRoot, { recursive: true });
  writeJson(pillarsFile, { pillars: [{ id: 'ia-practica', name: 'IA Práctica' }] });

  const cfg = {
    ...defaultCfg,
    projectsRoot,
    episodesRoot,
    studioData,
    deliveryDir,
    libraryRoot: path.join(root, 'library'),
    editorialRoot,
    editorialRegistryFile: registryFile,
    editorialPillarsFile: pillarsFile,
  };

  // Seed registry with an in-progress topic for proj_deliv_1
  writeJson(registryFile, {
    schemaVersion: 'editorial-registry-1',
    topics: [{
      id: 'topic_deliv_1',
      slug: 'agentes-locales-sin-nube',
      title: 'Agentes locales sin nube',
      pillar: 'ia-practica',
      thesis: 'Ejecuta agentes en local sin gastar tokens en la nube.',
      status: 'scripted',
      projectId: 'proj_deliv_1',
    }],
  });

  const finalMp4 = path.join(episodesRoot, 'ep-deliv-1/output/final.mp4');
  fs.writeFileSync(finalMp4, 'fake-rendered-mp4-payload-for-sidecar-test');

  const archived = core.archiveFinalToDeliveryDir({
    finalFile: finalMp4,
    projectName: 'Agentes locales sin nube',
    projectId: 'proj_deliv_1',
    episodeDir: path.join(episodesRoot, 'ep-deliv-1'),
    deliveryDir,
    cfg,
  });

  // 1. Verify hidden sidecar written atomically
  assert.ok(archived.sidecarFile && fs.existsSync(archived.sidecarFile));
  const sidecar = JSON.parse(fs.readFileSync(archived.sidecarFile, 'utf8'));
  assert.equal(sidecar.schemaVersion, 'fabrica-delivery-1');
  assert.equal(sidecar.projectId, 'proj_deliv_1');
  assert.equal(sidecar.episodeId, 'ep-deliv-1');
  assert.equal(sidecar.mp4Sha256, archived.sha256);
  assert.equal(sidecar.mp4File, path.basename(archived.file));

  // Verify registry was marked delivered with deliveredSha256 & deliveredDir
  const regAfterArchive = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
  assert.equal(regAfterArchive.topics.length, 1);
  assert.equal(regAfterArchive.topics[0].status, 'delivered');
  assert.equal(regAfterArchive.topics[0].deliveredSha256, archived.sha256);
  assert.equal(regAfterArchive.topics[0].deliveredDir, archived.dir);

  // 2. Rename delivered folder with conflict suffix AND purge workspace projects/
  const renamedDir = path.join(deliveryDir, `Agentes locales sin nube (${archived.sha256.slice(0, 8)})`);
  fs.renameSync(archived.dir, renamedDir);
  fs.rmSync(projectsRoot, { recursive: true, force: true });
  fs.mkdirSync(projectsRoot, { recursive: true });

  const sync1 = editorial.syncRegistryFromWorkspaceAndDelivery({ cfg });
  assert.equal(sync1.added, 0, 'Renamed folder with sidecar & conflict suffix must NOT create a duplicate topic');
  const regAfterRename = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
  assert.equal(regAfterRename.topics.length, 1);
  assert.equal(regAfterRename.topics[0].deliveredSha256, archived.sha256);
  assert.equal(regAfterRename.topics[0].deliveredDir, renamedDir);

  // 3. Even if sidecar is removed and folder renamed again, mp4Sha256 + conflict-suffix-stripped slug match prevents duplicates!
  fs.unlinkSync(archived.sidecarFile);
  const sync2 = editorial.syncRegistryFromWorkspaceAndDelivery({ cfg });
  assert.equal(sync2.added, 0, 'Sync without sidecar must still match by mp4Sha256/slug with zero duplicates');
  const regAfterNoSidecar = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
  assert.equal(regAfterNoSidecar.topics.length, 1);
});

test('cleanStaleChromeProfileLocks cleans dead-PID locks & dangling sockets and throws FLOW_PROFILE_IN_USE on live PID', (t) => {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-hygiene-chrome-'));
  t.after(() => fs.rmSync(profileDir, { recursive: true, force: true }));

  const host = os.hostname();
  const deadPid = 99999999;

  // 1. Dead PID symlink + SingletonSocket + SingletonCookie -> cleaned
  fs.symlinkSync(`${host}-${deadPid}`, path.join(profileDir, 'SingletonLock'));
  fs.writeFileSync(path.join(profileDir, 'SingletonSocket'), 'sock');
  fs.writeFileSync(path.join(profileDir, 'SingletonCookie'), 'cookie');

  const cleaned = cdp.cleanStaleChromeProfileLocks(profileDir, {
    pidAlive: () => false,
    hostname: host,
  });
  assert.equal(cleaned.cleaned, true);
  assert.equal(cleaned.stalePid, deadPid);
  assert.equal(fs.existsSync(path.join(profileDir, 'SingletonLock')), false);
  assert.equal(fs.existsSync(path.join(profileDir, 'SingletonSocket')), false);
  assert.equal(fs.existsSync(path.join(profileDir, 'SingletonCookie')), false);

  // 2. Live PID symlink on same host -> throws FLOW_PROFILE_IN_USE
  fs.symlinkSync(`${host}-${process.pid}`, path.join(profileDir, 'SingletonLock'));
  assert.throws(
    () => cdp.cleanStaleChromeProfileLocks(profileDir, { pidAlive: (p) => p === process.pid, hostname: host }),
    (err) => err?.code === 'FLOW_PROFILE_IN_USE' && err?.pid === process.pid,
  );
});

test('acquireStudioServerLock enforces singleton on persistent port, reclaims dead lock, and bypasses port 0 / STUDIO_ALLOW_MULTI=1', (t) => {
  const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'op-hygiene-studio-lock-'));
  t.after(() => fs.rmSync(runtimeRoot, { recursive: true, force: true }));
  const lockFile = path.join(runtimeRoot, 'studio-server.lock');

  // 1. Port 0 bypasses lock completely
  const ephemeralRelease = acquireStudioServerLock(0, { lockPath: lockFile });
  assert.equal(typeof ephemeralRelease, 'function');
  assert.equal(fs.existsSync(lockFile), false);
  ephemeralRelease();

  // 2. Persistent port acquires lock and blocks second caller with STUDIO_ALREADY_RUNNING
  const release1 = acquireStudioServerLock(3456, { lockPath: lockFile, host: '127.0.0.1' });
  t.after(() => { try { release1(); } catch {} });
  assert.equal(inspectActiveLock(lockFile).active, true);
  const {holder} = inspectActiveLock(lockFile);
  assert.equal(holder.pid, process.pid);
  assert.equal(holder.port, 3456);

  assert.throws(
    () => acquireStudioServerLock(3457, { lockPath: lockFile, host: '127.0.0.1' }),
    (err) => err?.code === 'STUDIO_ALREADY_RUNNING',
  );

  // 3. STUDIO_ALLOW_MULTI=1 bypasses singleton check
  const prevAllow = process.env.STUDIO_ALLOW_MULTI;
  process.env.STUDIO_ALLOW_MULTI = '1';
  try {
    const multiRelease = acquireStudioServerLock(3457, { lockPath: lockFile });
    assert.equal(typeof multiRelease, 'function');
    multiRelease();
  } finally {
    if (prevAllow === undefined) delete process.env.STUDIO_ALLOW_MULTI;
    else process.env.STUDIO_ALLOW_MULTI = prevAllow;
  }

  release1();
  assert.equal(inspectActiveLock(lockFile).active, false);

  // 4. Stale dead-PID lock is reclaimed cleanly
  writeJson(lockFile, { pid: 99999999, port: 3456, host: '127.0.0.1', startedAt: new Date(0).toISOString() });
  const release2 = acquireStudioServerLock(3456, { lockPath: lockFile, host: '127.0.0.1' });
  t.after(() => { try { release2(); } catch {} });
  assert.equal(inspectActiveLock(lockFile).holder.pid, process.pid);
  release2();
});

test('purge-workspace blocks on active .flow.lock/.workflow.lock/.dom-check-sem, archives deduped JSONL telemetry, and prunes visual sheets + stale studio logs', (t) => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'op-hygiene-purge-'));
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));

  const projectsRoot = path.join(ws, 'projects');
  const flowRuntime = path.join(ws, '.runtime/flow');
  const runtimeDir = path.join(ws, '.runtime');
  fs.mkdirSync(path.join(projectsRoot, 'proj_active'), { recursive: true });
  fs.mkdirSync(path.join(projectsRoot, 'episodes/ep-1/work/.dom-check-sem'), { recursive: true });
  fs.mkdirSync(flowRuntime, { recursive: true });

  const liveChild = spawnAliveChild(t);
  const livePayload = { pid: liveChild.pid, startedAt: new Date().toISOString() };

  // 1a. Active .workflow.lock blocks assertNoActiveOperations
  const wfLock = path.join(projectsRoot, 'proj_active/.workflow.lock');
  writeJson(wfLock, { ...livePayload, projectId: 'proj_active' });
  assert.throws(
    () => purgeMod.assertNoActiveOperations(projectsRoot, { flowRuntimeRoot: flowRuntime, workspaceBase: ws }),
    /workflow activa/i,
  );
  fs.unlinkSync(wfLock);

  // 1b. Active .dom-check-sem/slot-0.lock blocks assertNoActiveOperations
  const domLock = path.join(projectsRoot, 'episodes/ep-1/work/.dom-check-sem/slot-0.lock');
  writeJson(domLock, { ...livePayload, episodeId: 'ep-1', slot: 0 });
  assert.throws(
    () => purgeMod.assertNoActiveOperations(projectsRoot, { flowRuntimeRoot: flowRuntime, workspaceBase: ws }),
    /chequeo DOM activo/i,
  );
  fs.unlinkSync(domLock);

  // 1c. Active .runtime/flow/.flow.lock blocks assertNoActiveOperations
  const flowLock = path.join(flowRuntime, '.flow.lock');
  writeJson(flowLock, { ...livePayload, action: 'flow.run' });
  assert.throws(
    () => purgeMod.assertNoActiveOperations(projectsRoot, { flowRuntimeRoot: flowRuntime, workspaceBase: ws }),
    /Flow activa/i,
  );
  fs.unlinkSync(flowLock);

  // Clean state does NOT throw
  assert.doesNotThrow(() => purgeMod.assertNoActiveOperations(projectsRoot, { flowRuntimeRoot: flowRuntime, workspaceBase: ws }));

  // 2. archiveCompactTelemetryBeforePurge writes deduped JSONL summaries
  writeJson(path.join(projectsRoot, 'proj_active/manifest.json'), {
    id: 'proj_active',
    name: 'Episodio Telemetría',
    episodeId: 'ep-1',
    createdAt: '2026-12-01T10:00:00.000Z',
    render: { sha256: 'd'.repeat(64) },
  });
  writeJson(path.join(projectsRoot, 'proj_active/telemetry.json'), {
    updatedAt: '2026-12-01T10:05:00.000Z',
    steps: [
      { stage: 'voice', stepKey: 'voice.prepare', status: 'ok', durationMs: 1200 },
      { stage: 'render', stepKey: 'render.run', status: 'ok', durationMs: 8500 },
    ],
  });
  const archiveFile = path.join(runtimeDir, 'telemetry-archive/runs.jsonl');
  const firstArch = purgeMod.archiveCompactTelemetryBeforePurge({
    projectsRoot,
    studioData: path.join(projectsRoot, 'studio-data'),
    archiveFile,
  });
  assert.equal(firstArch.archivedCount, 1);
  assert.equal(fs.existsSync(archiveFile), true);
  const lines1 = fs.readFileSync(archiveFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines1.length, 1);
  assert.equal(lines1[0].projectId, 'proj_active');
  assert.equal(lines1[0].stagesSummary.voice.totalMs, 1200);
  assert.equal(lines1[0].stagesSummary.render.totalMs, 8500);

  // Second run on identical telemetry is deduped (0 new lines)
  const secondArch = purgeMod.archiveCompactTelemetryBeforePurge({
    projectsRoot,
    studioData: path.join(projectsRoot, 'studio-data'),
    archiveFile,
  });
  assert.equal(secondArch.archivedCount, 0);
  assert.equal(fs.readFileSync(archiveFile, 'utf8').trim().split('\n').length, 1);

  // 3. pruneRuntimeVisualSheetsAndStudioLogs prunes sheets + stale logs while keeping active server log
  const sheetsDir = path.join(runtimeDir, 'visual-style-sheets');
  fs.mkdirSync(sheetsDir, { recursive: true });
  fs.writeFileSync(path.join(sheetsDir, 'dada-sheet-1.jpg'), 'jpg-bytes');
  fs.writeFileSync(path.join(runtimeDir, 'studio-3456.log'), 'live-log');
  fs.writeFileSync(path.join(runtimeDir, 'studio-9999.log'), 'stale-log');
  writeJson(path.join(runtimeDir, 'studio-server.lock'), {
    pid: liveChild.pid,
    port: 3456,
    host: '127.0.0.1',
    startedAt: new Date().toISOString(),
  });

  const pruned = purgeMod.pruneRuntimeVisualSheetsAndStudioLogs(ws);
  assert.deepEqual(pruned.prunedVisualStyleSheets, ['dada-sheet-1.jpg']);
  assert.deepEqual(pruned.prunedStudioLogs, ['studio-9999.log']);
  assert.equal(fs.existsSync(path.join(runtimeDir, 'studio-3456.log')), true, 'Live studio server log must be preserved');
  assert.equal(fs.existsSync(path.join(runtimeDir, 'studio-9999.log')), false, 'Stale studio log must be pruned');
});
