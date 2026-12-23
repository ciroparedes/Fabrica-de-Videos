'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const core = require('../packages/core/projects.cjs');
const flow = require('../packages/core/flow/index.cjs');
const { accountOptions } = require('../packages/core/flow/accounts.cjs');
const { resolveFlowPaths, defaultFlowState, writeFlowState } = require('../packages/core/flow/state.cjs');
const { handleFabricaRequest } = require('../packages/core/http.cjs');

async function studio(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-http-'));
  const env = process.env;
  const cfg = core.cfg;
  const flowRuntimeRoot = path.join(root, 'flow');
  const flowDefaultEmail = 'original@example.test';
  process.env = { ...env, FABRICA_FLOW_RUNTIME_DIR: flowRuntimeRoot, FABRICA_FLOW_EMAIL: flowDefaultEmail };
  core.cfg = { ...cfg, root, flowRuntimeRoot, flowDefaultEmail, projectsRoot: path.join(root, 'projects'), studioData: path.join(root, 'studio') };
  const server = http.createServer(handleFabricaRequest);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    core.cfg = cfg;
    process.env = env;
    fs.rmSync(root, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = async (route, method = 'GET', body, headers) => {
    const response = await fetch(origin + '/api/fabrica/' + route, {
      method, headers: { origin, 'Content-Type': 'application/json; charset=utf-8', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return { status: response.status, data: await response.json() };
  };
  return { request, flowRuntimeRoot };
}

test('Flow conserva la sesión original y permite cambiar la predeterminada y el respaldo por HTTP', async t => {
  const { request, flowRuntimeRoot } = await studio(t);
  const overview = async () => (await request('settings/overview')).data;
  const initial = await overview();
  assert.equal(initial.flowAccounts.defaultId, 'primary');
  assert.deepEqual(initial.flow, initial.flowAccounts.accounts[0].flow);
  assert.equal(initial.flow.expectedEmail, 'original@example.test');
  assert.equal(fs.existsSync(flowRuntimeRoot), false);
  const added = await request('flow/accounts', 'POST', { email: 'test@example.test', backup: false });
  assert.equal(added.status, 200);
  const { accountId: id, flowAccounts } = added.data;
  assert.equal(flowAccounts.defaultId, 'primary');
  assert.equal(flowAccounts.accounts.length, 2);
  assert.equal(flowAccounts.accounts.find(row => row.id === id).backup, false);
  assert.doesNotMatch(JSON.stringify(added.data), /profileDir|runtimeRoot|chromeExecutable/);
  const backup = await request('flow/accounts', 'PATCH', { id, backup: true });
  assert.equal(backup.status, 200);
  assert.equal(backup.data.flowAccounts.accounts.find(row => row.id === id).backup, true);
  const chosen = await request('flow/accounts', 'PATCH', { id, makeDefault: true });
  assert.equal(chosen.status, 200);
  assert.equal(chosen.data.flowAccounts.defaultId, id);
  const current = await overview();
  assert.equal(current.flow.expectedEmail, 'test@example.test');
  assert.deepEqual(chosen.data.paths, { flowProfileDir: current.paths.flowProfileDir });
  assert.deepEqual(chosen.data.pathStatus, { flowProfileDir: current.pathStatus.flowProfileDir });
  assert.equal(current.paths.flowProfileDir, resolveFlowPaths(accountOptions(id, { cfg: core.cfg })).profileDir);
  assert.notEqual(current.paths.flowProfileDir, initial.paths.flowProfileDir);
  const selected = await request('flow/inspect', 'POST', { accountId: 'primary', verifyLive: false });
  assert.equal(selected.status, 200);
  assert.equal(selected.data.flow.expectedEmail, 'original@example.test');
  const implicit = await request('flow/inspect', 'POST', { verifyLive: false });
  assert.equal(implicit.data.accountId, id);
  assert.equal(implicit.data.flow.expectedEmail, 'test@example.test');
});

test('Flow · el visor lee el saldo guardado por perfil, sin consultar al proveedor', async t => {
  const { request } = await studio(t);
  const email = 'segunda@example.test';
  const { accountId } = (await request('flow/accounts', 'POST', { email })).data;
  const profile = accountOptions(accountId);
  const state = defaultFlowState(email);
  const creditBalance = { remaining: 0, checkedAt: '2026-12-14T16:37:42.000Z' };
  state.account.creditBalance = { ...creditBalance, privateText: 'contenido del panel' };
  state.account.sessionStatus = 'expired';
  writeFlowState(state, profile);
  const inspect = t.mock.method(flow, 'inspectFlowAccount', () => assert.fail('Lectura en vivo inesperada'));
  for (let read = 0; read < 2; read++) {
    const { data } = await request('settings/overview');
    assert.equal(data.flow.creditBalance, null);
    assert.deepEqual(data.flowAccounts.accounts.find(a => a.id === accountId).flow.creditBalance, creditBalance);
  }
  assert.equal(inspect.mock.callCount(), 0);
});

test('Flow muestra la cuenta que inició sesión o falló sin sustituirla por la principal', async t => {
  const { request } = await studio(t);
  const email = 'pruebas@example.test';
  const { accountId } = (await request('flow/accounts', 'POST', { email })).data;
  assert.ok(accountId);
  const login = t.mock.method(flow, 'loginFlowAccount', async options => {
    assert.equal(options.accountId, accountId);
    assert.equal(options.email, email);
    return { ok: true, email, sessionStatus: 'ready', liveVerified: true, profileDir: '/privado' };
  });
  const ok = await request('flow/login', 'POST', { accountId });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.accountId, accountId);
  assert.equal(ok.data.flow.expectedEmail, email);
  assert.equal(ok.data.flow.liveVerified, true);
  assert.doesNotMatch(JSON.stringify(ok.data), /privado|profileDir|runtimeRoot|chromeExecutable/);
  const wrong = await request('flow/login', 'POST', { accountId, email: 'original@example.test' });
  assert.equal(wrong.status, 400);
  assert.equal(login.mock.callCount(), 1);
  const fail = async options => {
    assert.equal(options.accountId, accountId);
    throw Object.assign(new Error('Sesión cerrada en /privado'), { code: 'FLOW_AUTH_REQUIRED' });
  };
  login.mock.mockImplementation(fail);
  t.mock.method(flow, 'inspectFlowAccount', fail);
  for (const action of ['login', 'inspect']) {
    const error = await request('flow/' + action, 'POST', { accountId });
    assert.equal(error.data.error.code, 'FLOW_AUTH_REQUIRED');
    assert.equal(error.data.accountId, accountId);
    assert.equal(error.data.flow.expectedEmail, email);
    assert.equal(error.data.flow.liveVerified, false);
    assert.doesNotMatch(JSON.stringify(error.data), /privado|profileDir|runtimeRoot|chromeExecutable/);
  }
  login.mock.mockImplementation(async () => {
    throw Object.assign(new Error('Perfil /privado ocupado'), { code: 'FLOW_PROFILE_IN_USE', statusCode: 409 });
  });
  const busy = await request('flow/login', 'POST', { accountId });
  assert.equal(busy.status, 409);
  assert.equal(busy.data.error.code, 'FLOW_PROFILE_IN_USE');
  assert.doesNotMatch(JSON.stringify(busy.data), /privado/);
  assert.equal((await request('settings/overview')).data.flowAccounts.defaultId, 'primary');
});

test('Flow quita una cuenta sin configurar del visor y mantiene la predeterminada sin abrir Chrome', async t => {
  const { request, flowRuntimeRoot } = await studio(t);
  t.mock.method(flow, 'inspectFlowAccount', async () => assert.fail('No debe abrir Chrome'));
  const address = 'pendiente@example.org';
  const create = async email => (await request('flow/accounts', 'POST', { email })).data.accountId;
  const active = await create('activa@example.org');
  const id = await create(address);
  const remove = id => request('flow/accounts', 'DELETE', { id });
  await request('flow/accounts', 'PATCH', { id: active, makeDefault: true });
  for (const [ref,code] of [['primary','FLOW_ACCOUNT_PRIMARY'], [active,'FLOW_ACCOUNT_DEFAULT']]) {
    const error = await remove(ref);
    assert.equal(error.status, 409);
    assert.equal(error.data.error.code, code);
  }
  const result = await remove(id);
  assert.equal(result.status, 200);
  assert.equal(result.data.accountId, active);
  assert.equal(result.data.removedAccountId, id);
  const { flowAccounts, flow: selected } = (await request('settings/overview')).data;
  assert.deepEqual(result.data.flowAccounts, flowAccounts);
  assert.deepEqual(result.data.flow, selected);
  assert.deepEqual(flowAccounts.accounts.map(a => a.id), ['primary', active]);
  assert.equal(flowAccounts.defaultId, active);
  assert.doesNotMatch(JSON.stringify(result.data), /pendiente@example|profileDir|runtimeRoot|detached/);
  assert.equal(fs.existsSync(path.join(flowRuntimeRoot, 'accounts', id)), false);
  assert.equal((await remove(id)).data.error.code, 'FLOW_ACCOUNT_DETACHED');
  assert.equal(await create(address), id);
});

test('Flow rechaza solicitudes externas, inválidas y duplicadas antes de abrir Chrome', async t => {
  const { request } = await studio(t);
  const inspect = t.mock.method(flow, 'inspectFlowAccount', async () => assert.fail('No debe abrir Chrome'));
  const email = 'nueva@example.test';
  for (const [route, method, body, headers, code] of [
    ['settings/overview', 'GET', undefined, { origin: 'https://example.org' }, 403],
    ['flow/accounts', 'POST', { email }, { origin: 'https://example.org' }, 403],
    ['flow/accounts', 'GET', undefined, {}, 405],
    ['flow/accounts', 'POST', { email }, { 'Content-Type': 'text/plain' }, 415],
    ['flow/accounts', 'POST', { email, profileDir: 'other' }, {}, 400],
    ['flow/accounts', 'PATCH', { id: 'primary', backup: 'true' }, {}, 400],
    ['flow/accounts', 'PATCH', { id: 'primary', makeDefault: false }, {}, 400],
    ['flow/accounts', 'DELETE', { id: 'primary' }, { origin: 'https://example.org' }, 403],
    ['flow/accounts', 'DELETE', { id: 'primary' }, { 'Content-Type': 'text/plain' }, 415],
    ['flow/accounts', 'DELETE', {}, {}, 400],
    ['flow/accounts', 'DELETE', { id: '../profile' }, {}, 400],
    ['flow/accounts', 'DELETE', { id: 'primary', makeDefault: true }, {}, 400],
    ['flow/accounts', 'DELETE', { id: 'flow-' + '1'.repeat(32) }, {}, 404],
    ['flow/inspect', 'DELETE', { id: 'primary' }, {}, 405],
    ['flow/inspect', 'POST', { accountId: '' }, {}, 400],
    ['flow/inspect', 'POST', { accountId: 'flow-' + '0'.repeat(32) }, {}, 404],
    ['flow/inspect', 'POST', { accountId: 'primary', headed: 'yes' }, {}, 400],
    ['flow/inspect', 'POST', { accountId: 'primary' }, { origin: 'null' }, 403],
    ['flow/login', 'POST', { timeoutSec: -1 }, {}, 400],
  ]) {
    const result = await request(route, method, body, headers);
    assert.equal(result.status, code, route + ' ' + JSON.stringify(body));
    assert.equal(result.data.flow, undefined);
  }
  assert.equal(inspect.mock.callCount(), 0);
  assert.equal((await request('flow/accounts', 'POST', { email })).status, 200);
  assert.equal((await request('flow/accounts', 'POST', { email })).status, 409);
});

test('Un registro dañado conserva los perfiles y deja disponibles los otros ajustes', async t => {
  const { request, flowRuntimeRoot } = await studio(t);
  fs.mkdirSync(flowRuntimeRoot);
  const file = path.join(flowRuntimeRoot, 'accounts.json');
  fs.writeFileSync(file, '{');
  const { status, data } = await request('settings/overview');
  assert.equal(status, 200);
  assert.ok(data.flow.error);
  assert.equal(data.flowAccounts, undefined);
  assert.equal(data.paths.flowProfileDir, null);
  assert.equal(data.pathStatus.flowProfileDir, 'unavailable');
  assert.ok(data.apis);
  assert.equal((await request('flow/inspect', 'POST', { verifyLive: false })).status, 503);
  assert.equal((await request('flow/accounts', 'POST', { email: 'test@example.test' })).status, 503);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});
