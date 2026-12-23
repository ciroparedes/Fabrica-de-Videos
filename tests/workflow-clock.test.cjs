'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTelemetry } = require('../packages/core/telemetry.cjs');

const origin = Date.parse('2026-01-01T00:00:00Z');
function setup(t) {
  const projectsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-clock-'));
  t.after(() => fs.rmSync(projectsRoot, {recursive: true, force: true}));
  const dir = path.join(projectsRoot, 'demo');
  fs.mkdirSync(path.join(dir, 'work'), {recursive: true});
  const log = path.join(dir, 'work/workflow-events.jsonl');
  const tel = createTelemetry({projectsRoot, nowFn: () => origin + 90000, pidAlive: pid => pid === 123});
  return {
    log, dir, read: () => tel.readProjectTelemetry('demo'),
    add(runId, ms, event, fields = {}) {
      const timestamp = new Date(origin + ms).toISOString();
      fs.appendFileSync(log, JSON.stringify({runId, event, timestamp, ...fields}) + '\n');
    },
  };
}

test('workflow clock uses elapsed phases and agent union, excluding idle time and nested CLI work', t => {
  const {dir, add, read, log} = setup(t);
  const legacy = path.join(dir, 'telemetry.json');
  const raw = JSON.stringify({stageTotalsMs: {voice: 3000}, steps: [{stage:'voice', status:'failed'}]});
  fs.writeFileSync(legacy, raw);
  assert.equal(read().stageTotalsMs.voice, 3000);
  add('A', 0, 'run_start');
  add('A', 1000, 'phase', {phase:'1. Voz'});
  add('A', 4000, 'run_end', {status:'failed'});
  add('B', 10000, 'run_start');
  add('B', 10000, 'phase', {phase:'3. Animático con voz y sonido'});
  add('B', 25000, 'phase', {phase:'3. Revisión narrativa del animático'});
  add('B', 25000, 'agent_start', {callId:'director'});
  add('B', 26000, 'agent_start', {callId:'blind'});
  add('B', 27500, 'agent_end', {callId:'blind'});
  add('B', 27500, 'agent_start', {callId:'critic'});
  add('B', 28000, 'agent_end', {callId:'director'});
  add('B', 30000, 'agent_end', {callId:'critic'});
  add('B', 31000, 'phase', {phase:'4. Producción audiovisual'});
  add('B', 35500, 'phase', {phase:'5. Revisión audiovisual'});
  add('B', 40000, 'phase', {phase:'6. Entrega'});
  add('B', 40100, 'run_end', {status:'completed'});
  fs.appendFileSync(log, '{"incomplete":');
  const snapshot = read();
  assert.equal(snapshot.totalDurationMs, 34100);
  assert.equal(snapshot.wallClockDurationMs, 40100);
  assert.equal(snapshot.workflow.idleDurationMs, 6000);
  assert.equal(snapshot.agentDurationMs, 5000);
  assert.equal(snapshot.failureCount, 1);
  assert.equal(snapshot.retryCount, 1);
  assert.equal(snapshot.workflow.runCount, 2);
  assert.deepEqual(snapshot.stageTotalsMs, {
    research: 1000, voice: 3000, flow: 0, direction: 15000, animaticReview: 6000,
    production: 4500, review: 4500, render: 100,
  });
  assert.equal(snapshot.bottleneckStage, 'direction');
  assert.equal(snapshot.steps.length, 1);
  assert.equal(fs.readFileSync(legacy, 'utf8'), raw);
});

test('only a live workflow owner can extend an unfinished run, even with no CLI telemetry', t => {
  const {dir, add, read} = setup(t);
  const owner = path.join(dir, '.workflow.lock.owner.json');
  fs.writeFileSync(owner, JSON.stringify({pid:123}));
  add('one', 1000, 'run_start');
  add('one', 2000, 'phase', {phase:'3. Revisión narrativa del animático'});
  add('one', 4000, 'agent_start', {callId:'viewer'});
  const current = read();
  assert.equal(current.activeOp.stage, 'direction');
  assert.equal(current.workflow.progress.phaseKey, 'animaticReview');
  assert.equal(current.workflow.progress.active, true);
  assert.equal(current.agentDurationMs, 86000);
  assert.equal(current.totalDurationMs, 89000);
  fs.unlinkSync(owner);
  const ended = read();
  assert.equal(ended.activeOp, null);
  assert.equal(ended.workflow.progress.failed, true);
  assert.equal(ended.totalDurationMs, 3000);
  add('two', 50000, 'run_start');
  add('two', 53000, 'run_end', {status:'completed'});
  assert.equal(read().totalDurationMs, 6000);
  assert.equal(read().workflow.idleDurationMs, 46000);
  assert.equal(read().failureCount, 1);
  assert.equal(read().retryCount, 1);
});

test('symlinked log does not override trusted telemetry', t => {
  const {dir, log, read} = setup(t);
  const fake = path.join(dir, 'fake');
  fs.writeFileSync(fake, JSON.stringify({runId:'a', event:'run_start', timestamp:new Date(origin).toISOString()}));
  fs.symlinkSync(fake, log);
  assert.equal(read().workflow, undefined);
});
