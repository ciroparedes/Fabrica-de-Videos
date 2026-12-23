'use strict';
const fs = require('node:fs');
const path = require('node:path');
const core = require('../projects.cjs');
const fileLock = require('../file-lock.cjs');

const STATE_SCHEMA_VERSION = 'fabrica-flow-state-1';
const PRIMARY = 'primary';
const validAccountId = id => typeof id === 'string' && (id === PRIMARY || /^flow-[a-f0-9]{32}$/.test(id));

function resolveFlowPaths(overrides = {}) {
  const cfg = overrides.cfg || core.cfg;
  const runtimeRoot = path.resolve(
    overrides.runtimeRoot || process.env.FABRICA_FLOW_RUNTIME_DIR || cfg.flowRuntimeRoot || path.join(cfg.root, '.runtime/flow'),
  );
  const chromeExecutable =
    overrides.chromeExecutable ||
    process.env.STUDIO_CHROME ||
    cfg.flowChromeExecutable ||
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const defaultEmail = String(
    overrides.defaultEmail || process.env.FABRICA_FLOW_EMAIL || cfg.flowDefaultEmail || 'demo1@example.com',
  )
    .trim()
    .toLowerCase();

  // Keep the existing profile exactly where it was. Chrome, downloads and
  // session state are isolated; the studio lock still covers every account.
  let home = runtimeRoot;
  if (overrides.accountId !== undefined && overrides.accountId !== PRIMARY) {
    if (!validAccountId(overrides.accountId)) {
      throw Object.assign(new Error('Identificador de perfil inválido.'), { code: 'FLOW_ACCOUNT_ID', statusCode: 400 });
    }
    const profiles = path.join(runtimeRoot, 'accounts');
    home = path.join(profiles, overrides.accountId);
    for (const item of [profiles, home, ...['profile', 'state.json', 'downloads'].map(name => path.join(home, name))]) {
      if (fs.lstatSync(item, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw Object.assign(new Error('Un perfil de Flow no puede ser un enlace.'), { code: 'FLOW_PROFILE_LINK' });
      }
    }
  }
  return {
    runtimeRoot,
    profileDir: path.join(home, 'profile'),
    downloadsDir: path.join(home, 'downloads'),
    stateFile: path.join(home, 'state.json'),
    lockFile: path.join(runtimeRoot, '.flow.lock'),
    chromeExecutable,
    defaultEmail,
  };
}

function defaultFlowState(expectedEmail = 'demo1@example.com') {
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    account: {
      expectedEmail: String(expectedEmail || 'demo1@example.com').trim().toLowerCase(),
      verifiedEmail: null,
      sessionStatus: 'uninitialized',
      lastVerifiedAt: null,
      editorVerified: false,
      characterCiroVerified: false,
      bindingCheck: null,
      configurationCheck: null,
      creditBalance: null,
    },
    workspaces: {
      byProduction: {},
      activeSlots: {},
      characterProjectUrl: null,
    },
    pacing: {
      lastStartedAt: null,
      calmUntil: null,
      cooldown: null,
      otherCooldowns: [],
      consecutiveRateLimits: 0,
      lastRateLimitAt: null,
    },
  };
}

function normalizeFlowState(raw, expectedEmail) {
  const base = defaultFlowState(expectedEmail);
  if (!raw || typeof raw !== 'object') return base;
  const rawAccount = raw.account && typeof raw.account === 'object' ? raw.account : {};
  const rawPacing = raw.pacing && typeof raw.pacing === 'object' ? raw.pacing : {};
  // Older versions wrote "ready" from cookies alone, even on Flow's public page.
  const binding = Number.isFinite(Date.parse(rawAccount.bindingCheck?.checkedAt)) ? rawAccount.bindingCheck : null;
  const ready = rawAccount.sessionStatus === 'ready' &&
    rawAccount.verifiedEmail === base.account.expectedEmail &&
    ((rawAccount.editorVerified === true && rawAccount.characterCiroVerified === true) || Boolean(binding?.issue)) &&
    Number.isFinite(Date.parse(rawAccount.lastVerifiedAt));
  const editor = ready && rawAccount.editorVerified === true;
  const character = editor && rawAccount.characterCiroVerified === true;
  // The last observed balance belongs to this profile, even if its session expires.
  const balance = rawAccount.creditBalance;
  const creditBalance = rawAccount.expectedEmail === base.account.expectedEmail &&
    Number.isSafeInteger(balance?.remaining) && balance.remaining >= 0 &&
    typeof balance.checkedAt === 'string' && Number.isFinite(Date.parse(balance.checkedAt))
      ? { remaining: balance.remaining, checkedAt: balance.checkedAt } : null;
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    account: {
      expectedEmail: String(expectedEmail || rawAccount.expectedEmail || base.account.expectedEmail)
        .trim()
        .toLowerCase(),
      verifiedEmail: ready ? rawAccount.verifiedEmail : null,
      sessionStatus: rawAccount.sessionStatus === 'ready' && !ready
        ? 'unverified' : rawAccount.sessionStatus || base.account.sessionStatus,
      lastVerifiedAt: ready ? rawAccount.lastVerifiedAt : null,
      editorVerified: editor,
      characterCiroVerified: character,
      creditBalance,
      bindingCheck: ready && binding && (character || binding.issue) ? binding : null,
      configurationCheck: editor && Number.isFinite(Date.parse(rawAccount.configurationCheck?.checkedAt))
        ? rawAccount.configurationCheck : null,
    },
    workspaces: {
      byProduction:
        raw.workspaces?.byProduction && typeof raw.workspaces.byProduction === 'object'
          ? { ...raw.workspaces.byProduction }
          : {},
      activeSlots:
        raw.workspaces?.activeSlots && typeof raw.workspaces.activeSlots === 'object'
          ? { ...raw.workspaces.activeSlots }
          : {},
      characterProjectUrl: raw.workspaces?.characterProjectUrl || null,
    },
    pacing: {
      lastStartedAt: rawPacing.lastStartedAt ?? null,
      calmUntil: rawPacing.calmUntil ?? null,
      cooldown: rawPacing.cooldown ?? null,
      otherCooldowns: Array.isArray(rawPacing.otherCooldowns) ? rawPacing.otherCooldowns : [],
      consecutiveRateLimits: Number(rawPacing.consecutiveRateLimits || 0),
      lastRateLimitAt: rawPacing.lastRateLimitAt ?? null,
    },
  };
}

function readFlowState(overrides = {}) {
  const paths = resolveFlowPaths(overrides);
  const raw = core.read(paths.stateFile, null);
  return normalizeFlowState(raw, paths.defaultEmail);
}

function writeFlowState(state, overrides = {}) {
  const paths = resolveFlowPaths(overrides);
  const normalized = normalizeFlowState(state, state?.account?.expectedEmail || paths.defaultEmail);
  core.atomic(paths.stateFile, normalized);
  return normalized;
}

function cleanFlowRuntimeArtifacts({ projectId = null, activeProjectIds = null, ...overrides } = {}) {
  return withFlowRuntimeLock(`flow.cleanup${projectId ? `:${projectId}` : ''}`, overrides, () => {
    const totals = { removedDownloads: 0, prunedProductionIds: 0 };
    for (const options of require('./accounts.cjs').allAccountOptions(overrides)) {
      const result = cleanLockedFlowRuntimeArtifacts({ projectId, activeProjectIds, ...options });
      totals.removedDownloads += result.removedDownloads;
      totals.prunedProductionIds += result.prunedProductionIds;
    }
    return totals;
  });
}

function cleanLockedFlowRuntimeArtifacts({ projectId, activeProjectIds, ...overrides }) {
  const paths = resolveFlowPaths(overrides);
  let removedDownloads = 0;

  if (!projectId && fs.existsSync(paths.downloadsDir)) {
    for (const entry of fs.readdirSync(paths.downloadsDir)) {
      fs.rmSync(path.join(paths.downloadsDir, entry), { recursive: true, force: true });
      removedDownloads += 1;
    }
  }

  let prunedProductionIds = 0;
  if (fs.existsSync(paths.stateFile)) {
    const state = readFlowState(overrides);
    const activeSet = !projectId && Array.isArray(activeProjectIds) ? new Set(activeProjectIds.map(String)) : null;

    if (projectId && Object.prototype.hasOwnProperty.call(state.workspaces.byProduction, projectId)) {
      delete state.workspaces.byProduction[projectId];
      prunedProductionIds += 1;
    }

    if (activeSet) {
      for (const prodKey of Object.keys(state.workspaces.byProduction)) {
        if (!activeSet.has(prodKey)) {
          delete state.workspaces.byProduction[prodKey];
          prunedProductionIds += 1;
        }
      }
    }

    let clearedSlot = false;
    for (const slotKey of Object.keys(state.workspaces.activeSlots)) {
      const slotProject = slotKey.split(':')[0];
      if (
        (!projectId && !activeSet) ||
        (projectId && (slotKey === projectId || slotKey.startsWith(`${projectId}:`))) ||
        (activeSet && !activeSet.has(slotProject))
      ) {
        delete state.workspaces.activeSlots[slotKey];
        clearedSlot = true;
      }
    }

    if (prunedProductionIds || clearedSlot) writeFlowState(state, overrides);
  }

  return {
    removedDownloads,
    prunedProductionIds,
  };
}

function flowLockOptions(action, overrides) {
  const paths = resolveFlowPaths(overrides);
  const timeoutMs = Number.isFinite(Number(overrides.timeoutMs)) ? Number(overrides.timeoutMs) : 500;
  return {action, timeoutMs, busyCode: 'FLOW_LOCK_BUSY', coordinationRoot: paths.runtimeRoot,
    maintenanceToken: overrides.maintenanceToken, reentrant: true,
    busyMessage: holder => `Hay otra operación de Google Flow activa (PID ${holder?.pid ?? '?'}, acción ${holder?.action || 'desconocida'}). Espera a que finalice antes de lanzar otra.`,
  };
}

function withFlowRuntimeLock(action, overrides, operation) {
  return fileLock.withFileLockSync(resolveFlowPaths(overrides).lockFile, flowLockOptions(action, overrides), operation);
}

function acquireFlowLock(action = 'flow.op', overrides = {}) {
  const paths = resolveFlowPaths(overrides);
  try {
    return fileLock.acquireFileLockSync(paths.lockFile, flowLockOptions(action, overrides));
  } catch (err) {
    if (err && err.code === 'FLOW_LOCK_BUSY') {
      err.activeAction = err.holder?.action;
    }
    throw err;
  }
}

/**
 * 100% read-only local inspection for `fabrica doctor` and `fabrica flow account`.
 * Never spawns Chrome, never writes directories, and never performs network calls.
 */
function readFlowDoctorState(overrides = {}) {
  const paths = resolveFlowPaths(overrides);
  const state = readFlowState(overrides);
  const profileExists =
    fs.existsSync(path.join(paths.profileDir, 'Default', 'Cookies')) ||
    fs.existsSync(path.join(paths.profileDir, 'Cookies')) ||
    fs.existsSync(path.join(paths.profileDir, 'Local State'));
  let chromeAvailable = false;
  try {
    fs.accessSync(paths.chromeExecutable, fs.constants.X_OK);
    chromeAvailable = fs.statSync(paths.chromeExecutable).isFile();
  } catch {}
  const nowMs = Number.isFinite(overrides.now) ? overrides.now : Date.now();
  const cooldown = state.pacing.cooldown;
  const cooldownActive = Boolean(cooldown?.until && Date.parse(cooldown.until) > nowMs);
  const calmActive = Boolean(state.pacing.calmUntil && Date.parse(state.pacing.calmUntil) > nowMs);
  const binding = state.account.bindingCheck;
  const bindingVerified = Boolean(state.account.characterCiroVerified && binding?.verified === true && !binding.issue);
  const configurationVerified = Boolean(state.account.configurationCheck?.configuration && !state.account.configurationCheck.issue);

  return {
    liveVerified: false,
    accountId: overrides.accountId || PRIMARY,
    prepared: Boolean(chromeAvailable && profileExists && bindingVerified && configurationVerified),
    chromeAvailable,
    chromeExecutable: paths.chromeExecutable,
    runtimeRoot: paths.runtimeRoot,
    profileExists,
    expectedEmail: state.account.expectedEmail,
    verifiedEmail: state.account.verifiedEmail,
    sessionStatus: state.account.sessionStatus,
    lastVerifiedAt: state.account.lastVerifiedAt,
    creditBalance: state.account.creditBalance,
    editorVerified: state.account.editorVerified,
    characterCiroVerified: Boolean(state.account.characterCiroVerified),
    bindingVerified,
    bindingCheckedAt: binding?.checkedAt || null,
    bindingIssue: binding?.issue || null,
    configurationVerified,
    configurationCheckedAt: state.account.configurationCheck?.checkedAt || null,
    configurationIssue: state.account.configurationCheck?.issue || null,
    configuration: state.account.configurationCheck?.configuration || null,
    cooldownActive,
    cooldown: cooldownActive ? cooldown : null,
    calmActive,
  };
}

module.exports = {
  PRIMARY, validAccountId,
  STATE_SCHEMA_VERSION,
  resolveFlowPaths,
  defaultFlowState,
  normalizeFlowState,
  readFlowState,
  writeFlowState,
  cleanFlowRuntimeArtifacts,
  withFlowRuntimeLock,
  acquireFlowLock,
  readFlowDoctorState,
};
