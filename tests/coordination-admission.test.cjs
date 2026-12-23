'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fileLock = require('../packages/core/file-lock.cjs');

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'scripts/workflows/produce_episode.py');
const importLockFunctions = `
import sys
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]).parent))
from produce_episode import acquire_workflow_lock, acquire_workflow_admission
`;

test('workflow releases metadata while keeping a stable flock inode for the next owner', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-workflow-inode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = spawnSync('python3', ['-B', '-c', importLockFunctions + `
p = Path(sys.argv[2]) / ".workflow.lock"
owner_path = Path(str(p) + ".owner.json")
with acquire_workflow_lock(sys.argv[2]):
    inode = p.stat().st_ino
    assert owner_path.is_file()
    try:
        acquire_workflow_lock(sys.argv[2])
    except RuntimeError as error:
        assert "WORKFLOW_PROJECT_BUSY" in str(error)
    else:
        raise AssertionError("two project owners")
assert p.is_file() and not owner_path.exists()
with acquire_workflow_lock(sys.argv[2]):
    assert inode == p.stat().st_ino
`, script, dir], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('purge waits for both protocol domains and preserves profile and coordination files', async t => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-purge-admission-'));
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
  const projects = path.join(ws, 'projects');
  const project = path.join(projects, 'fixture');
  const manifest = path.join(project, 'manifest.json');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(manifest, JSON.stringify({id: 'fixture'}));
  fs.mkdirSync(path.join(ws, 'library/fonts'), {recursive: true});
  fs.mkdirSync(path.join(ws, 'library/voices'), {recursive: true});
  fs.writeFileSync(path.join(ws, 'library/fonts/manifest.json'), '{}');
  const profile = path.join(ws, '.runtime/flow/profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'Local State'), 'fixture-profile');
  const env = {
    ...process.env,
    FABRICA_WORKSPACE_ROOT: ws,
    FABRICA_PROJECTS_ROOT: projects,
    FABRICA_LIBRARY_ROOT: path.join(ws, 'library'),
    VOZ_CIRO_DATA_DIR: path.join(projects, 'studio-data'),
    VOZ_CIRO_VOICE_DIR: path.join(ws, 'library/voices'),
    FABRICA_DELIVERY_DIR: path.join(ws, 'delivery'),
  };
  delete env.FABRICA_FLOW_RUNTIME_DIR;
  const purge = () => spawnSync(process.execPath, [
    path.join(repo, 'scripts/fabrica.mjs'), 'purge', '--no-archive',
  ], { cwd: repo, env, encoding: 'utf8', timeout: 10000 });

  const workflow = spawn('python3', ['-B', '-c', importLockFunctions + `
with acquire_workflow_admission(sys.argv[2]):
    print("ready", flush=True)
    sys.stdin.buffer.read()
`, script, projects], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => workflow.kill());
  const exited = once(workflow, 'exit');
  const [ready] = await Promise.race([
    once(workflow.stdout, 'data'),
    exited.then(([status]) => [`workflow exited with code ${status} before taking the lock`]),
  ]);
  assert.equal(String(ready).trim(), 'ready');
  const blockedWhilePythonHeld = purge();
  assert.equal(blockedWhilePythonHeld.status, 1);
  assert.match(blockedWhilePythonHeld.stderr, /workflow activa/i);
  assert.ok(fs.existsSync(manifest));
  workflow.stdin.end();
  assert.equal((await exited)[0], 0);

  const lock = fileLock.acquireFileLockSync(path.join(project, '.operation.lock'), { coordinationRoot: ws });
  const scopeDb = lock.databasePath;
  try {
    const blockedWhileNodeHeld = purge();
    assert.equal(blockedWhileNodeHeld.status, 1);
    assert.match(blockedWhileNodeHeld.stderr, /operación activa/i);
    assert.ok(fs.existsSync(manifest));
  } finally {
    lock();
  }

  const sharedData = path.join(projects, 'studio-data');
  const index = path.join(sharedData, 'projects.json.lock');
  const insideConfig = {root:ws, projectsRoot:projects, studioData:sharedData, flowRuntimeRoot:path.join(ws,'.runtime/flow')};
  const externalConfig = {...insideConfig, projectsRoot:path.join(ws,'other-productions')};
  const indexDb = fileLock.databasePathForLock(index, {cfg:insideConfig});
  assert.equal(fileLock.databasePathForLock(index, {cfg:externalConfig}), indexDb);
  fileLock.acquireFileLockSync(index, {cfg:insideConfig})();

  const cleaned = purge();
  assert.equal(cleaned.status, 0, cleaned.stderr);
  assert.equal(JSON.parse(cleaned.stdout).systemIntegrity, 'verified');
  assert.equal(fs.existsSync(manifest), false);
  assert.equal(fs.readFileSync(path.join(profile, 'Local State'), 'utf8'), 'fixture-profile');
  assert.ok(fs.existsSync(scopeDb));
  assert.ok(fs.existsSync(indexDb));
  assert.ok(fs.existsSync(path.join(projects, '.runtime/workflow-admission.lock')));
});
