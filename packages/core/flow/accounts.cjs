'use strict';

// Only identities and routing preferences live here. Chrome owns each login.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const core = require('../projects.cjs');
const { inspectActiveLock } = require('../file-lock.cjs');
const {
  PRIMARY, validAccountId, resolveFlowPaths, readFlowDoctorState, readFlowState, withFlowRuntimeLock, acquireFlowLock,
} = require('./state.cjs');
const { activeCooldowns } = require('./policy.cjs');

function fail(code, message, statusCode = 400) {
  throw Object.assign(new Error(message), { code, statusCode });
}
function emailOf(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!/^[^@\s\x00-\x1f<>]+@[^@\s\x00-\x1f<>]+\.[^@\s\x00-\x1f<>]+$/.test(email) || email.length > 254) {
    fail('FLOW_ACCOUNT_EMAIL', 'Indica un correo de Google válido.');
  }
  return email;
}
function registryFile(overrides) {
  return path.join(resolveFlowPaths(overrides).runtimeRoot, 'accounts.json');
}
function emailKey(email) {
  return createHash('sha256').update(email).digest('hex');
}
function validDetachedProfiles(detached = {}, ids, emails) {
  if (!detached || typeof detached !== 'object' || Array.isArray(detached)) return false;
  const keys = new Set(Array.from(emails, emailKey));
  return Object.entries(detached).every(([id, key]) => {
    if (!validAccountId(id) || ids.has(id) || typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key) || keys.has(key)) return false;
    keys.add(key);
    return true;
  });
}
function registry(overrides) {
  const file = registryFile(overrides);
  if (!fs.existsSync(file)) {
    return { version: 1, defaultId: PRIMARY, accounts: [
      { id: PRIMARY, email: resolveFlowPaths(overrides).defaultEmail, backup: false },
    ] };
  }
  // Never silently reset a damaged registry to the original account.
  try {
    const data = core.read(file);
    const ids = new Set(), emails = new Set();
    if (data.version === 1 && Array.isArray(data.accounts) && data.accounts[0]?.id === PRIMARY &&
        data.accounts.every(({id, email, backup}) => {
          if (!validAccountId(id) ||
              emailOf(email) !== email || typeof backup !== 'boolean' || ids.has(id) || emails.has(email)) return false;
          ids.add(id);
          emails.add(email);
          return true;
        }) && ids.has(data.defaultId) && validDetachedProfiles(data.detached, ids, emails)) return data;
  } catch {}
  fail('FLOW_ACCOUNTS_INVALID', 'El registro de cuentas de Flow es ilegible. Se conservaron los perfiles.', 503);
}
function lookup(data, id) {
  if (!validAccountId(id)) {
    fail('FLOW_ACCOUNT_ID', 'Identificador de cuenta de Flow inválido.');
  }
  const row = data.accounts.find(account => account.id === id);
  if (data.detached?.[id]) {
    fail('FLOW_ACCOUNT_DETACHED', 'Esta cuenta se quitó de la Fábrica. Vuelve a agregar su correo para utilizar ese perfil.', 409);
  }
  if (!row) fail('FLOW_ACCOUNT_UNKNOWN', 'La cuenta de Flow no está registrada.', 404);
  return row;
}
function optionsFor(account, overrides) {
  const { id, email } = account;
  return { ...overrides, accountId: id, defaultEmail: email };
}
function accountOptions(id, overrides = {}) {
  const data = registry(overrides);
  return optionsFor(lookup(data, id === undefined ? data.defaultId : id), overrides);
}
function allAccountOptions(overrides = {}) {
  return registry(overrides).accounts.map(account => optionsFor(account, overrides));
}
function listAccounts(overrides = {}) {
  const { defaultId, accounts } = registry(overrides);
  return { defaultId, accounts: accounts.map(account => ({
    ...account, flow: readFlowDoctorState(optionsFor(account, overrides)),
  })) };
}
function registerAccount({ email, backup = false }, overrides = {}) {
  return withFlowRuntimeLock('flow.accounts.add', overrides, () => {
    const data = registry(overrides);
    email = emailOf(email);
    if (typeof backup !== 'boolean') fail('FLOW_ACCOUNT_BACKUP', 'La preferencia de respaldo debe ser booleana.');
    if (data.accounts.some(account => account.email === email)) {
      fail('FLOW_ACCOUNT_EXISTS', 'Ese correo ya tiene un perfil de Flow.', 409);
    }
    const key = emailKey(email);
    const previous = Object.keys(data.detached || {}).find(id => data.detached[id] === key);
    const id = previous || 'flow-' + randomUUID().replaceAll('-', '');
    if (previous) delete data.detached[id];
    data.accounts.push({ id, email, backup });
    core.atomic(registryFile(overrides), data);
    return id;
  });
}

function removeAccount({ id }, overrides = {}) {
  return withFlowRuntimeLock('flow.accounts.remove', overrides, () => {
    const data = registry(overrides);
    const row = lookup(data, id);
    if (id === PRIMARY) fail('FLOW_ACCOUNT_PRIMARY', 'La cuenta original del estudio está protegida.', 409);
    if (id === data.defaultId) fail('FLOW_ACCOUNT_DEFAULT', 'Elige otra cuenta predeterminada antes de quitar esta.', 409);

    const profile = optionsFor(row, overrides);
    const { profileDir } = resolveFlowPaths(profile);
    if (fs.lstatSync(path.join(profileDir, 'SingletonLock'), { throwIfNoEntry: false })) {
      fail('FLOW_PROFILE_IN_USE', 'Cierra este perfil de Chrome antes de quitar la cuenta.', 409);
    }
    const { workspaces } = readFlowState(profile);
    const cfg = overrides.cfg || core.cfg;
    // A production can be using the selected account even before its first Flow job.
    const active = cfg.projectsRoot && fs.existsSync(cfg.projectsRoot) &&
      fs.readdirSync(cfg.projectsRoot, { withFileTypes: true }).some(entry => {
        if (!entry.isDirectory() || !entry.name.startsWith('proj_')) return false;
        const lock = path.join(cfg.projectsRoot, entry.name, '.workflow.lock');
        if (!inspectActiveLock(lock).active) return false;
        return Object.hasOwn(workspaces.byProduction, entry.name) ||
          core.editorial.workflowRequest(entry.name, { cfg })?.flowAccountId === id;
      });
    if (active || Object.keys(workspaces.activeSlots).length) {
      fail('FLOW_ACCOUNT_IN_USE', 'Espera a que termine la producción que utiliza esta cuenta.', 409);
    }

    // Remove the selection and its backup permission, preserving Chrome, pacing
    // and project identity. A later explicit re-add restores the same profile.
    data.accounts = data.accounts.filter(account => account.id !== id);
    (data.detached ??= {})[id] = emailKey(row.email);
    core.atomic(registryFile(overrides), data);
    return id;
  });
}
function updateAccount({ id, makeDefault, backup }, overrides = {}) {
  return withFlowRuntimeLock('flow.accounts.update', overrides, () => {
    const data = registry(overrides);
    const row = lookup(data, id);
    if ((makeDefault !== undefined && makeDefault !== true) ||
        (backup !== undefined && typeof backup !== 'boolean') ||
        (backup === undefined && !makeDefault)) {
      fail('FLOW_ACCOUNT_PREFERENCE', 'Indica la cuenta predeterminada o la preferencia de respaldo.');
    }
    if (makeDefault) data.defaultId = id;
    if (backup !== undefined) row.backup = backup;
    core.atomic(registryFile(overrides), data);
    return id;
  });
}

// Only a local pre-flight failure may select another authorized profile. Never
// replay an ambiguous submission or use a backup in response to a provider stop.
const LOCAL_FAILURES = new Set([
  'FLOW_PROFILE_IN_USE', 'FLOW_BROWSER_CLOSED', 'FLOW_BROWSER_UNAVAILABLE',
  'FLOW_AUTH_REQUIRED', 'FLOW_COMPOSER_OCCUPIED', 'FLOW_COMPOSER_MISSING', 'FLOW_CHARACTER_NOT_BOUND',
]);

function owner(projectId, api, data, overrides) {
  const owners = new Set();
  const flow = api.context(projectId).manifest?.flow;
  for (const attempt of Object.values(flow?.visualPlan?.attempts || {})) {
    for (const entry of attempt.submissions || []) owners.add(entry.accountId || PRIMARY);
  }
  // A project linked only by its workspace must never fall through to the
  // current default just because its original account was removed.
  for (const id of [...data.accounts.map(row => row.id), ...Object.keys(data.detached || {})]) {
    const state = readFlowState({ ...overrides, accountId: id });
    if (Object.hasOwn(state.workspaces.byProduction, projectId)) owners.add(id);
  }
  if (owners.size > 1) fail('FLOW_ACCOUNT_CONFLICT', 'Hay registros de cuentas distintas para esta producción.', 409);
  return owners.values().next().value;
}

async function runForProject(projectId, options, run) {
  const { overrides = {}, dryRun, collectOnly, retryPresenter, supportJob } = options;
  const release = dryRun ? null : acquireFlowLock(`flow.${collectOnly ? 'collect' : 'run'}:${projectId}`, overrides);
  try {
    const data = registry(overrides);
    const api = overrides.core || core;
    const workflow = api.editorial?.workflowRequest?.(projectId, { cfg: api.cfg });
    const pinned = owner(projectId, api, data, overrides);
    const ids = [pinned, workflow?.flowAccountId, options.accountId, overrides.accountId, process.env.FABRICA_FLOW_ACCOUNT_ID]
      .filter(id => id !== undefined);
    if (new Set(ids).size > 1) {
      fail('FLOW_ACCOUNT_CONFLICT', 'La producción ya está vinculada a otra cuenta de Flow.', 409);
    }
    const first = lookup(data, ids.length ? ids[0] : data.defaultId);
    const candidates = [first];
    if (!ids.length && !dryRun && !collectOnly && !retryPresenter && !supportJob) {
      candidates.push(...data.accounts.filter(row => row.id !== first.id && row.backup));
    }
    let failure;
    for (const row of candidates) {
      const profile = optionsFor(row, overrides);
      const now = (overrides.nowFn || Date.now)();
      if (failure && (!readFlowDoctorState({ ...profile, now }).prepared ||
          activeCooldowns(readFlowState(profile).pacing, now).length)) continue;
      const flowAccount = { id: row.id, ...(failure ? { fallbackFrom: first.id, reason: failure.code } : {}) };
      try {
        const result = await run(projectId, { ...options, overrides: profile });
        return { ...result, flowAccount };
      } catch (error) {
        error.flowAccount = flowAccount;
        if (row === candidates.at(-1) || !LOCAL_FAILURES.has(error.code) ||
            error.otherSignals?.length || error.completedScenes?.length || error.pendingScenes?.length ||
            owner(projectId, api, data, overrides) ||
            activeCooldowns(readFlowState(profile).pacing, now).some(cd => cd.reason !== 'sesion')) throw error;
        failure ??= error;
      }
    }
    throw failure;
  } finally {
    release?.();
  }
}

module.exports = { PRIMARY, accountOptions, allAccountOptions, listAccounts, registerAccount, updateAccount, removeAccount, runForProject };
