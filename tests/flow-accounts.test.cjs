'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const accounts = require('../packages/core/flow/accounts.cjs');
const state = require('../packages/core/flow/state.cjs');
const { recordCooldown } = require('../packages/core/flow/policy.cjs');

function pool(t) {
  const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-profiles-'));
  t.after(() => fs.rmSync(runtimeRoot, { recursive: true, force: true }));
  const manifest = {};
  const request = {};
  const overrides = {
    runtimeRoot, chromeExecutable: process.execPath, defaultEmail: 'personal@example.org',
    cfg: { projectsRoot: path.join(runtimeRoot, 'projects') },
    core: { context: () => ({ manifest }), editorial: { workflowRequest: () => request } },
  };
  const add = (name, backup = true) => accounts.registerAccount({ email: name + '@example.org', backup }, overrides);
  const profile = id => accounts.accountOptions(id, overrides);
  function prepare(id, pause) {
    const opts = profile(id);
    const { profileDir } = state.resolveFlowPaths(opts);
    fs.mkdirSync(profileDir, { recursive: true });
    fs.writeFileSync(path.join(profileDir, 'Local State'), '{}');
    const local = state.defaultFlowState(opts.defaultEmail);
    const checkedAt = new Date().toISOString();
    Object.assign(local.account, {
      verifiedEmail: opts.defaultEmail, lastVerifiedAt: checkedAt, sessionStatus: 'ready',
      editorVerified: true, characterCiroVerified: true, bindingCheck: { checkedAt, verified: true },
      configurationCheck: { checkedAt, configuration: { outputs: 1 } },
    });
    if (pause) recordCooldown(local, pause);
    state.writeFlowState(local, opts);
    return id;
  }
  const tried = [];
  const run = (action, options) => accounts.runForProject('episode', { ...options, overrides }, (_, { overrides }) => {
    tried.push(overrides.accountId);
    return action(overrides.accountId);
  });
  return { overrides, request, manifest, add, profile, prepare, tried, run };
}
function stop(code, details) {
  throw Object.assign(new Error(code), { code, ...details });
}

test('Flow · un perfil antiguo, un correo distinto o un valor inválido nunca equivalen a cero créditos', () => {
  const email = 'test@example.org';
  const old = { account: { expectedEmail: email } };
  const read = (expected = email) => state.normalizeFlowState(old, expected).account.creditBalance;
  assert.equal(read(), null);
  const checkedAt = '2026-12-14T15:00:00.000Z';
  old.account.creditBalance = { remaining: 42, checkedAt };
  assert.deepEqual(read(), { remaining: 42, checkedAt });
  assert.equal(read('other@example.org'), null);
  for (const remaining of [null, '0', -1, 3.7, Infinity]) {
    old.account.creditBalance = { remaining, checkedAt };
    assert.equal(read(), null);
  }
  old.account.creditBalance = { remaining: 42, checkedAt: 'ayer' };
  assert.equal(read(), null);
});

test('Flow · los respaldos se prueban en orden, solo con autorización, configuración y sesión vigentes', async t => {
  const { add, run, prepare, tried, overrides } = pool(t);
  prepare(add('aislada', false));
  add('sin-verificar');
  prepare(add('pausada'), 'actividad');
  const busy = prepare(add('ocupada'));
  const ready = prepare(add('lista'));
  const result = await run(id => {
    if (id === 'primary') stop('FLOW_AUTH_REQUIRED');
    if (id === busy) stop('FLOW_PROFILE_IN_USE');
    return { ok: true };
  });
  assert.deepEqual(tried, ['primary', busy, ready]);
  assert.equal(result.flowAccount.id, ready);
  assert.equal(result.flowAccount.fallbackFrom, 'primary');
  assert.equal(accounts.listAccounts(overrides).defaultId, 'primary');
});

test('Flow · elegir la cuenta de prueba protege la personal incluso al reanudar y pedir apoyo', async t => {
  const { request, run, add, prepare, overrides, tried } = pool(t);
  const id = add('pruebas', false);
  accounts.updateAccount({ id: prepare('primary'), backup: true }, overrides);
  const action = () => stop('FLOW_BROWSER_CLOSED');
  await assert.rejects(run(action, { accountId: id }), { code: 'FLOW_BROWSER_CLOSED' });
  request.flowAccountId = id;
  for (const options of [{}, { supportJob: {} }, { collectOnly: true }, { retryPresenter: true }]) {
    await assert.rejects(run(action, options), { code: 'FLOW_BROWSER_CLOSED' });
  }
  await assert.rejects(run(action, { accountId: 'primary' }), { code: 'FLOW_ACCOUNT_CONFLICT' });
  assert.deepEqual(tried, Array(5).fill(id));
});

test('Flow · los bloqueos del proveedor y las reservas inciertas nunca provocan otro envío', async t => {
  const { run, add, prepare, manifest, tried } = pool(t);
  prepare(add('lista'));
  for (const code of ['FLOW_UNUSUAL_ACTIVITY', 'FLOW_CHALLENGE_BLOCKED', 'FLOW_RATE_LIMITED',
    'FLOW_QUOTA_EXHAUSTED', 'FLOW_CREDITS_EXHAUSTED', 'FLOW_TILE_POLICY_REJECTED', 'FLOW_SUBMIT_UNCERTAIN',
    'FLOW_WRONG_ACCOUNT', 'FLOW_SERVICE_UNAVAILABLE']) {
    await assert.rejects(run(() => stop(code)), { code });
  }
  await assert.rejects(run(() => stop('FLOW_AUTH_REQUIRED', { otherSignals: [{ code: 'FLOW_RATE_LIMITED' }] })),
    { code: 'FLOW_AUTH_REQUIRED' });
  await assert.rejects(run(id => {
    manifest.flow = { visualPlan: { attempts: { 1: { submissions: [{ accountId: id, phase: 'reserved' }] } } } };
    stop('FLOW_BROWSER_CLOSED');
  }), { code: 'FLOW_BROWSER_CLOSED' });
  assert.deepEqual(tried, Array(11).fill('primary'));
});

test('Flow · eliminar un proyecto de prueba no reescribe el estado de otra cuenta', t => {
  const { add, prepare, overrides, profile } = pool(t);
  prepare('primary');
  const testProfile = profile(prepare(add('prueba')));
  const mainState = state.resolveFlowPaths(profile('primary')).stateFile;
  fs.utimesSync(mainState, 100, 100);
  const before = fs.statSync(mainState).mtimeMs;
  const local = state.readFlowState(testProfile);
  local.workspaces.activeSlots['prueba:1'] = { scene: 1 };
  state.writeFlowState(local, testProfile);
  state.cleanFlowRuntimeArtifacts({ ...overrides, projectId: 'prueba' });
  assert.deepEqual(state.readFlowState(testProfile).workspaces.activeSlots, {});
  assert.equal(fs.statSync(mainState).mtimeMs, before);
});

test('Flow · cambiar la predeterminada respeta las reservas antiguas y la limpieza conserva los perfiles', async t => {
  const { run, add, prepare, manifest, overrides, profile } = pool(t);
  const id = prepare(add('produccion'));
  prepare('primary');
  accounts.updateAccount({ id, makeDefault: true }, overrides);
  assert.equal((await run(() => ({}))).flowAccount.id, id);
  manifest.flow = { visualPlan: { attempts: { 1: { submissions: [{ phase: 'submitted' }] } } } };
  assert.equal((await run(() => ({}))).flowAccount.id, 'primary');
  for (const key of ['primary', id]) {
    const opts = profile(key);
    const { downloadsDir } = state.resolveFlowPaths(opts);
    const local = state.readFlowState(opts);
    local.workspaces.byProduction[key] = 'https://flow.google.com/project/example';
    state.writeFlowState(local, opts);
    fs.mkdirSync(downloadsDir);
    fs.writeFileSync(path.join(downloadsDir, 'old'), '');
  }
  assert.deepEqual(state.cleanFlowRuntimeArtifacts({ ...overrides, activeProjectIds: [] }),
    { prunedProductionIds: 2, removedDownloads: 2 });
  const after = accounts.listAccounts(overrides);
  assert.equal(after.defaultId, id);
  assert.ok(after.accounts.every(a => a.flow.prepared));
  assert.notEqual(state.resolveFlowPaths(profile(id)).stateFile, state.resolveFlowPaths(profile('primary')).stateFile);
});

test('Flow · quitar una cuenta conserva perfiles y proyectos, y restaurarla no reactiva el respaldo', async t => {
  const { run, add, prepare, overrides, profile, tried, request, manifest } = pool(t);
  const id = prepare(add('vinculada'), 'actividad');
  const options = profile(id);
  const { profileDir, stateFile } = state.resolveFlowPaths(options);
  const local = state.readFlowState(options);
  local.workspaces.byProduction.episode = 'https://flow.google.com/project/example';
  state.writeFlowState(local, options);
  const saved = fs.readFileSync(stateFile, 'utf8');
  assert.equal(accounts.removeAccount({ id }, overrides), id);
  assert.deepEqual(accounts.allAccountOptions(overrides).map(a => a.accountId), ['primary']);
  assert.equal(fs.readFileSync(path.join(profileDir, 'Local State'), 'utf8'), '{}');
  assert.equal(fs.readFileSync(stateFile, 'utf8'), saved);
  assert.doesNotMatch(fs.readFileSync(path.join(overrides.runtimeRoot, 'accounts.json'), 'utf8'), /vinculada@/);
  const detached = { code: 'FLOW_ACCOUNT_DETACHED' };
  assert.throws(() => profile(id), detached);
  assert.throws(() => accounts.updateAccount({ id, backup: true }, overrides), detached);
  await assert.rejects(run(() => ({})), detached);
  await assert.rejects(run(() => ({}), { accountId: 'primary' }), { code: 'FLOW_ACCOUNT_CONFLICT' });
  // A detached identity may be referenced solely by the request or manifest.
  delete local.workspaces.byProduction.episode;
  state.writeFlowState(local, options);
  request.flowAccountId = id;
  await assert.rejects(run(() => ({})), detached);
  delete request.flowAccountId;
  manifest.flow = { visualPlan: { attempts: { 1: { submissions: [{ accountId: id }] } } } };
  await assert.rejects(run(() => ({})), detached);
  assert.deepEqual(tried, []);
  assert.equal(accounts.registerAccount({ email: ' Vinculada@Example.ORG ' }, overrides), id);
  const restored = accounts.listAccounts(overrides).accounts.find(a => a.id === id);
  assert.equal(restored.backup, false);
  assert.equal(restored.flow.cooldownActive, true);
  assert.equal(restored.flow.prepared, true);
  assert.equal((await run(() => ({}))).flowAccount.id, id);
});

test('Flow · no permite quitar un perfil abierto o reservado por una operación en curso', t => {
  const { add, prepare, profile, overrides } = pool(t);
  const id = prepare(add('activa'));
  const options = profile(id);
  const remove = () => accounts.removeAccount({ id }, { ...overrides, timeoutMs: 0 });
  const release = state.acquireFlowLock('flow.verify', options);
  try {
    assert.throws(remove, { code: 'FLOW_LOCK_BUSY', statusCode: 409 });
  } finally {
    release();
  }
  const chromeLock = path.join(state.resolveFlowPaths(options).profileDir, 'SingletonLock');
  fs.symlinkSync('host-1234', chromeLock);
  assert.throws(remove, { code: 'FLOW_PROFILE_IN_USE' });
  fs.unlinkSync(chromeLock);
  const project = path.join(overrides.cfg.projectsRoot, 'proj_uno');
  fs.mkdirSync(path.join(project, 'work'), { recursive: true });
  fs.writeFileSync(path.join(project, 'work/workflow-request.json'), JSON.stringify({ flowAccountId: id }));
  const owner = path.join(project, '.workflow.lock.owner.json');
  fs.writeFileSync(owner, JSON.stringify({ pid: process.pid }));
  assert.throws(remove, { code: 'FLOW_ACCOUNT_IN_USE' });
  fs.unlinkSync(owner);
  assert.equal(remove(), id);
});
