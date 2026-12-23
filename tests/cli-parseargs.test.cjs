'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const FABRICA_BIN = path.resolve(__dirname, '../scripts/fabrica.mjs');

function makeTempEnv(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-parseargs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    ...process.env,
    FABRICA_PROJECTS_ROOT: path.join(root, 'projects'),
    FABRICA_FLOW_RUNTIME_DIR: path.join(root, 'flow'),
    FABRICA_FLOW_EMAIL: 'studio@example.org',
    FABRICA_WORKFLOW_WORKER: '0',
    FABRICA_WORKFLOW_REUSE_MEDIA: '0',
    VOZ_CIRO_DATA_DIR: path.join(root, 'studio-data'),
    VOZ_CIRO_DISABLE_DOTENV: '1',
  };
}

function runCli(bin, args, env) {
  const res = spawnSync(process.execPath, [bin, ...args], {
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
  let parsedErr = null;
  try {
    parsedErr = res.stderr && res.stderr.trim() ? JSON.parse(res.stderr) : null;
  } catch {}
  return { ...res, parsedErr };
}

test('CLI validates style IDs, removed commands, range and unknown options', t=>{
 const env=makeTempEnv(t);
 const run=(...args)=>runCli(FABRICA_BIN,args,env);
 assert.equal(run('styles','show','--id=dada').status,0);
 assert.equal(run('styles','show','--id=../../outside').status,1);
 assert.equal(run('styles','list','--bad-option').status,1);
 for(const [group,action] of [['story','check'],['direction','wave-a'],['render','seal-critic'],['render','run']]){
   assert.notEqual(run(group,action).status,0);
 }
 assert.match(run('help').stdout,/flow prepare/);
 assert.match(run('help').stdout,/--style-reference/);
});
test('fabrica.mjs source forwards SIGINT/SIGTERM to child process group (-child.pid)', () => {
  const src = fs.readFileSync(FABRICA_BIN, 'utf8');
  assert.match(src, /process\.kill\(-child\.pid,\s*sig\)/, 'runWorkflowCommand must forward signals to -child.pid');
});

test('CLI manages isolated Flow profiles without opening Chrome or changing the default during inspection', t => {
  const env = makeTempEnv(t);
  const run = (...args) => runCli(FABRICA_BIN, ['flow', ...args], env);
  const ok = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const original = ok('accounts').defaultId;
  const isolated = ok('add-account', '--email', 'qa@example.org').accountId;
  const backup = ok('add-account', '--email', 'alternate@example.org', '--backup').accountId;
  assert.equal(new Set([original, isolated, backup]).size, 3);
  let {accounts, defaultId} = ok('accounts');
  assert.equal(defaultId, original);
  assert.equal(accounts.find(a => a.id === isolated).backup, false);
  assert.equal(accounts.find(a => a.id === backup).backup, true);
  assert.ok(accounts.every(a => !('runtimeRoot' in a) && !a.prepared));
  assert.equal(ok('account', '--account', isolated).expectedEmail, 'qa@example.org');
  assert.equal(ok('account').expectedEmail, 'studio@example.org');
  assert.equal(run('account', '--account', 'unknown').status, 1);
  assert.equal(run('account', '--account=').status, 1);
  assert.equal(run('backup-account', '--account', isolated, '--enabled', 'maybe').status, 1);
  ok('backup-account', '--account', backup, '--enabled', 'false');
  assert.equal(ok('accounts').accounts.find(a => a.id === backup).backup, false);
  ok('default-account', '--account', isolated);
  assert.equal(ok('account').expectedEmail, 'qa@example.org');
  assert.equal(ok('account', '--account', original).expectedEmail, 'studio@example.org');
  env.FABRICA_WORKFLOW_WORKER = '1';
  assert.equal(run('default-account', '--account', original).parsedErr.error.code, 'WORKFLOW_FLOW_DISABLED');
  assert.equal(ok('account').expectedEmail, 'qa@example.org');
});
