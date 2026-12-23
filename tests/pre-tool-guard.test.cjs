'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const REPO_ROOT = path.resolve(__dirname, '..');
const GUARD = path.join(REPO_ROOT, 'scripts/hooks/pre-tool-guard.mjs');

function runGuard(payload, env = {}) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.FABRICA_WORKFLOW_WORKER;
  delete cleanEnv.FABRICA_ACTIVE_WORKFLOW_GUARD;
  delete cleanEnv.FABRICA_PROJECTS_ROOT;
  Object.assign(cleanEnv, env);
  return spawnSync(process.execPath, [GUARD], {
    cwd: REPO_ROOT,
    env: cleanEnv,
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });
}

test('hook manifests (.agents/hooks.json and .codex/hooks.json) are valid JSON with required matchers', () => {
  const agy = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.agents/hooks.json'), 'utf8'));
  const agyMatcher = agy['fabrica-invariant-guard'].PreToolUse[0].matcher;
  for (const tool of ['read_file', 'view_file', 'run_command', 'write_file', 'edit_file']) {
    assert.ok(agyMatcher.includes(tool), `Missing ${tool} in .agents/hooks.json matcher`);
  }

  const codex = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.codex/hooks.json'), 'utf8'));
  const entry = codex.hooks.PreToolUse[0];
  for (const tool of ['Bash', 'exec_command', 'apply_patch', 'read_file', 'write_file', 'edit_file']) {
    assert.ok(entry.matcher.includes(tool), `Missing ${tool} in .codex/hooks.json matcher`);
  }
  assert.match(entry.hooks[0].command, /git rev-parse --show-toplevel.*scripts\/hooks\/pre-tool-guard\.mjs/);
});

test('Antigravity protocol denies final.mp4 reads and ffmpeg frame scraping while allowing valid tools', () => {
  const tmpProjects = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-guard-agy-'));
  try {
    const denyRead = runGuard({
      toolCall: { name: 'read_file', args: { Path: '/tmp/ep1/output/final.mp4' } },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(denyRead.status, 0);
    assert.equal(JSON.parse(denyRead.stdout).decision, 'deny');

    const denyScrape = runGuard({
      toolCall: { name: 'run_command', args: { CommandLine: 'ffmpeg -i output/final.mp4 -vf fps=1 /tmp/f_%02d.png' } },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(denyScrape.status, 0);
    assert.equal(JSON.parse(denyScrape.stdout).decision, 'deny');

    const allowStill = runGuard({
      toolCall: { name: 'read_file', args: { Path: '/tmp/ep1/work/reviews/creative-abc-0-60/candidate.mp4' } },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(allowStill.status, 0);
    assert.equal(JSON.parse(allowStill.stdout).decision, 'allow');

    // Idle edit to produce_episode.py is allowed
    const allowIdleEdit = runGuard({
      toolCall: { name: 'edit_file', args: { Path: path.join(REPO_ROOT, 'scripts/workflows/produce_episode.py') } },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(allowIdleEdit.status, 0);
    assert.equal(JSON.parse(allowIdleEdit.stdout).decision, 'allow');
  } finally {
    fs.rmSync(tmpProjects, { recursive: true, force: true });
  }
});

test('Codex protocol returns exit 2 + stderr on deny and silent exit 0 on allow', () => {
  const tmpProjects = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-guard-codex-'));
  try {
    const denyRead = runGuard({
      tool_name: 'read_file',
      tool_input: { path: 'projects/episodes/ep1/output/final.mp4' },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(denyRead.status, 2);
    assert.match(denyRead.stderr, /final\.mp4/);
    assert.match(denyRead.stderr, /work\/reviews\//);
    assert.equal(denyRead.stdout, '');

    const denyScrape = runGuard({
      tool_name: 'exec_command',
      tool_input: { cmd: 'ffmpeg -i projects/ep1/output/final.mp4 frame.jpg' },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(denyScrape.status, 2);
    assert.match(denyScrape.stderr, /fotogramas/);
    assert.match(denyScrape.stderr, /render preview --project ID/);

    const allowSafe = runGuard({
      tool_name: 'Bash',
      tool_input: { command: 'node --test tests/pre-tool-guard.test.cjs' },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(allowSafe.status, 0);
    assert.equal(allowSafe.stderr, '');
    assert.equal(allowSafe.stdout, '');
  } finally {
    fs.rmSync(tmpProjects, { recursive: true, force: true });
  }
});

test('produce_episode.py edits are blocked ONLY when FABRICA_WORKFLOW_WORKER=1 or live .workflow.lock exists', () => {
  const tmpProjects = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-guard-lock-'));
  const projDir = path.join(tmpProjects, 'proj_live_1');
  fs.mkdirSync(projDir, { recursive: true });
  const lockPath = path.join(projDir, '.workflow.lock');
  const workflowPath = path.join(REPO_ROOT, 'scripts/workflows/produce_episode.py');

  try {
    // 1. Dead PID lock -> ALLOWED (both protocols)
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 99999999, projectId: 'proj_live_1' }), 'utf8');
    const agyDead = runGuard({
      toolCall: { name: 'edit_file', args: { Path: workflowPath } },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(JSON.parse(agyDead.stdout).decision, 'allow');

    const codexDead = runGuard({
      tool_name: 'apply_patch',
      tool_input: { patch: '*** Begin Patch\n*** Update File: scripts/workflows/produce_episode.py\n@@\n-x\n+y\n*** End Patch' },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(codexDead.status, 0);

    // 2. Live PID lock (current process.pid) -> DENIED across edit_file, apply_patch (nested keys), and shell mutations
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, projectId: 'proj_live_1' }), 'utf8');

    const agyLive = runGuard({
      toolCall: { name: 'write_file', args: { Path: workflowPath } },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(agyLive.status, 0);
    assert.equal(JSON.parse(agyLive.stdout).decision, 'deny');

    for (const patchInput of [
      { patch: '*** Begin Patch\n*** Update File: scripts/workflows/produce_episode.py\n@@\n*** End Patch' },
      { input: '*** Begin Patch\n*** Update File: scripts/workflows/produce_episode.py\n@@\n*** End Patch' },
      '*** Begin Patch\n*** Update File: scripts/workflows/produce_episode.py\n@@\n*** End Patch',
    ]) {
      const codexPatch = runGuard({
        tool_name: 'apply_patch',
        tool_input: patchInput,
      }, { FABRICA_PROJECTS_ROOT: tmpProjects });
      assert.equal(codexPatch.status, 2, `Expected apply_patch deny for ${JSON.stringify(patchInput)}`);
      assert.match(codexPatch.stderr, /produce_episode\.py/);
    }

    for (const badCmd of [
      'echo "# hack" >> scripts/workflows/produce_episode.py',
      'sed -i "" "s/a/b/" scripts/workflows/produce_episode.py',
      'python3 -c "open(\'scripts/workflows/produce_episode.py\',\'a\').write(\'x\')"',
      'tee scripts/workflows/produce_episode.py < /dev/null',
    ]) {
      const codexShell = runGuard({
        tool_name: 'Bash',
        tool_input: { command: badCmd },
      }, { FABRICA_PROJECTS_ROOT: tmpProjects });
      assert.equal(codexShell.status, 2, `Expected shell deny for: ${badCmd}`);
    }

    // Read-only git diff / inspection of produce_episode.py remains allowed even with live lock
    const codexReadOnly = runGuard({
      tool_name: 'Bash',
      tool_input: { command: 'git diff scripts/workflows/produce_episode.py' },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects });
    assert.equal(codexReadOnly.status, 0);

    // 3. FABRICA_WORKFLOW_WORKER=1 without any lock file -> DENIED
    fs.unlinkSync(lockPath);
    const workerDeny = runGuard({
      tool_name: 'edit_file',
      tool_input: { file_path: 'scripts/workflows/produce_episode.py' },
    }, { FABRICA_PROJECTS_ROOT: tmpProjects, FABRICA_WORKFLOW_WORKER: '1' });
    assert.equal(workerDeny.status, 2);
  } finally {
    fs.rmSync(tmpProjects, { recursive: true, force: true });
  }
});

test('Rule 2 evaluates isolated shell segments and blocks chained/commented/subshell bypasses on final.mp4', () => {
  const tmpProjects = fs.mkdtempSync(path.join(os.tmpdir(), 'fabrica-guard-rule2-'));
  try {
    const blockedBypassCommands = [
      'node --test tests/pre-tool-guard.test.cjs && ffmpeg -i output/final.mp4 /tmp/frame.png',
      'npm run fabrica -- render tiktok-package --project p1; ffmpeg -i projects/episodes/ep1/output/final.mp4 /tmp/f.jpg',
      'true || ffprobe -show_frames projects/episodes/ep1/output/final.mp4',
      'ffmpeg -i output/final.mp4 -f image2pipe - | cat > /tmp/out.bin',
      'ffmpeg -i output/final.mp4 /tmp/f.webp # tiktok-package',
      '# node --test\nffprobe output/final.mp4',
      'echo $(ffmpeg -i output/final.mp4 /tmp/f.png) tiktok-package',
      'echo `head -c 64 projects/episodes/ep1/output/final.mp4` # build-visual-styles',
      'cat output/final.mp4 > /tmp/leak.mp4 # tiktok-package',
      'bash -lc "node --test && python3 -c \\"open(\'output/final.mp4\',\'rb\').read()\\""',
    ];
    for (const cmd of blockedBypassCommands) {
      const agyRes = runGuard({
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      }, { FABRICA_PROJECTS_ROOT: tmpProjects });
      assert.equal(agyRes.status, 0);
      assert.equal(JSON.parse(agyRes.stdout).decision, 'deny', `Expected AGY deny for bypass command: ${cmd}`);

      const codexRes = runGuard({
        tool_name: 'Bash',
        tool_input: { command: cmd },
      }, { FABRICA_PROJECTS_ROOT: tmpProjects });
      assert.equal(codexRes.status, 2, `Expected Codex exit 2 deny for bypass command: ${cmd}`);
      assert.match(codexRes.stderr, /final\.mp4/);
    }

    const legitimateCommands = [
      'npm run fabrica -- render tiktok-package --project proj_123',
      'node packages/postproduccion/scripts/tiktok-package.mjs --episode ep-1',
      'node --test tests/pre-tool-guard.test.cjs && npm run test:python',
      'grep -rn "final.mp4" scripts/',
    ];
    for (const cmd of legitimateCommands) {
      const agyRes = runGuard({
        toolCall: { name: 'run_command', args: { CommandLine: cmd } },
      }, { FABRICA_PROJECTS_ROOT: tmpProjects });
      assert.equal(JSON.parse(agyRes.stdout).decision, 'allow', `Expected allow for legitimate command: ${cmd}`);
    }
  } finally {
    fs.rmSync(tmpProjects, { recursive: true, force: true });
  }
});
