'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-sec-cache-'));
const dataDir = path.join(root, 'data');
const projectsRoot = path.join(root, 'productions');
const exportsRoot = path.join(root, 'exports');
const voicesDir = path.join(root, 'voices');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(projectsRoot, { recursive: true });

process.env.VOZ_CIRO_DISABLE_DOTENV = '1';
process.env.VOZ_CIRO_DATA_DIR = dataDir;
process.env.VOZ_CIRO_EXPORT_DIR = exportsRoot;
process.env.FABRICA_PROJECTS_ROOT = projectsRoot;
process.env.VOZ_CIRO_VOICE_DIR = voicesDir;
delete process.env.HOST;

const {
  server,
  HOST,
  acquireStudioServerLock,
  updateJobStatus,
  getActiveJobStatus,
  activeCalibrations,
  activeMutationRequests,
} = require('../server');
const productionCore = require('../../../packages/core/projects.cjs');
const fileLock = require('../../../packages/core/file-lock.cjs');
const config = require('../../../packages/core/config.cjs');

let base;
let port;
test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  base = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

function rawHttpGet(targetPort, rawPath) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(targetPort, '127.0.0.1', () => {
      sock.write(`GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1:${targetPort}\r\nConnection: close\r\n\r\n`);
    });
    const chunks = [];
    sock.on('data', (c) => chunks.push(c));
    sock.on('error', reject);
    sock.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const [head, ...bodyParts] = raw.split('\r\n\r\n');
      const statusLine = head.split('\r\n')[0] || '';
      const status = Number((statusLine.match(/HTTP\/\d\.\d\s+(\d+)/) || [])[1] || 0);
      resolve({ status, head, body: bodyParts.join('\r\n\r\n') });
    });
  });
}

test('server default HOST is 127.0.0.1', () => {
  assert.equal(HOST, '127.0.0.1');
});

test('static server rejects symlink escapes and sibling-prefix traversal (public-evil/)', async (t) => {
  const publicDir = path.resolve(__dirname, '../public');
  const outsideSecret = path.join(root, 'outside-secret.txt');
  fs.writeFileSync(outsideSecret, 'TOP_SECRET_OUTSIDE_DATA', 'utf8');

  const symlinkName = `.tmp-escape-link-${process.pid}-${Date.now()}.txt`;
  const symlinkPath = path.join(publicDir, symlinkName);
  const siblingDirName = `public-evil-${process.pid}-${Date.now()}`;
  const siblingDir = path.resolve(publicDir, '..', siblingDirName);

  t.after(() => {
    try { fs.rmSync(symlinkPath, { force: true }); } catch {}
    try { fs.rmSync(siblingDir, { recursive: true, force: true }); } catch {}
  });

  fs.symlinkSync(outsideSecret, symlinkPath);
  fs.mkdirSync(siblingDir, { recursive: true });
  fs.writeFileSync(path.join(siblingDir, 'leak.txt'), 'SIBLING_SECRET_LEAK', 'utf8');

  // 1. Symlink inside public/ pointing outside public/ -> 403
  const symRes = await fetch(`${base}/${encodeURIComponent(symlinkName)}`);
  assert.equal(symRes.status, 403);
  assert.equal((await symRes.text()).includes('TOP_SECRET_OUTSIDE_DATA'), false);

  // 2. Sibling-prefix traversal via percent-encoded .. -> 403
  const encTravRes = await fetch(`${base}/%2e%2e/${siblingDirName}/leak.txt`);
  assert.ok([403, 404].includes(encTravRes.status), `Expected 403/404, got ${encTravRes.status}`);
  assert.equal((await encTravRes.text()).includes('SIBLING_SECRET_LEAK'), false);

  // 3. Raw socket traversal /../public-evil-.../leak.txt -> 403/404, never 200
  const rawTrav = await rawHttpGet(port, `/../${siblingDirName}/leak.txt`);
  assert.ok([403, 404].includes(rawTrav.status), `Expected 403/404, got ${rawTrav.status}`);
  assert.equal(rawTrav.body.includes('SIBLING_SECRET_LEAK'), false);

  // 4. Legitimate static file still serves 200
  const okRes = await fetch(`${base}/index.html`);
  assert.equal(okRes.status, 200);
});

test('/history/ returns 416 with Content-Range on invalid Range and 206 on valid Range', async () => {
  const sampleFile = path.join(dataDir, 'range_test_clip.mp4');
  const payload = Buffer.from('0123456789abcdef'); // 16 bytes
  fs.writeFileSync(sampleFile, payload);

  const valid206 = await fetch(`${base}/history/range_test_clip.mp4`, { headers: { Range: 'bytes=2-5' } });
  assert.equal(valid206.status, 206);
  assert.equal(valid206.headers.get('content-range'), 'bytes 2-5/16');
  assert.equal(await valid206.text(), '2345');

  const suffix206 = await fetch(`${base}/history/range_test_clip.mp4`, { headers: { Range: 'bytes=-4' } });
  assert.equal(suffix206.status, 206);
  assert.equal(suffix206.headers.get('content-range'), 'bytes 12-15/16');
  assert.equal(await suffix206.text(), 'cdef');

  for (const badRange of ['bytes=999999-', 'bytes=10-5', 'bytes=0-2,5-7', 'bytes=-0', 'bytes=-']) {
    const res416 = await fetch(`${base}/history/range_test_clip.mp4`, { headers: { Range: badRange } });
    assert.equal(res416.status, 416, `Expected 416 for Range "${badRange}", got ${res416.status}`);
    assert.equal(res416.headers.get('content-range'), 'bytes */16');
  }
});

test('acquireStudioServerLock blocks duplicate persistent start with STUDIO_ALREADY_RUNNING, bypasses port 0 / allowMulti, and reclaims dead lock', (t) => {
  const tmpRuntime = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-singleton-lock-'));
  t.after(() => fs.rmSync(tmpRuntime, { recursive: true, force: true }));

  const lockFile = path.join(tmpRuntime, 'studio-server.lock');
  const release1 = acquireStudioServerLock(3456, { runtimeDir: tmpRuntime, registerExitCleanup: false });
  t.after(() => release1());

  assert.equal(fileLock.inspectActiveLock(lockFile).active, true);
  const {holder} = fileLock.inspectActiveLock(lockFile);
  assert.equal(holder.pid, process.pid);
  assert.equal(holder.port, 3456);
  assert.equal(holder.host, '127.0.0.1');

  // Second persistent start on another port MUST fail with STUDIO_ALREADY_RUNNING
  assert.throws(
    () => acquireStudioServerLock(3457, { runtimeDir: tmpRuntime, registerExitCleanup: false }),
    (err) => {
      assert.equal(err.code, 'STUDIO_ALREADY_RUNNING');
      assert.match(err.message, /http:\/\/127\.0\.0\.1:3456/);
      assert.match(err.message, new RegExp(`PID ${process.pid}`));
      return true;
    },
  );
  assert.equal(fileLock.inspectActiveLock(lockFile).active, true, 'Failed acquisition must preserve the live lock');

  // Ephemeral port 0 bypasses singleton lock
  const ephemeralRelease = acquireStudioServerLock(0, { runtimeDir: tmpRuntime });
  assert.equal(ephemeralRelease.bypassed, true);

  // allowMulti: true bypasses singleton lock
  const multiRelease = acquireStudioServerLock(3457, { runtimeDir: tmpRuntime, allowMulti: true });
  assert.equal(multiRelease.bypassed, true);

  // Release removes lock and allows subsequent start
  release1();
  assert.equal(fileLock.inspectActiveLock(lockFile).active, false);

  // Dead PID lock is reclaimed cleanly
  fs.writeFileSync(lockFile, JSON.stringify({ pid: 2147483647, token: 'dead', port: 3456, host: '127.0.0.1' }));
  const release2 = acquireStudioServerLock(3458, { runtimeDir: tmpRuntime, registerExitCleanup: false });
  try {
    const nextHolder = fileLock.inspectActiveLock(lockFile).holder;
    assert.equal(nextHolder.pid, process.pid);
    assert.equal(nextHolder.port, 3458);
  } finally {
    release2();
  }
  assert.equal(fileLock.inspectActiveLock(lockFile).active, false);
});

test('/api/projects/delete writes updated projects.json before removing projects/<id>/ under projects.json.lock', async () => {
  const createRes = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Proyecto Delete Order', scriptText: 'Hola prueba.' }),
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  const projectId = created.project.id;
  const projDir = path.join(projectsRoot, projectId);
  assert.equal(fs.existsSync(projDir), true);

  const projectsFile = path.join(dataDir, 'projects.json');
  const lockFile = `${projectsFile}.lock`;
  let sawProjectsUpdatedBeforeDirDelete = false;
  let sawLockHeldDuringDirDelete = false;
  const origRmSync = fs.rmSync;
  fs.rmSync = function spyRm(target, ...rest) {
    if (typeof target === 'string' && path.resolve(target) === path.resolve(projDir)) {
      const currentProjects = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
      sawProjectsUpdatedBeforeDirDelete = !currentProjects.some((p) => p.id === projectId);
      sawLockHeldDuringDirDelete = fileLock.inspectActiveLock(lockFile).active;
    }
    return origRmSync.call(this, target, ...rest);
  };
  try {
    const delRes = await fetch(`${base}/api/projects/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId }),
    });
    assert.equal(delRes.status, 200);
  } finally {
    fs.rmSync = origRmSync;
  }

  assert.equal(sawProjectsUpdatedBeforeDirDelete, true, 'projects.json must be written BEFORE deleting projects/<id>/');
  assert.equal(sawLockHeldDuringDirDelete, true, 'projects.json.lock must be held during project directory deletion');
  assert.equal(fs.existsSync(projDir), false);
  assert.equal(fileLock.inspectActiveLock(lockFile).active, false, 'projects.json.lock must be released after delete');
  assert.equal(typeof fileLock.withFileLockSync, 'function');
});

test('V04: POST /api/voices/clone enforces strict registerKey whitelist and rejects path traversal with 400', async () => {
  const outsideSentinel = path.join(root, 'source_register_pwned.wav');
  const validKeys = ['normal', 'susurrando', 'triste', 'alegre', 'riendo', 'gritando'];
  const invalidKeys = [
    '../pwned',
    '..\\pwned',
    '../../outside',
    'normal/../escape',
    'susurrando/../../leak',
    'evil_register',
    '   ',
    ['normal'],
    { key: 'normal' },
  ];

  for (const badKey of invalidKeys) {
    const res = await fetch(`${base}/api/voices/clone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        registerKey: badKey,
        sourceAudioBase64: Buffer.from('FAKE_WAV_DATA').toString('base64'),
        consentAudioBase64: Buffer.from('FAKE_CONSENT_DATA').toString('base64'),
      }),
    });
    assert.equal(res.status, 400, `Expected 400 for registerKey=${JSON.stringify(badKey)}, got ${res.status}`);
    const payload = await res.json();
    assert.equal(payload.error?.code, 'INVALID_REGISTER_KEY');
  }

  assert.equal(fs.existsSync(outsideSentinel), false, 'Traversal payload must never write outside VOICE_DIR');
  const writtenRegisterFiles = fs.existsSync(voicesDir)
    ? fs.readdirSync(voicesDir).filter((f) => f.startsWith('source_register_'))
    : [];
  assert.deepEqual(writtenRegisterFiles, [], 'Rejected registerKey requests must write zero files in VOICE_DIR');

  // Whitelisted keys pass registerKey validation (failing later with 400 only when audio payload is omitted)
  for (const okKey of validKeys) {
    const res = await fetch(`${base}/api/voices/clone`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ registerKey: okKey }),
    });
    assert.equal(res.status, 400);
    const payload = await res.json();
    assert.notEqual(payload.error?.code, 'INVALID_REGISTER_KEY');
  }
});

test('V05: POST /api/projects/delete protects DATA_DIR on empty/missing stamp, blocks activeCalibrations (409), releases .operation.lock before rmSync, and isolates VOZ_CIRO_DATA_DIR', async (t) => {
  // 1. Create survivor project + two projects with dangerous/empty-stamp masterWavFileName values
  const survivorRes = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Survivor Project', scriptText: 'Sobrevive intacto.' }),
  });
  assert.equal(survivorRes.status, 201);
  const survivorId = (await survivorRes.json()).project.id;

  const emptyStampRes = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Empty Stamp Project', scriptText: 'Sin stamp.' }),
  });
  assert.equal(emptyStampRes.status, 201);
  const emptyStampId = (await emptyStampRes.json()).project.id;

  const noPrefixRes = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Unprefixed Wav Project', scriptText: 'Nombre peligroso.' }),
  });
  assert.equal(noPrefixRes.status, 201);
  const noPrefixId = (await noPrefixRes.json()).project.id;

  const projectsFile = path.join(dataDir, 'projects.json');
  const survivorWav = 'tts_voz_ciro_1x_fiel_survivor_stamp.wav';
  const survivorBp = 'blueprint_voz_ciro_flow_survivor_stamp.json';
  const survivorMeta = 'session_meta_survivor_stamp.json';
  const emptyStampWav = 'tts_voz_ciro_1x_fiel_.wav'; // getSessionStampFromWav -> ''
  const dangerousUnprefixedWav = 'projects.wav'; // getSessionStampFromWav -> 'projects' (matches projects.json if f.includes ran!)
  const unrelatedDataFile = 'keep_unrelated_artifact.json';

  fs.writeFileSync(path.join(dataDir, survivorWav), 'survivor-wav');
  fs.writeFileSync(path.join(dataDir, survivorBp), '{"titulo":"Survivor"}');
  fs.writeFileSync(path.join(dataDir, survivorMeta), '{"masterWavFileName":"tts_voz_ciro_1x_fiel_survivor_stamp.wav"}');
  fs.writeFileSync(path.join(dataDir, emptyStampWav), 'empty-stamp-wav');
  fs.writeFileSync(path.join(dataDir, dangerousUnprefixedWav), 'unprefixed-projects-wav');
  fs.writeFileSync(path.join(dataDir, unrelatedDataFile), '{"keep":true}');

  const rawList = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
  for (const p of rawList) {
    if (p.id === survivorId) {
      p.masterWavFileName = survivorWav;
      p.jsonFileName = survivorBp;
    } else if (p.id === emptyStampId) {
      p.masterWavFileName = emptyStampWav;
    } else if (p.id === noPrefixId) {
      p.masterWavFileName = dangerousUnprefixedWav;
    }
  }
  fs.writeFileSync(projectsFile, JSON.stringify(rawList, null, 2));

  // 2. Reject delete with 409 when activeCalibrations has projectId
  activeCalibrations.add(emptyStampId);
  try {
    const busyDel = await fetch(`${base}/api/projects/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: emptyStampId }),
    });
    assert.equal(busyDel.status, 409);
    assert.equal(fs.existsSync(path.join(projectsRoot, emptyStampId)), true);
  } finally {
    activeCalibrations.delete(emptyStampId);
  }

  // 3. Delete empty-stamp project and verify .operation.lock is released BEFORE rmSync AND DATA_DIR stays intact
  const emptyProjDir = path.join(projectsRoot, emptyStampId);
  const emptyOpLock = path.join(emptyProjDir, '.operation.lock');
  let opLockActiveDuringRm = null;
  const origRmSync = fs.rmSync;
  fs.rmSync = function spyOpLockRm(target, ...rest) {
    if (typeof target === 'string' && path.resolve(target) === path.resolve(emptyProjDir)) {
      opLockActiveDuringRm = fileLock.inspectActiveLock(emptyOpLock).active;
    }
    return origRmSync.call(this, target, ...rest);
  };
  try {
    const delEmpty = await fetch(`${base}/api/projects/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: emptyStampId }),
    });
    assert.equal(delEmpty.status, 200);
  } finally {
    fs.rmSync = origRmSync;
  }

  assert.equal(opLockActiveDuringRm, false, '.operation.lock must be released BEFORE deleting <projectsRoot>/<id>');
  assert.equal(fs.existsSync(emptyProjDir), false);
  assert.equal(fs.existsSync(path.join(dataDir, emptyStampWav)), false);
  assert.equal(fs.existsSync(projectsFile), true, 'projects.json MUST survive empty-stamp delete');
  assert.equal(fs.existsSync(path.join(dataDir, survivorWav)), true);
  assert.equal(fs.existsSync(path.join(dataDir, survivorBp)), true);
  assert.equal(fs.existsSync(path.join(dataDir, survivorMeta)), true);
  assert.equal(fs.existsSync(path.join(dataDir, unrelatedDataFile)), true);

  // 4. Delete project with unprefixed "projects.wav" and verify projects.json is never matched by substring
  const delUnprefixed = await fetch(`${base}/api/projects/delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId: noPrefixId }),
  });
  assert.equal(delUnprefixed.status, 200);
  assert.equal(fs.existsSync(path.join(dataDir, dangerousUnprefixedWav)), false);
  assert.equal(fs.existsSync(projectsFile), true, 'projects.json MUST survive unprefixed projects.wav delete');
  const remainingProjects = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
  assert.equal(remainingProjects.some((p) => p.id === survivorId), true);

  // 5. Cross-workspace protection when VOZ_CIRO_DATA_DIR is isolated and FABRICA_PROJECTS_ROOT is unset
  const fakeRealWorkspaceProjects = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-real-projects-'));
  t.after(() => fs.rmSync(fakeRealWorkspaceProjects, { recursive: true, force: true }));
  const sharedId = 'proj_cross_ws_guard';
  const externalRealProjectDir = path.join(fakeRealWorkspaceProjects, sharedId);
  fs.mkdirSync(externalRealProjectDir, { recursive: true });
  fs.writeFileSync(path.join(externalRealProjectDir, 'manifest.json'), JSON.stringify({ id: sharedId, precious: true }));

  const prevEnvProjectsRoot = process.env.FABRICA_PROJECTS_ROOT;
  const prevCfgProjectsRoot = productionCore.cfg.projectsRoot;
  const prevCfgEpisodesRoot = productionCore.cfg.episodesRoot;
  delete process.env.FABRICA_PROJECTS_ROOT;
  productionCore.cfg.projectsRoot = fakeRealWorkspaceProjects;
  productionCore.cfg.episodesRoot = path.join(fakeRealWorkspaceProjects, 'episodes');
  try {
    const curList = JSON.parse(fs.readFileSync(projectsFile, 'utf8'));
    curList.push({
      id: sharedId,
      name: 'Isolated Catalog Entry',
      scriptText: 'Aislado.',
      voiceId: 'auto',
      masterWavFileName: '',
      jsonFileName: '',
      resources: [],
    });
    fs.writeFileSync(projectsFile, JSON.stringify(curList, null, 2));

    const isoDel = await fetch(`${base}/api/projects/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: sharedId }),
    });
    assert.equal(isoDel.status, 200);
    assert.equal(
      fs.existsSync(path.join(externalRealProjectDir, 'manifest.json')),
      true,
      'Isolated VOZ_CIRO_DATA_DIR without explicit FABRICA_PROJECTS_ROOT must NEVER delete external cfg.projectsRoot/<id>',
    );
  } finally {
    process.env.FABRICA_PROJECTS_ROOT = prevEnvProjectsRoot;
    productionCore.cfg.projectsRoot = prevCfgProjectsRoot;
    productionCore.cfg.episodesRoot = prevCfgEpisodesRoot;
  }
});

test('P1-13: /history/%ZZ returns 400 without corrupting activeJobStatus, unrelated route errors preserve activeJobStatus, and /api/fabrica/* mutations block /api/cache/clear', async () => {
  const seededStatus = {
    active: true,
    projectId: 'proj_active_voice',
    jobType: 'calibrate',
    step: 2,
    totalSteps: 4,
    progress: 58,
    title: 'Etapa 1 · Calibrando escena 2/4',
    detail: 'Sintetizando voz 1.0x...',
    startedAt: 1700000000000,
  };
  updateJobStatus(seededStatus);
  try {
    // 1. Malformed percent-encoding in /history/ returns 400 and never alters activeJobStatus
    const badPct1 = await rawHttpGet(port, '/history/%ZZ.wav');
    assert.equal(badPct1.status, 400);
    const badPct2 = await rawHttpGet(port, '/history/%E0%A4%A.mp4');
    assert.equal(badPct2.status, 400);

    const statusAfterHistory = await (await fetch(`${base}/api/job-status`)).json();
    assert.deepEqual(statusAfterHistory, getActiveJobStatus());
    assert.equal(statusAfterHistory.active, true);
    assert.equal(statusAfterHistory.projectId, 'proj_active_voice');
    assert.equal(statusAfterHistory.progress, 58);
    assert.equal(statusAfterHistory.title, 'Etapa 1 · Calibrando escena 2/4');

    // 2. Error thrown in an unrelated endpoint (malformed JSON POST) hits global catch without overwriting activeJobStatus
    const badJsonRes = await fetch(`${base}/api/projects/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{ invalid json payload',
    });
    assert.equal(badJsonRes.status, 500);
    const statusAfterBadJson = await (await fetch(`${base}/api/job-status`)).json();
    assert.equal(statusAfterBadJson.active, true);
    assert.equal(statusAfterBadJson.projectId, 'proj_active_voice');
    assert.equal(statusAfterBadJson.title, 'Etapa 1 · Calibrando escena 2/4');
  } finally {
    updateJobStatus({ active: false, projectId: null, step: 0, progress: 0, title: 'En espera', detail: '' });
  }

  // 3. /api/fabrica/* POST/PUT/DELETE mutations register in activeMutationRequests and block /api/cache/clear
  const createRes = await fetch(`${base}/api/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Fabrica Mutation Guard', scriptText: 'Texto.' }),
  });
  assert.equal(createRes.status, 201);
  const pid = (await createRes.json()).project.id;

  const tmpProtected = path.join(dataDir, 'tmp_inflight_fabrica.wav');
  fs.writeFileSync(tmpProtected, 'must-not-be-deleted-while-fabrica-mutates');

  const origSetStageActivity = productionCore.telemetry.setStageActivity;
  let sawMutationRegistered = false;
  let cacheClearWhileFabricaActiveStatus = null;
  productionCore.telemetry.setStageActivity = function hookedSetStageActivity(...args) {
    sawMutationRegistered = activeMutationRequests.size > 0;
    return origSetStageActivity.apply(this, args);
  };

  let releaseGate;
  const gatePromise = new Promise((resolve) => { releaseGate = resolve; });
  const fakeInFlightFabricaReq = { method: 'PUT', url: `/api/fabrica/projects/${pid}/research/draft` };
  activeMutationRequests.add(fakeInFlightFabricaReq);
  try {
    const blockedClear = await fetch(`${base}/api/cache/clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    cacheClearWhileFabricaActiveStatus = blockedClear.status;
    assert.equal(cacheClearWhileFabricaActiveStatus, 409);
    assert.equal(fs.existsSync(tmpProtected), true);
  } finally {
    activeMutationRequests.delete(fakeInFlightFabricaReq);
    releaseGate();
  }

  try {
    const actRes = await fetch(`${base}/api/fabrica/projects/${pid}/stage-activity`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stage: 'research', label: 'Redactando guion' }),
    });
    assert.equal(actRes.status, 200);
    assert.equal(sawMutationRegistered, true, 'POST /api/fabrica/* must be registered in activeMutationRequests during execution');
    assert.equal(activeMutationRequests.size, 0, 'activeMutationRequests must clean up after /api/fabrica/* completes');

    const delActRes = await fetch(`${base}/api/fabrica/projects/${pid}/stage-activity`, { method: 'DELETE' });
    assert.equal(delActRes.status, 200);
    assert.equal(activeMutationRequests.size, 0);
  } finally {
    productionCore.telemetry.setStageActivity = origSetStageActivity;
    fs.rmSync(tmpProtected, { force: true });
  }
});
