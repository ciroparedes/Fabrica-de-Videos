'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { AsyncLocalStorage } = require('node:async_hooks');
const { DatabaseSync } = require('node:sqlite');

const WAIT = new Int32Array(new SharedArrayBuffer(4));
const heldSync = new Set();
const heldAsync = new AsyncLocalStorage();
const heldMaintenanceByDb = new Map();
const MAINTENANCE = '@maintenance';
const HOST = os.hostname();
const LEGACY_CORRUPT_GRACE_MS = 2000;
const RENDER_RESERVATION_MS = 30000;

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
}

// Resolve the existing parent even when the requested lock is only a resource name.
function canonicalPath(file) {
  const absolute = path.resolve(file);
  try {
    return fs.realpathSync(absolute);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    return path.join(canonicalPath(path.dirname(absolute)), path.basename(absolute));
  }
}

function inside(file, root) {
  return file === root || file.startsWith(root + path.sep);
}

function databasePathForLock(lockPath, { coordinationRoot, cfg } = {}) {
  const fallbackCfg = require('./config.cjs');
  const workspace = canonicalPath(process.env.FABRICA_WORKSPACE_ROOT || cfg?.root || fallbackCfg.root);
  if (coordinationRoot) {
    const coord = canonicalPath(coordinationRoot);
    const scope = inside(coord, workspace) ? workspace : coord;
    return path.join(scope, '.runtime', 'coordination.sqlite');
  }
  const file = canonicalPath(lockPath);
  const projects = canonicalPath(cfg?.projectsRoot || fallbackCfg.projectsRoot);
  const studioData = canonicalPath(cfg?.studioData || fallbackCfg.studioData);
  const flowRuntime = canonicalPath(cfg?.flowRuntimeRoot || fallbackCfg.flowRuntimeRoot);
  const tmp = canonicalPath(os.tmpdir());
  let scope;
  if (inside(file, workspace)) {
    scope = workspace;
  } else if (inside(file, flowRuntime)) {
    scope = flowRuntime;
  } else if (inside(file, studioData)) {
    scope = studioData;
  } else if (inside(file, projects)) {
    scope = projects;
  } else if (inside(file, tmp) && file !== tmp) {
    const relative = path.relative(tmp, file).split(path.sep);
    scope = relative.length > 1 ? path.join(tmp, relative[0]) : tmp;
  } else {
    scope = path.dirname(file);
  }
  return path.join(scope, '.runtime', 'coordination.sqlite');
}

function sleepSync(ms) {
  Atomics.wait(WAIT, 0, 0, Math.max(0, ms));
}

function sqliteBusy(error) {
  return Boolean(
    error && (
      error.errcode === 5 ||
      error.errcode === 6 ||
      (error.code === 'ERR_SQLITE_ERROR' && /database (?:table |schema )?is locked|\bbusy\b/i.test(String(error.message || '')))
    ),
  );
}

function transaction(databasePath, fn, timeout = 0) {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath, { timeout });
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec('CREATE TABLE IF NOT EXISTS coordination (resource TEXT PRIMARY KEY, payload TEXT NOT NULL)');
      const result = fn(db);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  } finally {
    db.close();
  }
}

function holderAt(db, key) {
  const row = db.prepare('SELECT payload FROM coordination WHERE resource = ?').get(key);
  return row ? JSON.parse(row.payload) : null;
}

function publish(db, key, holder) {
  db.prepare('INSERT OR REPLACE INTO coordination(resource, payload) VALUES (?, ?)').run(key, JSON.stringify(holder));
}

function makeHolder(options, token) {
  const now = (options.nowFn || Date.now)();
  return {
    ...options.extra,
    pid: process.pid,
    token,
    action: options.action || 'op',
    host: options.extra?.host || HOST,
    ownerHost: HOST,
    acquiredAt: new Date(now).toISOString(),
    ts: now,
    ...(options.action === 'render.start' ? { reservationUntil: now + RENDER_RESERVATION_MS } : {}),
  };
}

function ownerIsStale(holder, options) {
  if (holder.ownerHost && holder.ownerHost !== HOST) return false;
  const now = (options.nowFn || Date.now)();
  if (holder.action === 'render.start' && Number.isFinite(holder.reservationUntil)) {
    return now >= holder.reservationUntil;
  }
  return !(options.pidAlive || pidAlive)(Number(holder.pid));
}

function probeWorkflowFlockHeld(lockPath) {
  if (!lockPath || !fs.existsSync(lockPath)) return null;
  const res = spawnSync(
    'python3',
    [
      '-B',
      '-c',
      'import fcntl, os, sys\nfd = os.open(sys.argv[1], os.O_RDWR)\ntry:\n    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)\n    fcntl.flock(fd, fcntl.LOCK_UN)\n    sys.exit(0)\nexcept BlockingIOError:\n    sys.exit(2)\nfinally:\n    os.close(fd)\n',
      lockPath,
    ],
    { stdio: 'ignore', timeout: 2000 },
  );
  if (res.status === 2) return true;
  if (res.status === 0) return false;
  return null;
}

function legacySnapshot(lockPath, options) {
  const workflow = path.basename(lockPath) === '.workflow.lock';
  const sidecar = workflow ? `${lockPath}.owner.json` : null;
  const hasSidecar = Boolean(sidecar && fs.existsSync(sidecar));
  const readPath = hasSidecar ? sidecar : lockPath;
  let raw;
  try {
    raw = fs.readFileSync(readPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { active: false, stale: false, holder: null };
    throw error;
  }
  if (workflow && !hasSidecar && !raw.trim()) return { active: false, stale: false, holder: null };
  let holder = null;
  try { holder = JSON.parse(raw); } catch {}
  if (workflow && hasSidecar && options?.probeFlock !== false) {
    const flockHeld = probeWorkflowFlockHeld(lockPath);
    if (flockHeld === true) return { active: true, stale: false, holder };
    if (flockHeld === false) return { active: false, stale: true, holder };
  }
  const validPid = Number.isInteger(Number(holder?.pid)) && Number(holder.pid) > 0;
  const stale = validPid
    ? ownerIsStale(holder, options)
    : (options.nowFn || Date.now)() - fs.statSync(readPath, { throwIfNoEntry: false })?.mtimeMs > LEGACY_CORRUPT_GRACE_MS;
  return { active: !stale, stale, holder };
}

function inspectActiveLock(lockPath, options = {}) {
  if (!lockPath) return { active: false, stale: false, holder: null };
  const file = canonicalPath(lockPath);
  const databasePath = databasePathForLock(file, options);
  if (fs.existsSync(databasePath) && path.basename(file) !== '.workflow.lock') {
    const nextWait = retryWindow({
      timeoutMs: options.inspectTimeoutMs ?? 300,
      initialDelayMs: options.initialDelayMs ?? 10,
      maxDelayMs: options.maxDelayMs ?? 50,
    });
    for (;;) {
      let db = null;
      try {
        if (!fs.existsSync(databasePath)) break;
        db = new DatabaseSync(databasePath, { readOnly: true, timeout: 100 });
        const ready = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'coordination'").get();
        const holder = ready && holderAt(db, file);
        if (holder) {
          const stale = ownerIsStale(holder, options);
          return { active: !stale, stale, holder };
        }
        break;
      } catch (error) {
        if (error && error.code === 'ENOENT') break;
        if (!sqliteBusy(error)) throw error;
        const wait = nextWait();
        if (!wait) {
          const legacy = legacySnapshot(file, options);
          if (legacy.active || legacy.holder) return legacy;
          return { active: false, stale: false, holder: null, busy: true };
        }
        sleepSync(wait);
      } finally {
        if (db) {
          try { db.close(); } catch {}
        }
      }
    }
  }
  return legacySnapshot(file, options);
}

function busyError(file, options, holder) {
  const message = typeof options.busyMessage === 'function'
    ? options.busyMessage(holder, file)
    : options.busyMessage || (holder?.pid
      ? `Lock busy (${file}): held by PID ${holder.pid} (${holder.action || 'unknown'}).`
      : `Lock busy (${file}).`);
  return Object.assign(new Error(message), {
    code: options.busyCode || 'LOCK_BUSY',
    statusCode: 409,
    lockPath: file,
    holder: holder || null,
  });
}

function createRelease(file, databasePath, key, record, options) {
  let released = false;
  let heartbeat;
  if (key === MAINTENANCE) {
    let set = heldMaintenanceByDb.get(databasePath);
    if (!set) {
      set = new Set();
      heldMaintenanceByDb.set(databasePath, set);
    }
    set.add(record.token);
  }
  const release = () => {
    if (released) return;
    try {
      transaction(databasePath, db => {
        const current = holderAt(db, key);
        if (current?.token === record.token) {
          db.prepare('DELETE FROM coordination WHERE resource = ?').run(key);
        }
      }, 1000);
    } finally {
      if (key === MAINTENANCE) {
        const set = heldMaintenanceByDb.get(databasePath);
        if (set) {
          set.delete(record.token);
          if (set.size === 0) heldMaintenanceByDb.delete(databasePath);
        }
      }
      released = true;
      clearInterval(heartbeat);
      process.off('exit', onExit);
    }
  };
  const onExit = () => { try { release(); } catch {} };
  if (options.registerExitCleanup) process.once('exit', onExit);
  if (Number(options.heartbeatMs) > 0) {
    heartbeat = setInterval(() => {
      try {
        transaction(databasePath, db => {
          if (holderAt(db, key)?.token === record.token) {
            publish(db, key, { ...record, ts: (options.nowFn || Date.now)() });
          }
        });
      } catch (error) {
        if (!sqliteBusy(error)) clearInterval(heartbeat);
      }
    }, Math.max(25, Number(options.heartbeatMs)));
    heartbeat.unref();
  }
  release.token = record.token;
  release.lockPath = file;
  release.databasePath = databasePath;
  return release;
}

function makeAcquisition(lockPath, options, maintenance = false) {
  const file = canonicalPath(lockPath);
  const databasePath = databasePathForLock(file, options);
  const record = makeHolder(options, crypto.randomUUID());
  const key = maintenance ? MAINTENANCE : file;
  let holder = null;
  const once = () => {
    try {
      const acquired = transaction(databasePath, db => {
        const barrier = holderAt(db, MAINTENANCE);
        if (barrier && !ownerIsStale(barrier, options) && (maintenance || barrier.token !== options.maintenanceToken)) {
          holder = barrier;
          return null;
        }
        if (maintenance) {
          for (const row of db.prepare('SELECT resource, payload FROM coordination WHERE resource <> ?').all(MAINTENANCE)) {
            const active = JSON.parse(row.payload);
            if (options.ignoreActions?.includes(active.action)) continue;
            if (!ownerIsStale(active, options)) {
              holder = active;
              return null;
            }
          }
        } else {
          const prior = holderAt(db, key);
          holder = prior;
          if (options.reservation) {
            const reservationValid = prior?.token === options.reservation &&
              (!options.expectedReservationAction || prior.action === options.expectedReservationAction) &&
              !ownerIsStale(prior, options);
            if (!reservationValid) {
              throw busyError(file, { ...options, busyMessage: options.reservationMessage || 'La reserva de bloqueo ya no está vigente.' }, prior);
            }
            const transferred = { ...prior, ...record };
            delete transferred.reservationUntil;
            publish(db, key, transferred);
            return transferred;
          }
          if (prior && !ownerIsStale(prior, options)) return null;
          const legacy = legacySnapshot(file, options);
          if (legacy.active) {
            holder = legacy.holder;
            return null;
          }
        }
        publish(db, key, record);
        return record;
      });
      return acquired && createRelease(file, databasePath, key, acquired, options);
    } catch (error) {
      if (!sqliteBusy(error)) throw error;
      return null;
    }
  };
  return { once, busy: () => busyError(file, options, holder) };
}

function retryWindow(options) {
  const deadline = performance.now() + Math.max(0, Number(options.timeoutMs ?? 1500));
  let backoff = Math.max(1, Number(options.initialDelayMs) || 15);
  const max = Math.max(backoff, Number(options.maxDelayMs) || 120);
  return () => {
    const wait = Math.max(0, Math.min(deadline - performance.now(), backoff));
    backoff = Math.min(max, Math.ceil(backoff * 1.5));
    return wait;
  };
}

function acquireSync(lockPath, options, maintenance = false) {
  const request = makeAcquisition(lockPath, options, maintenance);
  const nextWait = retryWindow(options);
  for (;;) {
    const release = request.once();
    if (release) return release;
    const wait = nextWait();
    if (!wait) throw request.busy();
    sleepSync(wait);
  }
}

function acquireFileLockSync(lockPath, options = {}) {
  return acquireSync(lockPath, options);
}

function acquireMaintenanceLockSync(lockPath, options = {}) {
  return acquireSync(lockPath, { action: 'purge', timeoutMs: 0, busyCode: 'WORKSPACE_BUSY', ...options }, true);
}

async function acquireFileLock(lockPath, options = {}) {
  const request = makeAcquisition(lockPath, options);
  const nextWait = retryWindow(options);
  for (;;) {
    const release = request.once();
    if (release) return release;
    const wait = nextWait();
    if (!wait) throw request.busy();
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

function localMaintenanceTokenFor(lockPath, options = {}) {
  if (!lockPath) return null;
  const file = canonicalPath(lockPath);
  const databasePath = databasePathForLock(file, options);
  const set = heldMaintenanceByDb.get(databasePath);
  if (!set || set.size === 0) return null;
  return [...set].at(-1) || null;
}

function withFileLockSync(lockPath, optsOrFn, maybeFn) {
  const options = typeof optsOrFn === 'function' ? {} : optsOrFn || {};
  const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
  if (typeof fn !== 'function') throw new TypeError('withFileLockSync requires a callback function.');
  if (!lockPath) return fn();
  const key = canonicalPath(lockPath);
  if (options.reentrant && (heldSync.has(key) || heldAsync.getStore()?.get(key)?.active)) return fn();
  const release = acquireFileLockSync(key, options);
  heldSync.add(key);
  try { return fn(release); }
  finally {
    heldSync.delete(key);
    release();
  }
}

async function withFileLock(lockPath, optsOrFn, maybeFn) {
  const options = typeof optsOrFn === 'function' ? {} : optsOrFn || {};
  const fn = typeof optsOrFn === 'function' ? optsOrFn : maybeFn;
  if (typeof fn !== 'function') throw new TypeError('withFileLock requires a callback function.');
  if (!lockPath) return await fn();
  const key = canonicalPath(lockPath);
  const held = heldAsync.getStore();
  if (options.reentrant && (held?.get(key)?.active || heldSync.has(key))) return await fn();
  const release = await acquireFileLock(key, options);
  const lease = { active: true };
  try {
    return options.reentrant
      ? await heldAsync.run(new Map([...(held || []), [key, lease]]), () => fn(release))
      : await fn(release);
  } finally {
    lease.active = false;
    release();
  }
}

async function acquireSemaphoreSlot(semDir, {
  maxSlots = 2, timeoutMs = 180000, heartbeatMs = 20000,
  pollIntervalMs = 50, maxPollIntervalMs = 200, action = 'slot',
  timeoutCode = 'SEMAPHORE_TIMEOUT', registerExitCleanup = true,
  ...options
} = {}) {
  const dir = canonicalPath(semDir);
  const slots = Math.max(1, Math.floor(Number(maxSlots) || 1));
  const nextWait = retryWindow({ timeoutMs, initialDelayMs: pollIntervalMs, maxDelayMs: maxPollIntervalMs });
  for (;;) {
    const holders = [];
    for (let slot = 0; slot < slots; slot += 1) {
      const slotPath = path.join(dir, `slot-${slot}.lock`);
      try {
        const release = await acquireFileLock(slotPath, {
          ...options, action, heartbeatMs, timeoutMs: 0, registerExitCleanup,
          busyCode: 'SEMAPHORE_SLOT_BUSY', extra: { slot },
        });
        release.slot = slot;
        release.slotPath = slotPath;
        return release;
      } catch (error) {
        if (error.code !== 'SEMAPHORE_SLOT_BUSY') throw error;
        holders.push({ slot, holder: error.holder });
      }
    }
    const wait = nextWait();
    if (!wait) {
      throw Object.assign(new Error(`Timed out after ${timeoutMs}ms waiting for DOM slots in ${dir}.`), {
        code: timeoutCode, statusCode: 409, semDir: dir, maxSlots: slots, action, holders,
      });
    }
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

module.exports = {
  pidAlive, canonicalPath, databasePathForLock, inspectActiveLock, acquireMaintenanceLockSync,
  localMaintenanceTokenFor, acquireFileLockSync, acquireFileLock, withFileLockSync, withFileLock, acquireSemaphoreSlot,
};
