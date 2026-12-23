'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { canRetryPresenterAttempt, discoverRecoveryCandidates, promptDigest, verifyFullRestoredPromptMatch } =
  require('../packages/core/flow/recovery.cjs');
const { runProjectFlow } = require('../packages/core/flow/index.cjs');
const projectUrl = 'https://flow.google.com/fx/es/tools/flow/project/ciro';
const copy = 'Esta frase acompaña a la demostración de recuperación.';
const prompt = `@personaje_ciro speaks "${copy}" [Scene 03 of 05]`;
const scene = { scene: 3, copy, promptScaffoldEn: prompt };
const original = {
  attempt: 1, tileId: 'asb:expired', projectUrl, reservedAt: '2026-12-13T17:01:00.000Z',
  baselineTileIds: ['asb:past'], promptSha256: promptDigest(prompt),
};
const card = { tileId: 'asb:new', dataPrompt: prompt, createdAt: '2026-12-13T17:01:20.000Z' };
const discover = (tile = card, row = original, options = {}, spec = scene) =>
  discoverRecoveryCandidates(spec, row, [tile], true, null, { projectUrl, ...options }).candidates;

test('Una etiqueta compacta orienta la recuperación sin confundir dos intentos de una escena', () => {
  const body = `[Escena 03/05] speaks "${copy}"`;
  const spec = { ...scene, promptScaffoldEn: '@personaje_ciro ' + body };
  const row = { ...original, promptSha256: promptDigest(spec.promptScaffoldEn) };
  const partial = { tileId: card.tileId, scopedPrompt: '[Escena 03/05] speaks…', createdAt: card.createdAt };
  assert.equal(discover(partial, row, {}, spec)[0].requiresFullPromptVerification, true);
  assert.deepEqual(discover({ ...partial, scopedPrompt: '[Escena 01/05] speaks…' }, row, {}, spec), []);
  assert.equal(verifyFullRestoredPromptMatch(body, spec, row).ok, true);
  assert.equal(verifyFullRestoredPromptMatch(body + ' alternate performance', spec, row).ok, false);
  assert.equal(verifyFullRestoredPromptMatch(partial.scopedPrompt, spec, row).ok, false);
});

test('Una miniatura de Flow con URL renovada solo se identifica con proyecto, fecha, escena y texto completos', () => {
  assert.equal(discover().at(0).matchedBy, 'dataPromptSha256');
  const visible = { tileId: card.tileId, scopedPrompt: `redo "${copy}" Fecha de creación: 13 dic. 2026` };
  assert.equal(discover(visible).at(0).requiresFullPromptVerification, true);
  assert.ok(verifyFullRestoredPromptMatch(prompt, scene, original).ok);
  assert.equal(verifyFullRestoredPromptMatch(prompt + ' extra', scene, original).ok, false);
  assert.equal(verifyFullRestoredPromptMatch(copy, scene, { ...original, promptSha256: promptDigest(copy) }).ok, false);
  assert.equal(discoverRecoveryCandidates(scene, original, [card], false, null, { projectUrl }).waitingOnScan, true);
  for (const tile of [
    { ...card, tileId: 'asb:past' }, { ...card, createdAt: null },
    { ...card, createdAt: '2026-12-13T17:00:59.000Z' }, { ...card, createdAt: '2026-12-14T17:01:00.000Z' },
    { ...card, dataPrompt: prompt.replace('03', '01') }, { ...card, dataPrompt: prompt + ' extra' },
  ]) assert.deepEqual(discover(tile), []);
  assert.deepEqual(discover(card, original, { projectUrl: projectUrl + '-other' }), []);
  assert.deepEqual(discover(card, original, { claimedTileKeys: new Set([card.tileId]) }), []);
  assert.deepEqual(discover(card, { ...original, tileId: 'stable' }), []);
  const retry = { ...original, attempt: 2 };
  assert.deepEqual(discover(card, retry, {}, { ...scene, visualAttempt: { submissions: [original, retry] } }), []);
});

test('El historial de envíos impide segundos clics cuando el primer resultado es incierto, válido o prohibido', () => {
  const rejected = { count: 1, outcome: 'settled', submissions: [{ ...original, disposition: 'rejected' }] };
  assert.ok(canRetryPresenterAttempt(rejected));
  for (const state of [
    { ...rejected, count: 2 }, { ...rejected, outcome: 'uncertain' },
    { ...rejected, code: 'FLOW_TILE_POLICY_REJECTED' }, { ...rejected, submissions: [original] },
    { ...rejected, submissions: [{ ...original, observed: { validated: true } }] },
  ]) assert.equal(canRetryPresenterAttempt(state), false);
});

test('Una búsqueda negativa explícita solo habilita un segundo envío antiguo sin tarjeta', () => {
  const row = { ...original, tileId: null, observed: { submitted: original.reservedAt } };
  const state = { count: 1, outcome: 'uncertain', code: 'FLOW_SUBMIT_UNCERTAIN', submissions: [row] };
  const lookup = { reservedAt: row.reservedAt, checkedAt: Date.parse(row.reservedAt) + 300000 };
  assert.equal(canRetryPresenterAttempt(state), false);
  assert.equal(canRetryPresenterAttempt(state, lookup), true);
  assert.equal(canRetryPresenterAttempt(state, { ...lookup, checkedAt: lookup.checkedAt - 1 }), false);
  assert.equal(canRetryPresenterAttempt(state, { ...lookup, reservedAt: 'otro' }), false);
  for (const changes of [{ count: 2 }, { code: 'FLOW_TILE_POLICY_REJECTED' },
    { submissions: [{ ...row, tileId: 'pending' }] }, { submissions: [{ ...row, candidate: {} }] }]) {
    assert.equal(canRetryPresenterAttempt({ ...state, ...changes }, lookup), false);
  }
});

test('El reintento expreso reutiliza el candidato de una recogida tardía sin abrir Chrome ni enviar solicitudes', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ciro-late-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.alloc(256);
  bytes.write('ftypisom', 4);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const file = path.join(root, 'candidates', `scene-03-${sha256.slice(0, 16)}.mp4`);
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, bytes);
  const completed = [];
  const submission = { ...original, observed: { validated: 'now' }, candidate: { file, sha256 } };
  const scenes = [{
    ...scene, duration: 4, status: 'missing_video', visualFallback: { code: 'FLOW_SUBMIT_UNCERTAIN' },
    visualAttempt: { count: 1, submissions: [submission], outcome: 'settled' },
  }];
  const result = await runProjectFlow('recover-1', {
    retryPresenter: true,
    overrides: {
      runtimeRoot: path.join(root, 'runtime'),
      launchBrowser() { assert.fail('No se debe abrir Flow para una toma local'); },
      auditFlowClipSubtitles: async () => ({ ok: true, burnedInSubtitles: false }),
      auditFlowClipDialogue: async () => ({ dialogue: 'verified', coverageRatio: 1 }),
      core: {
        context: () => ({}), voiceStatus: () => 'ready', montageStatus: () => 'ready',
        prepareFlow: () => ({ downloadDirectory: root, scenes, flowStorySha256: 'current', storyPartition: { presenterVersion: 1 } }),
        status: () => ({ flow: { scenes } }),
        registerFlow: (_, spec) => {
          assert.equal(spec.file, file);
          assert.equal(spec.flowScope.retryPresenter, true);
          completed.push(spec.scene);
          return { ...spec, sha256 };
        },
        finishFlowVisualAttempt() {},
      },
    },
  });
  assert.deepEqual(completed, [3]);
  assert.equal(result.recoveredFromSaveFirst, true);
});
