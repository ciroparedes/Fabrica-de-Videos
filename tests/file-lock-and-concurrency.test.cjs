'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { DatabaseSync } = require('node:sqlite');

const root = path.resolve(__dirname, '..');
const fileLock = require('../packages/core/file-lock.cjs');
const assetTaxonomy = require('../packages/core/asset-taxonomy.cjs');
const flowState = require('../packages/core/flow/state.cjs');
const flowCdp = require('../packages/core/flow/cdp.cjs');
const telemetry = require('../packages/core/telemetry.cjs');

function spawnNodeScript(code, args = [], extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code, ...args], {
      cwd: root,
      env: { ...process.env, NODE_TEST_CONTEXT: '', ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('exit', (codeVal) => {
      resolve({ code: codeVal, stdout, stderr });
    });
  });
}

test('file-lock.cjs multi-process parallel contention (8 workers) guarantees mutual exclusion and zero partial reads', async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-lock-mp8-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const lockPath = path.join(tmp, 'shared.lock');
  const counterFile = path.join(tmp, 'counter.json');
  const traceFile = path.join(tmp, 'trace.jsonl');
  fs.writeFileSync(counterFile, JSON.stringify({ count: 0 }));

  const workerCode = `
    const fs = require('node:fs');
    const fileLock = require(${JSON.stringify(path.join(root, 'packages/core/file-lock.cjs'))});
    const [lockPath, counterFile, traceFile, workerId, itersStr] = process.argv.slice(1);
    const iters = Number(itersStr);
    const waitBuf = new Int32Array(new SharedArrayBuffer(4));
    for (let i = 0; i < iters; i += 1) {
      const observed = fileLock.inspectActiveLock(lockPath);
      if (observed.active && !observed.holder?.token) throw new Error('PARTIAL_LOCK_RECORD');

      fileLock.withFileLockSync(
        lockPath,
        { action: 'worker-' + workerId, timeoutMs: 15000, initialDelayMs: 3, maxDelayMs: 25 },
        () => {
          fs.appendFileSync(traceFile, JSON.stringify({ ev: 'enter', workerId, i, pid: process.pid }) + '\\n');
          const doc = JSON.parse(fs.readFileSync(counterFile, 'utf8'));
          Atomics.wait(waitBuf, 0, 0, 2);
          doc.count += 1;
          fs.writeFileSync(counterFile, JSON.stringify(doc));
          fs.appendFileSync(traceFile, JSON.stringify({ ev: 'exit', workerId, i, pid: process.pid }) + '\\n');
        },
      );
    }
  `;

  const workerCount = 8;
  const iterationsPerWorker = 6;
  const results = await Promise.all(
    Array.from({ length: workerCount }, (_, idx) =>
      spawnNodeScript(workerCode, [lockPath, counterFile, traceFile, String(idx), String(iterationsPerWorker)]),
    ),
  );

  for (const res of results) {
    assert.equal(res.code, 0, `Worker failed: ${res.stderr}`);
  }

  const finalCounter = JSON.parse(fs.readFileSync(counterFile, 'utf8'));
  assert.equal(finalCounter.count, workerCount * iterationsPerWorker);
  assert.equal(fileLock.inspectActiveLock(lockPath).active, false, 'Lock must be released after all workers exit');

  const events = fs
    .readFileSync(traceFile, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.equal(events.length, workerCount * iterationsPerWorker * 2);
  let active = 0;
  let maxActive = 0;
  for (const ev of events) {
    if (ev.ev === 'enter') active += 1;
    else if (ev.ev === 'exit') active -= 1;
    if (active > maxActive) maxActive = active;
    assert.ok(active >= 0 && active <= 1, `Mutual exclusion violated: active=${active}`);
  }
  assert.equal(active, 0);
  assert.equal(maxActive, 1);
});

test('file-lock.cjs dead-PID reclaim, corrupt-lock grace, live-PID preservation on timeout, reservation, reentrancy & heartbeat', async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-lock-unit-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const lockPath = path.join(tmp, 'test.lock');

  // 1. inspectActiveLock when absent
  assert.deepEqual(fileLock.inspectActiveLock(lockPath), { active: false, stale: false, holder: null });
  assert.equal(fs.existsSync(fileLock.databasePathForLock(lockPath)), false);

  // 2. Dead-PID reclaim even with timeoutMs: 0
  const deadPid = 99999999;
  assert.equal(fileLock.pidAlive(deadPid), false);
  fs.writeFileSync(lockPath, JSON.stringify({ pid: deadPid, token: 'dead-tok', action: 'crashed.op', ts: Date.now() }));
  const deadInspected = fileLock.inspectActiveLock(lockPath);
  assert.equal(deadInspected.active, false);
  assert.equal(deadInspected.stale, true);
  assert.equal(deadInspected.holder.pid, deadPid);

  const rel1 = fileLock.acquireFileLockSync(lockPath, { action: 'reclaimed.op', timeoutMs: 0 });
  assert.ok(typeof rel1.token === 'string' && rel1.token.length > 0);
  const liveInspected = fileLock.inspectActiveLock(lockPath);
  assert.equal(liveInspected.active, true);
  assert.equal(liveInspected.stale, false);
  assert.equal(liveInspected.holder.pid, process.pid);
  assert.equal(liveInspected.holder.token, rel1.token);

  // 3. Live-PID preservation on timeout (never deletes live lock!)
  const holderBefore = fileLock.inspectActiveLock(lockPath).holder;
  assert.throws(
    () =>
      fileLock.acquireFileLockSync(lockPath, {
        action: 'contender',
        timeoutMs: 60,
        initialDelayMs: 10,
        busyCode: 'CUSTOM_BUSY',
      }),
    (err) => {
      assert.equal(err.code, 'CUSTOM_BUSY');
      assert.equal(err.statusCode, 409);
      assert.equal(err.lockPath, lockPath);
      assert.equal(err.holder?.token, rel1.token);
      assert.equal(err.holder?.action, 'reclaimed.op');
      return true;
    },
  );
  assert.deepEqual(fileLock.inspectActiveLock(lockPath).holder, holderBefore);

  // 4. Async acquireFileLock timeout also preserves live lock
  await assert.rejects(
    () =>
      fileLock.acquireFileLock(lockPath, {
        action: 'async-contender',
        timeoutMs: 60,
        initialDelayMs: 10,
        busyCode: 'ASYNC_BUSY',
      }),
    (err) => err.code === 'ASYNC_BUSY' && err.statusCode === 409 && err.holder?.token === rel1.token,
  );
  assert.equal(fileLock.inspectActiveLock(lockPath).active, true);

  // 5. Reservation handoff
  const resToken = rel1.token;
  assert.throws(
    () =>
      fileLock.acquireFileLockSync(lockPath, {
        action: 'render.run',
        reservation: resToken,
        expectedReservationAction: 'render.start',
        busyCode: 'RESERVATION_MISMATCH',
      }),
    (err) => err.code === 'RESERVATION_MISMATCH' && err.statusCode === 409,
  );
  const handoffRel = fileLock.acquireFileLockSync(lockPath, {
    action: 'render.run',
    reservation: resToken,
    expectedReservationAction: 'reclaimed.op',
  });
  assert.notEqual(handoffRel.token, resToken);
  rel1();
  assert.equal(fileLock.inspectActiveLock(lockPath).holder.token, handoffRel.token);
  assert.equal(fileLock.inspectActiveLock(lockPath).holder.action, 'render.run');
  assert.throws(() => fileLock.acquireFileLockSync(lockPath, {
    reservation: resToken, expectedReservationAction: 'reclaimed.op', timeoutMs: 0,
  }), {code:'LOCK_BUSY'});
  handoffRel();
  assert.equal(fileLock.inspectActiveLock(lockPath).active, false);

  // 6. Corrupt JSON lock is NOT reclaimed while fresh, IS reclaimed once > 2000ms old
  fs.writeFileSync(lockPath, '{corrupt-json');
  assert.throws(
    () => fileLock.acquireFileLockSync(lockPath, { action: 'after-corrupt', timeoutMs: 40, initialDelayMs: 10 }),
    (err) => err.code === 'LOCK_BUSY' && err.statusCode === 409,
  );
  const past = new Date(Date.now() - 5000);
  fs.utimesSync(lockPath, past, past);
  const relCorrupt = fileLock.acquireFileLockSync(lockPath, { action: 'reclaim-old-corrupt', timeoutMs: 0 });
  relCorrupt();
  assert.equal(fileLock.inspectActiveLock(lockPath).active, false);

  // 7. Reentrant withFileLockSync and async withFileLock
  const syncVal = fileLock.withFileLockSync(lockPath, { action: 'outer', reentrant: true }, () => {
    return fileLock.withFileLockSync(lockPath, { action: 'inner', reentrant: true, timeoutMs: 0 }, () => 'nested-ok');
  });
  assert.equal(syncVal, 'nested-ok');
  assert.equal(fileLock.inspectActiveLock(lockPath).active, false);

  const asyncVal = await fileLock.withFileLock(lockPath, { action: 'outer-async', reentrant: true }, async () => {
    return fileLock.withFileLock(lockPath, { action: 'inner-async', reentrant: true, timeoutMs: 0 }, async () => 'async-nested-ok');
  });
  assert.equal(asyncVal, 'async-nested-ok');
  assert.equal(fileLock.inspectActiveLock(lockPath).active, false);

  // 8. Async heartbeat refreshes ts while lock is held
  const hbRel = await fileLock.acquireFileLock(lockPath, { action: 'hb.op', heartbeatMs: 30 });
  const ts1 = fileLock.inspectActiveLock(lockPath).holder.ts;
  await new Promise((r) => setTimeout(r, 95));
  const ts2 = fileLock.inspectActiveLock(lockPath).holder.ts;
  assert.ok(ts2 > ts1, `Expected heartbeat to advance ts (${ts1} -> ${ts2})`);
  hbRel();
  assert.equal(fileLock.inspectActiveLock(lockPath).active, false);

  // 9. registerExitCleanup cleans lock when subprocess exits without calling release()
  const exitLockPath = path.join(tmp, 'exit-cleanup.lock');
  const exitRes = await spawnNodeScript(
    `
      const fileLock = require(${JSON.stringify(path.join(root, 'packages/core/file-lock.cjs'))});
      fileLock.acquireFileLockSync(process.argv[1], { action: 'exit.test', registerExitCleanup: true });
    `,
    [exitLockPath],
  );
  assert.equal(exitRes.code, 0, exitRes.stderr);
  assert.equal(fileLock.inspectActiveLock(exitLockPath).holder, null, 'registerExitCleanup must release the lock on process exit');
});

test('file-lock.cjs acquireSemaphoreSlot enforces maxSlots across subprocesses, reclaims dead slots, and throws DOM_CHECK_SLOT_TIMEOUT', async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-sem-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const semDir = path.join(tmp, '.dom-check-sem');
  const traceFile = path.join(tmp, 'sem-trace.jsonl');
  fs.mkdirSync(semDir, { recursive: true });

  // Seed a dead-PID slot-0.lock to verify stale reclamation under contention
  fs.writeFileSync(path.join(semDir, 'slot-0.lock'), JSON.stringify({ pid: 99999999, token: 'dead', ts: Date.now() }));

  const workerCode = `
    const fs = require('node:fs');
    const fileLock = require(${JSON.stringify(path.join(root, 'packages/core/file-lock.cjs'))});
    const [semDir, traceFile, idx] = process.argv.slice(1);
    (async () => {
      const release = await fileLock.acquireSemaphoreSlot(semDir, {
        maxSlots: 2,
        timeoutMs: 10000,
        pollIntervalMs: 15,
        maxPollIntervalMs: 40,
        heartbeatMs: 500,
        action: 'dom-check-' + idx,
        timeoutCode: 'DOM_CHECK_SLOT_TIMEOUT',
      });
      try {
        fs.appendFileSync(traceFile, JSON.stringify({ ev: 'enter', idx, slot: release.slot, pid: process.pid }) + '\\n');
        await new Promise((r) => setTimeout(r, 70));
        fs.appendFileSync(traceFile, JSON.stringify({ ev: 'exit', idx, slot: release.slot, pid: process.pid }) + '\\n');
      } finally {
        release();
      }
    })();
  `;

  const runs = await Promise.all(
    Array.from({ length: 6 }, (_, idx) => spawnNodeScript(workerCode, [semDir, traceFile, String(idx)])),
  );
  for (const r of runs) assert.equal(r.code, 0, r.stderr);

  const lines = fs
    .readFileSync(traceFile, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.equal(lines.length, 12);
  let active = 0;
  let peak = 0;
  for (const ev of lines) {
    if (ev.ev === 'enter') active += 1;
    else active -= 1;
    if (active > peak) peak = active;
    assert.ok(active <= 2, `Semaphore allowed >2 concurrent workers: ${active}`);
  }
  assert.equal(active, 0);
  assert.equal(peak, 2);

  // Timeout check: hold both slots and ensure 3rd acquirer throws DOM_CHECK_SLOT_TIMEOUT (never silent no-op!)
  const slotA = await fileLock.acquireSemaphoreSlot(semDir, { maxSlots: 2, timeoutMs: 500, action: 'hold-a' });
  const slotB = await fileLock.acquireSemaphoreSlot(semDir, { maxSlots: 2, timeoutMs: 500, action: 'hold-b' });
  try {
    await assert.rejects(
      () =>
        fileLock.acquireSemaphoreSlot(semDir, {
          maxSlots: 2,
          timeoutMs: 90,
          pollIntervalMs: 15,
          maxPollIntervalMs: 30,
          action: 'contender-c',
          timeoutCode: 'DOM_CHECK_SLOT_TIMEOUT',
        }),
      (err) => err.code === 'DOM_CHECK_SLOT_TIMEOUT' && err.statusCode === 409,
    );
    // Live slots must remain intact
    assert.equal(fileLock.inspectActiveLock(slotA.slotPath).active, true);
    assert.equal(fileLock.inspectActiveLock(slotB.slotPath).active, true);
  } finally {
    slotA();
    slotB();
  }
});

test('SQLite isolates workspace fixtures and canonicalizes aliases while maintenance excludes new acquisitions', (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-coordination-fixtures-')));
  t.after(() => fs.rmSync(tmp, {recursive:true,force:true}));
  const roots = ['workspace-a','workspace-b'].map(name => path.join(tmp,name));
  for (const directory of roots) fs.mkdirSync(directory);
  const alias = path.join(tmp, 'alias-a');
  fs.symlinkSync(roots[0], alias);
  const resourceA = path.join(roots[0], 'project.lock');
  const resourceB = path.join(roots[1], 'project.lock');
  const optionsA = {coordinationRoot: roots[0], timeoutMs: 0};
  const optionsB = {coordinationRoot: roots[1], timeoutMs: 0};
  const release = fileLock.acquireFileLockSync(resourceA, optionsA);
  try {
    assert.throws(() => fileLock.acquireFileLockSync(path.join(alias,'project.lock'), {
      coordinationRoot: alias, timeoutMs: 0,
    }), {code: 'LOCK_BUSY'});
    assert.throws(() => fileLock.acquireMaintenanceLockSync(resourceA, optionsA), {code:'WORKSPACE_BUSY'});
    const independent = fileLock.acquireFileLockSync(resourceB, optionsB);
    assert.notEqual(independent.databasePath, release.databasePath);
    independent();
  } finally {
    release();
  }
  const maintenance = fileLock.acquireMaintenanceLockSync(resourceA, optionsA);
  try {
    assert.throws(() => fileLock.acquireFileLockSync(resourceA, optionsA), {code:'LOCK_BUSY'});
    const allowed = fileLock.acquireFileLockSync(resourceA, {...optionsA, maintenanceToken:maintenance.token});
    allowed();
  } finally {
    maintenance();
  }
});

test('Flow cleanup keeps another project’s download and pacing and refuses to write under its live lock', t => {
  const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(),'fabrica-flow-cleanup-'));
  t.after(() => fs.rmSync(runtimeRoot,{recursive:true,force:true}));
  const paths = flowState.resolveFlowPaths({runtimeRoot});
  const state = flowState.defaultFlowState(paths.defaultEmail);
  state.workspaces.byProduction.current = 'https://flow.google.com/project/current';
  state.workspaces.byProduction.removed = 'https://flow.google.com/project/removed';
  state.pacing.lastStartedAt = new Date().toISOString();
  fs.mkdirSync(paths.downloadsDir,{recursive:true});
  const download = path.join(paths.downloadsDir,'active.mp4.crdownload');
  fs.writeFileSync(download,'fixture');
  flowState.writeFlowState(state,{runtimeRoot});
  const active = flowState.acquireFlowLock('flow.run:current',{runtimeRoot});
  try {
    assert.throws(() => flowState.cleanFlowRuntimeArtifacts({runtimeRoot,projectId:'removed',timeoutMs:0}), {code:'FLOW_LOCK_BUSY'});
    assert.ok(flowState.readFlowState({runtimeRoot}).workspaces.byProduction.removed);
  } finally {
    active();
  }
  assert.equal(flowState.cleanFlowRuntimeArtifacts({runtimeRoot,projectId:'removed'}).removedDownloads,0);
  const latest = flowState.readFlowState({runtimeRoot});
  assert.equal(latest.workspaces.byProduction.removed,undefined);
  assert.equal(latest.workspaces.byProduction.current,state.workspaces.byProduction.current);
  assert.equal(latest.pacing.lastStartedAt,state.pacing.lastStartedAt);
  assert.equal(fs.readFileSync(download,'utf8'),'fixture');
});

test('a render reservation can be consumed by only one subprocess', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'fabrica-render-reservation-'));
  t.after(() => fs.rmSync(tmp,{recursive:true,force:true}));
  const resource = path.join(tmp,'project.lock');
  const parent = fileLock.acquireFileLockSync(resource,{action:'render.start'});
  try {
    const script = `
      const lock = require(${JSON.stringify(path.join(root,'packages/core/file-lock.cjs'))});
      try {
        lock.acquireFileLockSync(process.argv[1], {
          action:'render', expectedReservationAction:'render.start', reservation:process.argv[2], timeoutMs:3000,
        });
        console.log('consumed');
      } catch (error) {
        console.log(error.code);
      }
    `;
    const claims = await Promise.all([0,1].map(() => spawnNodeScript(script,[resource,parent.token])));
    assert.ok(claims.every(result => result.code === 0));
    assert.deepEqual(claims.map(result => result.stdout.trim()).sort(),['LOCK_BUSY','consumed']);
    const reclaimed = fileLock.acquireFileLockSync(resource,{action:'new-render',timeoutMs:0});
    try {
      parent();
      assert.equal(fileLock.inspectActiveLock(resource).holder.token,reclaimed.token);
    } finally {
      reclaimed();
    }
  } finally {
    parent();
  }
});

test('flow/cdp.cjs cleanStaleChromeProfileLocks cleans dead-PID & dangling locks and rejects live-PID with FLOW_PROFILE_IN_USE', (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-chrome-lock-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const host = 'Ciro-Paredes-MBP.local';

  // 1. Empty profile dir -> no-op
  const emptyDir = path.join(tmp, 'empty');
  fs.mkdirSync(emptyDir, { recursive: true });
  assert.deepEqual(flowCdp.cleanStaleChromeProfileLocks(emptyDir, { hostname: host }), {
    cleaned: false,
    stalePid: null,
    removed: [],
  });

  // 2. Dead PID -> removes SingletonLock, SingletonSocket, SingletonCookie
  const deadDir = path.join(tmp, 'dead');
  fs.mkdirSync(deadDir, { recursive: true });
  fs.symlinkSync(`${host}-99999999`, path.join(deadDir, 'SingletonLock'));
  fs.writeFileSync(path.join(deadDir, 'SingletonSocket'), '');
  fs.writeFileSync(path.join(deadDir, 'SingletonCookie'), '');

  const cleanedDead = flowCdp.cleanStaleChromeProfileLocks(deadDir, {
    hostname: host,
    pidAlive: (pid) => pid === process.pid,
  });
  assert.equal(cleanedDead.cleaned, true);
  assert.equal(cleanedDead.stalePid, 99999999);
  assert.deepEqual(cleanedDead.removed, ['SingletonLock', 'SingletonSocket', 'SingletonCookie']);
  assert.throws(() => fs.lstatSync(path.join(deadDir, 'SingletonLock')), { code: 'ENOENT' });
  assert.throws(() => fs.lstatSync(path.join(deadDir, 'SingletonSocket')), { code: 'ENOENT' });
  assert.throws(() => fs.lstatSync(path.join(deadDir, 'SingletonCookie')), { code: 'ENOENT' });

  // 3. Live PID on same host -> throws FLOW_PROFILE_IN_USE and preserves all Singleton files
  const liveDir = path.join(tmp, 'live');
  fs.mkdirSync(liveDir, { recursive: true });
  fs.symlinkSync(`${host}-${process.pid}`, path.join(liveDir, 'SingletonLock'));
  fs.writeFileSync(path.join(liveDir, 'SingletonSocket'), 'socket');
  fs.writeFileSync(path.join(liveDir, 'SingletonCookie'), 'cookie');

  assert.throws(
    () =>
      flowCdp.cleanStaleChromeProfileLocks(liveDir, {
        hostname: host,
        pidAlive: (pid) => pid === process.pid,
      }),
    (err) => err.code === 'FLOW_PROFILE_IN_USE' && err.pid === process.pid && err.statusCode === 409,
  );
  assert.ok(fs.lstatSync(path.join(liveDir, 'SingletonLock')).isSymbolicLink());
  assert.equal(fs.existsSync(path.join(liveDir, 'SingletonSocket')), true);
  assert.equal(fs.existsSync(path.join(liveDir, 'SingletonCookie')), true);

  // 4. Dangling non-symlink SingletonLock -> cleaned safely
  const nonLinkDir = path.join(tmp, 'nonlink');
  fs.mkdirSync(nonLinkDir, { recursive: true });
  fs.writeFileSync(path.join(nonLinkDir, 'SingletonLock'), 'corrupt');
  const cleanedNonLink = flowCdp.cleanStaleChromeProfileLocks(nonLinkDir, { hostname: host });
  assert.equal(cleanedNonLink.cleaned, true);
  assert.equal(cleanedNonLink.stalePid, null);
  assert.deepEqual(cleanedNonLink.removed, ['SingletonLock']);
});

test('early migrated consumers (flow/state.cjs, telemetry.cjs) preserve lock semantics via file-lock.cjs', async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-consumers-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 1. flow/state.cjs preserves FLOW_LOCK_BUSY + activeAction + release.token
  const flowRel = flowState.acquireFlowLock('flow.generate', { runtimeRoot: tmp });
  assert.ok(typeof flowRel.token === 'string' && flowRel.token.length > 0);
  try {
    assert.throws(
      () => flowState.acquireFlowLock('flow.second', { runtimeRoot: tmp, timeoutMs: 40 }),
      (err) => err.code === 'FLOW_LOCK_BUSY' && err.statusCode === 409 && err.activeAction === 'flow.generate',
    );
  } finally {
    flowRel();
  }

  // 3. telemetry.cjs uses file-lock.cjs cleanly without leaving stale .lock behind
  const projectsRoot = path.join(tmp, 'projects');
  const studioData = path.join(projectsRoot, 'studio-data');
  const tel = telemetry.createTelemetry({ projectsRoot, studioData });
  const h = tel.beginProjectStep('proj_lock_check', { stage: 'assets', stepKey: 'assets.test', label: 'Assets test' });
  tel.updateProjectStep(h, { detail: 'halfway' });
  const doneDoc = tel.endProjectStep(h, { status: 'ok' });
  assert.equal(doneDoc.steps.length, 1);
  assert.equal(fs.existsSync(`${tel.telemetryFile('proj_lock_check')}.lock`), false);
});

test('asset-taxonomy.cjs canonical buckets, classification, regexes, and Gate 4A assetsTreeSha256 video exclusion', (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-taxonomy-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  assert.deepEqual(assetTaxonomy.VISUAL_ASSET_BUCKETS, ['png-front', 'png-back', 'brands', 'captures']);
  assert.deepEqual(assetTaxonomy.VIDEO_ASSET_BUCKETS, ['videos', 'video']);
  assert.deepEqual(assetTaxonomy.ALL_ASSET_BUCKETS, [
    'png-front',
    'png-back',
    'brands',
    'captures',
    'videos',
    'video',
    'fonts',
  ]);
  assert.equal(assetTaxonomy.PLACEMENT_TO_DIR.video, 'video');
  assert.equal(assetTaxonomy.PLACEMENT_TO_DIR.videos, 'videos');
  assert.equal(assetTaxonomy.PLACEMENT_TO_DIR.brands, 'brands');
  assert.equal(assetTaxonomy.PLACEMENT_TO_DIR.front, 'png-front');
  assert.equal(assetTaxonomy.DIR_TO_PLACEMENT['png-front'], 'front');
  assert.equal(assetTaxonomy.DIR_TO_PLACEMENT.brands, 'brands');
  assert.equal(assetTaxonomy.DIR_TO_PLACEMENT.videos, 'video');

  // classifyAssetRelPath
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/brands/openai.svg'), 'brand-svg');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets\\brands\\anthropic.svg'), 'brand-svg');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/brands/google.png'), 'brand-raster');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/brands/meta.webp'), 'brand-raster');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/brands/apple.jpg'), 'brand-raster');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/brands/x.jpeg'), 'brand-raster');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/png-front/legacy-logo.svg'), 'brand-svg');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/png-front/rocket.png'), 'png-front');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/png-back/backdrop.png'), 'png-back');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/captures/article.png'), 'captures');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/videos/ciro-cutout.webm'), 'video');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/video/broll.mp4'), 'video');
  assert.equal(assetTaxonomy.classifyAssetRelPath('assets/fonts/inter.woff2'), 'font');
  assert.equal(assetTaxonomy.classifyAssetRelPath('work/cover-reference.png'), 'cover-reference');
  assert.equal(assetTaxonomy.classifyAssetRelPath('output/portada-tiktok.png'), 'cover-tiktok');

  // isGate4AAuditedRelPath
  assert.equal(assetTaxonomy.isGate4AAuditedRelPath('assets/png-front/a.png'), true);
  assert.equal(assetTaxonomy.isGate4AAuditedRelPath('assets/png-back/b.png'), true);
  assert.equal(assetTaxonomy.isGate4AAuditedRelPath('assets/brands/c.svg'), true);
  assert.equal(assetTaxonomy.isGate4AAuditedRelPath('assets/brands/c.png'), true);
  assert.equal(assetTaxonomy.isGate4AAuditedRelPath('assets/captures/d.png'), true);
  assert.equal(assetTaxonomy.isGate4AAuditedRelPath('assets/videos/ciro-cutout.webm'), false);
  assert.equal(assetTaxonomy.isGate4AAuditedRelPath('assets/video/broll.mp4'), false);
  assert.equal(assetTaxonomy.isGate4AAuditedRelPath('assets/fonts/inter.woff2'), false);
  assert.equal(assetTaxonomy.isGate4AAuditedRelPath('work/cover-reference.png'), false);

  // buildAssetRelPathRegex
  const text =
    'Show `assets/brands/openai.svg`, png-front/prop.png, assets/captures/shot.webp, assets/videos/ciro-cutout.webm, and video/broll.mp4.';
  const withVid = [...text.matchAll(assetTaxonomy.buildAssetRelPathRegex({ includeVideo: true }))].map((m) => m[1]);
  assert.deepEqual(withVid, [
    'assets/brands/openai.svg',
    'png-front/prop.png',
    'assets/captures/shot.webp',
    'assets/videos/ciro-cutout.webm',
    'video/broll.mp4',
  ]);
  const noVidPrefixed = [
    ...text.matchAll(assetTaxonomy.buildAssetRelPathRegex({ includeVideo: false, requireAssetsPrefix: true })),
  ].map((m) => m[1]);
  assert.deepEqual(noVidPrefixed, ['assets/brands/openai.svg', 'assets/captures/shot.webp']);

  // walkEpisodeAssetBuckets & assetsTreeSha256 excludes assets/videos/ and assets/video/
  const epDir = path.join(tmp, 'episode-1');
  for (const sub of ['png-front', 'png-back', 'brands', 'captures', 'videos', 'video', 'fonts']) {
    fs.mkdirSync(path.join(epDir, 'assets', sub), { recursive: true });
  }
  fs.writeFileSync(path.join(epDir, 'assets/png-front/hero.png'), 'png-front-bytes');
  fs.writeFileSync(path.join(epDir, 'assets/png-back/stage.png'), 'png-back-bytes');
  fs.writeFileSync(path.join(epDir, 'assets/brands/openai.svg'), '<svg/>');
  fs.writeFileSync(path.join(epDir, 'assets/captures/doc.png'), 'capture-bytes');
  fs.writeFileSync(path.join(epDir, 'assets/png-front/.DS_Store'), 'ignored');
  fs.writeFileSync(path.join(epDir, 'assets/fonts/inter.woff2'), 'font-bytes');

  const walkBefore = assetTaxonomy.walkEpisodeAssetBuckets(epDir, { includeVideos: true });
  assert.equal(walkBefore.pngFront.length, 1);
  assert.equal(walkBefore.pngBack.length, 1);
  assert.equal(walkBefore.brands.length, 1);
  assert.equal(walkBefore.captures.length, 1);
  assert.equal(walkBefore.videos.length, 0);
  assert.equal(walkBefore.auditedFiles.length, 4);

  // Adding or mutating video files MUST NOT change assetsTreeSha256
  fs.writeFileSync(path.join(epDir, 'assets/videos/ciro-cutout.webm'), 'cutout-v1');
  fs.writeFileSync(path.join(epDir, 'assets/video/broll.mp4'), 'broll-v1');
  const walkWithVideos = assetTaxonomy.walkEpisodeAssetBuckets(epDir, { includeVideos: true });
  assert.equal(walkWithVideos.videos.length, 2);
  assert.equal(walkWithVideos.auditedFiles.length, 4);
  assert.equal(walkWithVideos.assetsTreeSha256, walkBefore.assetsTreeSha256);

  fs.writeFileSync(path.join(epDir, 'assets/videos/ciro-cutout.webm'), 'cutout-v2-mutated');
  const walkMutatedVideo = assetTaxonomy.walkEpisodeAssetBuckets(epDir, { includeVideos: false });
  assert.equal(walkMutatedVideo.videos.length, 0);
  assert.equal(walkMutatedVideo.assetsTreeSha256, walkBefore.assetsTreeSha256);

  // Mutating a brand asset MUST change assetsTreeSha256
  fs.writeFileSync(path.join(epDir, 'assets/brands/openai.svg'), '<svg><rect/></svg>');
  const walkMutatedBrand = assetTaxonomy.walkEpisodeAssetBuckets(epDir);
  assert.notEqual(walkMutatedBrand.assetsTreeSha256, walkBefore.assetsTreeSha256);
});

test('inspectActiveLock survives SQLITE_BUSY contention with short retry and clean fallback, plus sync<->async reentrancy', async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-lock-busy-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const lockPath = path.join(tmp, 'busy-probe.lock');
  const rel = fileLock.acquireFileLockSync(lockPath, { coordinationRoot: tmp, action: 'live.op' });
  const dbPath = rel.databasePath;

  try {
    // 1. Cross-table sync<->async reentrancy does not deadlock
    const nestedAsyncFromSync = await fileLock.withFileLock(
      path.join(tmp, 'reentrant-cross.lock'),
      { coordinationRoot: tmp, reentrant: true },
      async () => fileLock.withFileLockSync(
        path.join(tmp, 'reentrant-cross.lock'),
        { coordinationRoot: tmp, reentrant: true, timeoutMs: 0 },
        () => 'cross-ok',
      ),
    );
    assert.equal(nestedAsyncFromSync, 'cross-ok');

    // 2. Hold an EXCLUSIVE SQLite lock in a child process and verify inspectActiveLock retries or falls back without throwing SQLITE_BUSY
    const readyFlag = path.join(tmp, 'exclusive-held.flag');
    const holderChild = spawn(
      process.execPath,
      [
        '-e',
        `
          const fs = require('node:fs');
          const { DatabaseSync } = require('node:sqlite');
          const [dbPath, readyFlag, holdMs] = process.argv.slice(1);
          const db = new DatabaseSync(dbPath, { timeout: 2000 });
          db.exec('BEGIN EXCLUSIVE');
          fs.writeFileSync(readyFlag, '1');
          const buf = new Int32Array(new SharedArrayBuffer(4));
          Atomics.wait(buf, 0, 0, Number(holdMs));
          db.exec('ROLLBACK');
          db.close();
        `,
        dbPath,
        readyFlag,
        '320',
      ],
      { cwd: root, stdio: 'ignore' },
    );

    const startWait = Date.now();
    while (!fs.existsSync(readyFlag) && Date.now() - startWait < 3000) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(fs.existsSync(readyFlag), true, 'Child must acquire EXCLUSIVE SQLite lock');

    // (a) Short inspectTimeoutMs (25ms < remaining hold time) -> clean fallback, ZERO uncaught SQLITE_BUSY
    const fallbackSnap = fileLock.inspectActiveLock(lockPath, {
      coordinationRoot: tmp,
      inspectTimeoutMs: 25,
      initialDelayMs: 5,
    });
    assert.equal(fallbackSnap.busy, true);
    assert.equal(fallbackSnap.active, false);

    // (b) Longer inspectTimeoutMs (800ms > remaining hold time) -> retries through SQLITE_BUSY and reads live holder
    const recoveredSnap = fileLock.inspectActiveLock(lockPath, {
      coordinationRoot: tmp,
      inspectTimeoutMs: 800,
      initialDelayMs: 15,
    });
    assert.equal(recoveredSnap.active, true);
    assert.equal(recoveredSnap.holder?.token, rel.token);

    await new Promise((resolve) => holderChild.on('exit', resolve));
  } finally {
    rel();
  }
});

test('multi-process concurrent RMW on topics-registry.json and radar-cache.json loses zero updates and never touches real library/', async (t) => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-editorial-mp-')));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const editorialRoot = path.join(tmp, 'library/editorial');
  const projectsRoot = path.join(tmp, 'projects');
  fs.mkdirSync(editorialRoot, { recursive: true });
  fs.mkdirSync(projectsRoot, { recursive: true });

  const workerCode = `
    const editorial = require(${JSON.stringify(path.join(root, 'packages/core/editorial.cjs'))});
    const radar = require(${JSON.stringify(path.join(root, 'packages/core/radar.cjs'))});
    const [tmp, editorialRoot, projectsRoot, workerIdx] = process.argv.slice(1);
    const opts = { cfg: { root: tmp, libraryRoot: tmp + '/library', projectsRoot, studioData: projectsRoot + '/studio-data' }, editorialRoot, projectsRoot };
    for (let i = 0; i < 4; i += 1) {
      editorial.markTopicDelivered({
        projectId: 'proj_w' + workerIdx + '_' + i,
        projectName: 'Tema concurrente ' + workerIdx + '-' + i,
        durationSec: 120,
        wordCount: 340,
      }, opts);
    }
    radar.updateRadarTopicPolicy({ excludedTerms: ['term-' + workerIdx] }, opts);
  `;

  const workers = await Promise.all(
    Array.from({ length: 5 }, (_, idx) => spawnNodeScript(workerCode, [tmp, editorialRoot, projectsRoot, String(idx)])),
  );
  for (const w of workers) {
    assert.equal(w.code, 0, `Editorial worker failed: ${w.stderr}`);
  }
  const editorial = require('../packages/core/editorial.cjs');
  const reg = editorial.readRegistry({ editorialRoot, projectsRoot });
  assert.equal(reg.topics.length, 20, `Expected all 20 concurrent topic upserts preserved, got ${reg.topics.length}`);
  assert.equal(fs.existsSync(path.join(editorialRoot, '.runtime')), false, 'Lock database must live outside library/editorial/');
});
